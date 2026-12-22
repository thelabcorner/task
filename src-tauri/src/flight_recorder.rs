//! Flight Recorder's versioned Pcodec RAM and opt-in disk history.
//!
//! The sampler never calls this module. A bounded ingress feeds a background
//! encoder; sealed bytes are shared by the compressed RAM ring and disk spill.
use crate::monitor_history::{HistoryFrame, READY_TAIL_FRAMES};
use crate::pcodec_block::{self, BlockInfo, EncodedBlock, MAX_BLOCK_BYTES, MAX_FRAME_BYTES, TARGET_FRAMES};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BinaryHeap, HashMap, VecDeque};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Mutex, RwLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const INGRESS_DEPTH: usize = 4;
const DEFAULT_RAM_BUDGET: u64 = 64 * 1024 * 1024;
const MIN_RAM_BUDGET: u64 = 32 * 1024 * 1024;
const MAX_RAM_BUDGET: u64 = 512 * 1024 * 1024;
const DEFAULT_DISK_CAP: u64 = 512 * 1024 * 1024;
const MIN_DISK_CAP: u64 = 16 * 1024 * 1024;
const MAX_DISK_CAP: u64 = 64 * 1024 * 1024 * 1024;
const DEFAULT_RETENTION_HOURS: u32 = 24;
const MAX_RETENTION_HOURS: u32 = 24 * 30;
const MAX_QUERY_FRAMES: usize = 3600;
const MAX_QUERY_BLOCKS: usize = 128;
const MAX_QUERY_BLOCK_BYTES: usize = 4 * 1024 * 1024;
const MAX_QUERY_BYTES: usize = 8 * 1024 * 1024;
const MAX_STAGING_BYTES: usize = 3 * 1024 * 1024;
const MAX_BLOCK_AGE: Duration = Duration::from_secs(60);
const SQLITE_WRITE_OVERHEAD: u64 = 16 * 1024;
const FIXED_RAM_RESERVE: u64 = MAX_QUERY_BYTES as u64
    + MAX_STAGING_BYTES as u64
    + MAX_QUERY_BLOCK_BYTES as u64
    + MAX_FRAME_BYTES as u64 * INGRESS_DEPTH as u64
    + MAX_FRAME_BYTES as u64 * READY_TAIL_FRAMES as u64
    + MAX_BLOCK_BYTES as u64;

fn compressed_ram_budget(total_budget: u64) -> u64 {
    total_budget.saturating_sub(FIXED_RAM_RESERVE)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecorderSettings {
    /// Disk is opt-in. Turning it off stops new writes and retains existing data.
    pub disk_enabled: bool,
    /// Requested maximum; actual coverage can be shorter when the byte cap binds.
    pub retention_hours: u32,
    pub disk_cap_bytes: u64,
    pub ram_budget_bytes: u64,
}
impl Default for RecorderSettings {
    fn default() -> Self {
        Self {
            disk_enabled: false,
            retention_hours: DEFAULT_RETENTION_HOURS,
            disk_cap_bytes: DEFAULT_DISK_CAP,
            ram_budget_bytes: DEFAULT_RAM_BUDGET,
        }
    }
}
impl RecorderSettings {
    pub fn validate(&self) -> Result<(), String> {
        if !(1..=MAX_RETENTION_HOURS).contains(&self.retention_hours) {
            return Err("Disk retention must be between 1 hour and 30 days.".into());
        }
        if !(MIN_DISK_CAP..=MAX_DISK_CAP).contains(&self.disk_cap_bytes) {
            return Err("Disk cap must be between 16 MiB and 64 GiB.".into());
        }
        if !(MIN_RAM_BUDGET..=MAX_RAM_BUDGET).contains(&self.ram_budget_bytes) {
            return Err("RAM budget must be between 32 MiB and 512 MiB.".into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecorderGap {
    pub recording_session: String,
    pub start_at: u64,
    pub end_at: u64,
    pub reason: String,
    pub missing_frames: Option<u64>,
}

/// One projected archive row for `query_graph_rows`.
pub struct GraphRow {
    pub epoch: String,
    pub sequence: u64,
    pub captured_at: u64,
    pub value: Value,
}

/// Projected archive rows plus the honestly covered time span.
pub struct GraphRows {
    pub rows: Vec<GraphRow>,
    pub gaps: Vec<RecorderGap>,
    pub covered_from: u64,
    pub covered_to: u64,
    pub truncated: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecorderTimeline {
    pub frames: Vec<Value>,
    pub gaps: Vec<RecorderGap>,
    pub oldest_at: Option<u64>,
    pub newest_at: Option<u64>,
    pub truncated: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcodecRecorderStatus {
    pub disk_enabled: bool,
    pub retention_hours: u32,
    pub disk_cap_bytes: u64,
    pub ram_budget_bytes: u64,
    pub ram_bytes: u64,
    pub ram_frames: u64,
    pub ram_blocks: usize,
    pub disk_bytes: u64,
    pub disk_frames: u64,
    pub disk_blocks: u64,
    pub oldest_at: Option<u64>,
    pub newest_at: Option<u64>,
    pub dropped_for_backpressure: u64,
    pub pending_frames: usize,
    pub last_error: Option<String>,
}

#[derive(Clone)]
pub struct PcodecRecorder {
    tx: SyncSender<InputFrame>,
    ram: Arc<Mutex<RamRing>>,
    settings: Arc<RwLock<RecorderSettings>>,
    settings_transition: Arc<Mutex<()>>,
    disk_write_gate: Arc<Mutex<()>>,
    dropped: Arc<AtomicU64>,
    stopped: Arc<AtomicBool>,
    worker_done: Arc<AtomicBool>,
    #[cfg(test)]
    worker_cpu_100ns: Arc<AtomicU64>,
    queued_bytes: Arc<AtomicU64>,
    pending_bytes: Arc<AtomicU64>,
    pending_frames: Arc<AtomicU64>,
    last_error: Arc<Mutex<Option<String>>>,
    database_path: Arc<PathBuf>,
    settings_path: Arc<PathBuf>,
    epoch: Arc<str>,
}

struct InputFrame {
    frame: Arc<HistoryFrame>,
    encoded_len: usize,
}

/// All-or-nothing admission for each native sensor generation. When exceptionally
/// verbose providers exceed the bounded frame format, retain the original
/// process evidence instead of making the entire black-box timeline disappear.
fn bounded_history_frame(frame: Arc<HistoryFrame>)
    -> Result<(Arc<HistoryFrame>, usize, usize), String>
{
    let length = json_byte_len(frame.as_ref())
        .map_err(|error| format!("History frame could not be serialized: {error}"))?;
    if length <= MAX_FRAME_BYTES {
        return Ok((frame, length, 0));
    }
    if frame.hardware_snapshots.is_empty() {
        return Err("A process history frame exceeded the Pcodec frame limit.".into());
    }
    let mut reduced = frame.as_ref().clone();
    let mut omitted = 0;
    // Each source generation is atomic; never retain an arbitrary subset
    // of sensors and falsely label a partial generation as complete.
    while !reduced.hardware_snapshots.is_empty() {
        reduced.hardware_snapshots.remove(0);
        omitted += 1;
        let length = json_byte_len(&reduced)
            .map_err(|error| format!("History frame could not be serialized: {error}"))?;
        if length <= MAX_FRAME_BYTES {
            return Ok((Arc::new(reduced), length, omitted));
        }
    }
    Err("A process history frame exceeded the Pcodec limit even after omitting hardware.".into())
}
#[derive(Clone)]
struct RamRing {
    blocks: VecDeque<EncodedBlock>,
    bytes: u64,
    budget: u64,
}
impl RamRing {
    fn new(budget: u64) -> Self {
        Self { blocks: VecDeque::new(), bytes: 0, budget }
    }
    fn resize(&mut self, budget: u64) {
        self.budget = budget;
        while self.bytes > self.budget {
            if let Some(block) = self.blocks.pop_front() {
                self.bytes = self.bytes.saturating_sub(block.bytes.len() as u64);
            } else {
                self.bytes = 0;
            }
        }
    }
    fn push(&mut self, block: EncodedBlock) -> bool {
        let bytes = block.bytes.len() as u64;
        if bytes > self.budget {
            return false;
        }
        while self.bytes.saturating_add(bytes) > self.budget {
            let Some(oldest) = self.blocks.pop_front() else { break };
            self.bytes = self.bytes.saturating_sub(oldest.bytes.len() as u64);
        }
        self.bytes = self.bytes.saturating_add(bytes);
        self.blocks.push_back(block);
        true
    }
}

impl PcodecRecorder {
    pub fn new(app_data_dir: PathBuf) -> Self {
        let database_path = app_data_dir.join("flight-recorder-pcodec.sqlite");
        let settings_path = app_data_dir.join("flight-recorder-pcodec-settings.json");
        let loaded = load_settings(&settings_path);
        let (settings, load_error) = match loaded {
            Ok(settings) => (settings, None),
            Err(error) => (RecorderSettings::default(), Some(error)),
        };
        let initial_ram_budget = compressed_ram_budget(settings.ram_budget_bytes);
        let settings = Arc::new(RwLock::new(settings.clone()));
        let settings_transition = Arc::new(Mutex::new(()));
        let disk_write_gate = Arc::new(Mutex::new(()));
        let ram = Arc::new(Mutex::new(RamRing::new(initial_ram_budget)));
        let dropped = Arc::new(AtomicU64::new(0));
        let stopped = Arc::new(AtomicBool::new(false));
        let worker_done = Arc::new(AtomicBool::new(false));
        #[cfg(test)]
        let worker_cpu_100ns = Arc::new(AtomicU64::new(0));
        let queued_bytes = Arc::new(AtomicU64::new(0));
        let pending_bytes = Arc::new(AtomicU64::new(0));
        let pending_frames = Arc::new(AtomicU64::new(0));
        let last_error = Arc::new(Mutex::new(load_error));
        let epoch = make_epoch();
        let (tx, rx) = sync_channel(INGRESS_DEPTH);

        let worker_ram = Arc::clone(&ram);
        let worker_settings = Arc::clone(&settings);
        let worker_disk_write_gate = Arc::clone(&disk_write_gate);
        let worker_dropped = Arc::clone(&dropped);
        let worker_stopped = Arc::clone(&stopped);
        let worker_done_signal = Arc::clone(&worker_done);
        #[cfg(test)]
        let worker_cpu_thread = Arc::clone(&worker_cpu_100ns);
        let worker_queued_bytes = Arc::clone(&queued_bytes);
        let worker_pending_bytes = Arc::clone(&pending_bytes);
        let worker_pending = Arc::clone(&pending_frames);
        let worker_error = Arc::clone(&last_error);
        let worker_db = database_path.clone();
        let worker_epoch = epoch.clone();
        thread::Builder::new()
            .name("task-pcodec-recorder".into())
            .spawn(move || {
                #[cfg(test)]
                let cpu_start = current_thread_cpu_100ns();
                worker_loop(
                    rx,
                    worker_ram,
                    worker_settings,
                    worker_disk_write_gate,
                    worker_dropped,
                    worker_stopped,
                    worker_queued_bytes,
                    worker_pending_bytes,
                    worker_pending,
                    worker_error,
                    worker_db,
                    worker_epoch,
                );
                #[cfg(test)]
                if let Some(start) = cpu_start {
                    let end = current_thread_cpu_100ns().unwrap_or(start);
                    worker_cpu_thread.store(end.saturating_sub(start), Ordering::Release);
                }
                worker_done_signal.store(true, Ordering::Release);
            })
            .expect("unable to start Pcodec recorder worker");

        Self {
            tx,
            ram,
            settings,
            settings_transition,
            disk_write_gate,
            dropped,
            stopped,
            worker_done,
            #[cfg(test)]
            worker_cpu_100ns,
            queued_bytes,
            pending_bytes,
            pending_frames,
            last_error,
            database_path: Arc::new(database_path),
            settings_path: Arc::new(settings_path),
            epoch,
        }
    }

    pub fn epoch(&self) -> &str {
        &self.epoch
    }

    #[cfg(test)]
    pub(crate) fn test_worker_cpu_ms(&self) -> u64 {
        self.worker_cpu_100ns.load(Ordering::Acquire) / 10_000
    }

    #[cfg(test)]
    pub(crate) fn test_block_sections(&self) -> Vec<(usize, usize, usize)> {
        self.ram.lock().map(|ram| ram.blocks.iter().filter_map(|block| {
            let bytes = block.bytes.as_ref();
            if bytes.len() < 16 { return None; }
            let header_field = u32::from_le_bytes(bytes[8..12].try_into().ok()?);
            let header = (header_field & 0x7fff_ffff) as usize;
            let payload = u32::from_le_bytes(bytes[12..16].try_into().ok()?) as usize;
            Some((bytes.len(), header, payload))
        }).collect()).unwrap_or_default()
    }

    /// Ask the background worker to seal its bounded tail and stop accepting
    /// new frames. The request is atomic and never blocks the sampler or UI.
    pub fn shutdown(&self) {
        self.stopped.store(true, Ordering::Release);
    }

    /// Clean-exit handoff with a strict wait bound. The worker keeps the
    /// sampler and UI independent and reports an incomplete flush on timeout.
    pub fn shutdown_and_wait(&self, timeout: Duration) -> bool {
        self.shutdown();
        let deadline = Instant::now() + timeout;
        while !self.worker_done.load(Ordering::Acquire) {
            if Instant::now() >= deadline {
                set_error(
                    &self.last_error,
                    Some("Pcodec shutdown wait expired; the uncommitted tail may be lost.".into()),
                );
                return false;
            }
            thread::sleep(Duration::from_millis(5));
        }
        true
    }

    /// Called only by the optional-history worker. Size validation and channel
    /// admission are bounded; this never waits for compression or disk I/O.
    pub fn record(&self, frame: Arc<HistoryFrame>) {
        if self.stopped.load(Ordering::Acquire) {
            return;
        }
        // Optional sensor metadata can be unusually large on machines with
        // hundreds of verbose WMI identifiers. Do not sacrifice the primary
        // process black-box frame when this optional payload exceeds its cap.
        let (frame, encoded_len, omitted_hardware) = match bounded_history_frame(frame) {
            Ok(result) => result,
            Err(error) => {
                self.dropped.fetch_add(1, Ordering::Relaxed);
                set_error(&self.last_error, Some(error));
                return;
            }
        };
        if omitted_hardware > 0 {
            set_error(&self.last_error, Some(format!(
                "{omitted_hardware} oversized hardware source generation(s) omitted from Pcodec; process history retained."
            )));
        }
        if self.stopped.load(Ordering::Acquire) {
            return;
        }
        self.queued_bytes.fetch_add(encoded_len as u64, Ordering::AcqRel);
        if self.stopped.load(Ordering::Acquire) {
            self.queued_bytes.fetch_sub(encoded_len as u64, Ordering::AcqRel);
            return;
        }
        match self.tx.try_send(InputFrame { frame, encoded_len }) {
            Ok(()) => {}
            Err(TrySendError::Full(_)) => {
                self.queued_bytes.fetch_sub(encoded_len as u64, Ordering::AcqRel);
                self.dropped.fetch_add(1, Ordering::Relaxed);
            }
            Err(TrySendError::Disconnected(_)) => {
                self.queued_bytes.fetch_sub(encoded_len as u64, Ordering::AcqRel);
                self.dropped.fetch_add(1, Ordering::Relaxed);
                set_error(&self.last_error, Some("Pcodec recorder worker disconnected.".into()));
            }
        }
    }

    pub fn settings(&self) -> RecorderSettings {
        self.settings.read().map(|settings| settings.clone()).unwrap_or_default()
    }

    /// Applying settings and any disk work runs on a blocking worker from the
    /// Tauri command. Existing disk rows are never removed when recording stops.
    pub fn set_settings(&self, settings: RecorderSettings) -> Result<PcodecRecorderStatus, String> {
        settings.validate()?;
        let _transition = self.settings_transition.lock()
            .map_err(|_| "Recorder settings transition temporarily unavailable".to_string())?;

        // Spill a stable RAM snapshot before any resize. New blocks can continue
        // arriving through the bounded worker while this first pass writes.
        let mut spilled_through_sequence = None::<u64>;
        if settings.disk_enabled {
            let blocks = self.ram.lock()
                .map_err(|_| "RAM history temporarily unavailable".to_string())?
                .blocks
                .iter()
                .cloned()
                .collect::<Vec<_>>();
            if !blocks.is_empty() {
                let result = (|| {
                    let connection = open_database(&self.database_path)?;
                    for block in &blocks {
                        write_disk_block(&connection, &self.database_path, block, &settings)?;
                        spilled_through_sequence = Some(spilled_through_sequence.map_or(block.info.last_sequence, |last| last.max(block.info.last_sequence)));
                    }
                    prune_disk(&connection, &self.database_path, &settings, unix_ms())?;
                    Ok::<(), String>(())
                })();
                if let Err(error) = result {
                    set_error(&self.last_error, Some(error.clone()));
                    return Err(error);
                }
            }
        }

        // A sealed block enters RAM before the worker checks disk settings. The
        // writer gate prevents stale settings from reaching disk after disable.
        let _write_gate = self.disk_write_gate.lock()
            .map_err(|_| "Recorder disk writer temporarily unavailable".to_string())?;
        if settings.disk_enabled && self.database_path.is_file() {
            let result = (|| {
                let connection = open_database(&self.database_path)?;
                prune_disk(&connection, &self.database_path, &settings, unix_ms())?;
                Ok::<(), String>(())
            })();
            if let Err(error) = result {
                set_error(&self.last_error, Some(error.clone()));
                return Err(error);
            }
        }

        // Catch blocks sealed while the first snapshot was spilling. Clone and
        // write outside the RAM mutex, then repeat until the final locked check
        // can commit the settings and resize without evicting an unspilled block.
        loop {
            let mut ram = self.ram.lock()
                .map_err(|_| "RAM history temporarily unavailable".to_string())?;
            let late_blocks = if settings.disk_enabled {
                ram.blocks.iter()
                    .filter(|block| spilled_through_sequence.map_or(true, |last| block.info.last_sequence > last))
                    .cloned()
                    .collect::<Vec<_>>()
            } else {
                Vec::new()
            };

            if late_blocks.is_empty() {
                save_settings(&self.settings_path, &settings)?;
                {
                    let mut current = self.settings.write()
                        .map_err(|_| "Recorder settings temporarily unavailable".to_string())?;
                    *current = settings.clone();
                }
                ram.resize(compressed_ram_budget(settings.ram_budget_bytes));
                break;
            }
            drop(ram);

            let result = (|| {
                let connection = open_database(&self.database_path)?;
                for block in &late_blocks {
                    write_disk_block(&connection, &self.database_path, block, &settings)?;
                    spilled_through_sequence = Some(
                        spilled_through_sequence.map_or(block.info.last_sequence, |last| last.max(block.info.last_sequence))
                    );
                }
                prune_disk(&connection, &self.database_path, &settings, unix_ms())?;
                Ok::<(), String>(())
            })();
            if let Err(error) = result {
                set_error(&self.last_error, Some(error.clone()));
                return Err(error);
            }
        }
        drop(_write_gate);
        self.status()
    }

    pub fn clear_disk_history(&self) -> Result<PcodecRecorderStatus, String> {
        let _write_gate = self.disk_write_gate.lock()
            .map_err(|_| "Recorder disk writer temporarily unavailable".to_string())?;
        if !self.database_path.exists() {
            set_error(&self.last_error, None);
            return self.status();
        }
        let connection = open_database(&self.database_path)?;
        connection.execute("DELETE FROM pcodec_blocks", [])
            .map_err(|error| format!("Could not clear Pcodec history: {error}"))?;
        checkpoint_database(&connection)?;
        set_error(&self.last_error, None);
        self.status()
    }

    pub fn status(&self) -> Result<PcodecRecorderStatus, String> {
        let settings = self.settings();
        let (sealed_ram_bytes, ram_frames, ram_blocks, ram_oldest, ram_newest) = {
            let ram = self.ram.lock().map_err(|_| "RAM history temporarily unavailable".to_string())?;
            let mut frames = 0_u64;
            for block in &ram.blocks {
                frames = frames.saturating_add(u64::from(block.info.row_count));
            }
            (
                ram.bytes,
                frames,
                ram.blocks.len(),
                ram.blocks.iter().map(|block| block.info.min_at).min(),
                ram.blocks.iter().map(|block| block.info.max_at).max(),
            )
        };
        let ram_bytes = sealed_ram_bytes
            .saturating_add(self.queued_bytes.load(Ordering::Acquire))
            .saturating_add(self.pending_bytes.load(Ordering::Acquire));
        let (disk_bytes, disk_frames, disk_blocks, disk_oldest, disk_newest) =
            disk_status(&self.database_path).unwrap_or_else(|error| {
                set_error(&self.last_error, Some(error));
                (0, 0, 0, None, None)
            });
        let error = self.last_error.lock().ok().and_then(|value| value.clone());
        let oldest_at = [ram_oldest, disk_oldest].into_iter().flatten().min();
        let newest_at = [ram_newest, disk_newest].into_iter().flatten().max();
        Ok(PcodecRecorderStatus {
            disk_enabled: settings.disk_enabled,
            retention_hours: settings.retention_hours,
            disk_cap_bytes: settings.disk_cap_bytes,
            ram_budget_bytes: settings.ram_budget_bytes,
            ram_bytes,
            ram_frames,
            ram_blocks,
            disk_bytes,
            disk_frames,
            disk_blocks,
            oldest_at,
            newest_at,
            dropped_for_backpressure: self.dropped.load(Ordering::Relaxed),
            pending_frames: self.pending_frames.load(Ordering::Relaxed) as usize,
            last_error: error,
        })
    }

    pub fn frames_since(&self, sequence: u64, limit: usize) -> Result<Vec<Value>, String> {
        let limit = limit.clamp(1, 360);
        let (mut blocks, _ram_limited) = self.ram_blocks_for_sequence(sequence)?;
        match read_disk_blocks_since(
            &self.database_path,
            &self.epoch,
            sequence,
            MAX_QUERY_BLOCKS,
            MAX_QUERY_BLOCK_BYTES,
        ) {
            Ok((disk, _limited)) => blocks.extend(disk),
            Err(error) => set_error(&self.last_error, Some(error)),
        }
        let blocks = dedupe_blocks(blocks);
        // A validated block decodes in strictly increasing sequence order.
        // When the selected block intervals are disjoint and ordered, stop
        // as soon as the caller's page is full; overlapping indexes retain
        // the conservative decode/sort path.
        let ordered = blocks.iter().all(|block| block.info.epoch.as_str() == self.epoch.as_ref())
            && blocks.windows(2).all(|pair| pair[0].info.last_sequence < pair[1].info.first_sequence);
        let mut frames = Vec::with_capacity(limit);
        let mut used_bytes = 0_usize;
        for block in blocks {
            let decoded = match pcodec_block::decode(&block.bytes) {
                Ok(decoded) if decoded.info == block.info => decoded,
                Ok(_) => {
                    set_error(&self.last_error, Some("Stored Pcodec block index does not match its header.".into()));
                    continue;
                }
                Err(error) => {
                    set_error(&self.last_error, Some(error));
                    continue;
                }
            };
            for mut frame in decoded.frames {
                if frame.get("sequence").and_then(Value::as_u64).is_some_and(|value| value > sequence) {
                    insert_session(&mut frame, &block.info.epoch);
                    used_bytes = used_bytes.saturating_add(frame_size(&frame));
                    if used_bytes > MAX_QUERY_BYTES {
                        return Ok(frames);
                    }
                    frames.push(frame);
                    if ordered && frames.len() == limit {
                        return Ok(frames);
                    }
                }
            }
        }
        frames.sort_by_key(|frame| frame.get("sequence").and_then(Value::as_u64).unwrap_or(0));
        if frames.len() > limit {
            frames.truncate(limit);
        }
        Ok(frames)
    }

    pub fn query_range(&self, start_at: u64, end_at: u64, limit: usize) -> Result<RecorderTimeline, String> {
        if start_at > end_at {
            return Err("Recorder range start must be before its end.".into());
        }
        let limit = limit.clamp(1, MAX_QUERY_FRAMES);
        let (mut blocks, ram_query_limited) = self.ram_blocks_for_time(start_at, end_at)?;
        let (disk_blocks, disk_query_limited) = match read_disk_blocks_for_time(
            &self.database_path,
            start_at,
            end_at,
            MAX_QUERY_BLOCKS,
            MAX_QUERY_BLOCK_BYTES,
        ) {
            Ok((disk, limited)) => (disk, limited),
            Err(error) => {
                set_error(&self.last_error, Some(error));
                (Vec::new(), true)
            }
        };
        blocks.extend(disk_blocks);
        let blocks = dedupe_blocks(blocks);
        let mut frames_by_key = BTreeMap::<(String, u64), Value>::new();
        let mut gaps = Vec::new();
        let mut used_bytes = 0_usize;
        let mut truncated = disk_query_limited || ram_query_limited;
        let mut output_limit_reached = false;
        for block in blocks {
            let decoded = match pcodec_block::decode(&block.bytes) {
                Ok(decoded) if decoded.info == block.info => decoded,
                Ok(_) => {
                    gaps.push(RecorderGap {
                        recording_session: block.info.epoch.clone(),
                        start_at: block.info.min_at,
                        end_at: block.info.max_at,
                        reason: "blockIndexMismatch".into(),
                        missing_frames: Some(u64::from(block.info.row_count)),
                    });
                    continue;
                }
                Err(_) => {
                    gaps.push(RecorderGap {
                        recording_session: block.info.epoch.clone(),
                        start_at: block.info.min_at,
                        end_at: block.info.max_at,
                        reason: "corruptBlock".into(),
                        missing_frames: Some(u64::from(block.info.row_count)),
                    });
                    continue;
                }
            };
            for mut frame in decoded.frames {
                let Some(at) = frame.get("capturedAt").and_then(Value::as_u64) else { continue };
                if at < start_at || at > end_at {
                    continue;
                }
                let sequence = frame.get("sequence").and_then(Value::as_u64).unwrap_or(0);
                insert_session(&mut frame, &block.info.epoch);
                used_bytes = used_bytes.saturating_add(frame_size(&frame));
                if used_bytes > MAX_QUERY_BYTES {
                    truncated = true;
                    output_limit_reached = true;
                    break;
                }
                frames_by_key.entry((block.info.epoch.clone(), sequence)).or_insert(frame);
            }
            if output_limit_reached {
                break;
            }
        }
        let mut frames = frames_by_key.into_values().collect::<Vec<_>>();
        frames.sort_by(|left, right| {
            let left_key = (
                left.get("capturedAt").and_then(Value::as_u64).unwrap_or(0),
                left.get("recordingSession").and_then(Value::as_str).unwrap_or(""),
                left.get("sequence").and_then(Value::as_u64).unwrap_or(0),
            );
            let right_key = (
                right.get("capturedAt").and_then(Value::as_u64).unwrap_or(0),
                right.get("recordingSession").and_then(Value::as_str).unwrap_or(""),
                right.get("sequence").and_then(Value::as_u64).unwrap_or(0),
            );
            left_key.cmp(&right_key)
        });
        if frames.len() > limit {
            let center = start_at.saturating_add(end_at.saturating_sub(start_at) / 2);
            let nearest_to_center = frames.iter().enumerate()
                .min_by_key(|(_, frame)| {
                    frame.get("capturedAt").and_then(Value::as_u64).unwrap_or(0).abs_diff(center)
                })
                .map(|(index, _)| index)
                .unwrap_or(0);
            let keep_from = nearest_to_center.saturating_sub(limit / 2).min(frames.len() - limit);
            frames.drain(..keep_from);
            frames.truncate(limit);
            truncated = true;
        }
        if let (Some(first_at), Some(last_at)) = (
            frames.first().and_then(|frame| frame.get("capturedAt")).and_then(Value::as_u64),
            frames.last().and_then(|frame| frame.get("capturedAt")).and_then(Value::as_u64),
        ) {
            gaps.retain(|gap| gap.end_at >= first_at && gap.start_at <= last_at);
        }
        gaps.extend(sequence_gaps(&frames));
        let oldest_at = frames.first().and_then(|frame| frame.get("capturedAt")).and_then(Value::as_u64);
        let newest_at = frames.last().and_then(|frame| frame.get("capturedAt")).and_then(Value::as_u64);
        Ok(RecorderTimeline { frames, gaps, oldest_at, newest_at, truncated })
    }

    /// Graph-only range read (Performance/Hardware time navigation).
    ///
    /// Unlike `query_range`, every decoded frame is projected *before* any
    /// byte accounting, so a window is not cut to a few hundred rows merely
    /// because frames also carry process leaderboards or 600-sensor hardware
    /// generations. Blocks are visited newest-first: when a cap is reached
    /// the result is still one contiguous span ending at `end_at`, and
    /// `covered_from` says honestly where that span begins.
    pub fn query_graph_rows(
        &self,
        start_at: u64,
        end_at: u64,
        max_rows: usize,
        max_bytes: usize,
        mut project: impl FnMut(&Value) -> Option<(Value, usize)>,
    ) -> Result<GraphRows, String> {
        if start_at > end_at {
            return Err("Graph range start must be before its end.".into());
        }
        let (mut blocks, ram_limited) = self.ram_blocks_for_time(start_at, end_at)?;
        let (disk_blocks, disk_limited) = match read_disk_blocks_for_time(
            &self.database_path, start_at, end_at, MAX_QUERY_BLOCKS, MAX_QUERY_BLOCK_BYTES,
        ) {
            Ok(result) => result,
            Err(error) => {
                set_error(&self.last_error, Some(error));
                (Vec::new(), true)
            }
        };
        blocks.extend(disk_blocks);
        let mut blocks = dedupe_blocks(blocks);
        blocks.sort_by(|a, b| b.info.max_at.cmp(&a.info.max_at));
        let selection_limited = ram_limited || disk_limited;
        // A nearest-to-centre block selection that hit its cap may have
        // skipped blocks at either edge; only the selected span is covered.
        let (mut covered_from, covered_to) = if selection_limited {
            (
                blocks.iter().map(|b| b.info.min_at).min().unwrap_or(end_at).max(start_at),
                blocks.iter().map(|b| b.info.max_at).max().unwrap_or(start_at).min(end_at),
            )
        } else {
            (start_at, end_at)
        };
        let mut rows = BTreeMap::<(String, u64), (u64, Value)>::new();
        let mut gaps = Vec::new();
        let mut used_bytes = 0_usize;
        let mut truncated = selection_limited;
        for block in blocks {
            let decoded = match pcodec_block::decode(&block.bytes) {
                Ok(decoded) if decoded.info == block.info => decoded,
                Ok(_) | Err(_) => {
                    gaps.push(RecorderGap {
                        recording_session: block.info.epoch.clone(),
                        start_at: block.info.min_at.max(start_at),
                        end_at: block.info.max_at.min(end_at),
                        reason: "corruptBlock".into(),
                        missing_frames: Some(u64::from(block.info.row_count)),
                    });
                    continue;
                }
            };
            let mut pending = Vec::with_capacity(decoded.frames.len());
            let mut pending_bytes = 0_usize;
            for frame in &decoded.frames {
                let Some(at) = frame.get("capturedAt").and_then(Value::as_u64) else { continue };
                if at < start_at || at > end_at {
                    continue;
                }
                let sequence = frame.get("sequence").and_then(Value::as_u64).unwrap_or(0);
                let Some((mut projected, bytes)) = project(frame) else { continue };
                insert_session(&mut projected, &block.info.epoch);
                pending_bytes = pending_bytes.saturating_add(bytes);
                pending.push(((block.info.epoch.clone(), sequence), (at, projected)));
            }
            if rows.len().saturating_add(pending.len()) > max_rows
                || used_bytes.saturating_add(pending_bytes) > max_bytes
            {
                // Whole blocks only: the accepted rows stay one contiguous,
                // newest-first span rather than a sample with holes.
                truncated = true;
                covered_from = covered_from.max(block.info.max_at.saturating_add(1)).min(end_at);
                break;
            }
            used_bytes = used_bytes.saturating_add(pending_bytes);
            for (key, row) in pending {
                rows.entry(key).or_insert(row);
            }
        }
        let mut rows = rows.into_iter()
            .map(|((epoch, sequence), (at, value))| GraphRow { epoch, sequence, captured_at: at, value })
            .collect::<Vec<_>>();
        rows.sort_by(|a, b| (a.captured_at, &a.epoch, a.sequence).cmp(&(b.captured_at, &b.epoch, b.sequence)));
        gaps.retain(|gap| gap.end_at >= covered_from && gap.start_at <= covered_to);
        Ok(GraphRows { rows, gaps, covered_from, covered_to, truncated })
    }

    fn ram_blocks_for_sequence(&self, sequence: u64) -> Result<(Vec<StoredBlock>, bool), String> {
        let ram = self.ram.lock().map_err(|_| "RAM history temporarily unavailable".to_string())?;
        Ok(select_ram_blocks_after_sequence(&ram, self.epoch.as_ref(), sequence))
    }

    fn ram_blocks_for_time(&self, start_at: u64, end_at: u64) -> Result<(Vec<StoredBlock>, bool), String> {
        let ram = self.ram.lock().map_err(|_| "RAM history temporarily unavailable".to_string())?;
        Ok(select_ram_blocks_for_time(&ram, start_at, end_at))
    }
}


fn select_ram_blocks_after_sequence(
    ram: &RamRing,
    epoch: &str,
    sequence: u64,
) -> (Vec<StoredBlock>, bool) {
    let mut blocks = Vec::with_capacity(MAX_QUERY_BLOCKS);
    let mut used_bytes = 0_usize;
    let mut limited = false;
    for block in ram.blocks.iter()
        .filter(|block| block.info.epoch == epoch && block.info.last_sequence > sequence)
    {
        if blocks.len() >= MAX_QUERY_BLOCKS
            || used_bytes.saturating_add(block.bytes.len()) > MAX_QUERY_BLOCK_BYTES
        {
            limited = true;
            break;
        }
        used_bytes = used_bytes.saturating_add(block.bytes.len());
        blocks.push(StoredBlock::from(block));
    }
    (blocks, limited)
}

/// Select RAM blocks nearest the visible time window without materializing an
/// unbounded payload list. Only indexes are held in the bounded ranking heap.
fn select_ram_blocks_for_time(ram: &RamRing, start_at: u64, end_at: u64) -> (Vec<StoredBlock>, bool) {
    let center = start_at.saturating_add(end_at.saturating_sub(start_at) / 2);
    let mut nearest = BinaryHeap::<(u64, u64, u64, usize)>::with_capacity(MAX_QUERY_BLOCKS + 1);
    let mut matching = 0_usize;
    for (index, block) in ram.blocks.iter().enumerate()
        .filter(|(_, block)| block.info.max_at >= start_at && block.info.min_at <= end_at)
    {
        matching = matching.saturating_add(1);
        let distance = if center < block.info.min_at {
            block.info.min_at - center
        } else if center > block.info.max_at {
            center - block.info.max_at
        } else {
            0
        };
        let candidate = (distance, block.info.min_at, block.info.first_sequence, index);
        if nearest.len() < MAX_QUERY_BLOCKS {
            nearest.push(candidate);
        } else if nearest.peek().is_some_and(|worst| candidate < *worst) {
            nearest.pop();
            nearest.push(candidate);
        }
    }

    let mut limited = matching > nearest.len();
    let mut selected = Vec::with_capacity(nearest.len());
    let mut used_bytes = 0_usize;
    for (_, _, _, index) in nearest.into_sorted_vec() {
        let block = &ram.blocks[index];
        let bytes = block.bytes.len();
        if used_bytes.saturating_add(bytes) > MAX_QUERY_BLOCK_BYTES {
            limited = true;
            continue;
        }
        used_bytes = used_bytes.saturating_add(bytes);
        selected.push(StoredBlock::from(block));
    }
    (selected, limited)
}

#[derive(Clone)]
struct StoredBlock {
    info: BlockInfo,
    bytes: Arc<[u8]>,
}
impl From<&EncodedBlock> for StoredBlock {
    fn from(block: &EncodedBlock) -> Self {
        Self { info: block.info.clone(), bytes: Arc::clone(&block.bytes) }
    }
}
fn dedupe_blocks(blocks: Vec<StoredBlock>) -> Vec<StoredBlock> {
    let mut map = BTreeMap::<(String, u64), StoredBlock>::new();
    for block in blocks {
        map.entry((block.info.epoch.clone(), block.info.first_sequence)).or_insert(block);
    }
    map.into_values().collect()
}

fn worker_loop(
    rx: Receiver<InputFrame>,
    ram: Arc<Mutex<RamRing>>,
    settings: Arc<RwLock<RecorderSettings>>,
    disk_write_gate: Arc<Mutex<()>>,
    dropped: Arc<AtomicU64>,
    stopped: Arc<AtomicBool>,
    queued_bytes: Arc<AtomicU64>,
    pending_bytes_counter: Arc<AtomicU64>,
    pending_frames: Arc<AtomicU64>,
    last_error: Arc<Mutex<Option<String>>>,
    database_path: PathBuf,
    epoch: Arc<str>,
) {
    let initial_settings = settings.read().map(|settings| settings.clone()).unwrap_or_default();
    if initial_settings.disk_enabled {
        let startup = (|| {
            let connection = open_database(&database_path)?;
            prune_disk(&connection, &database_path, &initial_settings, unix_ms())
        })();
        if let Err(error) = startup {
            set_error(&last_error, Some(error));
        }
    }
    let mut pending = Vec::<Arc<HistoryFrame>>::with_capacity(TARGET_FRAMES);
    let mut pending_bytes = 0_usize;
    let mut opened_at: Option<Instant> = None;
    loop {
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(input) => {
                queued_bytes.fetch_sub(input.encoded_len as u64, Ordering::AcqRel);
                if pending.last().is_some_and(|last| input.frame.sequence <= last.sequence) {
                    continue;
                }
                let sequence_gap = pending.last().is_some_and(|last| input.frame.sequence != last.sequence.saturating_add(1));
                let would_exceed = pending_bytes.saturating_add(input.encoded_len) > MAX_STAGING_BYTES;
                if !pending.is_empty() && (sequence_gap || would_exceed) {
                    seal_pending(&mut pending, &mut pending_bytes, &mut opened_at, &ram, &settings, &disk_write_gate, &dropped, &last_error, &database_path, &epoch);
                    pending_bytes_counter.store(pending_bytes as u64, Ordering::Relaxed);
                }
                if pending.is_empty() {
                    opened_at = Some(Instant::now());
                }
                pending_bytes = pending_bytes.saturating_add(input.encoded_len);
                pending.push(input.frame);
                pending_frames.store(pending.len() as u64, Ordering::Relaxed);
                pending_bytes_counter.store(pending_bytes as u64, Ordering::Relaxed);
                if pending.len() >= TARGET_FRAMES {
                    seal_pending(&mut pending, &mut pending_bytes, &mut opened_at, &ram, &settings, &disk_write_gate, &dropped, &last_error, &database_path, &epoch);
                    pending_bytes_counter.store(pending_bytes as u64, Ordering::Relaxed);
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if !pending.is_empty() && opened_at.is_some_and(|at| at.elapsed() >= MAX_BLOCK_AGE) {
                    seal_pending(&mut pending, &mut pending_bytes, &mut opened_at, &ram, &settings, &disk_write_gate, &dropped, &last_error, &database_path, &epoch);
                    pending_bytes_counter.store(pending_bytes as u64, Ordering::Relaxed);
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
        if stopped.load(Ordering::Acquire) && queued_bytes.load(Ordering::Acquire) == 0 {
            break;
        }
    }
    if !pending.is_empty() {
        seal_pending(
            &mut pending,
            &mut pending_bytes,
            &mut opened_at,
            &ram,
            &settings,
            &disk_write_gate,
            &dropped,
            &last_error,
            &database_path,
            &epoch,
        );
    }
    pending_frames.store(0, Ordering::Relaxed);
    pending_bytes_counter.store(0, Ordering::Relaxed);
}

fn seal_pending(
    pending: &mut Vec<Arc<HistoryFrame>>,
    pending_bytes: &mut usize,
    opened_at: &mut Option<Instant>,
    ram: &Arc<Mutex<RamRing>>,
    settings: &Arc<RwLock<RecorderSettings>>,
    disk_write_gate: &Arc<Mutex<()>>,
    dropped: &Arc<AtomicU64>,
    last_error: &Arc<Mutex<Option<String>>>,
    database_path: &Path,
    epoch: &str,
) {
    if pending.is_empty() {
        return;
    }
    let values = match pending.iter().map(|frame| {
        serde_json::to_value(frame.as_ref()).map_err(|error| format!("History frame conversion failed: {error}"))
    }).collect::<Result<Vec<_>, _>>() {
        Ok(values) => values,
        Err(error) => {
            dropped.fetch_add(pending.len() as u64, Ordering::Relaxed);
            set_error(last_error, Some(error));
            pending.clear();
            *pending_bytes = 0;
            *opened_at = None;
            return;
        }
    };
    match pcodec_block::encode(&values, epoch) {
        Ok(block) => {
            if let Ok(mut ring) = ram.lock() {
                if !ring.push(block.clone()) {
                    set_error(last_error, Some("One Pcodec block exceeded the configured RAM history budget.".into()));
                }
            }
            match disk_write_gate.lock() {
                Ok(_write_gate) => {
                    let config = settings.read().map(|settings| settings.clone()).unwrap_or_default();
                    if config.disk_enabled {
                        let result = (|| {
                            let connection = open_database(database_path)?;
                            write_disk_block(&connection, database_path, &block, &config)?;
                            prune_disk(&connection, database_path, &config, unix_ms())?;
                            Ok::<(), String>(())
                        })();
                        match result {
                            Ok(()) => set_error(last_error, None),
                            Err(error) => set_error(last_error, Some(error)),
                        }
                    }
                }
                Err(_) => set_error(last_error, Some("Recorder disk writer lock was poisoned.".into())),
            }
        }
        Err(error) => {
            dropped.fetch_add(pending.len() as u64, Ordering::Relaxed);
            set_error(last_error, Some(error));
        }
    }
    pending.clear();
    *pending_bytes = 0;
    *opened_at = None;
}

fn open_database(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Cannot create recorder data directory: {error}"))?;
    }
    let connection = Connection::open(path).map_err(|error| format!("Cannot open Pcodec history database: {error}"))?;
    connection.busy_timeout(Duration::from_secs(3))
        .map_err(|error| format!("Cannot set recorder database timeout: {error}"))?;
    connection.execute_batch(
        "PRAGMA page_size=4096;
         PRAGMA auto_vacuum=FULL;
         PRAGMA journal_mode=WAL;
         PRAGMA synchronous=NORMAL;
         CREATE TABLE IF NOT EXISTS pcodec_blocks (
           epoch TEXT NOT NULL,
           first_sequence INTEGER NOT NULL,
           last_sequence INTEGER NOT NULL,
           first_at INTEGER NOT NULL,
           last_at INTEGER NOT NULL,
           min_at INTEGER NOT NULL,
           max_at INTEGER NOT NULL,
           row_count INTEGER NOT NULL,
           payload BLOB NOT NULL,
           payload_bytes INTEGER NOT NULL,
           PRIMARY KEY(epoch, first_sequence)
         ) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS pcodec_blocks_time ON pcodec_blocks(min_at, max_at);
         CREATE INDEX IF NOT EXISTS pcodec_blocks_sequence ON pcodec_blocks(epoch, first_sequence, last_sequence);"
    ).map_err(|error| format!("Cannot initialize Pcodec history database: {error}"))?;
    Ok(connection)
}

fn write_disk_block(connection: &Connection, path: &Path, block: &EncodedBlock, settings: &RecorderSettings) -> Result<(), String> {
    let exists: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM pcodec_blocks WHERE epoch=?1 AND first_sequence=?2)",
        params![&block.info.epoch, to_sql_i64(block.info.first_sequence)?,],
        |row| row.get(0),
    ).map_err(|error| format!("Cannot check Pcodec block index: {error}"))?;
    if exists {
        return Ok(());
    }
    make_disk_room(connection, path, settings, block.bytes.len() as u64)?;
    let tx = connection.unchecked_transaction()
        .map_err(|error| format!("Cannot begin Pcodec block transaction: {error}"))?;
    tx.execute(
        "INSERT OR IGNORE INTO pcodec_blocks
         (epoch, first_sequence, last_sequence, first_at, last_at, min_at, max_at, row_count, payload, payload_bytes)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            &block.info.epoch,
            to_sql_i64(block.info.first_sequence)?,
            to_sql_i64(block.info.last_sequence)?,
            to_sql_i64(block.info.first_at)?,
            to_sql_i64(block.info.last_at)?,
            to_sql_i64(block.info.min_at)?,
            to_sql_i64(block.info.max_at)?,
            i64::from(block.info.row_count),
            block.bytes.as_ref(),
            block.bytes.len() as i64,
        ],
    ).map_err(|error| format!("Cannot write Pcodec history block: {error}"))?;
    tx.commit().map_err(|error| format!("Cannot commit Pcodec history block: {error}"))?;
    checkpoint_database(connection)?;
    let actual = disk_file_bytes(path);
    if actual > settings.disk_cap_bytes {
        prune_to_byte_cap(connection, path, settings.disk_cap_bytes)?;
    }
    if disk_file_bytes(path) > settings.disk_cap_bytes {
        return Err("Pcodec history disk cap could not be enforced; the new block remains available in RAM.".into());
    }
    Ok(())
}

fn make_disk_room(connection: &Connection, path: &Path, settings: &RecorderSettings, incoming: u64) -> Result<(), String> {
    let cutoff = unix_ms().saturating_sub(u64::from(settings.retention_hours).saturating_mul(3_600_000));
    connection.execute("DELETE FROM pcodec_blocks WHERE max_at < ?1", params![to_sql_i64(cutoff)?])
        .map_err(|error| format!("Cannot apply Pcodec age retention: {error}"))?;
    checkpoint_database(connection)?;
    while disk_file_bytes(path).saturating_add(incoming).saturating_add(SQLITE_WRITE_OVERHEAD) > settings.disk_cap_bytes {
        let deleted = delete_oldest_disk_block(connection)?;
        if !deleted {
            return Err("A Pcodec block cannot fit within the configured disk cap; it remains in RAM.".into());
        }
        checkpoint_database(connection)?;
    }
    Ok(())
}

fn prune_disk(connection: &Connection, path: &Path, settings: &RecorderSettings, now: u64) -> Result<(), String> {
    let cutoff = now.saturating_sub(u64::from(settings.retention_hours).saturating_mul(3_600_000));
    connection.execute("DELETE FROM pcodec_blocks WHERE max_at < ?1", params![to_sql_i64(cutoff)?])
        .map_err(|error| format!("Cannot apply Pcodec age retention: {error}"))?;
    checkpoint_database(connection)?;
    prune_to_byte_cap(connection, path, settings.disk_cap_bytes)?;
    Ok(())
}

fn prune_to_byte_cap(connection: &Connection, path: &Path, cap: u64) -> Result<(), String> {
    while disk_file_bytes(path) > cap {
        if !delete_oldest_disk_block(connection)? {
            break;
        }
        checkpoint_database(connection)?;
    }
    Ok(())
}

fn delete_oldest_disk_block(connection: &Connection) -> Result<bool, String> {
    let oldest: Option<(String, i64)> = connection.query_row(
        "SELECT epoch, first_sequence FROM pcodec_blocks ORDER BY min_at, epoch, first_sequence LIMIT 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional().map_err(|error| format!("Cannot find oldest Pcodec block: {error}"))?;
    if let Some((epoch, sequence)) = oldest {
        connection.execute(
            "DELETE FROM pcodec_blocks WHERE epoch=?1 AND first_sequence=?2",
            params![epoch, sequence],
        ).map_err(|error| format!("Cannot evict oldest Pcodec block: {error}"))?;
        Ok(true)
    } else {
        Ok(false)
    }
}

fn checkpoint_database(connection: &Connection) -> Result<(), String> {
    connection.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
        .map_err(|error| format!("Cannot checkpoint Pcodec history database: {error}"))?;
    Ok(())
}

fn disk_status(path: &Path) -> Result<(u64, u64, u64, Option<u64>, Option<u64>), String> {
    if !path.exists() {
        return Ok((0, 0, 0, None, None));
    }
    let connection = Connection::open(path).map_err(|error| format!("Cannot inspect Pcodec history database: {error}"))?;
    connection.busy_timeout(Duration::from_secs(2)).map_err(|error| error.to_string())?;
    let summary: (i64, i64, i64, Option<i64>, Option<i64>) = connection.query_row(
        "SELECT COUNT(*), COALESCE(SUM(row_count),0), COALESCE(SUM(payload_bytes),0), MIN(min_at), MAX(max_at) FROM pcodec_blocks",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
    ).map_err(|error| format!("Cannot read Pcodec history status: {error}"))?;
    Ok((
        disk_file_bytes(path),
        summary.1.max(0) as u64,
        summary.0.max(0) as u64,
        summary.3.and_then(|value| u64::try_from(value).ok()),
        summary.4.and_then(|value| u64::try_from(value).ok()),
    ))
}

fn read_disk_blocks_for_time(
    path: &Path,
    start_at: u64,
    end_at: u64,
    max_blocks: usize,
    max_bytes: usize,
) -> Result<(Vec<StoredBlock>, bool), String> {
    if !path.exists() {
        return Ok((Vec::new(), false));
    }
    let connection = Connection::open(path).map_err(|error| format!("Cannot query Pcodec history database: {error}"))?;
    connection.busy_timeout(Duration::from_secs(2)).map_err(|error| error.to_string())?;
    let mut statement = connection.prepare(
        "SELECT epoch, first_sequence, last_sequence, first_at, last_at, min_at, max_at, row_count, payload, length(payload)
         FROM pcodec_blocks WHERE max_at >= ?1 AND min_at <= ?2
         ORDER BY CASE
           WHEN max_at < ?3 THEN ?3 - max_at
           WHEN min_at > ?3 THEN min_at - ?3
           ELSE 0
         END, min_at, epoch, first_sequence LIMIT ?4"
    ).map_err(|error| format!("Cannot prepare Pcodec time query: {error}"))?;
    let center = start_at.saturating_add(end_at.saturating_sub(start_at) / 2);
    let mut rows = statement.query(params![
        to_sql_i64(start_at)?,
        to_sql_i64(end_at)?,
        to_sql_i64(center)?,
        max_blocks.saturating_add(1) as i64,
    ]).map_err(|error| format!("Cannot execute Pcodec time query: {error}"))?;
    let mut blocks = Vec::new();
    let mut used_bytes = 0_usize;
    let mut limited = false;
    while let Some(row) = rows.next()
        .map_err(|error| format!("Cannot decode Pcodec index row: {error}"))?
    {
        if blocks.len() >= max_blocks {
            limited = true;
            break;
        }
        let payload_len: i64 = row.get(9)
            .map_err(|error| format!("Cannot read Pcodec payload length: {error}"))?;
        let payload_len = usize::try_from(payload_len.max(0))
            .map_err(|_| "Pcodec payload length exceeds this platform's range.".to_string())?;
        if used_bytes.saturating_add(payload_len) > max_bytes {
            limited = true;
            break;
        }
        let block = stored_block_from_row(row)
            .map_err(|error| format!("Cannot decode Pcodec index row: {error}"))?;
        used_bytes = used_bytes.saturating_add(payload_len);
        blocks.push(block);
    }
    Ok((blocks, limited))
}

fn read_disk_blocks_since(
    path: &Path,
    epoch: &str,
    sequence: u64,
    max_blocks: usize,
    max_bytes: usize,
) -> Result<(Vec<StoredBlock>, bool), String> {
    if !path.exists() {
        return Ok((Vec::new(), false));
    }
    let connection = Connection::open(path).map_err(|error| format!("Cannot query Pcodec history database: {error}"))?;
    connection.busy_timeout(Duration::from_secs(2)).map_err(|error| error.to_string())?;
    let mut statement = connection.prepare(
        "SELECT epoch, first_sequence, last_sequence, first_at, last_at, min_at, max_at, row_count, payload, length(payload)
         FROM pcodec_blocks WHERE epoch=?1 AND last_sequence > ?2
         ORDER BY first_sequence LIMIT ?3"
    ).map_err(|error| format!("Cannot prepare Pcodec sequence query: {error}"))?;
    let mut rows = statement.query(params![
        epoch,
        to_sql_i64(sequence)?,
        max_blocks.saturating_add(1) as i64,
    ]).map_err(|error| format!("Cannot execute Pcodec sequence query: {error}"))?;
    let mut blocks = Vec::new();
    let mut used_bytes = 0_usize;
    let mut limited = false;
    while let Some(row) = rows.next()
        .map_err(|error| format!("Cannot decode Pcodec index row: {error}"))?
    {
        if blocks.len() >= max_blocks {
            limited = true;
            break;
        }
        let payload_len: i64 = row.get(9)
            .map_err(|error| format!("Cannot read Pcodec payload length: {error}"))?;
        let payload_len = usize::try_from(payload_len.max(0))
            .map_err(|_| "Pcodec payload length exceeds this platform's range.".to_string())?;
        if used_bytes.saturating_add(payload_len) > max_bytes {
            limited = true;
            break;
        }
        let block = stored_block_from_row(row)
            .map_err(|error| format!("Cannot decode Pcodec index row: {error}"))?;
        used_bytes = used_bytes.saturating_add(payload_len);
        blocks.push(block);
    }
    Ok((blocks, limited))
}

fn stored_block_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoredBlock> {
    let epoch: String = row.get(0)?;
    let first_sequence: i64 = row.get(1)?;
    let last_sequence: i64 = row.get(2)?;
    let first_at: i64 = row.get(3)?;
    let last_at: i64 = row.get(4)?;
    let min_at: i64 = row.get(5)?;
    let max_at: i64 = row.get(6)?;
    let row_count: i64 = row.get(7)?;
    let bytes: Vec<u8> = row.get(8)?;
    Ok(StoredBlock {
        info: BlockInfo {
            epoch,
            first_sequence: first_sequence.max(0) as u64,
            last_sequence: last_sequence.max(0) as u64,
            first_at: first_at.max(0) as u64,
            last_at: last_at.max(0) as u64,
            min_at: min_at.max(0) as u64,
            max_at: max_at.max(0) as u64,
            row_count: row_count.clamp(0, u16::MAX as i64) as u16,
        },
        bytes: Arc::from(bytes),
    })
}

fn insert_session(frame: &mut Value, epoch: &str) {
    if let Value::Object(object) = frame {
        object.insert("recordingSession".into(), Value::String(epoch.into()));
    }
}

// Count the actual compact JSON wire bytes without allocating and copying a
// complete temporary serialization of every decoded process/hardware frame.
#[derive(Default)]
struct JsonByteCounter(usize);
impl Write for JsonByteCounter {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0 = self.0.saturating_add(bytes.len());
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
}
fn json_byte_len<T: Serialize + ?Sized>(frame: &T) -> serde_json::Result<usize> {
    let mut counter = JsonByteCounter::default();
    serde_json::to_writer(&mut counter, frame).map(|()| counter.0)
}
fn frame_size(frame: &Value) -> usize {
    json_byte_len(frame).unwrap_or(MAX_FRAME_BYTES)
}

pub(crate) fn sequence_gaps(frames: &[Value]) -> Vec<RecorderGap> {
    let mut by_epoch = HashMap::<String, Vec<(u64, u64)>>::new();
    for frame in frames {
        let Some(epoch) = frame.get("recordingSession").and_then(Value::as_str) else { continue };
        let Some(sequence) = frame.get("sequence").and_then(Value::as_u64) else { continue };
        let Some(at) = frame.get("capturedAt").and_then(Value::as_u64) else { continue };
        by_epoch.entry(epoch.to_owned()).or_default().push((sequence, at));
    }
    let mut gaps = Vec::new();
    for (recording_session, rows) in &mut by_epoch {
        rows.sort_unstable_by_key(|(sequence, _)| *sequence);
        for pair in rows.windows(2) {
            let (prior_sequence, prior_at) = pair[0];
            let (next_sequence, next_at) = pair[1];
            if next_sequence > prior_sequence.saturating_add(1) {
                gaps.push(RecorderGap {
                    recording_session: recording_session.clone(),
                    start_at: prior_at.min(next_at),
                    end_at: prior_at.max(next_at),
                    reason: "missingSamples".into(),
                    missing_frames: Some(next_sequence.saturating_sub(prior_sequence).saturating_sub(1)),
                });
            }
        }
    }
    gaps
}

fn load_settings(path: &Path) -> Result<RecorderSettings, String> {
    if !path.exists() {
        return Ok(RecorderSettings::default());
    }
    let bytes = fs::read(path).map_err(|error| format!("Cannot read Flight Recorder settings: {error}"))?;
    let settings: RecorderSettings = serde_json::from_slice(&bytes)
        .map_err(|error| format!("Flight Recorder settings are invalid: {error}"))?;
    settings.validate()?;
    Ok(settings)
}

#[cfg(windows)]
fn replace_settings_file(temporary: &Path, destination: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    let source: Vec<u16> = temporary.as_os_str().encode_wide().chain(Some(0)).collect();
    let target: Vec<u16> = destination.as_os_str().encode_wide().chain(Some(0)).collect();
    let replaced = unsafe {
        windows_sys::Win32::Storage::FileSystem::MoveFileExW(
            source.as_ptr(),
            target.as_ptr(),
            windows_sys::Win32::Storage::FileSystem::MOVEFILE_REPLACE_EXISTING
                | windows_sys::Win32::Storage::FileSystem::MOVEFILE_WRITE_THROUGH,
        )
    };
    if replaced == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn replace_settings_file(temporary: &Path, destination: &Path) -> std::io::Result<()> {
    fs::rename(temporary, destination)
}

fn save_settings(path: &Path, settings: &RecorderSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Cannot create recorder settings directory: {error}"))?;
    }
    let bytes = serde_json::to_vec_pretty(settings).map_err(|error| error.to_string())?;
    let temporary = path.with_extension("json.tmp");
    let mut file = fs::OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(&temporary)
        .map_err(|error| format!("Cannot save Flight Recorder settings: {error}"))?;
    file.write_all(&bytes)
        .and_then(|()| file.sync_all())
        .map_err(|error| format!("Cannot flush Flight Recorder settings: {error}"))?;
    drop(file);
    replace_settings_file(&temporary, path)
        .map_err(|error| format!("Cannot commit Flight Recorder settings: {error}"))?;
    Ok(())
}

fn to_sql_i64(value: u64) -> Result<i64, String> {
    i64::try_from(value).map_err(|_| "Recorder sequence or timestamp exceeds SQLite's integer range.".into())
}
fn disk_file_bytes(path: &Path) -> u64 {
    let mut total = fs::metadata(path).map(|metadata| metadata.len()).unwrap_or(0);
    for suffix in ["-wal", "-shm"] {
        let sidecar = PathBuf::from(format!("{}{suffix}", path.display()));
        total = total.saturating_add(fs::metadata(sidecar).map(|metadata| metadata.len()).unwrap_or(0));
    }
    total
}
#[cfg(test)]
fn current_thread_cpu_100ns() -> Option<u64> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::FILETIME;
        use windows_sys::Win32::System::Threading::{GetCurrentThread, GetThreadTimes};

        unsafe {
            let mut creation = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
            let mut exit = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
            let mut kernel = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
            let mut user = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
            if GetThreadTimes(
                GetCurrentThread(),
                &mut creation,
                &mut exit,
                &mut kernel,
                &mut user,
            ) == 0 {
                return None;
            }
            let ticks = |time: &FILETIME| {
                (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime)
            };
            Some(ticks(&kernel).saturating_add(ticks(&user)))
        }
    }
    #[cfg(not(windows))]
    {
        None
    }
}

fn unix_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}
fn make_epoch() -> Arc<str> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let ticks = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    Arc::from(format!("{ticks}-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)))
}
fn set_error(slot: &Mutex<Option<String>>, error: Option<String>) {
    if let Ok(mut current) = slot.lock() {
        *current = error;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::monitor_history::HistoricalEvidence;
    use std::time::SystemTime;

    fn temp_dir(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "task-flight-recorder-{label}-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos(),
        ))
    }
    fn frame(sequence: u64, at: u64) -> Arc<HistoryFrame> {
        Arc::new(HistoryFrame {
            sequence,
            captured_at: at,
            captured_mono_ms: sequence * 900,
            cpu: sequence as f32 / 10.0,
            system_cpu_ready: None,
            system_cpu_source: None,
            system_cpu_observation: None,
            system_cpu_window_aligned: None,
            logical_cpu_usage: vec![sequence as f32],
            memory_kind: "private",
            used_memory: sequence * 1024,
            total_memory: 8 * 1024 * 1024,
            process_count: 1,
            duration_ms: 900,
            reduced_cadence: false,
            total_io_bytes_per_sec: sequence * 2,
            cpu_utility_percent: None,
            cpu_utility_observation: None,
            thread_count: None,
            handle_count: None,
            available_memory_bytes: None,
            committed_bytes: None,
            commit_limit_bytes: None,
            read_bytes_per_sec: sequence,
            written_bytes_per_sec: sequence,
            top_cpu: Vec::new(),
            top_io: Vec::new(),
            top_memory: Vec::new(),
            evidence: vec![HistoricalEvidence {
                id: "disk:read:0".into(), name: "Physical 0".into(), group: "Disk",
                unit: "B/s", value: sequence as f64, at, mono_at_ms: sequence * 900,
                source_sequence: sequence, source: "Windows PDH read",
            }],
            hardware_snapshots: Vec::new(),
        })
    }

    #[test]
    fn oversized_hardware_never_erases_a_process_black_box_frame() {
        use crate::monitor_history::{RecordedHardwareSensor, RecordedHardwareSnapshot};
        let mut sample = frame(3, 3_000).as_ref().clone();
        sample.hardware_snapshots.push(RecordedHardwareSnapshot {
            sequence: 3,
            captured_at: 2_950,
            captured_mono_ms: 3_000,
            source: "OpenHardwareMonitor WMI",
            status: "ready",
            message: None,
            sensors: (0..600).map(|index| RecordedHardwareSensor {
                id: format!("{}-{index}", "i".repeat(245)),
                parent: "p".repeat(256),
                name: "n".repeat(128),
                kind: "Temperature".into(),
                unit: "°C".into(),
                value: Some(50.0),
            }).collect(),
        });
        let (admitted, encoded_len, omitted) =
            bounded_history_frame(Arc::new(sample)).expect("process frame must survive");
        assert_eq!(omitted, 1);
        assert!(encoded_len <= MAX_FRAME_BYTES);
        assert!(admitted.hardware_snapshots.is_empty());
        assert_eq!(admitted.sequence, 3);
        assert_eq!(admitted.process_count, 1);
        assert!(admitted.evidence.iter().any(|e| e.group == "Disk"));
    }

    #[test]
    fn sparse_hardware_across_sixty_process_frames_stays_within_block_limits() {
        use crate::monitor_history::{RecordedHardwareSensor, RecordedHardwareSnapshot};
        let mut frames = Vec::with_capacity(60);
        for sequence in 1..=60_u64 {
            let mut sample = frame(sequence, 1_000 + sequence * 900).as_ref().clone();
            if sequence % 3 == 0 {
                sample.hardware_snapshots.push(RecordedHardwareSnapshot {
                    sequence: sequence / 3,
                    captured_at: sample.captured_at.saturating_sub(250),
                    captured_mono_ms: sample.captured_mono_ms.saturating_sub(250),
                    source: "OpenHardwareMonitor WMI",
                    status: "ready",
                    message: None,
                    sensors: (0..600).map(|index| RecordedHardwareSensor {
                        id: format!("ohm:/amdcpu/0/temp/{index}"),
                        parent: "ohm:/amdcpu/0".into(),
                        name: format!("Temperature {index}"),
                        kind: "Temperature".into(),
                        unit: "°C".into(),
                        value: if index == 1 && sequence == 6 {
                            None
                        } else {
                            Some(30.0 + f64::from(index) * 0.01 + sequence as f64 * 0.1)
                        },
                    }).collect(),
                });
            }
            frames.push(serde_json::to_value(sample).expect("serialize frame"));
        }
        let block = pcodec_block::encode(&frames, "hardware-sixty")
            .expect("encode sparse multi-source history block");
        assert!(block.bytes.len() <= MAX_BLOCK_BYTES);
        let restored = pcodec_block::decode(block.bytes.as_ref())
            .expect("decode sparse block");
        assert_eq!(restored.frames, frames);
        assert!(restored.frames[5]["hardwareSnapshots"][0]["sensors"][1]["value"].is_null());
        assert_eq!(restored.frames[0]["sequence"], 1);
        assert_eq!(restored.frames[59]["sequence"], 60);
    }

    #[test]
    fn hardware_source_generation_pcodec_roundtrip_retains_all_600_sensors_and_nulls() {
        use crate::monitor_history::{RecordedHardwareSensor, RecordedHardwareSnapshot};
        let mut sample = frame(1, 1_000).as_ref().clone();
        let sensors = (0..600).map(|index| RecordedHardwareSensor {
            id: format!("ohm:/amdcpu/0/temperature/{index}"),
            parent: "ohm:/amdcpu/0".to_owned(),
            name: format!("CPU sensor {index}"),
            kind: "Temperature".to_owned(),
            unit: "°C".to_owned(),
            value: match index {
                0 => Some(0.0),
                1 => None,
                _ => Some(f64::from(index) / 10.0),
            },
        }).collect();
        sample.hardware_snapshots.push(RecordedHardwareSnapshot {
            sequence: 4,
            captured_at: 900,
            captured_mono_ms: 910,
            source: "OpenHardwareMonitor WMI",
            status: "ready",
            message: None,
            sensors,
        });
        let original = serde_json::to_value(&sample).expect("serialize hardware");
        assert!(serde_json::to_vec(&original).unwrap().len() <= MAX_FRAME_BYTES);
        let encoded = pcodec_block::encode(&[original.clone()], "hardware-test")
            .expect("encode sparse hardware generation");
        let decoded = pcodec_block::decode(encoded.bytes.as_ref())
            .expect("decode sparse hardware generation");
        assert_eq!(decoded.frames, vec![original]);
        assert_eq!(decoded.frames[0]["hardwareSnapshots"][0]["sensors"][0]["value"], 0.0);
        assert!(decoded.frames[0]["hardwareSnapshots"][0]["sensors"][1]["value"].is_null());
        assert_eq!(decoded.frames[0]["hardwareSnapshots"][0]["sensors"].as_array().unwrap().len(), 600);
    }

    #[test]
    fn utility_observation_survives_pcodec_and_legacy_frames_stay_unknown() {
        let mut current = frame(1, 1_000).as_ref().clone();
        current.cpu_utility_percent = Some(142.5);
        current.cpu_utility_observation = Some(crate::monitor::CpuUtilityObservation {
            observed_at: 1_790_000_000_123,
            observed_mono_ms: 12_345,
            interval_ms: 900,
        });
        // A measured zero is a real archive value; only its absent observation
        // identity is unknown, matching pre-observation recorder payloads.
        let mut legacy = frame(2, 1_900).as_ref().clone();
        legacy.cpu_utility_percent = Some(0.0);
        legacy.cpu_utility_observation = None;
        let values = vec![
            serde_json::to_value(&current).expect("serialize current utility frame"),
            serde_json::to_value(&legacy).expect("serialize legacy utility frame"),
        ];
        assert!(values[0].get("cpuUtilityObservation").is_some());
        assert!(values[1].get("cpuUtilityObservation").is_none());
        let encoded = pcodec_block::encode(&values, "utility-observation-test")
            .expect("encode utility observation compatibility block");
        let decoded = pcodec_block::decode(encoded.bytes.as_ref())
            .expect("decode utility observation compatibility block");
        assert_eq!(decoded.frames, values);
        assert_eq!(decoded.frames[0]["cpuUtilityPercent"], 142.5);
        assert_eq!(decoded.frames[0]["cpuUtilityObservation"]["observedAt"], 1_790_000_000_123_u64);
        assert_eq!(decoded.frames[0]["cpuUtilityObservation"]["observedMonoMs"], 12_345_u64);
        assert_eq!(decoded.frames[0]["cpuUtilityObservation"]["intervalMs"], 900_u64);
        assert_eq!(decoded.frames[1]["cpuUtilityPercent"].as_f64(), Some(0.0));
        assert!(decoded.frames[1].get("cpuUtilityObservation").is_none());
    }

    fn encoded_stub(
        epoch: &str,
        first_sequence: u64,
        last_sequence: u64,
        min_at: u64,
        max_at: u64,
        byte_len: usize,
    ) -> EncodedBlock {
        EncodedBlock {
            info: BlockInfo {
                epoch: epoch.to_owned(),
                first_sequence,
                last_sequence,
                first_at: min_at,
                last_at: max_at,
                min_at,
                max_at,
                row_count: last_sequence.saturating_sub(first_sequence).saturating_add(1)
                    .min(u16::MAX as u64) as u16,
            },
            bytes: Arc::from(vec![0_u8; byte_len]),
        }
    }

    #[test]
    fn ram_range_query_caps_block_count_and_keeps_window_center() {
        let base = 1_800_000_000_000_u64;
        let mut ring = RamRing::new(MAX_QUERY_BLOCK_BYTES as u64 * 2);
        for sequence in 1..=140 {
            let at = base + sequence * 1_000;
            assert!(ring.push(encoded_stub("epoch", sequence, sequence, at, at, 16)));
        }

        let (blocks, limited) = select_ram_blocks_for_time(&ring, base + 1_000, base + 140_000);
        assert_eq!(blocks.len(), MAX_QUERY_BLOCKS);
        assert!(limited, "omitted matching RAM blocks must be visible as a limited range");
        let mut sequences = blocks.iter().map(|block| block.info.first_sequence).collect::<Vec<_>>();
        sequences.sort_unstable();
        assert_eq!(sequences.first(), Some(&7));
        assert_eq!(sequences.last(), Some(&134));
        assert!(sequences.contains(&70) && sequences.contains(&71),
            "blocks closest to the requested window center must survive the cap");
    }

    #[test]
    fn graph_range_query_reports_truncation_and_corrupt_blocks() {
        let dir = temp_dir("graph-range-truncated-corrupt");
        fs::create_dir_all(&dir).unwrap();
        let recorder = PcodecRecorder::new(dir.clone());
        let base = 1_800_000_000_000_u64;
        for sequence in 1..=3_u64 {
            let at = base + sequence * 1_000;
            let sample = serde_json::json!({ "sequence": sequence, "capturedAt": at, "cpu": 42.0 });
            let block = if sequence == 2 {
                encoded_stub(recorder.epoch(), sequence, sequence, at, at, 16)
            } else {
                pcodec_block::encode(&[sample], recorder.epoch()).unwrap()
            };
            assert!(recorder.ram.lock().unwrap().push(block));
        }
        let projection = crate::graph_range::Projection::new(&crate::graph_range::GraphRangeRequest {
            include_system: true, ..Default::default()
        });
        let complete = recorder.query_graph_rows(base, base + 4_000, 10, 1_000_000,
            |frame| projection.project(frame)).unwrap();
        assert!(!complete.truncated);
        assert_eq!(complete.rows.len(), 2);
        assert_eq!(complete.covered_from, base);
        assert_eq!(complete.covered_to, base + 4_000);
        assert!(complete.gaps.iter().any(|gap| gap.reason == "corruptBlock" && gap.start_at == base + 2_000));
        let limited = recorder.query_graph_rows(base, base + 4_000, 1, 1_000_000,
            |frame| projection.project(frame)).unwrap();
        assert!(limited.truncated);
        assert_eq!(limited.rows.len(), 1);
        assert_eq!(limited.rows[0].sequence, 3);
        assert!(limited.covered_from > base + 1_000);
        assert!(recorder.shutdown_and_wait(Duration::from_secs(2)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ram_query_limit_is_exposed_as_a_truncated_timeline() {
        let dir = temp_dir("ram-query-truncated");
        fs::create_dir_all(&dir).unwrap();
        let recorder = PcodecRecorder::new(dir.clone());
        let base = 1_800_000_000_000_u64;
        for sequence in 1..=140 {
            let at = base + sequence * 1_000;
            let frame = serde_json::json!({ "sequence": sequence, "capturedAt": at });
            let block = pcodec_block::encode(&[frame], recorder.epoch()).unwrap();
            assert!(recorder.ram.lock().unwrap().push(block));
        }

        let timeline = recorder.query_range(base + 1_000, base + 140_000, MAX_QUERY_FRAMES).unwrap();
        assert!(timeline.truncated);
        assert_eq!(timeline.frames.len(), MAX_QUERY_BLOCKS);
        assert_eq!(timeline.frames.first().and_then(|frame| frame["sequence"].as_u64()), Some(7));
        assert_eq!(timeline.frames.last().and_then(|frame| frame["sequence"].as_u64()), Some(134));
        assert!(recorder.shutdown_and_wait(Duration::from_secs(2)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn range_frame_limit_keeps_requested_center_and_visible_gaps_only() {
        let dir = temp_dir("centered-frame-limit");
        fs::create_dir_all(&dir).unwrap();
        let recorder = PcodecRecorder::new(dir.clone());
        let base_at = 1_800_000_000_000_u64;

        for first in (1..=600).step_by(TARGET_FRAMES) {
            let last = first + TARGET_FRAMES as u64 - 1;
            let block = if first == 1 {
                encoded_stub(
                    recorder.epoch(),
                    first,
                    last,
                    base_at + first * 900,
                    base_at + last * 900,
                    16,
                )
            } else {
                let frames = (first..=last)
                    .map(|sequence| serde_json::to_value(frame(sequence, base_at + sequence * 900).as_ref()).unwrap())
                    .collect::<Vec<_>>();
                pcodec_block::encode(&frames, recorder.epoch()).unwrap()
            };
            assert!(recorder.ram.lock().unwrap().push(block));
        }

        let timeline = recorder.query_range(base_at + 900, base_at + 600 * 900, 60).unwrap();
        assert!(timeline.truncated);
        assert_eq!(timeline.frames.len(), 60);
        assert_eq!(timeline.frames.first().and_then(|frame| frame["sequence"].as_u64()), Some(270));
        assert_eq!(timeline.frames.last().and_then(|frame| frame["sequence"].as_u64()), Some(329));
        assert!(timeline.frames.iter().any(|frame| frame["sequence"].as_u64() == Some(300)),
            "the frame nearest the requested window center must remain visible");
        assert_eq!(timeline.oldest_at, Some(base_at + 270 * 900));
        assert_eq!(timeline.newest_at, Some(base_at + 329 * 900));
        assert!(timeline.gaps.is_empty(),
            "a corrupt block outside the returned centered window must not be shown as a visible gap");

        assert!(recorder.shutdown_and_wait(Duration::from_secs(2)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ram_range_query_enforces_aggregate_payload_byte_cap() {
        let base = 1_800_000_000_000_u64;
        let center = base + 10_000;
        let mut ring = RamRing::new(MAX_QUERY_BLOCK_BYTES as u64 * 2);
        for (sequence, distance, bytes) in [
            (1, 0, 3 * 1024 * 1024),
            (2, 1, 2 * 1024 * 1024),
            (3, 2, 1 * 1024 * 1024),
            (4, 3, 512 * 1024),
        ] {
            let at = center + distance;
            assert!(ring.push(encoded_stub("epoch", sequence, sequence, at, at, bytes)));
        }

        let (blocks, limited) = select_ram_blocks_for_time(&ring, center - 100, center + 100);
        let bytes = blocks.iter().map(|block| block.bytes.len()).sum::<usize>();
        assert!(limited);
        assert!(bytes <= MAX_QUERY_BLOCK_BYTES);
        assert_eq!(bytes, MAX_QUERY_BLOCK_BYTES);
        assert_eq!(
            blocks.iter().map(|block| block.info.first_sequence).collect::<Vec<_>>(),
            vec![1, 3],
            "nearest blocks should be retained while later blocks that exceed the byte budget are omitted"
        );
    }

    #[test]
    fn frames_since_ram_selection_has_fixed_block_and_byte_budgets() {
        let mut ring = RamRing::new(MAX_QUERY_BLOCK_BYTES as u64 * 2);
        for sequence in 1..=140 {
            assert!(ring.push(encoded_stub("epoch", sequence, sequence, sequence, sequence, 16)));
        }

        let (blocks, limited) = select_ram_blocks_after_sequence(&ring, "epoch", 0);
        assert!(limited);
        assert_eq!(blocks.len(), MAX_QUERY_BLOCKS);
        assert_eq!(blocks.first().map(|block| block.info.first_sequence), Some(1));
        assert_eq!(blocks.last().map(|block| block.info.last_sequence), Some(128));
    }

    #[test]
    fn ram_ring_evicts_whole_old_blocks_and_resizes_without_partial_blocks() {
        let settings = RecorderSettings::default();
        let values = (1..=60).map(|sequence| serde_json::json!({
            "sequence": sequence, "capturedAt": 1_800_000_000_000_u64 + sequence * 900,
        })).collect::<Vec<_>>();
        let a = pcodec_block::encode(&values[..30], "epoch").unwrap();
        let b = pcodec_block::encode(&values[30..], "epoch").unwrap();
        let budget = a.bytes.len().max(b.bytes.len()) as u64 + 8;
        let mut ring = RamRing::new(budget);
        assert!(ring.push(a));
        assert!(ring.push(b));
        assert_eq!(ring.blocks.len(), 1);
        assert!(ring.bytes <= budget);
        ring.resize(1);
        assert!(ring.blocks.is_empty());
        let _ = settings;
    }

    #[test]
    fn settings_validate_short_default_week_and_separate_budgets() {
        let settings = RecorderSettings::default();
        assert!(!settings.disk_enabled);
        assert_eq!(settings.retention_hours, 24);
        let week = RecorderSettings { retention_hours: 168, ..settings.clone() };
        assert!(week.validate().is_ok());
        let short = RecorderSettings { retention_hours: 2, ..settings.clone() };
        assert!(short.validate().is_ok());
        let invalid = RecorderSettings { retention_hours: 0, ..settings };
        assert!(invalid.validate().is_err());
    }

    #[test]
    fn settings_replace_and_reload_without_removing_the_previous_file_first() {
        let dir = temp_dir("settings");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("flight-recorder-pcodec-settings.json");
        let first = RecorderSettings::default();
        save_settings(&path, &first).unwrap();
        let updated = RecorderSettings {
            disk_enabled: true,
            retention_hours: 168,
            disk_cap_bytes: 1024 * 1024 * 1024,
            ram_budget_bytes: 128 * 1024 * 1024,
        };
        save_settings(&path, &updated).unwrap();
        assert_eq!(load_settings(&path).unwrap(), updated);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn enabling_disk_spills_ram_before_a_combined_budget_shrink() {
        let dir = temp_dir("settings-spill-before-shrink");
        fs::create_dir_all(&dir).unwrap();
        let recorder = PcodecRecorder::new(dir.clone());
        let base_at = unix_ms();
        let block_bytes = (compressed_ram_budget(MIN_RAM_BUDGET) / 2 + 1) as usize;
        assert!(block_bytes <= MAX_BLOCK_BYTES);
        assert!(2 * block_bytes as u64 <= compressed_ram_budget(DEFAULT_RAM_BUDGET));
        for (first, last) in [(1, 60), (61, 120)] {
            let block = encoded_stub(
                recorder.epoch(),
                first,
                last,
                base_at + first * 900,
                base_at + last * 900,
                block_bytes,
            );
            assert!(recorder.ram.lock().unwrap().push(block));
        }

        let settings = RecorderSettings {
            disk_enabled: true,
            ram_budget_bytes: MIN_RAM_BUDGET,
            ..RecorderSettings::default()
        };
        let status = recorder.set_settings(settings).unwrap();
        assert_eq!(status.disk_frames, 120,
            "both pre-shrink blocks must commit to disk before the RAM ring evicts one");
        assert_eq!(status.disk_blocks, 2);
        assert_eq!(status.ram_frames, 60);
        assert_eq!(status.ram_blocks, 1);
        assert!(status.ram_bytes <= MIN_RAM_BUDGET);
        assert!(recorder.shutdown_and_wait(Duration::from_secs(2)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn failed_enable_spill_keeps_old_settings_and_ram_blocks() {
        let dir = temp_dir("failed-enable-spill");
        fs::create_dir_all(&dir).unwrap();
        fs::create_dir(dir.join("flight-recorder-pcodec.sqlite")).unwrap();
        let recorder = PcodecRecorder::new(dir.clone());
        let at = unix_ms();
        let block = encoded_stub(recorder.epoch(), 1, 60, at, at + 60 * 900, 1024);
        assert!(recorder.ram.lock().unwrap().push(block));
        let original = recorder.settings();

        let result = recorder.set_settings(RecorderSettings {
            disk_enabled: true,
            ram_budget_bytes: MIN_RAM_BUDGET,
            ..RecorderSettings::default()
        });
        assert!(result.is_err());
        assert_eq!(recorder.settings(), original,
            "a failed pre-shrink spill must not publish settings that would evict the source RAM history");
        let ram = recorder.ram.lock().unwrap();
        assert_eq!(ram.blocks.len(), 1);
        assert_eq!(ram.bytes, 1024);
        drop(ram);
        assert!(recorder.shutdown_and_wait(Duration::from_secs(2)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_spill_does_not_hold_ram_lock_during_database_wait() {
        let dir = temp_dir("settings-ram-unlocked");
        fs::create_dir_all(&dir).unwrap();
        let recorder = Arc::new(PcodecRecorder::new(dir.clone()));
        let initialized = open_database(&recorder.database_path).unwrap();
        drop(initialized);

        let blocker = Connection::open(recorder.database_path.as_path()).unwrap();
        blocker.execute_batch("BEGIN IMMEDIATE;").unwrap();
        let setter_recorder = Arc::clone(&recorder);
        let setter = thread::spawn(move || setter_recorder.set_settings(RecorderSettings {
            disk_enabled: true,
            ..RecorderSettings::default()
        }));

        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            if recorder.settings_transition.try_lock().is_err() {
                break;
            }
            assert!(Instant::now() < deadline, "settings transition did not start");
            thread::yield_now();
        }
        thread::sleep(Duration::from_millis(100));
        assert!(!setter.is_finished(), "SQLite write should still be waiting on the held transaction");
        assert!(recorder.ram.try_lock().is_ok(),
            "the settings catch-up spill must not hold the RAM ring while waiting on SQLite");

        let base_at = unix_ms();
        for sequence in 1..=TARGET_FRAMES as u64 {
            recorder.record(frame(sequence, base_at + sequence * 900));
        }
        let block_deadline = Instant::now() + Duration::from_secs(2);
        loop {
            if recorder.ram.lock().unwrap().blocks.len() == 1 {
                break;
            }
            assert!(Instant::now() < block_deadline, "recorder worker did not seal a block during the settings write");
            thread::yield_now();
        }
        assert_eq!(recorder.dropped.load(Ordering::Acquire), 0,
            "one full block admitted during settings persistence must not drop samples");

        blocker.execute_batch("ROLLBACK;").unwrap();
        assert!(setter.join().unwrap().is_ok());
        assert!(recorder.shutdown_and_wait(Duration::from_secs(2)));
        assert_eq!(recorder.status().unwrap().disk_frames, TARGET_FRAMES as u64);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn failed_final_catchup_keeps_late_block_and_old_settings() {
        let dir = temp_dir("failed-final-catchup");
        fs::create_dir_all(&dir).unwrap();
        let recorder = Arc::new(PcodecRecorder::new(dir.clone()));
        let initialized = open_database(&recorder.database_path).unwrap();
        initialized.execute_batch(
            "CREATE TRIGGER fail_pcodec_insert
             BEFORE INSERT ON pcodec_blocks
             BEGIN SELECT RAISE(FAIL, 'injected spill failure'); END;"
        ).unwrap();
        drop(initialized);

        let blocker = Connection::open(recorder.database_path.as_path()).unwrap();
        blocker.execute_batch("BEGIN IMMEDIATE;").unwrap();
        let setter_recorder = Arc::clone(&recorder);
        let setter = thread::spawn(move || setter_recorder.set_settings(RecorderSettings {
            disk_enabled: true,
            ram_budget_bytes: MIN_RAM_BUDGET,
            ..RecorderSettings::default()
        }));

        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            if recorder.settings_transition.try_lock().is_err() {
                break;
            }
            assert!(Instant::now() < deadline, "settings transition did not start");
            thread::yield_now();
        }
        thread::sleep(Duration::from_millis(100));
        assert!(!setter.is_finished(), "SQLite prune should wait on the held transaction");

        let original = recorder.settings();
        let at = unix_ms();
        let late = encoded_stub(recorder.epoch(), 1, TARGET_FRAMES as u64, at, at + TARGET_FRAMES as u64 * 900, 1024);
        assert!(recorder.ram.lock().unwrap().push(late));

        blocker.execute_batch("ROLLBACK;").unwrap();
        assert!(setter.join().unwrap().is_err());
        assert_eq!(recorder.settings(), original,
            "a failed final catch-up must not publish settings or shrink the source ring");
        let ram = recorder.ram.lock().unwrap();
        assert_eq!(ram.blocks.len(), 1);
        assert_eq!(ram.bytes, 1024);
        drop(ram);
        assert!(recorder.shutdown_and_wait(Duration::from_secs(2)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn background_spill_recovers_across_recorder_restart_and_keeps_legacy_file_untouched() {
        let dir = temp_dir("worker-restart");
        fs::create_dir_all(&dir).unwrap();
        let legacy = dir.join("flight-archive.sqlite");
        fs::write(&legacy, b"legacy archive fixture").unwrap();

        let recorder = PcodecRecorder::new(dir.clone());
        recorder.set_settings(RecorderSettings {
            disk_enabled: true,
            ..RecorderSettings::default()
        }).unwrap();
        let base_at = 1_800_000_000_000_u64;
        for sequence in 1..=TARGET_FRAMES as u64 {
            recorder.record(frame(sequence, base_at + sequence * 900));
            let deadline = Instant::now() + Duration::from_secs(2);
            while recorder.queued_bytes.load(Ordering::Acquire) != 0 {
                assert!(Instant::now() < deadline, "bounded ingress did not drain");
                thread::yield_now();
            }
        }
        assert!(recorder.shutdown_and_wait(Duration::from_secs(3)));
        let first_status = recorder.status().unwrap();
        assert_eq!(first_status.ram_frames, TARGET_FRAMES as u64);
        assert_eq!(first_status.disk_frames, TARGET_FRAMES as u64);
        let first_range = recorder.query_range(base_at, base_at + TARGET_FRAMES as u64 * 900, 360).unwrap();
        assert_eq!(first_range.frames.len(), TARGET_FRAMES);
        assert!(first_range.frames.iter().all(|frame|
            frame.get("recordingSession").and_then(Value::as_str).is_some()));

        let restarted = PcodecRecorder::new(dir.clone());
        let recovered = restarted.query_range(base_at, base_at + TARGET_FRAMES as u64 * 900, 360).unwrap();
        assert_eq!(recovered.frames, first_range.frames,
            "a cleanly spilled block must be readable after a new recorder session starts");
        assert!(restarted.shutdown_and_wait(Duration::from_secs(2)));
        assert_eq!(fs::read(&legacy).unwrap(), b"legacy archive fixture");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn one_timeline_scrubs_across_disk_only_and_hot_ram_blocks_without_duplicates() {
        let dir = temp_dir("tier-seam");
        fs::create_dir_all(&dir).unwrap();
        let recorder = PcodecRecorder::new(dir.clone());
        recorder.set_settings(RecorderSettings {
            disk_enabled: true,
            ..RecorderSettings::default()
        }).unwrap();
        let base_at = 1_800_000_000_000_u64;
        let epoch = recorder.epoch().to_owned();
        let encoded_size = |first: u64, last: u64| {
            let frames = (first..=last)
                .map(|sequence| {
                    serde_json::to_value(frame(sequence, base_at + sequence * 900).as_ref()).unwrap()
                })
                .collect::<Vec<_>>();
            pcodec_block::encode(&frames, &epoch).unwrap().bytes.len() as u64
        };
        let ram_capacity = encoded_size(1, TARGET_FRAMES as u64)
            .max(encoded_size(TARGET_FRAMES as u64 + 1, TARGET_FRAMES as u64 * 2));
        let send_range = |first: u64, last: u64| {
            for sequence in first..=last {
                recorder.record(frame(sequence, base_at + sequence * 900));
                let deadline = Instant::now() + Duration::from_secs(2);
                while recorder.queued_bytes.load(Ordering::Acquire) != 0 {
                    assert!(Instant::now() < deadline, "bounded Pcodec ingress did not drain");
                    thread::yield_now();
                }
            }
        };
        let wait_for_sealed = |expected_disk_frames| {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                let status = recorder.status().unwrap();
                if status.disk_frames >= expected_disk_frames
                    && status.ram_frames >= TARGET_FRAMES as u64
                {
                    return status;
                }
                assert!(Instant::now() < deadline, "background block spill did not complete");
                thread::sleep(Duration::from_millis(10));
            }
        };

        send_range(1, TARGET_FRAMES as u64);
        wait_for_sealed(TARGET_FRAMES as u64);
        recorder.ram.lock().unwrap().resize(ram_capacity);
        assert_eq!(recorder.ram.lock().unwrap().blocks.len(), 1);

        send_range(TARGET_FRAMES as u64 + 1, TARGET_FRAMES as u64 * 2);
        let status = wait_for_sealed(TARGET_FRAMES as u64 * 2);
        assert_eq!(status.ram_frames, TARGET_FRAMES as u64,
            "the RAM ring should keep only the newest complete block");
        assert_eq!(status.disk_frames, TARGET_FRAMES as u64 * 2);
        assert_eq!(recorder.ram.lock().unwrap().blocks.len(), 1);

        let first_at = base_at + 900;
        let last_at = base_at + TARGET_FRAMES as u64 * 2 * 900;
        let continuous = recorder.query_range(first_at, last_at, 360).unwrap();
        assert_eq!(continuous.frames.len(), TARGET_FRAMES * 2);
        assert!(!continuous.truncated);
        assert!(continuous.gaps.is_empty());
        assert_eq!(
            continuous.frames.iter().filter_map(|frame| frame["sequence"].as_u64())
                .collect::<std::collections::BTreeSet<_>>().len(),
            TARGET_FRAMES * 2,
            "overlap between disk and RAM must not duplicate a frame"
        );
        let disk_only = recorder.query_range(first_at, base_at + TARGET_FRAMES as u64 * 900, 360).unwrap();
        assert_eq!(disk_only.frames.len(), TARGET_FRAMES);
        let newest = recorder.query_range(
            base_at + (TARGET_FRAMES as u64 + 1) * 900,
            last_at,
            360,
        ).unwrap();
        assert_eq!(newest.frames.len(), TARGET_FRAMES);
        // Live page boundaries must cross the sealed disk/RAM seam exactly.
        let cursor = TARGET_FRAMES as u64 - 2;
        let page = recorder.frames_since(cursor, 4).unwrap();
        assert_eq!(page.iter().map(|row| row["sequence"].as_u64().unwrap()).collect::<Vec<_>>(),
            (cursor + 1..=cursor + 4).collect::<Vec<_>>());
        assert_eq!(recorder.frames_since(0, 1).unwrap()[0]["sequence"], 1);
        assert!(recorder.shutdown_and_wait(Duration::from_secs(3)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disk_write_failure_keeps_hot_ram_queryable_and_reports_a_limited_range() {
        let dir = temp_dir("disk-failure");
        fs::create_dir_all(&dir).unwrap();
        let database_path = dir.join("flight-recorder-pcodec.sqlite");
        fs::create_dir(&database_path).unwrap(); // deterministic unwritable database target
        let recorder = PcodecRecorder::new(dir.clone());
        recorder.set_settings(RecorderSettings {
            disk_enabled: true,
            ..RecorderSettings::default()
        }).unwrap();
        let base_at = 1_800_000_000_000_u64;
        for sequence in 1..=8 {
            recorder.record(frame(sequence, base_at + sequence * 900));
            let deadline = Instant::now() + Duration::from_secs(2);
            while recorder.queued_bytes.load(Ordering::Acquire) != 0 {
                assert!(Instant::now() < deadline, "bounded ingress did not drain");
                thread::yield_now();
            }
        }
        assert!(recorder.shutdown_and_wait(Duration::from_secs(3)));
        let status = recorder.status().unwrap();
        assert_eq!(status.ram_frames, 8);
        assert!(status.disk_frames == 0);
        assert!(status.last_error.is_some());
        let range = recorder.query_range(base_at, base_at + 8 * 900, 360).unwrap();
        assert_eq!(range.frames.len(), 8,
            "a disk failure must not hide the resident RAM block");
        assert!(range.truncated, "the unavailable disk tier must be reported to the UI");
        assert!(range.gaps.is_empty(),
            "an unavailable tier is reported as a bounded read, not fabricated as a sample gap");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sqlite_full_block_write_is_rolled_back_without_partial_index() {
        let dir = temp_dir("sqlite-full");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("flight-recorder-pcodec.sqlite");
        let connection = open_database(&path).unwrap();
        let page_count: i64 = connection.query_row("PRAGMA page_count", [], |row| row.get(0)).unwrap();
        connection.pragma_update(None, "max_page_count", page_count).unwrap();

        let base_at = 1_800_000_000_000_u64;
        let frames = (1..=TARGET_FRAMES as u64)
            .map(|sequence| serde_json::to_value(frame(sequence, base_at + sequence * 900).as_ref()).unwrap())
            .collect::<Vec<_>>();
        let block = pcodec_block::encode(&frames, "sqlite-full").unwrap();
        let settings = RecorderSettings { disk_enabled: true, ..RecorderSettings::default() };
        let error = write_disk_block(&connection, &path, &block, &settings)
            .expect_err("the bounded page limit must force an SQLite FULL failure");
        assert!(error.to_ascii_lowercase().contains("full"), "unexpected failure: {error}");
        let rows: i64 = connection.query_row("SELECT COUNT(*) FROM pcodec_blocks", [], |row| row.get(0)).unwrap();
        assert_eq!(rows, 0, "a full-disk transaction must not leave a partial indexed block");
        assert!(disk_file_bytes(&path) <= settings.disk_cap_bytes,
            "a failed full-disk write must remain within the configured cap");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disk_byte_cap_pressure_evicts_old_blocks_before_the_new_commit() {
        let dir = temp_dir("byte-pressure");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("flight-recorder-pcodec.sqlite");
        let settings = RecorderSettings {
            disk_enabled: true,
            retention_hours: 168,
            disk_cap_bytes: MIN_DISK_CAP,
            ..RecorderSettings::default()
        };
        let connection = open_database(&path).unwrap();
        let now = unix_ms();
        let old_at = now.saturating_sub(1_000);
        let old_payload = vec![0_u8; settings.disk_cap_bytes as usize - 2 * 1024 * 1024];
        connection.execute(
            "INSERT INTO pcodec_blocks
             (epoch,first_sequence,last_sequence,first_at,last_at,min_at,max_at,row_count,payload,payload_bytes)
             VALUES (?1,1,60,?2,?2,?2,?2,60,?3,?4)",
            params!["pressure-old", to_sql_i64(old_at).unwrap(), &old_payload, old_payload.len() as i64],
        ).unwrap();
        checkpoint_database(&connection).unwrap();
        let before = disk_file_bytes(&path);
        assert!(before.saturating_add(8 * 1024 * 1024) > settings.disk_cap_bytes,
            "the incoming block must create actual physical-file pressure");

        let room = make_disk_room(&connection, &path, &settings, 8 * 1024 * 1024);
        let after_room = disk_file_bytes(&path);
        let remaining: i64 = connection.query_row("SELECT COUNT(*) FROM pcodec_blocks", [], |row| row.get(0)).unwrap();
        let auto_vacuum: i64 = connection.query_row("PRAGMA auto_vacuum", [], |row| row.get(0)).unwrap();
        assert_eq!(auto_vacuum, 1, "new Pcodec databases must use FULL auto-vacuum so byte-cap eviction reclaims physical pages");
        assert!(room.is_ok(),
            "physical cap reclamation failed: before={before} after={after_room} rows={remaining} result={room:?}");
        assert_eq!(remaining, 0, "the oldest block must be removed before a pressured write");
        assert!(disk_file_bytes(&path) + 8 * 1024 * 1024 + SQLITE_WRITE_OVERHEAD
            <= settings.disk_cap_bytes);

        let frames = (1..=TARGET_FRAMES as u64)
            .map(|sequence| serde_json::to_value(frame(sequence, old_at + sequence * 900).as_ref()).unwrap())
            .collect::<Vec<_>>();
        let newest = pcodec_block::encode(&frames, "pressure-new").unwrap();
        write_disk_block(&connection, &path, &newest, &settings).unwrap();
        let (bytes, rows, blocks, _, _) = disk_status(&path).unwrap();
        assert_eq!((rows, blocks), (TARGET_FRAMES as u64, 1));
        assert!(bytes <= settings.disk_cap_bytes,
            "physical database plus SQLite sidecars must stay under the configured cap");
        drop(connection);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disk_time_query_prefers_blocks_near_window_center_when_bounded() {
        let dir = temp_dir("disk-center-query");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("flight-recorder-pcodec.sqlite");
        let connection = open_database(&path).unwrap();
        let base = 1_800_000_000_000_i64;
        let payload = vec![0_u8; 16];
        for sequence in 1_i64..=140 {
            let at = base + sequence * 1_000;
            connection.execute(
                "INSERT INTO pcodec_blocks
                 (epoch,first_sequence,last_sequence,first_at,last_at,min_at,max_at,row_count,payload,payload_bytes)
                 VALUES (?1,?2,?2,?3,?3,?3,?3,1,?4,?5)",
                params!["epoch", sequence, at, &payload, payload.len() as i64],
            ).unwrap();
        }
        drop(connection);

        let (blocks, limited) = read_disk_blocks_for_time(
            &path,
            (base + 1_000) as u64,
            (base + 140_000) as u64,
            MAX_QUERY_BLOCKS,
            MAX_QUERY_BLOCK_BYTES,
        ).unwrap();
        assert!(limited);
        assert_eq!(blocks.len(), MAX_QUERY_BLOCKS);
        let mut sequences = blocks.iter().map(|block| block.info.first_sequence).collect::<Vec<_>>();
        sequences.sort_unstable();
        assert_eq!(sequences.first(), Some(&7));
        assert_eq!(sequences.last(), Some(&134));
        assert!(blocks.iter().any(|block| block.info.first_sequence == 70));
        assert!(blocks.iter().any(|block| block.info.first_sequence == 71));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disk_spill_restart_retention_and_clear_are_isolated_to_new_path() {
        let dir = temp_dir("disk");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("flight-recorder-pcodec.sqlite");
        let settings = RecorderSettings {
            disk_enabled: true,
            retention_hours: 168,
            disk_cap_bytes: 16 * 1024 * 1024,
            ram_budget_bytes: 16 * 1024 * 1024,
        };
        let connection = open_database(&path).unwrap();
        let frames = (1..=60).map(|sequence| serde_json::json!({
            "sequence": sequence, "capturedAt": 1_800_000_000_000_u64 + sequence * 900,
            "capturedMonoMs": sequence * 900, "cpu": sequence as f64 / 13.0,
        })).collect::<Vec<_>>();
        let block = pcodec_block::encode(&frames, "disk-epoch").unwrap();
        write_disk_block(&connection, &path, &block, &settings).unwrap();
        drop(connection);
        let (recovered, limited) = read_disk_blocks_for_time(
            &path,
            1_800_000_000_000,
            1_800_000_100_000,
            8,
            MAX_QUERY_BLOCK_BYTES,
        ).unwrap();
        assert_eq!(recovered.len(), 1);
        assert!(!limited);
        let (over_budget, limited) = read_disk_blocks_for_time(
            &path,
            1_800_000_000_000,
            1_800_000_100_000,
            8,
            0,
        ).unwrap();
        assert!(over_budget.is_empty());
        assert!(limited, "the index length check should stop before allocating an oversized BLOB");
        let decoded = pcodec_block::decode(&recovered[0].bytes).unwrap();
        assert_eq!(decoded.info, block.info);
        let (bytes, disk_frames, blocks, oldest, newest) = disk_status(&path).unwrap();
        assert!(bytes <= settings.disk_cap_bytes);
        assert_eq!((disk_frames, blocks), (60, 1));
        assert!(oldest.is_some() && newest.is_some());
        let connection = open_database(&path).unwrap();
        let before_week_expiry = block.info.max_at + 167 * 3_600_000;
        prune_disk(&connection, &path, &settings, before_week_expiry).unwrap();
        assert_eq!(disk_status(&path).unwrap().1, 60,
            "accelerated 167-hour age must remain inside the selected seven-day window");
        let after_week_expiry = block.info.max_at + 169 * 3_600_000;
        prune_disk(&connection, &path, &settings, after_week_expiry).unwrap();
        assert_eq!(disk_status(&path).unwrap().1, 0,
            "accelerated age beyond seven days should prune the old block");
        drop(connection);
        let connection = open_database(&path).unwrap();
        connection.execute("DELETE FROM pcodec_blocks", []).unwrap();
        checkpoint_database(&connection).unwrap();
        assert_eq!(disk_status(&path).unwrap().2, 0);
        drop(connection);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sequence_gap_reporting_is_epoch_qualified_and_never_fills_missing_rows() {
        let frames = vec![
            serde_json::json!({"recordingSession":"a","sequence":1,"capturedAt":100}),
            serde_json::json!({"recordingSession":"a","sequence":3,"capturedAt":300}),
            serde_json::json!({"recordingSession":"b","sequence":1,"capturedAt":150}),
        ];
        let gaps = sequence_gaps(&frames);
        assert_eq!(gaps.len(), 1);
        assert_eq!(gaps[0].missing_frames, Some(1));
        assert_eq!((gaps[0].start_at, gaps[0].end_at), (100, 300));
    }
}
