mod agent_api;
mod agent_preference;
mod agent_pairing;
mod agent_process_api;
mod agent_diagnostics;
#[cfg(feature = "vectoripc")]
pub mod agent_bridge;
#[cfg(not(feature = "vectoripc"))]
mod agent_bridge;
#[cfg(feature = "vectoripc")]
mod vectoripc_server_adapter;
#[cfg(feature = "vectoripc")]
mod vectoripc_server;
#[cfg(feature = "vectoripc")]
pub use flight_recorder::PcodecRecorder;
pub use monitor::Monitor;
#[cfg(feature = "vectoripc")]
pub use monitor_history::HistorySources;
mod authenticode_native;
#[cfg(all(windows, feature = "diagnostics"))]
pub mod composition_webview_probe;
#[cfg(windows)]
mod cpu_utility;
mod disk_identity;
#[cfg(test)]
mod flight_archive;
mod flight_recorder;
mod graph_range;
#[cfg(windows)]
mod gpu_dxgi;
mod hardware_sensors;
mod monitor;
mod monitor_history;
mod dashboard_history;
mod pcodec_block;
mod resource_attribution;
mod resource_attribution_wire;
// Compiled but not subscribed or activated: the qualified provider, explicit
// tracing consent and native acceptance gates are not yet implemented.
#[cfg(windows)]
mod native_cpu;
#[cfg(windows)]
pub mod native_cycle;
pub mod native_process_list;
mod network_details;
mod device_management;
mod bluetooth_manager;
mod pnp_devices;
mod nvidia_nvml;
mod performance_metadata;
mod physical_disk;
mod portgarden;
mod portgarden_audit;
mod process_actions;
mod process_affinity;
pub mod process_control;
mod process_cpu_sets;
mod process_delta;
mod process_dump;
mod process_eco_qos;
mod process_efficiency_mode;
mod process_gpu_attribution;
mod process_icons;
mod process_inspect;
mod process_metadata;
mod process_mutation_safety;
mod process_reputation;
mod process_security;
mod process_wait_chain;
mod public_egress;
mod recorder_clock;
#[allow(dead_code)]
mod resource_trace_correlation;
#[allow(dead_code)]
mod resource_trace_pipeline;
mod runtime_activity;
mod services_control;
mod services_scm;
mod sigcheck_bridge;
#[cfg(all(windows, test))]
mod sigcheck_etw;
mod sigcheck_provider;
#[cfg(all(windows, test))]
mod sigcheck_tcp_probe;
mod snapshot_ring;
mod startup_management;
#[cfg(windows)]
mod startup_scheduler;
#[cfg(not(windows))]
#[path = "startup_scheduler_nonwindows.rs"]
mod startup_scheduler;
mod startup_lane;
mod system_devices;
mod system_inventory;
mod system_memory;
mod task_ifeo_admin;
mod task_launch;
mod task_manager_replacement;
mod task_window_icon;
#[cfg(windows)]
pub mod taskmgr_oem_research;
mod webview_profile;
mod window_picker;
#[cfg(windows)]
mod windows_gpu;

use monitor::Snapshot;
use tauri::{Manager, State};

#[tauri::command]
fn get_agent_connection(
    state: State<'_, std::sync::Arc<agent_bridge::AgentAccess>>,
) -> Result<agent_bridge::AgentConnection, String> {
    state.current()
}

fn install_dir() -> std::path::PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(|dir| dir.to_path_buf()))
        .unwrap_or_else(|| std::path::PathBuf::from("."))
}

#[tauri::command(async)]
fn get_task_manager_replacement_status(
    _app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    let install = install_dir();
    let status = task_manager_replacement::get_replacement_status(&install);
    let mut view = task_ifeo_admin::describe_replacement_status(
        &status,
        install.join("Task.exe").is_file(),
        install.join("TaskManagerBridge.exe").is_file(),
    );
    let install_eligibility = task_manager_replacement::validate_protected_install(&install);
    if view.enabled && install_eligibility.is_err() {
        view.effective = false;
        view.broken = true;
        view.details.push_str(" · Installation protection check failed; repair or disable the replacement.");
    }
    let can_toggle = view.enabled || (matches!(&status, task_manager_replacement::ReplacementStatus::Disabled) && install_eligibility.is_ok());
    let oem = task_ifeo_admin::oem_launch_eligibility(&install, &status);
    Ok(serde_json::json!({
        "enabled": view.enabled,
        "effective": view.effective,
        "broken": view.broken,
        "details": view.details,
        "install_path": install.display().to_string(),
        "canToggle": can_toggle,
        "installError": install_eligibility.err(),
        "oemRoute": oem.as_ref().ok(),
        "oemError": oem.as_ref().err()
    }))
}

/// Direct mutation runs on a worker thread. When Windows reports access denied,
/// the adjacent elevated helper is launched with SEE_MASK_NOCLOSEPROCESS,
/// awaited, and the live registry is re-read before this command can report
/// success. The shared registry module owns the protected-install gate, so a
/// developer checkout is refused before any UAC prompt.
#[tauri::command]
async fn set_task_manager_replacement_enabled(
    enabled: bool,
    _app: tauri::AppHandle,
) -> Result<(), String> {
    let install = install_dir();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = TASK_MANAGER_OPERATION.lock().unwrap_or_else(|e|e.into_inner());
        task_ifeo_admin::apply_replacement_toggle(&install, enabled)
    })
    .await
    .map_err(|error| format!("Task Manager replacement worker unavailable: {error}"))?
}

/// Serialize local toggle and launch decisions; foreign registry writers are
/// still possible, so the direct path verifies the suspended child image.
static TASK_MANAGER_OPERATION: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Ordinary system launch when IFEO is absent; the standalone bridge owns
/// the debug escape only when the replacement is active.
#[cfg(windows)]
#[tauri::command]
async fn launch_oem_task_manager() -> Result<task_ifeo_admin::OemHelperOutcome, String> {
    let install = install_dir();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = TASK_MANAGER_OPERATION.lock().unwrap_or_else(|e|e.into_inner());
        task_ifeo_admin::launch_oem_task_manager(&install)
    })
        .await
        .map_err(|error| format!("OEM Task Manager worker unavailable: {error}"))?
}

/// Usable-UI acknowledgement. Mark the live native HWND with a fresh heartbeat
/// BEFORE signaling the random event for the launching bridge. Ordinary
/// launches refresh the HWND marker without having a per-launch event.
#[tauri::command]
fn notify_task_ready(app: tauri::AppHandle) -> Result<bool, String> {
    #[cfg(windows)]
    task_ifeo_admin::mark_native_window_ready(&app)?;
    #[cfg(not(windows))]
    let _ = app;
    let result = task_ifeo_admin::signal_bridge_ready_from_env();
    if result.is_ok() { startup_lane::ready(); }
    result
}

#[tauri::command]
fn notify_task_not_ready(app: tauri::AppHandle) -> Result<(), String> {
    startup_lane::shell_mounted();
    task_ifeo_admin::mark_native_window_unready(&app)
}

#[tauri::command]
fn get_agent_activity(
    state: State<'_, std::sync::Arc<agent_bridge::AgentAccess>>,
) -> Result<Vec<agent_bridge::AgentEvent>, String> {
    state.activity()
}

#[tauri::command]
fn set_agent_connection(
    enabled: bool,
    state: State<'_, std::sync::Arc<agent_bridge::AgentAccess>>,
    preference: State<'_, agent_preference::AgentPreference>,
    monitor: State<'_, Monitor>,
    app: tauri::AppHandle,
) -> Result<agent_bridge::AgentConnection, String> {
    let _transition = preference.transition.lock().map_err(|_| "Agent preference lock unavailable")?;
    let data_dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    if !enabled {
        let persisted = preference.set(false);
        let stopped = apply_agent_connection(false, state.inner(), monitor.inner(), app, None);
        let revoked = agent_pairing::revoke(&data_dir);
        persisted.map_err(|e| format!("Unable to clear agent startup preference: {e}"))?;
        revoked?;
        return stopped;
    }
    let pairing = agent_pairing::load_or_create(&data_dir)?;
    let result = apply_agent_connection(true, state.inner(), monitor.inner(), app.clone(), Some(pairing))?;
    if let Err(error) = preference.set(true) {
        let _ = apply_agent_connection(false, state.inner(), monitor.inner(), app, None);
        let _ = preference.set(false);
        let _ = agent_pairing::revoke(&data_dir);
        return Err(format!("Unable to save agent startup preference: {error}"));
    }
    if result.session_token.as_ref().is_some_and(|token| agent_pairing::management_enabled(&data_dir, token)) {
        return state.set_management(true);
    }
    Ok(result)
}

fn apply_agent_connection(
    enabled: bool,
    state: &std::sync::Arc<agent_bridge::AgentAccess>,
    monitor: &Monitor,
    app: tauri::AppHandle,
    pairing: Option<[u8; 32]>,
) -> Result<agent_bridge::AgentConnection, String> {
    #[cfg(not(test))]
    let handle = Some(app);
    #[cfg(test)]
    let handle = {
        let _ = app;
        None
    };
    // Compute the native selection ONCE here (W2-2) and pass the
    // enum into session creation; the adapter-start gate below uses
    // the same value instead of re-reading process env.
    let transport = agent_bridge::server_transport_from_env();
    let result = state.change_with_pairing(enabled, monitor.clone(), handle.clone(), transport, pairing)?;
    #[cfg(feature = "vectoripc")]
    {
        if enabled {
            // Explicit native server opt-in only: the Task process
            // environment selects vectoripc. Feature compilation and
            // ordinary Agent-access enable never bind the endpoint by
            // surprise; the MCP client's env cannot select server
            // transport (different process).
            if transport == agent_bridge::ServerTransport::VectorIpc {
                if let Err(error) = crate::vectoripc_server::start(state) {
                    // Fail closed: no half-enabled session without its listener.
                    let _ = state.change_with_app(false, monitor.clone(), handle);
                    return Err(error);
                }
                // `result` predates the bind: re-read so the immediate
                // enable response truthfully reports post-bind health
                // (vectoripc_active/health) instead of stale false/None.
                // No state/adapter lock is held at this point.
                return state.current();
            }
        } else {
            crate::vectoripc_server::stop(state);
        }
    }
    Ok(result)
}

#[tauri::command]
fn set_agent_management(
    enabled: bool,
    state: State<'_, std::sync::Arc<agent_bridge::AgentAccess>>,
    preference: State<'_, agent_preference::AgentPreference>,
    app: tauri::AppHandle,
) -> Result<agent_bridge::AgentConnection, String> {
    let _transition = preference.transition.lock().map_err(|_| "Agent preference lock unavailable")?;
    let data_dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let current = state.current()?;
    let token = current.session_token.ok_or("Agent access is disabled")?;
    if !enabled {
        let stopped = state.set_management(false)?;
        agent_pairing::set_management(&data_dir, &token, false)?;
        return Ok(stopped);
    }
    agent_pairing::set_management(&data_dir, &token, true)?;
    match state.set_management(true) {
        Ok(connection) => Ok(connection),
        Err(error) => {
            let _ = agent_pairing::set_management(&data_dir, &token, false);
            Err(error)
        }
    }
}

#[tauri::command]
fn agent_ack_view(
    request_id: u64,
    view: agent_bridge::AgentView,
    state: State<'_, std::sync::Arc<agent_bridge::AgentAccess>>,
) -> Result<(), String> {
    state.acknowledge_view(request_id, view)
}

#[tauri::command]
fn agent_ack_focus(
    request_id: u64,
    pid: u32,
    creation_ticks: String,
    found: bool,
    state: State<'_, std::sync::Arc<agent_bridge::AgentAccess>>,
    monitor: State<'_, Monitor>,
) -> Result<(), String> {
    // Lock-free marker: proves the command was entered at all. If this stays
    // NEVER, the invoke never reached Rust (deserialization or dispatch).
    crate::agent_bridge::ack_probe::set(crate::agent_bridge::ack_probe::ENTERED);
    state.acknowledge_focus(request_id, pid, &creation_ticks, found, monitor.inner())
}

#[tauri::command(async)]
fn get_wddm_gpu_snapshot_since(
    sequence: u64,
    state: State<'_, windows_gpu::WddmMonitor>,
) -> Result<Option<std::sync::Arc<windows_gpu::WddmSnapshot>>, String> {
    state.since(sequence)
}

// Inspector selection may change rapidly while the sampler is running. Keep
// the optional ToolHelp read path from saturating blocking worker threads.
static DIAGNOSTIC_PERMITS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
static PORT_AUDIT_PERMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
static CPU_SET_PERMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
static WAIT_CHAIN_PERMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
static GPU_ATTRIBUTION_PERMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
static EFFICIENCY_MODE_PERMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
static DUMP_PERMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

#[tauri::command(async)]
fn get_snapshot_since(
    sequence: u64,
    state: State<'_, Monitor>,
) -> Result<Option<Snapshot>, String> {
    state.snapshot_since(sequence)
}

#[tauri::command(async)]
fn get_process_snapshot_delta(
    sequence: u64,
    state: State<'_, Monitor>,
) -> Result<Option<process_delta::ProcessEnvelope>, String> {
    state.snapshot_delta(sequence)
}

#[tauri::command(async)]
fn get_graph_history_since(
    sequence: u64,
    limit: usize,
    state: State<'_, Monitor>,
) -> Result<Vec<monitor_history::MetricFrame>, String> {
    state.graph_history_since(sequence, limit)
}

#[tauri::command(async)]
fn get_dash_history_since(
    cursor: dashboard_history::DashCursor,
    state: State<'_, Monitor>,
    disk: State<'_, physical_disk::PhysicalDiskMonitor>,
    network: State<'_, system_devices::DeviceMonitor>,
    wddm: State<'_, windows_gpu::WddmMonitor>,
    nvidia: State<'_, nvidia_nvml::NvidiaMonitor>,
    hardware: State<'_, hardware_sensors::HardwareMonitor>,
) -> Result<dashboard_history::DashBatch, String> {
    let recording_session = state.dashboard_recording_session();
    let cursor = if cursor.recording_session != recording_session { dashboard_history::DashCursor::default() } else { cursor };
    Ok(dashboard_history::DashBatch {
        recording_session,
        system: state.dash_metric_since(cursor.system)?,
        disk: disk.dashboard_since(cursor.disk)?,
        network: network.dashboard_since(cursor.network)?,
        wddm: wddm.dashboard_since(cursor.wddm)?,
        nvml: nvidia.dashboard_since(cursor.nvml)?,
        ohm: hardware.dashboard_since(cursor.ohm)?,
    })
}

/// Compact device-only recorder replay. Zero additional Windows acquisitions;
/// avoids serializing the process leaderboards used by Flight Recorder.
#[tauri::command(async)]
fn get_device_evidence_since(
    sequence: u64,
    limit: usize,
    state: State<'_, Monitor>,
) -> Result<Vec<monitor_history::DeviceEvidenceFrame>, String> {
    state.device_evidence_since(sequence, limit)
}

#[tauri::command(async)]
fn get_system_memory_since(
    sequence: u64,
    state: State<'_, system_memory::SystemMemoryMonitor>,
) -> Result<Option<std::sync::Arc<system_memory::SystemMemorySnapshot>>, String> {
    state.since(sequence)
}

#[tauri::command]
async fn get_history_since(
    sequence: u64,
    limit: usize,
    state: State<'_, Monitor>,
) -> Result<Vec<serde_json::Value>, String> {
    let monitor = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || monitor.recorded_since(sequence, limit))
        .await
        .map_err(|error| format!("Recorder query worker unavailable: {error}"))?
}

#[tauri::command(async)]
fn get_recorder_health(
    state: State<'_, Monitor>,
) -> Result<monitor_history::RecorderHealth, String> {
    state.recorder_health()
}

#[tauri::command(async)]
fn get_pcodec_recorder_status(
    state: State<'_, Monitor>,
) -> Result<flight_recorder::PcodecRecorderStatus, String> {
    state.pcodec_status()
}

#[tauri::command(async)]
fn get_pcodec_recorder_settings(
    state: State<'_, flight_recorder::PcodecRecorder>,
) -> flight_recorder::RecorderSettings {
    state.settings()
}

#[tauri::command]
async fn set_pcodec_recorder_settings(
    settings: flight_recorder::RecorderSettings,
    state: State<'_, flight_recorder::PcodecRecorder>,
) -> Result<flight_recorder::PcodecRecorderStatus, String> {
    let recorder = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || recorder.set_settings(settings))
        .await
        .map_err(|error| format!("Recorder settings worker unavailable: {error}"))?
}

#[tauri::command]
async fn clear_pcodec_recorder_history(
    state: State<'_, flight_recorder::PcodecRecorder>,
) -> Result<flight_recorder::PcodecRecorderStatus, String> {
    let recorder = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || recorder.clear_disk_history())
        .await
        .map_err(|error| format!("Recorder clear worker unavailable: {error}"))?
}

/// Graph-only Flight Recorder range for Performance/Hardware time navigation.
/// Projects archived frames before serialization (no process leaderboards,
/// only requested hardware sensors) and merges the unsealed RAM tail.
#[tauri::command]
async fn get_graph_range(
    request: graph_range::GraphRangeRequest,
    state: State<'_, Monitor>,
) -> Result<graph_range::GraphRange, String> {
    let monitor = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || monitor.graph_range(request))
        .await
        .map_err(|error| format!("Graph range worker unavailable: {error}"))?
}

#[tauri::command]
async fn get_recorder_range(
    start_at: u64,
    end_at: u64,
    limit: usize,
    state: State<'_, Monitor>,
) -> Result<flight_recorder::RecorderTimeline, String> {
    let monitor = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || monitor.recorded_range(start_at, end_at, limit))
        .await
        .map_err(|error| format!("Recorder query worker unavailable: {error}"))?
}

/// Bounded full-roster CPU/memory attribution history. The payload is
/// self-contained: every identity referenced by a returned frame is included.
#[tauri::command(async)]
fn get_process_attribution_since(
    sequence: u64,
    limit: usize,
    state: State<'_, Monitor>,
) -> Result<resource_attribution::AttributionResponse, String> {
    state.process_attribution_since(sequence, limit)
}

/// Versioned raw IPC: preserve the JSON command for older frontends.
#[tauri::command(async)]
fn get_process_attribution_packed_since(
    sequence: u64,
    limit: usize,
    state: State<'_, Monitor>,
) -> Result<tauri::ipc::Response, String> {
    let packet = state.process_attribution_since(sequence, limit)?;
    resource_attribution_wire::encode(&packet).map(tauri::ipc::Response::new)
}

/// Stateless, epoch-qualified TAC2 with acknowledged identity metadata.
/// Malformed/restarted clients receive an entire retained dictionary.
/// The original self-contained TAC1 and JSON commands remain supported.
#[tauri::command(async)]
fn get_process_attribution_synced_since(
    sequence: u64,
    limit: usize,
    epoch: Option<String>,
    known_through: Option<u64>,
    state: State<'_, Monitor>,
) -> Result<tauri::ipc::Response, String> {
    let packet =
        state.process_attribution_synced_since(sequence, limit, epoch.as_deref(), known_through)?;
    resource_attribution_wire::encode_synced(&packet).map(tauri::ipc::Response::new)
}

#[tauri::command(async)]
async fn get_process_identity(
    pid: u32,
    started_at: u64,
    creation_ticks: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ticks = process_control::creation_ticks(pid)?;
        if let Some(expected) = creation_ticks {
            let expected: u64 = expected
                .parse()
                .map_err(|_| "Invalid exact process identity token".to_string())?;
            if expected == 0 || expected != ticks {
                return Err("Process identity changed since the selected snapshot.".into());
            }
        }
        #[cfg(windows)]
        if process_control::filetime_unix_seconds(ticks) != started_at {
            return Err(
                "Process changed since the selected snapshot; refresh and select again.".into(),
            );
        }
        #[cfg(not(windows))]
        let _ = started_at;
        Ok(ticks.to_string()) // exact u64, never rounded through JavaScript Number
    })
    .await
    .map_err(|error| format!("Identity worker unavailable: {error}"))?
}

#[tauri::command(async)]
async fn terminate_process_exact(
    pid: u32,
    creation_ticks: String,
    state: State<'_, Monitor>,
) -> Result<(), String> {
    let monitor = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || monitor.terminate_exact(pid, &creation_ticks))
        .await
        .map_err(|error| format!("Termination worker unavailable: {error}"))?
}

#[tauri::command(async)]
async fn get_process_priority(
    pid: u32,
    started_at: u64,
    creation_ticks: Option<String>,
) -> Result<process_actions::PrioritySnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let result = process_actions::read(pid, started_at)?;
        if creation_ticks
            .as_ref()
            .is_some_and(|expected| expected != &result.creation_ticks)
        {
            return Err("Process identity changed since the selected snapshot.".into());
        }
        Ok(result)
    })
    .await
    .map_err(|e| format!("Priority inspection worker unavailable: {e}"))?
}

#[tauri::command(async)]
async fn set_process_priority_exact(
    pid: u32,
    creation_ticks: String,
    expected_class: String,
    next_class: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        process_actions::set(pid, &creation_ticks, &expected_class, &next_class)
    })
    .await
    .map_err(|e| format!("Priority worker unavailable: {e}"))?
}

/// Read a selected process's single-group affinity. Multi-group Windows
/// machines are intentionally read-only until a group-aware CPU Sets path exists.
#[tauri::command(async)]
async fn get_process_affinity(
    pid: u32,
    creation_ticks: String,
) -> Result<process_affinity::AffinitySnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || process_affinity::read(pid, &creation_ticks))
        .await
        .map_err(|e| format!("Affinity worker unavailable: {e}"))?
}
#[tauri::command(async)]
async fn set_process_affinity_exact(
    pid: u32,
    creation_ticks: String,
    expected_mask: String,
    next_mask: String,
) -> Result<process_affinity::AffinitySnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        process_affinity::set(pid, &creation_ticks, &expected_mask, &next_mask)
    })
    .await
    .map_err(|e| format!("Affinity mutation worker unavailable: {e}"))?
}

/// Windows CPU Sets are a group-aware soft default, not the process affinity
/// mask. Mutation is deliberately fail-closed above one processor group.
#[tauri::command(async)]
async fn get_process_cpu_sets(
    pid: u32,
    creation_ticks: String,
) -> Result<process_cpu_sets::CpuSetsSnapshot, String> {
    let permit = CPU_SET_PERMIT
        .acquire()
        .await
        .map_err(|_| "CPU Set inspection unavailable".to_string())?;
    let result =
        tauri::async_runtime::spawn_blocking(move || process_cpu_sets::read(pid, &creation_ticks))
            .await
            .map_err(|e| format!("CPU Set inspection worker unavailable: {e}"))?;
    drop(permit);
    result
}
#[tauri::command(async)]
async fn set_process_cpu_sets_exact(
    pid: u32,
    creation_ticks: String,
    expected_cpu_set_ids: Vec<u32>,
    next_cpu_set_ids: Vec<u32>,
) -> Result<process_cpu_sets::CpuSetsSnapshot, String> {
    let permit = CPU_SET_PERMIT
        .acquire()
        .await
        .map_err(|_| "CPU Set change unavailable".to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        process_cpu_sets::set(
            pid,
            &creation_ticks,
            &expected_cpu_set_ids,
            &next_cpu_set_ids,
        )
    })
    .await
    .map_err(|e| format!("CPU Set change worker unavailable: {e}"))?;
    drop(permit);
    result
}

/// On-demand, read-only Windows Wait Chain Traversal for one selected process.
/// WCT is single-flight and bounded inside the module; this permit keeps an
/// optional inspector request from piling work onto the blocking pool.
#[tauri::command(async)]
async fn get_process_wait_chain(
    pid: u32,
    creation_ticks: String,
    timeout_ms: Option<u32>,
) -> Result<process_wait_chain::WaitChainSnapshot, String> {
    // WCT has no hard cancellation and CloseThreadWaitChainSession can wait for
    // the provider. Fail a second request immediately instead of queuing it.
    let permit = WAIT_CHAIN_PERMIT
        .try_acquire()
        .map_err(|_| "Wait chain inspection already in progress".to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        process_wait_chain::inspect(pid, &creation_ticks, timeout_ms)
    })
    .await
    .map_err(|e| format!("Wait chain worker unavailable: {e}"))?;
    drop(permit);
    result
}

/// On-demand per-PID WDDM engine/memory attribution. The module opens a fresh
/// PDH query per call, never a background sampler.
#[tauri::command(async)]
async fn get_process_gpu_attribution(
    pid: u32,
    creation_ticks: String,
) -> Result<process_gpu_attribution::ProcessGpuAttribution, String> {
    let permit = GPU_ATTRIBUTION_PERMIT
        .acquire()
        .await
        .map_err(|_| "GPU attribution inspection unavailable".to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        process_gpu_attribution::read(pid, &creation_ticks)
    })
    .await
    .map_err(|e| format!("GPU attribution worker unavailable: {e}"))?;
    drop(permit);
    result
}

/// Composite Efficiency Mode is one task-owned authority: Low priority plus
/// EcoQoS, applied as two guarded legs with an explicit expected/target triple.
/// It is deliberately not atomic; the native layer reports partial outcomes.
#[tauri::command(async)]
async fn get_process_efficiency_mode(
    pid: u32,
    creation_ticks: String,
) -> Result<process_efficiency_mode::EfficiencyModeSnapshot, String> {
    let permit = EFFICIENCY_MODE_PERMIT
        .acquire()
        .await
        .map_err(|_| "Efficiency Mode inspection unavailable".to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        process_efficiency_mode::read(pid, &creation_ticks)
    })
    .await
    .map_err(|e| format!("Efficiency Mode read worker unavailable: {e}"))?;
    drop(permit);
    result
}
// The eight named fields are the IPC compare-and-set contract the UI echoes
// back; packing them into a tuple would hide the expected/target pairing.
// Kept above `#[tauri::command]` so the command attribute stays adjacent to the
// function it decorates (source-pattern audits match that exact adjacency).
#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
async fn set_process_efficiency_mode_exact(
    pid: u32,
    creation_ticks: String,
    expected_priority_class: String,
    expected_control_mask: u32,
    expected_state_mask: u32,
    target_priority_class: String,
    target_control_mask: u32,
    target_state_mask: u32,
) -> Result<process_efficiency_mode::EfficiencyModeSnapshot, String> {
    let permit = EFFICIENCY_MODE_PERMIT
        .acquire()
        .await
        .map_err(|_| "Efficiency Mode change unavailable".to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        process_efficiency_mode::set(
            pid,
            &creation_ticks,
            &expected_priority_class,
            expected_control_mask,
            expected_state_mask,
            &target_priority_class,
            target_control_mask,
            target_state_mask,
        )
    })
    .await
    .map_err(|e| format!("Efficiency Mode mutation worker unavailable: {e}"))?;
    drop(permit);
    result
}

/// Explicit, user-consented MiniDumpNormal for the selected process. The
/// command takes no destination; the module owns the fixed per-user folder,
/// the 256 MiB write-time cap and every identity/protection check.
#[tauri::command(async)]
async fn create_process_dump(
    pid: u32,
    creation_ticks: String,
    consent: bool,
) -> Result<process_dump::DumpOutcome, String> {
    let permit = DUMP_PERMIT
        .try_acquire()
        .map_err(|_| "A process dump is already in progress".to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        process_dump::create_default(pid, &creation_ticks, consent)
    })
    .await
    .map_err(|e| format!("Minidump worker unavailable: {e}"))?;
    drop(permit);
    result
}

/// Read a process's explicit Windows power-throttling state; this is not
/// Task's own minimized-sampling preference or a Windows process priority.
#[tauri::command(async)]
async fn get_process_eco_qos(
    pid: u32,
    creation_ticks: String,
) -> Result<process_eco_qos::EcoQosSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || process_eco_qos::read(pid, &creation_ticks))
        .await
        .map_err(|e| format!("EcoQoS read worker unavailable: {e}"))?
}
/// Explicit, guarded compare-and-set. Never expose to the read-only MCP lane.
#[tauri::command(async)]
async fn set_process_eco_qos_exact(
    pid: u32,
    creation_ticks: String,
    expected_control_mask: u32,
    expected_state_mask: u32,
    next_mode: String,
) -> Result<process_eco_qos::EcoQosSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        process_eco_qos::set(
            pid,
            &creation_ticks,
            expected_control_mask,
            expected_state_mask,
            &next_mode,
        )
    })
    .await
    .map_err(|e| format!("EcoQoS worker unavailable: {e}"))?
}

#[tauri::command(async)]
async fn reveal_process_executable(pid: u32, creation_ticks: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || process_actions::reveal(pid, &creation_ticks))
        .await
        .map_err(|e| format!("Explorer worker unavailable: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    startup_lane::begin();
    tauri::Builder::default()
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            #[cfg(windows)]
            if let tauri::WindowEvent::ScaleFactorChanged { scale_factor, .. } = event {
                task_window_icon::scale_changed(window, *scale_factor);
            }
            // Handle close requests explicitly so the process terminates cleanly.
            // Custom titlebar + taskbar close + background threads can otherwise
            // leave the process running after the window disappears.
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let app_handle = window.app_handle().clone();
                app_handle.exit(0);
                return;
            }
            let minimized = match event {
                tauri::WindowEvent::Resized(size) if size.width == 0 || size.height == 0 => true,
                // Do not call any OS window API on every frame of a regular
                // user resize/maximize. A positive size matters only when
                // restoring from a previously minimized state.
                tauri::WindowEvent::Resized(_) if runtime_activity::is_minimized() => false,
                tauri::WindowEvent::Resized(_) => return,
                tauri::WindowEvent::Focused(_) => match window.is_minimized() {
                    Ok(value) => value,
                    Err(_) => return,
                },
                _ => return,
            };
            if runtime_activity::set_minimized(minimized) {
                use tauri::{Emitter, Manager};
                let _ = window.app_handle().emit("task-window-activity", minimized);
            }
        })
        .setup(|app| {
            use tauri::Manager;
            startup_lane::begin_setup();
            app.manage(task_window_icon::IconUpdateGate::default());
            #[cfg(windows)]
            app.manage(task_window_icon::WindowIcons::default());
            let data_dir = app.path().app_local_data_dir()?;
            // Retention is housekeeping, not a prerequisite for displaying Task.
            // Keep disk traversal off the event thread and out of the first-paint
            // / initial-sampler interval even on a cold, very large profile.
            webview_profile::schedule_cache_retention(data_dir.join("EBWebView"));
            // Initialize optional collectors first. The independent history
            // worker can now retain timestamped evidence from their immutable
            // snapshots even when Performance/Hardware were never opened.
            // The primary process sampler still never queries those APIs.
            let hardware = hardware_sensors::HardwareMonitor::start();
            let nvidia = nvidia_nvml::NvidiaMonitor::start();
            let wddm = windows_gpu::WddmMonitor::start();
            let disk = physical_disk::PhysicalDiskMonitor::start();
            let network = system_devices::DeviceMonitor::new();
            let sources = monitor_history::HistorySources {
                disk: Some(disk.clone()),
                network: Some(network.clone()),
                hardware: Some(hardware.clone()),
                nvidia: Some(nvidia.clone()),
                wddm: Some(wddm.clone()),
            };
            app.manage(hardware);
            app.manage(nvidia);
            app.manage(wddm);
            app.manage(disk);
            app.manage(network);
            // The new Pcodec store uses a separate database path. The legacy
            // flight-recorder.sqlite file is intentionally not opened or migrated.
            let recorder = flight_recorder::PcodecRecorder::new(data_dir.clone());
            let monitor = Monitor::start_with_recorder(sources, recorder.clone());
            app.manage(recorder);
            app.manage(monitor.clone());
            app.manage(system_memory::SystemMemoryMonitor::start());
            // Restore the explicitly enabled listener and its per-user pairing.
            let preference = agent_preference::AgentPreference::new(&data_dir);
            let access = std::sync::Arc::new(agent_bridge::AgentAccess::default());
            if preference.enabled() {
                if let Err(error) = agent_pairing::load_or_create(&data_dir).and_then(|pairing| {
                    let connection = apply_agent_connection(true, &access, &monitor, app.handle().clone(), Some(pairing))?;
                    if connection.session_token.as_ref().is_some_and(|token| agent_pairing::management_enabled(&data_dir, token)) {
                        access.set_management(true)?;
                    }
                    Ok(())
                }) {
                    eprintln!("Task agent listener restore failed: {error}");
                }
            }
            app.manage(preference);
            app.manage(access);
            if let Some(main) = app.get_webview_window("main") {
                runtime_activity::set_minimized(main.is_minimized().unwrap_or(false));
                #[cfg(windows)]
                task_window_icon::restore_cached(main, data_dir);
            }
            startup_lane::setup_complete();
            Ok(())
        })
        // Persist actual native geometry, not CSS pixels. The plugin avoids
        // restoring positions on disconnected monitors and preserves the
        // normal size independently from a maximized window.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .manage(portgarden::PortMonitor::start())
        .invoke_handler(tauri::generate_handler![
            task_window_icon::set_task_window_icon,
            get_task_manager_replacement_status,
            set_task_manager_replacement_enabled,
            launch_oem_task_manager,
            notify_task_ready,
            notify_task_not_ready,
            get_agent_connection,
            get_agent_activity,
            set_agent_connection,
            set_agent_management,
            agent_ack_view,
            agent_ack_focus,
            pick_window_process,
            cancel_window_process_pick,
            get_snapshot_since,
            get_process_snapshot_delta,
            get_graph_history_since,
            get_dash_history_since,
            get_device_evidence_since,
            get_system_memory_since,
            get_history_since,
            get_recorder_health,
            get_pcodec_recorder_status,
            get_pcodec_recorder_settings,
            set_pcodec_recorder_settings,
            clear_pcodec_recorder_history,
            get_recorder_range,
            get_graph_range,
            get_process_attribution_since,
            get_process_attribution_packed_since,
            get_process_attribution_synced_since,
            get_process_identity,
            terminate_process_exact,
            get_process_priority,
            get_process_eco_qos,
            get_process_affinity,
            set_process_affinity_exact,
            get_process_cpu_sets,
            set_process_cpu_sets_exact,
            get_process_wait_chain,
            get_process_gpu_attribution,
            get_process_efficiency_mode,
            set_process_efficiency_mode_exact,
            create_process_dump,
            set_process_eco_qos_exact,
            set_process_priority_exact,
            reveal_process_executable,
            run_new_task,
            run_new_task_ex,
            get_process_icons,
            get_process_diagnostics,
            get_process_security,
            get_process_metadata,
            hash_process_image,
            lookup_virustotal_file,
            lookup_virustotal_process,
            locate_sigcheck,
            lookup_virustotal_sigcheck,
            set_minimized_efficiency,
            open_virustotal_file,
            get_port_snapshot_since,
            get_port_snapshot_update,
            open_local_port,
            audit_portgarden_census,
            get_hardware_snapshot_since,
            get_hardware_snapshots_since,
            get_gpu_snapshot_since,
            get_gpu_snapshots_since,
            get_wddm_gpu_snapshot_since,
            get_physical_disk_snapshot_since,
            get_device_snapshot,
            get_device_snapshot_since,
            lookup_public_egress_ip,
             refresh_network_configuration,
             get_wireless_inventory,
             get_bluetooth_snapshot,
             execute_bluetooth_action,
             get_volume_identity,
             execute_device_action,
             get_pnp_inventory,
             execute_pnp_action,
            get_network_interface_counters,
            get_system_inventory,
            change_startup_entry,
            change_startup_entries,
            get_service_details,
            change_service
        ])
        .build(tauri::generate_context!())
        .expect("task application runtime failed")
        .run(|app, event| {
            // Every exit path converges on RunEvent::Exit. Signal the
            // Pcodec worker and allow a bounded background tail flush; never
            // drain synchronously on a sampler tick, UI query, or seek.
            if matches!(event, tauri::RunEvent::Exit) {
                use tauri::Manager;
                if let Some(recorder) = app.try_state::<flight_recorder::PcodecRecorder>() {
                    let _ = recorder.shutdown_and_wait(std::time::Duration::from_secs(2));
                }
            }
        });
}

/// Bounded native targeting worker: send only HWND transitions to React.
/// No process sampler work, UI thread polling, or foreground-stealing focus.
#[tauri::command(async)]
async fn pick_window_process(app: tauri::AppHandle) -> Result<window_picker::WindowTarget, String> {
    use tauri::{Emitter, Manager};
    tauri::async_runtime::spawn_blocking(move || {
        window_picker::pick(|hover| {
            let minimized = app
                .get_webview_window("main")
                .and_then(|window| window.is_minimized().ok())
                .unwrap_or(true);
            let _ = app.emit(
                "window-target-hover",
                window_picker::WindowHoverEvent {
                    target: hover,
                    task_minimized: minimized,
                },
            );
        })
    })
    .await
    .map_err(|error| format!("Window target worker failed: {error}"))?
}

#[tauri::command]
fn cancel_window_process_pick() {
    window_picker::cancel();
}

#[tauri::command(async)]
fn get_physical_disk_snapshot_since(
    sequence: u64,
    state: State<'_, physical_disk::PhysicalDiskMonitor>,
) -> Result<Option<std::sync::Arc<physical_disk::PhysicalDiskSnapshot>>, String> {
    state.since(sequence)
}

#[tauri::command(async)]
async fn get_process_icons(
    paths: Vec<String>,
    app: tauri::AppHandle,
) -> Result<Vec<process_icons::IconResult>, String> {
    // An OS-managed, per-user disposable cache; not the durable recorder DB.
    let cache_dir = app
        .path()
        .app_cache_dir()
        .ok()
        .map(|dir| dir.join("process-icons-v1"));
    process_icons::get_process_icons(paths, cache_dir).await
}

#[tauri::command(async)]
async fn get_process_diagnostics(
    pid: u32,
    started_at: u64,
    creation_ticks: Option<String>,
) -> Result<process_inspect::ProcessDiagnostics, String> {
    let permit = DIAGNOSTIC_PERMITS
        .acquire()
        .await
        .map_err(|_| "Process inspector unavailable".to_string())?;
    let diagnostics = tauri::async_runtime::spawn_blocking(move || {
        process_inspect::inspect(pid, started_at, creation_ticks.as_deref())
    })
    .await
    .map_err(|error| format!("Diagnostics worker unavailable: {error}"))?;
    drop(permit);
    diagnostics
}

/// Security token inspection is an explicitly selected, read-only process
/// enrichment; never query tokens in the 900ms bulk process sampler.
#[tauri::command(async)]
async fn get_process_security(
    pid: u32,
    creation_ticks: String,
) -> Result<process_security::ProcessSecurity, String> {
    static PERMITS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let permit = PERMITS
        .acquire()
        .await
        .map_err(|_| "Process token inspector unavailable".to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        process_security::inspect(pid, &creation_ticks)
    })
    .await
    .map_err(|e| format!("Security inspection worker unavailable: {e}"))?;
    drop(permit);
    result
}

/// Image/version/WMI inspection is optional and isolated from the sampler.
#[tauri::command(async)]
async fn get_process_metadata(
    pid: u32,
    started_at: u64,
    creation_ticks: Option<String>,
) -> Result<process_metadata::ImageMetadata, String> {
    static PERMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let permit = PERMIT
        .acquire()
        .await
        .map_err(|_| "Image inspector unavailable".to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        process_metadata::inspect(pid, started_at, creation_ticks.as_deref())
    })
    .await
    .map_err(|error| format!("Image inspector worker unavailable: {error}"))?;
    drop(permit);
    result
}

#[tauri::command(async)]
async fn hash_process_image(
    pid: u32,
    started_at: u64,
) -> Result<process_reputation::HashResult, String> {
    static PERMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let permit = PERMIT
        .acquire()
        .await
        .map_err(|_| "Hashing unavailable".to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        process_reputation::hash_process_image(pid, started_at)
    })
    .await
    .map_err(|e| format!("Hashing worker unavailable: {e}"))?;
    drop(permit);
    result
}

#[tauri::command(async)]
async fn lookup_virustotal_file(
    sha256: String,
    api_key: String,
) -> Result<process_reputation::ReputationResult, String> {
    static PERMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let permit = PERMIT
        .try_acquire()
        .map_err(|_| "Another reputation query is in progress".to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        process_reputation::virustotal_lookup(&sha256, &api_key)
    })
    .await
    .map_err(|e| format!("Reputation worker unavailable: {e}"))?;
    drop(permit);
    result
}

/// Native opt-in route: snapshot the selected file, then query via HTTPS.
#[tauri::command(async)]
async fn lookup_virustotal_process(
    pid: u32,
    started_at: u64,
    api_key: String,
) -> Result<process_reputation::ReputationResult, String> {
    static PERMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let permit = PERMIT
        .try_acquire()
        .map_err(|_| "Another native reputation lookup is in progress".to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let image = process_reputation::hash_process_image(pid, started_at)?;
        process_reputation::virustotal_lookup(&image.sha256, &api_key)
    })
    .await
    .map_err(|e| format!("Native reputation worker unavailable: {e}"))?;
    drop(permit);
    result
}

/// Discover a user-installed Sigcheck without running or downloading it.
#[tauri::command]
fn locate_sigcheck() -> Option<String> {
    sigcheck_provider::find_sigcheck()
}

/// Consent is explicit and per-request. No background upload or secret API key.
#[tauri::command(async)]
async fn lookup_virustotal_sigcheck(
    pid: u32,
    started_at: u64,
    sigcheck_path: String,
    accepted_terms: bool,
    automatic: Option<bool>,
    creation_ticks: Option<String>,
) -> Result<process_reputation::ReputationResult, String> {
    static PERMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let permit = PERMIT
        .try_acquire()
        .map_err(|_| "Another Sigcheck reputation lookup is running".to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        if automatic.unwrap_or(false) {
            sigcheck_provider::query_automatic(
                pid,
                started_at,
                &sigcheck_path,
                accepted_terms,
                creation_ticks.as_deref().unwrap_or(""),
            )
        } else {
            sigcheck_provider::query(pid, started_at, &sigcheck_path, accepted_terms)
        }
    })
    .await
    .map_err(|error| format!("Sigcheck worker unavailable: {error}"))?;
    drop(permit);
    result
}

#[tauri::command(async)]
async fn open_virustotal_file(sha256: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || process_reputation::open_report(&sha256))
        .await
        .map_err(|e| format!("Windows browser launch failed: {e}"))?
}

#[tauri::command]
fn set_minimized_efficiency(enabled: bool) {
    runtime_activity::set_efficiency(enabled);
}

#[tauri::command(async)]
async fn run_new_task(executable: String, arguments: String) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || task_launch::launch(&executable, &arguments))
        .await
        .map_err(|error| format!("Process launch worker unavailable: {error}"))?
}

#[tauri::command(async)]
async fn run_new_task_ex(
    request: task_launch::LaunchRequest,
) -> Result<task_launch::LaunchOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || task_launch::launch_request(request))
        .await
        .map_err(|error| format!("Process launch worker unavailable: {error}"))?
}

#[tauri::command(async)]
fn get_port_snapshot_since(
    sequence: u64,
    state: State<'_, portgarden::PortMonitor>,
) -> Result<Option<std::sync::Arc<portgarden::PortSnapshot>>, String> {
    state.since(sequence)
}

#[tauri::command(async)]
fn get_port_snapshot_update(sequence: u64, known_content: u64, state: State<'_, portgarden::PortMonitor>) -> Result<Option<portgarden::PortUpdate>, String> {
    state.update_since(sequence, known_content)
}

#[tauri::command(async)]
async fn open_local_port(
    pid: u32,
    started_at: u64,
    port: u16,
    state: State<'_, portgarden::PortMonitor>,
) -> Result<(), String> {
    let url = state.local_service_url(pid, started_at, port)?;
    tauri::async_runtime::spawn_blocking(move || portgarden::open_local_url(&url))
        .await
        .map_err(|error| format!("Cannot open default browser: {error}"))?
}

#[tauri::command(async)]
async fn audit_portgarden_census() -> Result<portgarden_audit::AuditReport, String> {
    // Never queue heavy WMI diagnostics behind other audits or the sampler.
    let permit = PORT_AUDIT_PERMIT
        .try_acquire()
        .map_err(|_| "A Port Garden completeness audit is already running".to_string())?;
    let report = tauri::async_runtime::spawn_blocking(portgarden_audit::audit)
        .await
        .map_err(|error| format!("Completeness audit failed: {error}"))?;
    drop(permit);
    report
}

#[tauri::command(async)]
fn get_hardware_snapshot_since(
    sequence: u64,
    state: State<'_, hardware_sensors::HardwareMonitor>,
) -> Result<Option<std::sync::Arc<hardware_sensors::HardwareSnapshot>>, String> {
    state.since(sequence)
}

#[tauri::command(async)]
fn get_hardware_snapshots_since(
    sequence: u64,
    state: State<'_, hardware_sensors::HardwareMonitor>,
) -> Result<Vec<std::sync::Arc<hardware_sensors::HardwareSnapshot>>, String> {
    state.all_since(sequence)
}

#[tauri::command(async)]
fn get_gpu_snapshot_since(
    sequence: u64,
    state: State<'_, nvidia_nvml::NvidiaMonitor>,
) -> Result<Option<std::sync::Arc<nvidia_nvml::NvidiaSnapshot>>, String> {
    state.since(sequence)
}

#[tauri::command(async)]
fn get_gpu_snapshots_since(
    sequence: u64,
    state: State<'_, nvidia_nvml::NvidiaMonitor>,
) -> Result<Vec<std::sync::Arc<nvidia_nvml::NvidiaSnapshot>>, String> {
    state.all_since(sequence)
}

#[tauri::command(async)]
fn get_device_snapshot(
    state: State<'_, system_devices::DeviceMonitor>,
) -> std::sync::Arc<system_devices::DeviceSnapshot> {
    state.get()
}

#[tauri::command(async)]
fn get_device_snapshot_since(
    sequence: u64,
    state: State<'_, system_devices::DeviceMonitor>,
) -> Option<std::sync::Arc<system_devices::DeviceSnapshot>> {
    state.since(sequence)
}

/// Explicit external HTTPS lookup; never called by a native sampler or on
/// startup. The result is this PC's public egress, not the adapter's own IP.
#[tauri::command]
async fn lookup_public_egress_ip() -> Result<public_egress::PublicEgress, String> {
    tauri::async_runtime::spawn_blocking(public_egress::lookup)
        .await
        .map_err(|_| "Public address lookup worker failed".to_string())?
}

/// Queue a local IP Helper refresh on the existing device sampler.
#[tauri::command]
fn refresh_network_configuration() {
    network_details::request_refresh();
}

#[tauri::command]
async fn get_wireless_inventory() -> Result<device_management::WirelessInventory,String> {
    tauri::async_runtime::spawn_blocking(device_management::inventory).await.map_err(|_|"Wireless inventory worker failed".into())
}

#[tauri::command]
async fn get_volume_identity(mount:String) -> Result<device_management::VolumeIdentity,String> {
    tauri::async_runtime::spawn_blocking(move||device_management::volume(&mount)).await.map_err(|_|"Volume identity worker failed".to_string())?
}

#[tauri::command]
async fn execute_device_action(action:device_management::DeviceAction) -> Result<String,String> {
    tauri::async_runtime::spawn_blocking(move||device_management::execute(action)).await.map_err(|_|"Device action worker failed".to_string())?
}

static BLUETOOTH_GATE:tokio::sync::Semaphore=tokio::sync::Semaphore::const_new(1);
#[tauri::command]
async fn get_bluetooth_snapshot(scan:bool)->Result<bluetooth_manager::Snapshot,String>{
    let permit=BLUETOOTH_GATE.acquire().await.map_err(|_|"Bluetooth worker unavailable".to_string())?;
    tauri::async_runtime::spawn_blocking(move||{let _permit=permit;bluetooth_manager::snapshot(scan)}).await.map_err(|_|"Bluetooth worker failed".to_string())?
}
#[tauri::command]
async fn execute_bluetooth_action(action:bluetooth_manager::Action)->Result<String,String>{
    let permit=BLUETOOTH_GATE.acquire().await.map_err(|_|"Bluetooth worker unavailable".to_string())?;
    tauri::async_runtime::spawn_blocking(move||{let _permit=permit;bluetooth_manager::execute(action)}).await.map_err(|_|"Bluetooth action worker failed".to_string())?
}

static PNP_GATE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
#[tauri::command]
async fn get_pnp_inventory(force:Option<bool>) -> Result<pnp_devices::PnpSnapshot,String> {
    let _permit=PNP_GATE.acquire().await.map_err(|_|"Device inventory unavailable".to_string())?;
    tauri::async_runtime::spawn_blocking(move||{
        let _permit=_permit;
        pnp_devices::cached_collect(force.unwrap_or(false))
    }).await.map_err(|_|"PnP inventory worker failed".to_string())?
}
#[tauri::command]
async fn execute_pnp_action(action:pnp_devices::PnpAction) -> Result<String,String> {
    let _permit=PNP_GATE.acquire().await.map_err(|_|"Device control unavailable".to_string())?;
    tauri::async_runtime::spawn_blocking(move||{
        let _permit=_permit;
        pnp_devices::invalidate();
        let result=pnp_devices::act(action);
        pnp_devices::invalidate();
        result
    }).await.map_err(|_|"PnP action worker failed".to_string())?
}

/// NDIS packet statistics are queried only while a network detail inspector
/// is mounted. This never blocks the high-frequency system device sampler.
#[tauri::command]
async fn get_network_interface_counters(
    index: u32,
    adapter_id: String,
) -> Result<Option<network_details::InterfaceCounters>, String> {
    if index == 0 || adapter_id.len() > 128 || adapter_id.is_empty() {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || {
        network_details::interface_counters(index, Some(&adapter_id))
    })
    .await
    .map_err(|_| "Network counter worker failed".to_string())
}

#[tauri::command(async)]
async fn get_system_inventory(
    kind: String,
    force: bool,
) -> Result<std::sync::Arc<system_inventory::InventorySnapshot>, String> {
    system_inventory::collect(kind, force).await
}

#[tauri::command(async)]
async fn change_startup_entry(change: startup_management::StartupChange) -> Result<(), String> {
    system_inventory::mutate_startup(change).await
}

#[tauri::command(async)]
async fn change_startup_entries(changes: Vec<startup_management::StartupChange>) -> Result<Vec<system_inventory::StartupBatchResult>, String> {
    system_inventory::mutate_startup_batch(changes).await
}

#[tauri::command(async)]
async fn change_service(change: services_control::ServiceChange) -> Result<(), String> {
    system_inventory::mutate_service(change).await
}

static SERVICE_DETAIL_PERMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
#[tauri::command(async)]
async fn get_service_details(name: String) -> Result<services_scm::ServiceDetails, String> {
    let permit = SERVICE_DETAIL_PERMIT
        .try_acquire()
        .map_err(|_| "Service inspection is busy; try again".to_string())?;
    let value = tauri::async_runtime::spawn_blocking(move || services_scm::inspect_service(&name))
        .await
        .map_err(|error| format!("Service details worker unavailable: {error}"))?;
    drop(permit);
    value
}
