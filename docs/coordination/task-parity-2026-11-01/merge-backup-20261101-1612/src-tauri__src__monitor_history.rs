//! In-memory five-minute forensic breadcrumb trail.
//! Fixed-capacity deque, fixed top-K per sample, no disk writes or ETW session.
use crate::monitor::{ProcessRow, Snapshot};
use serde::Serialize;
use std::collections::VecDeque;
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

const MAX_EVIDENCE: usize = 24;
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
                sensor.kind == kind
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
                            id: format!("ohm:{}", sensor.id),
                            name: format!("{} · {}", sensor.parent, sensor.name),
                            group: "Hardware",
                            unit: sensor.unit,
                            value: value as f64,
                            at: snapshot.captured_at,
                            mono_at_ms: snapshot.captured_mono_ms,
                            source_sequence: snapshot.sequence,
                            source: "OpenHardwareMonitor WMI",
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

const MAX_FRAMES: usize = 360; // ~5.4 minutes at 900 ms sampling.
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

/// Minimal immutable history projection for Performance graphs. No process
/// leaderboards, hardware evidence or duplicated acquisition. This is a read
/// of already measured native samples, not another OS counter collector.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricFrame {
    pub sequence: u64,
    pub captured_at: u64,
    /// Native CPU **time**, never relabelled as frequency-adjusted Utility.
    pub cpu: f32,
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
    /// Process-local monotonic capture clock. Preserved so the graph can
    /// distinguish a real sampling gap from two adjacent 900 ms samples.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub captured_mono_ms: u64,
    /// True when the native sampler intentionally used the minimized/background
    /// cadence for this exact frame. This is not sampler failure or a missing
    /// point, and the graph must not interpolate across it as if it were 900 ms.
    #[serde(default, skip_serializing_if = "is_false")]
    pub reduced_cadence: bool,
}
impl From<&HistoryFrame> for MetricFrame {
    fn from(frame: &HistoryFrame) -> Self {
        Self {
            sequence: frame.sequence,
            captured_at: frame.captured_at,
            cpu: frame.cpu,
            used_memory: frame.used_memory,
            total_memory: frame.total_memory,
            read_bytes_per_sec: frame.read_bytes_per_sec,
            written_bytes_per_sec: frame.written_bytes_per_sec,
            logical_cpu_usage: frame.logical_cpu_usage.clone(),
            cpu_utility_percent: bounded_utility(frame.cpu_utility_percent),
            captured_mono_ms: frame.captured_mono_ms,
            reduced_cadence: frame.reduced_cadence,
        }
    }
}

/// Insert only into a K-sized sorted list. O(P*K), bounded temporary storage
/// and no full process sort/copy; suitable for a fixed K of eight.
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

#[derive(Default)]
pub struct HistoryRing {
    // Live ring and disk writer share an immutable frame: no duplicated
    // process leaders or hardware sensor strings per archival sample.
    frames: VecDeque<Arc<HistoryFrame>>,
    total_recorded: u64,
    overwritten_frames: u64,
}
impl HistoryRing {
    /// Archive ingress needs only one frame. Do not allocate a temporary
    /// result Vec just to clone the newest immutable recording.
    pub fn newest_shared(&self) -> Option<Arc<HistoryFrame>> {
        self.frames.back().cloned()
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
    pub fn push_with_evidence(&mut self, snapshot: &Snapshot, evidence: Vec<HistoricalEvidence>) {
        if self
            .frames
            .back()
            .is_some_and(|frame| frame.sequence >= snapshot.sequence)
        {
            return;
        }
        if self.frames.len() == MAX_FRAMES {
            self.frames.pop_front();
            self.overwritten_frames = self.overwritten_frames.saturating_add(1);
        }
        self.total_recorded = self.total_recorded.saturating_add(1);
        self.frames.push_back(Arc::new(HistoryFrame {
            sequence: snapshot.sequence,
            captured_at: snapshot.captured_at,
            captured_mono_ms: snapshot.captured_mono_ms,
            cpu: snapshot.cpu,
            logical_cpu_usage: snapshot.logical_cpu_usage.iter().take(256).copied().collect(),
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
            thread_count: snapshot.thread_count,
            handle_count: snapshot.handle_count,
            available_memory_bytes: snapshot.available_memory_bytes,
            committed_bytes: snapshot.committed_bytes,
            commit_limit_bytes: snapshot.commit_limit_bytes,
            read_bytes_per_sec: snapshot.read_bytes_per_sec,
            written_bytes_per_sec: snapshot.written_bytes_per_sec,
            // First observation of a PID+creation identity has no valid
            // delta and must not enter the historical CPU blame list.
            top_cpu: top_k(
                &snapshot.rows,
                |p| {
                    if p.cpu_ready { p.cpu as f64 } else { 0.0 }
                },
            ),
            top_io: top_k(&snapshot.rows, |p| {
                p.read_bytes_per_sec.saturating_add(p.written_bytes_per_sec) as f64
            }),
            top_memory: top_k(&snapshot.rows, |p| p.memory as f64),
            evidence,
        }));
    }

    #[cfg(test)]
    pub fn latest(&self, limit: usize) -> Vec<HistoryFrame> {
        let n = limit.clamp(1, MAX_FRAMES);
        let skip = self.frames.len().saturating_sub(n);
        self.frames
            .iter()
            .skip(skip)
            .map(|frame| frame.as_ref().clone())
            .collect()
    }

    /// Bounded metric-only history for graphs; never serialize the top process
    /// evidence for a UI that only needs CPU, memory and per-core history.
    pub fn metric_since(&self, sequence: u64, limit: usize) -> Vec<MetricFrame> {
        let mut frames: Vec<_> = self.frames.iter().rev()
            .take_while(|frame| frame.sequence > sequence)
            .take(limit.clamp(1, MAX_FRAMES))
            .map(|frame| MetricFrame::from(frame.as_ref()))
            .collect();
        frames.reverse();
        frames
    }

    /// Chronological frames published strictly after the caller's cursor.
    /// Reverse bounded iteration avoids copying the full ring every UI poll.
    pub fn since(&self, sequence: u64, limit: usize) -> Vec<HistoryFrame> {
        let mut frames: Vec<_> = self
            .frames
            .iter()
            .rev()
            .take_while(|frame| frame.sequence > sequence)
            .take(limit.clamp(1, MAX_FRAMES))
            .map(|frame| frame.as_ref().clone())
            .collect();
        frames.reverse();
        frames
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    /// Explicit opt-in diagnostic benchmark, not part of normal startup.
    /// Measures the recorder's bounded top-eight selection and 24-source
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
            24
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
            "Flight Recorder 20k native benchmark: samples=360, p50={}us p95={}us max={}us JSON={}bytes bytes/frame={} evidence/frame=24",
            p50,
            p95,
            max,
            bytes,
            bytes / 360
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
                id: format!("/amdcpu/0/clock/{index}"),
                parent: "/amdcpu/0".into(),
                name: format!("Core {index} Clock"),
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
        assert_eq!(selection[0].name, "CPU Package");
        assert_eq!(selection[1].kind, "Power");
        assert_eq!(selection[2].kind, "Clock");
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
        assert!(compact.len() * 3 < forensic.len(),
            "Metric-only payload did not meaningfully reduce serialization bytes");
    }
    #[test]
    fn metric_frame_preserves_utility_cadence_and_monotonic_provenance() {
        let mut snapshot = sample(7);
        snapshot.cpu = 51.25;
        snapshot.cpu_utility_percent = Some(61.5);
        snapshot.captured_mono_ms = 7_000;
        snapshot.reduced_cadence = true;
        let mut ring = HistoryRing::default();
        ring.push(&snapshot);
        let frames = ring.metric_since(0, 90);
        assert_eq!(frames.len(), 1);
        // CPU time and PDH Utility remain separate facts with separate names.
        assert_eq!(frames[0].cpu, 51.25);
        assert_eq!(frames[0].cpu_utility_percent, Some(61.5));
        assert_eq!(frames[0].captured_mono_ms, 7_000);
        assert!(frames[0].reduced_cadence);
        let json = serde_json::to_string(&frames[0]).unwrap();
        assert!(json.contains(r#""cpuUtilityPercent":61.5"#), "{json}");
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
        let old_bytes = serde_json::to_vec(&plain.metric_since(0, 90)).unwrap().len();
        let new_bytes = serde_json::to_vec(&measured.metric_since(0, 90)).unwrap().len();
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
        assert_eq!(frames.len(), MAX_FRAMES);
        assert_eq!(frames[0].sequence, 241);
        assert_eq!(frames.last().unwrap().sequence, 600);
        let health = history.health(7, false);
        assert_eq!(health.retained_frames, 360);
        assert_eq!(health.total_recorded, 600);
        assert_eq!(health.overwritten_frames, 240);
        assert_eq!(health.dropped_for_backpressure, 7);
        assert_eq!(health.oldest_sequence, Some(241));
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
        assert_eq!(initial.len(), 360);
        assert_eq!(initial[0].sequence, 241);
    }
}
