//! `vectoripc_engine_lifecycle` — independent engine lifecycle seam (PROTOTYPE).
//!
//! Ownership: swarm lane `engine-lifecycle`, exclusive path
//! `task/src-tauri/src/vectoripc_engine_lifecycle.rs`. This module is
//! **not wired** into `lib.rs` and changes no default application
//! lifecycle; integration owns any future wiring. It is compiled and
//! tested standalone (`rustc --test`), see
//! `task/docs/coordination/vectoripc/engine-lifecycle.md`.
//!
//! Design basis (architecture contract §§5–7, normative H5/H6):
//! - The transport owns framing/deadlines; product lifecycle policy lives
//!   above it (VectorIPC ARCHITECTURE §6). This seam is that policy layer
//!   for one engine incarnation: spawn/listen/close/destroy hooks are
//!   injected by a future adapter; the state machine decides when they
//!   may legally run.
//! - Destroy must never race an in-flight accept/operation: `request_stop`
//!   closes the listener immediately but defers the destroy hook until
//!   accepts, operations, and the single collector lease have drained —
//!   the finite accept poll (H6: 250 ms) is the shutdown boundary.
//! - UI presence is an axis orthogonal to engine state: minimized/hidden
//!   or closed UI never starts, stops, or destroys the engine. Only an
//!   explicit stop/destroy ends an incarnation.
//! - Exactly one authoritative collector per incarnation (single-sampler
//!   authority): a second lease acquisition is refused, and the lease
//!   counts as in-flight work for shutdown.
//! - Three generations are never conflated: engine-incarnation
//!   [`Handle::generation`] here, Task `Snapshot.sequence` poll cursors,
//!   and the recorder epoch. A handle is an incarnation tag, **not** a
//!   credential: application auth (the per-request payload token) stays
//!   in the product layer above the transport.
//!
//! Threading/prototype contract: public methods serialize on an internal
//! mutex and may be called from control and worker threads concurrently
//! (operation guards may be dropped from any thread). Hooks run while
//! the lock is held and must be cheap, non-blocking, and must not call
//! back into engine mutators. A production adapter must additionally
//! bound every worker with finite deadlines: a poisoned (`Failed`)
//! incarnation drains only as real operations return, and stop latency
//! is bounded by the accept poll plus those host deadlines (H6).

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

fn next_instance_id() -> u64 {
    // Prototype identity source. A production seam would use a host-
    // supplied id. Identity only, never a credential.
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::SeqCst)
}

fn timeout_valid(ms: u32) -> bool {
    // Finite deadlines are mandatory (H6): 1ms..=24h. Zero would mean an
    // unbounded accept poll and remove the shutdown boundary.
    ms >= 1 && ms <= 24 * 60 * 60 * 1000
}

/// Lifecycle states of one engine incarnation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    /// Never started.
    Idle,
    /// Spawn/listen hooks are running.
    Starting,
    /// Accepting/serving; operations may begin.
    Ready,
    /// Stop requested: listener closed, in-flight work draining.
    Draining,
    /// Drain complete; destroy hook running.
    Stopping,
    /// Destroyed cleanly; may start again under a new generation.
    Stopped,
    /// Poisoned/failed; must stop/destroy before restart.
    Failed,
}

/// Outcome of a lifecycle call. `BusyInflight` on destroy means the state
/// is unchanged and the destroy hook never ran.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Ok,
    InvalidTransition,
    BusyInflight,
    StaleGeneration,
    InvalidTimeout,
    HookFailed,
}

/// UI presence — orthogonal to [`State`]. Closing the UI window is not an
/// intentional application shutdown.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UiPresence {
    Visible,
    Minimized,
    Closed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CadencePolicy {
    Foreground,
    Reduced,
}

/// Product policy supplied by the future adapter. Defaults mirror the
/// frozen H6 numbers (accept poll 250 ms, operation 3000 ms) and Task
/// cadence defaults (900 ms foreground, 8 s minimized-reduced).
#[derive(Clone, Copy, Debug)]
pub struct Config {
    pub accept_timeout_ms: u32,
    pub operation_timeout_ms: u32,
    /// Recorder is opt-in product policy; default off.
    pub recorder_opt_in: bool,
    pub visible_interval_ms: u32,
    pub minimized_interval_ms: u32,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            accept_timeout_ms: 250,
            operation_timeout_ms: 3000,
            recorder_opt_in: false,
            visible_interval_ms: 900,
            minimized_interval_ms: 8000,
        }
    }
}

/// Copyable incarnation tag. Equality on `(instance_id, generation)`
/// identifies one start/stop cycle. Not a capability, not a secret.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Handle {
    pub instance_id: u64,
    pub generation: u64,
}

/// Host-adapter hooks. Cheap and non-blocking; must not call engine
/// mutators (they run under the engine lock in this prototype).
pub trait Hooks: Send + Sync {
    fn spawn(&self) -> bool {
        true
    }
    fn listen(&self) -> bool {
        true
    }
    fn close_listener(&self) {}
    fn destroy(&self) -> bool {
        true
    }
    fn on_transition(&self, _from: State, _to: State) {}
}

struct Inner {
    config: Config,
    instance_id: u64,
    generation: u64,
    state: State,
    inflight_ops: u32,
    inflight_accepts: u32,
    collector_held: bool,
    ui_presence: UiPresence,
    ui_efficient: bool,
    last_status: Status,
}

impl Inner {
    fn is_current(&self, h: &Handle) -> bool {
        h.instance_id == self.instance_id && h.generation == self.generation && self.generation != 0
    }
}

fn set_state(inner: &mut Inner, hooks: &dyn Hooks, next: State) {
    if next == inner.state {
        return;
    }
    let prev = inner.state;
    inner.state = next;
    hooks.on_transition(prev, next);
}

fn finish_stop(inner: &mut Inner, hooks: &dyn Hooks) -> Result<(), Status> {
    set_state(inner, hooks, State::Stopping);
    if hooks.destroy() {
        set_state(inner, hooks, State::Stopped);
        Ok(())
    } else {
        set_state(inner, hooks, State::Failed);
        Err(Status::HookFailed)
    }
}

fn maybe_finish(inner: &mut Inner, hooks: &dyn Hooks) -> Result<(), Status> {
    if inner.state == State::Draining
        && inner.inflight_ops == 0
        && inner.inflight_accepts == 0
        && !inner.collector_held
    {
        finish_stop(inner, hooks)
    } else {
        Ok(())
    }
}

/// RAII in-flight operation counter. Dropping the last guard during
/// `Draining` finalizes the stop. May be dropped from any thread.
pub struct OperationGuard {
    inner: Arc<Mutex<Inner>>,
    hooks: Arc<dyn Hooks>,
    handle: Handle,
    active: bool,
}

impl OperationGuard {
    pub fn active(&self) -> bool {
        self.active
    }
}

impl Drop for OperationGuard {
    fn drop(&mut self) {
        if !self.active {
            return;
        }
        self.active = false;
        let mut inner = lock(&self.inner);
        if inner.is_current(&self.handle) && inner.inflight_ops > 0 {
            inner.inflight_ops -= 1;
            let _ = maybe_finish(&mut inner, &*self.hooks);
        }
    }
}

fn lock(mutex: &Mutex<Inner>) -> MutexGuard<'_, Inner> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// Atomic generation mirror modeling the production
/// `AgentAccess` pattern (`next_generation` allocation +
/// `live_generation` SeqCst mirror, revoked by storing 0 on disable
/// before the session is dropped). This model's allocation skips 0 on
/// wrap, so the sentinel can never be allocated as a live generation;
/// generation 0 is never live. Prototype model only — production
/// allocation lives in `agent_bridge.rs` (integration-owned).
pub struct GenerationMirror {
    live: AtomicU64,
    next: AtomicU64,
}

impl Default for GenerationMirror {
    fn default() -> Self {
        Self::new()
    }
}

impl GenerationMirror {
    pub fn new() -> Self {
        Self {
            live: AtomicU64::new(0),
            next: AtomicU64::new(0),
        }
    }

    /// Allocate the next generation. Never returns 0, including across
    /// the `u64` wrap boundary (0 is reserved as the revoked sentinel).
    pub fn allocate(&self) -> u64 {
        loop {
            let generation = self.next.fetch_add(1, Ordering::SeqCst).wrapping_add(1);
            if generation != 0 {
                return generation;
            }
        }
    }

    pub fn publish(&self, generation: u64) {
        self.live.store(generation, Ordering::SeqCst);
    }

    /// Disable revocation: effective immediately for every lock-free
    /// liveness probe, before any join/teardown work.
    pub fn revoke(&self) {
        self.live.store(0, Ordering::SeqCst);
    }

    pub fn is_live(&self, generation: u64) -> bool {
        generation != 0 && self.live.load(Ordering::SeqCst) == generation
    }

    pub fn live_generation(&self) -> u64 {
        self.live.load(Ordering::SeqCst)
    }
}

/// The lifecycle seam. One `Engine` owns one incarnation sequence;
/// restart after `Stopped` increments the generation.
pub struct Engine {
    inner: Arc<Mutex<Inner>>,
    hooks: Arc<dyn Hooks>,
}

impl Engine {
    pub fn new(hooks: Arc<dyn Hooks>, config: Config) -> Self {
        Self {
            inner: Arc::new(Mutex::new(Inner {
                config,
                instance_id: next_instance_id(),
                generation: 0,
                state: State::Idle,
                inflight_ops: 0,
                inflight_accepts: 0,
                collector_held: false,
                ui_presence: UiPresence::Visible,
                ui_efficient: false,
                last_status: Status::Ok,
            })),
            hooks,
        }
    }

    fn record(&self, inner: &mut Inner, status: Status) -> Status {
        inner.last_status = status;
        status
    }

    pub fn state(&self) -> State {
        lock(&self.inner).state
    }

    pub fn last_status(&self) -> Status {
        lock(&self.inner).last_status
    }

    pub fn generation(&self) -> u64 {
        lock(&self.inner).generation
    }

    pub fn inflight_operations(&self) -> u32 {
        lock(&self.inner).inflight_ops
    }

    pub fn inflight_accepts(&self) -> u32 {
        lock(&self.inner).inflight_accepts
    }

    pub fn collector_held(&self) -> bool {
        lock(&self.inner).collector_held
    }

    pub fn current_handle(&self) -> Handle {
        let inner = lock(&self.inner);
        Handle {
            instance_id: inner.instance_id,
            generation: inner.generation,
        }
    }

    pub fn is_current(&self, h: &Handle) -> bool {
        lock(&self.inner).is_current(h)
    }

    /// Session-generation recheck (architecture §5): the adapter must
    /// call this immediately before dispatch and again before any UI
    /// emit. A stale generation means no dispatch / suppress emit.
    pub fn check_current_for_dispatch(&self, h: &Handle) -> Result<(), Status> {
        let mut inner = lock(&self.inner);
        if inner.is_current(h) {
            Ok(())
        } else {
            Err(self.record(&mut inner, Status::StaleGeneration))
        }
    }

    /// `Idle | Stopped -> Starting -> Ready`. Timeouts are validated
    /// before any hook runs. Generation increments only after spawn and
    /// listen succeed.
    pub fn start(&self) -> Result<Handle, Status> {
        let mut inner = lock(&self.inner);
        if inner.state != State::Idle && inner.state != State::Stopped {
            return Err(self.record(&mut inner, Status::InvalidTransition));
        }
        if !timeout_valid(inner.config.accept_timeout_ms)
            || !timeout_valid(inner.config.operation_timeout_ms)
        {
            return Err(self.record(&mut inner, Status::InvalidTimeout));
        }
        if inner.generation == u64::MAX {
            return Err(self.record(&mut inner, Status::InvalidTransition));
        }
        set_state(&mut inner, &*self.hooks, State::Starting);
        if !self.hooks.spawn() || !self.hooks.listen() {
            set_state(&mut inner, &*self.hooks, State::Failed);
            return Err(self.record(&mut inner, Status::HookFailed));
        }
        inner.generation += 1;
        let handle = Handle {
            instance_id: inner.instance_id,
            generation: inner.generation,
        };
        set_state(&mut inner, &*self.hooks, State::Ready);
        self.record(&mut inner, Status::Ok);
        Ok(handle)
    }

    /// Begin one operation. Only legal in `Ready` with the current handle.
    pub fn begin_operation(&self, h: &Handle) -> Result<OperationGuard, Status> {
        let mut inner = lock(&self.inner);
        if !inner.is_current(h) {
            return Err(self.record(&mut inner, Status::StaleGeneration));
        }
        if inner.state != State::Ready {
            return Err(self.record(&mut inner, Status::InvalidTransition));
        }
        inner.inflight_ops += 1;
        self.record(&mut inner, Status::Ok);
        Ok(OperationGuard {
            inner: Arc::clone(&self.inner),
            hooks: Arc::clone(&self.hooks),
            handle: *h,
            active: true,
        })
    }

    /// The single-acceptor slot: at most one accept in flight, mirroring
    /// the transport. `end_accept` is the moment a finite accept poll
    /// hands the shutdown boundary back.
    pub fn begin_accept(&self, h: &Handle) -> Result<(), Status> {
        let mut inner = lock(&self.inner);
        if !inner.is_current(h) {
            return Err(self.record(&mut inner, Status::StaleGeneration));
        }
        if inner.state != State::Ready && inner.state != State::Draining {
            return Err(self.record(&mut inner, Status::InvalidTransition));
        }
        if inner.inflight_accepts >= 1 {
            return Err(self.record(&mut inner, Status::BusyInflight));
        }
        inner.inflight_accepts += 1;
        Ok(())
    }

    pub fn end_accept(&self, h: &Handle) -> Result<(), Status> {
        let mut inner = lock(&self.inner);
        if !inner.is_current(h) {
            return Err(self.record(&mut inner, Status::StaleGeneration));
        }
        if inner.inflight_accepts == 0 {
            return Err(self.record(&mut inner, Status::InvalidTransition));
        }
        inner.inflight_accepts -= 1;
        match maybe_finish(&mut inner, &*self.hooks) {
            Ok(()) => Ok(()),
            Err(e) => Err(self.record(&mut inner, e)),
        }
    }

    /// `Ready | Failed -> Draining`: listener closes now, destroy hook is
    /// deferred until accepts, operations, and the collector lease have
    /// drained. Idempotent in `Draining`. A destroy-hook failure during
    /// finalization is propagated (`HookFailed`), never overwritten.
    pub fn request_stop(&self, h: &Handle) -> Result<(), Status> {
        let mut inner = lock(&self.inner);
        if !inner.is_current(h) {
            return Err(self.record(&mut inner, Status::StaleGeneration));
        }
        match inner.state {
            State::Ready | State::Failed => {
                self.hooks.close_listener();
                set_state(&mut inner, &*self.hooks, State::Draining);
                match maybe_finish(&mut inner, &*self.hooks) {
                    Ok(()) => Ok(()),
                    Err(e) => Err(self.record(&mut inner, e)),
                }
            }
            State::Draining => Ok(()),
            _ => Err(self.record(&mut inner, Status::InvalidTransition)),
        }
    }

    /// Immediate destroy. Refused (`BusyInflight`, state unchanged, hook
    /// never runs) while any accept, operation, or the collector lease
    /// is in flight — destroying under in-flight work is exactly the
    /// race the canonical lifecycle contract forbids.
    pub fn destroy(&self, h: &Handle) -> Result<(), Status> {
        let mut inner = lock(&self.inner);
        if !inner.is_current(h) {
            return Err(self.record(&mut inner, Status::StaleGeneration));
        }
        if inner.inflight_ops > 0 || inner.inflight_accepts > 0 || inner.collector_held {
            return Err(self.record(&mut inner, Status::BusyInflight));
        }
        match inner.state {
            State::Idle | State::Stopped => Ok(()),
            State::Ready => {
                self.hooks.close_listener();
                set_state(&mut inner, &*self.hooks, State::Draining);
                match finish_stop(&mut inner, &*self.hooks) {
                    Ok(()) => Ok(()),
                    Err(e) => Err(self.record(&mut inner, e)),
                }
            }
            State::Draining | State::Failed => {
                set_state(&mut inner, &*self.hooks, State::Draining);
                match finish_stop(&mut inner, &*self.hooks) {
                    Ok(()) => Ok(()),
                    Err(e) => Err(self.record(&mut inner, e)),
                }
            }
            _ => Err(self.record(&mut inner, Status::InvalidTransition)),
        }
    }

    /// Poison the incarnation (e.g. unrecoverable transport error; the
    /// affected channel must never be reused). Restart requires a
    /// stop/destroy reset first. In-flight counts drain as real
    /// operations return under host deadlines; destroy must be
    /// re-called after drain.
    pub fn fail(&self, h: &Handle) -> Result<(), Status> {
        let mut inner = lock(&self.inner);
        if !inner.is_current(h) {
            return Err(self.record(&mut inner, Status::StaleGeneration));
        }
        if inner.state != State::Ready && inner.state != State::Draining {
            return Err(self.record(&mut inner, Status::InvalidTransition));
        }
        self.hooks.close_listener();
        set_state(&mut inner, &*self.hooks, State::Failed);
        Ok(())
    }

    // --- UI presence / cadence axis (never changes State) ----------------

    pub fn set_ui_minimized(&self, minimized: bool) {
        let mut inner = lock(&self.inner);
        if inner.ui_presence == UiPresence::Closed {
            return;
        }
        inner.ui_presence = if minimized {
            UiPresence::Minimized
        } else {
            UiPresence::Visible
        };
    }

    pub fn set_ui_visible(&self) {
        let mut inner = lock(&self.inner);
        if inner.ui_presence != UiPresence::Closed {
            inner.ui_presence = UiPresence::Visible;
        }
    }

    /// Explicit window recreation within the same incarnation. `Closed`
    /// is sticky against ordinary presence setters by design.
    pub fn reopen_ui(&self) {
        let mut inner = lock(&self.inner);
        if inner.ui_presence == UiPresence::Closed {
            inner.ui_presence = UiPresence::Visible;
        }
    }

    pub fn set_ui_closed(&self) {
        lock(&self.inner).ui_presence = UiPresence::Closed;
    }

    pub fn set_ui_efficiency(&self, efficient: bool) {
        lock(&self.inner).ui_efficient = efficient;
    }

    pub fn ui_presence(&self) -> UiPresence {
        lock(&self.inner).ui_presence
    }

    /// Mirrors Task `runtime_activity`: minimized alone does not reduce
    /// cadence; reduced cadence requires minimized + efficiency mode.
    pub fn uses_reduced_cadence(&self) -> bool {
        let inner = lock(&self.inner);
        inner.ui_presence == UiPresence::Minimized && inner.ui_efficient
    }

    pub fn cadence_policy(&self) -> CadencePolicy {
        let inner = lock(&self.inner);
        if inner.ui_presence == UiPresence::Minimized && inner.ui_efficient {
            CadencePolicy::Reduced
        } else {
            CadencePolicy::Foreground
        }
    }

    pub fn cadence_interval_ms(&self) -> u32 {
        let inner = lock(&self.inner);
        if inner.ui_presence == UiPresence::Minimized && inner.ui_efficient {
            inner.config.minimized_interval_ms
        } else {
            inner.config.visible_interval_ms
        }
    }

    // --- Recorder opt-in --------------------------------------------------

    pub fn recorder_opt_in(&self) -> bool {
        lock(&self.inner).config.recorder_opt_in
    }

    pub fn set_recorder_opt_in(&self, on: bool) {
        lock(&self.inner).config.recorder_opt_in = on;
    }

    /// Recorder may consume collector frames only when the user opted
    /// in. `Draining` is included so frames already produced may finish
    /// recording while draining; permission ends at `Stopped`, never
    /// past drain completion. Production pairing is the adapter's
    /// bounded recorder shutdown (e.g. Task PcodecRecorder exit path).
    pub fn recorder_permitted(&self) -> bool {
        let inner = lock(&self.inner);
        inner.config.recorder_opt_in
            && (inner.state == State::Ready || inner.state == State::Draining)
    }

    // --- Single authoritative collector lease -----------------------------

    /// Exactly one collector per incarnation: no duplicate polling. The
    /// lease counts as in-flight work for destroy/drain.
    pub fn acquire_collector(&self, h: &Handle) -> Result<(), Status> {
        let mut inner = lock(&self.inner);
        if !inner.is_current(h) {
            return Err(self.record(&mut inner, Status::StaleGeneration));
        }
        if inner.state != State::Ready {
            return Err(self.record(&mut inner, Status::InvalidTransition));
        }
        if inner.collector_held {
            return Err(self.record(&mut inner, Status::BusyInflight));
        }
        inner.collector_held = true;
        Ok(())
    }

    pub fn release_collector(&self, h: &Handle) -> Result<(), Status> {
        let mut inner = lock(&self.inner);
        if !inner.is_current(h) {
            return Err(self.record(&mut inner, Status::StaleGeneration));
        }
        if !inner.collector_held {
            return Err(self.record(&mut inner, Status::InvalidTransition));
        }
        inner.collector_held = false;
        match maybe_finish(&mut inner, &*self.hooks) {
            Ok(()) => Ok(()),
            Err(e) => Err(self.record(&mut inner, e)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize};
    use std::sync::Mutex as StdMutex;

    struct FakeHooks {
        spawn_calls: AtomicUsize,
        listen_calls: AtomicUsize,
        close_calls: AtomicUsize,
        destroy_calls: AtomicUsize,
        spawn_ok: AtomicBool,
        listen_ok: AtomicBool,
        destroy_ok: AtomicBool,
        transitions: StdMutex<Vec<State>>,
    }

    impl FakeHooks {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                spawn_calls: AtomicUsize::new(0),
                listen_calls: AtomicUsize::new(0),
                close_calls: AtomicUsize::new(0),
                destroy_calls: AtomicUsize::new(0),
                spawn_ok: AtomicBool::new(true),
                listen_ok: AtomicBool::new(true),
                destroy_ok: AtomicBool::new(true),
                transitions: StdMutex::new(Vec::new()),
            })
        }
        fn engine(fake: &Arc<Self>) -> Engine {
            let hooks: Arc<dyn Hooks> = fake.clone();
            Engine::new(hooks, Config::default())
        }
    }

    impl Hooks for FakeHooks {
        fn spawn(&self) -> bool {
            self.spawn_calls.fetch_add(1, Ordering::SeqCst);
            self.spawn_ok.load(Ordering::SeqCst)
        }
        fn listen(&self) -> bool {
            self.listen_calls.fetch_add(1, Ordering::SeqCst);
            self.listen_ok.load(Ordering::SeqCst)
        }
        fn close_listener(&self) {
            self.close_calls.fetch_add(1, Ordering::SeqCst);
        }
        fn destroy(&self) -> bool {
            self.destroy_calls.fetch_add(1, Ordering::SeqCst);
            self.destroy_ok.load(Ordering::SeqCst)
        }
        fn on_transition(&self, _from: State, to: State) {
            self.transitions.lock().unwrap().push(to);
        }
    }

    #[test]
    fn happy_path_stop_waits_for_operation() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        assert_eq!(h.generation, 1);
        assert_eq!(engine.state(), State::Ready);
        let guard = engine.begin_operation(&h).unwrap();
        engine.request_stop(&h).unwrap();
        assert_eq!(fake.close_calls.load(Ordering::SeqCst), 1);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 0);
        assert_eq!(engine.state(), State::Draining);
        drop(guard);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 1);
        assert_eq!(engine.state(), State::Stopped);
    }

    #[test]
    fn destroy_refused_while_inflight() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        let guard = engine.begin_operation(&h).unwrap();
        assert_eq!(engine.destroy(&h), Err(Status::BusyInflight));
        assert_eq!(engine.state(), State::Ready);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 0);
        drop(guard);
        engine.destroy(&h).unwrap();
        assert_eq!(engine.state(), State::Stopped);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn stop_waits_for_finite_accept_to_return() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        engine.begin_accept(&h).unwrap();
        assert_eq!(engine.begin_accept(&h), Err(Status::BusyInflight));
        engine.request_stop(&h).unwrap();
        assert_eq!(engine.state(), State::Draining);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 0);
        engine.end_accept(&h).unwrap();
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 1);
        assert_eq!(engine.state(), State::Stopped);
    }

    #[test]
    fn stale_handle_rejected_after_restart() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h1 = engine.start().unwrap();
        engine.request_stop(&h1).unwrap();
        assert_eq!(engine.state(), State::Stopped);
        let h2 = engine.start().unwrap();
        assert_eq!(h2.generation, h1.generation + 1);
        assert!(engine.begin_operation(&h1).is_err());
        assert_eq!(
            engine.check_current_for_dispatch(&h1),
            Err(Status::StaleGeneration)
        );
        assert!(engine.check_current_for_dispatch(&h2).is_ok());
        assert_eq!(engine.request_stop(&h1), Err(Status::StaleGeneration));
        assert_eq!(engine.state(), State::Ready);
        engine.destroy(&h2).unwrap();
    }

    #[test]
    fn invalid_timeout_never_starts() {
        let fake = FakeHooks::new();
        let hooks: Arc<dyn Hooks> = fake.clone();
        let mut config = Config::default();
        config.accept_timeout_ms = 0;
        let engine = Engine::new(hooks, config);
        assert_eq!(engine.start(), Err(Status::InvalidTimeout));
        assert_eq!(engine.state(), State::Idle);
        assert_eq!(fake.spawn_calls.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn failed_must_stop_before_restart() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        engine.fail(&h).unwrap();
        assert_eq!(engine.state(), State::Failed);
        assert_eq!(engine.start(), Err(Status::InvalidTransition));
        engine.request_stop(&h).unwrap();
        assert_eq!(engine.state(), State::Stopped);
        let h2 = engine.start().unwrap();
        assert_eq!(h2.generation, h.generation + 1);
        engine.destroy(&h2).unwrap();
    }

    #[test]
    fn hook_failure_on_start_goes_failed() {
        let fake = FakeHooks::new();
        fake.listen_ok.store(false, Ordering::SeqCst);
        let engine = FakeHooks::engine(&fake);
        assert_eq!(engine.start(), Err(Status::HookFailed));
        assert_eq!(engine.state(), State::Failed);
        assert_eq!(fake.spawn_calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn destroy_hook_failure_propagates_from_request_stop() {
        let fake = FakeHooks::new();
        fake.destroy_ok.store(false, Ordering::SeqCst);
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        assert_eq!(engine.request_stop(&h), Err(Status::HookFailed));
        assert_eq!(engine.last_status(), Status::HookFailed);
        assert_eq!(engine.state(), State::Failed);
    }

    #[test]
    fn minimized_alone_keeps_foreground_cadence() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        assert_eq!(engine.cadence_interval_ms(), 900);
        engine.set_ui_minimized(true);
        assert_eq!(engine.ui_presence(), UiPresence::Minimized);
        assert!(!engine.uses_reduced_cadence());
        assert_eq!(engine.cadence_interval_ms(), 900);
        assert_eq!(engine.state(), State::Ready);
        engine.set_ui_efficiency(true);
        assert!(engine.uses_reduced_cadence());
        assert_eq!(engine.cadence_policy(), CadencePolicy::Reduced);
        assert_eq!(engine.cadence_interval_ms(), 8000);
        engine.set_ui_visible();
        assert_eq!(engine.cadence_interval_ms(), 900);
        engine.destroy(&h).unwrap();
    }

    #[test]
    fn ui_closed_is_not_intentional_shutdown() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        engine.set_ui_closed();
        assert_eq!(engine.ui_presence(), UiPresence::Closed);
        assert_eq!(engine.state(), State::Ready);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 0);
        let guard = engine.begin_operation(&h).unwrap();
        drop(guard);
        engine.set_ui_visible(); // sticky: ordinary setter is a no-op
        assert_eq!(engine.ui_presence(), UiPresence::Closed);
        engine.reopen_ui();
        assert_eq!(engine.ui_presence(), UiPresence::Visible);
        engine.request_stop(&h).unwrap();
        assert_eq!(engine.state(), State::Stopped);
    }

    #[test]
    fn recorder_requires_opt_in() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        assert!(!engine.recorder_permitted());
        engine.set_recorder_opt_in(true);
        assert!(engine.recorder_permitted());
        engine.set_ui_minimized(true);
        engine.set_ui_efficiency(true);
        assert!(engine.recorder_permitted());
        engine.request_stop(&h).unwrap();
        assert!(!engine.recorder_permitted());
    }

    #[test]
    fn single_collector_lease_and_drain() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        engine.acquire_collector(&h).unwrap();
        assert_eq!(
            engine.acquire_collector(&h),
            Err(Status::BusyInflight)
        );
        assert_eq!(engine.destroy(&h), Err(Status::BusyInflight));
        engine.request_stop(&h).unwrap();
        assert_eq!(engine.state(), State::Draining);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 0);
        engine.release_collector(&h).unwrap();
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 1);
        assert_eq!(engine.state(), State::Stopped);
    }

    #[test]
    fn concurrent_stop_waits_for_worker_operation() {
        let fake = FakeHooks::new();
        let engine = Arc::new(FakeHooks::engine(&fake));
        let h = engine.start().unwrap();
        let begun = Arc::new(AtomicBool::new(false));
        let release = Arc::new(AtomicBool::new(false));
        let e2 = Arc::clone(&engine);
        let b2 = Arc::clone(&begun);
        let r2 = Arc::clone(&release);
        let worker = std::thread::spawn(move || {
            let guard = e2.begin_operation(&h).unwrap();
            b2.store(true, Ordering::SeqCst);
            while !r2.load(Ordering::SeqCst) {
                std::thread::yield_now();
            }
            drop(guard);
        });
        while !begun.load(Ordering::SeqCst) {
            std::thread::yield_now();
        }
        engine.request_stop(&h).unwrap();
        assert_eq!(engine.state(), State::Draining);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 0);
        release.store(true, Ordering::SeqCst);
        worker.join().unwrap();
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 1);
        assert_eq!(engine.state(), State::Stopped);
    }

    // --- Reseed counterexamples: disable/reenable across incarnations ---

    #[test]
    fn mirror_allocation_never_yields_zero_on_wrap() {
        let mirror = GenerationMirror {
            live: AtomicU64::new(0),
            next: AtomicU64::new(u64::MAX - 1),
        };
        assert_eq!(mirror.allocate(), u64::MAX);
        // Wrap would yield sentinel 0 under a naive fetch_add+1; the
        // mirror must skip it, never allocate a "live" revoked value.
        assert_eq!(mirror.allocate(), 1);
        assert_eq!(mirror.allocate(), 2);
    }

    #[test]
    fn mirror_disable_revokes_stale_and_zero_never_live() {
        let mirror = GenerationMirror::new();
        let g1 = mirror.allocate();
        mirror.publish(g1);
        assert!(mirror.is_live(g1));
        assert!(!mirror.is_live(0));
        mirror.revoke();
        assert!(!mirror.is_live(g1));
        assert_eq!(mirror.live_generation(), 0);
        let g2 = mirror.allocate();
        mirror.publish(g2);
        assert!(!mirror.is_live(g1)); // re-enable rejects the old generation
        assert!(mirror.is_live(g2));
    }

    #[test]
    fn disable_reenable_old_handle_fully_revoked() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h1 = engine.start().unwrap();
        let guard = engine.begin_operation(&h1).unwrap();
        engine.request_stop(&h1).unwrap();
        // No restart mid-drain: listener/endpoint fencing must hold
        // until the old incarnation is fully stopped.
        assert_eq!(engine.start(), Err(Status::InvalidTransition));
        drop(guard);
        assert_eq!(engine.state(), State::Stopped);
        let h2 = engine.start().unwrap();
        assert_ne!(h1, h2);
        // Every old-handle operation is stale after re-enable.
        assert!(matches!(
            engine.begin_operation(&h1),
            Err(Status::StaleGeneration)
        ));
        assert_eq!(engine.begin_accept(&h1), Err(Status::StaleGeneration));
        assert_eq!(engine.acquire_collector(&h1), Err(Status::StaleGeneration));
        assert_eq!(
            engine.check_current_for_dispatch(&h1),
            Err(Status::StaleGeneration)
        );
        assert_eq!(engine.request_stop(&h1), Err(Status::StaleGeneration));
        assert_eq!(engine.destroy(&h1), Err(Status::StaleGeneration));
        assert_eq!(engine.fail(&h1), Err(Status::StaleGeneration));
        assert!(engine.check_current_for_dispatch(&h2).is_ok());
        engine.destroy(&h2).unwrap();
    }

    #[test]
    fn two_factor_drain_accept_and_operation_both_finish() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        engine.begin_accept(&h).unwrap();
        let guard = engine.begin_operation(&h).unwrap();
        engine.request_stop(&h).unwrap();
        engine.end_accept(&h).unwrap();
        // Accept returned, but the operation still blocks destroy.
        assert_eq!(engine.state(), State::Draining);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 0);
        drop(guard);
        assert_eq!(engine.state(), State::Stopped);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn generation_zero_handle_never_current() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        let zero = Handle {
            instance_id: h.instance_id,
            generation: 0,
        };
        assert!(!engine.is_current(&zero));
        assert!(matches!(
            engine.begin_operation(&zero),
            Err(Status::StaleGeneration)
        ));
        assert_eq!(engine.begin_accept(&zero), Err(Status::StaleGeneration));
        assert_eq!(
            engine.check_current_for_dispatch(&zero),
            Err(Status::StaleGeneration)
        );
        assert_eq!(engine.destroy(&zero), Err(Status::StaleGeneration));
        engine.destroy(&h).unwrap();
    }

    #[test]
    fn collector_lease_cannot_survive_restart() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h1 = engine.start().unwrap();
        engine.acquire_collector(&h1).unwrap();
        engine.request_stop(&h1).unwrap();
        assert_eq!(engine.start(), Err(Status::InvalidTransition));
        engine.release_collector(&h1).unwrap();
        assert_eq!(engine.state(), State::Stopped);
        let h2 = engine.start().unwrap();
        assert_eq!(
            engine.acquire_collector(&h1),
            Err(Status::StaleGeneration)
        );
        engine.acquire_collector(&h2).unwrap();
        engine.release_collector(&h2).unwrap();
        assert_eq!(
            engine.release_collector(&h2),
            Err(Status::InvalidTransition)
        );
        engine.destroy(&h2).unwrap();
    }

    // --- Wave-2 listener-health terminal-state counterexamples -----------
    // A terminal listener failure must be a *visible* Failed incarnation,
    // distinct from generation, snapshot sequence, and recorder epoch.

    #[test]
    fn listener_terminal_failure_is_visible_failed_not_stopped() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        let guard = engine.begin_operation(&h).unwrap();
        engine.fail(&h).unwrap();
        // Terminal, not silently stopped; generation unchanged by failure.
        assert_eq!(engine.state(), State::Failed);
        assert_eq!(engine.generation(), h.generation);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 0);
        assert!(matches!(
            engine.begin_operation(&h),
            Err(Status::InvalidTransition)
        ));
        assert_eq!(engine.start(), Err(Status::InvalidTransition));
        drop(guard);
        // Draining in Failed does not auto-stop: explicit destroy required.
        assert_eq!(engine.state(), State::Failed);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 0);
        engine.destroy(&h).unwrap();
        assert_eq!(engine.state(), State::Stopped);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 1);
        let h2 = engine.start().unwrap();
        assert_eq!(h2.generation, h.generation + 1);
        engine.destroy(&h2).unwrap();
    }

    #[test]
    fn terminal_failure_survives_ui_close_and_reopen() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        engine.set_ui_closed();
        engine.fail(&h).unwrap();
        assert_eq!(engine.state(), State::Failed);
        assert_eq!(engine.generation(), h.generation);
        engine.reopen_ui();
        // UI presence is orthogonal: reopening UI never revives Failed.
        assert_eq!(engine.ui_presence(), UiPresence::Visible);
        assert_eq!(engine.state(), State::Failed);
        assert_eq!(engine.start(), Err(Status::InvalidTransition));
        engine.request_stop(&h).unwrap();
        assert_eq!(engine.state(), State::Stopped);
    }

    #[test]
    fn accept_polls_and_recoverable_cycles_do_not_fail_engine() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        for _ in 0..3 {
            engine.begin_accept(&h).unwrap();
            engine.end_accept(&h).unwrap(); // finite poll timeout boundary
            assert_eq!(engine.state(), State::Ready);
            assert_eq!(engine.generation(), h.generation);
        }
        let guard = engine.begin_operation(&h).unwrap();
        drop(guard);
        engine.destroy(&h).unwrap();
    }

    #[test]
    fn double_terminal_and_lease_block_destroy_in_failed() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        engine.acquire_collector(&h).unwrap();
        engine.fail(&h).unwrap();
        assert_eq!(engine.fail(&h), Err(Status::InvalidTransition));
        assert_eq!(engine.destroy(&h), Err(Status::BusyInflight));
        engine.release_collector(&h).unwrap();
        // Lease released, but Failed still needs explicit destroy.
        assert_eq!(engine.state(), State::Failed);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 0);
        engine.destroy(&h).unwrap();
        assert_eq!(engine.state(), State::Stopped);
    }

    #[test]
    fn terminal_stop_drains_via_request_stop_from_failed() {
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let h = engine.start().unwrap();
        let guard = engine.begin_operation(&h).unwrap();
        engine.fail(&h).unwrap();
        engine.request_stop(&h).unwrap();
        assert_eq!(engine.state(), State::Draining);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 0);
        assert_eq!(engine.start(), Err(Status::InvalidTransition));
        drop(guard);
        assert_eq!(engine.state(), State::Stopped);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 1);
    }

    // --- Wave-3 terminal-publication race counterexamples ----------------
    // Production health publication is being hardened with an atomic
    // terminal claim; the prototype invariant under test is the same:
    // exactly one terminal path wins, first failure reason/state is
    // sticky, and destroy hooks run at most once per incarnation.

    #[test]
    fn concurrent_double_fail_exactly_one_wins() {
        let fake = FakeHooks::new();
        let engine = Arc::new(FakeHooks::engine(&fake));
        let h = engine.start().unwrap();
        let barrier = Arc::new(std::sync::Barrier::new(3));
        let mut workers = Vec::new();
        for _ in 0..2 {
            let e2 = Arc::clone(&engine);
            let b2 = Arc::clone(&barrier);
            workers.push(std::thread::spawn(move || {
                b2.wait();
                e2.fail(&h)
            }));
        }
        barrier.wait();
        let results: Vec<_> = workers.into_iter().map(|w| w.join().unwrap()).collect();
        let oks = results.iter().filter(|r| r.is_ok()).count();
        let invalid = results
            .iter()
            .filter(|r| **r == Err(Status::InvalidTransition))
            .count();
        assert_eq!(oks, 1);
        assert_eq!(invalid, 1);
        assert_eq!(engine.state(), State::Failed);
        assert_eq!(engine.generation(), h.generation);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 0);
        engine.destroy(&h).unwrap();
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn concurrent_stop_vs_fail_single_terminal_destroy() {
        let fake = FakeHooks::new();
        let engine = Arc::new(FakeHooks::engine(&fake));
        let h = engine.start().unwrap();
        let barrier = Arc::new(std::sync::Barrier::new(3));
        let e_stop = Arc::clone(&engine);
        let b_stop = Arc::clone(&barrier);
        let stop_thread = std::thread::spawn(move || {
            b_stop.wait();
            e_stop.request_stop(&h)
        });
        let e_fail = Arc::clone(&engine);
        let b_fail = Arc::clone(&barrier);
        let fail_thread = std::thread::spawn(move || {
            b_fail.wait();
            e_fail.fail(&h)
        });
        barrier.wait();
        let stop_result = stop_thread.join().unwrap();
        let fail_result = fail_thread.join().unwrap();
        // Either serialization is legal (fail-first still drains via
        // request_stop; stop-first makes fail stale), but the
        // incarnation terminates exactly once: Stopped, one destroy
        // hook run, generation unchanged until an explicit restart.
        assert!(stop_result.is_ok());
        assert!(
            fail_result.is_ok() || fail_result == Err(Status::InvalidTransition),
            "unexpected fail result: {fail_result:?}"
        );
        assert_eq!(engine.state(), State::Stopped);
        assert_eq!(engine.generation(), h.generation);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn generation_revocation_is_immediate_while_engine_drains() {
        // H6 split: revocation is an O(1) atomic mirror store (effective
        // before any join), while teardown completion waits for drain.
        let fake = FakeHooks::new();
        let engine = FakeHooks::engine(&fake);
        let mirror = GenerationMirror::new();
        let h = engine.start().unwrap();
        mirror.publish(h.generation); // adapter generation_live probe bound to this value
        let guard = engine.begin_operation(&h).unwrap();
        mirror.revoke();
        assert!(!mirror.is_live(h.generation));
        // Revocation alone does not stop the incarnation or run destroy:
        // the in-flight operation is still counted until it returns.
        assert_eq!(engine.state(), State::Ready);
        assert_eq!(engine.inflight_operations(), 1);
        assert_eq!(engine.destroy(&h), Err(Status::BusyInflight));
        engine.request_stop(&h).unwrap();
        assert_eq!(engine.state(), State::Draining);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 0);
        drop(guard);
        assert_eq!(engine.state(), State::Stopped);
        assert_eq!(fake.destroy_calls.load(Ordering::SeqCst), 1);
        assert_eq!(engine.generation(), h.generation);
    }
}
