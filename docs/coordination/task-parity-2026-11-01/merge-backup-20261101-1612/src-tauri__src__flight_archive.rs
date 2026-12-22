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
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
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
// Arc<HistoryFrame> messages share the RAM-ring payload. Doubling from 8
// to 16 only reserves pointer slots; it meaningfully improves tolerance of
// brief Windows SQLite/WAL stalls without cloning any sensor/process data.
const MAX_ARCHIVE_QUEUE: usize = 16;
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
    enabled: Arc<AtomicBool>,
    dropped: Arc<AtomicU64>,
    error: Arc<Mutex<Option<String>>>,
    sender: Mutex<Option<SyncSender<ArchiveMessage>>>,
    writer: Mutex<Option<thread::JoinHandle<()>>>,
    path: PathBuf,
    session: String,
}
struct WriterContext {
    enabled: Arc<AtomicBool>,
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
    Flush,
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
    match connect(path).and_then(|conn| {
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
fn store_enabled(path: &Path, enabled: bool) -> Result<(), String> {
    let conn = connect(path)?;
    conn.execute(
        "INSERT INTO settings(name,value) VALUES('enabled',?1)
          ON CONFLICT(name) DO UPDATE SET value=excluded.value",
        [if enabled { "1" } else { "0" }],
    )
    .map_err(db_error)?;
    Ok(())
}
impl RecorderArchive {
    pub fn new(path: PathBuf) -> Self {
        let enabled = enabled_on_disk(&path);
        let session = format!("{}-{}", timestamp_ms(), std::process::id());
        let inner = Arc::new(Inner {
            enabled: Arc::new(AtomicBool::new(enabled)),
            dropped: Arc::new(AtomicU64::new(0)),
            error: Arc::new(Mutex::new(None)),
            sender: Mutex::new(None),
            writer: Mutex::new(None),
            path,
            session,
        });
        let archive = Self { inner };
        if enabled && let Err(error) = archive.start_writer() {
            archive.inner.enabled.store(false, Ordering::Release);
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
            enabled: Arc::clone(&self.inner.enabled),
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
                        Ok(ArchiveMessage::Flush) => {
                            flush(&worker, &mut buffered, &mut connection, &mut pending_count);
                            if !worker.enabled.load(Ordering::Relaxed) && buffered.is_empty() {
                                connection.take();
                                pending_count = None;
                            }
                            last_flush = Instant::now();
                        }
                        Err(RecvTimeoutError::Timeout) => {}
                        Err(RecvTimeoutError::Disconnected) => {
                            flush(&worker, &mut buffered, &mut connection, &mut pending_count);
                            break;
                        }
                    }
                    if !buffered.is_empty()
                        && (buffered.len() >= 3 || last_flush.elapsed() >= Duration::from_secs(2))
                    {
                        flush(&worker, &mut buffered, &mut connection, &mut pending_count);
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
        self.inner.enabled.load(Ordering::Relaxed)
    }
    pub fn enqueue(&self, frame: Arc<HistoryFrame>) {
        if !self.enabled() {
            return;
        }
        if let Ok(guard) = self.inner.sender.lock()
            && let Some(sender) = guard.as_ref()
            && sender.try_send(ArchiveMessage::Frame(frame)).is_ok()
        {
            return;
        }
        self.inner.dropped.fetch_add(1, Ordering::Relaxed);
    }
    pub fn set_enabled(&self, enabled: bool) -> Result<(), String> {
        if enabled {
            self.start_writer()?;
        }
        store_enabled(&self.inner.path, enabled)?;
        self.inner.enabled.store(enabled, Ordering::Release);
        // Accepted frames are flushed before returning to idle.
        if let Ok(guard) = self.inner.sender.lock()
            && let Some(sender) = guard.as_ref()
        {
            let _ = sender.try_send(ArchiveMessage::Flush);
        }
        Ok(())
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
                let (session, raw) = row.map_err(db_error)?;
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
) {
    if buffer.is_empty() {
        return;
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
        }
        Err(error) => {
            *connection = None;
            *pending_count = None;
            set_error(inner, error);
            // Under permanent read-only disk, do not grow unbounded memory.
            if buffer.len() > MAX_ARCHIVE_QUEUE {
                let lost = buffer.len() - MAX_ARCHIVE_QUEUE;
                buffer.drain(0..lost);
                inner.dropped.fetch_add(lost as u64, Ordering::Relaxed);
            }
        }
    }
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
        let data = serde_json::to_vec(frame.as_ref()).map_err(db_error)?;
        if data.len() > MAX_FRAME_BYTES {
            return Err("One historical recording exceeded the frame size limit.".into());
        }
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
                    if frame.cpu.is_finite() {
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
            rows.push(row.map_err(db_error)?);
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
    fn disabled_by_default_without_creating_sensitive_files() {
        let path = temp_path("disabled");
        let archive = RecorderArchive::new(path.clone());
        assert!(!archive.enabled());
        assert!(!path.exists());
        assert_eq!(archive.range(0, 100000, 20).unwrap().len(), 0);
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
        for sequence in 1..=68 {
            let mut snapshot = crate::monitor::Snapshot::empty();
            snapshot.sequence = sequence;
            snapshot.captured_at = (base + (sequence as i64) * 900) as u64;
            snapshot.captured_mono_ms = 10_000 + sequence * 900;
            snapshot.cpu = sequence as f32 / 2.;
            ring.push_with_evidence(&snapshot, Vec::new());
            archive.enqueue(ring.newest_shared().unwrap());
            // Stress actual opt-in writer throughput, without assuming a
            // 68-frame synthetic burst fits an intentionally 8-frame queue.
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
            "Writer did not commit all accepted frames"
        );
        assert!(status.chunks >= 1, "Expected 60-frame Zstd block");
        assert_eq!(status.dropped_for_backpressure, 0);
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
