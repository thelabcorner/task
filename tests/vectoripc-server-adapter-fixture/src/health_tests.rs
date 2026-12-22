//! Black-box health/terminal-state tests against the real native Task server
//! adapter and canonical Windows named-pipe transport. Synthetic app data only.

use crate::server_adapter::{
    self,
    health::{ListenerPhase, TerminalReason},
};
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use vectoripc::{Channel, Endpoint, Message};

static ID: AtomicU32 = AtomicU32::new(1);
const TIMEOUT: Duration = Duration::from_secs(3);

fn endpoint(case: &str) -> String {
    format!(
        "task-health-{}-{}-{}",
        std::process::id(),
        ID.fetch_add(1, Ordering::Relaxed),
        case
    )
}
fn session(
    id: &str,
    alive: Arc<AtomicBool>,
    invoked: Arc<AtomicUsize>,
    oversize: bool,
) -> server_adapter::AdapterSession {
    let hooks = server_adapter::AdapterHooks {
        generation_live: Arc::new(move |generation| {
            generation == 777 && alive.load(Ordering::Acquire)
        }),
        dispatch: Arc::new(move |_, bytes| {
            invoked.fetch_add(1, Ordering::SeqCst);
            let request: task_ipc_contract::WireRequest =
                serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
            let authorized = request.token == "health-fixture";
            if oversize {
                return Ok(server_adapter::DispatchOutcome {
                    payload: vec![b'X'; task_ipc_contract::MAX_RESPONSE_BYTES + 1],
                    ok: true,
                });
            }
            let response = task_ipc_contract::WireResponse {
                ok: authorized,
                data: authorized
                    .then(|| json!({"status":"ready","filetime":"13371337133713371337"})),
                error: (!authorized).then(|| {
                    task_ipc_contract::WireError::new(
                        task_ipc_contract::error_code::NOT_AUTHORIZED,
                        "Not authorized",
                        false,
                    )
                }),
            };
            Ok(server_adapter::DispatchOutcome {
                payload: serde_json::to_vec(&response).map_err(|e| e.to_string())?,
                ok: authorized,
            })
        }),
    };
    server_adapter::AdapterSession::start_for_fixture(id, 777, hooks).unwrap()
}
fn connect(id: &str) -> Channel {
    Channel::connect(&Endpoint::new(id).unwrap(), TIMEOUT).unwrap()
}
fn send(channel: &mut Channel, correlation: u64, method: &str, operation: u32, token: &str) {
    let body = serde_json::to_vec(&json!({
        "version":1,"token":token,"method":method,"params":{}
    }))
    .unwrap();
    channel
        .send(
            &Message::request(operation, correlation).unwrap(),
            &body,
            TIMEOUT,
        )
        .unwrap();
}

#[test]
fn listener_progress_sequence_advances_while_idle_then_freezes_after_shutdown() {
    let id = endpoint("progress-idle");
    let live = Arc::new(AtomicBool::new(true));
    let mut server = session(&id, Arc::clone(&live), Arc::new(AtomicUsize::new(0)), false);
    let first = server.health_snapshot();
    assert_eq!(first.phase, ListenerPhase::Listening);
    let deadline = Instant::now() + Duration::from_secs(2);
    let next = loop {
        let sample = server.health_snapshot();
        if sample.accept_sequence > first.accept_sequence {
            break sample;
        }
        assert!(
            Instant::now() < deadline,
            "bound listener made no progress on idle accept timeout"
        );
        std::thread::sleep(Duration::from_millis(15));
    };
    assert!(next.accept_sequence > first.accept_sequence);
    assert_eq!(
        next.channels_accepted, 0,
        "idle accept progress must not invent clients"
    );
    assert_eq!(next.capacity_saturated_polls, 0);
    live.store(false, Ordering::Release);
    server.shutdown().unwrap();
    let terminal = server.health_snapshot();
    assert_eq!(terminal.phase, ListenerPhase::Stopped);
    assert!(terminal.accept_sequence >= next.accept_sequence);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(
        server.health_snapshot().accept_sequence,
        terminal.accept_sequence,
        "dead listener must stop publishing progress"
    );
}

#[test]
fn accept_progress_and_capacity_pauses_remain_observable_with_four_engaged_clients() {
    let id = endpoint("progress-saturated");
    let live = Arc::new(AtomicBool::new(true));
    let mut server = session(&id, Arc::clone(&live), Arc::new(AtomicUsize::new(0)), false);
    let mut held = Vec::new();
    for idn in 1..=4_u64 {
        let mut channel = connect(&id);
        send(
            &mut channel,
            idn,
            "status",
            task_ipc_contract::OP_STATUS,
            "health-fixture",
        );
        let mut buffer = [0u8; 1024];
        let (_, body) = channel.receive(&mut buffer, TIMEOUT).unwrap();
        let answer: serde_json::Value = serde_json::from_slice(body).unwrap();
        assert_eq!(answer["ok"], true);
        held.push(channel);
    }
    let initial = server.health_snapshot();
    assert_eq!(initial.channels_active, 4);
    assert_eq!(initial.channels_accepted, 4);
    let deadline = Instant::now() + Duration::from_secs(2);
    let later = loop {
        let snap = server.health_snapshot();
        if snap.capacity_saturated_polls > initial.capacity_saturated_polls
            && snap.accept_sequence > initial.accept_sequence
        {
            break snap;
        }
        assert!(
            Instant::now() < deadline,
            "capacity-full listener made no progress"
        );
        std::thread::sleep(Duration::from_millis(10));
    };
    assert!(later.capacity_saturated_polls > initial.capacity_saturated_polls);
    assert_eq!(later.channels_accepted, 4);
    // Counters mean capacity-loop pauses, NOT number of distinct denied peers.
    live.store(false, Ordering::Release);
    server.shutdown().unwrap();
    let stopped = server.health_snapshot();
    assert_eq!(stopped.channels_active, 0);
    assert_eq!(stopped.channels_finished, 4);
    drop(held);
}

#[test]
fn native_listener_snapshots_report_work_without_exposing_credentials() {
    let id = endpoint("normal");
    let live = Arc::new(AtomicBool::new(true));
    let invocations = Arc::new(AtomicUsize::new(0));
    let mut server = session(&id, Arc::clone(&live), Arc::clone(&invocations), false);
    assert_eq!(server.health_snapshot().phase, ListenerPhase::Listening);
    let mut channel = connect(&id);

    send(
        &mut channel,
        1,
        "status",
        task_ipc_contract::OP_STATUS,
        "wrong-token",
    );
    let mut bytes = [0u8; task_ipc_contract::MAX_RESPONSE_BYTES];
    let (_, unauthorized) = channel.receive(&mut bytes, TIMEOUT).unwrap();
    let error: serde_json::Value = serde_json::from_slice(unauthorized).unwrap();
    assert_eq!(error["error"]["code"], "NOT_AUTHORIZED");

    send(
        &mut channel,
        2,
        "status",
        task_ipc_contract::OP_STATUS,
        "health-fixture",
    );
    let (_, ok) = channel.receive(&mut bytes, TIMEOUT).unwrap();
    let result: serde_json::Value = serde_json::from_slice(ok).unwrap();
    assert_eq!(result["data"]["filetime"], "13371337133713371337");
    assert_eq!(invocations.load(Ordering::SeqCst), 2);

    let health = server.health_snapshot();
    assert_eq!(health.phase, ListenerPhase::Listening);
    assert_eq!(health.terminal_reason, TerminalReason::None);
    assert_eq!(health.channels_accepted, 1);
    assert_eq!(health.channels_active, 1);
    assert_eq!(health.requests_dispatched, 2);
    assert_eq!(health.responses_sent, 2);
    assert_eq!(health.authentication_rejections, 1);
    assert_eq!(health.oversized_responses, 0);
    // No debug-visible secret or Task method/params/request payloads.
    let redacted = format!("{health:?}");
    assert!(!redacted.contains("wrong-token"));
    assert!(!redacted.contains("health-fixture"));
    assert!(!redacted.contains("13371337133713371337"));
    live.store(false, Ordering::Release);
    server.shutdown().unwrap();
    let after = server.health_snapshot();
    assert_eq!(after.phase, ListenerPhase::Stopped);
    assert_eq!(after.terminal_reason, TerminalReason::RequestedStop);
    assert_eq!(after.channels_active, 0);
    assert_eq!(after.channels_finished, 1);
}

#[test]
fn unrequested_generation_revocation_is_visible_before_owner_shutdown() {
    let id = endpoint("revoked");
    let live = Arc::new(AtomicBool::new(true));
    let mut server = session(&id, Arc::clone(&live), Arc::new(AtomicUsize::new(0)), false);
    assert_eq!(server.health_snapshot().phase, ListenerPhase::Listening);
    live.store(false, Ordering::Release);
    // Listener must notice without an operator calling shutdown(), and
    // must expose that generation was revoked instead of reporting live.
    let deadline = Instant::now() + Duration::from_secs(2);
    while server.health_snapshot().phase != ListenerPhase::Stopped && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    let terminal = server.health_snapshot();
    assert_eq!(terminal.phase, ListenerPhase::Stopped);
    assert_eq!(terminal.terminal_reason, TerminalReason::GenerationRevoked);
    server.shutdown().unwrap();
    assert_eq!(
        server.health_snapshot().terminal_reason,
        TerminalReason::GenerationRevoked
    );
}

#[test]
fn oversized_application_response_never_emitted_and_is_counted() {
    let id = endpoint("oversize");
    let live = Arc::new(AtomicBool::new(true));
    let invoked = Arc::new(AtomicUsize::new(0));
    let mut server = session(&id, Arc::clone(&live), Arc::clone(&invoked), true);
    let mut channel = connect(&id);
    send(
        &mut channel,
        1,
        "status",
        task_ipc_contract::OP_STATUS,
        "health-fixture",
    );
    let mut bytes = [0u8; 1024];
    assert!(
        channel.receive(&mut bytes, TIMEOUT).is_err(),
        "oversize app body must not be emitted"
    );
    let snap = server.health_snapshot();
    assert_eq!(snap.requests_dispatched, 1);
    assert_eq!(snap.oversized_responses, 1);
    assert_eq!(snap.responses_sent, 0);
    assert_eq!(invoked.load(Ordering::SeqCst), 1);
    live.store(false, Ordering::Release);
    server.shutdown().unwrap();
}

#[test]
fn operation_method_mismatch_never_dispatches_and_is_counted() {
    let id = endpoint("mismatch");
    let live = Arc::new(AtomicBool::new(true));
    let invoked = Arc::new(AtomicUsize::new(0));
    let mut server = session(&id, Arc::clone(&live), Arc::clone(&invoked), false);
    let mut channel = connect(&id);
    send(
        &mut channel,
        1,
        "status",
        task_ipc_contract::OP_INSPECT_PROCESS,
        "health-fixture",
    );
    let mut bytes = [0u8; 1024];
    assert!(channel.receive(&mut bytes, TIMEOUT).is_err());
    let snap = server.health_snapshot();
    assert_eq!(snap.invalid_frames, 1);
    assert_eq!(snap.requests_dispatched, 0);
    assert_eq!(invoked.load(Ordering::SeqCst), 0);
    live.store(false, Ordering::Release);
    server.shutdown().unwrap();
}

#[test]
fn listener_hook_panic_is_visible_as_failed_without_detached_workers() {
    let id = endpoint("listener-panic");
    let panic_now = Arc::new(AtomicBool::new(false));
    let should_panic = Arc::clone(&panic_now);
    let hooks = server_adapter::AdapterHooks {
        generation_live: Arc::new(move |_| {
            assert!(
                !should_panic.load(Ordering::Acquire),
                "synthetic listener hook panic"
            );
            true
        }),
        dispatch: Arc::new(|_, _| unreachable!("no application request")),
    };
    let mut session = server_adapter::AdapterSession::start_for_fixture(&id, 777, hooks).unwrap();
    assert_eq!(session.health_snapshot().phase, ListenerPhase::Listening);
    panic_now.store(true, Ordering::Release);
    let deadline = Instant::now() + Duration::from_secs(2);
    while session.health_snapshot().phase != ListenerPhase::Failed && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    let snapshot = session.health_snapshot();
    assert_eq!(snapshot.phase, ListenerPhase::Failed);
    assert_eq!(snapshot.terminal_reason, TerminalReason::ListenerPanic);
    assert_eq!(snapshot.channels_active, 0);
    assert!(
        session.shutdown().is_err(),
        "owner cannot silently report healthy shutdown"
    );
    assert_eq!(session.health_snapshot().phase, ListenerPhase::Failed);
}

#[test]
fn panicking_dispatch_worker_is_reaped_and_listener_faults_closed() {
    let id = endpoint("worker-panic");
    let hooks = server_adapter::AdapterHooks {
        generation_live: Arc::new(|generation| generation == 777),
        dispatch: Arc::new(|_, _| panic!("synthetic dispatcher panic")),
    };
    let mut session = server_adapter::AdapterSession::start_for_fixture(&id, 777, hooks).unwrap();
    let mut client = connect(&id);
    send(
        &mut client,
        1,
        "status",
        task_ipc_contract::OP_STATUS,
        "health-fixture",
    );
    let mut buf = [0u8; 1024];
    assert!(client.receive(&mut buf, TIMEOUT).is_err());

    let deadline = Instant::now() + Duration::from_secs(2);
    while session.health_snapshot().phase != ListenerPhase::Failed && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    let failure = session.health_snapshot();
    assert_eq!(failure.phase, ListenerPhase::Failed);
    assert_eq!(failure.terminal_reason, TerminalReason::WorkerPanic);
    assert_eq!(failure.requests_dispatched, 1);
    assert_eq!(
        failure.channels_active, 0,
        "panicked native worker guard must release its count"
    );
    assert_eq!(failure.channels_finished, 1);
    assert!(session.shutdown().is_err());
}
