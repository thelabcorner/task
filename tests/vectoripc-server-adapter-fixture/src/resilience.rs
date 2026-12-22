//! Coordinator-owned Task native cross-process resilience matrix.
//!
//! This is deliberately separate from the canonical C-level fault injection
//! lane (vector-ipc/tests/transport_faults.c) and the integration and
//! performance agents' Task production entrypoints/benchmarks.
//!
//! Every endpoint is unique, every timer finite, no actual Task process,
//! OS privilege changes, user credential, or live process enumeration.

use crate::{server_adapter, vector_ipc_client, vector_ipc_native_link};
use serde_json::{Value, json};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use task_ipc_contract::{WireError, WireRequest, WireResponse, error_code};
use vector_ipc_client::{
    AppOperations, BlockingChannel, BlockingLinkFactory, ClientConfig, LinkError,
    TransportSelection, VectorIpcClient,
};
use vectoripc::{Channel, Endpoint, Message, MessageHeader, MessageKind};

static NEXT: AtomicU32 = AtomicU32::new(1);
const TIMEOUT: Duration = Duration::from_secs(3);

fn unique(tag: &str) -> String {
    format!(
        "task-vipc-resilience-{}-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed),
        tag
    )
}

fn server(
    endpoint: &str,
    generation: u64,
    token: &str,
    dispatch_count: Arc<AtomicUsize>,
) -> (server_adapter::AdapterSession, Arc<AtomicBool>) {
    let enabled = Arc::new(AtomicBool::new(true));
    let enabled_probe = Arc::clone(&enabled);
    let expected_token = token.to_owned();
    let hooks = server_adapter::AdapterHooks {
        generation_live: Arc::new(move |g| {
            g == generation && enabled_probe.load(Ordering::Acquire)
        }),
        dispatch: Arc::new(move |g, bytes| {
            assert_eq!(g, generation);
            let request: WireRequest =
                serde_json::from_slice(bytes).map_err(|err| err.to_string())?;
            let (ok, code) = if request.version != 1 {
                (false, error_code::VERSION_MISMATCH)
            } else if request.token != expected_token {
                (false, error_code::NOT_AUTHORIZED)
            } else if request.method == "status" {
                dispatch_count.fetch_add(1, Ordering::Relaxed);
                (true, "")
            } else {
                (false, error_code::UNKNOWN_METHOD)
            };
            let response = WireResponse {
                ok,
                data: ok.then(|| json!({"ready":true,"sampled":false})),
                error: (!ok).then(|| WireError::new(code, "synthetic-fixture", false)),
            };
            Ok(server_adapter::DispatchOutcome {
                payload: serde_json::to_vec(&response).map_err(|e| e.to_string())?,
                ok,
            })
        }),
    };
    let session =
        server_adapter::AdapterSession::start_for_fixture(endpoint, generation, hooks).unwrap();
    (session, enabled)
}

fn request(
    channel: &mut Channel,
    correlation: u64,
    operation: u32,
    method: &str,
    token: &str,
    version: u32,
) -> (MessageHeader, WireResponse) {
    let payload = serde_json::to_vec(&json!({
        "version":version,"token":token,"method":method,"params":{}
    }))
    .unwrap();
    channel
        .send(
            &Message::request(operation, correlation).unwrap(),
            &payload,
            TIMEOUT,
        )
        .unwrap();
    let mut buf = [0u8; task_ipc_contract::MAX_RESPONSE_BYTES];
    let (header, response) = channel.receive(&mut buf, TIMEOUT).unwrap();
    let result: WireResponse = serde_json::from_slice(response).unwrap();
    assert_eq!(header.kind(), MessageKind::Response);
    assert_eq!(header.correlation_id(), correlation);
    assert_eq!(header.operation(), operation);
    assert_eq!(header.is_error(), !result.ok);
    (header, result)
}

#[test]
fn four_persistent_native_connections_concurrently_exchange_128_correlated_requests() {
    let endpoint = unique("parallel");
    let calls = Arc::new(AtomicUsize::new(0));
    let (mut session, enabled) = server(&endpoint, 37, "seed", Arc::clone(&calls));
    let mut workers = Vec::new();
    let barrier = Arc::new(std::sync::Barrier::new(4));
    for lane in 0..4u64 {
        let endpoint = Endpoint::new(&endpoint).unwrap();
        let barrier = Arc::clone(&barrier);
        workers.push(std::thread::spawn(move || {
            let mut channel = Channel::connect(&endpoint, TIMEOUT).unwrap();
            barrier.wait();
            for sequence in 1..=32u64 {
                let correlation = lane * 1000 + sequence;
                let (_, result) = request(
                    &mut channel,
                    correlation,
                    task_ipc_contract::OP_STATUS,
                    "status",
                    "seed",
                    1,
                );
                assert!(result.ok, "lane={lane}, seq={sequence}");
            }
        }));
    }
    for worker in workers {
        worker
            .join()
            .expect("native concurrent worker must not panic");
    }
    assert_eq!(calls.load(Ordering::Relaxed), 128);
    enabled.store(false, Ordering::Release);
    session.shutdown().unwrap();
    let health = session.health_snapshot();
    assert_eq!(health.channels_accepted, 4);
    assert_eq!(health.channels_active, 0);
    assert_eq!(health.channels_finished, 4);
    assert_eq!(health.requests_dispatched, 128);
    assert_eq!(health.responses_sent, 128);
    assert_eq!(
        health.terminal_reason,
        server_adapter::health::TerminalReason::RequestedStop
    );
}

#[test]
fn singleton_rejects_duplicate_bind_and_rebind_rotates_authority() {
    let endpoint = unique("rotation");
    let calls = Arc::new(AtomicUsize::new(0));
    let (mut first, live1) = server(&endpoint, 101, "prior-token", Arc::clone(&calls));
    let mut old_channel = Channel::connect(&Endpoint::new(&endpoint).unwrap(), TIMEOUT).unwrap();
    assert!(
        request(
            &mut old_channel,
            1,
            task_ipc_contract::OP_STATUS,
            "status",
            "prior-token",
            1
        )
        .1
        .ok
    );
    // Canonical singleton: second bind must fail rather than replacing the
    // old instance or silently changing its endpoint.
    let alternative_hooks = server_adapter::AdapterHooks {
        generation_live: Arc::new(|g| g == 102),
        dispatch: Arc::new(|_, _| Err("no dispatch on double bind".to_owned())),
    };
    assert!(
        server_adapter::AdapterSession::start_for_fixture(&endpoint, 102, alternative_hooks)
            .is_err()
    );

    live1.store(false, Ordering::Release);
    first.shutdown().unwrap();
    drop(old_channel);

    let (mut second, live2) = server(&endpoint, 102, "rotated-token", Arc::clone(&calls));
    let mut new_channel = Channel::connect(&Endpoint::new(&endpoint).unwrap(), TIMEOUT).unwrap();
    let (_, denied) = request(
        &mut new_channel,
        2,
        task_ipc_contract::OP_STATUS,
        "status",
        "prior-token",
        1,
    );
    assert_eq!(denied.error.unwrap().code, error_code::NOT_AUTHORIZED);
    assert!(
        request(
            &mut new_channel,
            3,
            task_ipc_contract::OP_STATUS,
            "status",
            "rotated-token",
            1
        )
        .1
        .ok
    );
    assert_eq!(calls.load(Ordering::Relaxed), 2);
    live2.store(false, Ordering::Release);
    second.shutdown().unwrap();
}

#[test]
fn shutdown_drains_four_idle_engaged_channels_without_detached_native_handles() {
    let endpoint = unique("idle");
    let (mut session, enabled) = server(&endpoint, 113, "seed", Arc::new(AtomicUsize::new(0)));
    let mut held = Vec::new();
    for n in 1..=4 {
        let mut channel = Channel::connect(&Endpoint::new(&endpoint).unwrap(), TIMEOUT).unwrap();
        assert!(
            request(
                &mut channel,
                n,
                task_ipc_contract::OP_STATUS,
                "status",
                "seed",
                1
            )
            .1
            .ok
        );
        held.push(channel);
    }
    let start = Instant::now();
    enabled.store(false, Ordering::Release);
    session.shutdown().unwrap();
    // This is a permissive regression bound to avoid CI noise. It is NOT
    // certification of the stricter H6 600ms idle disable SLA.
    assert!(
        start.elapsed() < Duration::from_secs(3),
        "idle native shutdown exceeded 3s regression budget: {:?}",
        start.elapsed()
    );
    for mut channel in held {
        // Peer has closed its native handle; no stale valid response may be
        // manufactured. Send may fail immediately or receive may fail.
        let payload = serde_json::to_vec(&json!({
            "version":1,"token":"seed","method":"status","params":{}
        }))
        .unwrap();
        let valid = Message::request(task_ipc_contract::OP_STATUS, 999).unwrap();
        if channel
            .send(&valid, &payload, Duration::from_millis(250))
            .is_ok()
        {
            let mut buf = [0u8; 1024];
            assert!(
                channel
                    .receive(&mut buf, Duration::from_millis(250))
                    .is_err()
            );
        }
    }
}

#[test]
fn unknown_application_operation_still_requires_auth_and_does_not_poison_channel() {
    let endpoint = unique("unknown");
    let counter = Arc::new(AtomicUsize::new(0));
    let (mut server, enabled) = server(&endpoint, 127, "token", Arc::clone(&counter));
    let mut channel = Channel::connect(&Endpoint::new(&endpoint).unwrap(), TIMEOUT).unwrap();
    let (_, denied) = request(&mut channel, 1, 0x109, "anything", "wrong", 1);
    assert_eq!(denied.error.unwrap().code, error_code::NOT_AUTHORIZED);
    let (_, unknown) = request(&mut channel, 2, 0x109, "anything", "token", 1);
    assert_eq!(unknown.error.unwrap().code, error_code::UNKNOWN_METHOD);
    assert!(
        request(
            &mut channel,
            3,
            task_ipc_contract::OP_STATUS,
            "status",
            "token",
            1
        )
        .1
        .ok
    );
    assert_eq!(counter.load(Ordering::Relaxed), 1);
    enabled.store(false, Ordering::Release);
    server.shutdown().unwrap();
}

#[test]
fn fifth_request_never_dispatches_while_four_engaged_channels_hold_capacity() {
    let endpoint = unique("capacity");
    let count = Arc::new(AtomicUsize::new(0));
    let (mut server, enabled) = server(&endpoint, 141, "seed", Arc::clone(&count));
    let endpoint_token = Endpoint::new(&endpoint).unwrap();

    // Finish one real request on each of four channels to ensure these are
    // accepted, engaged workers (not merely connected standby pipe handles).
    let mut held = Vec::new();
    for correlation in 1..=4 {
        let mut client = Channel::connect(&endpoint_token, TIMEOUT).unwrap();
        assert!(
            request(
                &mut client,
                correlation,
                task_ipc_contract::OP_STATUS,
                "status",
                "seed",
                1,
            )
            .1
            .ok
        );
        held.push(client);
    }
    assert_eq!(count.load(Ordering::Relaxed), 4);

    // The canonical native listener may expose one pending pipe instance
    // while our application accept loop is capacity-gated; connecting does
    // NOT authorize a fifth dispatch. This avoids assuming transport
    // connect and application acceptance are the same event.
    match Channel::connect(&endpoint_token, Duration::from_millis(300)) {
        Ok(mut fifth) => {
            let payload = serde_json::to_vec(&json!({
                "version":1,"token":"seed","method":"status","params":{}
            }))
            .unwrap();
            if fifth
                .send(
                    &Message::request(task_ipc_contract::OP_STATUS, 5).unwrap(),
                    &payload,
                    Duration::from_millis(300),
                )
                .is_ok()
            {
                // Non-destructive wait; do NOT call receive with a too-short
                // timeout, which would poison a partly transmitted frame.
                assert!(
                    fifth.wait_readable(Duration::from_millis(200)).is_err(),
                    "fifth channel must not obtain a response while four workers are held",
                );
            }
        }
        Err(error) => {
            let status = error.as_transport().map(|e| e.status());
            assert!(
                matches!(
                    status,
                    Some(vectoripc::Status::EndpointBusy)
                        | Some(vectoripc::Status::EndpointNotFound)
                        | Some(vectoripc::Status::Timeout),
                ),
                "unexpected native attach failure while capacity full: {error}",
            );
        }
    }
    assert_eq!(
        count.load(Ordering::Relaxed),
        4,
        "application dispatched a fifth request while 4 workers were engaged",
    );
    // Shutdown does not depend on the queued or nonaccepted fifth request.
    enabled.store(false, Ordering::Release);
    server.shutdown().unwrap();
    drop(held);
}

#[cfg(windows)]
#[test]
fn partial_native_header_does_not_block_healthy_client_or_escape_assembly_deadline() {
    use std::fs::OpenOptions;
    use std::io::Write;
    unsafe extern "system" {
        #[link_name = "ProcessIdToSessionId"]
        fn process_id_to_session_id(pid: u32, sid: *mut u32) -> i32;
    }
    let endpoint = unique("partial-header");
    let calls = Arc::new(AtomicUsize::new(0));
    let (mut session, enabled) = server(&endpoint, 149, "seed", Arc::clone(&calls));
    let mut sid = 0u32;
    assert_ne!(
        unsafe { process_id_to_session_id(std::process::id(), &mut sid) },
        0
    );
    let name = format!(r"\\.\pipe\VectorIPC.{sid}.{endpoint}");
    let mut partial = OpenOptions::new()
        .read(true)
        .write(true)
        .open(&name)
        .expect("raw client of own test endpoint");
    partial
        .write_all(b"VI")
        .expect("write truncated VIPC header");
    let start = Instant::now();
    let mut good = Channel::connect(&Endpoint::new(&endpoint).unwrap(), TIMEOUT).unwrap();
    assert!(
        request(
            &mut good,
            1,
            task_ipc_contract::OP_STATUS,
            "status",
            "seed",
            1
        )
        .1
        .ok
    );
    assert!(
        start.elapsed() < Duration::from_secs(2),
        "partial peer blocked healthy request"
    );
    std::thread::sleep(Duration::from_millis(3200));
    assert_eq!(
        calls.load(Ordering::Relaxed),
        1,
        "partial header reached app dispatch"
    );
    assert!(
        request(
            &mut good,
            2,
            task_ipc_contract::OP_STATUS,
            "status",
            "seed",
            1
        )
        .1
        .ok
    );
    drop(partial);
    enabled.store(false, Ordering::Release);
    session.shutdown().unwrap();
}

#[cfg(windows)]
#[test]
fn ghost_clients_disconnect_before_accept_without_permanently_killing_listener() {
    use std::fs::OpenOptions;
    unsafe extern "system" {
        #[link_name = "ProcessIdToSessionId"]
        fn process_id_to_session_id(pid: u32, sid: *mut u32) -> i32;
    }
    let endpoint = unique("ghost");
    let (mut server, enabled) = server(&endpoint, 157, "seed", Arc::new(AtomicUsize::new(0)));
    let mut sid = 0u32;
    assert_ne!(
        unsafe { process_id_to_session_id(std::process::id(), &mut sid) },
        0
    );
    let name = format!(r"\\.\pipe\VectorIPC.{sid}.{endpoint}");
    let mut opened = 0usize;
    for _ in 0..96 {
        match OpenOptions::new().read(true).write(true).open(&name) {
            Ok(ghost) => {
                opened += 1;
                // Close immediately, perhaps before the native acceptor can
                // capture peer identity (the canonical recoverable case).
                drop(ghost);
            }
            Err(e) if matches!(e.raw_os_error(), Some(231) | Some(2)) => {
                // All native instances may be occupied; the app holds zero
                // separate backlog, so only bounded external retry is valid.
            }
            Err(e) => panic!("unexpected native ghost attach failure: {e}"),
        }
        std::thread::sleep(Duration::from_millis(2));
    }
    assert!(opened > 0, "did not exercise any ghost peer");
    // A *healthy new* channel MUST remain serviceable on the SAME listener.
    let mut client = Channel::connect(&Endpoint::new(&endpoint).unwrap(), TIMEOUT)
        .expect("native listener must survive benign preaccept disconnects");
    assert!(
        request(
            &mut client,
            1,
            task_ipc_contract::OP_STATUS,
            "status",
            "seed",
            1
        )
        .1
        .ok
    );
    enabled.store(false, Ordering::Release);
    server.shutdown().unwrap();
}

// Cross-process child entrypoint reuses the existing tested synthetic Task
// server from cross_layer_tests::native_server_child_entry. Only a child
// belonging to this test suite is ever killed; no installed Task executable
// or user process is touched.
struct ChildFixture {
    child: Child,
    dir: std::path::PathBuf,
}
impl ChildFixture {
    fn spawn(endpoint: &str) -> Self {
        let dir = std::env::temp_dir().join(unique("childscratch"));
        std::fs::create_dir(&dir).unwrap();
        let ready = dir.join("ready");
        let stop = dir.join("stop");
        let child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "cross_layer_tests::native_server_child_entry",
                "--nocapture",
            ])
            .env("TASK_VIPC_FIXTURE_ENDPOINT", endpoint)
            .env("TASK_VIPC_FIXTURE_READY_FILE", &ready)
            .env("TASK_VIPC_FIXTURE_STOP_FILE", &stop)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn isolated native fixture server");
        let mut fixture = Self { child, dir };
        let deadline = Instant::now() + Duration::from_secs(8);
        while !ready.exists() && Instant::now() < deadline {
            if let Some(status) = fixture.child.try_wait().unwrap() {
                panic!("separate fixture server died before ready: {status}");
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        assert!(
            ready.exists(),
            "separate fixture server never bound endpoint"
        );
        fixture
    }

    fn terminate_for_test(&mut self) {
        self.child
            .kill()
            .expect("kill only this controlled fixture child");
        let _ = self.child.wait().expect("reap controlled fixture child");
    }
}
impl Drop for ChildFixture {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

struct RedirectFactory {
    endpoint: String,
}
impl BlockingLinkFactory for RedirectFactory {
    fn connect(&self, expected: &str, ms: u32) -> Result<Box<dyn BlockingChannel>, LinkError> {
        assert_eq!(expected, task_ipc_contract::ENDPOINT_TOKEN);
        vector_ipc_native_link::NativeLinkFactory.connect(&self.endpoint, ms)
    }
}
fn client(endpoint: &str) -> VectorIpcClient {
    VectorIpcClient::new(
        ClientConfig {
            config_version: 1,
            transport: TransportSelection::VectorIpc,
            token: "a".repeat(64),
            legacy_pipe: None,
            vipc_endpoint: Some(task_ipc_contract::ENDPOINT_TOKEN.to_owned()),
            operations: AppOperations::proposed(),
            timeout: Duration::from_secs(3),
        },
        RedirectFactory {
            endpoint: endpoint.to_owned(),
        },
    )
    .unwrap()
}

#[tokio::test]
async fn abrupt_separate_server_process_death_never_silently_recovers_old_request() {
    let endpoint = unique("crash");
    let mut first = ChildFixture::spawn(&endpoint);
    let first_pid = first.child.id();
    let stale_client = client(&endpoint);
    assert_eq!(
        stale_client.execute("status", json!({})).await.unwrap()["ready"],
        true
    );
    first.terminate_for_test();
    // The old process is *gone*. A request to the stale channel must fail,
    // and the MCP client must not invent a result or replay on a replacement.
    let after_crash = stale_client.execute("status", json!({})).await;
    assert!(
        after_crash.is_err(),
        "stale channel falsely survived child crash"
    );
    stale_client.close().await;

    // Explicit fresh client after a fresh OS process bind is a *new request*,
    // not an invisible retry of the ambiguous earlier request.
    let mut second = ChildFixture::spawn(&endpoint);
    assert_ne!(first_pid, second.child.id());
    let restarted = client(&endpoint);
    let response: Value = restarted.execute("status", json!({})).await.unwrap();
    assert_eq!(response["ready"], true);
    restarted.close().await;
    second.terminate_for_test();
}
