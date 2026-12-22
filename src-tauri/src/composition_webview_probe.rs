//! Diagnostics-only isolated WebView2 host for the real production renderer.
//! Reuse the native Monitor and the actual read-only IPC handlers. In particular,
//! never call the production app setup: no archive, geometry plugin, readiness
//! marker, agent pipe, optional device collectors, ETW, or mutation commands.
use serde::Serialize;
use sha2::Digest;
use std::{
    collections::{BTreeMap, VecDeque},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Instant,
};
use tauri::{Manager, State, WebviewUrl, WebviewWindowBuilder};

const PROBE_IDENTIFIER: &str = "dev.thelabcorner.task.composition-probe";
// The native probe embeds the production Vite assets at compile time. Make
// that dependency explicit: rebuilding Vite alone must never be misreported
// as a successful test of the NEW frontend against an OLD embedded bundle.
const PROBE_FRONTEND_INDEX: &str = include_str!("../../dist/index.html");

const FIXTURE_ROWS: u32 = 2_000;
const FIXTURE_FRAMES: u64 = 360;

struct Fixture {
    epoch_ms: u64,
    next: Mutex<u64>,
    churn_since: Mutex<Option<u64>>,
}

impl Fixture {
    fn new() -> Self {
        Self {
            epoch_ms: crate::monitor::Snapshot::empty()
                .captured_at
                .saturating_sub(FIXTURE_FRAMES * 900),
            next: Mutex::new(1),
            churn_since: Mutex::new(None),
        }
    }

    fn begin_churn(&self) -> u64 {
        // Stable lock order: next -> churn_since in both operations.
        let next = self.next.lock().unwrap();
        // Repeated activation must not restart the synthetic generation
        // counter and accidentally reuse the PID+birth of a prior wave.
        *self.churn_since.lock().unwrap().get_or_insert(*next)
    }

    fn advance(&self, monitor: &crate::monitor::Monitor) -> u64 {
        let mut next = self.next.lock().unwrap();
        let sequence = *next;
        let churn_since = *self.churn_since.lock().unwrap();
        let mib = 1024 * 1024;
        let rows: Vec<_> = (0..FIXTURE_ROWS)
            .map(|index| {
                // Rotate the last 100 process generations per sample without
                // inventing native process ownership for other fixture rows.
                let generation = churn_since.and_then(|start| {
                    (sequence >= start && index >= FIXTURE_ROWS - 100).then_some(sequence - start)
                });
                let pid = generation.map_or(100_000 + index, |generation| {
                    // Recycled synthetic PIDs after ten million waves still
                    // have NEW exact birth tokens, like native Windows reuse.
                    20_000_000 + (generation % 10_000_000) as u32 * 100 + index
                        - (FIXTURE_ROWS - 100)
                });
                let memory = (8 + (u64::from(index) % 20) + sequence % 5) * mib;
                let cpu = if index < 8 {
                    0.5 + ((u64::from(index) + sequence) % 8) as f32 * 0.15
                } else {
                    0.001 + ((u64::from(index) + sequence) % 10) as f32 * 0.0005
                };
                crate::monitor::ProcessRow {
                    pid,
                    parent_pid: (index > 0).then_some(100_000 + index.saturating_sub(1) / 4),
                    started_at: 1_700_000_000,
                    creation_ticks: Some(Arc::from({
                        let offset = generation.map_or(0, |value| {
                            value
                                .checked_add(1)
                                .and_then(|wave| wave.checked_mul(100_000))
                                .expect("Synthetic generation FILETIME capacity exceeded")
                        });
                        133_700_000_000_000_000_u64
                            .checked_add(u64::from(index))
                            .and_then(|value| value.checked_add(offset))
                            .expect("Synthetic FILETIME capacity exceeded")
                            .to_string()
                    })),
                    name: Arc::from(format!("fixture-family-{:02}.exe", index % 40)),
                    executable: None,
                    cpu,
                    cpu_ready: (u64::from(index) + sequence) % 257 != 0,
                    cycle_cpu: None,
                    cpu_time_ms: None,
                    memory,
                    working_set: Some(memory),
                    virtual_memory: memory,
                    read_bytes_per_sec: 0,
                    written_bytes_per_sec: 0,
                    read_bytes_total: 0,
                    written_bytes_total: 0,
                    thread_count: None,
                    handle_count: None,
                    base_priority: None,
                    session_id: None,
                    page_faults: None,
                    peak_working_set: None,
                    peak_virtual_memory: None,
                }
            })
            .collect();
        let cpu = 30.0 + (sequence % 100) as f32 * 0.2;
        monitor.diagnostic_publish_fixture(crate::monitor::Snapshot {
            sequence,
            captured_at: self.epoch_ms + sequence * 900,
            captured_mono_ms: sequence * 900,
            cpu_sample_interval_ms: 900,
            cpu_sample_source: "nt-kernel",
            system_cpu_source: "nt-processor-time",
            cpu,
            logical_cpus: 24,
            logical_cpu_usage: vec![cpu; 24],
            cpu_brand: "SYNTHETIC 2,000-process fixture".into(),
            total_memory: 128 * 1024 * mib,
            used_memory: 64 * 1024 * mib,
            process_count: rows.len(),
            rows: rows.into(),
            ..crate::monitor::Snapshot::empty()
        });
        *next += 1;
        sequence
    }
}

#[tauri::command]
fn composition_probe_advance_fixture(
    monitor: State<'_, crate::monitor::Monitor>,
    fixture: State<'_, Option<Fixture>>,
) -> Result<u64, String> {
    fixture
        .inner()
        .as_ref()
        .map(|fixture| fixture.advance(&monitor))
        .ok_or_else(|| "Synthetic advancement unavailable in live mode".into())
}

#[tauri::command]
fn composition_probe_begin_churn(fixture: State<'_, Option<Fixture>>) -> Result<u64, String> {
    fixture
        .inner()
        .as_ref()
        .map(Fixture::begin_churn)
        .ok_or_else(|| "Synthetic churn unavailable in live mode".into())
}

#[tauri::command]
fn composition_probe_advance_fixture_batch(
    count: u16,
    monitor: State<'_, crate::monitor::Monitor>,
    fixture: State<'_, Option<Fixture>>,
) -> Result<u64, String> {
    if !(1..=12).contains(&count) {
        return Err("Synthetic batch count must be between 1 and 12".into());
    }
    let fixture = fixture
        .inner()
        .as_ref()
        .ok_or_else(|| "Synthetic batch unavailable in live mode".to_string())?;
    let mut last = 0;
    for _ in 0..count {
        last = fixture.advance(&monitor);
    }
    Ok(last)
}

#[tauri::command]
fn composition_probe_retention(monitor: State<'_, crate::monitor::Monitor>) -> serde_json::Value {
    let (frames, estimated_bytes, identities) = monitor.diagnostic_retention();
    serde_json::json!({"frames":frames,"estimatedBytes":estimated_bytes,"identities":identities})
}

// Diagnostics-only O(1) published sampler metadata: never scan processes
// or transfer the roster merely to benchmark the real native sampler.
#[tauri::command]
fn composition_probe_sampler_tick(
    since: u64,
    monitor: State<'_, crate::monitor::Monitor>,
) -> Result<Option<serde_json::Value>, String> {
    Ok(monitor.snapshot_since(since)?.map(|snapshot| {
        serde_json::json!({
            "sequence": snapshot.sequence,
            "durationMs": snapshot.duration_ms,
            "processCount": snapshot.process_count,
            "intervalMs": snapshot.cpu_sample_interval_ms,
            "reducedCadence": snapshot.reduced_cadence,
            "cpuSampleSource": snapshot.cpu_sample_source,
            "systemCpuSource": snapshot.system_cpu_source,
        })
    }))
}

fn profile() -> Result<PathBuf, std::io::Error> {
    let root = std::env::var_os("TASK_COMPOSITION_PROBE_DATA")
        .map(PathBuf::from)
        .ok_or_else(|| std::io::Error::other("A fresh test-owned probe directory is required"))?
        .canonicalize()?;
    if !root.is_dir()
        || !root
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with("task-composition-probe-"))
        || root.read_dir()?.next().is_some()
    {
        return Err(std::io::Error::other(
            "Probe directory must be empty and test-owned; refusing a reused profile",
        ));
    }
    Ok(root)
}

#[tauri::command]
fn composition_probe_identity(
    app: tauri::AppHandle,
    fixture: State<'_, Option<Fixture>>,
) -> serde_json::Value {
    serde_json::json!({
        "pid": std::process::id(),
        "identifier": app.config().identifier,
        "frontendIndexSha256": format!("{:x}", sha2::Sha256::digest(PROBE_FRONTEND_INDEX.as_bytes())),
        "scope": if fixture.inner().is_some() { "synthetic-full-window-no-archive" } else { "read-only-monitor-no-archive" }
    })
}

pub fn run() {
    let root = profile().expect("unsafe composition probe directory");
    eprintln!("composition probe: validated fresh profile");
    // Tauri's context codegen resolves the canonical config from the supplied
    // file's parent directory. Use a separate directory, not another name
    // beside the production config, to keep configuration and assets isolated.
    let context = tauri::generate_context!("composition-probe/tauri.conf.json");
    assert_eq!(context.config().identifier, PROBE_IDENTIFIER);
    eprintln!("composition probe: validated distinct application context");
    let data = root.join("webview");
    std::fs::create_dir(&data).expect("cannot create test-owned WebView2 directory");
    tauri::Builder::default()
        .setup(move |app| {
            // Verify the compiled context before creating a window or sampler.
            assert_eq!(app.config().identifier, PROBE_IDENTIFIER);
            let synthetic =
                std::env::var("TASK_COMPOSITION_PROBE_FIXTURE").as_deref() == Ok("full-window");
            if synthetic {
                let fixture = Fixture::new();
                let monitor = crate::monitor::Monitor::diagnostic_fixture();
                for _ in 0..FIXTURE_FRAMES {
                    fixture.advance(&monitor);
                }
                app.manage(monitor);
                app.manage(Some(fixture));
            } else {
                eprintln!("composition probe: starting read-only monitor");
                app.manage(crate::monitor::Monitor::start_with_sources(
                    crate::monitor_history::HistorySources::default(),
                ));
                app.manage(None::<Fixture>);
            }
            app.manage(ProbeEvidence::default());
            eprintln!("composition probe: creating WebView2 window");
            let mut window =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title(if synthetic {
                        "TASK SYNTHETIC composition benchmark"
                    } else {
                        "TASK Resource Composition diagnostic"
                    })
                    .inner_size(1360.0, 850.0)
                    .min_inner_size(850.0, 570.0)
                    .decorations(false)
                    .focused(false)
                    .data_directory(data.clone());
            if let Some(port) = std::env::var("TASK_COMPOSITION_PROBE_PORT")
                .ok()
                .and_then(|value| value.parse::<u16>().ok())
                .filter(|port| *port >= 1024)
            {
                window = window.additional_browser_args(&format!(
                    "--remote-debugging-address=127.0.0.1 --remote-debugging-port={port}"
                ));
            }
            window
                .on_page_load(|_, payload| {
                    eprintln!("composition probe: page {:?}", payload.event());
                })
                .build()?;
            eprintln!("composition probe: WebView2 window created");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            composition_probe_identity,
            composition_probe_evidence,
            composition_probe_retention,
            composition_probe_sampler_tick,
            composition_probe_advance_fixture,
            composition_probe_begin_churn,
            composition_probe_advance_fixture_batch,
            crate::get_snapshot_since,
            crate::get_process_snapshot_delta,
            crate::get_graph_history_since,
            get_process_attribution_since,
            get_process_attribution_packed_since,
            get_process_attribution_synced_since,
            crate::get_history_since,
            crate::get_recorder_health,
            crate::get_device_evidence_since,
        ])
        .run(context)
        .expect("isolated composition probe failed");
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProbeCall {
    sequence: u64,
    elapsed: f64,
    frames: usize,
    identities: usize,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProbeFrame {
    sequence: u64,
    captured_at: u64,
    cpu: f64,
    assigned: f64,
    unassigned: f64,
    ready: usize,
    rows: usize,
    idle: bool,
    cpu_source: &'static str,
    system_cpu_source: &'static str,
    memory_kind: &'static str,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProbeState {
    call_count: u64,
    packed_call_count: u64,
    synced_call_count: u64,
    calls: VecDeque<ProbeCall>,
    frames: BTreeMap<u64, ProbeFrame>,
}

#[derive(Default)]
struct ProbeEvidence(Mutex<ProbeState>);

// Diagnostics-only adapter: delegate to the actual production IPC handler,
// returning the same untouched packet. Record only bounded aggregate evidence;
// no raw process names/identities or additional process sampling.
#[tauri::command(async)]
fn get_process_attribution_since(
    sequence: u64,
    limit: usize,
    state: State<'_, crate::monitor::Monitor>,
    evidence: State<'_, ProbeEvidence>,
) -> Result<crate::resource_attribution::AttributionResponse, String> {
    let start = Instant::now();
    let result = crate::get_process_attribution_since(sequence, limit, state);
    let elapsed = start.elapsed().as_secs_f64() * 1000.0;
    if let Ok(mut probe) = evidence.0.lock() {
        probe.call_count += 1;
        if let Ok(packet) = &result {
            probe.calls.push_back(ProbeCall {
                sequence,
                elapsed,
                frames: packet.frames.len(),
                identities: packet.identities.len(),
            });
            while probe.calls.len() > 256 {
                probe.calls.pop_front();
            }
            let idle = packet.identities.iter().any(|identity| identity.pid == 0);
            for frame in &packet.frames {
                let (assigned, ready) = frame
                    .processes
                    .iter()
                    .filter(|row| row.3 == 1)
                    .fold((0.0_f64, 0_usize), |(sum, count), row| {
                        (sum + f64::from(row.1), count + 1)
                    });
                let cpu = f64::from(frame.total_cpu);
                probe.frames.insert(
                    frame.sequence,
                    ProbeFrame {
                        sequence: frame.sequence,
                        captured_at: frame.captured_at,
                        cpu,
                        assigned,
                        unassigned: if assigned > cpu + 0.5 {
                            0.0
                        } else {
                            (cpu - assigned).max(0.0)
                        },
                        ready,
                        rows: frame.processes.len(),
                        idle,
                        cpu_source: frame.cpu_source,
                        system_cpu_source: frame.system_cpu_source,
                        memory_kind: frame.memory_kind,
                    },
                );
            }
            while probe.frames.len() > 360 {
                probe.frames.pop_first();
            }
        }
    }
    result
}

#[tauri::command(async)]
fn get_process_attribution_packed_since(
    sequence: u64,
    limit: usize,
    state: State<'_, crate::monitor::Monitor>,
    evidence: State<'_, ProbeEvidence>,
) -> Result<tauri::ipc::Response, String> {
    // Use the identical production encoder and instrument the same native
    // query. Handler timing continues to exclude wire encoding.
    let packet = get_process_attribution_since(sequence, limit, state, evidence.clone())?;
    let encoded = crate::resource_attribution_wire::encode(&packet)?;
    if let Ok(mut probe) = evidence.0.lock() {
        probe.packed_call_count += 1;
    }
    Ok(tauri::ipc::Response::new(encoded))
}

#[tauri::command(async)]
fn get_process_attribution_synced_since(
    sequence: u64,
    limit: usize,
    epoch: Option<String>,
    known_through: Option<u64>,
    state: State<'_, crate::monitor::Monitor>,
    evidence: State<'_, ProbeEvidence>,
) -> Result<tauri::ipc::Response, String> {
    let start = Instant::now();
    let result =
        state.process_attribution_synced_since(sequence, limit, epoch.as_deref(), known_through);
    let elapsed = start.elapsed().as_secs_f64() * 1000.0;
    if let Ok(mut probe) = evidence.0.lock() {
        probe.call_count += 1;
        if let Ok(result) = &result {
            probe.calls.push_back(ProbeCall {
                sequence,
                elapsed,
                frames: result.packet.frames.len(),
                identities: result.packet.identities.len(),
            });
            while probe.calls.len() > 256 {
                probe.calls.pop_front();
            }
            let idle = result
                .packet
                .identities
                .iter()
                .any(|identity| identity.pid == 0);
            for frame in &result.packet.frames {
                let (assigned, ready) = frame
                    .processes
                    .iter()
                    .filter(|row| row.3 == 1)
                    .fold((0.0_f64, 0_usize), |(sum, count), row| {
                        (sum + f64::from(row.1), count + 1)
                    });
                let cpu = f64::from(frame.total_cpu);
                probe.frames.insert(
                    frame.sequence,
                    ProbeFrame {
                        sequence: frame.sequence,
                        captured_at: frame.captured_at,
                        cpu,
                        assigned,
                        unassigned: if assigned > cpu + 0.5 {
                            0.0
                        } else {
                            (cpu - assigned).max(0.0)
                        },
                        ready,
                        rows: frame.processes.len(),
                        idle,
                        cpu_source: frame.cpu_source,
                        system_cpu_source: frame.system_cpu_source,
                        memory_kind: frame.memory_kind,
                    },
                );
            }
            while probe.frames.len() > 360 {
                probe.frames.pop_first();
            }
        }
    }
    let bytes = crate::resource_attribution_wire::encode_synced(&result?)?;
    if let Ok(mut probe) = evidence.0.lock() {
        probe.synced_call_count += 1;
    }
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn composition_probe_evidence(evidence: State<'_, ProbeEvidence>) -> Result<ProbeState, String> {
    evidence
        .0
        .lock()
        .map(|state| state.clone())
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod fixture_tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn rearming_synthetic_churn_does_not_reuse_an_exact_process_birth() {
        let monitor = crate::monitor::Monitor::diagnostic_fixture();
        let fixture = Fixture::new();
        assert_eq!(fixture.advance(&monitor), 1);
        let start = fixture.begin_churn();
        assert_eq!(start, 2);
        assert_eq!(fixture.advance(&monitor), 2);
        // The same diagnostic arm request is idempotent; restarting the
        // artificial wave would rebind the old PID/FILETIME to new samples.
        assert_eq!(fixture.begin_churn(), start);
        assert_eq!(fixture.advance(&monitor), 3);
        let packet = monitor.process_attribution_since(0, 2).unwrap();
        assert_eq!(packet.frames.len(), 2);
        assert!(
            packet
                .frames
                .iter()
                .all(|frame| frame.processes.len() == 2_000)
        );
        let transient: Vec<_> = packet
            .identities
            .iter()
            .filter(|identity| identity.pid >= 20_000_000)
            .collect();
        assert_eq!(transient.len(), 200);
        let distinct: HashSet<_> = transient
            .iter()
            .map(|identity| (identity.pid, identity.creation_ticks.as_deref()))
            .collect();
        assert_eq!(distinct.len(), 200);
        assert!(
            transient
                .iter()
                .all(|identity| identity.creation_ticks.is_some())
        );
        let (frames, bytes, _) = monitor.diagnostic_retention();
        assert_eq!(frames, 3);
        assert!(bytes <= 24 * 1024 * 1024);
    }
}
