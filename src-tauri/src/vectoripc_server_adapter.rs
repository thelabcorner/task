//! Opt-in Task VectorIPC server adapter. This is transport only.
//! Reuse the existing AgentAccess.dispatch_payload for authentication,
//! version checks, activity, exact process identity, and UI receipts.
//! Never create an additional sampler, collector, or application wire codec.
//! Production integration alone owns module registration and transport choice.

#[path = "vectoripc_server_adapter/health.rs"]
pub(crate) mod health;
use health::{ListenerHealth, ListenerHealthSnapshot, TerminalReason};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use task_ipc_contract::{
    error_code, method_for_operation, WireRequest, WireResponse, APP_OPERATION_MIN, ENDPOINT_TOKEN,
    MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES,
};
use vectoripc::{
    Channel, Endpoint, Error as IpcError, Message, MessageHeader, MessageKind, Server,
};

const ACCEPT_POLL: Duration = Duration::from_millis(250);
const READ_POLL: Duration = Duration::from_millis(250);
const REQUEST_BUDGET: Duration = Duration::from_secs(3);
const PENDING_BUDGET: Duration = Duration::from_secs(3);
const ENGAGED_IDLE_BUDGET: Duration = Duration::from_secs(30);
const AUTH_WINDOW: Duration = Duration::from_secs(60);
const MAX_CHANNELS: usize = 4;

/// Serialized result from the single, existing Task application dispatcher.
#[derive(Debug)]
pub(crate) struct DispatchOutcome {
    pub payload: Vec<u8>,
    pub ok: bool,
}

type AgentDispatch = dyn Fn(u64, &[u8]) -> Result<DispatchOutcome, String> + Send + Sync;

/// No credentials live in the adapter. Both callbacks come from AgentAccess.
#[derive(Clone)]
pub(crate) struct AdapterHooks {
    pub generation_live: Arc<dyn Fn(u64) -> bool + Send + Sync>,
    pub dispatch: Arc<AgentDispatch>,
}

/// Owns listener and every accepted worker; native Drop never races I/O.
pub(crate) struct AdapterSession {
    stop: Arc<AtomicBool>,
    listener: Option<JoinHandle<()>>,
    health: Arc<ListenerHealth>,
}

impl AdapterSession {
    /// Only the one sanctioned production endpoint may be bound.
    pub fn start(generation: u64, hooks: AdapterHooks) -> Result<Self, String> {
        Self::start_at(ENDPOINT_TOKEN, generation, hooks)
    }

    #[cfg(test)]
    pub(crate) fn start_for_fixture(
        endpoint: &str,
        generation: u64,
        hooks: AdapterHooks,
    ) -> Result<Self, String> {
        Self::start_at(endpoint, generation, hooks)
    }

    // Private: unit tests use unique fixture endpoints, not Task's live name.
    fn start_at(endpoint: &str, generation: u64, hooks: AdapterHooks) -> Result<Self, String> {
        if generation == 0 || !(hooks.generation_live)(generation) {
            return Err("Agent access generation not active".into());
        }
        let endpoint = Endpoint::new(endpoint).map_err(|e| format!("Invalid endpoint: {e}"))?;
        // Synchronous bind: success is the only valid readiness signal.
        let server = Server::bind(&endpoint).map_err(|e| format!("VectorIPC bind failed: {e}"))?;
        let stop = Arc::new(AtomicBool::new(false));
        let stop_listener = Arc::clone(&stop);
        let health = Arc::new(ListenerHealth::default());
        let listener_health = Arc::clone(&health);
        let panic_health = Arc::clone(&health);
        let listener = thread::Builder::new()
            .name("task-vectoripc-listener".into())
            .spawn(move || {
                // A user-supplied generation/dispatch hook may panic.
                // WorkerPool RAII first revokes and joins all native workers
                // on unwind, then we publish a durable failed listener state.
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    listener_loop(server, generation, hooks, stop_listener, listener_health)
                }));
                if result.is_err() {
                    panic_health.fail(TerminalReason::ListenerPanic, 0, 0, 0);
                }
            })
            .map_err(|e| format!("VectorIPC listener startup failed: {e}"))?;
        Ok(Self {
            stop,
            listener: Some(listener),
            health,
        })
    }

    /// Lock-free redacted snapshot. An initial successful bind is not proof
    /// the acceptor is still alive: Failed remains sticky after shutdown.
    pub(crate) fn health_snapshot(&self) -> ListenerHealthSnapshot {
        self.health.snapshot()
    }

    pub fn shutdown(&mut self) -> Result<(), String> {
        self.stop.store(true, Ordering::Release);
        self.health.begin_stop();
        if self
            .listener
            .take()
            .is_some_and(|listener| listener.join().is_err())
        {
            self.health.fail(TerminalReason::ListenerPanic, 0, 0, 0);
            return Err("VectorIPC listener panicked".into());
        }
        let snapshot = self.health.snapshot();
        if snapshot.phase == health::ListenerPhase::Failed {
            return Err(format!(
                "VectorIPC listener stopped unexpectedly ({:?})",
                snapshot.terminal_reason
            ));
        }
        self.health.stopped(TerminalReason::RequestedStop);
        Ok(())
    }
}
impl Drop for AdapterSession {
    fn drop(&mut self) {
        let _ = self.shutdown();
    }
}

fn live(generation: u64, hooks: &AdapterHooks, stop: &AtomicBool) -> bool {
    !stop.load(Ordering::Acquire) && (hooks.generation_live)(generation)
}
/// Always releases the active count, including when a worker unwinds.
struct ActiveChannel(Arc<ListenerHealth>);
impl Drop for ActiveChannel {
    fn drop(&mut self) {
        self.0.exited();
    }
}
fn tracked_channel(
    channel: Channel,
    generation: u64,
    hooks: AdapterHooks,
    stop: Arc<AtomicBool>,
    health: Arc<ListenerHealth>,
) {
    health.entered();
    let _active = ActiveChannel(Arc::clone(&health));
    channel_loop(channel, generation, hooks, stop, &health);
}

/// Owns every worker handle, including during a listener panic. Dropping a
/// JoinHandle normally detaches the native worker and is not acceptable here.
/// The guardian revokes every worker before draining and never frees a C
/// channel until its dedicated Rust I/O thread has returned.
struct WorkerPool {
    handles: Vec<JoinHandle<()>>,
    stop: Arc<AtomicBool>,
    health: Arc<ListenerHealth>,
}
impl WorkerPool {
    fn new(stop: Arc<AtomicBool>, health: Arc<ListenerHealth>) -> Self {
        Self {
            handles: Vec::with_capacity(MAX_CHANNELS),
            stop,
            health,
        }
    }
    fn len(&self) -> usize {
        self.handles.len()
    }
    fn push(&mut self, handle: JoinHandle<()>) {
        self.handles.push(handle);
    }
    fn reap_finished(&mut self) -> bool {
        let mut i = 0;
        while i < self.handles.len() {
            if self.handles[i].is_finished() {
                let worker = self.handles.swap_remove(i);
                if worker.join().is_err() {
                    self.health.fail(TerminalReason::WorkerPanic, 0, 0, 0);
                    return false;
                }
            } else {
                i += 1;
            }
        }
        true
    }
    fn join_all(&mut self) {
        // Exit conditions must wake even engaged idle channels (30s budget).
        self.stop.store(true, Ordering::Release);
        for worker in self.handles.drain(..) {
            if worker.join().is_err() {
                self.health.fail(TerminalReason::WorkerPanic, 0, 0, 0);
            }
        }
    }
}
impl Drop for WorkerPool {
    fn drop(&mut self) {
        self.join_all();
    }
}

fn listener_loop(
    mut server: Server,
    generation: u64,
    hooks: AdapterHooks,
    stop: Arc<AtomicBool>,
    health: Arc<ListenerHealth>,
) {
    let mut workers = WorkerPool::new(Arc::clone(&stop), Arc::clone(&health));
    'acceptor: while live(generation, &hooks, &stop) {
        // D18 progress proof. Every loop pass publishes progress, including
        // timeout and full-capacity paths; compare samples for liveness.
        health.acceptor_pass();
        if !workers.reap_finished() {
            break 'acceptor;
        }
        // Strict admission capacity; no fifth application worker or queue.
        if workers.len() >= MAX_CHANNELS {
            // Capacity pauses are not falsely counted as distinct clients
            // rejected: the native OS may hold one pending connection.
            health.capacity_saturated();
            thread::sleep(Duration::from_millis(20));
            continue;
        }
        match server.accept(ACCEPT_POLL) {
            Ok(channel) => {
                if !live(generation, &hooks, &stop) {
                    break;
                }
                health.accepted();
                let child_hooks = hooks.clone();
                let child_stop = Arc::clone(&stop);
                let child_health = Arc::clone(&health);
                match thread::Builder::new()
                    .name("task-vectoripc-channel".into())
                    .spawn(move || {
                        tracked_channel(channel, generation, child_hooks, child_stop, child_health);
                    }) {
                    Ok(worker) => workers.push(worker),
                    Err(_) => {
                        health.fail(TerminalReason::WorkerSpawnFailure, 0, 0, 0);
                        break;
                    }
                }
            }
            Err(e) if e.is_timeout() => {}
            Err(IpcError::Transport(e))
                if e.status() == vectoripc::Status::PeerClosed
                    && e.phase() == vectoripc::Phase::Accept =>
            {
                // Canonical vipc_server_accept has ALREADY re-created its
                // listening instance; report recovery, not a terminal fault.
                health.recovered_disconnect();
            }
            Err(e) => {
                // Explicitly expose a dead acceptor. A synchronous bind does
                // not guarantee the listener stays alive; all other errors
                // remain fatal rather than blanket retrying.
                let (status, phase, platform) = match e {
                    IpcError::Transport(t) => {
                        (t.status().to_raw(), t.phase().to_raw(), t.platform_code())
                    }
                    _ => (0, 0, 0),
                };
                if !stop.load(Ordering::Acquire) {
                    health.fail(TerminalReason::AcceptFailure, status, phase, platform);
                }
                break;
            }
        }
    }
    // Snapshot expected exit cause BEFORE WorkerPool revokes its workers.
    let reason = if stop.load(Ordering::Acquire) {
        TerminalReason::RequestedStop
    } else {
        TerminalReason::GenerationRevoked
    };
    // Every worker receives stop before join, including on accept failure;
    // no 30-second engaged idle stall or detached native I/O handles.
    workers.join_all();
    if health.snapshot().phase != health::ListenerPhase::Failed {
        health.stopped(reason);
    }
}
fn static_error(code: &str, message: &str) -> Vec<u8> {
    serde_json::to_vec(&WireResponse {
        ok: false,
        data: None,
        error: Some(task_ipc_contract::WireError::new(code, message, false)),
    })
    .expect("static error payload")
}
fn send_app_error(
    channel: &mut Channel,
    header: &MessageHeader,
    code: &str,
    description: &str,
    budget: Duration,
    generation_live: impl FnOnce() -> bool,
) -> bool {
    if header.kind() != MessageKind::Request
        || header.operation() < APP_OPERATION_MIN
        || header.correlation_id() == 0
        || !generation_live()
    {
        return false;
    }
    if let Ok(message) = Message::error_response(header.operation(), header.correlation_id()) {
        return channel
            .send(&message, &static_error(code, description), budget)
            .is_ok();
    }
    false
}
fn channel_loop(
    mut channel: Channel,
    generation: u64,
    hooks: AdapterHooks,
    stop: Arc<AtomicBool>,
    health: &ListenerHealth,
) {
    let accepted = Instant::now();
    let mut last_complete = accepted;
    let mut authenticated = false;
    let mut consecutive_failures = 0u32;
    let mut failure_window: VecDeque<Instant> = VecDeque::new();
    let mut buf = [0u8; MAX_REQUEST_BYTES];
    while live(generation, &hooks, &stop) {
        let idle = if authenticated {
            ENGAGED_IDLE_BUDGET
        } else {
            PENDING_BUDGET
        };
        let elapsed = if authenticated {
            last_complete.elapsed()
        } else {
            accepted.elapsed()
        };
        if elapsed >= idle {
            break;
        }
        match channel.wait_readable(READ_POLL.min(idle - elapsed)) {
            Ok(()) => {}
            Err(e) if e.is_timeout() => continue,
            Err(_) => break,
        }
        if !live(generation, &hooks, &stop) {
            break;
        }
        // One finite assembly deadline from first-byte readiness, never
        // destructive short polls. Pending-first-frame also obeys the
        // absolute 3s deadline measured from accept, not 3s + 3s.
        let assembly_budget = if authenticated {
            REQUEST_BUDGET
        } else {
            REQUEST_BUDGET.min(PENDING_BUDGET.saturating_sub(accepted.elapsed()))
        };
        if assembly_budget.is_zero() {
            break;
        }
        // R1: one monotonic deadline covers frame assembly, application
        // dispatch and response transmission. Never grant a fresh 3s send
        // allowance after a slow receive or slow synchronous callback.
        let request_deadline = Instant::now() + assembly_budget;
        let frame = channel.receive(&mut buf, assembly_budget);
        let (header, body) = match frame {
            Ok(frame) => frame,
            Err(IpcError::BufferTooSmall { header, .. }) => {
                // Native has drained this frame. Do not re-read or dispatch.
                health.invalid_frame();
                let remaining = request_deadline.saturating_duration_since(Instant::now());
                if !remaining.is_zero()
                    && send_app_error(
                        &mut channel,
                        &header,
                        error_code::INVALID_FRAME,
                        "Invalid or oversized request frame.",
                        remaining,
                        || live(generation, &hooks, &stop),
                    )
                {
                    health.responded();
                }
                break;
            }
            Err(_) => break,
        };
        if header.kind() != MessageKind::Request
            || header.is_error()
            || header.correlation_id() == 0
            || header.operation() < APP_OPERATION_MIN
            || body.is_empty()
        {
            health.invalid_frame();
            break;
        }

        // Enforce product op-method mapping; never invoke a different known
        // method through an unrelated operation. Unknown op is authenticated
        // by forwarding a deliberately unknown method to the old dispatcher.
        let mut rewritten = None;
        if let Ok(mut request) = serde_json::from_slice::<WireRequest>(body) {
            match method_for_operation(header.operation()) {
                Some(expected) if request.method != expected => {
                    health.invalid_frame();
                    break;
                }
                None => {
                    request.method = "__vectoripc_unknown_operation__".into();
                    let Ok(bytes) = serde_json::to_vec(&request) else {
                        health.invalid_frame();
                        break;
                    };
                    rewritten = Some(bytes);
                }
                _ => {}
            }
        }
        if !live(generation, &hooks, &stop) {
            break;
        }
        health.dispatched();
        let Ok(result) = (hooks.dispatch)(generation, rewritten.as_deref().unwrap_or(body)) else {
            break;
        };
        if result.payload.is_empty() || result.payload.len() > MAX_RESPONSE_BYTES {
            health.oversized_response();
            break;
        }
        let Ok(parsed) = serde_json::from_slice::<WireResponse>(&result.payload) else {
            health.invalid_frame();
            break;
        };
        if parsed.ok != result.ok || (!parsed.ok && parsed.error.is_none()) {
            health.invalid_frame();
            break;
        }

        let code = parsed.error.as_ref().map(|e| e.code.as_str());
        if code == Some(error_code::NOT_AUTHORIZED) {
            health.rejected_auth();
            consecutive_failures += 1;
            let now = Instant::now();
            while failure_window
                .front()
                .is_some_and(|t| now.duration_since(*t) >= AUTH_WINDOW)
            {
                failure_window.pop_front();
            }
            failure_window.push_back(now);
            if failure_window.len() >= 5 {
                break;
            } // silent independent flood limit
        } else if code != Some(error_code::VERSION_MISMATCH)
            && code != Some(error_code::INVALID_REQUEST)
        {
            authenticated = true;
            consecutive_failures = 0;
        }
        if !live(generation, &hooks, &stop) {
            break;
        }
        let message = if result.ok {
            Message::response(header.operation(), header.correlation_id())
        } else {
            Message::error_response(header.operation(), header.correlation_id())
        };
        let Ok(message) = message else { break };
        // The same absolute deadline also bounds serialization, token
        // validation and application dispatch. Expiration must CLOSE the
        // channel without emitting a late result or retrying the request.
        let send_budget = request_deadline.saturating_duration_since(Instant::now());
        if send_budget.is_zero() {
            break;
        }
        if channel
            .send(&message, &result.payload, send_budget)
            .is_err()
        {
            break;
        }
        last_complete = Instant::now();
        health.responded();
        if consecutive_failures >= 3 {
            break;
        } // third error flushed, then close
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU32;
    static UNIQUE: AtomicU32 = AtomicU32::new(1);
    const TIMEOUT: Duration = Duration::from_secs(3);

    fn setup() -> (AdapterSession, Endpoint, Arc<AtomicBool>) {
        let name = format!(
            "task-vipc-fixture-{}-{}",
            std::process::id(),
            UNIQUE.fetch_add(1, Ordering::Relaxed)
        );
        let enabled = Arc::new(AtomicBool::new(true));
        let allowed = Arc::clone(&enabled);
        let hooks = AdapterHooks {
            generation_live: Arc::new(move |generation| {
                generation == 7 && allowed.load(Ordering::Acquire)
            }),
            dispatch: Arc::new(|_, data| {
                let request: WireRequest =
                    serde_json::from_slice(data).map_err(|e| e.to_string())?;
                let (ok, code) = if request.token != "test-token" {
                    (false, error_code::NOT_AUTHORIZED)
                } else if request.method == "status" {
                    (true, "")
                } else {
                    (false, error_code::UNKNOWN_METHOD)
                };
                let response = WireResponse {
                    ok,
                    data: ok.then(|| serde_json::json!({"native":true})),
                    error: (!ok).then(|| task_ipc_contract::WireError::new(code, "fixture", false)),
                };
                Ok(DispatchOutcome {
                    ok,
                    payload: serde_json::to_vec(&response).unwrap(),
                })
            }),
        };
        let session = AdapterSession::start_at(&name, 7, hooks).unwrap();
        (session, Endpoint::new(&name).unwrap(), enabled)
    }
    fn request(
        client: &mut Channel,
        corr: u64,
        op: u32,
        method: &str,
        token: &str,
    ) -> (MessageHeader, WireResponse) {
        let payload = serde_json::to_vec(&serde_json::json!({
            "version":1,"token":token,"method":method,"params":{}
        }))
        .unwrap();
        client
            .send(&Message::request(op, corr).unwrap(), &payload, TIMEOUT)
            .unwrap();
        let mut buf = [0u8; MAX_RESPONSE_BYTES];
        let (h, data) = client.receive(&mut buf, TIMEOUT).unwrap();
        (h, serde_json::from_slice(data).unwrap())
    }

    #[test]
    fn inactive_generation_cannot_open_production_listener() {
        let hooks = AdapterHooks {
            generation_live: Arc::new(|_| false),
            dispatch: Arc::new(|_, _| Err("no dispatch".into())),
        };
        assert!(AdapterSession::start(0, hooks).is_err());
    }

    #[test]
    fn native_pipe_correlates_success_and_errors() {
        let (mut session, endpoint, _) = setup();
        let mut client = Channel::connect(&endpoint, TIMEOUT).unwrap();
        let (h, r) = request(&mut client, 10, 0x100, "status", "test-token");
        assert!(r.ok && !h.is_error());
        assert_eq!(h.correlation_id(), 10);
        let (h, r) = request(&mut client, 11, 0x100, "status", "bad");
        assert!(h.is_error());
        assert_eq!(r.error.unwrap().code, error_code::NOT_AUTHORIZED);
        let (h, r) = request(&mut client, 12, 0x109, "what", "test-token");
        assert!(h.is_error());
        assert_eq!(r.error.unwrap().code, error_code::UNKNOWN_METHOD);
        session.shutdown().unwrap();
    }

    #[test]
    fn third_unauthorized_result_is_parseable_before_close() {
        let (mut session, endpoint, _) = setup();
        let mut client = Channel::connect(&endpoint, TIMEOUT).unwrap();
        for i in 1..=3 {
            let (h, r) = request(&mut client, i, 0x100, "status", "bad");
            assert!(h.is_error());
            assert_eq!(r.error.unwrap().code, error_code::NOT_AUTHORIZED);
        }
        let mut buf = [0u8; 32];
        assert!(client.receive(&mut buf, TIMEOUT).is_err());
        session.shutdown().unwrap();
    }

    #[test]
    fn revocation_and_shutdown_settle_native_workers() {
        let (mut session, endpoint, active) = setup();
        let mut client = Channel::connect(&endpoint, TIMEOUT).unwrap();
        assert!(request(&mut client, 1, 0x100, "status", "test-token").1.ok);
        active.store(false, Ordering::Release);
        session.shutdown().unwrap();
    }

    #[test]
    fn wrong_operation_never_dispatches_other_method() {
        let (mut session, endpoint, _) = setup();
        let mut client = Channel::connect(&endpoint, TIMEOUT).unwrap();
        let data = serde_json::to_vec(&serde_json::json!({
            "version":1,"token":"test-token","method":"status","params":{}
        }))
        .unwrap();
        client
            .send(&Message::request(0x101, 99).unwrap(), &data, TIMEOUT)
            .unwrap();
        let mut buf = [0u8; 256];
        assert!(client.receive(&mut buf, TIMEOUT).is_err());
        session.shutdown().unwrap();
    }

    #[test]
    fn oversized_request_yields_single_invalid_frame_then_closes() {
        let (mut session, endpoint, _) = setup();
        let mut client = Channel::connect(&endpoint, TIMEOUT).unwrap();
        let oversized = vec![b'x'; MAX_REQUEST_BYTES + 1];
        client
            .send(&Message::request(0x100, 31).unwrap(), &oversized, TIMEOUT)
            .unwrap();
        let mut buf = [0u8; MAX_RESPONSE_BYTES];
        let (header, bytes) = client.receive(&mut buf, TIMEOUT).unwrap();
        assert!(header.is_error());
        assert_eq!(header.correlation_id(), 31);
        let response: WireResponse = serde_json::from_slice(bytes).unwrap();
        assert_eq!(response.error.unwrap().code, error_code::INVALID_FRAME);
        assert!(client.receive(&mut buf, TIMEOUT).is_err());
        session.shutdown().unwrap();
    }

    #[test]
    fn sliding_auth_window_is_not_cleared_by_success() {
        let (mut session, endpoint, _) = setup();
        let mut client = Channel::connect(&endpoint, TIMEOUT).unwrap();
        assert!(request(&mut client, 1, 0x100, "status", "bad").0.is_error());
        assert!(request(&mut client, 2, 0x100, "status", "bad").0.is_error());
        assert!(request(&mut client, 3, 0x100, "status", "test-token").1.ok);
        assert!(request(&mut client, 4, 0x100, "status", "bad").0.is_error());
        assert!(request(&mut client, 5, 0x100, "status", "bad").0.is_error());
        assert!(request(&mut client, 6, 0x100, "status", "test-token").1.ok);
        let payload = serde_json::to_vec(&serde_json::json!({
            "version":1,"token":"bad","method":"status","params":{}
        }))
        .unwrap();
        client
            .send(&Message::request(0x100, 7).unwrap(), &payload, TIMEOUT)
            .unwrap();
        let mut buf = [0u8; MAX_RESPONSE_BYTES];
        assert!(client.receive(&mut buf, TIMEOUT).is_err()); // silent fifth failure
        session.shutdown().unwrap();
    }

    #[test]
    fn response_exceeding_product_cap_is_never_emitted() {
        let name = format!(
            "task-vipc-bigresp-{}-{}",
            std::process::id(),
            UNIQUE.fetch_add(1, Ordering::Relaxed)
        );
        let hooks = AdapterHooks {
            generation_live: Arc::new(|g| g == 7),
            dispatch: Arc::new(|_, _| {
                Ok(DispatchOutcome {
                    ok: true,
                    payload: vec![b'x'; MAX_RESPONSE_BYTES + 1],
                })
            }),
        };
        let mut session = AdapterSession::start_at(&name, 7, hooks).unwrap();
        let endpoint = Endpoint::new(&name).unwrap();
        let mut client = Channel::connect(&endpoint, TIMEOUT).unwrap();
        let payload = serde_json::to_vec(&serde_json::json!({
            "version":1,"token":"test-token","method":"status","params":{}
        }))
        .unwrap();
        client
            .send(&Message::request(0x100, 55).unwrap(), &payload, TIMEOUT)
            .unwrap();
        let mut buf = [0u8; MAX_RESPONSE_BYTES];
        assert!(client.receive(&mut buf, TIMEOUT).is_err());
        session.shutdown().unwrap();
    }

    #[test]
    fn generation_revoked_during_dispatch_suppresses_response() {
        let name = format!(
            "task-vipc-revoke-{}-{}",
            std::process::id(),
            UNIQUE.fetch_add(1, Ordering::Relaxed)
        );
        let live = Arc::new(AtomicBool::new(true));
        let live_check = Arc::clone(&live);
        let live_flip = Arc::clone(&live);
        let hooks = AdapterHooks {
            generation_live: Arc::new(move |g| g == 7 && live_check.load(Ordering::Acquire)),
            dispatch: Arc::new(move |_, _| {
                live_flip.store(false, Ordering::Release);
                let response = WireResponse {
                    ok: true,
                    data: Some(serde_json::json!({"ok":true})),
                    error: None,
                };
                Ok(DispatchOutcome {
                    ok: true,
                    payload: serde_json::to_vec(&response).unwrap(),
                })
            }),
        };
        let mut session = AdapterSession::start_at(&name, 7, hooks).unwrap();
        let endpoint = Endpoint::new(&name).unwrap();
        let mut client = Channel::connect(&endpoint, TIMEOUT).unwrap();
        let payload = serde_json::to_vec(&serde_json::json!({
            "version":1,"token":"test-token","method":"status","params":{}
        }))
        .unwrap();
        client
            .send(&Message::request(0x100, 55).unwrap(), &payload, TIMEOUT)
            .unwrap();
        let mut buf = [0u8; MAX_RESPONSE_BYTES];
        assert!(client.receive(&mut buf, TIMEOUT).is_err());
        session.shutdown().unwrap();
    }
}
