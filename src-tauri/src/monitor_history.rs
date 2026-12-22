//! In-memory five-minute forensic breadcrumb trail.
//! Fixed-capacity deque, fixed top-K per sample, no disk writes or ETW session.
use crate::monitor::{CpuUtilityObservation, ProcessRow, Snapshot};

/// Device graph replay projection. Do not serialize Flight Recorder's
/// top-process leaderboards, per-process image names, optional sensor names,
/// or primary system CPU/memory counters for a disk/network/GPU sparkline.
/// Every sample retains its own native measurement clock and source identity.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceEvidencePoint {
    pub id: String,
    pub group: &'static str,
    pub unit: &'static str,
    pub value: f64,
    pub at: u64,
    pub source_sequence: u64,
    pub source: &'static str,
}

/// Borrowed-by-Arc RAM rows for `Monitor::graph_range`.
pub struct GraphWindowRows {
    pub metrics: Vec<Arc<MetricFrame>>,
    pub devices: Vec<Arc<DeviceEvidenceFrame>>,
    pub frames: Vec<Arc<HistoryFrame>>,
    pub oldest_metric_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceEvidenceFrame {
    pub sequence: u64,
    pub captured_at: u64,
    pub evidence: Vec<DeviceEvidencePoint>,
}

fn is_graph_evidence(e: &HistoricalEvidence) -> bool {
    graph_evidence_allowed(&e.id, e.group, e.unit, e.source, e.at, e.source_sequence, e.value)
}

/// Shared allowlist for live replay and archived graph-range projection, so a
/// decoded Pcodec frame can never surface a channel the live path rejects.
pub(crate) fn graph_evidence_allowed(
    id: &str, group: &str, unit: &str, source: &str, at: u64, source_sequence: u64, value: f64,
) -> bool {
    !id.is_empty()
        && id.len() <= 192
        && !id.bytes().any(|byte| byte < 0x20)
        && at > 0
        && source_sequence > 0
        && value.is_finite()
        && value >= 0.0
        && matches!(
            (group, unit, source),
            ("Disk", "%", "Windows PDH")
                | ("Disk", "B/s", "Windows PDH read")
                | ("Disk", "B/s", "Windows PDH write")
                | ("Network", "B/s", "Windows network counters")
                | ("Network", "B/s", "Windows network receive counters")
                | ("Network", "B/s", "Windows network send counters")
                | ("GPU", "%", "Windows WDDM")
                | ("GPU", "%", "NVIDIA NVML")
        )
        && match (group, source) {
            ("Disk", "Windows PDH read") => id.starts_with("disk:read:"),
            ("Disk", "Windows PDH write") => id.starts_with("disk:write:"),
            ("Disk", _) => {
                id.starts_with("disk:")
                    && !id.starts_with("disk:read:")
                    && !id.starts_with("disk:write:")
            }
            ("Network", "Windows network receive counters") => id.starts_with("net:receive:"),
            ("Network", "Windows network send counters") => id.starts_with("net:send:"),
            ("Network", _) => id.starts_with("net:"),
            ("GPU", "Windows WDDM") => id.starts_with("gpu:wddm:"),
            ("GPU", "NVIDIA NVML") => id.starts_with("gpu:"),
            _ => false,
        }
}
use serde::Serialize;
use std::collections::{HashSet, VecDeque};
use std::sync::Arc;

/// Shared immutable samples from collectors Task already owns. Read inside
/// task-optional-history, never from the primary 900ms process sampler.
#[derive(Clone, Default)]
pub struct HistorySources {
    pub disk: Option<crate::physical_disk::PhysicalDiskMonitor>,
    pub network: Option<crate::system_devices::DeviceMonitor>,
    pub hardware: Option<crate::hardware_sensors::HardwareMonitor>,
    pub nvidia: Option<crate::nvidia_nvml::NvidiaMonitor>,
    pub wddm: Option<crate::windows_gpu::WddmMonitor>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalEvidence {
    pub id: String,
    pub name: String,
    pub group: &'static str,
    pub unit: &'static str,
    pub value: f64,
    /// This source's actual clock, not the process frame's capture time.
    pub at: u64,
    /// Shared process-local monotonic epoch at the source acquisition.
    pub mono_at_ms: u64,
    /// Source's generation ID, independent from the process frame.
    pub source_sequence: u64,
    pub source: &'static str,
}

/// Immutable OHM/NVML source generation retained with its original timestamp.
/// Storing a source generation only once avoids replicating three-second WMI
/// telemetry at the faster process sampler cadence.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedHardwareSensor {
    pub id: String,
    pub parent: String,
    pub name: String,
    pub kind: String,
    pub unit: String,
    pub value: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedHardwareSnapshot {
    pub sequence: u64,
    pub captured_at: u64,
    pub captured_mono_ms: u64,
    pub source: &'static str,
    pub status: &'static str,
    pub message: Option<String>,
    pub sensors: Vec<RecordedHardwareSensor>,
}

#[derive(Default)]
pub struct HardwareCaptureCursor {
    pub ohm_sequence: u64,
    pub nvml_sequence: u64,
}

impl HistorySources {
    /// Reuse the optional native collectors' published immutable snapshots.
    /// Never directly query WMI/NVML from Flight Recorder or the renderer.
    /// Publish the actual status (including unavailable) rather than treating
    /// a missing reading or provider outage as measured zero.
    pub fn capture_hardware(&self, cursor: &mut HardwareCaptureCursor)
        -> Vec<RecordedHardwareSnapshot>
    {
        // Replay already-published generations, not just the latest. Bound
        // catch-up conversion per process frame to protect the ready tail and
        // the Pcodec frame budget. Excess retained generations are consumed on
        // subsequent frames, rather than advancing the cursor past them.
        let mut snapshots = Vec::with_capacity(6);
        let ohm = self.hardware.as_ref()
            .and_then(|monitor| monitor.all_since(cursor.ohm_sequence).ok())
            .unwrap_or_default();
        for snapshot in ohm.into_iter().filter(|s| s.captured_at > 0).take(2) {
            cursor.ohm_sequence = snapshot.sequence;
            snapshots.push(RecordedHardwareSnapshot {
                sequence: snapshot.sequence,
                captured_at: snapshot.captured_at,
                captured_mono_ms: snapshot.captured_mono_ms,
                source: snapshot.source,
                status: snapshot.status,
                message: snapshot.message.clone(),
                sensors: snapshot.sensors.iter().map(|sensor| RecordedHardwareSensor {
                    id: format!("{}{}", crate::hardware_sensors::sensor_prefix(snapshot.source), sensor.id),
                    parent: format!("{}{}", crate::hardware_sensors::sensor_prefix(snapshot.source), sensor.parent),
                    name: sensor.name.to_string(),
                    kind: sensor.kind.to_string(),
                    unit: sensor.unit.to_owned(),
                    value: sensor.value.filter(|value| value.is_finite()).map(f64::from),
                }).collect(),
            });
        }
        let nvml = self.nvidia.as_ref()
            .and_then(|monitor| monitor.all_since(cursor.nvml_sequence).ok())
            .unwrap_or_default();
        for snapshot in nvml.into_iter().filter(|s| s.captured_at > 0).take(4) {
            cursor.nvml_sequence = snapshot.sequence;
            let mut sensors = Vec::with_capacity(snapshot.devices.len().saturating_mul(13));
            for gpu in &snapshot.devices {
                // The hardware UUID prevents accidentally attributing a history
                // trace to another GPU after enumeration order changes.
                let fallback = format!("{}#{}", gpu.name, gpu.index);
                let identity = gpu.uuid.as_deref().filter(|id| !id.is_empty())
                    .unwrap_or(fallback.as_str());
                let parent = format!("nvml:{}", identity);
                let readings: [(&str, &str, &str, &str, Option<f64>); 13] = [
                    ("temp", "GPU temperature", "Temperature", "°C", gpu.temperature_celsius.map(f64::from)),
                    ("load", "GPU utilization", "Load", "%", gpu.utilization_percent.map(f64::from)),
                    ("memory-controller", "Memory controller", "Load", "%", gpu.memory_controller_percent.map(f64::from)),
                    ("encoder", "Video encoder", "Load", "%", gpu.encoder_percent.map(f64::from)),
                    ("decoder", "Video decoder", "Load", "%", gpu.decoder_percent.map(f64::from)),
                    ("power", "Board power", "Power", "W", gpu.power_watts.filter(|v| v.is_finite()).map(f64::from)),
                    ("fan", "Fan duty cycle", "Control", "%", gpu.fan_percent.map(f64::from)),
                    ("graphics-clock", "Graphics clock", "Clock", "MHz", gpu.graphics_clock_mhz.map(f64::from)),
                    ("memory-clock", "Memory clock", "Clock", "MHz", gpu.memory_clock_mhz.map(f64::from)),
                    ("vram", "Dedicated memory used", "Data", "GiB", gpu.memory_used_bytes.map(|v| (v as f64) / 1024_f64.powi(3))),
                    ("vram-total", "Dedicated memory total", "Data", "B", gpu.memory_total_bytes.map(|v| v as f64)),
                    ("performance-state", "Performance state", "State", "", gpu.performance_state.map(f64::from)),
                    ("gpu-index", "GPU enumeration index", "Index", "", Some(f64::from(gpu.index))),
                ];
                for (suffix, name, kind, unit, value) in readings {
                    sensors.push(RecordedHardwareSensor {
                        id: format!("{parent}/{suffix}"),
                        parent: parent.clone(),
                        name: name.to_owned(),
                        kind: kind.to_owned(),
                        unit: unit.to_owned(),
                        value,
                    });
                }
            }
            snapshots.push(RecordedHardwareSnapshot {
                sequence: snapshot.sequence,
                captured_at: snapshot.captured_at,
                captured_mono_ms: snapshot.captured_mono_ms,
                source: snapshot.source,
                status: snapshot.status,
                message: snapshot.message.clone(),
                sensors,
            });
        }
        // The archive evicts oldest complete generations first on overflow.
        // Both native providers use the same monotonic acquisition epoch.
        snapshots.sort_by_key(|snapshot| snapshot.captured_mono_ms);
        snapshots
    }
}

// Bounded recorder evidence includes independently measured directional rates.
// Three disks x four values, four adapters x three, plus GPU and hardware
// evidence remain within forty entries; no additional Windows counter reads.
const MAX_EVIDENCE: usize = 40;
const MAX_SKEW_MS: u64 = 3500;
fn observed_at(frame: &Snapshot, source_at: u64, mono_at: u64) -> bool {
    source_at != 0
        && mono_at != 0
        && frame.captured_mono_ms != 0
        && frame.captured_mono_ms.abs_diff(mono_at) <= MAX_SKEW_MS
}
fn add_evidence(to: &mut Vec<HistoricalEvidence>, item: HistoricalEvidence) {
    if to.len() < MAX_EVIDENCE && item.value.is_finite() && item.value >= 0. {
        to.push(item);
    }
}
/// Do not let a 32-thread CPU's individual clock sensors hide its package
/// temperature/power. This selects actual CPU-bound OHM entries, with bounded
/// quotas per independent measurement kind and preference for package sensors.
fn select_cpu_sensors(
    sensors: &[crate::hardware_sensors::Sensor],
) -> Vec<&crate::hardware_sensors::Sensor> {
    const KINDS: [(&str, usize); 4] = [("Temperature", 2), ("Power", 2), ("Clock", 1), ("Load", 1)];
    let mut selected = Vec::with_capacity(6);
    for (kind, limit) in KINDS {
        let mut matching: Vec<_> = sensors
            .iter()
            .filter(|sensor| {
                sensor.kind.as_ref() == kind
                    && sensor.value.is_some_and(f32::is_finite)
                    && sensor
                        .parent
                        .as_bytes()
                        .windows(3)
                        .any(|name| name.eq_ignore_ascii_case(b"cpu"))
            })
            .collect();
        matching.sort_unstable_by_key(|sensor| {
            let name = sensor.name.to_ascii_lowercase();
            if name.contains("package") || name.contains("tctl") || name.contains("tdie") {
                0
            } else {
                1
            }
        });
        selected.extend(matching.into_iter().take(limit));
    }
    selected
}
impl HistorySources {
    /// Bounded O(adapters+devices+sensors) scan of existing Arc snapshots only.
    /// No disk, WMI, NVML, PDH or GPU API call originates from this routine.
    pub fn capture(&self, frame: &Snapshot) -> Vec<HistoricalEvidence> {
        let mut evidence = Vec::with_capacity(MAX_EVIDENCE);
        if let Some(snapshot) = self
            .disk
            .as_ref()
            .and_then(|monitor| monitor.since(0).ok().flatten())
            && snapshot.status == "ready"
            && observed_at(frame, snapshot.captured_at, snapshot.captured_mono_ms)
        {
            // Reserve bounded capacity for all other instrument families.
            // Rank by observed active time; disk enumeration order is not
            // a diagnostic priority and can hide the actual busiest disk.
            let mut disks: Vec<_> = snapshot.disks.iter().take(64).collect();
            disks.sort_unstable_by(|a, b| {
                b.active_percent
                    .unwrap_or(-1.)
                    .total_cmp(&a.active_percent.unwrap_or(-1.))
                    .then_with(|| a.instance.cmp(&b.instance))
            });
            for disk in disks.into_iter().take(3) {
                if let Some(value) = disk.active_percent {
                    add_evidence(
                        &mut evidence,
                        HistoricalEvidence {
                            id: format!("disk:{}", disk.instance),
                            name: format!("Disk {} · Active", disk.instance),
                            group: "Disk",
                            unit: "%",
                            value,
                            at: snapshot.captured_at,
                            mono_at_ms: snapshot.captured_mono_ms,
                            source_sequence: snapshot.sequence,
                            source: "Windows PDH",
                        },
                    );
                }
                for (direction, reading, source) in [
                    ("read", disk.read_bytes_per_sec, "Windows PDH read"),
                    ("write", disk.write_bytes_per_sec, "Windows PDH write"),
                ] {
                    if let Some(value) = reading {
                        add_evidence(
                            &mut evidence,
                            HistoricalEvidence {
                                id: format!("disk:{direction}:{}", disk.instance),
                                name: format!("Disk {} · {direction}", disk.instance),
                                group: "Disk",
                                unit: "B/s",
                                value,
                                at: snapshot.captured_at,
                                mono_at_ms: snapshot.captured_mono_ms,
                                source_sequence: snapshot.sequence,
                                source,
                            },
                        );
                    }
                }
                if let (Some(read), Some(write)) =
                    (disk.read_bytes_per_sec, disk.write_bytes_per_sec)
                {
                    add_evidence(
                        &mut evidence,
                        HistoricalEvidence {
                            id: format!("disk:{}", disk.instance),
                            name: format!("Disk {} · Transfer", disk.instance),
                            group: "Disk",
                            unit: "B/s",
                            value: read + write,
                            at: snapshot.captured_at,
                            mono_at_ms: snapshot.captured_mono_ms,
                            source_sequence: snapshot.sequence,
                            source: "Windows PDH",
                        },
                    );
                }
            }
        }
        if let Some(snapshot) = self.network.as_ref().map(|monitor| monitor.get())
            && snapshot.sequence > 0
            && observed_at(frame, snapshot.captured_at, snapshot.captured_mono_ms)
        {
            let mut adapters: Vec<_> = snapshot
                .network_adapters
                .iter()
                .take(64)
                .filter_map(|adapter| {
                    Some((
                        adapter,
                        adapter
                            .receive_bytes_per_sec?
                            .saturating_add(adapter.transmit_bytes_per_sec?),
                    ))
                })
                .collect();
            adapters.sort_unstable_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.name.cmp(&b.0.name)));
            for (adapter, _) in adapters.into_iter().take(4) {
                if let (Some(receive), Some(transmit)) = (
                    adapter.receive_bytes_per_sec,
                    adapter.transmit_bytes_per_sec,
                ) {
                    add_evidence(
                        &mut evidence,
                        HistoricalEvidence {
                            id: format!("net:{}", adapter.name),
                            name: adapter.name.clone(),
                            group: "Network",
                            unit: "B/s",
                            value: receive.saturating_add(transmit) as f64,
                            at: snapshot.captured_at,
                            mono_at_ms: snapshot.captured_mono_ms,
                            source_sequence: snapshot.sequence,
                            source: "Windows network counters",
                        },
                    );
                    for (direction, value, source) in [
                        ("receive", receive, "Windows network receive counters"),
                        ("send", transmit, "Windows network send counters"),
                    ] {
                        add_evidence(
                            &mut evidence,
                            HistoricalEvidence {
                                id: format!("net:{direction}:{}", adapter.name),
                                name: format!("{} · {direction}", adapter.name),
                                group: "Network",
                                unit: "B/s",
                                value: value as f64,
                                at: snapshot.captured_at,
                                mono_at_ms: snapshot.captured_mono_ms,
                                source_sequence: snapshot.sequence,
                                source,
                            },
                        );
                    }
                }
            }
        }
        if let Some(snapshot) = self
            .hardware
            .as_ref()
            .and_then(|monitor| monitor.since(0).ok().flatten())
            && snapshot.status == "ready"
            && observed_at(frame, snapshot.captured_at, snapshot.captured_mono_ms)
        {
            for sensor in select_cpu_sensors(&snapshot.sensors) {
                if let Some(value) = sensor.value {
                    add_evidence(
                        &mut evidence,
                        HistoricalEvidence {
                            id: format!("{}{}", crate::hardware_sensors::sensor_prefix(snapshot.source), sensor.id),
                            name: format!("{} · {}", sensor.parent, sensor.name),
                            group: "Hardware",
                            unit: sensor.unit,
                            value: value as f64,
                            at: snapshot.captured_at,
                            mono_at_ms: snapshot.captured_mono_ms,
                            source_sequence: snapshot.sequence,
                            source: snapshot.source,
                        },
                    );
                }
            }
        }
        if let Some(snapshot) = self
            .nvidia
            .as_ref()
            .and_then(|monitor| monitor.since(0).ok().flatten())
            && snapshot.status == "ready"
            && observed_at(frame, snapshot.captured_at, snapshot.captured_mono_ms)
        {
            for gpu in snapshot.devices.iter().take(2) {
                let id = format!(
                    "gpu:{}",
                    gpu.uuid
                        .as_ref()
                        .cloned()
                        .unwrap_or_else(|| gpu.index.to_string())
                );
                if let Some(value) = gpu.utilization_percent {
                    add_evidence(
                        &mut evidence,
                        HistoricalEvidence {
                            id: id.clone(),
                            name: format!("{} · GPU load", gpu.name),
                            group: "GPU",
                            unit: "%",
                            value: value as f64,
                            at: snapshot.captured_at,
                            mono_at_ms: snapshot.captured_mono_ms,
                            source_sequence: snapshot.sequence,
                            source: "NVIDIA NVML",
                        },
                    );
                }
                if let Some(value) = gpu.temperature_celsius {
                    add_evidence(
                        &mut evidence,
                        HistoricalEvidence {
                            id,
                            name: format!("{} · GPU temperature", gpu.name),
                            group: "GPU",
                            unit: "°C",
                            value: value as f64,
                            at: snapshot.captured_at,
                            mono_at_ms: snapshot.captured_mono_ms,
                            source_sequence: snapshot.sequence,
                            source: "NVIDIA NVML",
                        },
                    );
                }
            }
        }
        if let Some(snapshot) = self
            .wddm
            .as_ref()
            .and_then(|monitor| monitor.since(0).ok().flatten())
            && snapshot.status == "ready"
            && observed_at(frame, snapshot.captured_at, snapshot.captured_mono_ms)
        {
            for gpu in snapshot.adapters.iter().take(4) {
                if let Some(engine) = gpu
                    .engines
                    .iter()
                    .max_by(|a, b| a.utilization_percent.total_cmp(&b.utilization_percent))
                {
                    add_evidence(
                        &mut evidence,
                        HistoricalEvidence {
                            id: format!("gpu:wddm:{}", gpu.id),
                            name: format!(
                                "{} · {}",
                                gpu.name.as_deref().unwrap_or("GPU"),
                                engine.kind
                            ),
                            group: "GPU",
                            unit: "%",
                            value: engine.utilization_percent,
                            at: snapshot.captured_at,
                            mono_at_ms: snapshot.captured_mono_ms,
                            source_sequence: snapshot.sequence,
                            source: "Windows WDDM",
                        },
                    );
                }
            }
        }
        evidence
    }
}

pub const READY_TAIL_FRAMES: usize = 32; // Immediate render/query tail; older frames use Pcodec.
const MAX_GRAPH_FRAMES: usize = 360; // Preserve existing metric and Composition evidence windows.
const TOP_K: usize = 8;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecorderHealth {
    pub retained_frames: usize,
    pub total_recorded: u64,
    pub overwritten_frames: u64,
    pub dropped_for_backpressure: u64,
    pub worker_disconnected: bool,
    pub oldest_sequence: Option<u64>,
    pub newest_sequence: Option<u64>,
    pub newest_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalProcess {
    pub pid: u32,
    /// Original parent PID. Tree edges are meaningful only when both
    /// processes were observed in this bounded leader sample.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_pid: Option<u32>,
    pub started_at: u64,
    /// Full-precision Windows process creation token; PID alone is not identity.
    pub creation_ticks: Option<Arc<str>>,
    pub name: Arc<str>,
    /// The live process icon's identity. Avoid embedding PNGs per frame.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub executable: Option<Arc<str>>,
    pub cpu: f32,
    pub memory: u64,
    pub io_bytes_per_sec: u64,
    /// Captured directly from the existing sampler; no secondary process scan.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_ready: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cycle_cpu: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub working_set: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub virtual_memory: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_bytes_per_sec: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub written_bytes_per_sec: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_bytes_total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub written_bytes_total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub handle_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_priority: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_faults: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peak_working_set: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peak_virtual_memory: Option<u64>,
}

impl HistoricalProcess {
    fn from_row(row: &ProcessRow) -> Self {
        Self {
            pid: row.pid,
            parent_pid: row.parent_pid,
            started_at: row.started_at,
            // The sampler already interns immutable metadata by process
            // generation. Clone Arc handles, never the underlying strings,
            // across leader lists and the bounded 360-frame recording ring.
            creation_ticks: row.creation_ticks.clone(),
            name: Arc::clone(&row.name),
            executable: row.executable.clone(),
            cpu: row.cpu,
            memory: row.memory,
            io_bytes_per_sec: row
                .read_bytes_per_sec
                .saturating_add(row.written_bytes_per_sec),
            cpu_ready: Some(row.cpu_ready),
            cycle_cpu: row.cycle_cpu,
            working_set: row.working_set,
            virtual_memory: Some(row.virtual_memory),
            read_bytes_per_sec: Some(row.read_bytes_per_sec),
            written_bytes_per_sec: Some(row.written_bytes_per_sec),
            read_bytes_total: Some(row.read_bytes_total),
            written_bytes_total: Some(row.written_bytes_total),
            thread_count: row.thread_count,
            handle_count: row.handle_count,
            base_priority: row.base_priority,
            session_id: row.session_id,
            page_faults: row.page_faults,
            peak_working_set: row.peak_working_set,
            peak_virtual_memory: row.peak_virtual_memory,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryFrame {
    pub sequence: u64,
    pub captured_at: u64,
    pub captured_mono_ms: u64,
    pub cpu: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_cpu_ready: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_cpu_source: Option<&'static str>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_cpu_observation: Option<crate::monitor::CpuRateObservation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_cpu_window_aligned: Option<bool>,
    /// Original per-logical CPU readings from the same system sample. Keeping
    /// only these bounded scalar values lets Performance hydrate before its
    /// first visit without acquiring another CPU sampler or inventing points.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub logical_cpu_usage: Vec<f32>,
    /// Native NT sampler reports private resident working set; portable
    /// sysinfo fallback reports total resident working set.
    pub memory_kind: &'static str,
    pub used_memory: u64,
    pub total_memory: u64,
    pub process_count: usize,
    pub duration_ms: u64,
    /// Best-effort native minimized state at history publication. An 8s
    /// cadence during efficiency mode is intentional, not sampler failure.
    pub reduced_cadence: bool,
    pub total_io_bytes_per_sec: u64,
    /// These are independent native samplers, never inferred from CPU time.
    pub cpu_utility_percent: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_utility_observation: Option<crate::monitor::CpuUtilityObservation>,
    pub thread_count: Option<u32>,
    pub handle_count: Option<u32>,
    pub available_memory_bytes: Option<u64>,
    pub committed_bytes: Option<u64>,
    pub commit_limit_bytes: Option<u64>,
    pub read_bytes_per_sec: u64,
    pub written_bytes_per_sec: u64,
    pub top_cpu: Vec<HistoricalProcess>,
    pub top_io: Vec<HistoricalProcess>,
    /// Largest resident private working sets; does not sum shared mappings.
    pub top_memory: Vec<HistoricalProcess>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub evidence: Vec<HistoricalEvidence>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hardware_snapshots: Vec<RecordedHardwareSnapshot>,
}

fn project_device_evidence(frame: &HistoryFrame) -> DeviceEvidenceFrame {
    DeviceEvidenceFrame {
        sequence: frame.sequence,
        captured_at: frame.captured_at,
        evidence: frame.evidence.iter().filter(|item| is_graph_evidence(item))
            .map(|item| DeviceEvidencePoint {
                id: item.id.clone(),
                group: item.group,
                unit: item.unit,
                value: item.value,
                at: item.at,
                source_sequence: item.source_sequence,
                source: item.source,
            })
            .collect(),
    }
}

fn is_zero(value: &u64) -> bool {
    *value == 0
}
fn is_false(value: &bool) -> bool {
    !*value
}
/// PDH % Processor Utility is frequency-adjusted and may legitimately exceed
/// 100 on boosted systems (the collector requests PDH_FMT_NOCAP100). Values
/// outside this bounded range are unavailable, not a measured zero.
fn bounded_utility(value: Option<f32>) -> Option<f32> {
    value.filter(|value| value.is_finite() && (0.0..=1000.0).contains(value))
}
/// Observation metadata is meaningful only beside a bounded measured utility
/// reading. An invalid or missing reading must not resurrect its timestamp as
/// a fake sample; a measured zero and boosted values above 100 stay valid.
/// A zero wall time or interval is explicitly unknown, matching legacy frames
/// that carry a value without any observation identity.
fn bounded_utility_observation(
    value: Option<f32>,
    observation: Option<CpuUtilityObservation>,
) -> Option<CpuUtilityObservation> {
    bounded_utility(value)?;
    let observation = observation?;
    (observation.observed_at > 0
        && observation.observed_mono_ms > 0
        && observation.interval_ms > 0)
        .then_some(observation)
}

/// Minimal immutable history projection for Performance graphs. No process
/// leaderboards, hardware evidence or duplicated acquisition. This is a read
/// of already measured native samples, not another OS counter collector.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricFrame {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub committed_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit_limit_bytes: Option<u64>,
    pub sequence: u64,
    pub captured_at: u64,
    /// Native CPU **time**, never relabelled as frequency-adjusted Utility.
    pub cpu: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_cpu_ready: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_cpu_source: Option<&'static str>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_cpu_observation: Option<crate::monitor::CpuRateObservation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_cpu_window_aligned: Option<bool>,
    pub used_memory: u64,
    pub total_memory: u64,
    pub read_bytes_per_sec: u64,
    pub written_bytes_per_sec: u64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub logical_cpu_usage: Vec<f32>,
    /// Independently sampled Windows PDH `% Processor Utility` near this
    /// sample. It is a distinct OS metric, collected on its own ~1 s cadence,
    /// and must never be substituted for `cpu`. `None` means unmeasured; the
    /// frontend must render a gap rather than an invented zero.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_utility_percent: Option<f32>,
    /// Exact PDH observation for `cpu_utility_percent`, when both were
    /// measured together. Its wall time is the utility measurement's own
    /// clock; the same observation may repeat across process frames because
    /// the PDH worker has an independent cadence.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_utility_observation: Option<CpuUtilityObservation>,
    /// Process-local monotonic capture clock. Preserved so the graph can
    /// distinguish a real sampling gap from two adjacent 900 ms samples.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub captured_mono_ms: u64,
    /// True when the native sampler intentionally used the minimized/background
    /// cadence for this exact frame. This is not sampler failure or a missing
    /// point, and the graph must not interpolate across it as if it were 900 ms.
    #[serde(default, skip_serializing_if = "is_false")]
    pub reduced_cadence: bool,
    /// Pcodec epoch for exact joins from Performance to Flight Recorder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recording_session: Option<String>,
}
impl From<&HistoryFrame> for MetricFrame {
    fn from(frame: &HistoryFrame) -> Self {
        Self {
            committed_bytes: frame.committed_bytes,
            commit_limit_bytes: frame.commit_limit_bytes,
            sequence: frame.sequence,
            captured_at: frame.captured_at,
            cpu: frame.cpu,
            system_cpu_ready: frame.system_cpu_ready,
            system_cpu_source: frame.system_cpu_source,
            system_cpu_observation: frame.system_cpu_observation,
            system_cpu_window_aligned: frame.system_cpu_window_aligned,
            used_memory: frame.used_memory,
            total_memory: frame.total_memory,
            read_bytes_per_sec: frame.read_bytes_per_sec,
            written_bytes_per_sec: frame.written_bytes_per_sec,
            logical_cpu_usage: frame.logical_cpu_usage.clone(),
            cpu_utility_percent: bounded_utility(frame.cpu_utility_percent),
            cpu_utility_observation: bounded_utility_observation(
                frame.cpu_utility_percent,
                frame.cpu_utility_observation,
            ),
            captured_mono_ms: frame.captured_mono_ms,
            reduced_cadence: frame.reduced_cadence,
            recording_session: None,
        }
    }
}

/// Insert only into a K-sized sorted list. O(P*K), bounded temporary storage
/// and no full process sort/copy; suitable for a fixed K of eight.
#[cfg(test)]
fn top_k<'a>(rows: &'a [ProcessRow], score: impl Fn(&ProcessRow) -> f64) -> Vec<HistoricalProcess> {
    let mut leaders: Vec<(f64, &'a ProcessRow)> = Vec::with_capacity(TOP_K);
    for row in rows {
        let value = score(row);
        if !value.is_finite() || value <= 0.0 {
            continue;
        }
        if leaders.len() == TOP_K && value <= leaders[0].0 {
            continue;
        }
        let position = leaders.partition_point(|(metric, _)| *metric <= value);
        leaders.insert(position, (value, row));
        if leaders.len() > TOP_K {
            leaders.remove(0);
        }
    }
    leaders
        .into_iter()
        .rev()
        .map(|(_, row)| HistoricalProcess::from_row(row))
        .collect()
}

/// Select all three Flight Recorder leaderboards in ONE sequential row scan.
/// The previous implementation traversed the same process list three times.
/// The scores and stable tie laws match top_k, with no new native reads.
fn top_three(
    rows: &[ProcessRow],
) -> (
    Vec<HistoricalProcess>,
    Vec<HistoricalProcess>,
    Vec<HistoricalProcess>,
) {
    fn offer<'a>(leaders: &mut Vec<(f64, &'a ProcessRow)>, score: f64, row: &'a ProcessRow) {
        if !score.is_finite() || score <= 0.0 || (leaders.len() == TOP_K && score <= leaders[0].0) {
            return;
        }
        let at = leaders.partition_point(|(value, _)| *value <= score);
        leaders.insert(at, (score, row));
        if leaders.len() > TOP_K {
            leaders.remove(0);
        }
    }
    fn finish(leaders: Vec<(f64, &ProcessRow)>) -> Vec<HistoricalProcess> {
        leaders
            .into_iter()
            .rev()
            .map(|(_, row)| HistoricalProcess::from_row(row))
            .collect()
    }
    let mut cpu = Vec::with_capacity(TOP_K);
    let mut io = Vec::with_capacity(TOP_K);
    let mut memory = Vec::with_capacity(TOP_K);
    for row in rows {
        // Defensive boundary for legacy or synthetic snapshots. Never let
        // the idle pseudo-process consume a scarce top-K busy-process slot.
        if row.pid == 0 {
            continue;
        }
        offer(
            &mut cpu,
            if row.cpu_ready {
                f64::from(row.cpu)
            } else {
                0.
            },
            row,
        );
        offer(
            &mut io,
            row.read_bytes_per_sec
                .saturating_add(row.written_bytes_per_sec) as f64,
            row,
        );
        offer(&mut memory, row.memory as f64, row);
    }
    (finish(cpu), finish(io), finish(memory))
}

#[derive(Default)]
pub struct HistoryRing {
    // Small full-frame tail for immediate inspection. Older Flight Recorder
    // samples live in the Pcodec block ring.
    frames: VecDeque<Arc<HistoryFrame>>,
    // Keep the existing lightweight graph and source-qualified Composition
    // windows independently bounded without retaining full forensic frames.
    metrics: VecDeque<Arc<MetricFrame>>,
    device_frames: VecDeque<Arc<DeviceEvidenceFrame>>,
    total_recorded: u64,
    overwritten_frames: u64,
}
impl HistoryRing {
    /// A bounded, graph-only Composition history read. Repeated immutable
    /// source observations appear in multiple process frames; return each
    /// measured source point once without acquiring a new counter.
    pub fn device_evidence_since(&self, sequence: u64, limit: usize) -> Vec<DeviceEvidenceFrame> {
        let mut seen: HashSet<(&str, &'static str, &'static str, u64)> = HashSet::new();
        let mut frames = Vec::new();
        for frame in self
            .device_frames
            .iter()
            .rev()
            .take_while(|frame| frame.sequence > sequence)
            .take(limit.clamp(1, MAX_GRAPH_FRAMES))
        {
            let evidence = frame.evidence.iter()
                .filter(|item| seen.insert((item.id.as_str(), item.source, item.unit, item.at)))
                .cloned()
                .collect::<Vec<_>>();
            if !evidence.is_empty() {
                frames.push(DeviceEvidenceFrame {
                    sequence: frame.sequence,
                    captured_at: frame.captured_at,
                    evidence,
                });
            }
        }
        frames.reverse();
        frames
    }
    /// In-memory rows for a graph range read: the compact metric ring (≈15
    /// minutes), its device-evidence projection and the small full-frame tail
    /// (the only RAM copy of hardware generations). Arcs only; no frame copies.
    pub fn graph_window(&self, start_at: u64, end_at: u64) -> GraphWindowRows {
        let within = |at: u64| at >= start_at && at <= end_at;
        GraphWindowRows {
            metrics: self.metrics.iter().filter(|f| within(f.captured_at)).cloned().collect(),
            devices: self.device_frames.iter().filter(|f| within(f.captured_at)).cloned().collect(),
            frames: self.frames.iter().filter(|f| within(f.captured_at)).cloned().collect(),
            oldest_metric_at: self.metrics.front().map(|f| f.captured_at),
        }
    }

    /// Archive ingress needs only one frame. Do not allocate a temporary
    /// result Vec just to clone the newest immutable recording.
    pub fn newest_shared(&self) -> Option<Arc<HistoryFrame>> {
        self.frames.back().cloned()
    }
    pub fn time_bounds(&self) -> (Option<u64>, Option<u64>) {
        (
            self.frames.iter().map(|frame| frame.captured_at).min(),
            self.frames.iter().map(|frame| frame.captured_at).max(),
        )
    }
    pub fn estimated_serialized_bytes(&self) -> u64 {
        self.frames.iter()
            .map(|frame| serde_json::to_vec(frame.as_ref()).map(|bytes| bytes.len() as u64).unwrap_or(0))
            .sum()
    }
    pub fn health(
        &self,
        dropped_for_backpressure: u64,
        worker_disconnected: bool,
    ) -> RecorderHealth {
        RecorderHealth {
            retained_frames: self.frames.len(),
            total_recorded: self.total_recorded,
            overwritten_frames: self.overwritten_frames,
            dropped_for_backpressure,
            worker_disconnected,
            oldest_sequence: self.frames.front().map(|f| f.sequence),
            newest_sequence: self.frames.back().map(|f| f.sequence),
            newest_at: self.frames.back().map(|f| f.captured_at),
        }
    }
    #[cfg(test)]
    pub fn push(&mut self, snapshot: &Snapshot) {
        self.push_with_evidence(snapshot, Vec::new());
    }
    #[cfg(any(test, all(windows, feature = "diagnostics")))]
    pub fn push_with_evidence(&mut self, snapshot: &Snapshot, evidence: Vec<HistoricalEvidence>) {
        self.push_with_hardware(snapshot, evidence, Vec::new());
    }
    pub fn push_with_hardware(&mut self, snapshot: &Snapshot, evidence: Vec<HistoricalEvidence>,
        hardware_snapshots: Vec<RecordedHardwareSnapshot>) {
        if self
            .frames
            .back()
            .is_some_and(|frame| frame.sequence >= snapshot.sequence)
        {
            return;
        }
        if self.frames.len() == READY_TAIL_FRAMES {
            self.frames.pop_front();
            self.overwritten_frames = self.overwritten_frames.saturating_add(1);
        }
        self.total_recorded = self.total_recorded.saturating_add(1);
        // Source-isolated leaderboard optimization: one process traversal.
        let (top_cpu, top_io, top_memory) = top_three(&snapshot.rows);
        let frame = Arc::new(HistoryFrame {
            sequence: snapshot.sequence,
            captured_at: snapshot.captured_at,
            captured_mono_ms: snapshot.captured_mono_ms,
            cpu: snapshot.cpu,
            system_cpu_ready: snapshot.system_cpu_ready,
            system_cpu_source: snapshot.system_cpu_ready.map(|_| snapshot.system_cpu_source),
            system_cpu_observation: snapshot.system_cpu_observation,
            system_cpu_window_aligned: snapshot.system_cpu_window_aligned,
            logical_cpu_usage: snapshot
                .logical_cpu_usage
                .iter()
                .take(256)
                .copied()
                .collect(),
            memory_kind: if snapshot.cpu_sample_source == "sysinfo" {
                "resident"
            } else if snapshot.cpu_sample_source == "nt-kernel" {
                "private"
            } else {
                "unavailable"
            },
            used_memory: snapshot.used_memory,
            total_memory: snapshot.total_memory,
            process_count: snapshot.process_count,
            duration_ms: snapshot.duration_ms,
            reduced_cadence: snapshot.reduced_cadence,
            total_io_bytes_per_sec: snapshot
                .read_bytes_per_sec
                .saturating_add(snapshot.written_bytes_per_sec),
            cpu_utility_percent: snapshot.cpu_utility_percent,
            cpu_utility_observation: bounded_utility_observation(
                snapshot.cpu_utility_percent,
                snapshot.cpu_utility_observation,
            ),
            thread_count: snapshot.thread_count,
            handle_count: snapshot.handle_count,
            available_memory_bytes: snapshot.available_memory_bytes,
            committed_bytes: snapshot.committed_bytes,
            commit_limit_bytes: snapshot.commit_limit_bytes,
            read_bytes_per_sec: snapshot.read_bytes_per_sec,
            written_bytes_per_sec: snapshot.written_bytes_per_sec,
            // First observation of a PID+creation identity has no valid
            // delta and must not enter the historical CPU blame list.
            top_cpu,
            top_io,
            top_memory,
            evidence,
            hardware_snapshots,
        });
        if self.metrics.len() == crate::dashboard_history::DASH_CAPACITY {
            self.metrics.pop_front();
        }
        self.metrics.push_back(Arc::new(MetricFrame::from(frame.as_ref())));
        if self.device_frames.len() == MAX_GRAPH_FRAMES {
            self.device_frames.pop_front();
        }
        self.device_frames.push_back(Arc::new(project_device_evidence(frame.as_ref())));
        self.frames.push_back(frame);
    }

    /// Bounded chronological copy of the newest frames for timeline queries.
    pub fn latest(&self, limit: usize) -> Vec<HistoryFrame> {
        self.latest_shared(limit).into_iter().map(|frame| frame.as_ref().clone()).collect()
    }
    /// Snapshot only Arc handles under the history mutex; expensive projection
    /// and serialization can happen after the mutex is released.
    pub fn latest_shared(&self, limit: usize) -> Vec<Arc<HistoryFrame>> {
        let n = limit.clamp(1, READY_TAIL_FRAMES);
        let skip = self.frames.len().saturating_sub(n);
        self.frames
            .iter()
            .skip(skip)
            .cloned()
            .collect()
    }

    /// Bounded metric-only history for graphs; never serialize the top process
    /// evidence for a UI that only needs CPU, memory and per-core history.
    pub fn dash_metric_since(&self, sequence: u64) -> Vec<Arc<MetricFrame>> {
        let start = self.metrics.partition_point(|frame| frame.sequence <= sequence);
        self.metrics.iter().skip(start).cloned().collect()
    }
    pub fn metric_since(&self, sequence: u64, limit: usize) -> Vec<MetricFrame> {
        let mut frames: Vec<_> = self.metrics
            .iter()
            .rev()
            .take_while(|frame| frame.sequence > sequence)
            .take(limit.clamp(1, MAX_GRAPH_FRAMES))
            .map(|frame| frame.as_ref().clone())
            .collect();
        frames.reverse();
        frames
    }

    /// Chronological frames published strictly after the caller's cursor.
    /// Reverse bounded iteration avoids copying the full ring every UI poll.
    pub fn since(&self, sequence: u64, limit: usize) -> Vec<HistoryFrame> {
        self.since_shared(sequence, limit).into_iter().map(|frame| frame.as_ref().clone()).collect()
    }
    pub fn since_shared(&self, sequence: u64, limit: usize) -> Vec<Arc<HistoryFrame>> {
        let mut frames: Vec<_> = self
            .frames
            .iter()
            .rev()
            .take_while(|frame| frame.sequence > sequence)
            .take(limit.clamp(1, READY_TAIL_FRAMES))
            .cloned()
            .collect();
        frames.reverse();
        frames
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn hardware_capture_drains_bounded_source_generations_without_skipping() {
        use crate::hardware_sensors::{HardwareMonitor, HardwareSnapshot};
        use crate::nvidia_nvml::{NvidiaMonitor, NvidiaSnapshot};
        let ohm = (1..=5).map(|sequence| HardwareSnapshot {
            sequence, captured_at: 1000 + sequence * 3,
            captured_mono_ms: sequence * 3,
            source: "OpenHardwareMonitor WMI", status: "ready",
            provider_state: crate::hardware_sensors::ProviderState::Healthy,
            message: None, sensors: Vec::new(),
        }).collect();
        let nvml = (1..=6).map(|sequence| NvidiaSnapshot {
            sequence, captured_at: 1000 + sequence * 2,
            captured_mono_ms: sequence * 2,
            duration_ms: 0, source: "NVIDIA NVML", status: "ready",
            message: None, devices: Vec::new(),
        }).collect();
        let sources = super::HistorySources {
            hardware: Some(HardwareMonitor::from_test_snapshots(ohm)),
            nvidia: Some(NvidiaMonitor::from_test_snapshots(nvml)),
            ..Default::default()
        };
        let mut cursor = super::HardwareCaptureCursor::default();
        let first = sources.capture_hardware(&mut cursor);
        assert_eq!(first.len(), 6);
        assert_eq!((cursor.ohm_sequence, cursor.nvml_sequence), (2, 4));
        assert!(first.windows(2).all(|pair| pair[0].captured_mono_ms <= pair[1].captured_mono_ms));
        let second = sources.capture_hardware(&mut cursor);
        assert_eq!(second.len(), 4);
        assert_eq!((cursor.ohm_sequence, cursor.nvml_sequence), (4, 6));
        let third = sources.capture_hardware(&mut cursor);
        assert_eq!(third.len(), 1);
        assert_eq!(third[0].sequence, 5);
        assert!(sources.capture_hardware(&mut cursor).is_empty());
    }
    use super::*;
    use std::sync::Arc;

    #[test]
    fn three_forensic_leaderboards_match_original_full_records_with_invalid_and_tied_metrics() {
        let mut s = sample(1);
        let template = s.rows[0].clone();
        let rows = (0..2000u32)
            .map(|n| {
                let mut row = template.clone();
                row.pid = 10_000 + n;
                row.cpu = if n % 37 == 0 {
                    f32::NAN
                } else {
                    (n % 47) as f32
                };
                row.cpu_ready = n % 13 != 0;
                row.memory = (n % 41) as u64 * 1024;
                row.read_bytes_per_sec = (n % 23) as u64 * 2048;
                row.written_bytes_per_sec = (n % 29) as u64 * 4096;
                row
            })
            .collect::<Vec<_>>();
        s.rows = Arc::from(rows);
        let (cpu, io, memory) = top_three(&s.rows);
        let old_cpu = top_k(&s.rows, |r| if r.cpu_ready { r.cpu as f64 } else { 0. });
        let old_io = top_k(&s.rows, |r| {
            r.read_bytes_per_sec.saturating_add(r.written_bytes_per_sec) as f64
        });
        let old_memory = top_k(&s.rows, |r| r.memory as f64);
        assert_eq!(
            serde_json::to_vec(&(cpu, io, memory)).unwrap(),
            serde_json::to_vec(&(old_cpu, old_io, old_memory)).unwrap()
        );
    }

    #[test]
    fn device_only_history_avoids_forensic_payload_and_collapses_repeated_native_evidence() {
        let mut ring = HistoryRing::default();
        let mut snapshot = sample(1);
        for sequence in 1..=90 {
            snapshot.sequence = sequence;
            snapshot.captured_at = 2_000_000 + sequence * 1_000;
            let device_generation = (sequence - 1) / 3 + 1;
            let base = HistoricalEvidence {
                id: "disk:0".into(),
                name: "Physical disk zero with verbose source-owned diagnostic name".into(),
                group: "Disk",
                unit: "%",
                value: (device_generation % 100) as f64,
                at: 1_000_000 + device_generation * 1_000,
                mono_at_ms: 1_000_000 + device_generation * 1_000,
                source_sequence: device_generation,
                source: "Windows PDH",
            };
            let mut ignored = base.clone();
            ignored.id = "ohm:cpu-package".into();
            ignored.group = "Hardware";
            ignored.unit = "C";
            ignored.source = "OpenHardwareMonitor WMI";
            let mut net = base.clone();
            net.id = "net:Ethernet".into();
            net.group = "Network";
            net.unit = "B/s";
            net.source = "Windows network counters";
            ring.push_with_evidence(&snapshot, vec![base, ignored, net]);
        }
        let compact = ring.device_evidence_since(0, 90);
        assert_eq!(compact.len(), 30);
        assert!(
            compact
                .windows(2)
                .all(|pair| pair[0].sequence < pair[1].sequence)
        );
        assert!(compact.iter().all(|frame| frame.evidence.len() == 2));
        assert!(compact.iter().all(|frame| {
            frame
                .evidence
                .iter()
                .all(|e| e.group == "Disk" || e.group == "Network")
        }));
        assert_eq!(compact[0].evidence[0].value, 1.0);
        assert_eq!(compact.last().unwrap().evidence[0].value, 30.0);
        let complete = serde_json::to_vec(&ring.since(0, 90)).unwrap();
        let graph_only = serde_json::to_vec(&compact).unwrap();
        eprintln!(
            "DEVICE-IPC bounded 90 frames: compact_bytes={} full_bytes={} transfer_reduction={:.1}%",
            graph_only.len(),
            complete.len(),
            100.0 * (1.0 - graph_only.len() as f64 / complete.len() as f64)
        );
        assert!(
            graph_only.len() * 3 < complete.len(),
            "Device-only IPC should be at least 3x smaller in representative repeated evidence: compact={}, full={}",
            graph_only.len(),
            complete.len()
        );
        let json = String::from_utf8(graph_only).unwrap();
        assert!(!json.contains("topCpu"));
        assert!(!json.contains("topIo"));
        assert!(!json.contains("topMemory"));
        assert!(!json.contains("monoAtMs"));
        assert!(!json.contains("ohm:"));
        // Sequence 61-90 contains ten independent native device acquisitions.
        let tail = ring.device_evidence_since(60, 90);
        assert_eq!(tail.len(), 10);
        assert!(tail.iter().all(|f| f.sequence > 60));
    }

    #[test]
    fn device_projection_filters_wrong_units_and_keeps_independent_disk_metrics() {
        let mut ring = HistoryRing::default();
        let snapshot = sample(1);
        let base = HistoricalEvidence {
            id: "disk:0".into(),
            name: "physical".into(),
            group: "Disk",
            unit: "%",
            value: 30.0,
            at: 5_000,
            mono_at_ms: 5_000,
            source_sequence: 2,
            source: "Windows PDH",
        };
        let mut wrong = base.clone();
        wrong.source = "NVML";
        wrong.value = 50.0;
        let mut bandwidth = base.clone();
        bandwidth.unit = "B/s";
        bandwidth.value = 5_000_000.0;
        ring.push_with_evidence(&snapshot, vec![wrong, bandwidth, base.clone()]);
        let result = ring.device_evidence_since(0, 12);
        assert_eq!(result.len(), 1);
        assert_eq!(result[0].evidence.len(), 1);
        assert_eq!(result[0].evidence[0].value, base.value);
        assert_eq!(result[0].evidence[0].unit, "%");
    }

    #[test]
    fn compact_projection_accepts_true_disk_and_network_directions_without_unit_confusion() {
        let mut ring = HistoryRing::default();
        let snapshot = sample(1);
        let mut entry = HistoricalEvidence {
            id: "disk:0".into(),
            name: "disk active".into(),
            group: "Disk",
            unit: "%",
            value: 25.,
            at: 45_000,
            mono_at_ms: 45_000,
            source_sequence: 2,
            source: "Windows PDH",
        };
        let mut measurements = vec![entry.clone()];
        for (id, value, source) in [
            ("disk:read:0", 15_000., "Windows PDH read"),
            ("disk:write:0", 3_000., "Windows PDH write"),
        ] {
            entry.id = id.into();
            entry.unit = "B/s";
            entry.value = value;
            entry.source = source;
            measurements.push(entry.clone());
        }
        for (id, value, source) in [
            ("net:Ethernet", 9_000., "Windows network counters"),
            (
                "net:receive:Ethernet",
                7_000.,
                "Windows network receive counters",
            ),
            ("net:send:Ethernet", 2_000., "Windows network send counters"),
        ] {
            entry.id = id.into();
            entry.group = "Network";
            entry.unit = "B/s";
            entry.source = source;
            entry.value = value;
            measurements.push(entry.clone());
        }
        let mut forged = entry.clone();
        forged.id = "disk:read:0".into();
        forged.group = "Disk";
        forged.source = "Windows PDH";
        forged.unit = "%";
        measurements.push(forged);
        ring.push_with_evidence(&snapshot, measurements);
        let projected = ring.device_evidence_since(0, 90);
        assert_eq!(projected.len(), 1);
        assert_eq!(projected[0].evidence.len(), 6);
        assert!(
            projected[0]
                .evidence
                .iter()
                .all(|item| { item.group == "Disk" || item.group == "Network" })
        );
        assert_eq!(
            projected[0]
                .evidence
                .iter()
                .find(|item| item.id == "disk:read:0")
                .unwrap()
                .value,
            15_000.
        );
        assert_eq!(
            projected[0]
                .evidence
                .iter()
                .find(|item| item.id == "net:send:Ethernet")
                .unwrap()
                .value,
            2_000.
        );
        assert_eq!(MAX_EVIDENCE, 40);
    }

    /// Explicit opt-in diagnostic benchmark, not part of normal startup.
    /// Measures the recorder's bounded top-eight selection and source
    /// evidence ownership, WITHOUT timing real PDH/WMI/native samplers.
    #[test]
    #[ignore = "explicit synthetic recorder 20k-process / 360-frame performance benchmark"]
    fn benchmark_history_topk_20k_and_evidence_payload() {
        let mut snapshot = sample(1);
        let template = snapshot.rows[0].clone();
        snapshot.rows = Arc::from(
            (0..20_000)
                .map(|n| {
                    let mut row = template.clone();
                    row.pid = 10_000 + n;
                    row.cpu = (n % 101) as f32;
                    row.read_bytes_per_sec = (n % 509) as u64 * 10000;
                    row
                })
                .collect::<Vec<_>>(),
        );
        let mut ring = HistoryRing::default();
        let evidence = vec![
            HistoricalEvidence {
                id: "disk:0".into(),
                name: "PDH active".into(),
                group: "Disk",
                unit: "%",
                value: 62.,
                at: 1000,
                mono_at_ms: 1000,
                source_sequence: 1,
                source: "PDH",
            };
            MAX_EVIDENCE
        ];
        let mut durations = Vec::with_capacity(360);
        for seq in 1..=360 {
            snapshot.sequence = seq;
            let start = std::time::Instant::now();
            ring.push_with_evidence(&snapshot, evidence.clone());
            durations.push(start.elapsed().as_micros());
        }
        durations.sort_unstable();
        let p50 = durations[180];
        let p95 = durations[342];
        let max = durations[359];
        let frames = ring.latest(360);
        let bytes = serde_json::to_vec(&frames).unwrap().len();
        eprintln!(
            "Flight Recorder 20k native benchmark: samples=360, p50={}us p95={}us max={}us JSON={}bytes bytes/frame={} evidence/frame={}",
            p50,
            p95,
            max,
            bytes,
            bytes / 360,
            MAX_EVIDENCE
        );
        assert_eq!(frames.len(), 360);
        assert!(
            p95 < 100_000,
            "Synthetic recorder work should not block >100ms"
        );
    }

    #[test]
    fn many_core_clock_entries_do_not_displace_cpu_package_temperature() {
        let mut sensors = Vec::new();
        for index in 0..40 {
            sensors.push(crate::hardware_sensors::Sensor {
                id: format!("/amdcpu/0/clock/{index}").into(),
                parent: "/amdcpu/0".into(),
                name: format!("Core {index} Clock").into(),
                kind: "Clock".into(),
                unit: "MHz",
                value: Some(4000.),
            });
        }
        sensors.push(crate::hardware_sensors::Sensor {
            id: "/amdcpu/0/temperature/0".into(),
            parent: "/amdcpu/0".into(),
            name: "CPU Package".into(),
            kind: "Temperature".into(),
            unit: "°C",
            value: Some(68.),
        });
        sensors.push(crate::hardware_sensors::Sensor {
            id: "/amdcpu/0/power/0".into(),
            parent: "/amdcpu/0".into(),
            name: "CPU Package Power".into(),
            kind: "Power".into(),
            unit: "W",
            value: Some(89.),
        });
        sensors.push(crate::hardware_sensors::Sensor {
            id: "/gpu/0/temperature/0".into(),
            parent: "/gpu/0".into(),
            name: "GPU package".into(),
            kind: "Temperature".into(),
            unit: "°C",
            value: Some(75.),
        });
        let selection = select_cpu_sensors(&sensors);
        assert_eq!(selection.len(), 3);
        assert_eq!(selection[0].name.as_ref(), "CPU Package");
        assert_eq!(selection[1].kind.as_ref(), "Power");
        assert_eq!(selection[2].kind.as_ref(), "Clock");
        assert!(selection.iter().all(|s| s.parent.contains("cpu")));
    }

    #[test]
    fn evidence_clock_alignment_rejects_stale_and_future_samples() {
        let mut frame = sample(1);
        frame.captured_at = 100_000;
        frame.captured_mono_ms = 100_000;
        assert!(observed_at(&frame, 100_000, 100_000));
        assert!(observed_at(&frame, 700_000, 96_500));
        assert!(observed_at(&frame, 900, 103_500));
        assert!(!observed_at(&frame, 100_000, 96_499));
        assert!(!observed_at(&frame, 100_000, 103_501));
        assert!(!observed_at(&frame, 100_000, 0));
    }
    #[test]
    fn evidence_capacity_and_invalid_measurements_are_bounded() {
        let mut evidence = Vec::new();
        let entry = HistoricalEvidence {
            id: "disk:0".into(),
            name: "Disk active".into(),
            group: "Disk",
            unit: "%",
            value: 72.,
            at: 1000,
            mono_at_ms: 1000,
            source_sequence: 1,
            source: "Test",
        };
        add_evidence(
            &mut evidence,
            HistoricalEvidence {
                value: f64::NAN,
                ..entry.clone()
            },
        );
        add_evidence(
            &mut evidence,
            HistoricalEvidence {
                value: -1.,
                ..entry.clone()
            },
        );
        assert!(evidence.is_empty());
        for _ in 0..500 {
            add_evidence(&mut evidence, entry.clone());
        }
        assert_eq!(evidence.len(), MAX_EVIDENCE);
        let snapshot = sample(1);
        let mut ring = HistoryRing::default();
        ring.push_with_evidence(&snapshot, evidence);
        assert_eq!(ring.latest(1)[0].evidence.len(), MAX_EVIDENCE);
    }

    fn sample(sequence: u64) -> Snapshot {
        let rows = vec![
            ProcessRow {
                pid: 1,
                parent_pid: None,
                started_at: 1,
                creation_ticks: None,
                name: "one".into(),
                executable: None,
                cpu: 20.,
                cpu_ready: true,
                cycle_cpu: None,
                cpu_time_ms: None,
                memory: 100,
                working_set: Some(120),
                virtual_memory: 100,
                read_bytes_per_sec: 20,
                written_bytes_per_sec: 0,
                read_bytes_total: 500,
                written_bytes_total: 0,
                thread_count: None,
                handle_count: None,
                base_priority: None,
                session_id: None,
                page_faults: None,
                peak_working_set: None,
                peak_virtual_memory: None,
            },
            ProcessRow {
                pid: 2,
                parent_pid: Some(1),
                started_at: 2,
                creation_ticks: None,
                name: "two".into(),
                executable: None,
                cpu: 90.,
                cpu_ready: true,
                cycle_cpu: None,
                cpu_time_ms: None,
                memory: 100,
                working_set: Some(120),
                virtual_memory: 100,
                read_bytes_per_sec: 1,
                written_bytes_per_sec: 0,
                read_bytes_total: 50,
                written_bytes_total: 0,
                thread_count: None,
                handle_count: None,
                base_priority: None,
                session_id: None,
                page_faults: None,
                peak_working_set: None,
                peak_virtual_memory: None,
            },
        ];
        Snapshot {
            sequence,
            captured_at: sequence * 900,
            duration_ms: 4,
            total_memory: 300,
            used_memory: 200,
            cpu: 50.,
            logical_cpus: 8,
            process_count: rows.len(),
            read_bytes_per_sec: 21,
            written_bytes_per_sec: 0,
            rows: Arc::from(rows),
            ..Snapshot::empty()
        }
    }
    #[test]
    fn retains_measured_logical_cpu_history_for_first_performance_visit() {
        let mut snapshot = sample(1);
        snapshot.logical_cpu_usage = vec![12.5, 28.0, 0.0];
        let mut ring = HistoryRing::default();
        ring.push(&snapshot);
        let frames = ring.since(0, 90);
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].logical_cpu_usage, vec![12.5, 28.0, 0.0]);
        let json = serde_json::to_string(&frames[0]).unwrap();
        assert!(json.contains(r#""logicalCpuUsage":[12.5,28.0,0.0]"#));
    }
    #[test]
    fn dashboard_metric_replay_preserves_full_window_and_existing_graph_limit() {
        let mut ring = HistoryRing::default();
        for n in 1..=1400 {
            let mut frame = sample(n);
            frame.logical_cpu_usage = vec![10., 50.];
            frame.committed_bytes = Some(n);
            frame.commit_limit_bytes = Some(8192);
            ring.push(&frame);
        }
        let dashboard = ring.dash_metric_since(0);
        assert_eq!(dashboard.len(), crate::dashboard_history::DASH_CAPACITY);
        assert_eq!(dashboard.first().unwrap().sequence, 201);
        assert_eq!(dashboard.last().unwrap().sequence, 1400);
        assert_eq!(dashboard.last().unwrap().committed_bytes, Some(1400));
        assert_eq!(dashboard.last().unwrap().logical_cpu_usage, vec![10.,50.]);
        assert_eq!(ring.dash_metric_since(1398).len(),2);
        assert!(ring.dash_metric_since(1400).is_empty());
        assert_eq!(ring.metric_since(0,1200).len(),MAX_GRAPH_FRAMES);
    }

    #[test]
    fn metric_projection_is_chronological_bounded_and_omits_heavy_forensic_payloads() {
        let mut ring = HistoryRing::default();
        for n in 1..=100 {
            let mut frame = sample(n);
            frame.logical_cpu_usage = vec![10.0, 50.0, 90.0];
            ring.push(&frame);
        }
        let metrics = ring.metric_since(10, 90);
        assert_eq!(metrics.len(), 90);
        assert_eq!(metrics[0].sequence, 11);
        assert_eq!(metrics[89].sequence, 100);
        assert_eq!(metrics[0].logical_cpu_usage, vec![10.0, 50.0, 90.0]);
        assert_eq!(ring.metric_since(100, 90).len(), 0);
        let compact = serde_json::to_string(&metrics).unwrap();
        let forensic = serde_json::to_string(&ring.since(10, 90)).unwrap();
        assert!(!compact.contains("topCpu"));
        assert!(!compact.contains("evidence"));
        assert!(
            compact.len() * 3 < forensic.len(),
            "Metric-only payload did not meaningfully reduce serialization bytes"
        );
    }
    #[test]
    fn metric_frame_preserves_utility_cadence_and_monotonic_provenance() {
        let mut snapshot = sample(7);
        snapshot.cpu = 51.25;
        snapshot.cpu_utility_percent = Some(61.5);
        snapshot.cpu_utility_observation = Some(CpuUtilityObservation {
            observed_at: 1_790_000_000_123,
            observed_mono_ms: 6_450,
            interval_ms: 900,
        });
        snapshot.captured_mono_ms = 7_000;
        snapshot.reduced_cadence = true;
        let mut ring = HistoryRing::default();
        ring.push(&snapshot);
        let frames = ring.metric_since(0, 90);
        assert_eq!(frames.len(), 1);
        // CPU time and PDH Utility remain separate facts with separate names.
        assert_eq!(frames[0].cpu, 51.25);
        assert_eq!(frames[0].cpu_utility_percent, Some(61.5));
        let observation = frames[0].cpu_utility_observation.unwrap();
        assert_eq!(observation.observed_at, 1_790_000_000_123);
        assert_eq!(observation.observed_mono_ms, 6_450);
        assert_eq!(observation.interval_ms, 900);
        assert_eq!(frames[0].captured_mono_ms, 7_000);
        assert!(frames[0].reduced_cadence);
        let json = serde_json::to_string(&frames[0]).unwrap();
        assert!(json.contains(r#""cpuUtilityPercent":61.5"#), "{json}");
        assert!(json.contains(
            r#""cpuUtilityObservation":{"observedAt":1790000000123,"observedMonoMs":6450,"intervalMs":900}"#
        ), "{json}");
        assert!(json.contains(r#""capturedMonoMs":7000"#), "{json}");
        assert!(json.contains(r#""reducedCadence":true"#), "{json}");
    }

    #[test]
    fn unavailable_or_invalid_utility_is_omitted_not_serialized_as_zero() {
        for (sequence, utility) in [
            (1, None),
            (2, Some(f32::NAN)),
            (3, Some(-1.0)),
            (4, Some(1001.0)),
        ] {
            let mut snapshot = sample(sequence);
            snapshot.cpu_utility_percent = utility;
            let mut ring = HistoryRing::default();
            ring.push(&snapshot);
            let json = serde_json::to_string(&ring.metric_since(0, 1)).unwrap();
            assert!(
                !json.contains("cpuUtilityPercent"),
                "sequence {sequence} invented utility: {json}"
            );
        }
        // A measured zero is legitimate and must survive; only missing/invalid
        // readings are omitted.
        let mut snapshot = sample(5);
        snapshot.cpu_utility_percent = Some(0.0);
        let mut ring = HistoryRing::default();
        ring.push(&snapshot);
        let json = serde_json::to_string(&ring.metric_since(0, 1)).unwrap();
        assert!(json.contains(r#""cpuUtilityPercent":0.0"#), "{json}");
    }

    #[test]
    fn utility_observation_repeats_without_losing_zero_or_boosted_values() {
        let observation = CpuUtilityObservation {
            observed_at: 1_790_000_000_000,
            observed_mono_ms: 90_000,
            interval_ms: 900,
        };
        let mut ring = HistoryRing::default();
        for (sequence, utility) in [(1, Some(0.0)), (2, Some(0.0)), (3, Some(142.5))] {
            let mut snapshot = sample(sequence);
            snapshot.cpu_utility_percent = utility;
            snapshot.cpu_utility_observation = Some(observation);
            ring.push(&snapshot);
        }
        let frames = ring.metric_since(0, 90);
        assert_eq!(frames.len(), 3);
        // Native history preserves a repeated latest PDH reading on each
        // process frame; deduplication is a reader law, not data loss here.
        assert!(frames.iter().all(|f| f
            .cpu_utility_observation
            .is_some_and(|item| item.observed_at == observation.observed_at
                && item.observed_mono_ms == observation.observed_mono_ms
                && item.interval_ms == observation.interval_ms)));
        assert_eq!(frames[0].cpu_utility_percent, Some(0.0));
        assert_eq!(frames[2].cpu_utility_percent, Some(142.5));
        let json = serde_json::to_string(&frames).unwrap();
        assert_eq!(json.matches("cpuUtilityObservation").count(), 3, "{json}");
        assert!(json.contains(r#""cpuUtilityPercent":0.0"#), "{json}");
        assert!(json.contains(r#""cpuUtilityPercent":142.5"#), "{json}");
    }

    #[test]
    fn utility_observation_is_unknown_without_a_bounded_measurement() {
        let observation = CpuUtilityObservation {
            observed_at: 1_790_000_000_000,
            observed_mono_ms: 90_000,
            interval_ms: 900,
        };
        for (sequence, utility) in [
            (1, None),
            (2, Some(f32::NAN)),
            (3, Some(-1.0)),
            (4, Some(1001.0)),
        ] {
            let mut snapshot = sample(sequence);
            snapshot.cpu_utility_percent = utility;
            snapshot.cpu_utility_observation = Some(observation);
            let mut ring = HistoryRing::default();
            ring.push(&snapshot);
            let frames = ring.metric_since(0, 1);
            assert!(frames[0].cpu_utility_observation.is_none(), "sequence {sequence}");
            let json = serde_json::to_string(&frames).unwrap();
            assert!(!json.contains("cpuUtility"), "sequence {sequence}: {json}");
            assert!(ring.since(0, 1)[0].cpu_utility_observation.is_none());
        }
        // A legacy measured value keeps its reading but no invented identity.
        let mut snapshot = sample(5);
        snapshot.cpu_utility_percent = Some(42.0);
        snapshot.cpu_utility_observation = None;
        let mut ring = HistoryRing::default();
        ring.push(&snapshot);
        let frame = ring.metric_since(0, 1).remove(0);
        assert_eq!(frame.cpu_utility_percent, Some(42.0));
        assert!(frame.cpu_utility_observation.is_none());
        let json = serde_json::to_string(&frame).unwrap();
        assert!(json.contains(r#""cpuUtilityPercent":42.0"#), "{json}");
        assert!(!json.contains("cpuUtilityObservation"), "{json}");
    }

    #[test]
    fn compact_frame_without_new_provenance_keeps_legacy_json_shape() {
        let mut snapshot = sample(1);
        snapshot.logical_cpu_usage = vec![12.5, 0.0];
        let mut ring = HistoryRing::default();
        ring.push(&snapshot);
        let frame = ring.metric_since(0, 1).remove(0);
        let json = serde_json::to_string(&frame).unwrap();
        // Existing names/order are unchanged; the three additive fields are
        // omitted when unmeasured, so old consumers see the legacy payload.
        assert_eq!(
            json,
            r#"{"sequence":1,"capturedAt":900,"cpu":50.0,"usedMemory":200,"totalMemory":300,"readBytesPerSec":21,"writtenBytesPerSec":0,"logicalCpuUsage":[12.5,0.0]}"#
        );
    }

    #[test]
    fn metric_provenance_stays_aligned_after_capacity_trimming() {
        let mut ring = HistoryRing::default();
        for sequence in 1..=100 {
            let mut snapshot = sample(sequence);
            snapshot.cpu_utility_percent = Some(sequence as f32);
            snapshot.captured_mono_ms = sequence * 900;
            snapshot.reduced_cadence = sequence % 10 == 0;
            ring.push(&snapshot);
        }
        let frames = ring.metric_since(0, 90);
        assert_eq!(frames.len(), 90);
        assert_eq!(frames[0].sequence, 11);
        assert_eq!(frames[0].cpu_utility_percent, Some(11.0));
        assert_eq!(frames[0].captured_mono_ms, 9_900);
        assert!(!frames[0].reduced_cadence);
        let reduced = frames.iter().find(|frame| frame.sequence == 20).unwrap();
        assert_eq!(reduced.cpu_utility_percent, Some(20.0));
        assert_eq!(reduced.captured_mono_ms, 18_000);
        assert!(reduced.reduced_cadence);
        assert_eq!(frames.last().unwrap().sequence, 100);
        assert_eq!(frames.last().unwrap().captured_mono_ms, 90_000);
    }

    /// Explicit payload accounting for the additive provenance fields. Compares
    /// the same 24-logical-CPU, 90-frame replay with all provenance absent
    /// (byte-identical to the previous MetricFrame) versus measured provenance.
    #[test]
    fn provenance_fields_add_bounded_bytes_to_compact_replay() {
        let cores = 24usize;
        let mut plain = HistoryRing::default();
        let mut measured = HistoryRing::default();
        for sequence in 1..=90u64 {
            let mut snapshot = sample(sequence);
            snapshot.cpu = 40.0 + sequence as f32 / 10.0;
            snapshot.cpu_utility_percent = None;
            snapshot.captured_mono_ms = 0;
            snapshot.reduced_cadence = false;
            snapshot.logical_cpu_usage = vec![12.5; cores];
            plain.push(&snapshot);
            snapshot.cpu_utility_percent = Some(80.25);
            snapshot.captured_mono_ms = sequence * 900;
            snapshot.reduced_cadence = sequence % 8 == 0;
            measured.push(&snapshot);
        }
        let old_bytes = serde_json::to_vec(&plain.metric_since(0, 90))
            .unwrap()
            .len();
        let new_bytes = serde_json::to_vec(&measured.metric_since(0, 90))
            .unwrap()
            .len();
        let delta = new_bytes - old_bytes;
        eprintln!(
            "MetricFrame provenance payload: frames=90 cores={cores} old={old_bytes}B new={new_bytes}B delta={delta}B delta/frame={:.1}B",
            delta as f64 / 90.0
        );
        assert!(new_bytes > old_bytes);
        assert!(
            delta / 90 <= 160,
            "provenance fields must stay bounded per frame, got {}B",
            delta / 90
        );
        assert!(new_bytes / 90 < 2_000, "compact replay must stay compact");
        // The forensic projection still carries leaderboards and stays larger.
        let forensic = serde_json::to_vec(&measured.since(0, 90)).unwrap().len();
        assert!(new_bytes < forensic);
    }

    #[test]
    fn retains_bounded_history_and_discards_oldest() {
        let mut history = HistoryRing::default();
        for sequence in 1..=600 {
            history.push(&sample(sequence));
        }
        let frames = history.latest(999);
        assert_eq!(frames.len(), READY_TAIL_FRAMES);
        assert_eq!(frames[0].sequence, 569);
        assert_eq!(frames.last().unwrap().sequence, 600);
        let health = history.health(7, false);
        assert_eq!(health.retained_frames, READY_TAIL_FRAMES);
        assert_eq!(health.total_recorded, 600);
        assert_eq!(health.overwritten_frames, 568);
        assert_eq!(health.dropped_for_backpressure, 7);
        assert_eq!(health.oldest_sequence, Some(569));
        assert_eq!(health.newest_sequence, Some(600));
        assert!(!health.worker_disconnected);
    }
    #[test]
    fn independent_cpu_and_io_leaderboards() {
        let mut history = HistoryRing::default();
        history.push(&sample(1));
        history.push(&sample(1)); // redundant publication must not duplicate.
        let frames = history.latest(10);
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].top_cpu[0].pid, 2);
        assert_eq!(frames[0].top_io[0].pid, 1);
        assert_eq!(frames[0].top_memory.len(), 2);
        assert_eq!(frames[0].read_bytes_per_sec, 21);
        assert_eq!(frames[0].written_bytes_per_sec, 0);
        assert!(frames[0].top_cpu[0].creation_ticks.is_none());
    }
    #[test]
    fn recorder_retains_executable_references_without_png_payloads() {
        let mut snapshot = sample(1);
        let mut rows = snapshot.rows.to_vec();
        rows[1].executable = Some("C:\\Applications\\editor.exe".into());
        snapshot.rows = Arc::from(rows);
        let mut ring = HistoryRing::default();
        ring.push(&snapshot);
        let payload = serde_json::to_string(&ring.latest(1)[0]).unwrap();
        assert!(payload.contains(r#""executable":"C:\\Applications\\editor.exe""#));
        assert!(!payload.contains("data:image/"));
    }
    #[test]
    fn historical_leaders_share_interned_metadata_across_frames_and_rankings() {
        let mut snapshot = sample(1);
        let mut rows = snapshot.rows.to_vec();
        rows[1].creation_ticks = Some("133712345678901234".into());
        rows[1].executable = Some("C:\\Applications\\editor.exe".into());
        snapshot.rows = Arc::from(rows);
        let mut ring = HistoryRing::default();
        ring.push(&snapshot);
        snapshot.sequence = 2;
        ring.push(&snapshot);
        let first = ring.frames[0].top_cpu.iter().find(|p| p.pid == 2).unwrap();
        let second = ring.frames[1].top_cpu.iter().find(|p| p.pid == 2).unwrap();
        let memory = ring.frames[1]
            .top_memory
            .iter()
            .find(|p| p.pid == 2)
            .unwrap();
        assert!(Arc::ptr_eq(&first.name, &second.name));
        assert!(Arc::ptr_eq(&second.name, &snapshot.rows[1].name));
        assert!(Arc::ptr_eq(
            first.executable.as_ref().unwrap(),
            memory.executable.as_ref().unwrap(),
        ));
        assert!(Arc::ptr_eq(
            first.creation_ticks.as_ref().unwrap(),
            second.creation_ticks.as_ref().unwrap(),
        ));
        let json = serde_json::to_string(&ring.since(0, 2)).unwrap();
        assert!(json.contains(r#""creationTicks":"133712345678901234""#));
        assert!(json.contains(r#""executable":"C:\\Applications\\editor.exe""#));
    }
    #[test]
    fn unready_cpu_delta_never_enters_historical_leaders() {
        let mut snapshot = sample(1);
        let mut rows = snapshot.rows.to_vec();
        rows[1].cpu_ready = false;
        snapshot.rows = Arc::from(rows);
        let mut ring = HistoryRing::default();
        ring.push(&snapshot);
        let frames = ring.latest(1);
        assert_eq!(frames[0].top_cpu.len(), 1);
        assert_eq!(frames[0].top_cpu[0].pid, 1);
        // I/O leadership is a distinct measured dimension.
        assert_eq!(frames[0].top_io[0].pid, 1);
        assert_eq!(
            frames[0].top_memory.len(),
            2,
            "First CPU observation has valid measured private memory"
        );
    }
    #[test]
    fn idle_pid_never_outranks_busy_processes_in_recorded_leaders() {
        let mut snapshot = sample(1);
        let mut rows = snapshot.rows.to_vec();
        let mut idle = rows[0].clone();
        idle.pid = 0;
        idle.name = "<system>".into();
        idle.cpu = 73.7;
        idle.cpu_ready = true;
        idle.memory = u64::MAX;
        idle.read_bytes_per_sec = u64::MAX;
        rows.push(idle);
        snapshot.rows = Arc::from(rows);
        let mut ring = HistoryRing::default();
        ring.push(&snapshot);
        let frames = ring.latest(1);
        let frame = &frames[0];
        assert!(!frame.top_cpu.is_empty());
        for leaders in [&frame.top_cpu, &frame.top_memory, &frame.top_io] {
            assert!(
                leaders.iter().all(|row| row.pid != 0),
                "idle is not a process resource consumer"
            );
        }
    }
    #[test]
    fn incremental_history_is_chronological_capped_and_exclusive() {
        let mut ring = HistoryRing::default();
        for sequence in 1..=600 {
            ring.push(&sample(sequence));
        }
        assert_eq!(ring.since(600, 360).len(), 0);
        let delta = ring.since(590, 360);
        assert_eq!(delta.len(), 10);
        assert_eq!(delta[0].sequence, 591);
        assert_eq!(delta[9].sequence, 600);
        let bounded = ring.since(0, 3);
        assert_eq!(
            bounded.iter().map(|f| f.sequence).collect::<Vec<_>>(),
            vec![598, 599, 600]
        );
        let initial = ring.since(0, 360);
        assert_eq!(initial.len(), READY_TAIL_FRAMES);
        assert_eq!(initial[0].sequence, 569);
    }
}
