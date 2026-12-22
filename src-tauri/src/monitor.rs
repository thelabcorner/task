//! Bounded, independent process sampler. UI requests only read an immutable snapshot.
use crate::monitor_history::{HistoryFrame, HistoryRing, HistorySources};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{SyncSender, sync_channel};
use std::sync::{Arc, RwLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

const INTERVAL: Duration = Duration::from_millis(900);
const MINIMIZED_INTERVAL: Duration = Duration::from_secs(8);
// A restore wake can occur immediately after the previous capture. Avoid
// publishing a quantized/undersampled CPU delta as a normal foreground tick.
const MIN_CPU_WINDOW: Duration = Duration::from_millis(250);
// The native producer does not retain a second full roster indefinitely.
// A renderer that has not polled recently receives a full snapshot on return.
const DELTA_CLIENT_IDLE_MS: u64 = 6_000;

#[cfg(test)]
type LegacyArchive = Option<crate::flight_archive::RecorderArchive>;
#[cfg(not(test))]
type LegacyArchive = ();

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessRow {
    pub pid: u32,
    pub parent_pid: Option<u32>,
    pub started_at: u64,
    /// Exact native FILETIME, serialized as a decimal string to avoid JS
    /// Number's 53-bit integer precision limit. Native Windows only.
    pub creation_ticks: Option<Arc<str>>,
    pub name: Arc<str>,
    pub executable: Option<Arc<str>>,
    /// Percentage of total logical CPU capacity.
    pub cpu: f32,
    /// False until this exact PID+creation identity has two valid CPU samples.
    pub cpu_ready: bool,
    /// Legacy Windows Task Manager cycle-based process percentage, using the
    /// NT ThreadCycleTime reference clock; unavailable on fallback collectors.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cycle_cpu: Option<f32>,
    /// Total user + kernel execution time (ms), accumulated across threads.
    /// This is NOT elapsed wall time or the current CPU percentage.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_time_ms: Option<u64>,
    /// On Windows: resident PRIVATE working-set bytes, matching Task Manager's
    /// Processes view. On the portable fallback: total resident working set.
    pub memory: u64,
    /// Resident total working set, including shared mappings; non-additive.
    pub working_set: Option<u64>,
    pub virtual_memory: u64,
    /// ALL I/O on Windows, not exclusively physical disk throughput.
    pub read_bytes_per_sec: u64,
    pub written_bytes_per_sec: u64,
    /// Cumulative process I/O from the existing sysinfo refresh.
    pub read_bytes_total: u64,
    pub written_bytes_total: u64,
    /// One bounded native system snapshot, not per-process OpenProcess calls.
    /// Unavailable when Windows denies enumeration or a record races exit.
    pub thread_count: Option<u32>,
    pub handle_count: Option<u32>,
    pub base_priority: Option<i32>,
    pub session_id: Option<u32>,
    pub page_faults: Option<u32>,
    pub peak_working_set: Option<u64>,
    pub peak_virtual_memory: Option<u64>,
}

/// Private to the sampling thread: immutable metadata is interned across
/// generations and released as soon as the process disappears.
#[derive(Clone)]
struct ProcessMetadata {
    name: Arc<str>,
    executable: Option<Arc<str>>,
    creation_ticks: Option<Arc<str>>,
}
struct CachedMetadata {
    metadata: ProcessMetadata,
    generation: u64,
}

/// Source-specific rate observation, independent of process-frame time.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuRateObservation {
    pub observed_at: u64,
    pub observed_mono_ms: u64,
    pub interval_ms: u64,
}
pub type CpuUtilityObservation = CpuRateObservation;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub sequence: u64,
    pub captured_at: u64,
    /// Milliseconds since process-local monotonic epoch. Not a wall time.
    pub captured_mono_ms: u64,
    pub duration_ms: u64,
    /// Reduced native capture cadence at the precise source sample, not
    /// whatever minimize state exists when the history worker wakes.
    pub reduced_cadence: bool,
    /// Actual elapsed interval used for per-process CPU and I/O deltas.
    pub cpu_sample_interval_ms: u64,
    /// Per-PID provenance; CPU time is not legacy frequency-weighted CPU Utility.
    pub cpu_sample_source: &'static str,
    /// Whole-machine CPU and per-logical CPU counter provenance, independently
    /// sampled from the same NT kernel clock domain when native reads succeed.
    pub system_cpu_source: &'static str,
    /// Explicit availability; legacy snapshots omit this field.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_cpu_ready: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_cpu_observation: Option<CpuRateObservation>,
    /// True only when both endpoints of system and process windows agree
    /// within the explicit attribution tolerance.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_cpu_window_aligned: Option<bool>,
    /// Independently sampled Windows PDH % Processor Utility; optional and
    /// never substituted for CPU time. Available only on native Windows.
    pub cpu_utility_percent: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_utility_observation: Option<CpuUtilityObservation>,
    /// Provenance of independently calculated per-PID cycle-normalized CPU.
    pub cycle_cpu_sample_source: &'static str,
    pub total_memory: u64,
    pub used_memory: u64,
    pub cpu: f32,
    pub logical_cpus: usize,
    /// Individually measured logical-CPU percentages from the same sampler tick.
    pub logical_cpu_usage: Vec<f32>,
    pub cpu_brand: String,
    /// sysinfo's reported frequency, not a guaranteed instantaneous boost clock.
    pub reported_cpu_mhz: u64,
    pub physical_cores: Option<usize>,
    pub uptime_seconds: u64,
    pub socket_count: Option<usize>,
    pub numa_nodes: Option<usize>,
    pub virtualization_available: Option<bool>,
    pub l1_cache_bytes: Option<u64>,
    pub l2_cache_bytes: Option<u64>,
    pub l3_cache_bytes: Option<u64>,
    pub thread_count: Option<u32>,
    pub handle_count: Option<u32>,
    pub available_memory_bytes: Option<u64>,
    pub committed_bytes: Option<u64>,
    pub commit_limit_bytes: Option<u64>,
    pub cached_bytes: Option<u64>,
    pub paged_pool_bytes: Option<u64>,
    pub nonpaged_pool_bytes: Option<u64>,
    pub process_count: usize,
    pub read_bytes_per_sec: u64,
    pub written_bytes_per_sec: u64,
    /// Immutable shared slice. Command reads clone an Arc rather than
    /// allocating/copying every name and metric for the entire process list.
    pub rows: Arc<[ProcessRow]>,
}

impl Snapshot {
    pub(crate) fn empty() -> Self {
        Self {
            sequence: 0,
            captured_at: unix_ms(),
            captured_mono_ms: 0,
            duration_ms: 0,
            reduced_cadence: false,
            cpu_sample_interval_ms: 0,
            cpu_sample_source: "unavailable",
            system_cpu_source: "unavailable",
            system_cpu_ready: None,
            system_cpu_observation: None,
            system_cpu_window_aligned: None,
            cpu_utility_percent: None,
            cpu_utility_observation: None,
            cycle_cpu_sample_source: "unavailable",
            total_memory: 0,
            used_memory: 0,
            cpu: 0.0,
            logical_cpus: 1,
            logical_cpu_usage: Vec::new(),
            cpu_brand: String::new(),
            reported_cpu_mhz: 0,
            physical_cores: None,
            uptime_seconds: 0,
            socket_count: None,
            numa_nodes: None,
            virtualization_available: None,
            l1_cache_bytes: None,
            l2_cache_bytes: None,
            l3_cache_bytes: None,
            thread_count: None,
            handle_count: None,
            available_memory_bytes: None,
            committed_bytes: None,
            commit_limit_bytes: None,
            cached_bytes: None,
            paged_pool_bytes: None,
            nonpaged_pool_bytes: None,
            process_count: 0,
            read_bytes_per_sec: 0,
            written_bytes_per_sec: 0,
            rows: Vec::new().into(),
        }
    }
}

fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn bounded_cpu(value: f32, logical_cpus: usize) -> f32 {
    if !value.is_finite() {
        return 0.0;
    }
    (value / logical_cpus.max(1) as f32).clamp(0.0, 100.0)
}

fn per_second(bytes: u64, elapsed: Duration) -> u64 {
    let ms = elapsed.as_millis().max(1);
    ((bytes as u128 * 1_000 / ms).min(u64::MAX as u128)) as u64
}

fn send_history_nonblocking(
    channel: &SyncSender<Arc<Snapshot>>,
    snapshot: Arc<Snapshot>,
    dropped: &AtomicU64,
    disconnected: &AtomicBool,
) {
    match channel.try_send(snapshot) {
        Ok(()) => {}
        Err(std::sync::mpsc::TrySendError::Full(_)) => {
            dropped.fetch_add(1, Ordering::Relaxed);
        }
        Err(std::sync::mpsc::TrySendError::Disconnected(_)) => {
            disconnected.store(true, Ordering::Relaxed);
        }
    }
}

/// Keep the last *client-observed* snapshot while a visible renderer consumes
/// deltas. Do not replace it at each native tick: frontend refresh rates of
/// 2s/5s skip native generations and would otherwise force full JSON copies.
/// Release the client baseline when minimized or idle.
fn publish_current(
    current: &Arc<RwLock<Arc<Snapshot>>>,
    previous: &Arc<RwLock<Option<Arc<Snapshot>>>>,
    last_delta_request: &AtomicU64,
    shared: Arc<Snapshot>,
) {
    let now = crate::recorder_clock::milliseconds();
    let last = last_delta_request.load(Ordering::Relaxed);
    let retain_prior = last != 0
        && now.saturating_sub(last) <= DELTA_CLIENT_IDLE_MS
        && !crate::runtime_activity::is_minimized();
    if let Ok(mut prior) = previous.write()
        && let Ok(mut slot) = current.write()
    {
        if !retain_prior {
            *prior = None;
        }
        *slot = shared;
        drop(slot);
        drop(prior);
        crate::startup_lane::process_published();
    }
}

#[derive(Clone)]
pub struct Monitor {
    current: Arc<RwLock<Arc<Snapshot>>>,
    // Retain only the last observed client generation, independent of the
    // 900ms native sampler cadence. No multi-generation frame log required.
    previous: Arc<RwLock<Option<Arc<Snapshot>>>>,
    last_delta_request: Arc<AtomicU64>,
    history: Arc<Mutex<HistoryRing>>,
    pcodec_recorder: Option<crate::flight_recorder::PcodecRecorder>,
    dropped_history: Arc<AtomicU64>,
    history_disconnected: Arc<AtomicBool>,
    attribution: Arc<Mutex<crate::resource_attribution::AttributionStore>>,
    own_pid: u32,
}

impl Monitor {
    // Diagnostics-only in-memory fixture. No native sampler or archive.
    #[cfg(all(windows, feature = "diagnostics"))]
    pub(crate) fn diagnostic_fixture() -> Self {
        Self {
            current: Arc::new(RwLock::new(Arc::new(Snapshot::empty()))),
            previous: Arc::new(RwLock::new(None)),
            last_delta_request: Arc::new(AtomicU64::new(0)),
            history: Arc::new(Mutex::new(HistoryRing::default())),
            pcodec_recorder: None,
            dropped_history: Arc::new(AtomicU64::new(0)),
            history_disconnected: Arc::new(AtomicBool::new(false)),
            attribution: Arc::new(Mutex::new(
                crate::resource_attribution::AttributionStore::default(),
            )),
            own_pid: std::process::id(),
        }
    }

    #[cfg(all(windows, feature = "diagnostics"))]
    pub(crate) fn diagnostic_publish_fixture(&self, snapshot: Snapshot) {
        self.history
            .lock()
            .unwrap()
            .push_with_evidence(&snapshot, Vec::new());
        self.attribution.lock().unwrap().push(&snapshot);
        *self.current.write().unwrap() = Arc::new(snapshot);
    }

    #[cfg(all(windows, feature = "diagnostics"))]
    pub(crate) fn diagnostic_retention(&self) -> (usize, usize, usize) {
        let store = self.attribution.lock().unwrap();
        (
            store.retained_frames(),
            store.retained_bytes(),
            store.identity_count(),
        )
    }

    #[cfg(test)]
    pub fn start() -> Self {
        Self::start_with_sources(HistorySources::default())
    }
    pub fn recorder_health(&self) -> Result<crate::monitor_history::RecorderHealth, String> {
        self.history
            .lock()
            .map(|ring| {
                ring.health(
                    self.dropped_history.load(Ordering::Relaxed),
                    self.history_disconnected.load(Ordering::Relaxed),
                )
            })
            .map_err(|_| "Recorder state temporarily unavailable".into())
    }

    /// Unified live query: current ready-to-render frames plus sealed Pcodec
    /// blocks from RAM and disk, deduplicated by the current process epoch.
    pub fn recorded_since(&self, sequence: u64, limit: usize) -> Result<Vec<serde_json::Value>, String> {
        let limit = limit.clamp(1, 360);
        let mut frames = std::collections::BTreeMap::<u64, serde_json::Value>::new();
        if let Some(recorder) = &self.pcodec_recorder {
            for frame in recorder.frames_since(sequence, limit)? {
                if let Some(sequence) = frame.get("sequence").and_then(serde_json::Value::as_u64) {
                    frames.insert(sequence, frame);
                }
            }
        }
        let tail = self.history
            .lock()
            .map_err(|_| "Telemetry history is temporarily unavailable".to_string())?
            .since_shared(sequence, limit);
        let epoch = self.pcodec_recorder.as_ref().map(|recorder| recorder.epoch());
        for frame in tail {
            let sequence = frame.sequence;
            let mut value = serde_json::to_value(frame.as_ref())
                .map_err(|error| format!("History frame serialization failed: {error}"))?;
            if let (Some(epoch), serde_json::Value::Object(object)) = (epoch, &mut value) {
                object.insert("recordingSession".into(), serde_json::Value::String(epoch.to_owned()));
            }
            frames.insert(sequence, value);
        }
        let mut frames = frames.into_values().collect::<Vec<_>>();
        if frames.len() > limit {
            frames.truncate(limit);
        }
        Ok(frames)
    }

    /// Time-range queries use the same index for sealed RAM and disk blocks,
    /// then overlay the open ready tail without exposing storage tiers to UI.
    pub fn recorded_range(
        &self,
        start_at: u64,
        end_at: u64,
        limit: usize,
    ) -> Result<crate::flight_recorder::RecorderTimeline, String> {
        let limit = limit.clamp(1, 3600);
        let mut timeline = if let Some(recorder) = &self.pcodec_recorder {
            recorder.query_range(start_at, end_at, limit)?
        } else {
            crate::flight_recorder::RecorderTimeline {
                frames: Vec::new(),
                gaps: Vec::new(),
                oldest_at: None,
                newest_at: None,
                truncated: false,
            }
        };
        let tail = self.history
            .lock()
            .map_err(|_| "Telemetry history is temporarily unavailable".to_string())?
            .latest_shared(limit);
        let epoch = self.pcodec_recorder.as_ref().map(|recorder| recorder.epoch());
        let mut rows = std::collections::BTreeMap::<(String, u64), serde_json::Value>::new();
        for frame in timeline.frames.drain(..) {
            let session = frame.get("recordingSession").and_then(serde_json::Value::as_str).unwrap_or("").to_owned();
            let sequence = frame.get("sequence").and_then(serde_json::Value::as_u64).unwrap_or(0);
            rows.insert((session, sequence), frame);
        }
        for frame in tail {
            if frame.captured_at < start_at || frame.captured_at > end_at {
                continue;
            }
            let sequence = frame.sequence;
            let mut value = serde_json::to_value(frame.as_ref())
                .map_err(|error| format!("History frame serialization failed: {error}"))?;
            let session = if let Some(epoch) = epoch {
                if let serde_json::Value::Object(object) = &mut value {
                    object.insert("recordingSession".into(), serde_json::Value::String(epoch.to_owned()));
                }
                epoch.to_owned()
            } else {
                String::new()
            };
            rows.insert((session, sequence), value);
        }
        timeline.frames = rows.into_values().collect();
        timeline.frames.sort_by(|left, right| {
            let a = (
                left.get("capturedAt").and_then(serde_json::Value::as_u64).unwrap_or(0),
                left.get("recordingSession").and_then(serde_json::Value::as_str).unwrap_or(""),
                left.get("sequence").and_then(serde_json::Value::as_u64).unwrap_or(0),
            );
            let b = (
                right.get("capturedAt").and_then(serde_json::Value::as_u64).unwrap_or(0),
                right.get("recordingSession").and_then(serde_json::Value::as_str).unwrap_or(""),
                right.get("sequence").and_then(serde_json::Value::as_u64).unwrap_or(0),
            );
            a.cmp(&b)
        });
        timeline.gaps = crate::flight_recorder::sequence_gaps(&timeline.frames);
        timeline.oldest_at = timeline.frames.first()
            .and_then(|frame| frame.get("capturedAt"))
            .and_then(serde_json::Value::as_u64);
        timeline.newest_at = timeline.frames.last()
            .and_then(|frame| frame.get("capturedAt"))
            .and_then(serde_json::Value::as_u64);
        if timeline.frames.len() > limit {
            timeline.frames.drain(..timeline.frames.len() - limit);
            timeline.truncated = true;
        }
        Ok(timeline)
    }

    /// Graph-only history for an arbitrary window (Performance/Hardware time
    /// navigation). Archived Pcodec rows are projected before serialization;
    /// the RAM metric ring and full-frame tail supply samples not yet sealed
    /// into a block. Coverage is reported so the UI can distinguish "not
    /// loaded" from "not recorded".
    pub fn graph_range(
        &self,
        request: crate::graph_range::GraphRangeRequest,
    ) -> Result<crate::graph_range::GraphRange, String> {
        use crate::graph_range::{merge_row, sequence_gaps, GraphRange, Projection,
            MAX_GRAPH_BYTES, MAX_GRAPH_ROWS, MAX_GRAPH_SPAN_MS};
        let (start_at, end_at) = (request.start_at, request.end_at);
        if start_at == 0 || start_at > end_at {
            return Err("Graph range start must be a valid time before its end.".into());
        }
        if end_at - start_at > MAX_GRAPH_SPAN_MS {
            return Err("Graph range is limited to three hours per request.".into());
        }
        let limit = if request.limit == 0 { MAX_GRAPH_ROWS } else { request.limit.min(MAX_GRAPH_ROWS) };
        let projection = Projection::new(&request);
        let session = self.pcodec_recorder.as_ref().map(|r| r.epoch().to_owned()).unwrap_or_default();
        let mut rows = std::collections::BTreeMap::<(String, u64), (u64, serde_json::Value)>::new();
        let mut gaps = Vec::new();
        let (mut covered_from, mut covered_to, mut truncated) = (end_at, start_at, false);
        if let Some(recorder) = &self.pcodec_recorder {
            let archived = recorder.query_graph_rows(start_at, end_at, limit, MAX_GRAPH_BYTES,
                |frame| projection.project(frame))?;
            covered_from = archived.covered_from;
            covered_to = archived.covered_to;
            truncated = archived.truncated;
            gaps = archived.gaps;
            for row in archived.rows {
                rows.insert((row.epoch, row.sequence), (row.captured_at, row.value));
            }
        }
        let window = self.history
            .lock()
            .map_err(|_| "Telemetry history is temporarily unavailable".to_string())?
            .graph_window(start_at, end_at);
        let devices = window.devices.iter()
            .map(|frame| (frame.sequence, frame.as_ref()))
            .collect::<std::collections::HashMap<_, _>>();
        for metric in &window.metrics {
            if let Some(value) = projection.project_metric(metric, devices.get(&metric.sequence).copied()) {
                merge_row(&mut rows, &session, value);
            }
        }
        if projection.wants_hardware() {
            for frame in &window.frames {
                if let Some(value) = projection.project_history_frame(frame) {
                    merge_row(&mut rows, &session, value);
                }
            }
        }
        // The metric ring ends at the newest sample, so its span and the
        // newest-first archive span are both anchored at `end_at`: their union
        // stays contiguous.
        if let Some(oldest) = window.oldest_metric_at {
            if oldest <= end_at {
                covered_from = covered_from.min(oldest.max(start_at));
                covered_to = end_at;
            }
        }
        let mut ordered = rows.into_iter()
            .map(|((session, sequence), (at, value))| (session, sequence, at, value))
            .collect::<Vec<_>>();
        ordered.sort_by(|a, b| (a.2, &a.0, a.1).cmp(&(b.2, &b.0, b.1)));
        if ordered.len() > limit {
            ordered.drain(..ordered.len() - limit);
            truncated = true;
            covered_from = covered_from.max(ordered.first().map_or(end_at, |row| row.2));
        }
        let keys = ordered.iter().map(|row| (row.0.clone(), row.1, row.2)).collect::<Vec<_>>();
        gaps.extend(sequence_gaps(&keys));
        if covered_from > covered_to {
            covered_from = covered_to;
        }
        Ok(GraphRange {
            frames: ordered.into_iter().map(|row| row.3).collect(),
            gaps,
            covered_from,
            covered_to,
            truncated,
            recorder_available: self.pcodec_recorder.is_some(),
        })
    }

    pub fn pcodec_status(&self) -> Result<crate::flight_recorder::PcodecRecorderStatus, String> {
        let recorder = self.pcodec_recorder.as_ref()
            .ok_or_else(|| "Pcodec Flight Recorder is not configured.".to_string())?;
        let mut status = recorder.status()?;
        let ring = self.history.lock()
            .map_err(|_| "Telemetry history is temporarily unavailable".to_string())?;
        status.ram_bytes = status.ram_bytes.saturating_add(ring.estimated_serialized_bytes());
        let (first_at, last_at) = ring.time_bounds();
        if let Some(first_at) = first_at {
            status.oldest_at = Some(status.oldest_at.map_or(first_at, |at| at.min(first_at)));
        }
        if let Some(last_at) = last_at {
            status.newest_at = Some(status.newest_at.map_or(last_at, |at| at.max(last_at)));
        }
        status.dropped_for_backpressure = status.dropped_for_backpressure
            .saturating_add(self.dropped_history.load(Ordering::Relaxed));
        Ok(status)
    }
    #[cfg(any(test, all(windows, feature = "diagnostics")))]
    pub fn start_with_sources(sources: HistorySources) -> Self {
        Self::start_with_optional(sources, LegacyArchive::default(), None)
    }
    #[cfg(test)]
    pub fn start_with_archive(
        sources: HistorySources,
        archive: LegacyArchive,
    ) -> Self {
        Self::start_with_optional(sources, archive, None)
    }
    pub fn start_with_recorder(
        sources: HistorySources,
        recorder: crate::flight_recorder::PcodecRecorder,
    ) -> Self {
        Self::start_with_optional(sources, LegacyArchive::default(), Some(recorder))
    }
    fn start_with_optional(
        sources: HistorySources,
        _legacy_archive: LegacyArchive,
        pcodec_recorder: Option<crate::flight_recorder::PcodecRecorder>,
    ) -> Self {
        #[cfg(test)]
        let archive = _legacy_archive;
        let current = Arc::new(RwLock::new(Arc::new(Snapshot::empty())));
        let published = Arc::clone(&current);
        let previous = Arc::new(RwLock::new(None));
        let previous_published = Arc::clone(&previous);
        let last_delta_request = Arc::new(AtomicU64::new(0));
        let last_delta_published = Arc::clone(&last_delta_request);
        let history = Arc::new(Mutex::new(HistoryRing::default()));
        let recorder = Arc::clone(&history);
        let attribution = Arc::new(Mutex::new(
            crate::resource_attribution::AttributionStore::default(),
        ));
        let attribution_recorder = Arc::clone(&attribution);
        let pcodec_for_worker = pcodec_recorder.clone();
        let dropped_history = Arc::new(AtomicU64::new(0));
        let drop_counter = Arc::clone(&dropped_history);
        let history_disconnected = Arc::new(AtomicBool::new(false));
        let disconnected = Arc::clone(&history_disconnected);
        // Diagnostics must not delay essential process enumeration. A
        // single-slot, nonblocking channel bounds both backlog and memory:
        // under overload, stale history frames are dropped instead.
        let (history_tx, history_rx) = sync_channel::<Arc<Snapshot>>(1);
        thread::Builder::new()
            .name("task-optional-history".into())
            .spawn(move || {
                let mut hardware_cursor = crate::monitor_history::HardwareCaptureCursor::default();
                while let Ok(snapshot) = history_rx.recv() {
                    let evidence = sources.capture(&snapshot);
                    // Consume only new source generations; do not repeat a WMI
                    // or NVML payload in every faster process sample.
                    let hardware_snapshots = sources.capture_hardware(&mut hardware_cursor);
                    if let Ok(mut ring) = recorder.lock() {
                        ring.push_with_hardware(&snapshot, evidence, hardware_snapshots);
                        let newest = ring
                            .newest_shared()
                            .filter(|frame| frame.sequence == snapshot.sequence);
                        #[cfg(test)]
                        let archival = if archive.as_ref().is_some_and(|archive| archive.enabled()) {
                            newest.clone()
                        } else {
                            None
                        };
                        drop(ring);
                        if let (Some(recorder), Some(frame)) = (&pcodec_for_worker, newest) {
                            recorder.record(frame);
                        }
                        #[cfg(test)]
                        if let (Some(archive), Some(frame)) = (&archive, archival) {
                            archive.enqueue(frame);
                        }
                    }
                    // Same immutable snapshot, no second process enumeration.
                    // Separate lock so attribution queries never contend with
                    // the Flight Recorder ring.
                    if let Ok(mut store) = attribution_recorder.lock() {
                        store.push(&snapshot);
                    }
                }
            })
            .expect("unable to start optional history worker");
        thread::Builder::new()
            .name("task-process-sampler".into())
            .spawn(move || {
                sample_loop(
                    published,
                    previous_published,
                    last_delta_published,
                    history_tx,
                    drop_counter,
                    disconnected,
                )
            })
            .expect("unable to start process sampler");
        Self {
            current,
            previous,
            last_delta_request,
            history,
            pcodec_recorder,
            dropped_history,
            history_disconnected,
            attribution,
            own_pid: std::process::id(),
        }
    }

    pub fn snapshot_since(&self, sequence: u64) -> Result<Option<Snapshot>, String> {
        // Most polls arrive between native sampler ticks. Avoid deserializing,
        // serializing, and transferring an identical process roster.
        let current = self
            .current
            .read()
            .map_err(|_| "Sampler state temporarily unavailable".to_string())?;
        if current.sequence == 0 || current.sequence <= sequence {
            return Ok(None);
        }
        let latest = Arc::clone(&current);
        drop(current);
        Ok(Some((*latest).clone()))
    }

    pub fn snapshot_delta(
        &self,
        sequence: u64,
    ) -> Result<Option<crate::process_delta::ProcessEnvelope>, String> {
        let now = crate::recorder_clock::milliseconds();
        let last = self.last_delta_request.swap(now, Ordering::Relaxed);
        let can_reuse = last != 0
            && now.saturating_sub(last) <= DELTA_CLIENT_IDLE_MS
            && !crate::runtime_activity::is_minimized();
        // Capture both cursor and latest under the same lock order, then
        // release both locks before O(processes) diff computation. Never
        // stall essential sampler publication on serialization work.
        let mut baseline = self
            .previous
            .write()
            .map_err(|_| "Sampler delta cursor temporarily unavailable".to_string())?;
        let latest = self
            .current
            .read()
            .map_err(|_| "Sampler state temporarily unavailable".to_string())?
            .clone();
        if latest.sequence == 0 || latest.sequence == sequence {
            return Ok(None);
        }
        let old = if can_reuse { baseline.clone() } else { None };
        *baseline = Some(Arc::clone(&latest));
        drop(baseline);
        let packet = crate::process_delta::envelope(sequence, old.as_deref(), &latest);
        Ok(packet)
    }

    pub fn dash_metric_since(&self, sequence: u64) -> Result<Vec<Arc<crate::monitor_history::MetricFrame>>, String> {
        self.history.lock().map(|ring| ring.dash_metric_since(sequence)).map_err(|_| "Dashboard system history unavailable".into())
    }

    pub fn dashboard_recording_session(&self) -> Option<String> {
        self.pcodec_recorder.as_ref().map(|recorder| recorder.epoch().to_owned())
    }

    pub fn graph_history_since(
        &self,
        sequence: u64,
        limit: usize,
    ) -> Result<Vec<crate::monitor_history::MetricFrame>, String> {
        let mut frames = self.history
            .lock()
            .map(|ring| ring.metric_since(sequence, limit))
            .map_err(|_| "Graph history temporarily unavailable".to_string())?;
        if let Some(recorder) = &self.pcodec_recorder {
            let session = recorder.epoch().to_owned();
            for frame in &mut frames {
                frame.recording_session = Some(session.clone());
            }
        }
        Ok(frames)
    }

    pub fn device_evidence_since(
        &self,
        sequence: u64,
        limit: usize,
    ) -> Result<Vec<crate::monitor_history::DeviceEvidenceFrame>, String> {
        self.history
            .lock()
            .map(|ring| ring.device_evidence_since(sequence, limit))
            .map_err(|_| "Device evidence history temporarily unavailable".into())
    }

    pub fn history_since(&self, sequence: u64, limit: usize) -> Result<Vec<HistoryFrame>, String> {
        self.history
            .lock()
            .map(|ring| ring.since(sequence, limit))
            .map_err(|_| "Telemetry history is temporarily unavailable".into())
    }

    /// Bounded full-roster CPU/memory attribution projected from the same
    /// optional history snapshots that feed the Flight Recorder. This performs
    /// no process enumeration and never waits on the primary sampler.
    pub fn process_attribution_since(
        &self,
        sequence: u64,
        limit: usize,
    ) -> Result<crate::resource_attribution::AttributionResponse, String> {
        self.attribution
            .lock()
            .map(|store| {
                store.query(
                    sequence,
                    limit,
                    self.dropped_history.load(Ordering::Relaxed),
                )
            })
            .map_err(|_| "Process attribution history is temporarily unavailable".into())
    }

    /// The synchronized wire variant snapshots the recorder's epoch, cursor
    /// and retained identities under the same lock as the source frames,
    /// then releases the lock before the expensive IPC serialization.
    pub fn process_attribution_synced_since(
        &self,
        sequence: u64,
        limit: usize,
        epoch: Option<&str>,
        known_through: Option<u64>,
    ) -> Result<crate::resource_attribution::SyncedAttributionResponse, String> {
        self.attribution
            .lock()
            .map(|store| {
                store.query_synced(
                    sequence,
                    limit,
                    self.dropped_history.load(Ordering::Relaxed),
                    epoch,
                    known_through,
                )
            })
            .map_err(|_| "Synchronized attribution history is temporarily unavailable".into())
    }

    pub fn terminate_exact(&self, pid: u32, creation_ticks: &str) -> Result<(), String> {
        let ticks = validate_exact_token(pid, creation_ticks, self.own_pid)?;
        crate::process_control::terminate_exact(pid, ticks)
    }
}

fn validate_exact_token(pid: u32, creation_ticks: &str, own_pid: u32) -> Result<u64, String> {
    let ticks: u64 = creation_ticks
        .parse()
        .map_err(|_| "Invalid process creation token")?;
    if pid <= 4 || pid == own_pid || ticks == 0 {
        return Err("Refusing to terminate a critical, invalid, or self process".into());
    }
    Ok(ticks)
}

/// Windows uses one bounded native process-information query per tick instead
/// of calling sysinfo's expensive per-process refresh for an entire roster.
/// If the version-sensitive native layout fails repeatedly, restore the
/// portable sampler rather than publishing misleading telemetry.
#[cfg(windows)]
fn sample_loop(
    current: Arc<RwLock<Arc<Snapshot>>>,
    previous: Arc<RwLock<Option<Arc<Snapshot>>>>,
    last_delta_request: Arc<AtomicU64>,
    history: SyncSender<Arc<Snapshot>>,
    dropped: Arc<AtomicU64>,
    disconnected: Arc<AtomicBool>,
) {
    // The PDH system-utility reference must survive a native process
    // enumeration failure. It belongs to the Windows monitor lifetime.
    let utility = crate::cpu_utility::spawn_worker();
    let mut sequence = 0_u64;
    if sample_loop_native(
        Arc::clone(&current),
        Arc::clone(&previous),
        Arc::clone(&last_delta_request),
        history.clone(),
        &utility,
        Arc::clone(&dropped),
        Arc::clone(&disconnected),
        &mut sequence,
    )
    .is_err()
    {
        sample_loop_sysinfo(
            current,
            previous,
            last_delta_request,
            history,
            dropped,
            disconnected,
            &mut sequence,
            &utility,
        );
    }
}

#[cfg(not(windows))]
fn sample_loop(
    current: Arc<RwLock<Arc<Snapshot>>>,
    previous: Arc<RwLock<Option<Arc<Snapshot>>>>,
    last_delta_request: Arc<AtomicU64>,
    history: SyncSender<Arc<Snapshot>>,
    dropped: Arc<AtomicU64>,
    disconnected: Arc<AtomicBool>,
) {
    let mut sequence = 0_u64;
    sample_loop_sysinfo(
        current,
        previous,
        last_delta_request,
        history,
        dropped,
        disconnected,
        &mut sequence,
    );
}

/// Process counters are kernel cumulative values. Compute deltas against the
/// *same process object*, identified by both PID and exact FILETIME creation
/// ticks. Recycled PIDs must not inherit CPU or I/O from an older process.
#[cfg(windows)]
#[derive(Clone, Copy)]
struct NativeTotals {
    cpu_time_100ns: u64,
    cpu_cycles: u64,
    read_bytes: u64,
    written_bytes: u64,
    generation: u64,
}

#[cfg(windows)]
fn native_cpu_percent(now: u64, previous: Option<u64>, elapsed: Duration, cores: usize) -> f32 {
    let Some(previous) = previous else {
        return 0.;
    };
    if elapsed.is_zero() {
        return 0.;
    }
    let percent = (now.saturating_sub(previous) as f64 * 100.)
        / (elapsed.as_secs_f64() * 10_000_000. * cores.max(1) as f64);
    if percent.is_finite() {
        percent.clamp(0., 100.) as f32
    } else {
        0.
    }
}

/// Advance CPU/IO timing only after a successful native snapshot. Retaining
/// the previous cumulative counter but advancing its clock on NT failure
/// otherwise inflates the next reported CPU and I/O rates by 2-3x.
#[cfg(windows)]
fn valid_native_sample_elapsed(last: &mut Option<Instant>, captured: Instant) -> Duration {
    let elapsed = last
        .map(|previous| captured.saturating_duration_since(previous))
        .unwrap_or_default();
    *last = Some(captured);
    elapsed
}

#[cfg(windows)]
fn cpu_windows_aligned(process_start: Instant, process_end: Instant,
    system_start: Instant, system_end: Instant) -> bool {
    let skew = |a: Instant,b: Instant| a.max(b).duration_since(a.min(b));
    let interval = process_end.saturating_duration_since(process_start);
    let tolerance = (interval / 20).min(Duration::from_millis(25));
    !interval.is_zero() && system_end > system_start &&
        skew(process_start,system_start)<=tolerance && skew(process_end,system_end)<=tolerance
}

#[cfg(windows)]
fn sample_loop_native(
    current: Arc<RwLock<Arc<Snapshot>>>,
    previous: Arc<RwLock<Option<Arc<Snapshot>>>>,
    last_delta_request: Arc<AtomicU64>,
    history: SyncSender<Arc<Snapshot>>,
    utility: &crate::cpu_utility::UtilityWorker,
    dropped: Arc<AtomicU64>,
    disconnected: Arc<AtomicBool>,
    next_sequence: &mut u64,
) -> Result<(), ()> {
    let mut system = System::new();
    system.refresh_cpu_all();
    system.refresh_memory(); // establish physical total and safe fallback values.
    let topology = crate::performance_metadata::topology();
    let total_memory = system.total_memory();
    let mut logical_cpus = crate::native_cpu::active_logical_processors()
        .unwrap_or_else(|| system.cpus().len().max(1));
    let cpu_brand = system
        .cpus()
        .first()
        .map(|cpu| cpu.brand().to_string())
        .unwrap_or_default();
    let physical_cores = topology.cores.or_else(System::physical_core_count);
    let mut previous_valid_native_sample = None;
    let mut previous_valid_cycle_reference = None::<u64>;
    let mut previous_system_sample = None::<Instant>;
    let mut previous_fallback_sample = None::<Instant>;
    let mut failure_streak = 0_u8;
    let mut metadata_cache = HashMap::<(u32, u64), CachedMetadata>::new();
    // One generational counter map retains its allocation across refreshes.
    // In-place replacement avoids allocating or retaining a second O(PIDs)
    // hash table, and allows missing/recycled processes to be removed once
    // at the end of each successful scan.
    let mut previous_totals = HashMap::<(u32, u64), NativeTotals>::new();
    let mut native_scanner = crate::native_process_list::NativeScanner::default();
    let mut native_cpu_sampler = crate::native_cpu::NativeCpuSampler::default();
    let mut fallback_cpu_primed = false;
    // Optional global kernel/pool/handle diagnostics can stall under extreme
    // process counts. Refresh independently instead of delaying the primary
    // process roster and CPU/RAM counters on every 900 ms sampler tick.
    let cached_perf = Arc::new(RwLock::new(
        crate::performance_metadata::SystemCounters::default(),
    ));
    let perf_worker_slot = Arc::clone(&cached_perf);
    let perf_worker_ready = thread::Builder::new()
        .name("task-optional-system-counters".into())
        .spawn(move || {
            loop {
                let latest = crate::performance_metadata::counters();
                if let Ok(mut slot) = perf_worker_slot.write() {
                    *slot = latest;
                }
                crate::runtime_activity::wait_for_next_optional(
                    Instant::now(),
                    Duration::from_millis(2_500),
                    Duration::from_secs(12),
                    Duration::from_millis(360),
                );
            }
        })
        .is_ok();
    loop {
        // Windows 11 processes can span processor groups. The OS-wide count
        // is the appropriate denominator; a CPU hot-add/remove invalidates
        // baselines sampled under the previous machine capacity.
        if let Some(current_count) = crate::native_cpu::active_logical_processors()
            && current_count != logical_cpus
        {
            logical_cpus = current_count;
            previous_valid_native_sample = None;
            previous_valid_cycle_reference = None;
            previous_system_sample = None;
            previous_fallback_sample = None;
            native_cpu_sampler.reset_baseline();
            fallback_cpu_primed = false;
            previous_totals.clear();
            system.refresh_cpu_all();
        }
        if let Some(last) = previous_valid_native_sample {
            let remaining = MIN_CPU_WINDOW.saturating_sub(Instant::now().saturating_duration_since(last));
            if !remaining.is_zero() {
                thread::sleep(remaining);
            }
        }
        let started = Instant::now();
        utility.request(started);
        let (native, (captured, captured_at, cycle_before, cycle_after, kernel_result, system_captured, system_at)) = match native_scanner.snapshot_with_query_hooks(
            |pid, creation| !metadata_cache.contains_key(&(pid, creation)),
            || (Instant::now(), crate::native_cycle::reference_cycles()),
            |(query_started, cycle_before)| {
                let cycle_after = crate::native_cycle::reference_cycles();
                let query_elapsed = query_started.elapsed();
                let captured = query_started + query_elapsed / 2;
                let captured_at = unix_ms().saturating_sub((query_elapsed.as_millis() / 2) as u64);
                // Acquire system CPU before variable-size roster decoding.
                let system_started = Instant::now();
                let kernel_result = native_cpu_sampler.sample(logical_cpus);
                let system_elapsed = system_started.elapsed();
                let system_captured = system_started + system_elapsed / 2;
                let system_at = unix_ms().saturating_sub((system_elapsed.as_millis()/2) as u64);
                (captured, captured_at, cycle_before, cycle_after, kernel_result, system_captured, system_at)
            },
        ) {
            Ok(entries) => {
                failure_streak = 0;
                entries
            }
            Err(_) => {
                failure_streak = failure_streak.saturating_add(1);
                // A parse failure can occur after the system counter has
                // advanced. Never pair its next delta with old PIDs.
                native_cpu_sampler.reset_baseline();
                previous_system_sample = None;
                previous_fallback_sample = None;
                fallback_cpu_primed = false;
                if failure_streak >= 3 {
                    return Err(());
                }
                crate::runtime_activity::wait_for_next(started, INTERVAL, MINIMIZED_INTERVAL);
                continue;
            }
        };
        let cycle_elapsed = crate::native_cycle::taskmgr_reference_delta(
            previous_valid_cycle_reference, cycle_before, cycle_after);
        // Advance only after a successful bulk NT scan. A failed reference
        // query invalidates the cycle metric without disrupting CPU time.
        previous_valid_cycle_reference = crate::native_cycle::midpoint(cycle_before,cycle_after)
            .and(cycle_before);
        // Approximate the NT snapshot's instant by the query midpoint, not
        // the beginning of unrelated per-tick work. Failed queries never
        // advance the clock, so CPU/IO numerators and denominators agree.
        let captured_mono_ms = crate::recorder_clock::milliseconds_at(captured);
        let reduced_cadence = crate::runtime_activity::uses_minimized_cadence();
        let utility_reading = crate::cpu_utility::latest_at(utility, captured, reduced_cadence);
        // Wall-clock timestamp of the *counter observation*, not the later
        // publication following metadata resolution and serialization.
        let previous_process_sample = previous_valid_native_sample;
        let elapsed = valid_native_sample_elapsed(&mut previous_valid_native_sample, captured);
        // Advance global CPU counters ONLY on successful process scans. On a
        // skipped NT tick, both the system and per-process deltas now span
        // the same longer interval instead of mixing incompatible windows.
        // One O(logical CPUs) native read replaces sysinfo's hot CPU refresh.
        let previous_system = previous_system_sample;
        previous_system_sample = kernel_result.as_ref().ok().map(|_| system_captured);
        let kernel_cpu = kernel_result.ok().flatten();
        let mut system_cpu_observation = kernel_cpu.as_ref().and_then(|_| previous_system.map(|last| CpuRateObservation {
            observed_at: system_at,
            observed_mono_ms: crate::recorder_clock::milliseconds_at(system_captured),
            interval_ms: system_captured.saturating_duration_since(last).as_millis() as u64,
        }));
        let system_cpu_window_aligned = kernel_cpu.is_some() &&
            previous_process_sample.zip(previous_system).is_some_and(|(process_start,system_start)|
                cpu_windows_aligned(process_start,captured,system_start,system_captured));
        // sysinfo's first refresh after a healthy native run spans an
        // unrelated interval. Require consecutive fallback refreshes.
        let fallback_cpu_ready = if kernel_cpu.is_none() {
            let fallback_started = Instant::now();
            system.refresh_cpu_usage();
            let fallback_elapsed = fallback_started.elapsed();
            let fallback_at = fallback_started + fallback_elapsed/2;
            let ready = fallback_cpu_primed && system.cpus().len() == logical_cpus;
            if ready {
                system_cpu_observation = previous_fallback_sample.map(|last| CpuRateObservation {
                    observed_at: unix_ms().saturating_sub((fallback_elapsed.as_millis()/2) as u64),
                    observed_mono_ms: crate::recorder_clock::milliseconds_at(fallback_at),
                    interval_ms: fallback_at.saturating_duration_since(last).as_millis() as u64,
                });
            }
            previous_fallback_sample = Some(fallback_at);
            fallback_cpu_primed = true;
            ready
        } else {
            fallback_cpu_primed = false;
            previous_fallback_sample = None;
            false
        };
        let system_cpu_ready = kernel_cpu.is_some() || fallback_cpu_ready;
        let mut perf = if perf_worker_ready {
            cached_perf.read().map(|state| *state).unwrap_or_default()
        } else {
            crate::performance_metadata::counters()
        };
        // This constant-sized kernel query refreshes physical RAM on every
        // sample, regardless of the slower optional diagnostics cadence.
        let memory = crate::performance_metadata::memory_status();
        let current_total_memory = memory.map(|m| m.total).unwrap_or(total_memory);
        let available_memory = memory.map(|m| m.available).or(perf.available_bytes);
        let used_memory = if let Some(available) = available_memory {
            current_total_memory.saturating_sub(available)
        } else {
            system.refresh_memory(); // only if both native memory paths fail.
            system.used_memory()
        };
        perf.available_bytes = available_memory;
        *next_sequence = next_sequence.checked_add(1).expect("monitor sequence exhausted");
        let sequence = *next_sequence;
        let mut rows = Vec::with_capacity(native.len());
        if previous_totals.capacity() < native.len() {
            previous_totals.reserve(native.len() - previous_totals.len());
        }
        let mut read_bytes_per_sec = 0_u64;
        let mut written_bytes_per_sec = 0_u64;
        for entry in native {
            // The raw NT roster includes the System Idle Process (PID 0).
            // Its time is the complement of busy processor time, not a
            // consumer. Exclude it at the shared busy-process boundary so
            // every downstream table, subtree, history and agent sees the
            // same roster. PID 4 (System) is genuine busy activity.
            if entry.pid == 0 {
                continue;
            }
            let key = (entry.pid, entry.creation_ticks);
            let started_at = crate::process_control::filetime_unix_seconds(entry.creation_ticks);
            let cached = metadata_cache.entry(key).or_insert_with(|| CachedMetadata {
                metadata: ProcessMetadata {
                    name: Arc::from(entry.name.as_str()),
                    executable: None,
                    creation_ticks: Some(Arc::from(entry.creation_ticks.to_string())),
                },
                generation: sequence,
            });
            cached.generation = sequence;
            // Every process gets a fast, identity-checked image lookup once.
            // Retry inaccessible images infrequently; avoid repeating hundreds
            // of denied OpenProcess calls on every sampler tick.
            if entry.pid > 4
                && (cached.metadata.executable.is_none())
                && (sequence == 1
                    || sequence.is_multiple_of(30)
                    || !previous_totals.contains_key(&key))
                && let Ok(path) = crate::process_metadata::fast_executable_path_exact(
                    entry.pid,
                    entry.creation_ticks,
                )
            {
                cached.metadata.executable = Some(Arc::from(path));
            }
            let prior = previous_totals.get(&key);
            // The cumulative CPU clock must be monotone for this exact
            // PID+creation identity. A regressed/invalid counter is NOT a
            // legitimate measured 0% sample.
            let prior_cpu = prior.filter(|p| entry.cpu_time_100ns >= p.cpu_time_100ns);
            let read_delta = prior
                .map(|p| entry.read_bytes_total.saturating_sub(p.read_bytes))
                .unwrap_or(0);
            let write_delta = prior
                .map(|p| entry.written_bytes_total.saturating_sub(p.written_bytes))
                .unwrap_or(0);
            let read = per_second(read_delta, elapsed);
            let written = per_second(write_delta, elapsed);
            read_bytes_per_sec = read_bytes_per_sec.saturating_add(read);
            written_bytes_per_sec = written_bytes_per_sec.saturating_add(written);
            rows.push(ProcessRow {
                pid: entry.pid,
                parent_pid: (entry.parent_pid != 0).then_some(entry.parent_pid),
                started_at,
                creation_ticks: cached.metadata.creation_ticks.clone(),
                name: Arc::clone(&cached.metadata.name),
                executable: cached.metadata.executable.clone(),
                cpu_ready: prior_cpu.is_some() && !elapsed.is_zero(),
                cpu: native_cpu_percent(
                    entry.cpu_time_100ns,
                    prior_cpu.map(|p| p.cpu_time_100ns),
                    elapsed,
                    logical_cpus,
                ),
                cpu_time_ms: Some(entry.cpu_time_100ns / 10_000),
                cycle_cpu: crate::native_cycle::percent(
                    entry.cpu_cycles,
                    prior
                        .filter(|p| entry.cpu_cycles >= p.cpu_cycles)
                        .map(|p| p.cpu_cycles),
                    cycle_elapsed,
                    logical_cpus,
                ),
                memory: entry.private_working_set,
                working_set: Some(entry.working_set),
                virtual_memory: entry.virtual_memory,
                read_bytes_per_sec: read,
                written_bytes_per_sec: written,
                read_bytes_total: entry.read_bytes_total,
                written_bytes_total: entry.written_bytes_total,
                thread_count: Some(entry.thread_count),
                handle_count: Some(entry.handle_count),
                base_priority: Some(entry.base_priority),
                session_id: Some(entry.session_id),
                page_faults: Some(entry.page_faults),
                peak_working_set: Some(entry.peak_working_set),
                peak_virtual_memory: Some(entry.peak_virtual_memory),
            });
            previous_totals.insert(
                key,
                NativeTotals {
                    cpu_time_100ns: entry.cpu_time_100ns,
                    cpu_cycles: entry.cpu_cycles,
                    read_bytes: entry.read_bytes_total,
                    written_bytes: entry.written_bytes_total,
                    generation: sequence,
                },
            );
        }
        previous_totals.retain(|_, totals| totals.generation == sequence);
        metadata_cache.retain(|_, cached| cached.generation == sequence);
        let snapshot = Snapshot {
            sequence,
            captured_at,
            captured_mono_ms,
            duration_ms: started.elapsed().as_millis() as u64,
            reduced_cadence,
            cpu_sample_interval_ms: elapsed.as_millis().min(u64::MAX as u128) as u64,
            cpu_sample_source: "nt-kernel",
            system_cpu_source: if kernel_cpu.is_some() {
                "nt-processor-time"
            } else if fallback_cpu_ready {
                "sysinfo"
            } else {
                "unavailable"
            },
            system_cpu_ready: Some(system_cpu_ready),
            cpu_utility_percent: utility_reading.map(|reading| reading.percent),
            system_cpu_observation,
            system_cpu_window_aligned: Some(system_cpu_window_aligned),
            cpu_utility_observation: utility_reading.map(|reading| reading.observation),
            cycle_cpu_sample_source: if cycle_elapsed.is_some() {
                "nt-thread-cycle-taskmgr-22621"
            } else {
                "unavailable"
            },
            total_memory: current_total_memory,
            used_memory,
            cpu: kernel_cpu
                .as_ref()
                .map(|sample| sample.total_percent)
                .unwrap_or_else(|| if fallback_cpu_ready {
                    system.global_cpu_usage().clamp(0.0, 100.0)
                } else { 0.0 }),
            logical_cpus,
            logical_cpu_usage: kernel_cpu
                .map(|sample| sample.per_logical_cpu)
                .unwrap_or_else(|| {
                    if !fallback_cpu_ready { return Vec::new(); }
                    system
                        .cpus()
                        .iter()
                        .map(|cpu| cpu.cpu_usage().clamp(0.0, 100.))
                        .collect()
                }),
            cpu_brand: cpu_brand.clone(),
            reported_cpu_mhz: system
                .cpus()
                .first()
                .map(|cpu| cpu.frequency())
                .unwrap_or(0),
            physical_cores,
            uptime_seconds: System::uptime(),
            socket_count: topology.sockets,
            numa_nodes: topology.numa_nodes,
            virtualization_available: topology.virtualization_available,
            l1_cache_bytes: topology.l1_bytes,
            l2_cache_bytes: topology.l2_bytes,
            l3_cache_bytes: topology.l3_bytes,
            thread_count: perf.threads,
            handle_count: perf.handles,
            available_memory_bytes: perf.available_bytes,
            committed_bytes: perf.committed_bytes,
            commit_limit_bytes: perf.commit_limit_bytes,
            cached_bytes: perf.cached_bytes,
            paged_pool_bytes: perf.paged_pool_bytes,
            nonpaged_pool_bytes: perf.nonpaged_pool_bytes,
            process_count: rows.len(),
            read_bytes_per_sec,
            written_bytes_per_sec,
            rows: rows.into(),
        };
        let shared = Arc::new(snapshot);
        send_history_nonblocking(&history, Arc::clone(&shared), &dropped, &disconnected);
        publish_current(&current, &previous, &last_delta_request, shared);
        crate::runtime_activity::wait_for_next(started, INTERVAL, MINIMIZED_INTERVAL);
    }
}

/// Portable fallback and non-Windows implementation, retained intact.
fn sample_loop_sysinfo(
    current: Arc<RwLock<Arc<Snapshot>>>,
    previous_snapshot: Arc<RwLock<Option<Arc<Snapshot>>>>,
    last_delta_request: Arc<AtomicU64>,
    history: SyncSender<Arc<Snapshot>>,
    dropped: Arc<AtomicU64>,
    disconnected: Arc<AtomicBool>,
    next_sequence: &mut u64,
    #[cfg(windows)] utility: &crate::cpu_utility::UtilityWorker,
) {
    let mut system = System::new();
    let topology = crate::performance_metadata::topology();
    system.refresh_cpu_all();
    system.refresh_memory();
    let refresh = ProcessRefreshKind::nothing()
        .with_cpu()
        .with_memory()
        .with_disk_usage()
        .with_exe(UpdateKind::OnlyIfNotSet);
    let mut previous = Instant::now();
    let mut previous_capture: Option<Instant> = None;
    let mut metadata_cache = HashMap::<(u32, u64), CachedMetadata>::new();
    loop {
        let remaining = MIN_CPU_WINDOW.saturating_sub(previous.elapsed());
        if !remaining.is_zero() && previous_capture.is_some() {
            thread::sleep(remaining);
        }
        let started = Instant::now();
        #[cfg(windows)]
        utility.request(started);
        previous = started;
        system.refresh_cpu_usage();
        system.refresh_memory();
        system.refresh_processes_specifics(ProcessesToUpdate::All, true, refresh);
        let captured_at = unix_ms();
        let captured = Instant::now();
        let elapsed = previous_capture.map(|last| captured.saturating_duration_since(last)).unwrap_or_default();
        let system_cpu_ready = previous_capture.is_some();
        previous_capture = Some(captured);
        let captured_mono_ms = crate::recorder_clock::milliseconds_at(captured);
        let reduced_cadence = crate::runtime_activity::uses_minimized_cadence();
        #[cfg(windows)]
        let utility_reading = crate::cpu_utility::latest_at(utility, captured, reduced_cadence);
        // A single native kernel query supplements sysinfo with the fields
        // already exposed by the independent Task Rescue enumerator. Never
        // block or fail the primary process sampler if this query is denied.
        let native = crate::native_process_list::snapshot().ok().map(|entries| {
            entries
                .into_iter()
                .map(|entry| (entry.pid, entry))
                .collect::<HashMap<_, _>>()
        });
        let logical_cpus = system.cpus().len().max(1);
        let perf = crate::performance_metadata::counters();
        *next_sequence = next_sequence.checked_add(1).expect("monitor sequence exhausted");
        let sequence = *next_sequence;
        let mut rows = Vec::with_capacity(system.processes().len());
        let mut read_bytes_per_sec = 0_u64;
        let mut written_bytes_per_sec = 0_u64;
        for (pid, process) in system.processes() {
            let pid = pid.as_u32();
            // Match the native busy-process contract even when the portable
            // Windows fallback happens to expose its idle pseudo-process.
            if pid == 0 {
                continue;
            }
            let started_at = process.start_time();
            let key = (pid, started_at);
            let cpu_ready = metadata_cache.contains_key(&key) && !elapsed.is_zero();
            let metadata = if let Some(cached) = metadata_cache.get_mut(&key) {
                cached.generation = sequence;
                // Some protected/exiting processes expose their path only
                // after a subsequent successful metadata refresh.
                if cached.metadata.executable.is_none() {
                    cached.metadata.executable = process
                        .exe()
                        .map(|path| Arc::<str>::from(path.as_os_str().to_string_lossy().as_ref()));
                }
                cached.metadata.clone()
            } else {
                let metadata = ProcessMetadata {
                    name: Arc::<str>::from(process.name().to_string_lossy().as_ref()),
                    creation_ticks: None,
                    executable: process
                        .exe()
                        .map(|path| Arc::<str>::from(path.as_os_str().to_string_lossy().as_ref())),
                };
                metadata_cache.insert(
                    key,
                    CachedMetadata {
                        metadata: metadata.clone(),
                        generation: sequence,
                    },
                );
                metadata
            };
            let io = process.disk_usage();
            // Sysinfo and NT are sampled independently on the portable path:
            // matching numeric PIDs alone would alias rapidly recycled PIDs.
            let native_row = native
                .as_ref()
                .and_then(|items| items.get(&pid))
                .filter(|entry| {
                    entry.creation_ticks != 0
                        && (entry.creation_ticks / 10_000_000).saturating_sub(11_644_473_600)
                            == started_at
                });
            let read = per_second(io.read_bytes, elapsed);
            let written = per_second(io.written_bytes, elapsed);
            read_bytes_per_sec = read_bytes_per_sec.saturating_add(read);
            written_bytes_per_sec = written_bytes_per_sec.saturating_add(written);
            rows.push(ProcessRow {
                pid,
                parent_pid: process.parent().map(|parent| parent.as_u32()),
                started_at,
                creation_ticks: None,
                name: metadata.name,
                executable: metadata.executable,
                cpu: bounded_cpu(process.cpu_usage(), logical_cpus),
                cpu_ready,
                cycle_cpu: None,
                cpu_time_ms: Some(process.accumulated_cpu_time()),
                // The fallback must not alternate between private and total
                // resident memory when optional NT supplements come and go.
                // This collector consistently reports sysinfo's full working
                // set; the frontend labels this degraded source explicitly.
                memory: process.memory(),
                working_set: Some(process.memory()),
                virtual_memory: process.virtual_memory(),
                read_bytes_per_sec: read,
                written_bytes_per_sec: written,
                read_bytes_total: io.total_read_bytes,
                written_bytes_total: io.total_written_bytes,
                thread_count: native_row.map(|row| row.thread_count),
                handle_count: native_row.map(|row| row.handle_count),
                base_priority: native_row.map(|row| row.base_priority),
                session_id: native_row.map(|row| row.session_id),
                page_faults: native_row.map(|row| row.page_faults),
                peak_working_set: native_row.map(|row| row.peak_working_set),
                peak_virtual_memory: native_row.map(|row| row.peak_virtual_memory),
            });
        }
        // Reclaimed immediately: no unbounded PID/name/path cache growth,
        // including on machines with enormous process-churn rates.
        metadata_cache.retain(|_, cached| cached.generation == sequence);
        let snapshot = Snapshot {
            sequence,
            captured_at,
            captured_mono_ms,
            duration_ms: started.elapsed().as_millis() as u64,
            reduced_cadence,
            cpu_sample_interval_ms: elapsed.as_millis().min(u64::MAX as u128) as u64,
            cpu_sample_source: "sysinfo",
            system_cpu_source: if system_cpu_ready { "sysinfo" } else { "unavailable" },
            system_cpu_ready: Some(system_cpu_ready),
            cycle_cpu_sample_source: "unavailable",
            system_cpu_observation: None,
            system_cpu_window_aligned: Some(false),
            cpu_utility_percent: {
                #[cfg(windows)]
                {
                    utility_reading.map(|reading| reading.percent)
                }
                #[cfg(not(windows))]
                {
                    None
                }
            },
            cpu_utility_observation: {
                #[cfg(windows)]
                { utility_reading.map(|reading| reading.observation) }
                #[cfg(not(windows))]
                { None }
            },
            total_memory: system.total_memory(),
            used_memory: system.used_memory(),
            cpu: if system_cpu_ready { system.global_cpu_usage().clamp(0.0, 100.0) } else { 0.0 },
            logical_cpus,
            logical_cpu_usage: if system_cpu_ready { system
                .cpus()
                .iter()
                .map(|cpu| cpu.cpu_usage().clamp(0.0, 100.0))
                .collect() } else { Vec::new() },
            cpu_brand: system
                .cpus()
                .first()
                .map(|cpu| cpu.brand().to_string())
                .unwrap_or_default(),
            reported_cpu_mhz: system
                .cpus()
                .first()
                .map(|cpu| cpu.frequency())
                .unwrap_or(0),
            physical_cores: topology.cores.or_else(System::physical_core_count),
            uptime_seconds: System::uptime(),
            socket_count: topology.sockets,
            numa_nodes: topology.numa_nodes,
            virtualization_available: topology.virtualization_available,
            l1_cache_bytes: topology.l1_bytes,
            l2_cache_bytes: topology.l2_bytes,
            l3_cache_bytes: topology.l3_bytes,
            thread_count: perf.threads,
            handle_count: perf.handles,
            available_memory_bytes: perf.available_bytes,
            committed_bytes: perf.committed_bytes,
            commit_limit_bytes: perf.commit_limit_bytes,
            cached_bytes: perf.cached_bytes,
            paged_pool_bytes: perf.paged_pool_bytes,
            nonpaged_pool_bytes: perf.nonpaged_pool_bytes,
            process_count: rows.len(),
            read_bytes_per_sec,
            written_bytes_per_sec,
            rows: rows.into(),
        };
        let shared = Arc::new(snapshot);
        // Never wait for history. A full channel drops the optional frame;
        // the authoritative latest sample always publishes regardless.
        send_history_nonblocking(&history, Arc::clone(&shared), &dropped, &disconnected);
        publish_current(&current, &previous_snapshot, &last_delta_request, shared);
        // No overlapping work and no unbounded sample queue.
        crate::runtime_activity::wait_for_next(started, INTERVAL, MINIMIZED_INTERVAL);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn predecessor_is_not_retained_without_active_delta_reader() {
        let first = Arc::new(Snapshot {
            sequence: 1,
            ..Snapshot::empty()
        });
        let current = Arc::new(RwLock::new(Arc::clone(&first)));
        let previous = Arc::new(RwLock::new(None));
        let request = AtomicU64::new(0);
        publish_current(
            &current,
            &previous,
            &request,
            Arc::new(Snapshot {
                sequence: 2,
                ..Snapshot::empty()
            }),
        );
        assert!(previous.read().unwrap().is_none());
        request.store(crate::recorder_clock::milliseconds(), Ordering::Relaxed);
        // A client IPC read established sequence 2 as the acknowledged
        // baseline. The sampler must preserve it across later generations.
        *previous.write().unwrap() = Some(current.read().unwrap().clone());
        publish_current(
            &current,
            &previous,
            &request,
            Arc::new(Snapshot {
                sequence: 3,
                ..Snapshot::empty()
            }),
        );
        assert_eq!(previous.read().unwrap().as_ref().unwrap().sequence, 2);
        assert_eq!(current.read().unwrap().sequence, 3);
        request.store(0, Ordering::Relaxed);
        publish_current(
            &current,
            &previous,
            &request,
            Arc::new(Snapshot {
                sequence: 4,
                ..Snapshot::empty()
            }),
        );
        assert!(previous.read().unwrap().is_none());
    }
    #[test]
    #[ignore = "explicit live native Windows process roster transfer measurement"]
    fn benchmark_live_process_delta_transfer() {
        let monitor = Monitor::start();
        let began = Instant::now();
        let mut cursor = loop {
            if let Some(crate::process_delta::ProcessEnvelope::Full(snapshot)) =
                monitor.snapshot_delta(0).unwrap()
            {
                eprintln!(
                    "live process delta bootstrap seq={} full_roster_once=true",
                    snapshot.sequence
                );
                break snapshot.sequence;
            }
            assert!(
                began.elapsed() < Duration::from_secs(15),
                "native sampler startup"
            );
            thread::sleep(Duration::from_millis(30));
        };
        let mut observed = 0;
        while observed < 5 {
            let Some(packet) = monitor.snapshot_delta(cursor).unwrap() else {
                assert!(began.elapsed() < Duration::from_secs(25), "native samples");
                thread::sleep(Duration::from_millis(30));
                continue;
            };
            let packet_sequence = match &packet {
                crate::process_delta::ProcessEnvelope::Full(data) => data.sequence,
                crate::process_delta::ProcessEnvelope::Delta(data) => data.snapshot.sequence,
            };
            let bytes = serde_json::to_vec(&packet).unwrap().len();
            if let Some(full) = monitor.snapshot_since(cursor).unwrap()
                && full.sequence == packet_sequence
            {
                let full_bytes = serde_json::to_vec(&full).unwrap().len();
                eprintln!(
                    "live process delta seq={} processes={} delta={} full={} saved={:.1}%",
                    packet_sequence,
                    full.process_count,
                    bytes,
                    full_bytes,
                    100.0 * (1.0 - bytes as f64 / full_bytes as f64)
                );
                observed += 1;
            }
            cursor = packet_sequence;
        }
    }
    #[test]
    #[cfg(windows)]
    #[ignore = "explicit native 2s/5s frontend refresh simulation"]
    fn benchmark_multi_generation_process_delta_transfer() {
        let monitor = Monitor::start();
        let started = Instant::now();
        let first = loop {
            if let Some(crate::process_delta::ProcessEnvelope::Full(frame)) =
                monitor.snapshot_delta(0).unwrap()
            {
                break frame.sequence;
            }
            assert!(
                started.elapsed() < Duration::from_secs(15),
                "sampler startup"
            );
            thread::sleep(Duration::from_millis(30));
        };
        let mut cursor = first;
        for delay_ms in [2_500_u64, 5_100] {
            thread::sleep(Duration::from_millis(delay_ms));
            let packet = monitor
                .snapshot_delta(cursor)
                .unwrap()
                .expect("changed native generation");
            let crate::process_delta::ProcessEnvelope::Delta(delta) = &packet else {
                panic!("skipped native generations must not require a full IPC roster");
            };
            assert_eq!(delta.base_sequence, cursor);
            assert!(
                delta.snapshot.sequence > cursor + 1,
                "must span skipped native samples"
            );
            let full = monitor
                .snapshot_since(cursor)
                .unwrap()
                .expect("native snapshot");
            assert_eq!(full.sequence, delta.snapshot.sequence);
            let compact_bytes = serde_json::to_vec(&packet).unwrap().len();
            let full_bytes = serde_json::to_vec(&full).unwrap().len();
            assert!(compact_bytes < full_bytes);
            eprintln!(
                "multi-generation delay_ms={} base={} current={} processes={} delta={} full={} saved={:.1}%",
                delay_ms,
                cursor,
                full.sequence,
                full.process_count,
                compact_bytes,
                full_bytes,
                100.0 * (1.0 - compact_bytes as f64 / full_bytes as f64),
            );
            cursor = full.sequence;
        }
    }
    #[test]
    fn cpu_counter_provenance_and_unavailable_utility_serialize_explicitly() {
        let empty = serde_json::to_value(Snapshot::empty()).unwrap();
        assert_eq!(empty["cpuSampleSource"], "unavailable");
        assert_eq!(empty["systemCpuSource"], "unavailable");
        assert!(empty["cpuUtilityPercent"].is_null());
        assert_eq!(empty["cpuSampleIntervalMs"], 0);
    }
    #[test]
    fn cpu_normalization_is_bounded() {
        assert_eq!(bounded_cpu(f32::NAN, 24), 0.0);
        assert_eq!(bounded_cpu(240.0, 24), 10.0);
        assert_eq!(bounded_cpu(300.0, 1), 100.0);
    }
    #[test]
    fn rates_handle_extreme_values() {
        assert_eq!(per_second(5_000, Duration::from_millis(500)), 10_000);
        assert_eq!(per_second(u64::MAX, Duration::from_millis(1)), u64::MAX);
    }
    #[test]
    fn snapshot_clones_share_process_storage_without_deep_copies() {
        let row = ProcessRow {
            pid: 42,
            parent_pid: Some(1),
            started_at: 12345,
            creation_ticks: Some("116444736000000000".into()),
            name: "sample.exe".into(),
            executable: Some("C:\\Apps\\sample.exe".into()),
            cpu: 7.5,
            cpu_ready: true,
            cycle_cpu: Some(7.75),
            cpu_time_ms: Some(12_345),
            memory: 4096,
            working_set: Some(8192),
            virtual_memory: 8192,
            read_bytes_per_sec: 200,
            written_bytes_per_sec: 400,
            read_bytes_total: 2000,
            written_bytes_total: 4000,
            thread_count: Some(3),
            handle_count: Some(20),
            base_priority: Some(8),
            session_id: Some(1),
            page_faults: Some(10),
            peak_working_set: Some(5000),
            peak_virtual_memory: Some(9000),
        };
        let snapshot = Snapshot {
            rows: vec![row; 20_000].into(),
            process_count: 20_000,
            ..Snapshot::empty()
        };
        let second = snapshot.clone();
        assert!(Arc::ptr_eq(&snapshot.rows, &second.rows));
        assert_eq!(snapshot.rows.len(), 20_000);
        assert_eq!(second.rows[0].name.as_ref(), "sample.exe");
        // Serialization preserves the external IPC schema despite Arc backing.
        let encoded = serde_json::to_value(Snapshot {
            rows: vec![snapshot.rows[0].clone()].into(),
            process_count: 1,
            ..Snapshot::empty()
        })
        .expect("serialize shared rows");
        assert!(encoded["rows"].is_array());
        assert_eq!(encoded["rows"][0]["name"], "sample.exe");
        assert_eq!(encoded["rows"][0]["cpuTimeMs"], 12_345);
        assert_eq!(encoded["rows"][0]["startedAt"], 12345);
        assert_eq!(encoded["rows"][0]["creationTicks"], "116444736000000000");
        assert!(encoded["rows"][0]["creationTicks"].is_string());
    }
    #[test]
    #[ignore = "measures full snapshot JSON serialization; not a WebView2 transport benchmark"]
    fn benchmark_snapshot_json_payload() {
        let make_row = |pid: u32| ProcessRow {
            pid,
            parent_pid: Some(4),
            started_at: 1_800_000_000 + pid as u64 % 100,
            creation_ticks: None,
            name: format!("app-{pid}.exe").into(),
            executable: Some(format!("C:\\Applications\\app-{pid}.exe").into()),
            cpu: (pid % 80) as f32 / 2.,
            cpu_ready: true,
            cycle_cpu: None,
            cpu_time_ms: Some(pid as u64 * 800),
            memory: 48_000_000 + pid as u64 * 20_481,
            working_set: Some(52_000_000 + pid as u64 * 20_481),
            virtual_memory: 500_000_000 + pid as u64 * 100,
            read_bytes_per_sec: pid as u64 * 19,
            written_bytes_per_sec: pid as u64 * 23,
            read_bytes_total: pid as u64 * 108_777,
            written_bytes_total: pid as u64 * 202_111,
            thread_count: Some(pid % 50),
            handle_count: Some(pid % 200),
            base_priority: Some(8),
            session_id: Some(1),
            page_faults: Some(pid * 10),
            peak_working_set: Some(pid as u64 * 1_000_000),
            peak_virtual_memory: Some(pid as u64 * 2_000_000),
        };
        for count in [1_000usize, 5_000, 20_000] {
            let sample = Snapshot {
                sequence: 12,
                process_count: count,
                rows: (0..count)
                    .map(|index| make_row(index as u32 + 1000))
                    .collect::<Vec<_>>()
                    .into(),
                ..Snapshot::empty()
            };
            let mut ms = Vec::with_capacity(25);
            let mut bytes = 0;
            for _ in 0..25 {
                let began = Instant::now();
                let serialized = serde_json::to_vec(&sample).expect("Serialize IPC snapshot");
                ms.push(began.elapsed().as_secs_f64() * 1000.);
                bytes = serialized.len();
                assert!(serialized.len() > count * 128);
            }
            ms.sort_by(f64::total_cmp);
            eprintln!(
                "SNAPSHOT_JSON processes={} bytes={} median_ms={:.3} max_ms={:.3}",
                count, bytes, ms[12], ms[24]
            );
        }
    }

    #[test]
    fn optional_history_backpressure_never_blocks_publisher() {
        use std::sync::mpsc::TrySendError;
        let (tx, rx) = sync_channel::<Arc<Snapshot>>(1);
        tx.try_send(Arc::new(Snapshot::empty()))
            .expect("initial history frame");
        assert!(matches!(
            tx.try_send(Arc::new(Snapshot::empty())),
            Err(TrySendError::Full(_))
        ));
        assert_eq!(rx.try_recv().unwrap().sequence, 0);
    }
    #[test]
    fn recorder_backpressure_counts_only_actual_full_channels() {
        let (sender, receiver) = sync_channel::<Arc<Snapshot>>(1);
        let dropped = AtomicU64::new(0);
        let disconnected = AtomicBool::new(false);
        send_history_nonblocking(
            &sender,
            Arc::new(Snapshot::empty()),
            &dropped,
            &disconnected,
        );
        assert_eq!(dropped.load(Ordering::Relaxed), 0);
        send_history_nonblocking(
            &sender,
            Arc::new(Snapshot::empty()),
            &dropped,
            &disconnected,
        );
        send_history_nonblocking(
            &sender,
            Arc::new(Snapshot::empty()),
            &dropped,
            &disconnected,
        );
        assert_eq!(dropped.load(Ordering::Relaxed), 2);
        assert!(!disconnected.load(Ordering::Relaxed));
        receiver.try_recv().unwrap();
        send_history_nonblocking(
            &sender,
            Arc::new(Snapshot::empty()),
            &dropped,
            &disconnected,
        );
        assert_eq!(dropped.load(Ordering::Relaxed), 2);
        drop(receiver);
        send_history_nonblocking(
            &sender,
            Arc::new(Snapshot::empty()),
            &dropped,
            &disconnected,
        );
        assert!(disconnected.load(Ordering::Relaxed));
        assert_eq!(dropped.load(Ordering::Relaxed), 2);
    }
    #[test]
    fn unsafe_termination_ids_are_rejected() {
        assert!(validate_exact_token(0, "123", 999).is_err());
        assert!(validate_exact_token(4, "123", 999).is_err());
        assert!(validate_exact_token(999, "123", 999).is_err());
        assert!(validate_exact_token(123, "0", 999).is_err());
        assert!(validate_exact_token(123, "18446744073709551616", 999).is_err());
        assert!(validate_exact_token(123, "not-a-token", 999).is_err());
        assert_eq!(validate_exact_token(123, "99", 999).unwrap(), 99);
    }
    #[cfg(windows)]
    #[test]
    #[ignore = "live process path enumeration benchmark, no remote requests"]
    fn benchmark_native_process_image_resolution() {
        let rows = crate::native_process_list::snapshot().expect("Native snapshot");
        let started = Instant::now();
        let mut resolved = 0usize;
        let mut unavailable = 0usize;
        for row in &rows {
            let epoch = crate::process_control::filetime_unix_seconds(row.creation_ticks);
            if crate::process_metadata::fast_executable_path(row.pid, epoch).is_ok() {
                resolved += 1;
            } else {
                unavailable += 1;
            }
        }
        eprintln!(
            "NATIVE_PATH_PROBE rows={} resolved={} unavailable={} total_ms={:.3} per_row_us={:.3}",
            rows.len(),
            resolved,
            unavailable,
            started.elapsed().as_secs_f64() * 1000.,
            started.elapsed().as_secs_f64() * 1_000_000. / rows.len() as f64
        );
    }

    #[test]
    #[ignore = "runs live system-wide Windows process sampling; performance diagnostic only"]
    fn benchmark_process_sampler_components() {
        const SAMPLES: usize = 16;
        let mut system = System::new();
        system.refresh_cpu_all();
        system.refresh_memory();
        let refresh = ProcessRefreshKind::nothing()
            .with_cpu()
            .with_memory()
            .with_disk_usage()
            .with_exe(UpdateKind::OnlyIfNotSet);
        let mut cpu = Vec::with_capacity(SAMPLES);
        let mut memory = Vec::with_capacity(SAMPLES);
        let mut processes = Vec::with_capacity(SAMPLES);
        let mut native = Vec::with_capacity(SAMPLES);
        let mut counters = Vec::with_capacity(SAMPLES);
        let mut count = 0;
        for index in 0..SAMPLES + 1 {
            std::thread::sleep(Duration::from_millis(100));
            let started = Instant::now();
            system.refresh_cpu_usage();
            let cpu_done = Instant::now();
            system.refresh_memory();
            let memory_done = Instant::now();
            system.refresh_processes_specifics(ProcessesToUpdate::All, true, refresh);
            let processes_done = Instant::now();
            let native_rows = crate::native_process_list::snapshot();
            let native_done = Instant::now();
            let _ = crate::performance_metadata::counters();
            let counters_done = Instant::now();
            count = system.processes().len();
            if index > 0 {
                cpu.push(cpu_done.duration_since(started).as_secs_f64() * 1000.);
                memory.push(memory_done.duration_since(cpu_done).as_secs_f64() * 1000.);
                processes.push(processes_done.duration_since(memory_done).as_secs_f64() * 1000.);
                native.push(native_done.duration_since(processes_done).as_secs_f64() * 1000.);
                counters.push(counters_done.duration_since(native_done).as_secs_f64() * 1000.);
            }
            assert!(native_rows.is_ok());
        }
        fn report(name: &str, values: &mut [f64]) {
            values.sort_by(f64::total_cmp);
            eprintln!(
                "SAMPLER_PHASE {name} median_ms={:.3} p90_ms={:.3} max_ms={:.3}",
                values[values.len() / 2],
                values[values.len() * 9 / 10],
                values[values.len() - 1]
            );
        }
        eprintln!("SAMPLER_PROCESS_COUNT={count}");
        report("cpu", &mut cpu);
        report("memory", &mut memory);
        report("sysinfo_processes", &mut processes);
        report("native_enumeration", &mut native);
        report("performance_counters", &mut counters);
    }

    #[cfg(windows)]
    #[test]
    fn native_cpu_percent_is_normalized_clamped_and_resets_on_new_process() {
        let elapsed = Duration::from_secs(1);
        // 1 full logical CPU second on 8 processors = 12.5% machine CPU.
        assert_eq!(
            native_cpu_percent(20_000_000, Some(10_000_000), elapsed, 8),
            12.5
        );
        assert_eq!(native_cpu_percent(50, None, elapsed, 8), 0.);
        assert_eq!(native_cpu_percent(20, Some(40), elapsed, 8), 0.);
        assert_eq!(native_cpu_percent(u64::MAX, Some(0), elapsed, 8), 100.);
        assert_eq!(native_cpu_percent(30, Some(20), Duration::ZERO, 8), 0.);
    }

    #[cfg(windows)]
    #[test]
    fn native_cpu_clock_never_counts_failed_samples_as_success() {
        let base = Instant::now();
        let mut previous = None;
        assert_eq!(
            valid_native_sample_elapsed(&mut previous, base),
            Duration::ZERO
        );
        // Two consecutive failed NT snapshots (at 900 and 1800 ms) must
        // retain the first valid numerator AND its denominator timestamp.
        let measured =
            valid_native_sample_elapsed(&mut previous, base + Duration::from_millis(2700));
        assert_eq!(measured, Duration::from_millis(2700));
        assert_eq!(native_cpu_percent(27_000_000, Some(0), measured, 8), 12.5);
        // The former implementation would divide by 900ms (3x too high).
        assert_eq!(per_second(27_000, measured), 10_000);
        assert_eq!(
            valid_native_sample_elapsed(&mut previous, base + Duration::from_millis(3600)),
            Duration::from_millis(900),
        );
    }

    #[cfg(windows)]
    #[test]
    fn native_sampler_publishes_processes_and_current_image_path() {
        let monitor = Monitor::start();
        let deadline = Instant::now() + Duration::from_secs(7);
        let mut seen = None;
        while Instant::now() < deadline {
            if let Some(snapshot) = monitor.snapshot_since(0).unwrap()
                && let Some(self_row) = snapshot
                    .rows
                    .iter()
                    .find(|row| row.pid == std::process::id())
            {
                let selected = self_row.clone();
                seen = Some((snapshot, selected));
                break;
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        let (snapshot, row) = seen.expect("Native process snapshot should publish promptly");
        assert!(snapshot.process_count > 20);
        assert_eq!(snapshot.process_count, snapshot.rows.len());
        assert!(
            snapshot.rows.iter().all(|process| process.pid != 0),
            "the shared busy-process snapshot must exclude System Idle (PID 0)"
        );
        assert!(
            snapshot.rows.iter().any(|process| process.pid == 4),
            "the real Windows System process must remain present"
        );
        assert!(
            snapshot.duration_ms < 3_000,
            "Native sampling must not inherit the multi-second sysinfo cost"
        );
        assert!(row.name.contains("task_lib") || row.name.ends_with(".exe"));
        assert!(
            row.executable
                .as_deref()
                .is_some_and(|path| path.ends_with(".exe"))
        );
        assert!(row.memory > 0);
        assert!(row.working_set.unwrap_or(0) >= row.memory);
        assert!(row.thread_count.unwrap_or(0) > 0);
        assert!(row.cpu.is_finite());
        assert!(row.cpu >= 0. && row.cpu <= 100.);
        assert!(snapshot.total_memory >= snapshot.used_memory);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "read-only live PID 0 and machine CPU counter comparison; no injected workload"]
    fn diagnose_raw_idle_vs_busy_cpu() {
        let logical = crate::native_cpu::active_logical_processors().expect("active logical CPUs");
        let mut scanner = crate::native_process_list::NativeScanner::default();
        let mut cpu = crate::native_cpu::NativeCpuSampler::default();
        let read = |scanner: &mut crate::native_process_list::NativeScanner| {
            let start = Instant::now();
            let rows = scanner.snapshot().expect("raw NT process roster");
            (start + start.elapsed() / 2, rows)
        };
        let (mut at, mut before) = read(&mut scanner);
        assert!(cpu.sample(logical).unwrap().is_none());
        for index in 0..3 {
            std::thread::sleep(Duration::from_millis(900));
            let (next_at, after) = read(&mut scanner);
            let total = cpu.sample(logical).unwrap().expect("valid busy CPU rate");
            let elapsed = next_at.duration_since(at);
            let prior: HashMap<_, _> = before
                .iter()
                .map(|row| ((row.pid, row.creation_ticks), row.cpu_time_100ns))
                .collect();
            let idle = after
                .iter()
                .find(|row| row.pid == 0)
                .expect("raw NT roster retains the idle diagnostic row");
            assert!(after.iter().any(|row| row.pid == 4));
            let idle_percent = native_cpu_percent(
                idle.cpu_time_100ns,
                prior.get(&(idle.pid, idle.creation_ticks)).copied(),
                elapsed,
                logical,
            );
            let known_busy: f32 = after
                .iter()
                .filter(|row| row.pid != 0 && row.creation_ticks != 0)
                .filter_map(|row| {
                    let previous = *prior.get(&(row.pid, row.creation_ticks))?;
                    (row.cpu_time_100ns >= previous).then(|| {
                        native_cpu_percent(row.cpu_time_100ns, Some(previous), elapsed, logical)
                    })
                })
                .sum();
            println!(
                "TASK_LIVE_IDLE_PROBE sample={} logical={} raw_rows={} idle_pct={:.2} measured_busy_pct={:.2} idle_plus_busy={:.2} nonidle_process_subtotal_pct={:.2} interval_ms={}",
                index + 1,
                logical,
                after.len(),
                idle_percent,
                total.total_percent,
                idle_percent + total.total_percent,
                known_busy,
                elapsed.as_millis()
            );
            // Independent sequential NT reads have capture skew, accounting
            // granularity and process churn. Report the observed difference,
            // rather than asserting a made-up exact live conservation law.
            assert!(idle_percent.is_finite() && known_busy.is_finite());
            at = next_at;
            before = after;
        }
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "live process sampler latency benchmark; runs 10 sampling ticks"]
    fn benchmark_native_sampler_publish_latency() {
        let monitor = Monitor::start();
        let mut sequence = 0_u64;
        let mut samples = Vec::new();
        for _ in 0..10 {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                if let Some(snapshot) = monitor.snapshot_since(sequence).unwrap() {
                    sequence = snapshot.sequence;
                    samples.push((snapshot.duration_ms, snapshot.process_count));
                    break;
                }
                assert!(
                    Instant::now() < deadline,
                    "Sampler failed to publish within five seconds"
                );
                std::thread::sleep(Duration::from_millis(15));
            }
        }
        let mut elapsed = samples.iter().map(|sample| sample.0).collect::<Vec<_>>();
        elapsed.sort_unstable();
        eprintln!(
            "NATIVE_SAMPLER published={} processes_last={} median_ms={} max_ms={}",
            elapsed.len(),
            samples.last().unwrap().1,
            elapsed[elapsed.len() / 2],
            elapsed[elapsed.len() - 1]
        );
    }

    #[test]
    #[cfg(windows)]
    fn filetime_creation_time_conversion() {
        assert_eq!(
            crate::process_control::filetime_unix_seconds(116_444_736_000_000_000),
            0
        );
        assert_eq!(
            crate::process_control::filetime_unix_seconds(116_444_736_010_000_000),
            1
        );
    }

    #[cfg(windows)]
    #[test]
    fn optional_history_records_self_contained_process_attribution() {
        let monitor = Monitor::start();
        let deadline = Instant::now() + Duration::from_secs(8);
        let mut response = None;
        while Instant::now() < deadline {
            let candidate = monitor.process_attribution_since(0, 5).unwrap();
            if !candidate.frames.is_empty() {
                response = Some(candidate);
                break;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        let response =
            response.expect("attribution history should follow the optional history worker");
        assert!(response.frames.len() <= 5);
        let newest = response.frames.last().expect("at least one frame");
        assert!(newest.sequence > 0);
        assert!(!newest.processes.is_empty());
        assert_eq!(newest.memory_kind, "private");
        assert!(newest.total_memory >= newest.used_memory);
        for frame in &response.frames {
            for sample in frame.processes.iter() {
                assert!(
                    response
                        .identities
                        .iter()
                        .any(|identity| identity.id == sample.0),
                    "each response must carry the identities its frames reference"
                );
            }
        }
    }


    /// Real Windows baseline through the existing sampler, HistoryFrame
    /// projection, archive ingress, independently readable 60-frame block,
    /// and bounded range decoder. Run explicitly with --ignored.
    ///
    /// The archive is unique and temporary; TASK's user archive is never
    /// opened. The probe's captured database is removed when the test exits.
    #[cfg(windows)]
    #[test]
    #[ignore = "captures one real 60-frame Windows trace through the existing archive path"]
    fn baseline_live_native_frames_roundtrip_through_existing_archive_block() {
        struct ProbeFiles(std::path::PathBuf);
        impl Drop for ProbeFiles {
            fn drop(&mut self) {
                let _ = std::fs::remove_file(&self.0);
                let _ = std::fs::remove_file(self.0.with_extension("sqlite-wal"));
                let _ = std::fs::remove_file(self.0.with_extension("sqlite-shm"));
            }
        }

        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("system clock after Unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "task-flight-recorder-baseline-{}-{nonce}.sqlite",
            std::process::id()
        ));
        assert!(!path.exists(), "unique baseline archive path must be unused");
        let _probe_files = ProbeFiles(path.clone());
        let archive = crate::flight_archive::RecorderArchive::new(path);
        archive.set_enabled(true).expect("enable isolated baseline archive");
        let sources = HistorySources {
            disk: Some(crate::physical_disk::PhysicalDiskMonitor::start()),
            network: Some(crate::system_devices::DeviceMonitor::new()),
            hardware: Some(crate::hardware_sensors::HardwareMonitor::start()),
            nvidia: Some(crate::nvidia_nvml::NvidiaMonitor::start()),
            wddm: Some(crate::windows_gpu::WddmMonitor::start()),
        };
        let monitor = Monitor::start_with_archive(sources, Some(archive.clone()));

        let started = Instant::now();
        let deadline = started + Duration::from_secs(150);
        let health = loop {
            let health = monitor.recorder_health().expect("read live recorder health");
            if health.total_recorded >= 60 {
                break health;
            }
            assert!(
                Instant::now() < deadline,
                "live sampler did not publish 60 history frames within 150 seconds"
            );
            std::thread::sleep(Duration::from_millis(250));
        };

        // Disable cleanly to flush the final journal and close SQLite before
        // querying physical on-disk usage and the sealed block.
        archive.set_enabled(false).expect("flush and stop isolated archive");
        let status = archive.status().expect("read flushed archive status");
        assert!(status.frames >= 60, "archive must retain a full 60-frame block");
        assert!(status.chunks >= 1, "archive must seal an independently readable block");
        let archived = archive
            .range(
                status.oldest_at.expect("oldest archived timestamp"),
                status.newest_at.expect("newest archived timestamp"),
                360,
            )
            .expect("decode real Windows frames through the archive range path");
        assert!(archived.len() >= 60, "range query must return the captured trace");

        let live = monitor
            .history_since(0, 360)
            .expect("read the same frames from the native RAM baseline");
        let by_sequence: std::collections::HashMap<_, _> =
            live.iter().map(|frame| (frame.sequence, frame)).collect();
        for mut persisted in archived.iter().cloned() {
            let object = persisted
                .as_object_mut()
                .expect("archived frame remains a JSON object");
            object.remove("recordingSession");
            let sequence = persisted["sequence"]
                .as_u64()
                .expect("persisted sequence remains exact");
            let source = by_sequence
                .get(&sequence)
                .expect("each persisted frame is still in the baseline RAM ring");
            let source_json =
                serde_json::to_vec(source).expect("serialize source HistoryFrame");
            let expected: serde_json::Value =
                serde_json::from_slice(&source_json).expect("parse source HistoryFrame JSON");
            assert_eq!(
                persisted,
                expected,
                "archive round-trip must preserve the complete frame exactly"
            );
        }

        let span_ms = status
            .newest_at
            .unwrap()
            .saturating_sub(status.oldest_at.unwrap())
            .max(1) as u64;
        let mut intervals: Vec<u64> = live
            .windows(2)
            .map(|pair| pair[1].captured_mono_ms.saturating_sub(pair[0].captured_mono_ms))
            .filter(|interval| *interval > 0)
            .collect();
        intervals.sort_unstable();
        let percentile = |p: usize| -> u64 {
            intervals
                .get(intervals.len().saturating_sub(1).saturating_mul(p) / 100)
                .copied()
                .unwrap_or(0)
        };
        let generation_qualified_leaders = live
            .iter()
            .flat_map(|frame| frame.top_cpu.iter().chain(&frame.top_io).chain(&frame.top_memory))
            .filter(|process| process.creation_ticks.is_some())
            .count();
        let evidence_points: usize = live.iter().map(|frame| frame.evidence.len()).sum();
        eprintln!(
            "FLIGHT_RECORDER_BASELINE frames={} chunks={} span_ms={} payload_bytes={} sqlite_disk_bytes={} projected_disk_bytes_per_hour={} sampler_drops={} archive_drops={} tick_p50_ms={} tick_p95_ms={} tick_max_ms={} generation_qualified_leaders={} evidence_points={}",
            status.frames,
            status.chunks,
            span_ms,
            status.payload_bytes,
            status.disk_bytes,
            u128::from(status.disk_bytes).saturating_mul(3_600_000) / u128::from(span_ms),
            health.dropped_for_backpressure,
            status.dropped_for_backpressure,
            percentile(50),
            percentile(95),
            intervals.last().copied().unwrap_or(0),
            generation_qualified_leaders,
            evidence_points,
        );
    }
}

#[cfg(all(windows, test))]
mod pcodec_live_trace_tests {
    use super::*;
    use crate::monitor_history::HistorySources;
    use serde_json::Value;
    use std::collections::{BTreeMap, HashMap};
    use std::time::{Duration, Instant};

    fn without_session(mut frame: Value) -> Value {
        if let Some(object) = frame.as_object_mut() {
            object.remove("recordingSession");
        }
        frame
    }

    struct ProbeDirectory(std::path::PathBuf);
    impl Drop for ProbeDirectory {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Capture one real Windows trace through both the incumbent Zstd archive
    /// and the new Pcodec RAM blocks. Both writers consume the same immutable
    /// HistoryFrame instances from TASK's existing optional-history worker.
    /// This is ignored because it records 60 live samples (~55 seconds).
    #[test]
    #[ignore = "captures one real Windows trace through both native block paths"]
    fn native_pcodec_blocks_match_existing_archive_trace() {
        struct ProbeFiles(std::path::PathBuf);
        impl Drop for ProbeFiles {
            fn drop(&mut self) {
                let _ = std::fs::remove_file(&self.0);
                let _ = std::fs::remove_file(self.0.with_extension("sqlite-wal"));
                let _ = std::fs::remove_file(self.0.with_extension("sqlite-shm"));
            }
        }

        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("system clock after Unix epoch")
            .as_nanos();
        let temp = std::env::temp_dir();
        let old_path = temp.join(format!(
            "task-flight-recorder-pcodec-baseline-{}-{nonce}.sqlite",
            std::process::id()
        ));
        assert!(!old_path.exists(), "unique baseline path must be unused");
        let _old_files = ProbeFiles(old_path.clone());
        let old = crate::flight_archive::RecorderArchive::new(old_path);
        old.set_enabled(true).expect("enable isolated baseline archive");
        let pcodec_root = temp.join(format!(
            "task-flight-recorder-pcodec-{}-{nonce}",
            std::process::id()
        ));
        assert!(!pcodec_root.exists(), "unique Pcodec probe path must be unused");
        let _pcodec_files = ProbeDirectory(pcodec_root.clone());
        let pcodec = crate::flight_recorder::PcodecRecorder::new(pcodec_root);
        let mut pcodec_settings = pcodec.settings();
        pcodec_settings.disk_enabled = true;
        pcodec.set_settings(pcodec_settings).expect("enable isolated Pcodec disk spill");
        let sources = HistorySources {
            disk: Some(crate::physical_disk::PhysicalDiskMonitor::start()),
            network: Some(crate::system_devices::DeviceMonitor::new()),
            hardware: Some(crate::hardware_sensors::HardwareMonitor::start()),
            nvidia: Some(crate::nvidia_nvml::NvidiaMonitor::start()),
            wddm: Some(crate::windows_gpu::WddmMonitor::start()),
        };
        let monitor = Monitor::start_with_optional(
            sources,
            Some(old.clone()),
            Some(pcodec.clone()),
        );

        let started = Instant::now();
        let deadline = started + Duration::from_secs(150);
        // Poll the 32-frame ready tail throughout capture so this probe retains
        // the source projection as Values without changing the production path.
        let mut source_values = BTreeMap::<u64, Value>::new();
        let mut pcodec_ram_high_water = 0_u64;
        let mut pcodec_disk_high_water = 0_u64;
        let health = loop {
            for frame in monitor.history_since(0, 360).expect("read source frames from ready tail") {
                let value = serde_json::to_value(frame).expect("serialize native source frame");
                let sequence = value["sequence"].as_u64().expect("native sequence is exact");
                source_values.entry(sequence).or_insert(value);
            }
            let health = monitor.recorder_health().expect("read live recorder health");
            let codec = pcodec.status().expect("read Pcodec ring status");
            pcodec_ram_high_water = pcodec_ram_high_water.max(codec.ram_bytes);
            pcodec_disk_high_water = pcodec_disk_high_water.max(codec.disk_bytes);
            if health.total_recorded >= 60 && codec.ram_frames >= 60 && codec.disk_frames >= 60 {
                break health;
            }
            assert!(
                Instant::now() < deadline,
                "native sampler and Pcodec worker did not seal 60 frames within 150 seconds;                  history_drops={} pcodec_drops={} pcodec_error={:?}",
                health.dropped_for_backpressure,
                codec.dropped_for_backpressure,
                codec.last_error
            );
            std::thread::sleep(Duration::from_millis(250));
        };

        old.set_enabled(false).expect("flush isolated baseline archive");
        let old_status = old.status().expect("read flushed baseline status");
        let old_frames = old.range(
            old_status.oldest_at.expect("baseline has oldest timestamp"),
            old_status.newest_at.expect("baseline has newest timestamp"),
            360,
        ).expect("decode incumbent archive trace");
        assert!(old_frames.len() >= 60, "baseline must contain at least 60 frames");

        assert!(
            pcodec.shutdown_and_wait(Duration::from_secs(2)),
            "Pcodec worker must seal the accepted tail before clean exit"
        );
        let codec_status = pcodec.status().expect("read flushed Pcodec status");
        let pcodec_worker_cpu_ms = pcodec.test_worker_cpu_ms();
        pcodec_ram_high_water = pcodec_ram_high_water.max(codec_status.ram_bytes);
        pcodec_disk_high_water = pcodec_disk_high_water.max(codec_status.disk_bytes);
        let codec_frames = pcodec.query_range(
            codec_status.oldest_at.expect("Pcodec has oldest timestamp"),
            codec_status.newest_at.expect("Pcodec has newest timestamp"),
            360,
        ).expect("decode Pcodec RAM trace");
        assert!(codec_frames.frames.len() >= 60, "Pcodec must retain an independently readable 60-frame block");

        let old_by_sequence: HashMap<u64, Value> = old_frames.into_iter()
            .map(without_session)
            .map(|frame| (frame["sequence"].as_u64().expect("baseline sequence is exact"), frame))
            .collect();
        let mut compared = Vec::<Value>::new();
        for frame in &codec_frames.frames {
            let sequence = frame["sequence"].as_u64().expect("Pcodec sequence is exact");
            let Some(expected) = source_values.get(&sequence) else { continue };
            assert_eq!(*expected, without_session(frame.clone()),
                "Pcodec must preserve the complete typed native frame exactly at sequence {sequence}");
            let baseline = old_by_sequence.get(&sequence)
                .expect("both encoders consume the same HistoryFrame sequence");
            assert_eq!(baseline["capturedAt"], frame["capturedAt"],
                "the incumbent and Pcodec blocks must retain identical timestamps");
            compared.push(frame.clone());
        }
        assert!(compared.len() >= 60,
            "at least 60 exact sequence-matched native frames must compare");
        let legacy_exact_json_matches = compared.iter().filter(|frame| {
            let sequence = frame["sequence"].as_u64().expect("Pcodec sequence is exact");
            old_by_sequence.get(&sequence).is_some_and(|old|
                *old == without_session((*frame).clone()))
        }).count();

        let span_ms = compared.last().and_then(|frame| frame["capturedAt"].as_u64())
            .unwrap_or(0).saturating_sub(
                compared.first().and_then(|frame| frame["capturedAt"].as_u64()).unwrap_or(0)
            ).max(1);
        let worker_cpu_percent = pcodec_worker_cpu_ms as f64 * 100.0 / span_ms as f64;
        let mut intervals: Vec<u64> = compared.windows(2).filter_map(|pair| {
            let first = pair[0]["capturedMonoMs"].as_u64()?;
            let second = pair[1]["capturedMonoMs"].as_u64()?;
            (second > first).then_some(second - first)
        }).collect();
        intervals.sort_unstable();
        let percentile = |p: usize| -> u64 {
            intervals.get(intervals.len().saturating_sub(1).saturating_mul(p) / 100)
                .copied().unwrap_or(0)
        };
        let generation_qualified_leaders = compared.iter()
            .flat_map(|frame| ["topCpu", "topIo", "topMemory"]
                .into_iter()
                .flat_map(move |key| frame[key].as_array().into_iter().flatten()))
            .filter(|process| !process["creationTicks"].is_null())
            .count();
        let evidence_points = compared.iter()
            .map(|frame| frame["evidence"].as_array().map_or(0, Vec::len))
            .sum::<usize>();
        let block_sections = pcodec.test_block_sections();
        let pcodec_header_bytes = block_sections.iter().map(|(_, header, _)| header).sum::<usize>();
        let pcodec_numeric_bytes = block_sections.iter().map(|(_, _, payload)| payload).sum::<usize>();
        eprintln!(
            "FLIGHT_RECORDER_PCODEC_WINDOWS frames={} span_ms={} pcodec_ram_bytes={} pcodec_ram_high_water_bytes={} pcodec_header_bytes={} pcodec_numeric_bytes={} pcodec_blocks={} baseline_payload_bytes={} baseline_sqlite_disk_bytes={} pcodec_disk_bytes={} pcodec_disk_high_water_bytes={} pcodec_worker_cpu_ms={} pcodec_worker_cpu_percent={:.3} sampler_drops={} history_drops={} pcodec_drops={} legacy_full_frame_json_matches={} tick_p50_ms={} tick_p95_ms={} tick_max_ms={} generation_qualified_leaders={} evidence_points={}",
            compared.len(),
            span_ms,
            codec_status.ram_bytes,
            pcodec_ram_high_water,
            pcodec_header_bytes,
            pcodec_numeric_bytes,
            block_sections.len(),
            old_status.payload_bytes,
            old_status.disk_bytes,
            codec_status.disk_bytes,
            pcodec_disk_high_water,
            pcodec_worker_cpu_ms,
            worker_cpu_percent,
            monitor.recorder_health().expect("read final recorder health").dropped_for_backpressure,
            health.dropped_for_backpressure,
            codec_status.dropped_for_backpressure,
            legacy_exact_json_matches,
            percentile(50),
            percentile(95),
            intervals.last().copied().unwrap_or(0),
            generation_qualified_leaders,
            evidence_points
        );
    }
}
