//! Opt-in, local-only Flight Recorder archive. The primary process sampler
//! never interacts with SQLite, filesystem paths or compression.
//! A bounded second channel copies compact historical frames to a dedicated
//! writer. Unsealed frames live in a crash-recoverable SQLite WAL table;
//! 60-frame groups are sealed into independently decoded Zstd-1 blocks.
//! All archive reads are bounded; the 360-frame RAM recorder is authoritative.
use crate::monitor_history::HistoryFrame;
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, AtomicU64, Ordering};
use std::sync::{
    Arc, Mutex,
    mpsc::{self, RecvTimeoutError, SyncSender},
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use std::{fs, thread};

const CHUNK_FRAMES: i64 = 60;
const MAX_FRAME_BYTES: usize = 262_144;
const MAX_BLOCK_BYTES: usize = 4 * 1024 * 1024;
const MAX_QUERY_BYTES: usize = 8 * 1024 * 1024;
// Task's SQLite pending journal is an independently recoverable bounded
// record of the last <60 frames. Compress each eligible JSON payload BEFORE
// it enters SQLite/WAL: fewer bytes written to the user's system drive.
// Chunk Zstd format stays unchanged. The magic cannot prefix a JSON object.
const PENDING_MAGIC: &[u8; 8] = b"TASKPZ1\0";
const PENDING_HEADER_BYTES: usize = 8 + 4 + 32;
const PENDING_MIN_COMPRESS: usize = 1024;

fn encode_pending_json(raw: Vec<u8>) -> Result<Vec<u8>, String> {
    if raw.len() > MAX_FRAME_BYTES {
        return Err("One historical recording exceeded the frame size limit.".into());
    }
    if raw.len() < PENDING_MIN_COMPRESS {
        return Ok(raw);
    }
    // Only opt-in archival writer calls this. No disk compression or hashing
    // happens on the native process sampler or when recording is disabled.
    let compressed = zstd::bulk::compress(&raw, 1).map_err(db_error)?;
    if compressed.len().saturating_add(PENDING_HEADER_BYTES) >= raw.len() {
        return Ok(raw); // Avoid expansion for incompressible/small frames.
    }
    let mut output = Vec::with_capacity(PENDING_HEADER_BYTES + compressed.len());
    output.extend_from_slice(PENDING_MAGIC);
    output.extend_from_slice(&(raw.len() as u32).to_le_bytes());
    output.extend_from_slice(&Sha256::digest(&raw));
    output.extend_from_slice(&compressed);
    Ok(output)
}

fn decode_pending_json(payload: Vec<u8>) -> Result<Vec<u8>, String> {
    if !payload.starts_with(PENDING_MAGIC) {
        if payload.len() > MAX_FRAME_BYTES {
            return Err("One historical recording exceeded the frame size limit.".into());
        }
        return Ok(payload); // Legacy crash journal: plain JSON, no migration.
    }
    if payload.len() < PENDING_HEADER_BYTES {
        return Err("Truncated compressed historical journal frame.".into());
    }
    let raw_len = u32::from_le_bytes(payload[8..12].try_into().map_err(db_error)?) as usize;
    if raw_len == 0 || raw_len > MAX_FRAME_BYTES {
        return Err("Compressed historical frame exceeded decode budget.".into());
    }
    let raw =
        zstd::bulk::decompress(&payload[PENDING_HEADER_BYTES..], raw_len).map_err(db_error)?;
    if raw.len() != raw_len || Sha256::digest(&raw).as_slice() != &payload[12..44] {
        return Err("Compressed historical journal frame checksum mismatch.".into());
    }
    Ok(raw)
}
// Arc<HistoryFrame> messages share the RAM-ring payload. Doubling from 8
// to 16 only reserves pointer slots; it meaningfully improves tolerance of
// brief Windows SQLite/WAL stalls without cloning any sensor/process data.
const MAX_ARCHIVE_QUEUE: usize = 16;
const STATE_DISABLED: u8 = 0;
const STATE_ENABLING: u8 = 1;
const STATE_ENABLED: u8 = 2;
const DEFAULT_QUOTA: i64 = 512 * 1024 * 1024;
const SEVEN_DAYS_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// Historical overview size is display bounded, not proportional to the
/// raw sample count. Missing bucket measurements remain explicit nulls.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveOverviewBucket {
    pub index: i64,
    pub first_at: i64,
    pub last_at: i64,
    pub frames: i64,
    pub cpu_min: Option<f64>,
    pub cpu_max: Option<f64>,
    pub memory_min: Option<f64>,
    pub memory_max: Option<f64>,
    pub io_max: Option<f64>,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct OverviewSample {
    cpu: Option<f64>,
    used_memory: Option<u64>,
    total_memory: Option<u64>,
    total_io_bytes_per_sec: Option<u64>,
}
#[derive(Default)]
struct BlockSummary {
    cpu_min: Option<f64>,
    cpu_max: Option<f64>,
    memory_min: Option<f64>,
    memory_max: Option<f64>,
    io_max: Option<f64>,
}
fn observe(min: &mut Option<f64>, max: &mut Option<f64>, value: f64) {
    if !value.is_finite() || value < 0. {
        return;
    }
    *min = Some(min.map_or(value, |v| v.min(value)));
    *max = Some(max.map_or(value, |v| v.max(value)));
}
impl BlockSummary {
    fn add(&mut self, sample: &OverviewSample) {
        self.add_values(
            sample.cpu,
            match (sample.used_memory, sample.total_memory) {
                (Some(used), Some(total)) if total > 0 => Some(used as f64 / total as f64 * 100.),
                _ => None,
            },
            sample.total_io_bytes_per_sec.map(|v| v as f64),
        );
    }
    fn add_values(&mut self, cpu: Option<f64>, memory: Option<f64>, io: Option<f64>) {
        if let Some(cpu) = cpu {
            observe(&mut self.cpu_min, &mut self.cpu_max, cpu);
        }
        if let Some(memory) = memory {
            observe(&mut self.memory_min, &mut self.memory_max, memory);
        }
        if let Some(io) = io
            && io.is_finite()
            && io >= 0.
        {
            self.io_max = Some(self.io_max.unwrap_or(0.).max(io));
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveStatus {
    pub enabled: bool,
    pub oldest_at: Option<i64>,
    pub newest_at: Option<i64>,
    pub frames: i64,
    pub chunks: i64,
    pub pending_frames: i64,
    pub payload_bytes: i64,
    pub disk_bytes: u64,
    pub dropped_for_backpressure: u64,
    pub last_error: Option<String>,
    pub retention_days: u32,
    pub quota_bytes: u64,
}
impl ArchiveStatus {
    fn empty(enabled: bool, dropped: u64, error: Option<String>) -> Self {
        Self {
            enabled,
            oldest_at: None,
            newest_at: None,
            frames: 0,
            chunks: 0,
            pending_frames: 0,
            payload_bytes: 0,
            disk_bytes: 0,
            dropped_for_backpressure: dropped,
            last_error: error,
            retention_days: 7,
            quota_bytes: DEFAULT_QUOTA as u64,
        }
    }
}
#[derive(Clone)]
pub struct RecorderArchive {
    inner: Arc<Inner>,
}
struct Inner {
    state: AtomicU8,
    /// Serialize enable/disable transitions, including a full worker join,
    /// so rapid UI toggles cannot orphan a detached archive writer.
    lifecycle: Mutex<()>,
    dropped: Arc<AtomicU64>,
    error: Arc<Mutex<Option<String>>>,
    sender: Mutex<Option<SyncSender<ArchiveMessage>>>,
    writer: Mutex<Option<thread::JoinHandle<()>>>,
    path: PathBuf,
    session: String,
}
struct WriterContext {
    dropped: Arc<AtomicU64>,
    error: Arc<Mutex<Option<String>>>,
    path: PathBuf,
    session: String,
}
impl Drop for Inner {
    fn drop(&mut self) {
        // Worker only holds its independent WriterContext, not Inner:
        // there is no Arc<Inner> -> sender -> worker -> Arc<Inner> cycle.
        // Drain channel and finalize WAL before releasing the final archive
        // handle, even on Windows where open handles prevent file deletion.
        if let Ok(sender) = self.sender.get_mut() {
            sender.take();
        }
        if let Ok(writer) = self.writer.get_mut()
            && let Some(handle) = writer.take()
        {
            let _ = handle.join();
        }
    }
}
enum ArchiveMessage {
    Frame(Arc<HistoryFrame>),
    PersistEnabled {
        value: bool,
        reply: mpsc::Sender<Result<(), String>>,
    },
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum EnqueueOutcome {
    Accepted,
    Dropped,
    Disabled,
}
fn db_error(error: impl std::fmt::Display) -> String {
    format!("Local recording archive: {error}")
}
fn timestamp_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u128::from(u64::MAX)) as u64
}
fn connect(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(db_error)?;
    }
    let conn = Connection::open(path).map_err(db_error)?;
    conn.busy_timeout(Duration::from_millis(1500))
        .map_err(db_error)?;
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(db_error)?;
    conn.pragma_update(None, "synchronous", "FULL")
        .map_err(db_error)?;
    // SQLite's default page cache can be multiple megabytes *per handle*.
    // The archive is sequential; 512 KiB is enough for these short batches.
    conn.execute_batch(
        "PRAGMA cache_size=-512;
         PRAGMA mmap_size=0;
         PRAGMA wal_autocheckpoint=256;",
    )
    .map_err(db_error)?;
    conn.execute_batch(
        "PRAGMA auto_vacuum=INCREMENTAL;
         CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY, value TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS sessions(
             id TEXT PRIMARY KEY,started_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS pending(
             session TEXT NOT NULL,sequence INTEGER NOT NULL,captured_at INTEGER NOT NULL,
             payload BLOB NOT NULL,cpu REAL,memory_percent REAL,process_io REAL,
             PRIMARY KEY(session,sequence)
         );
         CREATE INDEX IF NOT EXISTS pending_time_idx ON pending(captured_at);
         CREATE TABLE IF NOT EXISTS chunks(
             id INTEGER PRIMARY KEY,session TEXT NOT NULL,first_sequence INTEGER NOT NULL,
             last_sequence INTEGER NOT NULL,first_at INTEGER NOT NULL,last_at INTEGER NOT NULL,
             frames INTEGER NOT NULL, raw_size INTEGER NOT NULL,sha256 BLOB NOT NULL,
             payload BLOB NOT NULL, UNIQUE(session,first_sequence)
         );
         CREATE INDEX IF NOT EXISTS chunks_time_idx ON chunks(first_at,last_at);
          CREATE INDEX IF NOT EXISTS chunks_session_idx ON chunks(session,first_sequence);
          CREATE TABLE IF NOT EXISTS rollups(
              session TEXT NOT NULL,first_sequence INTEGER NOT NULL,
              first_at INTEGER NOT NULL,last_at INTEGER NOT NULL,frames INTEGER NOT NULL,
              cpu_min REAL,cpu_max REAL,memory_min REAL,memory_max REAL,io_max REAL,
              PRIMARY KEY(session,first_sequence)
          );
          CREATE INDEX IF NOT EXISTS rollups_time_idx ON rollups(first_at,last_at);",
    )
    .map_err(db_error)?;
    // Upgrade V5 archives in-place, without decoding their historical
    // compressed payloads. Only the writer path performs this migration.
    let columns: Vec<String> = {
        let mut statement = conn
            .prepare("PRAGMA table_info(pending)")
            .map_err(db_error)?;
        statement
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(db_error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db_error)?
    };
    for name in ["cpu", "memory_percent", "process_io"] {
        if !columns.iter().any(|column| column == name) {
            conn.execute_batch(&format!("ALTER TABLE pending ADD COLUMN {name} REAL;"))
                .map_err(db_error)?;
        }
    }
    Ok(conn)
}
fn connect_reader(path: &Path) -> Result<Connection, String> {
    let conn =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(db_error)?;
    conn.busy_timeout(Duration::from_millis(100))
        .map_err(db_error)?;
    conn.execute_batch("PRAGMA cache_size=-256; PRAGMA mmap_size=0;")
        .map_err(db_error)?;
    Ok(conn)
}
fn enabled_on_disk(path: &Path) -> bool {
    if !path.exists() {
        return false;
    }
    // A status read at startup must not open a write connection or run
    // schema migrations/checkpoints. For an existing uncheckpointed WAL,
    // SQLite may itself need a -shm sidecar to read it; do not use the
    // "immutable" flag because that can ignore uncheckpointed state.
    match connect_reader(path).and_then(|conn| {
        conn.query_row("SELECT value FROM settings WHERE name='enabled'", [], |r| {
            r.get::<_, String>(0)
        })
        .optional()
        .map_err(db_error)
    }) {
        Ok(Some(value)) => value == "1",
        _ => false,
    }
}
fn store_enabled_on(conn: &Connection, enabled: bool) -> Result<(), String> {
    conn.execute(
        "INSERT INTO settings(name,value) VALUES('enabled',?1)
          ON CONFLICT(name) DO UPDATE SET value=excluded.value",
        [if enabled { "1" } else { "0" }],
    )
    .map_err(db_error)?;
    Ok(())
}
fn store_enabled(path: &Path, enabled: bool) -> Result<(), String> {
    let conn = connect(path)?;
    store_enabled_on(&conn, enabled)
}
impl RecorderArchive {
    pub fn new(path: PathBuf) -> Self {
        let enabled = enabled_on_disk(&path);
        let session = format!("{}-{}", timestamp_ms(), std::process::id());
        let inner = Arc::new(Inner {
            state: AtomicU8::new(if enabled {
                STATE_ENABLED
            } else {
                STATE_DISABLED
            }),
            lifecycle: Mutex::new(()),
            dropped: Arc::new(AtomicU64::new(0)),
            error: Arc::new(Mutex::new(None)),
            sender: Mutex::new(None),
            writer: Mutex::new(None),
            path,
            session,
        });
        let archive = Self { inner };
        if enabled && let Err(error) = archive.start_writer() {
            archive.inner.state.store(STATE_DISABLED, Ordering::Release);
            if let Ok(mut state) = archive.inner.error.lock() {
                *state = Some(error);
            }
        }
        archive
    }
    /// Zero archive threads or channel allocations when disk recording is
    /// disabled for a new installation. Initialize once on first opt-in.
    fn start_writer(&self) -> Result<(), String> {
        let mut guard = self
            .inner
            .sender
            .lock()
            .map_err(|_| "Recorder writer state unavailable".to_string())?;
        if guard.is_some() {
            return Ok(());
        }
        let (sender, receiver) = mpsc::sync_channel(MAX_ARCHIVE_QUEUE);
        let worker = WriterContext {
            dropped: Arc::clone(&self.inner.dropped),
            error: Arc::clone(&self.inner.error),
            path: self.inner.path.clone(),
            session: self.inner.session.clone(),
        };
        let join = thread::Builder::new()
            .name("task-recorder-archive".into())
            .stack_size(512 * 1024)
            .spawn(move || {
                let mut buffered = Vec::with_capacity(MAX_ARCHIVE_QUEUE);
                let mut connection: Option<Connection> = None;
                // Count durable journal records rather than reloading all
                // pending BLOBs after every tiny writer batch.
                let mut pending_count: Option<usize> = None;
                let mut last_flush = Instant::now();
                loop {
                    match receiver.recv_timeout(Duration::from_secs(2)) {
                        Ok(ArchiveMessage::Frame(frame)) => {
                            if buffered.len() >= MAX_ARCHIVE_QUEUE {
                                worker.dropped.fetch_add(1, Ordering::Relaxed);
                            } else {
                                buffered.push(frame);
                            }
                        }
                        Ok(ArchiveMessage::PersistEnabled { value, reply }) => {
                            let flush_error =
                                flush(&worker, &mut buffered, &mut connection, &mut pending_count)
                                    .err();
                            let result = match persist_setting(&worker, value, &mut connection) {
                                Ok(()) => {
                                    if let Some(error) = flush_error {
                                        set_error(&worker, error);
                                    }
                                    Ok(())
                                }
                                Err(error) => {
                                    let error = match flush_error {
                                        Some(flush_error) => format!("{flush_error}; {error}"),
                                        None => error,
                                    };
                                    set_error(&worker, error.clone());
                                    Err(error)
                                }
                            };
                            let _ = reply.send(result);
                            last_flush = Instant::now();
                        }
                        Err(RecvTimeoutError::Timeout) => {}
                        Err(RecvTimeoutError::Disconnected) => {
                            let _ =
                                flush(&worker, &mut buffered, &mut connection, &mut pending_count);
                            break;
                        }
                    }
                    if !buffered.is_empty()
                        && (buffered.len() >= 3 || last_flush.elapsed() >= Duration::from_secs(2))
                    {
                        let _ = flush(&worker, &mut buffered, &mut connection, &mut pending_count);
                        last_flush = Instant::now();
                    }
                }
            })
            .map_err(db_error)?;
        if let Ok(mut writer) = self.inner.writer.lock() {
            *writer = Some(join);
        }
        *guard = Some(sender);
        Ok(())
    }
    pub fn enabled(&self) -> bool {
        self.inner.state.load(Ordering::Acquire) != STATE_DISABLED
    }
    /// Close the sender to drain already accepted frames, wait for the worker
    /// to flush and drop SQLite, and release its reserved thread stack.
    /// Never hold the sender mutex while waiting for the worker to join.
    fn stop_writer(&self) -> Result<(), String> {
        let sender = self
            .inner
            .sender
            .lock()
            .map_err(|_| "Recorder writer state unavailable".to_string())?
            .take();
        drop(sender);
        let worker = self
            .inner
            .writer
            .lock()
            .map_err(|_| "Recorder worker state unavailable".to_string())?
            .take();
        if let Some(join) = worker {
            join.join()
                .map_err(|_| "Recorder archive writer panicked".to_string())?;
        }
        Ok(())
    }
    /// Process-exit drain. Serialized with `set_enabled` through the lifecycle
    /// lock, so an exit can never interleave with a user toggle: mark the archive
    /// disabled (no new frame is accepted), then close the sender and join the
    /// writer so frames already accepted are flushed and SQLite is dropped before
    /// the process dies. Idempotent: a second call on any other exit path is a
    /// no-op that cannot panic or double-join. The persisted opt-in is left
    /// untouched, so a user's recording preference survives the exit.
    pub fn shutdown(&self) -> Result<(), String> {
        let _lifecycle = self
            .inner
            .lifecycle
            .lock()
            .map_err(|_| "Recorder lifecycle state unavailable".to_string())?;
        self.inner.state.store(STATE_DISABLED, Ordering::Release);
        self.stop_writer()
    }
    pub fn enqueue(&self, frame: Arc<HistoryFrame>) {
        let _ = self.try_enqueue(frame);
    }
    pub(crate) fn try_enqueue(&self, frame: Arc<HistoryFrame>) -> EnqueueOutcome {
        if !self.enabled() {
            return EnqueueOutcome::Disabled;
        }
        let Ok(guard) = self.inner.sender.lock() else {
            self.inner.dropped.fetch_add(1, Ordering::Relaxed);
            return EnqueueOutcome::Dropped;
        };
        if !self.enabled() {
            return EnqueueOutcome::Disabled;
        }
        if let Some(sender) = guard.as_ref()
            && sender.try_send(ArchiveMessage::Frame(frame)).is_ok()
        {
            return EnqueueOutcome::Accepted;
        }
        self.inner.dropped.fetch_add(1, Ordering::Relaxed);
        EnqueueOutcome::Dropped
    }
    fn persist_enabled(&self, value: bool) -> Result<(), String> {
        let sender = self
            .inner
            .sender
            .lock()
            .map_err(|_| "Recorder writer state unavailable".to_string())?
            .clone();
        if let Some(sender) = sender {
            let (reply, response) = mpsc::channel();
            if sender
                .send(ArchiveMessage::PersistEnabled { value, reply })
                .is_ok()
            {
                return response.recv().map_err(|_| {
                    "Recorder archive writer stopped before persisting the setting".to_string()
                })?;
            }
        }
        store_enabled(&self.inner.path, value)
    }
    pub fn set_enabled(&self, enabled: bool) -> Result<(), String> {
        let _lifecycle = self
            .inner
            .lifecycle
            .lock()
            .map_err(|_| "Recorder lifecycle state unavailable".to_string())?;
        // In particular, disabling recording on a fresh install must not
        // create an otherwise unnecessary local SQLite database.
        if self.enabled() == enabled {
            return Ok(());
        }
        if enabled {
            self.inner.state.store(STATE_ENABLING, Ordering::Release);
            if let Err(error) = store_enabled(&self.inner.path, true) {
                self.inner.state.store(STATE_DISABLED, Ordering::Release);
                return Err(error);
            }
            if let Err(error) = self.start_writer() {
                self.inner.state.store(STATE_DISABLED, Ordering::Release);
                return match store_enabled(&self.inner.path, false) {
                    Ok(()) => Err(error),
                    Err(rollback) => Err(format!(
                        "{error}; the persisted opt-in could not be rolled back: {rollback}"
                    )),
                };
            }
            self.inner.state.store(STATE_ENABLED, Ordering::Release);
            return Ok(());
        }
        self.persist_enabled(false)?;
        self.inner.state.store(STATE_DISABLED, Ordering::Release);
        self.stop_writer()
    }
    pub fn status(&self) -> Result<ArchiveStatus, String> {
        let enabled = self.enabled();
        let dropped = self.inner.dropped.load(Ordering::Relaxed);
        let error = self.inner.error.lock().ok().and_then(|g| g.clone());
        let mut result = ArchiveStatus::empty(enabled, dropped, error);
        if !self.inner.path.exists() {
            return Ok(result);
        }
        let conn = connect_reader(&self.inner.path)?;
        let (chunks, chunk_frames, bytes, oldest, newest): (
            i64,
            i64,
            i64,
            Option<i64>,
            Option<i64>,
        ) = conn
            .query_row(
                "SELECT count(*),coalesce(sum(frames),0),coalesce(sum(length(payload)),0),
                    min(first_at),max(last_at) FROM chunks",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .map_err(db_error)?;
        let (pending, pending_bytes, pmin, pmax): (i64, i64, Option<i64>, Option<i64>) = conn
            .query_row(
                "SELECT count(*),coalesce(sum(length(payload)),0),
                    min(captured_at),max(captured_at) FROM pending",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .map_err(db_error)?;
        result.chunks = chunks;
        result.pending_frames = pending;
        result.frames = chunk_frames.saturating_add(pending);
        result.payload_bytes = bytes.saturating_add(pending_bytes);
        result.oldest_at = [oldest, pmin].into_iter().flatten().min();
        result.newest_at = [newest, pmax].into_iter().flatten().max();
        for file in [
            &self.inner.path,
            &self.inner.path.with_extension("sqlite-wal"),
            &self.inner.path.with_extension("sqlite-shm"),
        ] {
            result.disk_bytes = result
                .disk_bytes
                .saturating_add(fs::metadata(file).map(|m| m.len()).unwrap_or(0));
        }
        Ok(result)
    }
    /// Historical time-window query. SQLite narrows the compressed chunks
    /// before decompression. Always bound the decoded payload and returned
    /// frame count; the frontend never receives entire days of raw samples.
    pub fn range(
        &self,
        start_at: i64,
        end_at: i64,
        limit: usize,
    ) -> Result<Vec<serde_json::Value>, String> {
        if end_at < start_at || end_at.saturating_sub(start_at) > 86_400_000 {
            return Err("Choose a valid historical interval of at most 24 hours.".into());
        }
        let limit = limit.clamp(1, 360);
        if !self.inner.path.exists() {
            return Ok(Vec::new());
        }
        let conn = connect_reader(&self.inner.path)?;
        let mut output = Vec::new();
        let mut decoded = 0usize;
        {
            let mut query = conn
                .prepare(
                    "SELECT session,raw_size,sha256,payload FROM chunks
                 WHERE first_at<=?2 AND last_at>=?1
                 ORDER BY first_at DESC LIMIT 40",
                )
                .map_err(db_error)?;
            let chunks = query
                .query_map(params![start_at, end_at], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, usize>(1)?,
                        r.get::<_, Vec<u8>>(2)?,
                        r.get::<_, Vec<u8>>(3)?,
                    ))
                })
                .map_err(db_error)?;
            for chunk in chunks {
                let (session, raw_size, sha, payload) = chunk.map_err(db_error)?;
                if raw_size > MAX_BLOCK_BYTES || raw_size > MAX_QUERY_BYTES.saturating_sub(decoded)
                {
                    return Err("Historical query exceeded the bounded decode budget.".into());
                }
                let raw = zstd::bulk::decompress(&payload, raw_size).map_err(db_error)?;
                if raw.len() != raw_size || Sha256::digest(&raw).as_slice() != sha.as_slice() {
                    return Err("Historical recording checksum mismatch. The affected block is unavailable.".into());
                }
                decoded += raw.len();
                // Direct JSON array parse wins measured seek benchmarks over
                // a two-pass RawValue+header parse on this Windows build.
                // Avoid CPU-costly re-reading of the same nested records.
                let frames: Vec<serde_json::Value> =
                    serde_json::from_slice(&raw).map_err(db_error)?;
                for mut frame in frames {
                    let at = frame["capturedAt"].as_i64().unwrap_or(-1);
                    if at >= start_at && at <= end_at {
                        if let serde_json::Value::Object(ref mut map) = frame {
                            map.insert("recordingSession".into(), session.clone().into());
                        }
                        output.push(frame);
                    }
                }
                // Chunks are ordered newest first. Stop decompressing old
                // blocks after satisfying the window. A few extra frames
                // allow pending journal data to supersede rolled blocks.
                if output.len() >= limit.saturating_add(CHUNK_FRAMES as usize) {
                    break;
                }
            }
        }
        {
            let mut query = conn
                .prepare(
                    "SELECT session,payload FROM pending WHERE captured_at>=?1 AND captured_at<=?2
                 ORDER BY captured_at DESC LIMIT 360",
                )
                .map_err(db_error)?;
            let rows = query
                .query_map(params![start_at, end_at], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
                })
                .map_err(db_error)?;
            for row in rows {
                let (session, encoded) = row.map_err(db_error)?;
                let raw = decode_pending_json(encoded)?;
                decoded = decoded.saturating_add(raw.len());
                if decoded > MAX_QUERY_BYTES {
                    return Err("Historical query exceeded the bounded decode budget.".into());
                }
                let mut frame: serde_json::Value =
                    serde_json::from_slice(&raw).map_err(db_error)?;
                if let serde_json::Value::Object(ref mut map) = frame {
                    map.insert("recordingSession".into(), session.into());
                }
                output.push(frame);
            }
        }
        // Process-local monotonic values reset on restart. Never join/sort
        // distinct session clocks; within a session prefer monotonic order.
        output.sort_by(|a, b| {
            if a["recordingSession"] == b["recordingSession"]
                && let (Some(left), Some(right)) =
                    (a["capturedMonoMs"].as_u64(), b["capturedMonoMs"].as_u64())
                && left > 0
                && right > 0
            {
                return left
                    .cmp(&right)
                    .then_with(|| a["sequence"].as_u64().cmp(&b["sequence"].as_u64()));
            }
            a["capturedAt"]
                .as_i64()
                .cmp(&b["capturedAt"].as_i64())
                .then_with(|| a["sequence"].as_u64().cmp(&b["sequence"].as_u64()))
        });
        // A committed block and a journal row may both be observed when a
        // background seal commits between our independent SQL SELECTs.
        let mut seen = HashSet::new();
        output.retain(|frame| {
            seen.insert((
                frame["recordingSession"].as_str().unwrap_or("").to_owned(),
                frame["sequence"].as_u64().unwrap_or(0),
            ))
        });
        if output.len() > limit {
            output = output.split_off(output.len() - limit);
        }
        Ok(output)
    }
    /// Pixel-bounded overview: SQLite aggregates precomputed exact per-block
    /// extrema without decompressing entire historical archives or shipping
    /// thousands of raw process/sensor objects to React.
    pub fn overview(
        &self,
        start_at: i64,
        end_at: i64,
        buckets: usize,
    ) -> Result<Vec<ArchiveOverviewBucket>, String> {
        if start_at < 0 || end_at <= start_at || end_at - start_at > 30 * SEVEN_DAYS_MS / 7 {
            return Err("Choose a valid overview interval of at most 30 days.".into());
        }
        let count = buckets.clamp(1, 512);
        if !self.inner.path.exists() {
            return Ok(Vec::new());
        }
        let width = ((end_at - start_at).saturating_add(count as i64 - 1) / count as i64).max(1);
        let conn = connect_reader(&self.inner.path)?;
        let mut statement = conn
            .prepare(
                "SELECT min(?4-1,max(0,(first_at-?1)/?3)) AS bucket,
                min(first_at),max(last_at),sum(frames),
                min(cpu_min),max(cpu_max),min(memory_min),max(memory_max),
                max(io_max)
             FROM rollups WHERE last_at>=?1 AND first_at<=?2
             GROUP BY bucket ORDER BY bucket LIMIT ?4",
            )
            .map_err(db_error)?;
        let iter = statement
            .query_map(params![start_at, end_at, width, count as i64], |r| {
                Ok(ArchiveOverviewBucket {
                    index: r.get(0)?,
                    first_at: r.get(1)?,
                    last_at: r.get(2)?,
                    frames: r.get(3)?,
                    cpu_min: r.get(4)?,
                    cpu_max: r.get(5)?,
                    memory_min: r.get(6)?,
                    memory_max: r.get(7)?,
                    io_max: r.get(8)?,
                })
            })
            .map_err(db_error)?;
        iter.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }
}
fn set_error(inner: &WriterContext, error: String) {
    if let Ok(mut state) = inner.error.lock() {
        *state = Some(error);
    }
}
fn flush(
    inner: &WriterContext,
    buffer: &mut Vec<Arc<HistoryFrame>>,
    connection: &mut Option<Connection>,
    pending_count: &mut Option<usize>,
) -> Result<(), String> {
    if buffer.is_empty() {
        return Ok(());
    }
    let outcome = (|| {
        if connection.is_none() {
            *connection = Some(connect(&inner.path)?);
        }
        if pending_count.is_none() {
            let count: i64 = connection
                .as_ref()
                .expect("writer connection initialized")
                .query_row(
                    "SELECT count(*) FROM pending WHERE session=?1",
                    [&inner.session],
                    |row| row.get(0),
                )
                .map_err(db_error)?;
            *pending_count = Some(usize::try_from(count).map_err(db_error)?);
        }
        flush_inner(
            connection.as_mut().expect("writer connection initialized"),
            inner,
            buffer,
            pending_count.as_mut().expect("journal count initialized"),
        )
    })();
    match outcome {
        Ok(()) => {
            buffer.clear();
            if let Ok(mut state) = inner.error.lock() {
                *state = None;
            }
            Ok(())
        }
        Err(error) => {
            *connection = None;
            *pending_count = None;
            set_error(inner, error.clone());
            // Under permanent read-only disk, do not grow unbounded memory.
            if buffer.len() > MAX_ARCHIVE_QUEUE {
                let lost = buffer.len() - MAX_ARCHIVE_QUEUE;
                buffer.drain(0..lost);
                inner.dropped.fetch_add(lost as u64, Ordering::Relaxed);
            }
            Err(error)
        }
    }
}
fn persist_setting(
    inner: &WriterContext,
    value: bool,
    connection: &mut Option<Connection>,
) -> Result<(), String> {
    if connection.is_none() {
        *connection = Some(connect(&inner.path)?);
    }
    store_enabled_on(
        connection.as_ref().expect("writer connection initialized"),
        value,
    )
}
fn flush_inner(
    conn: &mut Connection,
    inner: &WriterContext,
    buffer: &[Arc<HistoryFrame>],
    pending_count: &mut usize,
) -> Result<(), String> {
    let tx = conn.transaction().map_err(db_error)?;
    tx.execute(
        "INSERT OR IGNORE INTO sessions(id,started_at) VALUES(?1,?2)",
        params![inner.session, timestamp_ms() as i64],
    )
    .map_err(db_error)?;
    let mut added = 0usize;
    for frame in buffer {
        let data = encode_pending_json(serde_json::to_vec(frame.as_ref()).map_err(db_error)?)?;
        added += tx
            .execute(
                "INSERT OR IGNORE INTO pending(
                    session,sequence,captured_at,payload,cpu,memory_percent,process_io)
                 VALUES(?1,?2,?3,?4,?5,?6,?7)",
                params![
                    inner.session,
                    frame.sequence as i64,
                    frame.captured_at as i64,
                    data,
                    if frame.system_cpu_ready != Some(false) && frame.cpu.is_finite() {
                        Some(f64::from(frame.cpu))
                    } else {
                        None
                    },
                    if frame.total_memory > 0 {
                        Some(frame.used_memory as f64 / frame.total_memory as f64 * 100.)
                    } else {
                        None
                    },
                    frame.total_io_bytes_per_sec as f64,
                ],
            )
            .map_err(db_error)?;
    }
    tx.commit().map_err(db_error)?;
    *pending_count = pending_count.saturating_add(added);
    if *pending_count >= CHUNK_FRAMES as usize {
        seal(conn, &inner.session)?;
        *pending_count = usize::try_from(
            conn.query_row(
                "SELECT count(*) FROM pending WHERE session=?1",
                [&inner.session],
                |row| row.get::<_, i64>(0),
            )
            .map_err(db_error)?,
        )
        .map_err(db_error)?;
    }
    Ok(())
}
fn seal(conn: &mut Connection, session: &str) -> Result<(), String> {
    let mut rows = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT sequence,captured_at,payload,cpu,memory_percent,process_io FROM pending
             WHERE session=?1 ORDER BY sequence LIMIT ?2",
            )
            .map_err(db_error)?;
        let iter = stmt
            .query_map(params![session, CHUNK_FRAMES], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Vec<u8>>(2)?,
                    r.get::<_, Option<f64>>(3)?,
                    r.get::<_, Option<f64>>(4)?,
                    r.get::<_, Option<f64>>(5)?,
                ))
            })
            .map_err(db_error)?;
        for row in iter {
            let (sequence, at, payload, cpu, memory, io) = row.map_err(db_error)?;
            // Decode only the selected 60 journal frames. Sealed Zstd-1
            // chunks remain unchanged; older pending plain JSON is accepted.
            rows.push((sequence, at, decode_pending_json(payload)?, cpu, memory, io));
        }
    }
    if rows.len() != (CHUNK_FRAMES as usize) {
        return Ok(());
    }
    let first_seq = rows[0].0;
    let last_seq = rows.last().unwrap().0;
    let first_at = rows.iter().map(|r| r.1).min().unwrap_or(0);
    let last_at = rows.iter().map(|r| r.1).max().unwrap_or(0);
    // Every pending BLOB was serialized from a typed native HistoryFrame.
    // Concatenate those lossless JSON records directly into the array.
    // Avoid a second parse into ~60 large nested Value trees followed by
    // another allocation-heavy serialization. Bounded block size below.
    let estimated = rows
        .iter()
        .try_fold(2usize, |total, row| total.checked_add(row.2.len() + 1))
        .ok_or_else(|| "Compressed block length overflow".to_string())?;
    if estimated > MAX_BLOCK_BYTES {
        return Err("Compressed block exceeded the bounded raw size.".into());
    }
    let mut raw = Vec::with_capacity(estimated);
    let mut summary = BlockSummary::default();
    raw.push(b'[');
    for (index, (_, _, payload, cpu, memory, io)) in rows.iter().enumerate() {
        if cpu.is_some() || memory.is_some() || io.is_some() {
            // Typed scalars were stored alongside journal JSON; O(1)
            // updates without traversing nested process/sensor objects.
            summary.add_values(*cpu, *memory, *io);
        } else {
            // Pre-migration V5 journals lack scalar columns. Parse only
            // these old rows once, preserving genuine measured extrema.
            let legacy: OverviewSample = serde_json::from_slice(payload).map_err(db_error)?;
            summary.add(&legacy);
        }
        if index > 0 {
            raw.push(b',');
        }
        raw.extend_from_slice(payload);
    }
    raw.push(b']');
    if raw.len() > MAX_BLOCK_BYTES {
        return Err("Compressed block exceeded the bounded raw size.".into());
    }
    let compressed = zstd::bulk::compress(&raw, 1).map_err(db_error)?;
    let hash = Sha256::digest(&raw);
    let tx = conn.transaction().map_err(db_error)?;
    tx.execute(
        "INSERT OR IGNORE INTO chunks(session,first_sequence,last_sequence,first_at,last_at,
          frames,raw_size,sha256,payload)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![
            session,
            first_seq,
            last_seq,
            first_at,
            last_at,
            rows.len() as i64,
            raw.len() as i64,
            hash.to_vec(),
            compressed
        ],
    )
    .map_err(db_error)?;
    tx.execute(
        "INSERT OR IGNORE INTO rollups(session,first_sequence,first_at,last_at,frames,
          cpu_min,cpu_max,memory_min,memory_max,io_max)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![
            session,
            first_seq,
            first_at,
            last_at,
            rows.len() as i64,
            summary.cpu_min,
            summary.cpu_max,
            summary.memory_min,
            summary.memory_max,
            summary.io_max
        ],
    )
    .map_err(db_error)?;
    tx.execute(
        "DELETE FROM pending WHERE session=?1 AND sequence>=?2 AND sequence<=?3",
        params![session, first_seq, last_seq],
    )
    .map_err(db_error)?;
    tx.commit().map_err(db_error)?;
    // A full archive is pruned strictly by measured bytes and age. Never
    // touch unsealed recovery rows or remove saved-case data (not implemented).
    let cutoff = (timestamp_ms() as i64).saturating_sub(SEVEN_DAYS_MS);
    conn.execute("DELETE FROM chunks WHERE last_at<?1", [cutoff])
        .map_err(db_error)?;
    conn.execute("DELETE FROM rollups WHERE last_at<?1", [cutoff])
        .map_err(db_error)?;
    conn.execute("DELETE FROM pending WHERE captured_at<?1", [cutoff])
        .map_err(db_error)?;
    let total: i64 = conn
        .query_row(
            "SELECT coalesce(sum(length(payload)),0) FROM chunks",
            [],
            |r| r.get(0),
        )
        .map_err(db_error)?;
    if total > DEFAULT_QUOTA {
        let mut size = total;
        while size > DEFAULT_QUOTA {
            let first: Option<(i64, i64, String, i64)> = conn
                .query_row(
                    "SELECT id,length(payload),session,first_sequence FROM chunks
                     ORDER BY last_at LIMIT 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()
                .map_err(db_error)?;
            let Some((id, len, chunk_session, chunk_seq)) = first else {
                break;
            };
            conn.execute("DELETE FROM chunks WHERE id=?1", [id])
                .map_err(db_error)?;
            conn.execute(
                "DELETE FROM rollups WHERE session=?1 AND first_sequence=?2",
                params![chunk_session, chunk_seq],
            )
            .map_err(db_error)?;
            size -= len;
        }
    }
    // Reclaim a small amount of free SQLite pages off the primary sampler.
    // Historical archive bytes on disk may briefly exceed payload quota due
    // to WAL and free pages; actual usage remains reported separately.
    conn.execute_batch("PRAGMA incremental_vacuum(64);")
        .map_err(db_error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;
    #[test]
    fn existing_disabled_archive_status_read_is_byte_identical_and_schema_nonmutating() {
        let path = temp_path("readonly-startup");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        // Legacy minimal settings DB with no archive tables. The older
        // startup connection path would have created those tables.
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE settings(name TEXT PRIMARY KEY,value TEXT NOT NULL);
                INSERT INTO settings(name,value) VALUES('enabled','0');",
            )
            .unwrap();
        }
        let before = fs::read(&path).unwrap();
        let archive = RecorderArchive::new(path.clone());
        assert!(!archive.enabled());
        assert!(archive.inner.writer.lock().unwrap().is_none());
        assert_eq!(
            fs::read(&path).unwrap(),
            before,
            "Starting Task must not alter a disabled user's archive file"
        );
        assert!(!path.with_extension("sqlite-wal").exists());
        assert!(!path.with_extension("sqlite-shm").exists());
        drop(archive);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
    #[test]
    fn opted_in_archive_status_is_read_without_eager_disk_schema_migration() {
        let path = temp_path("readonly-enabled-startup");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE settings(name TEXT PRIMARY KEY,value TEXT NOT NULL);
                INSERT INTO settings(name,value) VALUES('enabled','1');",
            )
            .unwrap();
        }
        let before = fs::read(&path).unwrap();
        let archive = RecorderArchive::new(path.clone());
        assert!(archive.enabled());
        assert!(archive.inner.writer.lock().unwrap().is_some());
        assert_eq!(
            fs::read(&path).unwrap(),
            before,
            "Reading the opt-in setting must not migrate old archives"
        );
        drop(archive);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
    #[test]
    fn read_only_enabled_setting_can_recover_an_uncheckpointed_wal() {
        let path = temp_path("startup-wal-enabled");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let writer = Connection::open(&path).unwrap();
        writer.pragma_update(None, "journal_mode", "WAL").unwrap();
        writer
            .execute_batch(
                "PRAGMA wal_autocheckpoint=0;
            CREATE TABLE settings(name TEXT PRIMARY KEY,value TEXT NOT NULL);
            INSERT INTO settings(name,value) VALUES('enabled','1');",
            )
            .unwrap();
        assert!(
            path.with_extension("sqlite-wal").exists(),
            "Writer must retain a live WAL for this test"
        );
        assert!(
            enabled_on_disk(&path),
            "The reader must not ignore the latest uncheckpointed enable flag"
        );
        let archive = RecorderArchive::new(path.clone());
        assert!(archive.enabled());
        drop(archive);
        drop(writer);
        assert!(
            enabled_on_disk(&path),
            "Committed enabled state must survive the writer closing"
        );
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
    #[test]
    fn disabling_a_fresh_recorder_never_creates_a_database_or_background_worker() {
        let path = temp_path("no-op-disable");
        let archive = RecorderArchive::new(path.clone());
        assert!(!archive.enabled());
        archive.set_enabled(false).unwrap();
        archive.set_enabled(false).unwrap();
        assert!(!path.exists(), "Opt-out is not an archive creation event");
        assert!(archive.inner.sender.lock().unwrap().is_none());
        assert!(archive.inner.writer.lock().unwrap().is_none());
        drop(archive);
        assert!(!path.exists());
    }
    #[test]
    fn shutdown_drains_accepted_frames_and_is_idempotent() {
        // Regression: a plain process exit used to tear the writer thread down
        // with the process, so `Drop for Inner` (the only drain path) never ran
        // and accepted frames were lost silently. `shutdown()` is the explicit
        // exit path; this test proves the drain is reachable and idempotent.
        let path = temp_path("shutdown-drain");
        let archive = RecorderArchive::new(path.clone());
        archive.set_enabled(true).unwrap();
        let start = timestamp_ms();
        let mut ring = crate::monitor_history::HistoryRing::default();
        for sequence in 1..=4 {
            let mut snapshot = crate::monitor::Snapshot::empty();
            snapshot.sequence = sequence;
            snapshot.captured_at = start + sequence * 900;
            snapshot.captured_mono_ms = 10_000 + sequence * 900;
            ring.push_with_evidence(&snapshot, Vec::new());
            archive.enqueue(ring.newest_shared().unwrap());
        }
        // Pre-condition: the writer is still alive with a live sender. This is
        // exactly the state a hard process exit leaves behind.
        assert!(archive.inner.writer.lock().unwrap().is_some());
        assert!(archive.enabled());
        archive.shutdown().unwrap();
        assert!(!archive.enabled(), "shutdown must stop accepting frames");
        assert!(archive.inner.sender.lock().unwrap().is_none());
        assert!(
            archive.inner.writer.lock().unwrap().is_none(),
            "shutdown must join the writer so the drain actually completed"
        );
        assert_eq!(
            archive.status().unwrap().frames,
            4,
            "accepted frames must be flushed to disk before exit"
        );
        // A second exit path (window close plus process exit) must be inert.
        archive.shutdown().unwrap();
        assert_eq!(archive.status().unwrap().frames, 4);
        assert_eq!(
            archive.try_enqueue(ring.newest_shared().unwrap()),
            EnqueueOutcome::Disabled,
            "a shut-down archive must be inert, never a panic"
        );
    }

    #[test]
    fn disabling_archive_joins_worker_drains_accepted_frames_and_can_reenable() {
        let path = temp_path("worker-stop-drain");
        let archive = RecorderArchive::new(path.clone());
        archive.set_enabled(true).unwrap();
        assert!(archive.inner.sender.lock().unwrap().is_some());
        assert!(archive.inner.writer.lock().unwrap().is_some());
        let start = timestamp_ms();
        let mut ring = crate::monitor_history::HistoryRing::default();
        let mut accepted = 0;
        for sequence in 1..=8 {
            let mut snapshot = crate::monitor::Snapshot::empty();
            snapshot.sequence = sequence;
            snapshot.captured_at = start + sequence * 900;
            snapshot.captured_mono_ms = 10_000 + sequence * 900;
            snapshot.cpu = sequence as f32;
            ring.push_with_evidence(&snapshot, Vec::new());
            let previous = archive.inner.dropped.load(Ordering::Relaxed);
            archive.enqueue(ring.newest_shared().unwrap());
            if archive.inner.dropped.load(Ordering::Relaxed) == previous {
                accepted += 1;
            }
        }
        assert_eq!(accepted, 8, "Test should not exceed bounded queue");
        // No wait/sleep: disable must drain every accepted message rather than
        // relying on a periodic two-second batch flush.
        archive.set_enabled(false).unwrap();
        assert!(!archive.enabled());
        assert!(
            archive.inner.sender.lock().unwrap().is_none(),
            "Disabled recorder must release the bounded sender"
        );
        assert!(
            archive.inner.writer.lock().unwrap().is_none(),
            "Disabled recorder must join the OS thread"
        );
        assert_eq!(
            archive.status().unwrap().frames,
            8,
            "Already accepted frames must remain crash recoverable"
        );
        let before = archive.inner.dropped.load(Ordering::Relaxed);
        archive.enqueue(ring.newest_shared().unwrap());
        assert_eq!(
            archive.inner.dropped.load(Ordering::Relaxed),
            before,
            "Disabling must make enqueue a completely inert no-op"
        );

        archive.set_enabled(true).unwrap();
        assert!(archive.enabled());
        assert!(archive.inner.writer.lock().unwrap().is_some());
        let mut snapshot = crate::monitor::Snapshot::empty();
        snapshot.sequence = 9;
        snapshot.captured_at = start + 9 * 900;
        snapshot.captured_mono_ms = 10_000 + 9 * 900;
        ring.push_with_evidence(&snapshot, Vec::new());
        archive.enqueue(ring.newest_shared().unwrap());
        archive.set_enabled(false).unwrap();
        assert_eq!(archive.status().unwrap().frames, 9);
        let records = archive
            .range(start as i64, (start + 10 * 900) as i64, 20)
            .unwrap();
        assert_eq!(records.len(), 9);
        assert_eq!(records.last().unwrap()["sequence"], 9);
        drop(archive);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
    #[test]
    fn concurrent_toggles_serialize_and_every_accepted_frame_survives_final_disable() {
        let path = temp_path("toggle-race-durability");
        let archive = RecorderArchive::new(path.clone());
        archive.set_enabled(true).unwrap();
        let base = timestamp_ms();
        let accepted = Arc::new(AtomicU64::new(0));
        let rejected = Arc::new(AtomicU64::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let togglers: Vec<_> = (0..4)
            .map(|actor| {
                let archive = archive.clone();
                std::thread::spawn(move || {
                    for iteration in 0..5 {
                        archive.set_enabled((actor + iteration) % 2 == 0).unwrap();
                    }
                })
            })
            .collect();
        let enqueuer = {
            let archive = archive.clone();
            let accepted = Arc::clone(&accepted);
            let rejected = Arc::clone(&rejected);
            let stop = Arc::clone(&stop);
            std::thread::spawn(move || {
                let mut sequence = 1u64;
                for _ in 0..120 {
                    if stop.load(Ordering::Acquire) {
                        break;
                    }
                    match archive.try_enqueue(shared_frame(sequence, base)) {
                        EnqueueOutcome::Accepted => {
                            accepted.fetch_add(1, Ordering::Relaxed);
                            sequence += 1;
                        }
                        EnqueueOutcome::Dropped => {
                            rejected.fetch_add(1, Ordering::Relaxed);
                        }
                        EnqueueOutcome::Disabled => {}
                    }
                    std::thread::yield_now();
                }
            })
        };
        for thread in togglers {
            thread.join().unwrap();
        }
        stop.store(true, Ordering::Release);
        enqueuer.join().unwrap();
        assert!(
            accepted.load(Ordering::Relaxed) > 0,
            "Test must exercise at least one accepted frame while toggles race"
        );
        archive.set_enabled(true).unwrap();
        assert!(archive.enabled());
        assert!(
            enabled_on_disk(&path),
            "The final explicit enable must persist before returning"
        );
        assert!(archive.inner.writer.lock().unwrap().is_some());
        assert_eq!(
            archive.try_enqueue(shared_frame(1_000_000, base)),
            EnqueueOutcome::Accepted
        );
        archive.set_enabled(false).unwrap();
        assert!(!archive.enabled());
        assert!(
            !enabled_on_disk(&path),
            "The final explicit disable must persist before returning"
        );
        assert!(archive.inner.sender.lock().unwrap().is_none());
        assert!(archive.inner.writer.lock().unwrap().is_none());
        let status = archive.status().unwrap();
        assert_eq!(
            status.frames,
            accepted.load(Ordering::Relaxed) as i64 + 1,
            "Every accepted frame must survive serialized enable/disable transitions"
        );
        assert_eq!(
            status.dropped_for_backpressure,
            rejected.load(Ordering::Relaxed),
            "Every rejected enqueue must be counted exactly once"
        );
        drop(archive);
        let reopened = RecorderArchive::new(path.clone());
        assert!(
            !reopened.enabled(),
            "The final explicit disabled setting must persist across restart"
        );
        assert!(reopened.inner.writer.lock().unwrap().is_none());
        assert_eq!(reopened.status().unwrap().frames, status.frames);
        drop(reopened);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
    #[test]
    fn enabling_window_frames_are_counted_instead_of_silently_lost() {
        let path = temp_path("enable-window-accounting");
        let archive = RecorderArchive::new(path.clone());
        assert!(!archive.enabled());
        let frame = shared_frame(1, timestamp_ms());
        assert_eq!(archive.try_enqueue(frame.clone()), EnqueueOutcome::Disabled);
        assert_eq!(archive.inner.dropped.load(Ordering::Relaxed), 0);
        archive.inner.state.store(STATE_ENABLING, Ordering::Release);
        assert!(archive.enabled());
        assert_eq!(archive.try_enqueue(frame.clone()), EnqueueOutcome::Dropped);
        assert_eq!(archive.inner.dropped.load(Ordering::Relaxed), 1);
        assert_eq!(archive.status().unwrap().dropped_for_backpressure, 1);
        archive.inner.state.store(STATE_DISABLED, Ordering::Release);
        assert_eq!(archive.try_enqueue(frame), EnqueueOutcome::Disabled);
        assert_eq!(archive.inner.dropped.load(Ordering::Relaxed), 1);
        drop(archive);
        assert!(
            !path.exists(),
            "Counting must not create an opt-out archive"
        );
    }
    #[test]
    fn frames_offered_during_enable_are_either_written_or_counted() {
        let path = temp_path("enable-race-accounting");
        let archive = RecorderArchive::new(path.clone());
        let base = timestamp_ms();
        let enqueuer = {
            let archive = archive.clone();
            std::thread::spawn(move || {
                while !archive.enabled() {
                    std::thread::yield_now();
                }
                let mut accepted = 0u64;
                let mut rejected = 0u64;
                for sequence in 1..=64 {
                    match archive.try_enqueue(shared_frame(sequence, base)) {
                        EnqueueOutcome::Accepted => accepted += 1,
                        EnqueueOutcome::Dropped => rejected += 1,
                        EnqueueOutcome::Disabled => {
                            panic!("enable transition rolled back unexpectedly")
                        }
                    }
                }
                (accepted, rejected)
            })
        };
        archive.set_enabled(true).unwrap();
        let (accepted, rejected) = enqueuer.join().unwrap();
        archive.set_enabled(false).unwrap();
        let status = archive.status().unwrap();
        assert_eq!(accepted + rejected, 64);
        assert_eq!(status.frames, accepted as i64);
        assert_eq!(status.dropped_for_backpressure, rejected);
        drop(archive);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
    #[test]
    fn disable_under_external_writer_contention_fails_closed_and_retries() {
        let path = temp_path("disable-contention");
        let archive = RecorderArchive::new(path.clone());
        archive.set_enabled(true).unwrap();
        let blocker = Connection::open(&path).unwrap();
        blocker.busy_timeout(Duration::from_millis(50)).unwrap();
        blocker.execute_batch("BEGIN IMMEDIATE;").unwrap();
        let error = archive.set_enabled(false).unwrap_err();
        assert!(
            error.contains("locked") || error.contains("busy"),
            "unexpected contention error: {error}"
        );
        assert!(
            archive.enabled(),
            "A failed disable must not stop recording"
        );
        assert!(
            enabled_on_disk(&path),
            "A failed disable must not persist opt-out"
        );
        assert!(archive.inner.sender.lock().unwrap().is_some());
        assert!(archive.inner.writer.lock().unwrap().is_some());
        blocker.execute_batch("ROLLBACK;").unwrap();
        drop(blocker);
        archive.set_enabled(false).unwrap();
        assert!(!archive.enabled());
        assert!(!enabled_on_disk(&path));
        assert!(archive.inner.sender.lock().unwrap().is_none());
        assert!(archive.inner.writer.lock().unwrap().is_none());
        drop(archive);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
    #[test]
    fn failed_opt_in_stays_disabled_and_does_not_create_a_worker() {
        let path = temp_path("failed-enable");
        let parent = path.parent().unwrap().to_path_buf();
        fs::write(&parent, b"not a directory").unwrap();
        let archive = RecorderArchive::new(path.clone());
        let error = archive.set_enabled(true).unwrap_err();
        assert!(error.contains("Local recording archive"), "{error}");
        assert!(!archive.enabled());
        assert!(archive.inner.sender.lock().unwrap().is_none());
        assert!(archive.inner.writer.lock().unwrap().is_none());
        assert_eq!(
            archive.try_enqueue(shared_frame(1, timestamp_ms())),
            EnqueueOutcome::Disabled
        );
        assert_eq!(archive.inner.dropped.load(Ordering::Relaxed), 0);
        drop(archive);
        fs::remove_file(&parent).unwrap();
    }
    #[test]
    #[ignore = "Explicit side-by-side SQLite pending-journal disk space and writer CPU benchmark"]
    fn benchmark_pending_sqlite_real_file_footprint() {
        let mut summary = Vec::new();
        for compressed in [false, true] {
            let path = temp_path(if compressed {
                "compressed-file"
            } else {
                "raw-file"
            });
            let start = Instant::now();
            let mut conn = connect(&path).unwrap();
            let base = timestamp_ms() as i64;
            for batch in 0..20i64 {
                let tx = conn.transaction().unwrap();
                for n in 0..3i64 {
                    let seq = batch * 3 + n;
                    // Repeated process identities and hardware readings are
                    // precisely the structure Task serializes from the same
                    // immutable ring into pending SQLite BLOBs.
                    let frame = serde_json::json!({
                        "sequence":seq+1,"capturedAt":base+seq*900,
                        "cpu":5.5+(seq%13)as f64/10.0,
                        "usedMemory":15_000_000_000_i64+seq*4096,
                        "logicalCpuUsage":vec![3.5+(seq%7) as f64;24],
                        "topCpu":vec![serde_json::json!({
                            "pid":1666,"name":"repeated expensive process name.exe",
                            "creationTicks":"134011345671234567",
                            "executable":"C:\\Program Files\\Example\\expensive.exe",
                            "cpu":13.5,"memory":50_000_000,
                            "readBytesPerSec":5000,"writtenBytesPerSec":3000,
                        });24],
                        "evidence":vec![serde_json::json!({
                            "id":"disk:read:0","name":"Physical Disk zero read",
                            "group":"Disk","unit":"B/s","value":500000.0,
                            "at":base+seq*900,"sourceSequence":seq/3+1,
                            "source":"Windows PDH read",
                        });40]
                    });
                    let raw = serde_json::to_vec(&frame).unwrap();
                    let payload = if compressed {
                        encode_pending_json(raw).unwrap()
                    } else {
                        raw
                    };
                    tx.execute(
                        "INSERT INTO pending(session,sequence,captured_at,payload)
                         VALUES('bench',?1,?2,?3)",
                        params![seq + 1, base + seq * 900, payload],
                    )
                    .unwrap();
                }
                tx.commit().unwrap();
            }
            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
                .unwrap();
            let elapsed = start.elapsed();
            let payload: i64 = conn
                .query_row("SELECT sum(length(payload)) FROM pending", [], |r| r.get(0))
                .unwrap();
            drop(conn);
            let db_size = fs::metadata(&path).unwrap().len();
            summary.push((compressed, payload, db_size, elapsed.as_millis()));
            fs::remove_dir_all(path.parent().unwrap()).unwrap();
        }
        for (compressed, payload, db, elapsed) in &summary {
            eprintln!(
                "PENDING SQL 60 frames compressed={compressed} payload={payload} sqlite_file={db} write_elapsed_ms={elapsed}"
            );
        }
        assert!(
            summary[1].1 * 3 < summary[0].1,
            "Compression must materially reduce journal BLOB bytes"
        );
    }

    /// Opt-in, reproducible comparison of the exact block format used by
    /// Task's current SQLite archive. Do NOT choose higher compression levels
    /// by ratio alone: all compression runs occur on the archive worker and
    /// consume CPU / energy which users expect Task to minimize.
    #[test]
    #[ignore = "opt-in synthetic archival Zstd-1/3/5 space-versus-CPU comparison"]
    fn benchmark_archive_zstd_levels_against_representative_recording() {
        use std::hint::black_box;
        let base = timestamp_ms() as i64;
        let mut raw = Vec::new();
        raw.push(b'[');
        let mut first_frame = Vec::new();
        let process_names = [
            "explorer.exe",
            "chrome.exe",
            "code.exe",
            "dwm.exe",
            "powershell.exe",
            "System",
            "lsass.exe",
            "task.exe",
        ];
        for seq in 0..60_i64 {
            let leaders:Vec<_>=(0..8).map(|idx|{
                serde_json::json!({
                    "pid": 2000+idx*11,
                    "parentPid": 1234,"startedAt": base-86_400_000,
                    "creationTicks":"134011345671234567",
                    "name":process_names[idx],"executable":format!("C:\\Program Files\\App{idx}\\{}",process_names[idx]),
                    "cpu": (idx*7+seq as usize%9) as f64/3.0,
                    "memory": 1_000_000*(idx as i64+1)+seq*4096,
                    "ioBytesPerSec": (idx*14_329+seq as usize*163) as u64,
                    "threadCount":18+idx,"handleCount":63+idx
                })
            }).collect();
            let evidence: Vec<_> = (0..40)
                .map(|idx| {
                    serde_json::json!({
                        "id":format!("disk:{idx}"),
                        "name":format!("Physical Disk {idx} - Active"),
                        "group":"Disk","unit":"%",
                        "value": ((idx*12+seq as usize)%100) as f64/2.0,
                        "at":base+seq*900,
                        "monoAtMs":1_000_000+seq*900,
                        "sourceSequence":1+seq/2,
                        "source":"Windows PDH"
                    })
                })
                .collect();
            let frame = serde_json::json!({
                "sequence":seq+1,
                "capturedAt":base+seq*900,
                "capturedMonoMs":1_000_000+seq*900,
                "cpu":13.5+(seq%9)as f64/10.0,
                "usedMemory":14_300_000_000_i64+seq*4096,
                "totalMemory":68_700_000_000_i64,
                "logicalCpuUsage":vec![12.5+(seq%11) as f64/8.0;24],
                "readBytesPerSec":(seq%8)*20_000,
                "writtenBytesPerSec":(seq%5)*30_000,
                "topCpu":leaders,"topMemory":leaders,"topIo":leaders,
                "evidence":evidence
            });
            if seq > 0 {
                raw.push(b',');
            }
            let frame_bytes = serde_json::to_vec(&frame).unwrap();
            if seq == 0 {
                first_frame = frame_bytes.clone();
            }
            raw.extend(frame_bytes);
        }
        raw.push(b']');
        let pending_compressed = zstd::bulk::compress(&first_frame, 1).unwrap();
        let mut pending_us = Vec::new();
        for _ in 0..120 {
            let start = Instant::now();
            black_box(zstd::bulk::compress(black_box(&first_frame), 1).unwrap());
            pending_us.push(start.elapsed().as_micros());
        }
        pending_us.sort_unstable();
        eprintln!(
            "ARCHIVE PENDING representative single frame raw={} zstd1={} ratio={:.2}x compress_p50_us={} p95_us={}",
            first_frame.len(),
            pending_compressed.len(),
            first_frame.len() as f64 / pending_compressed.len() as f64,
            pending_us[60],
            pending_us[114]
        );
        eprintln!(
            "ARCHIVE CODEC representative 60 frames raw_json_bytes={}",
            raw.len()
        );
        for level in [1, 3, 5, 9] {
            let compressed = zstd::bulk::compress(&raw, level).unwrap();
            let decoded = zstd::bulk::decompress(&compressed, raw.len()).unwrap();
            assert_eq!(decoded, raw);
            let mut iterations = Vec::new();
            for _ in 0..70 {
                let start = Instant::now();
                black_box(zstd::bulk::compress(black_box(&raw), level).unwrap());
                iterations.push(start.elapsed().as_micros());
            }
            iterations.sort_unstable();
            eprintln!(
                "ARCHIVE CODEC level={} bytes={} ratio={:.2}x p50_us={} p95_us={}",
                level,
                compressed.len(),
                raw.len() as f64 / compressed.len() as f64,
                iterations[35],
                iterations[66]
            );
        }
    }
    fn temp_path(name: &str) -> PathBuf {
        std::env::temp_dir()
            .join(format!(
                "task-archive-{}-{}-{}",
                name,
                std::process::id(),
                timestamp_ms()
            ))
            .join("flight.sqlite")
    }
    fn shared_frame(sequence: u64, base: u64) -> Arc<HistoryFrame> {
        let mut ring = crate::monitor_history::HistoryRing::default();
        let mut snapshot = crate::monitor::Snapshot::empty();
        snapshot.sequence = sequence;
        snapshot.captured_at = base + sequence * 900;
        snapshot.captured_mono_ms = 10_000 + sequence * 900;
        snapshot.cpu = (sequence % 100) as f32;
        ring.push_with_evidence(&snapshot, Vec::new());
        ring.newest_shared().unwrap()
    }
    #[test]
    #[ignore = "Explicit 1,200-frame Windows SQLite/Zstd archive benchmark"]
    fn benchmark_archive_seal_and_indexed_window() {
        let path = temp_path("bench");
        let mut conn = connect(&path).unwrap();
        let session = "benchmark";
        let base = timestamp_ms() as i64 - 1_200_000;
        let leader = serde_json::json!({
            "pid":5252,"startedAt":1000,"creationTicks":"133700000000000000",
            "name":"synthetic-editor.exe","cpu":12.5,
            "memory":500_000_000,"ioBytesPerSec":2200
        });
        let evidence: Vec<_> = (0..24)
            .map(|i| {
                serde_json::json!({
                    "id":format!("sensor:{i}"),"name":format!("Synthetic sensor {i}"),
                    "group":"Hardware","unit":"°C","value":50.0+f64::from(i)*0.12,
                    "at":base,"monoAtMs":100_000,
                    "sourceSequence":1,"source":"Benchmark WMI"
                })
            })
            .collect();
        let mut timings = Vec::new();
        for chunk in 0..20_i64 {
            let tx = conn.transaction().unwrap();
            for item in 0..60_i64 {
                let seq = chunk * 60 + item + 1;
                let at = base + seq * 900;
                let frame = serde_json::json!({
                    "sequence":seq,"capturedAt":at,"capturedMonoMs":100_000+seq*900,
                    "cpu":15.0+((seq%34)as f64)*0.2,
                    "usedMemory":14_000_000_000_i64+seq*1024,
                    "totalMemory":34_000_000_000_i64,
                    "topCpu":vec![leader.clone();8],
                    "topIo":vec![leader.clone();8],
                    "topMemory":vec![leader.clone();8],
                    "evidence":evidence
                });
                tx.execute(
                    "INSERT INTO pending(session,sequence,captured_at,payload,
                        cpu,memory_percent,process_io) VALUES(?1,?2,?3,?4,?5,?6,?7)",
                    params![
                        session,
                        seq,
                        at,
                        serde_json::to_vec(&frame).unwrap(),
                        15.0 + ((seq % 34) as f64) * 0.2,
                        (14_000_000_000_i64 + seq * 1024) as f64 / 34_000_000_000_f64 * 100.0,
                        0.0_f64
                    ],
                )
                .unwrap();
            }
            tx.commit().unwrap();
            let begin = Instant::now();
            seal(&mut conn, session).unwrap();
            timings.push(begin.elapsed().as_micros());
        }
        timings.sort_unstable();
        drop(conn);
        let archive = RecorderArchive::new(path.clone());
        let mut query_times = Vec::new();
        for sample in [100_i64, 250, 500, 750, 1000] {
            let at = base + sample * 900;
            let start = Instant::now();
            let rows = archive.range(at - 180_000, at + 180_000, 360).unwrap();
            query_times.push(start.elapsed().as_micros());
            assert!(!rows.is_empty());
        }
        query_times.sort_unstable();
        let mut overview_times = Vec::new();
        for _ in 0..7 {
            let start = Instant::now();
            let points = archive.overview(base, base + 1_200_000, 192).unwrap();
            overview_times.push(start.elapsed().as_micros());
            assert!(points.len() <= 192);
            assert_eq!(points.iter().map(|p| p.frames).sum::<i64>(), 1_200);
        }
        overview_times.sort_unstable();
        let bytes = archive.status().unwrap().disk_bytes;
        eprintln!(
            "V5 exact JSON+Zstd SQLite synthetic benchmark: 1200 frames, 20 blocks, seal median={}us p95={}us, indexed seek median={}us max={}us, 192-bucket overview median={}us max={}us, disk={} bytes",
            timings[timings.len() / 2],
            timings[timings.len() * 95 / 100],
            query_times[query_times.len() / 2],
            query_times.last().unwrap(),
            overview_times[overview_times.len() / 2],
            overview_times.last().unwrap(),
            bytes
        );
        drop(archive);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
    #[test]
    fn actual_writer_compresses_large_native_frames_and_seals_without_changing_history() {
        use crate::monitor_history::{HistoricalEvidence, HistoryRing};
        let path = temp_path("actual-compressed-writer");
        let now = timestamp_ms() as i64;
        let mut ring = HistoryRing::default();
        let mut batch = Vec::new();
        let mut conn = connect(&path).unwrap();
        let context = WriterContext {
            dropped: Arc::new(AtomicU64::new(0)),
            error: Arc::new(Mutex::new(None)),
            path: path.clone(),
            session: "compressed-actual".into(),
        };
        for seq in 1..=65_u64 {
            let mut snapshot = crate::monitor::Snapshot::empty();
            snapshot.sequence = seq;
            snapshot.captured_at = (now + seq as i64 * 900) as u64;
            snapshot.captured_mono_ms = 20_000 + seq * 900;
            snapshot.cpu = seq as f32 / 5.;
            let evidence = (0..24)
                .map(|i| HistoricalEvidence {
                    id: format!("disk:{i}"),
                    name: format!("Physical Disk {i} - Active"),
                    group: "Disk",
                    unit: "%",
                    value: 10. + i as f64,
                    at: snapshot.captured_at,
                    mono_at_ms: snapshot.captured_mono_ms,
                    source_sequence: seq,
                    source: "Windows PDH",
                })
                .collect();
            ring.push_with_evidence(&snapshot, evidence);
            batch.push(ring.newest_shared().unwrap());
        }
        let mut pending_count = 0usize;
        flush_inner(&mut conn, &context, &batch, &mut pending_count).unwrap();
        assert_eq!(pending_count, 5, "Sixty records must seal atomically");
        let sealed: i64 = conn
            .query_row("SELECT count(*) FROM chunks", [], |r| r.get(0))
            .unwrap();
        assert_eq!(sealed, 1);
        let compressed_pending: i64 = conn
            .query_row(
                "SELECT count(*) FROM pending
             WHERE substr(payload,1,8)=?1",
                [PENDING_MAGIC.as_slice()],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            compressed_pending, 5,
            "Actual writer must compress all eligible pending native frames"
        );
        drop(conn);
        let archive = RecorderArchive::new(path.clone());
        let recovered = archive.range(now, now + 66 * 900, 360).unwrap();
        assert_eq!(recovered.len(), 65);
        for (i, record) in recovered.iter().enumerate() {
            assert_eq!(record["sequence"], (i + 1) as u64);
            assert_eq!(record["cpu"], (i + 1) as f64 / 5.0);
            assert_eq!(record["evidence"].as_array().unwrap().len(), 24);
            assert_eq!(record["recordingSession"], "compressed-actual");
        }
        drop(archive);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
    #[test]
    fn disabled_by_default_without_creating_sensitive_files() {
        let path = temp_path("disabled");
        let archive = RecorderArchive::new(path.clone());
        assert!(!archive.enabled());
        assert!(!path.exists());
        assert_eq!(archive.range(0, 100000, 20).unwrap().len(), 0);
    }
    #[test]
    fn pending_codec_is_lossless_and_fails_closed_on_corruption_or_oversized_decode() {
        let original = serde_json::to_vec(&serde_json::json!({
            "capturedAt":1790000000000_u64,
            "topCpu":vec!["chrome.exe in a repeated process leaderboard";70],
            "cpu":25.5,"memory":12345678,"source":"native"
        }))
        .unwrap();
        let encoded = encode_pending_json(original.clone()).unwrap();
        assert!(encoded.starts_with(PENDING_MAGIC));
        assert!(
            encoded.len() * 4 < original.len(),
            "Repeated forensic names must benefit from pending compression"
        );
        assert_eq!(decode_pending_json(encoded.clone()).unwrap(), original);
        assert_eq!(
            decode_pending_json(original.clone()).unwrap(),
            original,
            "Previous archive plain JSON must still read without migration"
        );
        let mut bad = encoded.clone();
        *bad.last_mut().unwrap() ^= 0x5a;
        assert!(decode_pending_json(bad).is_err(), "Tamper must fail closed");
        let mut bad = encoded.clone();
        bad[12] ^= 1;
        assert!(decode_pending_json(bad).unwrap_err().contains("checksum"));
        let mut huge = encoded;
        huge[8..12].copy_from_slice(&((MAX_FRAME_BYTES as u32) + 1).to_le_bytes());
        assert!(decode_pending_json(huge).unwrap_err().contains("budget"));
        assert!(decode_pending_json(Vec::from(&PENDING_MAGIC[..])).is_err());
    }
    #[test]
    fn pending_codec_never_expands_random_data_and_is_bounded() {
        let mut data = vec![0u8; 8 * 1024];
        let mut seed = 0x51a4_2bd3_029a_41f5_u64;
        for byte in &mut data {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            *byte = seed as u8;
        }
        assert_eq!(
            encode_pending_json(data.clone()).unwrap(),
            data,
            "Already incompressible payload must remain unchanged"
        );
        assert!(encode_pending_json(vec![42; MAX_FRAME_BYTES + 1]).is_err());
    }
    #[test]
    fn sqlite_mixed_compressed_legacy_pending_and_sealed_chunks_survive_reopen() {
        let path = temp_path("mixed-pending-codecs");
        let now = timestamp_ms() as i64;
        {
            let mut conn = connect(&path).unwrap();
            for sequence in 1..=74_i64 {
                let at = now + sequence * 900;
                let frame = serde_json::json!({
                    "sequence":sequence,"capturedAt":at,"capturedMonoMs":sequence*900,
                    "cpu":sequence as f64/4.,"usedMemory":1_000_000_u64,
                    "totalMemory":2_000_000_u64,
                    "topCpu":vec!["repeated executable and process data";90]
                });
                let raw = serde_json::to_vec(&frame).unwrap();
                let payload = if sequence % 2 == 0 {
                    encode_pending_json(raw).unwrap()
                } else {
                    raw
                };
                conn.execute(
                    "INSERT INTO pending(session,sequence,captured_at,payload)
                    VALUES('mixed',?1,?2,?3)",
                    params![sequence, at, payload],
                )
                .unwrap();
            }
            assert_eq!(
                conn.query_row(
                    "SELECT count(*) FROM pending
                WHERE hex(substr(payload,1,8))='5441534B505A3100'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                37
            );
            seal(&mut conn, "mixed").unwrap();
        }
        let archive = RecorderArchive::new(path.clone());
        let rows = archive.range(now, now + 74 * 900, 360).unwrap();
        assert_eq!(rows.len(), 74);
        assert_eq!(rows[0]["sequence"], 1);
        assert_eq!(rows[73]["sequence"], 74);
        assert_eq!(
            rows[50]["topCpu"][0],
            "repeated executable and process data"
        );
        assert_eq!(archive.status().unwrap().chunks, 1);
        assert_eq!(archive.status().unwrap().pending_frames, 14);
        drop(archive);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
    #[test]
    fn exact_journal_recovery_and_zstd_chunk_survive_reopen() {
        let path = temp_path("recovery");
        let base = timestamp_ms() as i64 - 80_000;
        {
            let mut conn = connect(&path).unwrap();
            let session = "test-session";
            conn.execute(
                "INSERT INTO sessions(id,started_at) VALUES(?1,0)",
                [session],
            )
            .unwrap();
            for seq in 1..=74 {
                let frame = serde_json::json!({
                    "sequence":seq,"capturedAt":base+seq*900,
                    "cpu":seq as f64/4.0,"topCpu":[{"pid":42,"creationTicks":"133700000000000012"}],
                    "evidence":[{"sourceSequence":seq/3,"value":seq}],
                });
                conn.execute(
                    "INSERT INTO pending(session,sequence,captured_at,payload) VALUES(?1,?2,?3,?4)",
                    params![
                        session,
                        seq,
                        base + seq * 900,
                        serde_json::to_vec(&frame).unwrap()
                    ],
                )
                .unwrap();
            }
            seal(&mut conn, session).unwrap();
            let blocks: i64 = conn
                .query_row("SELECT count(*) FROM chunks", [], |r| r.get(0))
                .unwrap();
            assert_eq!(blocks, 1);
        }
        let archive = RecorderArchive::new(path.clone());
        let recovered = archive.range(base, base + 80_000, 360).unwrap();
        assert_eq!(recovered.len(), 74);
        assert_eq!(recovered[0]["sequence"], 1);
        assert_eq!(recovered[73]["sequence"], 74);
        assert_eq!(recovered[18]["evidence"][0]["value"], 19);
        assert_eq!(archive.status().unwrap().chunks, 1);
        assert_eq!(archive.status().unwrap().pending_frames, 14);
        let overview = archive.overview(base, base + 80_000, 192).unwrap();
        assert_eq!(
            overview.len(),
            1,
            "One sealed chunk creates one indexed summary"
        );
        assert_eq!(overview[0].frames, 60);
        assert_eq!(overview[0].cpu_min, Some(0.25));
        assert_eq!(overview[0].cpu_max, Some(15.));
        assert_eq!(
            overview[0].memory_min, None,
            "Missing memory measurement must not be synthesized"
        );
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
    #[test]
    fn opt_in_writer_seals_compressed_chunks_and_replays_after_restart() {
        let path = temp_path("writer");
        let archive = RecorderArchive::new(path.clone());
        assert!(!path.exists());
        archive.set_enabled(true).unwrap();
        assert!(archive.enabled());
        let base = timestamp_ms() as i64;
        let mut ring = crate::monitor_history::HistoryRing::default();
        let mut rejected_attempts = 0u64;
        for sequence in 1..=68 {
            let mut snapshot = crate::monitor::Snapshot::empty();
            snapshot.sequence = sequence;
            snapshot.captured_at = (base + (sequence as i64) * 900) as u64;
            snapshot.captured_mono_ms = 10_000 + sequence * 900;
            snapshot.cpu = sequence as f32 / 2.;
            ring.push_with_evidence(&snapshot, Vec::new());
            let frame = ring.newest_shared().unwrap();
            // The recorder uses a deliberately bounded *nonblocking* channel.
            // enqueue() is best effort: under parallel Rust test load even a
            // paced 68-frame synthetic burst may be rejected temporarily.
            // If we need to assert all 68 persist, first prove all 68 were
            // actually ACCEPTED, retrying only explicit backpressure drops
            // within a strict deadline. Never silently treat Dropped as
            // accepted, or loosen durability guarantees for accepted frames.
            let retry_deadline = Instant::now() + Duration::from_secs(4);
            loop {
                match archive.try_enqueue(Arc::clone(&frame)) {
                    EnqueueOutcome::Accepted => break,
                    EnqueueOutcome::Dropped => {
                        rejected_attempts += 1;
                        assert!(
                            Instant::now() < retry_deadline,
                            "Flight Recorder writer could not accept frame {sequence}; \
                             backpressure attempts {rejected_attempts}, \
                             writer error {:?}",
                            archive.inner.error.lock().ok().and_then(|g| g.clone())
                        );
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    EnqueueOutcome::Disabled => {
                        panic!("Opted-in archive unexpectedly disabled at frame {sequence}");
                    }
                }
            }
            // Preserve the paced throughput test without assuming a fixed
            // Windows thread/SQLite scheduling latency on every host.
            std::thread::sleep(Duration::from_millis(22));
        }
        let deadline = Instant::now() + Duration::from_secs(8);
        let mut status = archive.status().unwrap();
        while (status.frames < 68 || status.chunks < 1) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(150));
            status = archive.status().unwrap();
        }
        assert_eq!(
            status.frames, 68,
            "Writer did not commit 68 explicitly accepted frames; \
             backpressure retries {rejected_attempts}, writer error {:?}",
            status.last_error
        );
        assert!(status.chunks >= 1, "Expected 60-frame Zstd block");
        assert_eq!(
            status.dropped_for_backpressure, rejected_attempts,
            "Every rejected try_enqueue must be counted as backpressure; \
             no accepted frame may disappear silently"
        );
        let overview = archive.overview(base, base + 70_000, 128).unwrap();
        assert_eq!(overview.iter().map(|bucket| bucket.frames).sum::<i64>(), 60);
        assert!(overview.iter().all(|bucket| bucket.cpu_max.is_some()));
        archive.set_enabled(false).unwrap();
        assert!(!archive.enabled());
        drop(archive); // must synchronously drain and close Windows handles
        let reopened = RecorderArchive::new(path.clone());
        assert!(
            !reopened.enabled(),
            "Disk opt-out must persist across restarts"
        );
        let recorded = reopened.range(base, base + 70_000, 360).unwrap();
        assert_eq!(recorded.len(), 68);
        assert_eq!(recorded[0]["sequence"], 1);
        assert_eq!(recorded.last().unwrap()["sequence"], 68);
        assert!(
            recorded
                .iter()
                .all(|frame| frame["recordingSession"].is_string())
        );
        drop(reopened);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
    #[test]
    fn corruption_fails_closed_without_inventing_data() {
        let path = temp_path("checksum");
        let conn = connect(&path).unwrap();
        conn.execute(
            "INSERT INTO chunks(session,first_sequence,last_sequence,first_at,last_at,
             frames,raw_size,sha256,payload) VALUES('x',1,1,100,100,1,12,?1,?2)",
            params![vec![0u8; 32], vec![8u8, 1, 2, 3]],
        )
        .unwrap();
        drop(conn);
        let archive = RecorderArchive::new(path.clone());
        assert!(archive.range(0, 200, 10).is_err());
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}
