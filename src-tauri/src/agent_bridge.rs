//! Opt-in local agent bridge. Native Task owns authentication and permissions.
//! There is no listener, timer, credential, thread or socket when disabled.
//! Explicitly enrolled pairing survives normal application restarts.
use crate::{agent_api, monitor::Monitor};
use serde::{Deserialize, Serialize};
use std::sync::{Arc,Mutex};
use std::sync::atomic::{AtomicU64,Ordering};
use std::collections::VecDeque;
use std::time::{SystemTime,UNIX_EPOCH};

const MAX_ACTIVITY:usize=64;
#[derive(Debug,Clone,Serialize)]
#[serde(rename_all="camelCase")]
pub struct AgentEvent {
    pub id:u64,
    pub at:u64,
    pub method:&'static str,
    pub result:&'static str,
    pub success:bool,
}
#[derive(Default)]
struct ActivityRing {
    next_id:u64,
    events:VecDeque<AgentEvent>,
}
impl ActivityRing {
    fn record(&mut self,method:&str,response:&WireResponse) {
        self.next_id=self.next_id.checked_add(1).unwrap_or(1);
        if self.events.len()==MAX_ACTIVITY {self.events.pop_front();}
        let method=match method {
            "status"=>"status","findProcesses"=>"findProcesses",
            "inspectProcess"=>"inspectProcess","recentHistory"=>"recentHistory",
            "openView"=>"openView","focusProcess"=>"focusProcess","uiStatus"=>"uiStatus",
            _=>crate::agent_process_api::method_name(method).or_else(||crate::agent_diagnostics::method_name(method)).unwrap_or("unknown"),
        };
        self.events.push_back(AgentEvent {
            id:self.next_id,
            at:SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis().min(u64::MAX as u128) as u64,
            method,
            result:if response.ok {"OK"} else {response.error.as_ref().map_or("ERROR",|e|e.code)},
            success:response.ok,
        });
    }
    fn snapshot(&self) -> Vec<AgentEvent> {
        self.events.iter().rev().cloned().collect()
    }
}

#[cfg(not(test))]
use tauri::Emitter;
#[cfg(not(test))]
pub(crate) type UiHandle = tauri::AppHandle;
// Headless native tests intentionally avoid linking Tauri's Windows GUI
// activation-manifest-dependent runtime. Production uses the real handle.
#[cfg(test)]
pub(crate) type UiHandle = ();

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all="snake_case")]
pub enum AgentView {
    Processes, Performance, Recorder, Ports, Hardware,
    Devices, Startup, Services, Settings,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
struct OpenViewRequest { view: AgentView }

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
struct FocusProcessRequest {
    pid: u32,
    creation_ticks: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
struct UiStatusRequest { request_id: Option<u64> }

/// Lock-free diagnostic for the agent focus-ack path.
///
/// Deliberately uses only atomics: an earlier attempt recorded the same
/// information by taking the session `state`/`ui` mutexes, which broke the whole
/// agent transport (every IPC call returned TASK_UNAVAILABLE). Nothing here may
/// acquire a lock.
pub mod ack_probe {
    use std::sync::atomic::{AtomicU64, Ordering};
    pub const NEVER: u64 = 0;
    pub const ENTERED: u64 = 1;
    pub const FAIL_STATE_LOCK: u64 = 3;
    pub const FAIL_ACCESS_NONE: u64 = 4;
    pub const FAIL_UI_LOCK: u64 = 5;
    pub const FAIL_CONFIRM: u64 = 6;
    pub const OK_CONFIRMED: u64 = 7;
    pub const OK_NOT_FOUND: u64 = 8;
    static MARK: AtomicU64 = AtomicU64::new(NEVER);
    pub fn set(code: u64) {
        MARK.store(code, Ordering::Release);
    }
    pub fn get() -> u64 {
        MARK.load(Ordering::Acquire)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all="camelCase")]
struct NavigationEvent {
    request_id: u64,
    view: AgentView,
    #[serde(skip_serializing_if="Option::is_none")]
    focus: Option<FocusProcessRequest>,
    #[serde(skip_serializing_if="Option::is_none")]
    minimum_sequence: Option<u64>,
}

// Tauri's GUI event dispatcher draws in the common-controls v6 DLL. On
// Windows, the standalone Rust libtest executable has no GUI activation
// manifest, so statically importing TaskDialogIndirect would fail at PROCESS
// LOAD TIME (STATUS_ENTRYPOINT_NOT_FOUND), before tests even execute.
// Isolate real desktop routing from the isolated native IPC test harness.
#[cfg(not(test))]
fn dispatch_navigation(app: &UiHandle, event: &NavigationEvent) -> bool {
    app.emit_to("main","task-agent-navigate",event).is_ok()
}
#[cfg(test)]
fn dispatch_navigation(_app: &UiHandle, _event: &NavigationEvent) -> bool {
    false
}

#[derive(Clone)]
struct PendingUiNavigation {
    id:u64, view:AgentView, confirmed:bool,
    focus:Option<FocusProcessRequest>,
    failed:bool,
    created_at:std::time::Instant,
    /// Why the most recent acknowledgment for this request was rejected.
    /// Exposed through `task_ui_status` so an agent (and a test) can see the
    /// reason instead of waiting out the expiry with no explanation.
    last_error:Option<String>,
}
#[derive(Default)]
struct UiControl {
    last_id:u64,
    pending:Option<PendingUiNavigation>,
}
impl UiControl {
    fn request(&mut self, view:AgentView)->NavigationEvent {
        self.request_with_focus(view,None,None)
    }
    fn request_with_focus(&mut self, view:AgentView, focus:Option<FocusProcessRequest>,
                          minimum_sequence:Option<u64>)->NavigationEvent {
        self.last_id = self.last_id.checked_add(1).unwrap_or(1);
        let event=NavigationEvent {request_id:self.last_id,view,focus:focus.clone(),minimum_sequence};
        self.pending=Some(PendingUiNavigation {
            id:event.request_id,view,confirmed:false,focus,failed:false,
            last_error:None,
            created_at:std::time::Instant::now(),
        });
        event
    }
    fn confirm(&mut self, id:u64, view:AgentView)->Result<(),String> {
        let Some(pending)=self.pending.as_mut() else {return Err("No pending agent navigation".into());};
        if pending.id!=id || pending.view!=view || pending.focus.is_some()
            || pending.created_at.elapsed().as_secs()>=10 {
            return Err("Agent navigation acknowledgment does not match the pending request".into());
        }
        pending.confirmed=true;
        Ok(())
    }
    fn confirm_focus(&mut self,id:u64,pid:u32,creation_ticks:&str,found:bool)->Result<(),String> {
        let Some(pending)=self.pending.as_mut() else {return Err("No pending agent focus".into());};
        if pending.id!=id || pending.view!=AgentView::Processes
            || pending.created_at.elapsed().as_secs()>=10 || pending.confirmed || pending.failed
            || pending.focus.as_ref().is_none_or(|focus|
                focus.pid!=pid || focus.creation_ticks!=creation_ticks) {
            return Err("Agent process focus acknowledgment does not match the pending request".into());
        }
        if found {pending.confirmed=true;} else {pending.failed=true;}
        Ok(())
    }
    /// Terminal fallback for an acknowledgment that cannot be matched.
    ///
    /// Never confirms anything: it only prevents a dangling `pending` request.
    /// Without this, any rejected ack leaves the agent polling a request that can
    /// never resolve until the 10 s expiry, and the reason is invisible.
    fn reject_focus(&mut self, id:u64, reason:&str)->bool {
        match self.pending.as_mut() {
            Some(pending) if pending.id==id => {
                pending.failed=true;
                pending.last_error=Some(reason.to_string());
                true
            }
            _ => false,
        }
    }
    fn status(&self, id:Option<u64>)->Result<serde_json::Value,String> {
        match &self.pending {
            None if id.is_none() => Ok(serde_json::json!({
                "state":"idle", "requestId":null, "view":null,"confirmed":false
            })),
            Some(pending) if id.is_none() || id==Some(pending.id) => Ok(serde_json::json!({
                "state":if pending.confirmed {"confirmed"} else if pending.failed {"not_found"}
                    else if pending.created_at.elapsed().as_secs()>=10 {"expired"} else {"pending"},
                "requestId":pending.id,"view":pending.view,"confirmed":pending.confirmed,
                "ackProbe":ack_probe::get(),
                "focusPid":pending.focus.as_ref().map(|focus|focus.pid),
                "lastError":pending.last_error.clone(),
            })),
            _ => Err("Navigation request unknown or superseded".into()),
        }
    }

}

 
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentConnection {
    pub enabled: bool,
    pub pipe_name: Option<String>,
    /// Native-owned transport bound to this exact session. Never infer
    /// transport from listener health: health may be temporarily absent or
    /// failed while a VectorIPC session is still selected.
    pub transport: Option<String>,
    /// Ephemeral session credential. Never log this value.
    pub session_token: Option<String>,
    pub read_only: bool,
    pub persistent_pairing_available: bool,
    /// True only while the opt-in VectorIPC adapter is bound for the
    /// live session AND its listener health phase is Listening
    /// (feature `vectoripc` + server opt-in). Slot presence alone
    /// never reports active. Read-only operator visibility; never
    /// renderer-selectable.
    pub vectoripc_active: bool,
    /// Redacted listener health phase name (listening/stopping/
    /// stopped/failed) when an adapter session exists; display only.
    pub vectoripc_health: Option<String>,
    /// Redacted typed terminal reason when the listener reached a
    /// terminal phase; never contains payloads or credentials.
    pub vectoripc_terminal_reason: Option<String>,
    /// Monotonic listener-loop progress counter from the health
    /// snapshot (0 when no adapter session). Progress is proven by
    /// comparing two snapshots over time, never by a single sample.
    pub vectoripc_accept_sequence: u64,
    /// Absolute path of the sibling task-mcp.exe companion when it is
    /// installed next to this executable; None in dev/web states without one.
    pub mcp_executable_path: Option<String>,
}

#[derive(Default)]
pub struct AgentAccess {
    state: Mutex<Option<LiveSession>>,
    next_generation: AtomicU64,
    live_generation: AtomicU64,
    // Serializes stop/join against a racing start/rebind; adapter slot alone
    // cannot protect the interval after taking a stale listener to join it.
    // Workers never acquire this lock. Never acquire it while holding `state`.
    #[cfg(feature = "vectoripc")]
    adapter_transition: Mutex<()>,
    #[cfg(feature = "vectoripc")]
    adapter: Mutex<Option<(u64, crate::vectoripc_server_adapter::AdapterSession)>>,
    #[cfg(feature = "vectoripc")]
    progress: Mutex<Option<(u64, u64, std::time::Instant)>>,
}

struct LiveSession {
    pipe_name: String,
    transport: ServerTransport,
    token: String,
    persistent: bool,
    management: Arc<Mutex<bool>>,
    ui: Arc<Mutex<UiControl>>,
    activity: Arc<Mutex<ActivityRing>>,
    generation: u64,
    monitor: Monitor,
    app: Option<UiHandle>,
    #[cfg(windows)]
    stop: tokio::sync::watch::Sender<bool>,
}

/// Native-owned server transport selection, computed once per enable
/// from the Task-process environment (never renderer/client input).
/// Invalid non-empty values fail closed (D10): no listener is bound.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServerTransport {
    Legacy,
    VectorIpc,
    Invalid,
}

pub(crate) fn server_transport_selection(selection: Option<&str>) -> ServerTransport {
    match selection {
        None if cfg!(feature = "vectoripc") => ServerTransport::VectorIpc,
        None | Some("legacy") => ServerTransport::Legacy,
        Some("vectoripc") => ServerTransport::VectorIpc,
        Some(_) => ServerTransport::Invalid,
    }
}

/// Compute the selection ONCE from the Task-process environment at
/// the lib call site (W2-2); session creation receives the enum and
/// never re-reads the environment.
pub(crate) fn server_transport_from_env() -> ServerTransport {
    server_transport_selection(std::env::var("TASK_MCP_TRANSPORT").ok().as_deref())
}

/// Serialized `WireResponse` plus its `ok` flag, for transport mapping:
/// `ok` is `WireResponse.ok` verbatim; transport error flags mirror `!ok`.
pub(crate) struct AgentDispatchOutcome {
    pub payload: Vec<u8>,
    pub ok: bool,
}

/// Deterministic frozen snapshot oracle for the headless parity
/// fixture ONLY (feature `vectoripc` + `diagnostics`, Windows).
/// Uses the diagnostics-only fixture Monitor (no sampler thread,
/// no production collector ownership change) and publishes this
/// exact snapshot through the real dispatch path. Every field is
/// fixed: sequence/provenance timestamps are constants and
/// `captured_at` is deliberately set after the current epoch so
/// `snapshotAgeMs` saturates to 0 identically in every process
/// and run (until 2033). No response normalization is needed for
/// exact cross-process digest equality on status/find/inspect/
/// recentHistory workloads that avoid process-random cursor
/// signatures (match counts <= page limit).
#[cfg(all(windows, feature = "vectoripc", feature = "diagnostics"))]
pub fn frozen_snapshot() -> crate::monitor::Snapshot {
    use crate::monitor::{ProcessRow, Snapshot};
    let mut state: u64 = 0x5EED_2026_1213_0001;
    let mut next = move || {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (state >> 33) as u32
    };
    let rows: Vec<ProcessRow> = (0..120u32)
        .map(|i| {
            let creation_ticks = if i == 17 {
                "133500000070000133".to_string()
            } else {
                format!("{}", 133500000070000000u128 + (i as u128) * 1000 + (i as u128))
            };
            ProcessRow {
                pid: 5000 + i * 7,
                parent_pid: Some(4),
                started_at: 1_700_000_000_000 + i as u64 * 1000,
                creation_ticks: Some(creation_ticks.into()),
                name: format!("proc-{i:03}").into(),
                executable: Some(format!("C:\\fixture\\proc-{i:03}.exe").into()),
                cpu: ((next() % 10000) as f32) / 100.0,
                cpu_ready: i % 11 != 0,
                cycle_cpu: Some(((next() % 10000) as f32) / 100.0),
                cpu_time_ms: Some(1500 + (next() % 60000) as u64),
                memory: ((i as u64 + 1) * (1 + (next() % 19) as u64)) * 1_048_576,
                working_set: Some((((i as u64 + 1) % 23) + 1) * 2_097_152),
                virtual_memory: 10_000_000 + (next() % 1_000_000) as u64,
                read_bytes_per_sec: (next() % 100_000) as u64,
                written_bytes_per_sec: (next() % 100_000) as u64,
                read_bytes_total: (next() % 1_000_000_000) as u64,
                written_bytes_total: (next() % 1_000_000_000) as u64,
                thread_count: Some(1 + next() % 200),
                handle_count: Some(10 + next() % 2000),
                base_priority: Some(8),
                session_id: Some(1),
                page_faults: Some(next() % 100_000),
                peak_working_set: Some(5_000_000 + (next() % 50_000) as u64),
                peak_virtual_memory: Some(20_000_000 + (next() % 50_000) as u64),
            }
        })
        .collect();
    let process_count = rows.len();
    let mut s = Snapshot::empty();
    s.sequence = 424_242;
    s.captured_at = 2_000_000_000_000;
    s.captured_mono_ms = 123_456_789;
    s.duration_ms = 900;
    s.reduced_cadence = false;
    s.cpu_sample_interval_ms = 900;
    s.cpu_sample_source = "fixture-oracle";
    s.system_cpu_source = "fixture-oracle";
    s.system_cpu_ready = Some(true);
    s.system_cpu_observation = Some(crate::monitor::CpuRateObservation {
        observed_at: 2_000_000_000_000,
        observed_mono_ms: 123_456_789,
        interval_ms: 900,
    });
    s.system_cpu_window_aligned = Some(true);
    s.cpu_utility_percent = None;
    s.cpu_utility_observation = None;
    s.cycle_cpu_sample_source = "fixture-oracle";
    s.total_memory = 137_438_953_472;
    s.used_memory = 42_000_000_000;
    s.cpu = 12.5;
    s.logical_cpus = 8;
    s.logical_cpu_usage = vec![10.0, 11.0, 12.0, 13.0, 14.0, 15.0, 16.0, 17.0];
    s.cpu_brand = "Fixture CPU".into();
    s.reported_cpu_mhz = 3600;
    s.physical_cores = Some(8);
    s.uptime_seconds = 86_400;
    s.socket_count = Some(1);
    s.numa_nodes = Some(1);
    s.virtualization_available = Some(false);
    s.l1_cache_bytes = Some(32_768);
    s.l2_cache_bytes = Some(262_144);
    s.l3_cache_bytes = Some(8_388_608);
    s.thread_count = Some(5000);
    s.handle_count = Some(50_000);
    s.available_memory_bytes = Some(95_438_953_472);
    s.committed_bytes = Some(50_000_000_000);
    s.commit_limit_bytes = Some(200_000_000_000);
    s.cached_bytes = Some(1_000_000_000);
    s.paged_pool_bytes = Some(2_000_000_000);
    s.nonpaged_pool_bytes = Some(3_000_000_000);
    s.process_count = process_count;
    s.read_bytes_per_sec = 123_456;
    s.written_bytes_per_sec = 78_910;
    s.rows = rows.into();
    s
}

/// Frozen fixture Monitor: diagnostics fixture (no sampler thread)
/// with the deterministic oracle snapshot published through the
/// real history/current slots. Production collector untouched.
#[cfg(all(windows, feature = "vectoripc", feature = "diagnostics"))]
pub fn frozen_fixture_monitor() -> Monitor {
    let monitor = Monitor::diagnostic_fixture();
    monitor.diagnostic_publish_fixture(frozen_snapshot());
    monitor
}

impl AgentAccess {
    pub fn current(&self) -> Result<AgentConnection, String> {
        // Snapshot connection fields under the state lock, then read
        // adapter health AFTER releasing it: bind holds the adapter
        // slot while its workers may take the state lock in
        // dispatch_payload, so state->adapter nesting here could
        // invert that order. Health snapshot itself is lock-free.
        let (mut connection, generation) = {
            let guard = self.state.lock().map_err(|_| "Agent access lock unavailable")?;
            let generation = guard.as_ref().map(|s| s.generation).unwrap_or(0);
            (as_connection(guard.as_ref()), generation)
        };
        let (listening, phase, reason, accept_sequence) = self.vectoripc_health_status(generation);
        // Progress-proven active (D18): a single Listening snapshot
        // is never sufficient — the accept_sequence must strictly
        // advance across two samples separated by >250ms (the accept
        // poll cadence). First sample only seeds the comparison.
        #[cfg(feature = "vectoripc")]
        let progressing = listening && self.accept_progress(generation, accept_sequence);
        #[cfg(not(feature = "vectoripc"))]
        let progressing = false;
        connection.vectoripc_active = listening && progressing;
        connection.vectoripc_health = phase;
        connection.vectoripc_terminal_reason = reason;
        connection.vectoripc_accept_sequence = accept_sequence;
        Ok(connection)
    }

    #[cfg(feature = "vectoripc")]
    fn accept_progress(&self, generation: u64, sequence: u64) -> bool {
        if generation == 0 {
            return false;
        }
        let now = std::time::Instant::now();
        let Ok(mut slot) = self.progress.lock() else {
            return false;
        };
        let progressed = matches!(
            *slot,
            Some((g, seq, t))
                if g == generation && seq < sequence && t.elapsed() > std::time::Duration::from_millis(250)
        );
        // Rebase ONLY on progress or generation change/seed. While
        // the window is still open (sequence unchanged or <=250ms
        // elapsed) keep the original anchor untouched, so polling
        // faster than 250ms can still cross the window instead of
        // perpetually resetting it.
        let rebase = progressed || !matches!(*slot, Some((g, _, _)) if g == generation);
        if rebase {
            *slot = Some((generation, sequence, now));
        }
        progressed
    }

    #[cfg(feature = "vectoripc")]
    fn vectoripc_health_status(&self, generation: u64) -> (bool, Option<String>, Option<String>, u64) {
        use crate::vectoripc_server_adapter::health::{ListenerPhase, TerminalReason};
        if generation == 0 || !self.is_generation_live(generation) {
            return (false, None, None, 0);
        }
        let Ok(slot) = self.adapter.lock() else {
            return (false, None, None, 0);
        };
        let Some((held, session)) = slot.as_ref() else {
            return (false, None, None, 0);
        };
        if *held != generation {
            return (false, None, None, 0);
        }
        let snap = session.health_snapshot();
        let phase = match snap.phase {
            ListenerPhase::Listening => "listening",
            ListenerPhase::Stopping => "stopping",
            ListenerPhase::Stopped => "stopped",
            ListenerPhase::Failed => "failed",
        };
        let reason = match snap.terminal_reason {
            TerminalReason::None => None,
            TerminalReason::RequestedStop => Some("requested_stop"),
            TerminalReason::GenerationRevoked => Some("generation_revoked"),
            TerminalReason::AcceptFailure => Some("accept_failure"),
            TerminalReason::WorkerSpawnFailure => Some("worker_spawn_failure"),
            TerminalReason::WorkerPanic => Some("worker_panic"),
            TerminalReason::ListenerPanic => Some("listener_panic"),
        };
        (snap.phase == ListenerPhase::Listening, Some(phase.to_string()), reason.map(str::to_string), snap.accept_sequence)
    }

    #[cfg(not(feature = "vectoripc"))]
    fn vectoripc_health_status(&self, _generation: u64) -> (bool, Option<String>, Option<String>, u64) {
        (false, None, None, 0)
    }

    #[cfg(test)]
    pub fn change(&self, enabled: bool, monitor: Monitor) -> Result<AgentConnection, String> {
        self.change_with_app(enabled,monitor,None)
    }
    pub fn change_with_app(
        &self, enabled: bool, monitor: Monitor, app: Option<UiHandle>,
    ) -> Result<AgentConnection, String> {
        self.change_with_app_mode(enabled, monitor, app, server_transport_from_env())
    }

    pub fn change_with_app_mode(
        &self, enabled: bool, monitor: Monitor, app: Option<UiHandle>, transport: ServerTransport,
    ) -> Result<AgentConnection, String> {
        self.change_with_pairing(enabled, monitor, app, transport, None)
    }

    pub fn change_with_pairing(
        &self, enabled: bool, monitor: Monitor, app: Option<UiHandle>, transport: ServerTransport,
        pairing: Option<[u8; 32]>,
    ) -> Result<AgentConnection, String> {
        let mut guard = self.state.lock().map_err(|_| "Agent access lock unavailable")?;
        if !enabled {
            if let Some(session) = guard.as_ref() {
                // Serialize revocation against an already-admitted native mutation.
                *session.management.lock().unwrap_or_else(|poison| poison.into_inner()) = false;
            }
            self.live_generation.store(0,Ordering::SeqCst);
            *guard = None; // dropping stop channel shuts down any in-flight pipe work
            return Ok(as_connection(None));
        }
        if guard.is_some() {
            return Ok(as_connection(guard.as_ref()));
        }

        #[cfg(windows)]
        {
            // Server transport selection is exclusive and native-owned:
            // vectoripc mode (feature compiled + Task-process env
            // opt-in) binds ONLY the VectorIPC endpoint (started by
            // lib.rs wiring); legacy mode binds only the legacy pipe.
            // Feature-off with vectoripc selected fails closed instead
            // of silently binding legacy. Default = legacy pipe.
            let vectoripc_mode = match transport {
                ServerTransport::Legacy => false,
                ServerTransport::VectorIpc => {
                    if !cfg!(feature = "vectoripc") {
                        return Err("VectorIPC transport selected but this build has no vectoripc feature".into());
                    }
                    true
                }
                ServerTransport::Invalid => {
                    return Err("Invalid TASK_MCP_TRANSPORT selection; expected legacy or vectoripc".into());
                }
            };
            let bytes = secure_random()?;
            let persistent = pairing.is_some();
            let token = to_hex(&pairing.unwrap_or(bytes));
            let (stop, stop_rx) = tokio::sync::watch::channel(false);
            // JS safely represents all request IDs: use a unique CSPRNG-backed
            // 48-bit starting point per session to prevent old renderer ACKs
            // from accidentally confirming a new session's navigation.
            let mut initial_id=[0u8;8];
            initial_id[..6].copy_from_slice(&bytes[8..14]);
            let ui=Arc::new(Mutex::new(UiControl {
                last_id:u64::from_le_bytes(initial_id),pending:None,
            }));
            let activity=Arc::new(Mutex::new(ActivityRing::default()));
            let management=Arc::new(Mutex::new(false));
            let generation=self.next_generation.fetch_add(1,Ordering::SeqCst).wrapping_add(1);
            let (pipe_name, server) = if vectoripc_mode {
                // Endpoint token (mirrors task-ipc-contract ENDPOINT_TOKEN);
                // the canonical session-scoped pipe name is built by the
                // native SDK layers, never from renderer/client input.
                (String::from("task.snapshot"), None)
            } else {
                let pipe_name = if persistent {
                    use sha2::{Digest, Sha256};
                    let digest = Sha256::digest(token.as_bytes());
                    format!(r"\\.\pipe\task-agent-paired-{}", to_hex(&digest[..16]))
                } else {
                    format!(r"\\.\pipe\task-agent-{}-{}", std::process::id(), &token[..16])
                };
                let descriptor = PipeDescriptor::for_current_user()?;
                // Tokio's named-pipe server registers with the I/O reactor, so it must be
                // constructed while a runtime is current. `set_agent_connection` is a
                // synchronous Tauri command and therefore runs off the async runtime;
                // without this hand-off the constructor aborts the process with
                // "there is no reactor running" (Settings > Integrations toggle).
                let opened = match tokio::runtime::Handle::try_current() {
                    Ok(_) => new_pipe(&pipe_name, &descriptor, true),
                    Err(_) => tauri::async_runtime::block_on(async {
                        new_pipe(&pipe_name, &descriptor, true)
                    }),
                };
                let server = opened
                    .map_err(|_| "Unable to open a private agent listener; check conflicting Task instances".to_string())?;
                (pipe_name, Some(server))
            };
            let session = LiveSession {
                pipe_name:pipe_name.clone(),transport,token:token.clone(),
                persistent,
                management:Arc::clone(&management),
                ui:Arc::clone(&ui),activity:Arc::clone(&activity),
                generation,monitor:monitor.clone(),app:app.clone(),stop,
            };
            if let Some(server) = server {
                tauri::async_runtime::spawn(async move {
                    serve_loop(server, pipe_name, token, monitor, stop_rx, ui, activity, app, management).await;
                });
            }
            let view = as_connection(Some(&session));
            self.live_generation.store(generation,Ordering::SeqCst);
            *guard = Some(session);
            Ok(view)
        }
        #[cfg(not(windows))]
        {
            let _ = monitor;
            let _ = transport;
            Err("Local agent bridge is Windows-only".into())
        }
    }

    pub fn set_management(&self, enabled: bool) -> Result<AgentConnection, String> {
        {
            let guard = self.state.lock().map_err(|_| "Agent access lock unavailable")?;
            let session = guard.as_ref().ok_or("Agent access is disabled")?;
            *session.management.lock().map_err(|_| "Agent management lock unavailable")? = enabled;
        }
        self.current()
    }

    pub fn acknowledge_view(&self,id:u64,view:AgentView)->Result<(),String> {
        let guard=self.state.lock().map_err(|_| "Agent access lock unavailable")?;
        let session=guard.as_ref().ok_or("Agent access is disabled")?;
        session.ui.lock().map_err(|_| "UI request lock unavailable")?.confirm(id,view)
    }
    pub fn acknowledge_focus(&self,id:u64,pid:u32,creation_ticks:&str,found:bool,
                             monitor:&Monitor)->Result<(),String> {
        // The GUI may have selected a process that died while React was
        // committing. Revalidate against the latest native generation before
        // recording a confirmed receipt; recycled PIDs must fail closed.
        let still_live=found && agent_api::inspect_process(monitor,agent_api::InspectProcess {
            pid,expected_creation_ticks:Some(creation_ticks.to_owned()),
        }).is_ok();
        let guard=match self.state.lock() {
            Ok(guard)=>guard,
            Err(_)=>{ack_probe::set(ack_probe::FAIL_STATE_LOCK); return Err("Agent access lock unavailable".to_string());}
        };
        let Some(session)=guard.as_ref() else {
            ack_probe::set(ack_probe::FAIL_ACCESS_NONE);
            return Err("Agent access is disabled".to_string());
        };
        let mut ui=match session.ui.lock() {
            Ok(ui)=>ui,
            Err(_)=>{ack_probe::set(ack_probe::FAIL_UI_LOCK); return Err("UI request lock unavailable".to_string());}
        };
        match ui.confirm_focus(id,pid,creation_ticks,still_live) {
            Ok(())=>{
                ack_probe::set(if still_live {ack_probe::OK_CONFIRMED} else {ack_probe::OK_NOT_FOUND});
                Ok(())
            }
            Err(error)=>{
                // A rejected acknowledgment must still reach a terminal state.
                // Leaving it pending makes the agent wait out the 10 s expiry for
                // an answer that will never come; the error is still returned so
                // the renderer can surface it.
                ui.reject_focus(id,&error);
                ack_probe::set(ack_probe::FAIL_CONFIRM);
                Err(error)
            }
        }
    }

    pub fn activity(&self)->Result<Vec<AgentEvent>,String> {
        let guard=self.state.lock().map_err(|_|"Agent access lock unavailable")?;
        let Some(session)=guard.as_ref() else {return Ok(Vec::new());};
        Ok(session.activity.lock().map_err(|_|"Activity lock unavailable")?.snapshot())
    }

    /// Current live session generation (0/`None` when disabled), for
    /// adapter start: the adapter captures this once and passes it
    /// unchanged to every `dispatch_payload` call.
    #[allow(dead_code)] // consumed by adapter wiring at final integration; exercised by tests below
    pub(crate) fn current_generation(&self)->Option<u64>{
        self.state.lock().ok().and_then(|guard|guard.as_ref().map(|s|s.generation))
    }

    /// Lock-free liveness mirror for the pre-emit generation recheck.
    /// Deliberately atomic-only: callers hold the UI lock at the emit
    /// point, so re-locking `state` here would invert the state->ui
    /// lock order used by the acknowledge paths.
    fn is_generation_live(&self,generation:u64)->bool{
        generation!=0 && self.live_generation.load(Ordering::SeqCst)==generation
    }

    /// Transport-neutral dispatch seam (Phase 2): a VectorIPC server
    /// adapter (and any future transport) reuses the exact legacy
    /// authorization/activity/dispatch semantics without cloning the
    /// credential. The adapter never receives the token; revocation
    /// (disable/rotation) is effective on the next call because the
    /// session snapshot is taken under the state lock per request.
    /// `ok` mirrors `WireResponse.ok` verbatim; the adapter sets the
    /// transport FLAG_ERROR iff `!ok` (architecture FLAG_ERROR mapping).
    /// Returned payload is uncapped bridge-internal bytes: the adapter
    /// enforces the 131072 product cap before sending.
    #[allow(dead_code)] // consumed by the server adapter at final wiring; exercised by tests below
    pub(crate) fn dispatch_payload(&self,generation:u64,payload:&[u8])->Result<AgentDispatchOutcome,String>{
        let (token,monitor,ui,activity,app,management)={
            let guard=self.state.lock().map_err(|_|"Agent access lock unavailable")?;
            let session=guard.as_ref().filter(|s|s.generation==generation)
                .ok_or("Agent access session revoked or stale generation")?;
            (session.token.clone(),session.monitor.clone(),Arc::clone(&session.ui),Arc::clone(&session.activity),session.app.clone(),Arc::clone(&session.management))
        };
        let live=||self.is_generation_live(generation);
        let response=execute(payload,&token,&monitor,&ui,&activity,app.as_ref(),Some(&live),Some(&management));
        Ok(AgentDispatchOutcome{ok:response.ok,payload:serde_json::to_vec(&response).map_err(|_|"Unable to encode agent response".to_string())?})
    }

    /// Start the opt-in VectorIPC adapter for the current session
    /// (feature `vectoripc` only; legacy pipe unaffected). Captures
    /// the generation at start; the hooks' liveness probe is the
    /// atomic mirror only (never `state.lock`, which adapter workers
    /// may contend with while a disable joins them). The held
    /// session is generation-tagged: only an adapter bound to the
    /// *current* live generation satisfies idempotency; a stale
    /// held instance is shut down (outside every lock) and replaced.
    #[cfg(feature = "vectoripc")]
    pub fn start_vectoripc_adapter(&self, access: Arc<AgentAccess>) -> Result<(), String> {
        let generation = self.current_generation().ok_or("Agent access is disabled")?;
        self.start_vectoripc_adapter_for_generation(access, generation)
    }

    /// Bind only the exact generation captured by the caller. An outer
    /// integration start may capture generation G, lose a race to rotation,
    /// and otherwise accidentally bind G+1 before returning an error.
    /// This exact-generation API cannot start a different session.
    #[cfg(feature = "vectoripc")]
    pub(crate) fn start_vectoripc_adapter_for_generation(
        &self, access: Arc<AgentAccess>, expected_generation: u64,
    ) -> Result<(), String> {
        // A separate transition lock spans stale-listener join AND rebind.
        // Without this, a concurrent start can bind while another caller
        // has removed the old slot but has not released its native endpoint.
        // Never hold the state or adapter lock while joining a worker.
        let _transition = self.adapter_transition.lock()
            .map_err(|_| "VectorIPC lifecycle transition lock unavailable")?;
        let generation = self.current_generation().ok_or("Agent access is disabled")?;
        if generation != expected_generation || !self.is_generation_live(expected_generation) {
            return Err("Agent access generation changed before VectorIPC startup".into());
        }
        let stale = {
            let mut slot = self.adapter.lock()
                .map_err(|_| "VectorIPC adapter lock unavailable")?;
            if slot.as_ref().is_some_and(|(held, _)|
                *held == generation && self.is_generation_live(generation)) {
                return Ok(());
            }
            slot.take()
        };
        if let Some((_, mut stale_session)) = stale {
            // An unexpected listener failure must not be hidden by a
            // successful replacement: release the old endpoint first,
            // and require an explicit retry after surfacing the fault.
            stale_session.shutdown()?;
        }
        if !self.is_generation_live(generation) {
            return Err("Agent access generation revoked before VectorIPC rebind".into());
        }
        let mut session = self.bind_vectoripc_adapter_locked(&access, generation)?;
        // Disable/rotation can revoke the generation while native bind
        // executes. Never publish a stale or immediately dead listener.
        if !self.is_generation_live(generation) {
            let _ = session.shutdown();
            return Err("Agent access generation revoked during VectorIPC bind".into());
        }
        let mut slot = self.adapter.lock()
            .map_err(|_| "VectorIPC adapter lock unavailable")?;
        *slot = Some((generation, session));
        Ok(())
    }

    #[cfg(feature = "vectoripc")]
    fn bind_vectoripc_adapter_locked(
        &self,
        access: &Arc<AgentAccess>,
        generation: u64,
    ) -> Result<crate::vectoripc_server_adapter::AdapterSession, String> {
        let live_access = Arc::clone(access);
        let dispatch_access = Arc::clone(access);
        let hooks = crate::vectoripc_server_adapter::AdapterHooks {
            generation_live: Arc::new(move |g| live_access.is_generation_live(g)),
            dispatch: Arc::new(move |g, payload| {
                dispatch_access.dispatch_payload(g, payload).map(|o| {
                    crate::vectoripc_server_adapter::DispatchOutcome { payload: o.payload, ok: o.ok }
                })
            }),
        };
        crate::vectoripc_server_adapter::AdapterSession::start(generation, hooks)
    }

    /// Stop and join the VectorIPC adapter (feature `vectoripc` only).
    /// The session is taken under the adapter lock, the lock is
    /// released, and only then is the join performed — workers may
    /// still call `dispatch_payload` (which briefly locks `state`)
    /// and the atomic liveness probe, so joining under any of our
    /// locks could deadlock. Revocation was already made immediate
    /// by the generation store in `change_with_app(false)`.
    #[cfg(feature = "vectoripc")]
    pub fn stop_vectoripc_adapter(&self) {
        self.stop_vectoripc_adapter_matching(None);
    }

    /// A stale start/cleanup cannot tear down a newer, valid generation.
    #[cfg(feature = "vectoripc")]
    pub(crate) fn stop_vectoripc_adapter_for_generation(&self, generation: u64) {
        self.stop_vectoripc_adapter_matching(Some(generation));
    }

    #[cfg(feature = "vectoripc")]
    fn stop_vectoripc_adapter_matching(&self, expected_generation: Option<u64>) {
        // Serialize shutdown with startup. The adapter slot is released
        // BEFORE join, but the transition guard prevents premature rebind
        // to an endpoint still owned by the stopped listener.
        let _transition = self.adapter_transition.lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let session = {
            let mut slot = self.adapter.lock()
                .unwrap_or_else(|poison| poison.into_inner());
            if slot.as_ref().is_some_and(|(held, _)| {
                expected_generation.is_none_or(|expected| expected == *held)
            }) {
                slot.take()
            } else {
                None
            }
        };
        if let Some((_, mut session)) = session {
            let _ = session.shutdown();
        }
    }
}

/// Companion executable installed beside the running Task executable.
fn sibling_mcp_executable_path(current_exe: &std::path::Path) -> Option<String> {
    current_exe.parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .map(|dir| dir.join("task-mcp.exe").to_string_lossy().into_owned())
}

/// The sibling companion path, only when that file actually exists.
fn resolved_mcp_executable_path() -> Option<String> {
    let candidate = sibling_mcp_executable_path(&std::env::current_exe().ok()?)?;
    std::path::Path::new(&candidate).is_file().then_some(candidate)
}

fn as_connection(session: Option<&LiveSession>) -> AgentConnection {
    AgentConnection {
        enabled: session.is_some(),
        pipe_name: session.map(|s| s.pipe_name.clone()),
        transport: session.map(|s| match s.transport {
            ServerTransport::Legacy => "legacy",
            ServerTransport::VectorIpc => "vectoripc",
            ServerTransport::Invalid => "invalid",
        }.to_string()),
        session_token: session.map(|s| s.token.clone()),
        read_only: !session.is_some_and(|s| s.management.lock().is_ok_and(|v| *v)),
        persistent_pairing_available: session.is_some_and(|s| s.persistent),
        vectoripc_active: false,
        vectoripc_health: None,
        vectoripc_terminal_reason: None,
        vectoripc_accept_sequence: 0,
        mcp_executable_path: resolved_mcp_executable_path(),
    }
}

impl Drop for LiveSession {
    fn drop(&mut self) {
        #[cfg(windows)]
        self.stop.send_replace(true);
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WireRequest {
    version: u32,
    token: String,
    method: String,
    #[serde(default)]
    params: serde_json::Value,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WireResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<WireError>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WireError {
    code: &'static str,
    message: String,
    retryable: bool,
}
fn error(code: &'static str, message: impl Into<String>, retryable: bool) -> WireResponse {
    WireResponse {ok:false,data:None,error:Some(WireError{code,message:message.into(),retryable})}
}
fn execute(
    payload: &[u8], credential: &str, monitor: &Monitor,
    ui: &Arc<Mutex<UiControl>>, activity: &Arc<Mutex<ActivityRing>>,
    app: Option<&UiHandle>, live: Option<&dyn Fn() -> bool>,
    management: Option<&Mutex<bool>>,
) -> WireResponse {
    let Ok(request) = serde_json::from_slice::<WireRequest>(payload) else {
        return error("INVALID_REQUEST", "Malformed or unsupported request schema.", false);
    };
    if request.version != 1 {
        return error("VERSION_MISMATCH", "Task agent transport version must be 1.", false);
    }
    if !constant_time_equal(request.token.as_bytes(), credential.as_bytes()) {
        return error("NOT_AUTHORIZED", "Agent connection was not authorized.", false);
    }
    let method = match request.method.as_str() {
        "status"=>"status","findProcesses"=>"findProcesses",
        "inspectProcess"=>"inspectProcess","recentHistory"=>"recentHistory",
        "openView"=>"openView","focusProcess"=>"focusProcess","uiStatus"=>"uiStatus",other=>crate::agent_process_api::method_name(other).or_else(||crate::agent_diagnostics::method_name(other)).unwrap_or("unknown"),
    };
    let response=execute_authorized(request,monitor,ui,app,live,management);
    if let Ok(mut ring)=activity.lock() { ring.record(method,&response); }
    response
}

fn execute_authorized(
    request:WireRequest,monitor:&Monitor,ui:&Arc<Mutex<UiControl>>,app:Option<&UiHandle>,live:Option<&dyn Fn() -> bool>,
    management:Option<&Mutex<bool>>,
) -> WireResponse {
    if crate::agent_diagnostics::method_name(&request.method).is_some() {
        if live.is_some_and(|check| !check()) {
            return error("NOT_AUTHORIZED", "Agent connection was revoked.", false);
        }
        return match crate::agent_diagnostics::execute(&request.method, request.params, app) {
            Ok(data) => WireResponse { ok:true, data:Some(data), error:None },
            Err((code,message,retryable)) => error(code,message,retryable),
        };
    }
    if crate::agent_process_api::method_name(&request.method).is_some() {
        let _grant = if crate::agent_process_api::mutation(&request.method) {
            let Some(policy) = management else {
                return error("READ_ONLY", "Enable process management in Task's Agent access settings.", false);
            };
            let Ok(grant) = policy.lock() else {
                return error("SOURCE_BUSY", "Process management policy unavailable.", false);
            };
            if !*grant || live.is_some_and(|check| !check()) {
                return error("READ_ONLY", "Process management is disabled or the agent connection was revoked.", false);
            }
            Some(grant)
        } else { None };
        return match crate::agent_process_api::execute(&request.method, request.params, monitor) {
            Ok(data) => WireResponse { ok:true, data:Some(data), error:None },
            Err(problem) => error(problem.code, problem.message, false),
        };
    }
    if request.method=="focusProcess" {
        let Ok(input)=serde_json::from_value::<FocusProcessRequest>(request.params) else {
            return error("INVALID_PARAMETERS","Expected an exact live PID and creationTicks.",false);
        };
        if input.pid<=4 || input.creation_ticks.is_empty() || input.creation_ticks.len()>20
            || !input.creation_ticks.bytes().all(|byte|byte.is_ascii_digit()) {
            return error("BAD_IDENTITY","Only an exact actionable live process can be focused.",false);
        }
        let observed=match agent_api::inspect_process(monitor,agent_api::InspectProcess {
            pid:input.pid,expected_creation_ticks:Some(input.creation_ticks.clone()),
        }) {
            Ok(observed)=>observed,
            Err(problem)=>return error(problem.code,problem.message,problem.retryable),
        };
        let Some(app)=app else {
            return error("UI_UNAVAILABLE","No Task desktop window is attached to this agent session.",true);
        };
        let Ok(mut state)=ui.lock() else {
            return error("UI_BUSY","Agent navigation state is unavailable.",true);
        };
        let event=state.request_with_focus(AgentView::Processes,Some(input.clone()),Some(observed.sequence));
        if matches!(live,Some(pred) if !pred()) {
            state.pending=None;
            return error("UI_UNAVAILABLE","Agent access was revoked before navigation could be dispatched.",true);
        }
        if !dispatch_navigation(app,&event) {
            state.pending=None;
            return error("UI_UNAVAILABLE","Task could not dispatch this process focus request.",true);
        }
        return WireResponse {
            ok:true,error:None,data:Some(serde_json::json!({
                "requestId":event.request_id,"requestedView":event.view,
                "focusPid":input.pid,"state":"pending","confirmed":false,
                "note":"Selection has been requested, not confirmed. Check task_ui_status with this requestId."
            })),
        };
    }
    if request.method=="openView" {
        let Ok(input)=serde_json::from_value::<OpenViewRequest>(request.params) else {
            return error("INVALID_PARAMETERS","Expected a supported Task view name.",false);
        };
        let Some(app)=app else {
            return error("UI_UNAVAILABLE","No Task desktop window is attached to this agent session.",true);
        };
        let Ok(mut state)=ui.lock() else {
            return error("UI_BUSY","Agent navigation state is unavailable.",true);
        };
        let event=state.request(input.view);
        if matches!(live,Some(pred) if !pred()) {
            state.pending=None;
            return error("UI_UNAVAILABLE","Agent access was revoked before navigation could be dispatched.",true);
        }
        if !dispatch_navigation(app,&event) {
            state.pending=None;
            return error("UI_UNAVAILABLE","Task could not dispatch this navigation request.",true);
        }
        return WireResponse {
            ok:true,error:None,data:Some(serde_json::json!({
                "requestId":event.request_id,"requestedView":event.view,
                "state":"pending","confirmed":false,
                "note":"Delivery was requested, not yet verified. Call task_ui_status with this requestId."
            })),
        };
    }
    if request.method=="uiStatus" {
        let Ok(input)=serde_json::from_value::<UiStatusRequest>(request.params) else {
            return error("INVALID_PARAMETERS","Invalid UI request ID.",false);
        };
        let Ok(state)=ui.lock() else {
            return error("UI_BUSY","Agent navigation state is unavailable.",true);
        };
        return match state.status(input.request_id) {
            Ok(data)=>WireResponse{ok:true,data:Some(data),error:None},
            Err(_)=>error("UNKNOWN_NAVIGATION","The navigation request was superseded or does not exist.",false),
        };
    }
    let outcome = match request.method.as_str() {
        "status" if request.params.is_null() || request.params == serde_json::json!({}) =>
            agent_api::status(monitor).map(|mut status| {
                status.agent_mutations_available = management.is_some_and(|p| p.lock().is_ok_and(|v| *v))
                    && live.is_none_or(|check| check());
                serde_json::to_value(status)
            }),
        "findProcesses" => {
            serde_json::from_value::<agent_api::FindProcesses>(request.params)
                .map_err(|_| agent_api::AgentApiError {
                    code:"INVALID_PARAMETERS",message:"Invalid process filter parameters.",retryable:false
                })
                .and_then(|args| agent_api::find_processes(monitor, args)
                    .map(serde_json::to_value))
        }
        "inspectProcess" => {
            serde_json::from_value::<agent_api::InspectProcess>(request.params)
                .map_err(|_| agent_api::AgentApiError {
                    code:"INVALID_PARAMETERS",message:"Invalid exact process inspection parameters.",retryable:false
                })
                .and_then(|args| agent_api::inspect_process(monitor, args)
                    .map(serde_json::to_value))
        }
        "recentHistory" => {
            serde_json::from_value::<agent_api::RecentHistoryQuery>(request.params)
                .map_err(|_| agent_api::AgentApiError {
                    code:"INVALID_PARAMETERS",message:"Invalid recorder query parameters.",retryable:false
                })
                .and_then(|args| agent_api::recent_history(monitor, args)
                    .map(serde_json::to_value))
        }
        _ => return error("UNKNOWN_METHOD", "Requested agent method is unavailable.", false),
    };
    match outcome {
        Ok(Ok(value)) => WireResponse {ok:true,data:Some(value),error:None},
        Ok(Err(_)) => error("SERIALIZATION_ERROR", "Unable to encode response.", true),
        Err(e) => error(e.code, e.message, e.retryable),
    }
}
fn constant_time_equal(a: &[u8], b: &[u8]) -> bool {
    // The credential has a fixed length; reject other lengths without exposing a prefix.
    if a.len() != 64 || b.len() != 64 {return false;}
    let mut diff=0u8;
    for (&x,&y) in a.iter().zip(b.iter()) { diff |= x ^ y; }
    diff == 0
}

#[cfg(windows)]
pub(crate) fn secure_random() -> Result<[u8;32],String> {
    use windows_sys::Win32::Security::Cryptography::{BCryptGenRandom,BCRYPT_USE_SYSTEM_PREFERRED_RNG};
    let mut result = [0u8;32];
    // NTSTATUS 0 = success; never silently fall back to predictable randomness.
    if unsafe { BCryptGenRandom(std::ptr::null_mut(), result.as_mut_ptr(), 32, BCRYPT_USE_SYSTEM_PREFERRED_RNG) } != 0 {
        return Err("Operating system entropy source unavailable".into());
    }
    Ok(result)
}
#[cfg(windows)]
fn to_hex(bytes: &[u8]) -> String {
    const HEX: &[u8;16] = b"0123456789abcdef";
    let mut output=String::with_capacity(bytes.len()*2);
    for b in bytes {output.push(HEX[(b >> 4) as usize] as char);output.push(HEX[(b & 15) as usize] as char);}
    output
}

#[cfg(windows)]
struct PipeDescriptor(*mut std::ffi::c_void);
#[cfg(windows)]
impl Drop for PipeDescriptor {
    fn drop(&mut self) {
        unsafe { windows_sys::Win32::Foundation::LocalFree(self.0 as *mut _); }
    }
}
#[cfg(windows)]
impl PipeDescriptor {
    fn for_current_user() -> Result<Self,String> {
        use windows_sys::Win32::Foundation::{CloseHandle,LocalFree};
        use windows_sys::Win32::Security::{GetTokenInformation,TokenUser,TOKEN_QUERY,TOKEN_USER};
        use windows_sys::Win32::Security::Authorization::{
            ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW
        };
        use windows_sys::Win32::System::Threading::{GetCurrentProcess,OpenProcessToken};
        use std::{ptr,ffi::c_void};
        let mut token = ptr::null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
            return Err("Cannot inspect local Windows user identity".into());
        }
        let result = (|| {
            let mut required = 0u32;
            unsafe { GetTokenInformation(token, TokenUser, ptr::null_mut(), 0, &mut required); }
            if required == 0 || required > 4096 {return Err("Invalid Windows security token".into());}
            // TOKEN_USER contains pointers; allocate at pointer alignment.
            let mut buffer = vec![0usize;(required as usize).div_ceil(std::mem::size_of::<usize>())];
            if unsafe {GetTokenInformation(token,TokenUser,buffer.as_mut_ptr() as *mut c_void,required,&mut required)} == 0 {
                return Err("Windows security token query failed".into());
            }
            let info = unsafe { &*(buffer.as_ptr() as *const TOKEN_USER) };
            let mut sid_wide = ptr::null_mut();
            if unsafe { ConvertSidToStringSidW(info.User.Sid, &mut sid_wide) } == 0 {
                return Err("User security identifier unavailable".into());
            }
            let sid = unsafe {
                let mut count=0;
                while *sid_wide.add(count) != 0 && count < 200 { count += 1; }
                let value=String::from_utf16_lossy(std::slice::from_raw_parts(sid_wide,count));
                LocalFree(sid_wide as *mut _);
                value
            };
            if !sid.starts_with("S-1-") || !sid.chars().all(|c| c.is_ascii_digit() || c == 'S' || c == '-') {
                return Err("Invalid local user SID".into());
            }
            // Explicitly grant only SYSTEM and the current user (not Everyone/Anonymous).
            let sddl = format!("D:P(A;;GA;;;SY)(A;;GA;;;{sid})");
            let wide:Vec<u16> = sddl.encode_utf16().chain(std::iter::once(0)).collect();
            let mut security = ptr::null_mut();
            if unsafe {ConvertStringSecurityDescriptorToSecurityDescriptorW(wide.as_ptr(),1,&mut security,ptr::null_mut())} == 0 {
                return Err("Local IPC security descriptor creation failed".into());
            }
            Ok(Self(security))
        })();
        unsafe {CloseHandle(token);}
        result
    }
}

#[cfg(windows)]
fn new_pipe(
    name: &str,
    descriptor: &PipeDescriptor,
    first: bool,
) -> std::io::Result<tokio::net::windows::named_pipe::NamedPipeServer> {
    use tokio::net::windows::named_pipe::ServerOptions;
    use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
    let mut options=ServerOptions::new();
    options.reject_remote_clients(true).first_pipe_instance(first);
    let mut attrs=SECURITY_ATTRIBUTES {
        nLength:std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor:descriptor.0,
        bInheritHandle:0,
    };
    unsafe {options.create_with_security_attributes_raw(name,&mut attrs as *mut _ as *mut _)}
}

#[cfg(windows)]
// Each argument is a distinct owned resource for the single-attempt pipe loop;
// a bag struct would only hide which of them the loop mutates.
#[allow(clippy::too_many_arguments)]
async fn serve_loop(
    mut server: tokio::net::windows::named_pipe::NamedPipeServer,
    name: String,
    token: String,
    monitor: Monitor,
    mut stop: tokio::sync::watch::Receiver<bool>,
    ui: Arc<Mutex<UiControl>>,
    activity: Arc<Mutex<ActivityRing>>,
    app: Option<UiHandle>,
    management: Arc<Mutex<bool>>,
) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    // One bounded in-flight client. No queue, sampler, or background refresh.
    loop {
        tokio::select! {
            biased;
            _ = stop.changed() => break,
            connected = server.connect() => {
                if connected.is_err() {break;}
            }
        }
        if *stop.borrow() {break;}
        // Bind a standby instance BEFORE releasing the active instance.
        // This preserves ownership of the pipe namespace across requests;
        // first_pipe_instance is valid only on the initial exclusive bind.
        // At most one connected request and one waiting connection are held.
        let standby = PipeDescriptor::for_current_user()
            .map_err(std::io::Error::other)
            .and_then(|descriptor| new_pipe(&name,&descriptor,false));
        let Ok(next_server) = standby else {break;};
        let response = tokio::select! {
            biased;
            _ = stop.changed() => None,
            result = tokio::time::timeout(
                std::time::Duration::from_secs(3),
                async {
                    let mut prefix=[0u8;4];
                    server.read_exact(&mut prefix).await?;
                    let size=u32::from_le_bytes(prefix) as usize;
                    if size==0 || size>12_288 {
                        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData,"Frame exceeds maximum length"));
                    }
                    let mut body=vec![0u8;size];
                    server.read_exact(&mut body).await?;
                    Ok::<_,std::io::Error>(body)
                }
            ) => match result {
                Ok(Ok(body)) => {
                    // Legacy pre-emit recheck (A4/G4): a disable racing
                    // read-complete must suppress navigation dispatch.
                    let blocking = serde_json::from_slice::<WireRequest>(&body).ok()
                        .is_some_and(|request| crate::agent_diagnostics::needs_blocking(&request.method));
                    if blocking {
                        let (token, monitor, ui, activity, app, management, stop) =
                            (token.clone(), monitor.clone(), ui.clone(), activity.clone(), app.clone(), management.clone(), stop.clone());
                        Some(tauri::async_runtime::spawn_blocking(move || {
                            let live = || !*stop.borrow();
                            execute(&body,&token,&monitor,&ui,&activity,app.as_ref(),Some(&live),Some(&management))
                        }).await.unwrap_or_else(|_| error("SOURCE_BUSY","Inventory worker unavailable.",true)))
                    } else {
                        let live = || !*stop.borrow();
                        Some(execute(&body,&token,&monitor,&ui,&activity,app.as_ref(),Some(&live),Some(&management)))
                    }
                },
                Ok(Err(_)) => Some(error("INVALID_FRAME","Invalid or oversized request frame.",false)),
                Err(_) => Some(error("TIMEOUT","Agent request timed out.",true)),
            }
        };
        if let Some(value)=response
            && let Ok(bytes)=serde_json::to_vec(&value)
            && bytes.len() <= 131_072 {
                let len=(bytes.len() as u32).to_le_bytes();
                let _ = tokio::time::timeout(std::time::Duration::from_secs(3),async {
                    server.write_all(&len).await?;
                    server.write_all(&bytes).await?;
                    server.flush().await
                }).await;
        }
        drop(server);
        if *stop.borrow() {break;}
        server=next_server;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn activity_is_bounded_ordered_and_excludes_sensitive_arguments() {
        let mut ring=ActivityRing::default();
        let result=WireResponse{ok:true,data:Some(serde_json::json!({
            "token":"supersecret","commandLine":"confidential"
        })),error:None};
        for _ in 0..80 { ring.record("status",&result); }
        let events=ring.snapshot();
        assert_eq!(events.len(),64);
        assert_eq!(events[0].id,80);
        assert_eq!(events[63].id,17);
        let serialized=serde_json::to_string(&events).unwrap();
        assert!(!serialized.contains("supersecret"));
        assert!(!serialized.contains("confidential"));
        assert!(events.iter().all(|e|e.method=="status" && e.result=="OK"));
    }

    #[test]
    fn unauthorized_wire_request_is_never_recorded() {
        let monitor=Monitor::start();
        let ui=Arc::new(Mutex::new(UiControl::default()));
        let activity=Arc::new(Mutex::new(ActivityRing::default()));
        let payload=serde_json::to_vec(&serde_json::json!({
            "version":1,"token":"not-authorized","method":"status","params":{}
        })).unwrap();
        let outcome=execute(&payload,&"a".repeat(64),&monitor,&ui,&activity,None,None,None);
        assert_eq!(outcome.error.unwrap().code,"NOT_AUTHORIZED");
        assert_eq!(activity.lock().unwrap().snapshot().len(),0);
    }

    #[test]
    fn ui_navigation_ack_requires_exact_request_and_target() {
        let mut state=UiControl::default();
        assert_eq!(state.status(None).unwrap()["state"],"idle");
        let first=state.request(AgentView::Recorder);
        assert_eq!(state.status(Some(first.request_id)).unwrap()["state"],"pending");
        assert!(state.confirm(first.request_id,AgentView::Services).is_err());
        assert!(state.confirm(first.request_id+1,AgentView::Recorder).is_err());
        assert_eq!(state.status(None).unwrap()["confirmed"],false);
        state.confirm(first.request_id,AgentView::Recorder).unwrap();
        assert_eq!(state.status(Some(first.request_id)).unwrap()["state"],"confirmed");
        let next=state.request(AgentView::Processes);
        assert_ne!(next.request_id,first.request_id);
        assert!(state.status(Some(first.request_id)).is_err());
        assert_eq!(state.status(None).unwrap()["state"],"pending");
    }

    #[test]
    fn process_focus_requires_exact_identity_and_cannot_be_acked_as_plain_navigation() {
        let mut state=UiControl::default();
        let focus=FocusProcessRequest {
            pid:500,creation_ticks:"133777788899900001".into(),
        };
        let event=state.request_with_focus(AgentView::Processes,Some(focus.clone()),Some(42));
        assert_eq!(event.minimum_sequence,Some(42));
        assert_eq!(event.focus,Some(focus.clone()));
        assert!(state.confirm(event.request_id,AgentView::Processes).is_err());
        assert!(state.confirm_focus(event.request_id,500,"133777788899900002",true).is_err());
        assert!(state.confirm_focus(event.request_id,501,&focus.creation_ticks,true).is_err());
        assert!(state.confirm_focus(event.request_id+1,500,&focus.creation_ticks,true).is_err());
        assert_eq!(state.status(Some(event.request_id)).unwrap()["state"],"pending");
        state.confirm_focus(event.request_id,500,&focus.creation_ticks,true).unwrap();
        assert_eq!(state.status(Some(event.request_id)).unwrap()["state"],"confirmed");
        assert!(state.confirm_focus(event.request_id,500,&focus.creation_ticks,false).is_err());
        let missing=state.request_with_focus(AgentView::Processes,Some(focus.clone()),Some(43));
        assert!(state.status(Some(event.request_id)).is_err());
        state.confirm_focus(missing.request_id,500,&focus.creation_ticks,false).unwrap();
        assert_eq!(state.status(Some(missing.request_id)).unwrap()["state"],"not_found");
    }

    #[test]
    fn rejected_focus_ack_resolves_instead_of_leaving_the_request_pending() {
        // Regression: a focus acknowledgment that fails validation used to return
        // an error while leaving `pending` untouched, so an agent polling
        // `task_ui_status` saw `pending` until the 10 s expiry and never learned
        // why. A rejected ack must reach a terminal state and must never confirm.
        let mut state=UiControl::default();
        let focus=FocusProcessRequest{pid:500,creation_ticks:"133777788899900001".into()};
        let event=state.request_with_focus(AgentView::Processes,Some(focus.clone()),Some(42));

        assert!(state.confirm_focus(event.request_id,500,"133777788899900002",true).is_err());
        assert_eq!(state.status(Some(event.request_id)).unwrap()["state"],"pending");

        assert!(state.reject_focus(event.request_id,"pid mismatch"),"the matching request must be resolved");
        let resolved=state.status(Some(event.request_id)).unwrap();
        assert_eq!(resolved["state"],"not_found");
        assert_eq!(resolved["confirmed"],false,"a rejection must never confirm");
        assert_eq!(resolved["lastError"],"pid mismatch","the rejection reason must be observable");

        // An unrelated id must not be able to resolve someone else's request.
        assert!(!state.reject_focus(event.request_id+7,"unrelated"));
        assert_eq!(state.status(Some(event.request_id)).unwrap()["state"],"not_found");
    }

    #[test]
    fn process_focus_rejects_pseudo_processes_without_a_live_sampler() {
        let monitor=Monitor::start();
        let ui=Arc::new(Mutex::new(UiControl::default()));
        let request=WireRequest {
            version:1,token:"secret".into(),method:"focusProcess".into(),
            params:serde_json::json!({"pid":4,"creationTicks":"123"}),
        };
        let result=execute_authorized(request,&monitor,&ui,None,None,None);
        assert_eq!(result.error.unwrap().code,"BAD_IDENTITY");
        assert_eq!(ui.lock().unwrap().status(None).unwrap()["state"],"idle");
    }

    #[test]
    fn credential_match_requires_full_fixed_secret() {
        let a="b".repeat(64);
        assert!(constant_time_equal(a.as_bytes(),a.as_bytes()));
        assert!(!constant_time_equal(a.as_bytes(),"b".repeat(63).as_bytes()));
        assert!(!constant_time_equal(a.as_bytes(),"a".repeat(64).as_bytes()));
    }

    #[cfg(windows)]
    #[test]
    fn management_requires_explicit_grant_and_exact_live_identity() {
        struct ChildGuard(std::process::Child);
        impl Drop for ChildGuard {
            fn drop(&mut self) { let _ = self.0.kill(); let _ = self.0.wait(); }
        }
        let mut child = ChildGuard(std::process::Command::new("ping.exe")
            .args(["-n", "30", "127.0.0.1"])
            .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null()).spawn().unwrap());
        let pid = child.0.id();
        let ticks = crate::process_control::creation_ticks(pid).unwrap().to_string();
        let monitor = Monitor::start();
        let token = "a".repeat(64);
        let (access,activity,_) = seam_access(&monitor,&token,7);
        let request = |method:&str, identity:&str| serde_json::to_vec(&serde_json::json!({
            "version":1,"token":token,"method":method,
            "params":{"pid":pid,"creationTicks":identity}
        })).unwrap();
        let call = |method, identity| -> serde_json::Value {
            let out = access.dispatch_payload(7,&request(method,identity)).unwrap();
            serde_json::from_slice(&out.payload).unwrap()
        };
        assert!(access.current().unwrap().read_only);
        assert_eq!(call("terminateProcess",&ticks)["error"]["code"],"READ_ONLY");
        assert!(child.0.try_wait().unwrap().is_none());
        assert_eq!(call("getProcessPriority",&ticks)["ok"],true);
        assert!(!access.set_management(true).unwrap().read_only);
        assert_eq!(call("terminateProcess","1")["ok"],false);
        assert!(child.0.try_wait().unwrap().is_none());
        assert!(access.set_management(false).unwrap().read_only);
        assert_eq!(call("terminateProcess",&ticks)["error"]["code"],"READ_ONLY");
        assert!(child.0.try_wait().unwrap().is_none());
        access.set_management(true).unwrap();
        let result = call("terminateProcess",&ticks);
        assert_eq!(result["data"]["state"],"termination_requested", "{result}");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while child.0.try_wait().unwrap().is_none() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert!(child.0.try_wait().unwrap().is_some());
        assert_eq!(activity.lock().unwrap().snapshot()[0].method,"terminateProcess");
    }
    #[test]
    fn disabled_state_never_exposes_credentials() {
        let state=AgentAccess::default();
        let status=state.current().unwrap();
        assert!(!status.enabled);
        assert_eq!(status.session_token,None);
        assert_eq!(status.pipe_name,None);
        assert!(!status.persistent_pairing_available);
    }
    #[test]
    fn sibling_mcp_path_resolves_next_to_current_exe() {
        let exe = std::path::PathBuf::from("install").join("task.exe");
        let expected = std::path::PathBuf::from("install").join("task-mcp.exe");
        assert_eq!(
            sibling_mcp_executable_path(&exe).as_deref(),
            Some(expected.to_string_lossy().as_ref())
        );
        assert_eq!(sibling_mcp_executable_path(std::path::Path::new("task.exe")), None);
    }

    #[cfg(windows)]
    async fn exchange(pipe: &str, value: serde_json::Value) -> serde_json::Value {
        use tokio::{net::windows::named_pipe::ClientOptions, io::{AsyncReadExt,AsyncWriteExt}};
        let body=serde_json::to_vec(&value).unwrap();
        let mut attempts=0u8;
        let mut stream=loop {
            match ClientOptions::new().open(pipe) {
                Ok(stream)=>break stream,
                Err(e) if matches!(e.raw_os_error(),Some(231)|Some(2)) && attempts<10 => {
                    attempts+=1;
                    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                }
                Err(e)=>panic!("Restricted Task pipe unavailable: {e}"),
            }
        };
        stream.write_all(&(body.len() as u32).to_le_bytes()).await.unwrap();
        stream.write_all(&body).await.unwrap();
        stream.flush().await.unwrap();
        let mut length=[0u8;4];
        tokio::time::timeout(std::time::Duration::from_secs(3),stream.read_exact(&mut length)).await.unwrap().unwrap();
        let size=u32::from_le_bytes(length) as usize;
        assert!(size <= 131_072);
        let mut output=vec![0u8;size];
        stream.read_exact(&mut output).await.unwrap();
        serde_json::from_slice(&output).unwrap()
    }

    #[cfg(windows)]
    #[tokio::test(flavor="current_thread")]
    async fn live_pipe_requires_credentials_and_revokes_without_reopening() {
        let monitor=Monitor::start();
        let access=AgentAccess::default();
        let active=access.change_with_app_mode(true,monitor.clone(),None,ServerTransport::Legacy)
            .expect("Start local restricted pipe");
        assert!(active.enabled);
        let pipe=active.pipe_name.clone().unwrap();
        let token=active.session_token.clone().unwrap();
        assert_eq!(token.len(),64);
        assert_eq!(access.change_with_app_mode(true,monitor.clone(),None,ServerTransport::Legacy).unwrap().session_token,Some(token.clone()));
        let denied=exchange(&pipe,serde_json::json!({"version":1,"token":"0".repeat(64),"method":"status","params":{}})).await;
        assert_eq!(denied["error"]["code"],"NOT_AUTHORIZED");

        // The native sampler may not yet have published; neither case triggers an extra sample.
        let status=exchange(&pipe,serde_json::json!({"version":1,"token":token,"method":"status","params":{}})).await;
        assert!(status["ok"]==true || status["error"]["code"]=="NOT_READY");

        let invalid=exchange(&pipe,serde_json::json!({"version":1,"token":active.session_token.unwrap(),"method":"findProcesses","params":{"limit":101}})).await;
        // Invalid inputs are rejected even before the first sample, unless not-ready.
        assert!(invalid["error"]["code"]=="BAD_LIMIT" || invalid["error"]["code"]=="NOT_READY");
        access.change(false,monitor).unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(70)).await;
        assert!(tokio::net::windows::named_pipe::ClientOptions::new().open(pipe).is_err(),
            "Disabled integration must not leave an accepting local listener");
    }

    /// Regression: the production caller of `change(true, ..)` is the synchronous
    /// Tauri command `set_agent_connection`, which has no Tokio reactor. This test
    /// deliberately runs on a plain test thread with NO runtime, so it reproduces
    /// the shipped crash (panic at tokio named_pipe.rs:132, "there is no reactor
    /// running") unless the pipe is constructed through the runtime hand-off in
    /// `change_with_app`. Every other test on this path is `#[tokio::test]`, which
    /// supplies the reactor the product never has — that is why the defect shipped.
    #[cfg(windows)]
    #[test]
    fn enabling_agent_access_works_without_an_ambient_tokio_reactor() {
        let monitor = Monitor::start();
        let access = AgentAccess::default();
        let opened = access
            .change_with_app_mode(true, monitor.clone(),None,ServerTransport::Legacy)
            .expect("enabling agent access off-runtime must open a private listener");
        assert!(opened.enabled, "enable must report an active session");
        assert!(
            opened.pipe_name.is_some(),
            "enable must publish a concrete pipe name"
        );
        assert_eq!(
            opened.session_token.as_deref().map(str::len),
            Some(64),
            "enable must issue a full-length session token"
        );
        access
            .change(false, monitor)
            .expect("disable after an off-runtime enable");
    }

    #[cfg(windows)]
    #[tokio::test(flavor="current_thread")]
    async fn real_mcp_sidecar_reads_the_existing_native_sampler() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let exe = root.join("agent-mcp/target/debug/task-mcp.exe");
        let smoke = root.join("scripts/test-task-mcp.mjs");
        if !exe.is_file() {
            eprintln!("Sidecar binary not yet built: skipping cross-crate smoke (build agent-mcp first)");
            return;
        }
        let monitor=Monitor::start();
        // A concrete live sample is required for the MCP protocol receipt.
        let began=std::time::Instant::now();
        while monitor.snapshot_since(0).unwrap().is_none() {
            assert!(began.elapsed()<std::time::Duration::from_secs(10),"Native sampler never published");
            tokio::time::sleep(std::time::Duration::from_millis(60)).await;
        }
        let access=AgentAccess::default();
        let session=access.change_with_app_mode(true,monitor.clone(),None,ServerTransport::Legacy).unwrap();
        let pipe=session.pipe_name.unwrap();
        let token=session.session_token.unwrap();
        let results=tokio::task::spawn_blocking(move || {
            ["2026-07-28","2025-11-25","2024-11-05"].map(|protocol| {
                // Windows developer setups may expose Node through a
                // node.cmd toolchain shim rather than a node.exe in PATH.
                let run=|program:&str|std::process::Command::new(program)
                    .arg(&smoke).current_dir(root).env("TASK_MCP_EXE",&exe)
                    .env("TASK_MCP_PIPE",&pipe).env("TASK_MCP_TOKEN",&token)
                    .env("TASK_MCP_PROTOCOL",protocol).output();
                let result=run("node").or_else(|err| {
                    if err.kind()==std::io::ErrorKind::NotFound {run("node.cmd")} else {Err(err)}
                });
                (protocol,result)
            })
        }).await.unwrap();
        access.change(false,monitor).unwrap();
        for (protocol,result) in results {
            let result=result.expect("Run official MCP sidecar smoke");
            assert!(result.status.success(),
                "MCP protocol {protocol} sidecar failed: stdout={} stderr={}",
                String::from_utf8_lossy(&result.stdout),
                String::from_utf8_lossy(&result.stderr));
            let output=String::from_utf8_lossy(&result.stdout);
            assert!(output.contains("real Task sampler attached via authenticated MCP"));
        }
    }

    #[cfg(windows)]
    #[tokio::test(flavor="current_thread")]
    async fn activity_cannot_leak_across_revoked_sessions() {
        let monitor=Monitor::start();
        let access=AgentAccess::default();
        access.change_with_app_mode(true,monitor.clone(),None,ServerTransport::Legacy).unwrap();
        let old_request_id={
            let guard=access.state.lock().unwrap();
            let live=guard.as_ref().unwrap();
            live.activity.lock().unwrap().record("status",&WireResponse {
                ok:true,data:None,error:None,
            });
            live.ui.lock().unwrap().request(AgentView::Recorder).request_id
        };
        assert!(old_request_id<=9_007_199_254_740_991);
        assert_eq!(access.activity().unwrap().len(),1);
        access.change(false,monitor.clone()).unwrap();
        assert!(access.activity().unwrap().is_empty());
        tokio::time::sleep(std::time::Duration::from_millis(70)).await;
        access.change_with_app_mode(true,monitor.clone(),None,ServerTransport::Legacy).unwrap();
        assert!(access.activity().unwrap().is_empty());
        let new_request_id={
            let guard=access.state.lock().unwrap();
            guard.as_ref().unwrap().ui.lock().unwrap().request(AgentView::Recorder).request_id
        };
        assert_ne!(old_request_id,new_request_id);
        assert!(new_request_id<=9_007_199_254_740_991);
        assert!(access.acknowledge_view(old_request_id,AgentView::Recorder).is_err());
        assert!(access.acknowledge_view(new_request_id,AgentView::Recorder).is_ok());
        access.change(false,monitor).unwrap();
    }

    #[cfg(windows)]
    #[tokio::test(flavor="current_thread")]
    async fn reenable_rotates_credentials_and_pipe_name() {
        let monitor=Monitor::start();
        let access=AgentAccess::default();
        let old=access.change_with_app_mode(true,monitor.clone(),None,ServerTransport::Legacy).unwrap();
        assert_eq!(old.transport.as_deref(), Some("legacy"));
        access.change(false,monitor.clone()).unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(70)).await;
        let next=access.change_with_app_mode(true,monitor.clone(),None,ServerTransport::Legacy).unwrap();
        assert_eq!(next.transport.as_deref(), Some("legacy"));
        assert_ne!(old.pipe_name,next.pipe_name);
        assert_ne!(old.session_token,next.session_token);
        access.change(false,monitor).unwrap();
    }

    // ---- Phase 2 dispatch-seam fixture (synthetic Monitor, no pipe) ----
    #[cfg(windows)]
    fn seam_access(monitor:&Monitor,token:&str,generation:u64)
        -> (AgentAccess,Arc<Mutex<ActivityRing>>,Arc<Mutex<UiControl>>)
    {
        let ui=Arc::new(Mutex::new(UiControl::default()));
        let activity=Arc::new(Mutex::new(ActivityRing::default()));
        let (stop,_rx)=tokio::sync::watch::channel(false);
        let session=LiveSession{
            pipe_name:r"\\.\pipe\task-agent-seam-fixture".into(),transport:ServerTransport::Legacy,
            token:token.into(),persistent:false,management:Arc::new(Mutex::new(false)),
            ui:Arc::clone(&ui),activity:Arc::clone(&activity),
            generation,monitor:monitor.clone(),app:None,stop,
        };
        let access=AgentAccess{
            state:Mutex::new(Some(session)),
            next_generation:AtomicU64::new(generation),
            live_generation:AtomicU64::new(generation),
            #[cfg(feature = "vectoripc")]
            adapter_transition:Mutex::new(()),
            #[cfg(feature = "vectoripc")]
            adapter:Mutex::new(None),
            #[cfg(feature = "vectoripc")]
            progress:Mutex::new(None),
        };
        (access,activity,ui)
    }

    #[cfg(windows)]
    #[test]
    fn seam_dispatch_matches_legacy_for_auth_and_unknown_method(){
        let monitor=Monitor::start();
        let token="a".repeat(64);
        let (access,activity,_ui)=seam_access(&monitor,&token,7);
        // Disabled state: no dispatch possible.
        assert!(AgentAccess::default().dispatch_payload(7,b"{}").is_err());
        for payload_json in [
            serde_json::json!({"version":1,"token":"0".repeat(64),"method":"status","params":{}}),
            serde_json::json!({"version":1,"token":token,"method":"noSuchMethod","params":{}}),
        ] {
            let payload=serde_json::to_vec(&payload_json).unwrap();
            let legacy_ui=Arc::new(Mutex::new(UiControl::default()));
            let legacy_activity=Arc::new(Mutex::new(ActivityRing::default()));
            let legacy=execute(&payload,&token,&monitor,&legacy_ui,&legacy_activity,None,None,None);
            let seam=access.dispatch_payload(7,&payload).unwrap();
            assert_eq!(seam.ok,legacy.ok,"ok must mirror WireResponse.ok verbatim");
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&seam.payload).unwrap(),
                serde_json::to_value(&legacy).unwrap(),
                "seam payload must equal legacy WireResponse bytes"
            );
        }
        // Wrong-token request is never recorded; the authorized
        // unknown-method request is recorded exactly once.
        let events=activity.lock().unwrap().snapshot();
        assert_eq!(events.len(),1);
        assert_eq!(events[0].method,"unknown");
        // Authorized status: parsed ok flag must match the pinned outcome polarity.
        let payload=serde_json::to_vec(&serde_json::json!({
            "version":1,"token":token,"method":"status","params":{}
        })).unwrap();
        let seam=access.dispatch_payload(7,&payload).unwrap();
        let parsed:serde_json::Value=serde_json::from_slice(&seam.payload).unwrap();
        assert_eq!(parsed["ok"].as_bool(),Some(seam.ok));
    }

    #[cfg(windows)]
    #[test]
    fn seam_rejects_stale_generation_and_revocation_without_dispatch(){
        let monitor=Monitor::start();
        let token="a".repeat(64);
        let (access,activity,ui)=seam_access(&monitor,&token,7);
        let payload=serde_json::to_vec(&serde_json::json!({
            "version":1,"token":token,"method":"status","params":{}
        })).unwrap();
        assert_eq!(access.current_generation(),Some(7));
        assert!(access.dispatch_payload(6,&payload).is_err(),"stale generation must not dispatch");
        assert!(access.dispatch_payload(0,&payload).is_err(),"generation 0 must never dispatch");
        assert_eq!(activity.lock().unwrap().snapshot().len(),0,"rejected seams must not record activity");
        assert_eq!(ui.lock().unwrap().status(None).unwrap()["state"],"idle");
        // Revoke exactly as change_with_app(false) does, then the old
        // generation must stay rejected (rotation invalidates immediately).
        access.live_generation.store(0,Ordering::SeqCst);
        *access.state.lock().unwrap()=None;
        assert!(access.dispatch_payload(7,&payload).is_err());
        assert_eq!(access.current_generation(),None);
        assert_eq!(activity.lock().unwrap().snapshot().len(),0);
    }

    #[test]
    fn server_transport_selection_is_exact_and_fail_closed(){
        assert_eq!(server_transport_selection(None),if cfg!(feature="vectoripc") {
            ServerTransport::VectorIpc
        } else { ServerTransport::Legacy });
        assert_eq!(server_transport_selection(Some("legacy")),ServerTransport::Legacy);
        assert_eq!(server_transport_selection(Some("vectoripc")),ServerTransport::VectorIpc);
        for bad in ["","VectorIPC","LEGACY","foo","vectoripc "," legacy"] {
            assert_eq!(server_transport_selection(Some(bad)),ServerTransport::Invalid,"{bad:?} must fail closed");
        }
    }

    #[cfg(all(windows, feature = "vectoripc"))]
    #[test]
    fn adapter_concurrent_starts_bind_once_and_restart_after_stop(){
        let _bind_guard = PRODUCTION_BIND_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let monitor=Monitor::start();
        let token="a".repeat(64);
        let (access,_,_)=seam_access(&monitor,&token,7);
        let access=Arc::new(access);
        // Two concurrent enables: exactly one bind may win; the loser
        // must observe Bound, not ENDPOINT_IN_USE (no racy rollback).
        let a1=Arc::clone(&access);
        let a2=Arc::clone(&access);
        let t1=std::thread::spawn(move||a1.start_vectoripc_adapter(a1.clone()));
        let t2=std::thread::spawn(move||a2.start_vectoripc_adapter(a2.clone()));
        assert!(t1.join().unwrap().is_ok());
        assert!(t2.join().unwrap().is_ok());
        assert_eq!(access.current_generation(),Some(7));
        let status=access.current().unwrap();
        assert_eq!(status.vectoripc_health.as_deref(),Some("listening"));
        assert!(!status.vectoripc_active,"single Listening snapshot must not claim progress-proven active");
        assert_eq!(status.vectoripc_terminal_reason,None);
        // Progress proof is comparative: accept_sequence advances
        // between two samples while the listener is idle-live, and
        // only then does current() report active.
        std::thread::sleep(std::time::Duration::from_millis(300));
        let seq1_status=access.current().unwrap();
        let seq1=seq1_status.vectoripc_accept_sequence;
        std::thread::sleep(std::time::Duration::from_millis(300));
        let progressed=access.current().unwrap();
        assert!(progressed.vectoripc_accept_sequence>seq1,"accept_sequence must advance while listening: {seq1} -> {}",progressed.vectoripc_accept_sequence);
        assert!(progressed.vectoripc_active,"advancing sequence over >250ms proves progress");
        // Stop joins outside locks and frees the endpoint; a fresh
        // start for the same still-live generation binds again.
        access.stop_vectoripc_adapter();
        assert!(access.start_vectoripc_adapter(Arc::clone(&access)).is_ok());
        access.stop_vectoripc_adapter();
        // Operator health must not report a stopped listener active.
        let stopped=access.current().unwrap();
        assert!(!stopped.vectoripc_active);
        assert_eq!(stopped.vectoripc_health,None);
    }

    // Serializes tests that bind the singleton production endpoint.
    #[cfg(all(windows, feature = "vectoripc"))]
    static PRODUCTION_BIND_LOCK: Mutex<()> = Mutex::new(());

    #[cfg(all(windows, feature = "vectoripc"))]
    #[test]
    fn production_adapter_dispatch_parity_over_pipe(){
        let _bind_guard = PRODUCTION_BIND_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // Real-dispatch parity (N1): production AdapterSession::start
        // (sanctioned task.snapshot endpoint) + real dispatch_payload
        // over a real Monitor, vs direct dispatch_payload calls.
        // Serialized: binds the singleton endpoint for this test only.
        let monitor=Monitor::start();
        // Wait for the sampler's first publication so the status
        // case is deterministic (the live-pipe test tolerates the
        // same NOT_READY race; parity needs a ready snapshot).
        let began=std::time::Instant::now();
        while monitor.snapshot_since(0).unwrap().is_none() {
            assert!(began.elapsed()<std::time::Duration::from_secs(10),"native sampler never published");
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let token="a".repeat(64);
        let (access,_,_)=seam_access(&monitor,&token,7);
        let access=Arc::new(access);
        access.start_vectoripc_adapter(Arc::clone(&access)).unwrap();
        let endpoint=vectoripc::Endpoint::new("task.snapshot").unwrap();
        let mut client=vectoripc::Channel::connect(&endpoint,std::time::Duration::from_secs(3)).unwrap();
        let mut buf=vec![0u8;131_072];
        let mut exchange=|client:&mut vectoripc::Channel,op:u32,corr:u64,payload:&[u8]|{
            client.send(&vectoripc::Message::request(op,corr).unwrap(),payload,std::time::Duration::from_secs(3)).unwrap();
            let (header,data)=client.receive(&mut buf,std::time::Duration::from_secs(3)).unwrap();
            (header,serde_json::from_slice::<serde_json::Value>(data).unwrap())
        };
        // (a) correct-token status: ok parity (data is sampler-volatile).
        let payload=serde_json::to_vec(&serde_json::json!({"version":1,"token":token,"method":"status","params":{}})).unwrap();
        let direct=access.dispatch_payload(7,&payload).unwrap();
        let (header,via_pipe)=exchange(&mut client,0x100,41,&payload);
        assert!(!header.is_error() && header.correlation_id()==41 && header.operation()==0x100,
            "status exchange: is_error={} corr={} op={:#x} via_pipe={via_pipe}",header.is_error(),header.correlation_id(),header.operation());
        assert_eq!(via_pipe["ok"],serde_json::json!(direct.ok));
        assert!(direct.ok,"direct status dispatch must succeed: {}",String::from_utf8_lossy(&direct.payload));
        // (b) wrong token: NOT_AUTHORIZED parity, FLAG_ERROR set.
        let payload=serde_json::to_vec(&serde_json::json!({"version":1,"token":"0".repeat(64),"method":"status","params":{}})).unwrap();
        let direct=access.dispatch_payload(7,&payload).unwrap();
        let direct_value:serde_json::Value=serde_json::from_slice(&direct.payload).unwrap();
        let (header,via_pipe)=exchange(&mut client,0x100,42,&payload);
        assert!(header.is_error() && header.correlation_id()==42);
        assert_eq!(via_pipe,direct_value);
        assert_eq!(via_pipe["error"]["code"],"NOT_AUTHORIZED");
        // (c) unknown app op: adapter rewrites method, dispatcher
        // answers UNKNOWN_METHOD - identical to direct dispatch of
        // the rewritten payload.
        let payload=serde_json::to_vec(&serde_json::json!({"version":1,"token":token,"method":"status","params":{}})).unwrap();
        let rewritten=serde_json::to_vec(&serde_json::json!({"version":1,"token":token,"method":"__vectoripc_unknown_operation__","params":{}})).unwrap();
        let direct=access.dispatch_payload(7,&rewritten).unwrap();
        let direct_value:serde_json::Value=serde_json::from_slice(&direct.payload).unwrap();
        let (header,via_pipe)=exchange(&mut client,0x109,43,&payload);
        assert!(header.is_error() && header.correlation_id()==43 && header.operation()==0x109);
        assert_eq!(via_pipe,direct_value);
        assert_eq!(via_pipe["error"]["code"],"UNKNOWN_METHOD");
        drop(client);
        access.stop_vectoripc_adapter();
    }

    #[cfg(all(windows, feature = "vectoripc"))]
    #[test]
    fn concurrent_stop_start_never_races_native_endpoint_release() {
        // Real AgentAccess and sanctioned singleton endpoint, not adapter
        // stub hooks. A startup must never race the preceding listener's
        // destructor when another thread is joining its native workers.
        let _bind_guard = PRODUCTION_BIND_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let monitor = Monitor::start();
        let token = "a".repeat(64);
        let (access, _, _) = seam_access(&monitor, &token, 7);
        let access = Arc::new(access);
        for cycle in 0..12 {
            access.start_vectoripc_adapter(Arc::clone(&access)).unwrap();
            let barrier = Arc::new(std::sync::Barrier::new(3));
            let a1 = Arc::clone(&access);
            let a2 = Arc::clone(&access);
            let b1 = Arc::clone(&barrier);
            let b2 = Arc::clone(&barrier);
            let starter = std::thread::spawn(move || {
                b1.wait();
                a1.start_vectoripc_adapter(Arc::clone(&a1))
            });
            let stopper = std::thread::spawn(move || {
                b2.wait();
                a2.stop_vectoripc_adapter();
            });
            barrier.wait();
            let start_result = starter.join().expect("starter must not panic");
            stopper.join().expect("stopper must not panic");
            assert!(
                start_result.is_ok(),
                "cycle {cycle}: concurrent startup saw a half-destroyed endpoint: {start_result:?}"
            );
            // A concurrent stop may legitimately be last; explicitly bind
            // again and establish a real listening listener before reuse.
            access.start_vectoripc_adapter(Arc::clone(&access))
                .expect("serialized rebind after concurrent stop");
            assert_eq!(access.current().unwrap().vectoripc_health.as_deref(), Some("listening"));
        }
        access.stop_vectoripc_adapter();
    }

    #[cfg(all(windows, feature = "vectoripc"))]
    #[test]
    fn actual_agent_access_four_clients_fifth_fenced_and_token_rotated() {
        // Application dispatch_payload + native four-worker admission +
        // real AgentAccess disable/enable/token generation. Synthetic
        // dispatch hooks cannot certify this lifecycle boundary.
        let _bind_guard = PRODUCTION_BIND_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let monitor = Monitor::start();
        let ready_deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while monitor.snapshot_since(0).unwrap().is_none() {
            assert!(std::time::Instant::now() < ready_deadline, "Task sampler did not publish");
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let access = Arc::new(AgentAccess::default());
        let initial = access.change_with_app_mode(true, monitor.clone(), None, ServerTransport::VectorIpc)
            .expect("enable real Task AgentAccess");
        assert_eq!(initial.transport.as_deref(), Some("vectoripc"));
        assert_eq!(access.current().unwrap().transport.as_deref(), Some("vectoripc"),
            "native selected transport must not be inferred from absent listener health");
        let old_token = initial.session_token.expect("first session token");
        let old_generation = access.current_generation().unwrap();
        access.start_vectoripc_adapter(Arc::clone(&access)).unwrap();
        assert_eq!(access.current().unwrap().transport.as_deref(), Some("vectoripc"));
        let endpoint = vectoripc::Endpoint::new("task.snapshot").unwrap();
        let timeout = std::time::Duration::from_secs(3);
        let exchange = |channel: &mut vectoripc::Channel, correlation: u64, token: &str| {
            let payload = serde_json::to_vec(&serde_json::json!({
                "version": 1, "token": token, "method": "status", "params": {}
            })).unwrap();
            channel.send(&vectoripc::Message::request(0x100, correlation).unwrap(), &payload, timeout)
                .expect("native request send");
            let mut buf = vec![0u8; 131_072];
            let (header, bytes) = channel.receive(&mut buf, timeout).expect("native response");
            assert_eq!(header.correlation_id(), correlation);
            (header, serde_json::from_slice::<serde_json::Value>(bytes).unwrap())
        };
        let mut held = Vec::new();
        for correlation in 1..=4 {
            let mut channel = vectoripc::Channel::connect(&endpoint, timeout).unwrap();
            let (header, reply) = exchange(&mut channel, correlation, &old_token);
            assert!(!header.is_error() && reply["ok"] == true);
            held.push(channel);
        }
        let status = access.adapter.lock().unwrap().as_ref().unwrap().1.health_snapshot();
        assert_eq!(status.channels_active, 4, "four real authenticated Task channels must be engaged");
        assert_eq!(status.requests_dispatched, 4);
        let fifth = vectoripc::Channel::connect(&endpoint, std::time::Duration::from_millis(300));
        if let Ok(mut fifth) = fifth {
            let payload = serde_json::to_vec(&serde_json::json!({
                "version": 1, "token": old_token, "method": "status", "params": {}
            })).unwrap();
            if fifth.send(
                &vectoripc::Message::request(0x100, 5).unwrap(), &payload,
                std::time::Duration::from_millis(300)
            ).is_ok() {
                assert!(
                    fifth.wait_readable(std::time::Duration::from_millis(150)).is_err(),
                    "fifth client received an application response while four channels held capacity"
                );
            }
        }
        assert_eq!(
            access.adapter.lock().unwrap().as_ref().unwrap().1.health_snapshot().requests_dispatched,
            4, "fifth pending client must never execute Task dispatch"
        );
        let revoked_at = std::time::Instant::now();
        assert!(!access.change_with_app_mode(false, monitor.clone(), None, ServerTransport::VectorIpc)
            .unwrap().enabled);
        access.stop_vectoripc_adapter();
        assert!(
            revoked_at.elapsed() < std::time::Duration::from_millis(3500),
            "four-client Task shutdown exceeded bounded native lifecycle budget"
        );
        assert_eq!(access.current_generation(), None);
        assert_eq!(access.current().unwrap().transport, None);
        assert!(access.current().unwrap().vectoripc_health.is_none());
        drop(held);
        let next = access.change_with_app_mode(true, monitor.clone(), None, ServerTransport::VectorIpc)
            .expect("new authenticated generation");
        assert_eq!(next.transport.as_deref(), Some("vectoripc"));
        let new_token = next.session_token.expect("rotated credential");
        let new_generation = access.current_generation().unwrap();
        assert_ne!(old_generation, new_generation);
        assert_ne!(old_token, new_token);
        access.start_vectoripc_adapter(Arc::clone(&access))
            .expect("rebind released endpoint with current generation");
        let mut stale = vectoripc::Channel::connect(&endpoint, timeout).unwrap();
        let (old_header, old_reply) = exchange(&mut stale, 51, &old_token);
        assert!(old_header.is_error());
        assert_eq!(old_reply["error"]["code"], "NOT_AUTHORIZED");
        let mut current = vectoripc::Channel::connect(&endpoint, timeout).unwrap();
        let (header, reply) = exchange(&mut current, 52, &new_token);
        assert!(!header.is_error() && reply["ok"] == true);
        drop(stale);
        drop(current);
        access.change_with_app_mode(false, monitor, None, ServerTransport::VectorIpc).unwrap();
        access.stop_vectoripc_adapter();
    }

    #[cfg(all(windows, feature = "vectoripc"))]
    #[test]
    fn stale_generation_start_and_cleanup_cannot_revoke_new_listener() {
        // A caller that captured generation 7 before a disable/re-enable
        // must neither bind generation 8 nor shut it down on error.
        let _bind_guard = PRODUCTION_BIND_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let monitor = Monitor::start();
        let ready_deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while monitor.snapshot_since(0).unwrap().is_none() {
            assert!(std::time::Instant::now() < ready_deadline, "Task sampler did not publish");
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let (access, _, _) = seam_access(&monitor, &"a".repeat(64), 7);
        let access = Arc::new(access);
        access.start_vectoripc_adapter_for_generation(Arc::clone(&access), 7).unwrap();
        access.change_with_app_mode(false, monitor.clone(), None, ServerTransport::VectorIpc).unwrap();
        access.stop_vectoripc_adapter();
        let rotated = access.change_with_app_mode(true, monitor.clone(), None, ServerTransport::VectorIpc)
            .expect("fresh generation should enable");
        assert_ne!(access.current_generation(), Some(7));
        assert!(rotated.enabled);
        let fresh = access.current_generation().unwrap();
        access.start_vectoripc_adapter_for_generation(Arc::clone(&access), fresh).unwrap();
        let invalid = access.start_vectoripc_adapter_for_generation(Arc::clone(&access), 7);
        assert!(invalid.is_err(), "stale caller must never start a newer generation");
        access.stop_vectoripc_adapter_for_generation(7);
        assert_eq!(access.current_generation(), Some(fresh));
        assert_eq!(access.current().unwrap().vectoripc_health.as_deref(), Some("listening"),
            "stale cleanup must preserve the newer production endpoint");
        let mut client = vectoripc::Channel::connect(
            &vectoripc::Endpoint::new("task.snapshot").unwrap(),
            std::time::Duration::from_secs(3),
        ).expect("fresh listener must still own endpoint");
        let payload = serde_json::to_vec(&serde_json::json!({
            "version":1, "token":rotated.session_token.unwrap(),
            "method":"status", "params":{}
        })).unwrap();
        client.send(&vectoripc::Message::request(0x100, 77).unwrap(),
            &payload, std::time::Duration::from_secs(3)).unwrap();
        let mut buf = [0u8;131_072];
        let (header, data) = client.receive(&mut buf, std::time::Duration::from_secs(3)).unwrap();
        assert_eq!(header.correlation_id(), 77);
        let value: serde_json::Value = serde_json::from_slice(data).unwrap();
        assert_eq!(value["ok"],true);
        drop(client);
        access.change_with_app_mode(false, monitor, None, ServerTransport::VectorIpc).unwrap();
        access.stop_vectoripc_adapter();
    }

    #[cfg(all(windows, feature = "vectoripc"))]
    #[test]
    fn adapter_start_requires_live_generation(){
        // Disabled access: start must fail before any bind attempt,
        // and stop on an empty slot must be a harmless no-op.
        let access=Arc::new(AgentAccess::default());
        assert!(access.start_vectoripc_adapter(Arc::clone(&access)).is_err());
        access.stop_vectoripc_adapter();
        assert_eq!(access.current_generation(),None);
    }

    #[cfg(windows)]
    #[test]
    fn current_reports_inactive_when_generation_revoked(){
        // Operator status must never report a revoked (dead) listener
        // active merely because a session object still exists.
        let monitor=Monitor::start();
        let token="a".repeat(64);
        let (access,_,_)=seam_access(&monitor,&token,7);
        assert!(access.current().unwrap().enabled);
        access.live_generation.store(0,Ordering::SeqCst);
        let status=access.current().unwrap();
        assert!(status.enabled,"session object still present");
        assert!(!status.vectoripc_active,"revoked generation must not report active");
        assert_eq!(status.vectoripc_health,None);
    }

    #[cfg(all(windows, feature = "vectoripc"))]
    #[test]
    fn accept_progress_tolerates_fast_polling(){
        let monitor=Monitor::start();
        let token="a".repeat(64);
        let (access,_,_)=seam_access(&monitor,&token,7);
        // Seed the anchor for generation 7.
        assert!(!access.accept_progress(7,100));
        // Sub-cadence polls (100ms) with an advancing sequence must
        // still prove progress once the 250ms window is crossed,
        // because the anchor is not rebased on every poll.
        let mut progressed=false;
        for i in 1..=10u64 {
            std::thread::sleep(std::time::Duration::from_millis(100));
            progressed=access.accept_progress(7,100+i);
            if progressed { break; }
        }
        assert!(progressed,"advancing sequence under 100ms polling must prove progress");
        // Frozen sequence never proves progress at any cadence.
        assert!(!access.accept_progress(8,500));
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(!access.accept_progress(8,500));
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(!access.accept_progress(8,500));
    }

    #[cfg(all(windows, feature = "vectoripc"))]
    #[tokio::test(flavor = "current_thread")]
    async fn legacy_and_vectoripc_arms_agree_on_deterministic_cases(){
        // Same-session cross-transport equivalence: legacy serve_loop
        // pipe vs production VectorIPC adapter over dispatch_payload,
        // identical payloads, byte-semantic Value equality on the
        // deterministic error cases (status data is sampler-volatile).
        let _bind_guard = PRODUCTION_BIND_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let monitor = Monitor::start();
        let began = std::time::Instant::now();
        while monitor.snapshot_since(0).unwrap().is_none() {
            assert!(began.elapsed() < std::time::Duration::from_secs(10), "native sampler never published");
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        let access = Arc::new(AgentAccess::default());
        let conn = access.change_with_app_mode(true,monitor.clone(),None,ServerTransport::Legacy).unwrap();
        let pipe = conn.pipe_name.clone().unwrap();
        let token = conn.session_token.clone().unwrap();
        let cases: Vec<(u32, serde_json::Value)> = vec![
            (0x100, serde_json::json!({"version":1,"token":"0".repeat(64),"method":"status","params":{}})),
            (0x109, serde_json::json!({"version":1,"token":token,"method":"noSuchMethod","params":{}})),
        ];
        let mut legacy_results = Vec::new();
        for (_, payload) in &cases {
            legacy_results.push(exchange(&pipe, payload.clone()).await);
        }
        access.start_vectoripc_adapter(Arc::clone(&access)).unwrap();
        let endpoint = vectoripc::Endpoint::new("task.snapshot").unwrap();
        let mut client = vectoripc::Channel::connect(&endpoint, std::time::Duration::from_secs(3)).unwrap();
        let mut buf = vec![0u8; 131_072];
        for (idx, (op, payload)) in cases.iter().enumerate() {
            let bytes = serde_json::to_vec(payload).unwrap();
            client.send(&vectoripc::Message::request(*op, 50 + idx as u64).unwrap(), &bytes, std::time::Duration::from_secs(3)).unwrap();
            let (header, data) = client.receive(&mut buf, std::time::Duration::from_secs(3)).unwrap();
            assert!(header.is_error() && header.operation() == *op && header.correlation_id() == 50 + idx as u64);
            let via_pipe: serde_json::Value = serde_json::from_slice(data).unwrap();
            assert_eq!(via_pipe, legacy_results[idx], "legacy/native arms must agree");
        }
        drop(client);
        access.stop_vectoripc_adapter();
        access.change(false, monitor).unwrap();
    }

    #[cfg(all(windows, feature = "vectoripc"))]
    #[tokio::test(flavor = "current_thread")]
    async fn legacy_and_vectoripc_arms_agree_on_same_snapshot(){
        // B6 deterministic-dataset approach (live Monitor): when both
        // arms serve the SAME published snapshot sequence, responses
        // must be identical - status modulo snapshotAgeMs only,
        // findProcesses byte-equal. Sequence rollover between arms
        // retries with a fresh session (bounded 3 attempts).
        let _bind_guard = PRODUCTION_BIND_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let monitor = Monitor::start();
        let began = std::time::Instant::now();
        while monitor.snapshot_since(0).unwrap().is_none() {
            assert!(began.elapsed() < std::time::Duration::from_secs(10), "native sampler never published");
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        fn seq_of(v: &serde_json::Value) -> Option<u64> { v["data"]["sequence"].as_u64() }
        fn normalized(mut v: serde_json::Value) -> serde_json::Value {
            if let Some(data) = v["data"].as_object_mut() { data.remove("snapshotAgeMs"); }
            v
        }
        let access = Arc::new(AgentAccess::default());
        let mut completed = false;
        for _attempt in 0..3 {
            let conn = access.change_with_app_mode(true,monitor.clone(),None,ServerTransport::Legacy).unwrap();
            let pipe = conn.pipe_name.clone().unwrap();
            let token = conn.session_token.clone().unwrap();
            let status_payload = |t: &str| serde_json::json!({"version":1,"token":t,"method":"status","params":{}});
            let find_payload = |t: &str| serde_json::json!({"version":1,"token":t,"method":"findProcesses","params":{}});
            let legacy_status = exchange(&pipe, status_payload(&token)).await;
            access.start_vectoripc_adapter(Arc::clone(&access)).unwrap();
            let endpoint = vectoripc::Endpoint::new("task.snapshot").unwrap();
            let mut client = vectoripc::Channel::connect(&endpoint, std::time::Duration::from_secs(3)).unwrap();
            let mut buf = vec![0u8; 131_072];
            let mut call = |client: &mut vectoripc::Channel, op: u32, corr: u64, payload: &serde_json::Value| {
                let bytes = serde_json::to_vec(payload).unwrap();
                client.send(&vectoripc::Message::request(op, corr).unwrap(), &bytes, std::time::Duration::from_secs(3)).unwrap();
                let (_header, data) = client.receive(&mut buf, std::time::Duration::from_secs(3)).unwrap();
                serde_json::from_slice::<serde_json::Value>(data).unwrap()
            };
            let vipc_status = call(&mut client, 0x100, 61, &status_payload(&token));
            eprintln!("attempt seq legacy={:?} vipc={:?}", seq_of(&legacy_status), seq_of(&vipc_status));
            if seq_of(&legacy_status) == seq_of(&vipc_status) && seq_of(&legacy_status).is_some() {
                assert_eq!(normalized(vipc_status), normalized(legacy_status.clone()), "same-snapshot status must agree modulo snapshotAgeMs");
                let legacy_find = exchange(&pipe, find_payload(&token)).await;
                let vipc_find = call(&mut client, 0x101, 62, &find_payload(&token));
                let find_equal = normalized(vipc_find.clone()) == normalized(legacy_find.clone());
                eprintln!("attempt find_equal_normalized={} legacy_seq={:?} vipc_seq={:?}", find_equal, seq_of(&legacy_find), seq_of(&vipc_find));
                if !find_equal {
                    let (l, v) = (legacy_find["data"].as_object(), vipc_find["data"].as_object());
                    if let (Some(l), Some(v)) = (l, v) {
                        for k in l.keys().chain(v.keys()) {
                            if l.get(k) != v.get(k) {
                                let ls: String = l.get(k).map(|x| x.to_string()).unwrap_or_default().chars().take(160).collect();
                                let vs: String = v.get(k).map(|x| x.to_string()).unwrap_or_default().chars().take(160).collect();
                                eprintln!("find diff key={k} legacy={ls} vipc={vs}");
                            }
                        }
                    } else {
                        eprintln!("find diff non-object legacy={} vipc={}", legacy_find, vipc_find);
                    }
                }
                if find_equal {
                    completed = true;
                }
            }
            drop(client);
            access.stop_vectoripc_adapter();
            access.change(false, monitor.clone()).unwrap();
            if completed { break; }
        }
        assert!(completed, "arms never landed on the same snapshot sequence with equal findProcesses in 3 attempts");
    }

    #[cfg(all(windows, feature = "vectoripc", feature = "diagnostics"))]
    #[test]
    fn frozen_oracle_responses_are_exactly_deterministic(){
        // Two independently constructed frozen Monitors (the
        // cross-process analogue) must produce byte-identical
        // WireResponses with NO normalization: captured_at is
        // fixed post-epoch so snapshotAgeMs is identically 0.
        let token = "a".repeat(64);
        let cases: Vec<serde_json::Value> = vec![
            serde_json::json!({"version":1,"token":token,"method":"status","params":{}}),
            serde_json::json!({"version":1,"token":token,"method":"findProcesses","params":{"query":"proc-01"}}),
            serde_json::json!({"version":1,"token":token,"method":"inspectProcess","params":{"pid":5119,"expectedCreationTicks":"133500000070000133"}}),
            serde_json::json!({"version":1,"token":token,"method":"recentHistory","params":{"limit":1,"topN":3}}),
        ];
        let digests = |monitor: &Monitor| -> Vec<String> {
            cases.iter().map(|payload| {
                let ui = Arc::new(Mutex::new(UiControl::default()));
                let activity = Arc::new(Mutex::new(ActivityRing::default()));
                let bytes = serde_json::to_vec(payload).unwrap();
                let response = execute(&bytes, &token, monitor, &ui, &activity, None, None, None);
                assert!(response.ok, "frozen case must succeed: {}", serde_json::to_string(&response).unwrap());
                let mut hasher = std::collections::hash_map::DefaultHasher::new();
                // Digest over serialized bytes via a simple FNV-free
                // stable hash: use decoded Value re-serialization in
                // sorted-key order through serde_json Map (BTreeMap).
                let value: serde_json::Value = serde_json::from_slice(&serde_json::to_vec(&response).unwrap()).unwrap();
                let canonical = serde_json::to_string(&value).unwrap();
                use std::hash::{Hash, Hasher};
                canonical.hash(&mut hasher);
                format!("{:016x}:{}", hasher.finish(), canonical.len())
            }).collect()
        };
        let a = digests(&frozen_fixture_monitor());
        let b = digests(&frozen_fixture_monitor());
        assert_eq!(a, b, "independent frozen monitors must be byte-identical");
    }

    #[cfg(windows)]
    #[test]
    fn seam_pre_emit_recheck_suppresses_navigation(){
        let monitor=Monitor::start();
        let ui=Arc::new(Mutex::new(UiControl::default()));
        let activity=Arc::new(Mutex::new(ActivityRing::default()));
        let token="a".repeat(64);
        let payload=serde_json::to_vec(&serde_json::json!({
            "version":1,"token":token,"method":"openView","params":{"view":"recorder"}
        })).unwrap();
        let app:UiHandle=();
        // Stale generation at emit point: suppressed before dispatch,
        // pending cleared, distinct revoked message.
        let stale=execute(&payload,&token,&monitor,&ui,&activity,Some(&app),Some(&||false),None);
        let stale_error=stale.error.unwrap();
        assert_eq!(stale_error.code,"UI_UNAVAILABLE");
        assert!(stale_error.message.contains("revoked"),"{}",stale_error.message);
        assert_eq!(ui.lock().unwrap().status(None).unwrap()["state"],"idle");
        // Live generation: reaches dispatch_navigation (test stub returns
        // false), so the legacy could-not-dispatch message surfaces.
        let live=execute(&payload,&token,&monitor,&ui,&activity,Some(&app),Some(&||true),None);
        let live_error=live.error.unwrap();
        assert_eq!(live_error.code,"UI_UNAVAILABLE");
        assert!(live_error.message.contains("could not dispatch"),"{}",live_error.message);
        assert_eq!(ui.lock().unwrap().status(None).unwrap()["state"],"idle");
    }
}
