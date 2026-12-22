//! R1 one-Instant native request budget: real Windows VectorIPC transport,
//! Task server adapter, deterministic synthetic callback. No product process.
use crate::server_adapter::{self, AdapterHooks, DispatchOutcome};
use serde_json::json;
use std::sync::{
    Arc,
    atomic::{AtomicU32, AtomicUsize, Ordering},
};
use std::time::Duration;
use task_ipc_contract::{WireRequest, WireResponse};
use vectoripc::{Channel, Endpoint, Message};
static ID: AtomicU32 = AtomicU32::new(1);
const IO: Duration = Duration::from_secs(5);
fn endpoint(tag: &str) -> String {
    format!(
        "task-r1-{}-{}-{tag}",
        std::process::id(),
        ID.fetch_add(1, Ordering::Relaxed)
    )
}
fn send(client: &mut Channel, corr: u64) {
    let body = serde_json::to_vec(&json!({
        "version":1,"token":"r1-test-token","method":"status","params":{}
    }))
    .unwrap();
    client
        .send(
            &Message::request(task_ipc_contract::OP_STATUS, corr).unwrap(),
            &body,
            IO,
        )
        .unwrap();
}
fn launch(
    delay: Duration,
    slow_first: bool,
) -> (String, server_adapter::AdapterSession, Arc<AtomicUsize>) {
    let name = endpoint(if slow_first {
        "slow-first"
    } else {
        "always-slow"
    });
    let count = Arc::new(AtomicUsize::new(0));
    let calls = Arc::clone(&count);
    let hooks = AdapterHooks {
        generation_live: Arc::new(|generation| generation == 181),
        dispatch: Arc::new(move |_, buf| {
            let request: WireRequest = serde_json::from_slice(buf).map_err(|e| e.to_string())?;
            let ordinal = calls.fetch_add(1, Ordering::SeqCst);
            if !slow_first || ordinal == 0 {
                std::thread::sleep(delay);
            }
            let ok = request.version == 1
                && request.token == "r1-test-token"
                && request.method == "status";
            let response = WireResponse {
                ok,
                data: ok.then(|| json!({"ready":true,"creationTicks":"13371337133713371337"})),
                error: (!ok).then(|| {
                    task_ipc_contract::WireError::new(
                        task_ipc_contract::error_code::NOT_AUTHORIZED,
                        "synthetic token invalid",
                        false,
                    )
                }),
            };
            Ok(DispatchOutcome {
                payload: serde_json::to_vec(&response).map_err(|e| e.to_string())?,
                ok,
            })
        }),
    };
    let session = server_adapter::AdapterSession::start_for_fixture(&name, 181, hooks).unwrap();
    (name, session, count)
}

#[test]
fn expired_dispatch_never_grants_another_full_send_budget_or_emits_late_reply() {
    let (name, mut server, dispatches) = launch(Duration::from_millis(3200), true);
    let endpoint = Endpoint::new(&name).unwrap();
    let mut client = Channel::connect(&endpoint, IO).unwrap();
    send(&mut client, 1);
    let mut output = [0u8; 1024];
    assert!(
        client.receive(&mut output, IO).is_err(),
        "R1 expired operation emitted a late success after its 3s request deadline"
    );
    assert_eq!(dispatches.load(Ordering::SeqCst), 1);
    assert_eq!(server.health_snapshot().responses_sent, 0);

    // Expiration is channel-local; a NEW native connection remains viable
    // and must not replay the previous correlation or resurrect its result.
    let mut fresh = Channel::connect(&endpoint, IO).unwrap();
    send(&mut fresh, 2);
    let (header, response) = fresh.receive(&mut output, IO).unwrap();
    let parsed: WireResponse = serde_json::from_slice(response).unwrap();
    assert_eq!(header.correlation_id(), 2);
    assert!(parsed.ok);
    assert_eq!(
        parsed.data.unwrap()["creationTicks"],
        "13371337133713371337"
    );
    assert_eq!(dispatches.load(Ordering::SeqCst), 2);
    let health = server.health_snapshot();
    assert_eq!(health.requests_dispatched, 2);
    assert_eq!(health.responses_sent, 1);
    server.shutdown().unwrap();
}

#[cfg(windows)]
#[test]
fn staged_native_frame_and_slow_dispatch_share_one_three_second_deadline() {
    use std::fs::OpenOptions;
    use std::io::Write;
    use std::time::Instant;
    use vectoripc::{MessageFlags, MessageHeader, MessageKind, encode_header};
    unsafe extern "system" {
        #[link_name = "ProcessIdToSessionId"]
        fn process_id_to_session_id(pid: u32, sid: *mut u32) -> i32;
    }

    let (name, mut server, dispatches) = launch(Duration::from_millis(1650), false);
    let mut sid = 0u32;
    assert_ne!(
        unsafe { process_id_to_session_id(std::process::id(), &mut sid) },
        0
    );
    let pipe = format!(r"\\.\pipe\VectorIPC.{sid}.{name}");
    let mut raw = OpenOptions::new()
        .read(true)
        .write(true)
        .open(&pipe)
        .unwrap();
    let body = serde_json::to_vec(&json!({
        "version":1,"token":"r1-test-token","method":"status","params":{}
    }))
    .unwrap();
    let header = MessageHeader::new(
        MessageKind::Request,
        MessageFlags::NONE,
        task_ipc_contract::OP_STATUS,
        81,
        u32::try_from(body.len()).unwrap(),
    )
    .unwrap();
    let bytes = encode_header(&header).unwrap();
    // The Task acceptor sees the first byte, starts its single 3s deadline,
    // and native receive must wait for the rest of this exact canonical frame.
    raw.write_all(&bytes).unwrap();
    raw.write_all(&body[..1]).unwrap();
    std::thread::sleep(Duration::from_millis(1700));
    raw.write_all(&body[1..]).unwrap();

    // Combined ~1700ms frame assembly + ~1650ms dispatch must be >3000ms.
    // Wait for a worker to exit by itself BEFORE closing this peer. Without
    // R1 single-deadline enforcement it would send late and stay engaged.
    let deadline = Instant::now() + Duration::from_secs(4);
    let exited_before_peer_close = loop {
        if server.health_snapshot().channels_finished > 0 {
            break true;
        }
        if Instant::now() >= deadline {
            break false;
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    let health_before_peer_close = server.health_snapshot();
    drop(raw);
    server.shutdown().unwrap();
    assert!(
        exited_before_peer_close,
        "staged frame received a fresh post-dispatch send window"
    );
    assert_eq!(
        dispatches.load(Ordering::SeqCst),
        1,
        "exact staged native frame must enter app dispatch just once"
    );
    assert_eq!(health_before_peer_close.requests_dispatched, 1);
    assert_eq!(
        health_before_peer_close.responses_sent, 0,
        "no late application result may cross the one-Instant deadline"
    );
}

#[test]
fn positive_slow_dispatch_can_reply_inside_remaining_single_deadline() {
    let (name, mut server, dispatches) = launch(Duration::from_millis(1650), false);
    let mut client = Channel::connect(&Endpoint::new(&name).unwrap(), IO).unwrap();
    send(&mut client, 55);
    let mut output = [0u8; 1024];
    let (header, response) = client.receive(&mut output, IO).unwrap();
    assert_eq!(header.correlation_id(), 55);
    assert!(serde_json::from_slice::<WireResponse>(response).unwrap().ok);
    assert_eq!(dispatches.load(Ordering::SeqCst), 1);
    assert_eq!(server.health_snapshot().responses_sent, 1);
    server.shutdown().unwrap();
}

#[cfg(windows)]
#[test]
fn staged_assembly_and_slow_dispatch_inside_one_deadline_still_reply() {
    use std::fs::OpenOptions;
    use std::io::{Read, Write};
    use vectoripc::{MessageFlags, MessageHeader, MessageKind, decode_header, encode_header};
    unsafe extern "system" {
        #[link_name = "ProcessIdToSessionId"]
        fn process_id_to_session_id(pid: u32, sid: *mut u32) -> i32;
    }
    // ~1200ms assembly + ~1200ms dispatch = ~2400ms < one 3000ms Instant:
    // the composed positive complement to the staged suppression case.
    let (name, mut server, dispatches) = launch(Duration::from_millis(1200), false);
    let mut sid = 0u32;
    assert_ne!(
        unsafe { process_id_to_session_id(std::process::id(), &mut sid) },
        0
    );
    let pipe = format!(r"\\.\pipe\VectorIPC.{sid}.{name}");
    let mut raw = OpenOptions::new()
        .read(true)
        .write(true)
        .open(&pipe)
        .unwrap();
    let body = serde_json::to_vec(&json!({
        "version":1,"token":"r1-test-token","method":"status","params":{}
    }))
    .unwrap();
    let header = MessageHeader::new(
        MessageKind::Request,
        MessageFlags::NONE,
        task_ipc_contract::OP_STATUS,
        82,
        u32::try_from(body.len()).unwrap(),
    )
    .unwrap();
    let bytes = encode_header(&header).unwrap();
    raw.write_all(&bytes).unwrap();
    raw.write_all(&body[..1]).unwrap();
    std::thread::sleep(Duration::from_millis(1200));
    raw.write_all(&body[1..]).unwrap();
    let mut head = [0u8; 32];
    raw.read_exact(&mut head).unwrap();
    let resp_header = decode_header(&head).unwrap();
    assert_eq!(resp_header.correlation_id(), 82);
    assert_eq!(resp_header.operation(), task_ipc_contract::OP_STATUS);
    assert!(!resp_header.is_error());
    let mut resp_body = vec![0u8; resp_header.payload_size() as usize];
    raw.read_exact(&mut resp_body).unwrap();
    let parsed: WireResponse = serde_json::from_slice(&resp_body).unwrap();
    assert!(parsed.ok);
    assert_eq!(
        parsed.data.unwrap()["creationTicks"],
        "13371337133713371337"
    );
    assert_eq!(dispatches.load(Ordering::SeqCst), 1);
    let health = server.health_snapshot();
    assert_eq!(health.requests_dispatched, 1);
    assert_eq!(health.responses_sent, 1);
    server.shutdown().unwrap();
}
