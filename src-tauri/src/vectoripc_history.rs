//! Recorder ranged-read transfer over projected graph rows (history lane).
//!
//! Owned by the history lane; NOT wired into `lib.rs` (integration owns
//! wiring and would declare this module behind the default-OFF
//! `vectoripc` feature, mirroring `vectoripc_server_adapter`). This
//! module transports ALREADY-PROJECTED graph-range records — the output
//! of `Monitor::graph_range` / `graph_range::Projection` (identity keys
//! sequence/capturedAt/capturedMonoMs/reducedCadence, allowlisted
//! evidence, requested hardware sensors only) — in bounded chunks. It
//! never reads the recorder, never acquires a measurement, creates no
//! second sampler/store, and never sends raw forensic Pcodec blocks
//! across this boundary (that would bypass the projection allowlist).
//! No application op is allocated by this module: ops `0x100..=0x106`
//! remain the only assigned operations, and any recorder-range op
//! requires a separate admitted allocation decision.
//!
//! With the crate `vectoripc` feature enabled, `serde_conversion`
//! lifts real projected `GraphRange` JSON values into the typed model
//! below; the core codec is std-only so it also builds standalone
//! (`rustc --test vectoripc_history.rs`) for focused validation.
//!
//! Wire format is application payload only (transport remains opaque
//! VectorIPC VIPC/1.0): payload version 1, distinct from wire and ABI
//! versions. Chunks are bounded by a caller-chosen cap far below the
//! 16 MiB transport ceiling; decoding works on a caller-owned slice and
//! never allocates from a header-advertised size beyond bytes present.
//!
//! Honesty notes:
//! - The per-chunk checksum is FNV-1a64, a corruption detector for this
//!   prototype fixture only. It is NOT a security/integrity MAC and must
//!   not be promoted as one; production pcodec blocks use SHA-256.
//! - Zero-copy is NOT claimed. Encoding makes one bounded packed Vec per
//!   chunk (a justified copy of projected rows). Decoding makes one owned
//!   copy of strings/values. Bench output reports wire bytes and an
//!   owned-bytes estimate; allocator peak is not instrumented.

use std::collections::{HashSet, VecDeque};
use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

pub const CHUNK_MAGIC: &[u8; 4] = b"HRT1";
pub const PAYLOAD_VERSION: u8 = 1;
pub const SMALL_CHUNK_CAP: usize = 64 * 1024;
pub const DEFAULT_CHUNK_CAP: usize = 256 * 1024;
pub const MAX_STRING_BYTES: usize = 4096;
pub const MAX_ROWS_PER_CHUNK: u32 = 7200;
/// Hard product ceiling for one chunk frame: far below the 16 MiB wire
/// cap, above the 256 KiB default. Caps above this are a typed error.
pub const MAX_CHUNK_CAP_HARD: usize = 1024 * 1024;
/// Epoch/session identity cap, mirroring pcodec `MAX_EPOCH_BYTES`.
pub const MAX_EPOCH_BYTES: usize = 128;
/// Distinct epoch/session identities per chunk (fixed-memory bound on
/// the session dictionary a receiver will materialize).
pub const MAX_SESSIONS_PER_CHUNK: usize = 256;
/// magic(4) version(1) kind(1) transfer_id(8) index(4) flags(1)
/// covered_from(8) covered_to(8) gap_count(2) row_count(4)
/// payload_len(4) checksum(8)
pub const HEADER_BYTES: usize = 4 + 1 + 1 + 8 + 4 + 1 + 8 + 8 + 2 + 4 + 4 + 8;

const KIND_DATA: u8 = 1;
const KIND_FINAL: u8 = 2;
const KIND_ERROR: u8 = 3;
const FLAG_TRUNCATED: u8 = 1 << 0;
const FLAG_RECORDER_AVAILABLE: u8 = 1 << 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GapReason {
    MissingSamples,
    CorruptBlock,
}

impl GapReason {
    fn code(self) -> u8 {
        match self {
            GapReason::MissingSamples => 1,
            GapReason::CorruptBlock => 2,
        }
    }
    fn from_code(code: u8) -> Result<Self, TransferError> {
        match code {
            1 => Ok(GapReason::MissingSamples),
            2 => Ok(GapReason::CorruptBlock),
            _ => Err(TransferError::Corrupt { detail: "unknown gap reason" }),
        }
    }
}

/// Mirror of `flight_recorder::RecorderGap` (camelCase in production JSON).
#[derive(Clone, Debug, PartialEq)]
pub struct Gap {
    pub session: String,
    pub start_at: u64,
    pub end_at: u64,
    pub reason: GapReason,
    pub missing_frames: Option<u64>,
}

/// One allowlisted evidence observation with its OWN clocks/identity
/// (mirrors `HistoricalEvidence` minus the non-graph fields).
#[derive(Clone, Debug, PartialEq)]
pub struct Evidence {
    pub id: String,
    pub group: String,
    pub unit: String,
    pub value_bits: u64,
    pub at: u64,
    pub mono_at_ms: Option<u64>,
    pub source_sequence: u64,
    pub source: String,
}

/// One hardware reading. `None` = reported-but-unavailable (`null` in the
/// projection): a present reading with an unavailable value, distinct
/// from the generation (or reading) being absent entirely.
#[derive(Clone, Debug, PartialEq)]
pub struct Reading {
    pub id: String,
    pub value_bits: Option<u64>,
}

/// One sparse source generation (mirrors projected hardware generations).
#[derive(Clone, Debug, PartialEq)]
pub struct Generation {
    pub source: String,
    pub sequence: u64,
    pub captured_at: u64,
    pub captured_mono_ms: Option<u64>,
    pub status: String,
    pub readings: Vec<Reading>,
}

/// One projected graph row. Floats are stored as bits so round-trips are
/// exact (including `-0.0`); `captured_mono_ms == None` is the legacy
/// mono-absent case and is never synthesized from wall time.
#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub session: String,
    pub sequence: u64,
    pub captured_at: u64,
    pub captured_mono_ms: Option<u64>,
    pub reduced_cadence: bool,
    pub cpu_bits: u64,
    pub used_memory: u64,
    pub total_memory: u64,
    pub logical_cpu_bits: Vec<u64>,
    pub evidence: Vec<Evidence>,
    pub hardware: Vec<Generation>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RangeMeta {
    pub covered_from: u64,
    pub covered_to: u64,
    pub truncated: bool,
    pub recorder_available: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Transfer {
    pub rows: Vec<Row>,
    pub gaps: Vec<Gap>,
    pub meta: RangeMeta,
}

#[derive(Clone, Debug, PartialEq)]
pub enum TransferError {
    /// Caller buffer/chunk cap too small. The frame is consumed upstream;
    /// abort the whole transfer, never retry this frame.
    BufferTooSmall { cap: usize, needed: usize },
    Corrupt { detail: &'static str },
    OutOfOrder,
    Duplicate { session: String, sequence: u64 },
    CoverageInvalid { detail: &'static str },
    ChunkIndex { expected: u32, got: u32 },
    Cancelled,
    QueueFull { dropped: u64 },
    InvalidVersion(u8),
    AppError(String),
    MissingFinal,
    InvalidCap { cap: usize },
    RowCountExceeded { count: u32 },
}

impl fmt::Display for TransferError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            TransferError::BufferTooSmall { cap, needed } => {
                write!(f, "buffer too small: cap={cap} needed={needed} (abort transfer, no retry)")
            }
            TransferError::Corrupt { detail } => write!(f, "corrupt chunk: {detail}"),
            TransferError::OutOfOrder => write!(f, "rows out of order"),
            TransferError::Duplicate { session, sequence } => {
                write!(f, "duplicate row ({session},{sequence})")
            }
            TransferError::CoverageInvalid { detail } => write!(f, "invalid coverage: {detail}"),
            TransferError::ChunkIndex { expected, got } => {
                write!(f, "chunk index {got}, expected {expected}")
            }
            TransferError::Cancelled => write!(f, "transfer cancelled"),
            TransferError::QueueFull { dropped } => {
                write!(f, "bounded queue full, dropped={dropped}")
            }
            TransferError::InvalidVersion(v) => write!(f, "invalid payload version {v}"),
            TransferError::AppError(m) => write!(f, "application error: {m}"),
            TransferError::MissingFinal => write!(f, "missing final chunk"),
            TransferError::InvalidCap { cap } => {
                write!(f, "invalid chunk cap {cap} (hard max {MAX_CHUNK_CAP_HARD})")
            }
            TransferError::RowCountExceeded { count } => {
                write!(f, "row count {count} exceeds cap {MAX_ROWS_PER_CHUNK}")
            }
        }
    }
}

impl std::error::Error for TransferError {}

/// Cooperative cancellation checked between chunks (never mid-row, so a
/// cancelled transfer simply stops producing more chunks).
#[derive(Debug, Default)]
pub struct CancelToken {
    cancelled: AtomicBool,
}

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Relaxed);
    }
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Relaxed)
    }
}

/// Bounded, never-blocking chunk queue: a full queue drops the chunk and
/// counts it (recorder/sampler threads must never stall on transfer).
#[derive(Debug)]
pub struct BoundedChunkQueue {
    capacity: usize,
    dropped: u64,
    queue: VecDeque<Vec<u8>>,
}

impl BoundedChunkQueue {
    pub fn new(capacity: usize) -> Self {
        Self { capacity, dropped: 0, queue: VecDeque::new() }
    }
    pub fn try_push(&mut self, chunk: Vec<u8>) -> Result<(), TransferError> {
        if self.queue.len() >= self.capacity {
            self.dropped += 1;
            return Err(TransferError::QueueFull { dropped: self.dropped });
        }
        self.queue.push_back(chunk);
        Ok(())
    }
    pub fn pop_front(&mut self) -> Option<Vec<u8>> {
        self.queue.pop_front()
    }
    pub fn dropped(&self) -> u64 {
        self.dropped
    }
    pub fn len(&self) -> usize {
        self.queue.len()
    }
    pub fn is_empty(&self) -> bool {
        self.queue.is_empty()
    }
}

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn put_u16(out: &mut Vec<u8>, v: u16) {
    out.extend_from_slice(&v.to_le_bytes());
}
fn put_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}
fn put_u64(out: &mut Vec<u8>, v: u64) {
    out.extend_from_slice(&v.to_le_bytes());
}
fn put_opt_u64(out: &mut Vec<u8>, v: Option<u64>) {
    match v {
        Some(x) => {
            out.push(1);
            put_u64(out, x);
        }
        None => out.push(0),
    }
}
fn put_str(out: &mut Vec<u8>, s: &str) {
    put_u32(out, s.len() as u32);
    out.extend_from_slice(s.as_bytes());
}

fn encode_row(out: &mut Vec<u8>, row: &Row, session_index: &dyn Fn(&str) -> u16) {
    put_u16(out, session_index(&row.session));
    put_u64(out, row.sequence);
    put_u64(out, row.captured_at);
    put_opt_u64(out, row.captured_mono_ms);
    out.push(u8::from(row.reduced_cadence));
    put_u64(out, row.cpu_bits);
    put_u64(out, row.used_memory);
    put_u64(out, row.total_memory);
    put_u16(out, row.logical_cpu_bits.len() as u16);
    for bits in &row.logical_cpu_bits {
        put_u64(out, *bits);
    }
    put_u16(out, row.evidence.len() as u16);
    for e in &row.evidence {
        put_str(out, &e.id);
        put_str(out, &e.group);
        put_str(out, &e.unit);
        put_u64(out, e.value_bits);
        put_u64(out, e.at);
        put_opt_u64(out, e.mono_at_ms);
        put_u64(out, e.source_sequence);
        put_str(out, &e.source);
    }
    put_u16(out, row.hardware.len() as u16);
    for g in &row.hardware {
        put_str(out, &g.source);
        put_u64(out, g.sequence);
        put_u64(out, g.captured_at);
        put_opt_u64(out, g.captured_mono_ms);
        put_str(out, &g.status);
        put_u16(out, g.readings.len() as u16);
        for r in &g.readings {
            put_str(out, &r.id);
            put_opt_u64(out, r.value_bits);
        }
    }
}

fn encode_gap(out: &mut Vec<u8>, gap: &Gap) {
    put_str(out, &gap.session);
    put_u64(out, gap.start_at);
    put_u64(out, gap.end_at);
    out.push(gap.reason.code());
    put_opt_u64(out, gap.missing_frames);
}

/// Encode one raw chunk. Intentionally does NOT validate row order or
/// coverage: `chunk_transfer` validates before encoding, and the receiver
/// re-validates independently (defense in depth; tests craft bad chunks
/// through this raw entry point).
pub fn encode_chunk(
    kind_final: bool,
    transfer_id: u64,
    chunk_index: u32,
    meta: &RangeMeta,
    gaps: &[Gap],
    rows: &[Row],
    sessions: &[String],
    cap: usize,
) -> Result<Vec<u8>, TransferError> {
    if cap > MAX_CHUNK_CAP_HARD {
        return Err(TransferError::InvalidCap { cap });
    }
    if rows.len() > MAX_ROWS_PER_CHUNK as usize {
        return Err(TransferError::RowCountExceeded { count: rows.len() as u32 });
    }
    if sessions.len() > MAX_SESSIONS_PER_CHUNK {
        return Err(TransferError::Corrupt { detail: "session count exceeds cap" });
    }
    let session_index = |s: &str| -> u16 {
        sessions
            .iter()
            .position(|x| x == s)
            .expect("caller supplies complete session dict") as u16
    };
    let mut payload = Vec::new();
    put_u16(&mut payload, sessions.len() as u16);
    for s in sessions {
        put_str(&mut payload, s);
    }
    for row in rows {
        encode_row(&mut payload, row, &session_index);
    }
    if kind_final {
        put_u16(&mut payload, gaps.len() as u16);
        for gap in gaps {
            encode_gap(&mut payload, gap);
        }
    }
    let needed = HEADER_BYTES + payload.len();
    if needed > cap {
        return Err(TransferError::BufferTooSmall { cap, needed });
    }
    let mut flags = 0u8;
    if meta.truncated {
        flags |= FLAG_TRUNCATED;
    }
    if meta.recorder_available {
        flags |= FLAG_RECORDER_AVAILABLE;
    }
    let gap_count: u16 = if kind_final { gaps.len() as u16 } else { 0 };
    let mut out = Vec::with_capacity(needed);
    out.extend_from_slice(CHUNK_MAGIC);
    out.push(PAYLOAD_VERSION);
    out.push(if kind_final { KIND_FINAL } else { KIND_DATA });
    put_u64(&mut out, transfer_id);
    put_u32(&mut out, chunk_index);
    out.push(flags);
    put_u64(&mut out, meta.covered_from);
    put_u64(&mut out, meta.covered_to);
    put_u16(&mut out, gap_count);
    put_u32(&mut out, rows.len() as u32);
    put_u32(&mut out, payload.len() as u32);
    put_u64(&mut out, fnv1a(&payload));
    debug_assert_eq!(out.len(), HEADER_BYTES);
    out.extend_from_slice(&payload);
    Ok(out)
}

fn row_key(row: &Row) -> (u64, String, u64) {
    (row.captured_at, row.session.clone(), row.sequence)
}

/// Projection identity invariants the sender guarantees and the receiver
/// independently re-checks: epoch/session strings are 1..=128 bytes
/// (pcodec epoch cap), and instrument identity (evidence id/source,
/// generation source/status, reading id) is never empty.
fn validate_projection_identity(rows: &[Row], gaps: &[Gap]) -> Result<(), TransferError> {
    let check_epoch = |s: &str| -> Result<(), TransferError> {
        if s.is_empty() || s.len() > MAX_EPOCH_BYTES {
            return Err(TransferError::Corrupt { detail: "epoch identity empty or exceeds 128B" });
        }
        Ok(())
    };
    for row in rows {
        check_epoch(&row.session)?;
        for e in &row.evidence {
            if e.id.is_empty() || e.source.is_empty() {
                return Err(TransferError::Corrupt { detail: "evidence identity empty" });
            }
        }
        for g in &row.hardware {
            if g.source.is_empty() || g.status.is_empty() {
                return Err(TransferError::Corrupt { detail: "generation identity empty" });
            }
            for r in &g.readings {
                if r.id.is_empty() {
                    return Err(TransferError::Corrupt { detail: "reading identity empty" });
                }
            }
        }
    }
    for gap in gaps {
        check_epoch(&gap.session)?;
    }
    Ok(())
}

fn validate_rows_sorted_unique(rows: &[Row]) -> Result<(), TransferError> {
    let mut seen: HashSet<(&str, u64)> = HashSet::new();
    for pair in rows.windows(2) {
        if row_key(&pair[1]) <= row_key(&pair[0]) {
            return Err(TransferError::OutOfOrder);
        }
    }
    for row in rows {
        if !seen.insert((&row.session, row.sequence)) {
            return Err(TransferError::Duplicate {
                session: row.session.clone(),
                sequence: row.sequence,
            });
        }
        if row.sequence == 0 {
            return Err(TransferError::Corrupt { detail: "sequence zero" });
        }
    }
    Ok(())
}

/// Mirror of production `sequence_gaps`: missing sequences inside one
/// recording session only; never across sessions.
pub fn sequence_gaps(rows: &[Row]) -> Vec<Gap> {
    let mut by_session: Vec<(&str, Vec<(u64, u64)>)> = Vec::new();
    for row in rows {
        match by_session.iter_mut().find(|(s, _)| *s == row.session.as_str()) {
            Some((_, v)) => v.push((row.sequence, row.captured_at)),
            None => by_session.push((row.session.as_str(), vec![(row.sequence, row.captured_at)])),
        }
    }
    let mut gaps = Vec::new();
    for (session, mut seqs) in by_session {
        seqs.sort_unstable_by_key(|(seq, _)| *seq);
        for pair in seqs.windows(2) {
            let ((prior, prior_at), (next, next_at)) = (pair[0], pair[1]);
            if next > prior.saturating_add(1) {
                gaps.push(Gap {
                    session: session.to_string(),
                    start_at: prior_at.min(next_at),
                    end_at: prior_at.max(next_at),
                    reason: GapReason::MissingSamples,
                    missing_frames: Some(next - prior - 1),
                });
            }
        }
    }
    gaps.sort_by_key(|g| g.start_at);
    gaps
}

/// Chunk a whole projected transfer. Validates order/uniqueness up front,
/// checks cancellation between chunks, and attaches gaps + cumulative
/// coverage meta only to the final chunk. On cancellation or oversize
/// the whole operation errors (no partial chunk vec is returned).
pub fn chunk_transfer(
    transfer: &Transfer,
    transfer_id: u64,
    cap: usize,
    cancel: &CancelToken,
) -> Result<Vec<Vec<u8>>, TransferError> {
    if cap > MAX_CHUNK_CAP_HARD {
        return Err(TransferError::InvalidCap { cap });
    }
    if cap <= HEADER_BYTES {
        return Err(TransferError::BufferTooSmall { cap, needed: HEADER_BYTES + 1 });
    }
    validate_rows_sorted_unique(&transfer.rows)?;
    validate_projection_identity(&transfer.rows, &transfer.gaps)?;
    let mut sessions: Vec<String> = Vec::new();
    for row in &transfer.rows {
        if !sessions.contains(&row.session) {
            sessions.push(row.session.clone());
        }
    }
    for gap in &transfer.gaps {
        if !sessions.contains(&gap.session) {
            sessions.push(gap.session.clone());
        }
    }
    if sessions.len() > MAX_SESSIONS_PER_CHUNK {
        return Err(TransferError::Corrupt { detail: "session count exceeds cap" });
    }
    // Per-row packed size with this transfer-wide dict (dict itself is
    // encoded per chunk, accounted below via a probe chunk of zero rows).
    let probe_meta = RangeMeta { covered_from: 0, covered_to: 0, truncated: false, recorder_available: false };
    let row_budget_probe = encode_chunk(false, transfer_id, 0, &probe_meta, &[], &[], &sessions, MAX_CHUNK_CAP_HARD)?;
    let dict_overhead = row_budget_probe.len(); // header + dict prefix

    let mut chunks = Vec::new();
    let mut index: u32 = 0;
    let mut start = 0usize;
    while start < transfer.rows.len() {
        if cancel.is_cancelled() {
            return Err(TransferError::Cancelled);
        }
        let mut end = start;
        let mut used = dict_overhead;
        while end < transfer.rows.len() {
            // Cancellation is checked per row while packing, not only
            // per chunk, so a single large chunk cannot run unbounded
            // past a cancel request.
            if cancel.is_cancelled() {
                return Err(TransferError::Cancelled);
            }
            let mut tmp = Vec::new();
            let idx = sessions.iter().position(|s| *s == transfer.rows[end].session).expect("dict complete") as u16;
            encode_row(&mut tmp, &transfer.rows[end], &|_| idx);
            if used + tmp.len() > cap && end > start {
                break;
            }
            if used + tmp.len() > cap {
                return Err(TransferError::BufferTooSmall { cap, needed: used + tmp.len() });
            }
            used += tmp.len();
            end += 1;
        }
        let slice = &transfer.rows[start..end];
        let meta = RangeMeta {
            covered_from: slice.first().map(|r| r.captured_at).unwrap_or(transfer.meta.covered_from),
            covered_to: slice.last().map(|r| r.captured_at).unwrap_or(transfer.meta.covered_to),
            truncated: transfer.meta.truncated,
            recorder_available: transfer.meta.recorder_available,
        };
        chunks.push(encode_chunk(false, transfer_id, index, &meta, &[], slice, &sessions, cap)?);
        index += 1;
        start = end;
    }
    if cancel.is_cancelled() {
        return Err(TransferError::Cancelled);
    }
    // Final chunk: empty rows, cumulative meta + all gaps. If the final
    // data chunk exactly filled the cap, gaps simply ride this chunk.
    chunks.push(encode_chunk(true, transfer_id, index, &transfer.meta, &transfer.gaps, &[], &sessions, cap)?);
    Ok(chunks)
}

struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], TransferError> {
        if self.buf.len() - self.pos < n {
            return Err(TransferError::Corrupt { detail: "truncated payload" });
        }
        let s = &self.buf[self.pos..self.pos + n];
        self.pos += n;
        Ok(s)
    }
    fn u8(&mut self) -> Result<u8, TransferError> {
        Ok(self.take(1)?[0])
    }
    fn u16(&mut self) -> Result<u16, TransferError> {
        Ok(u16::from_le_bytes(self.take(2)?.try_into().expect("fixed width")))
    }
    fn u32(&mut self) -> Result<u32, TransferError> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().expect("fixed width")))
    }
    fn u64(&mut self) -> Result<u64, TransferError> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().expect("fixed width")))
    }
    fn opt_u64(&mut self) -> Result<Option<u64>, TransferError> {
        match self.u8()? {
            0 => Ok(None),
            1 => Ok(Some(self.u64()?)),
            _ => Err(TransferError::Corrupt { detail: "invalid option tag" }),
        }
    }
    fn string(&mut self) -> Result<String, TransferError> {
        let len = self.u32()? as usize;
        if len > MAX_STRING_BYTES {
            return Err(TransferError::Corrupt { detail: "string exceeds cap" });
        }
        let bytes = self.take(len)?;
        String::from_utf8(bytes.to_vec())
            .map_err(|_| TransferError::Corrupt { detail: "invalid utf-8 string" })
    }
    fn remaining(&self) -> usize {
        self.buf.len() - self.pos
    }
}

fn decode_row(r: &mut Reader<'_>, sessions: &[String]) -> Result<Row, TransferError> {
    let sidx = r.u16()? as usize;
    let session = sessions
        .get(sidx)
        .ok_or(TransferError::Corrupt { detail: "session index out of range" })?
        .clone();
    let sequence = r.u64()?;
    let captured_at = r.u64()?;
    let captured_mono_ms = r.opt_u64()?;
    let reduced_cadence = match r.u8()? {
        0 => false,
        1 => true,
        _ => return Err(TransferError::Corrupt { detail: "invalid bool tag" }),
    };
    let cpu_bits = r.u64()?;
    let used_memory = r.u64()?;
    let total_memory = r.u64()?;
    let logical_count = r.u16()? as usize;
    let mut logical_cpu_bits = Vec::with_capacity(logical_count.min(256));
    for _ in 0..logical_count {
        logical_cpu_bits.push(r.u64()?);
    }
    let evidence_count = r.u16()? as usize;
    let mut evidence = Vec::new();
    for _ in 0..evidence_count {
        let item = Evidence {
            id: r.string()?,
            group: r.string()?,
            unit: r.string()?,
            value_bits: r.u64()?,
            at: r.u64()?,
            mono_at_ms: r.opt_u64()?,
            source_sequence: r.u64()?,
            source: r.string()?,
        };
        if item.id.is_empty() || item.source.is_empty() {
            return Err(TransferError::Corrupt { detail: "evidence identity empty" });
        }
        evidence.push(item);
    }
    let hardware_count = r.u16()? as usize;
    let mut hardware = Vec::new();
    for _ in 0..hardware_count {
        let source = r.string()?;
        let sequence = r.u64()?;
        let captured_at = r.u64()?;
        let captured_mono_ms = r.opt_u64()?;
        let status = r.string()?;
        if source.is_empty() || status.is_empty() {
            return Err(TransferError::Corrupt { detail: "generation identity empty" });
        }
        let reading_count = r.u16()? as usize;
        let mut readings = Vec::new();
        for _ in 0..reading_count {
            let reading = Reading { id: r.string()?, value_bits: r.opt_u64()? };
            if reading.id.is_empty() {
                return Err(TransferError::Corrupt { detail: "reading identity empty" });
            }
            readings.push(reading);
        }
        hardware.push(Generation { source, sequence, captured_at, captured_mono_ms, status, readings });
    }
    Ok(Row {
        session,
        sequence,
        captured_at,
        captured_mono_ms,
        reduced_cadence,
        cpu_bits,
        used_memory,
        total_memory,
        logical_cpu_bits,
        evidence,
        hardware,
    })
}

fn decode_gap(r: &mut Reader<'_>) -> Result<Gap, TransferError> {
    let session = r.string()?;
    if session.is_empty() || session.len() > MAX_EPOCH_BYTES {
        return Err(TransferError::Corrupt { detail: "gap epoch identity invalid" });
    }
    Ok(Gap {
        session,
        start_at: r.u64()?,
        end_at: r.u64()?,
        reason: GapReason::from_code(r.u8()?)?,
        missing_frames: r.opt_u64()?,
    })
}

/// First-terminal-wins claim state (prototype mirror of the coordinator
/// health lane's linearizable terminal publication): exactly one of
/// Completed / Cancelled / Failed is ever claimed; later events cannot
/// overwrite it or regress it. The reassembler is single-consumer by
/// construction (like safe-SDK channel ownership), so the claim is a
/// `&mut self` state transition here, not a lock.
#[derive(Clone, Debug)]
pub enum Terminal {
    Completed,
    Cancelled,
    Failed(TransferError),
}

impl Terminal {
    pub fn label(&self) -> &'static str {
        match self {
            Terminal::Completed => "completed",
            Terminal::Cancelled => "cancelled",
            Terminal::Failed(_) => "failed",
        }
    }
}

/// Two-sample liveness evidence (prototype mirror of acceptor progress):
/// strictly increasing `chunks_accepted` across separated snapshots
/// proves the receiver loop progressed; a frozen counter after a
/// terminal claim proves it stopped. Saturating, never wraps.
#[derive(Clone, Debug, PartialEq)]
pub struct ProgressSnapshot {
    pub chunks_accepted: u64,
    pub rows: usize,
    pub terminal: Option<&'static str>,
}

/// Provenance accounting snapshot (Wave 4): rows per epoch/session
/// (sorted by session string for determinism), gap counts by reason
/// (known only after the final chunk claims; zero before), the
/// saturating accepted-chunk counter, and the terminal label. Pure
/// observation — never used for authorization or coverage decisions.
#[derive(Debug, Clone, PartialEq)]
pub struct ProvenanceSnapshot {
    pub sessions: Vec<(String, usize)>,
    pub missing_samples_gaps: usize,
    pub corrupt_block_gaps: usize,
    pub chunks_accepted: u64,
    pub terminal: Option<&'static str>,
}

/// Streaming reassembler. Feed chunks in order (one in flight); any
/// validation failure aborts the whole transfer — callers must discard
/// partial rows and must not extend coverage from them.
#[derive(Debug)]
pub struct Reassembler {
    transfer_id: u64,
    cap: usize,
    expected_index: u32,
    rows: Vec<Row>,
    gaps: Option<Vec<Gap>>,
    meta: Option<RangeMeta>,
    seen: HashSet<(String, u64)>,
    last_key: Option<(u64, String, u64)>,
    finished: bool,
    token: Option<Arc<CancelToken>>,
    terminal: Option<Terminal>,
    progress_chunks: u64,
}

impl Reassembler {
    pub fn new(transfer_id: u64, cap: usize) -> Self {
        Self {
            transfer_id,
            cap,
            expected_index: 0,
            rows: Vec::new(),
            gaps: None,
            meta: None,
            seen: HashSet::new(),
            last_key: None,
            finished: false,
            token: None,
            terminal: None,
            progress_chunks: 0,
        }
    }

    pub fn new_with_token(transfer_id: u64, cap: usize, token: Arc<CancelToken>) -> Self {
        Self { token: Some(token), ..Self::new(transfer_id, cap) }
    }

    fn claim(&mut self, term: Terminal) -> bool {
        if self.terminal.is_none() {
            self.terminal = Some(term);
            true
        } else {
            false
        }
    }

    pub fn progress_snapshot(&self) -> ProgressSnapshot {
        ProgressSnapshot {
            chunks_accepted: self.progress_chunks,
            rows: self.rows.len(),
            terminal: self.terminal.as_ref().map(|t| t.label()),
        }
    }

    pub fn accept(&mut self, chunk: &[u8]) -> Result<(), TransferError> {
        // Terminal state is sticky and first-claimed: once claimed, no
        // later chunk, cancel, or finish can change the disposition.
        if let Some(term) = &self.terminal {
            return Err(match term {
                Terminal::Completed => TransferError::Corrupt { detail: "chunk after final" },
                Terminal::Cancelled => TransferError::Cancelled,
                Terminal::Failed(e) => e.clone(),
            });
        }
        if let Some(token) = &self.token {
            if token.is_cancelled() {
                self.claim(Terminal::Cancelled);
                return Err(TransferError::Cancelled);
            }
        }
        match self.accept_inner(chunk) {
            Ok(()) => {
                self.progress_chunks = self.progress_chunks.saturating_add(1);
                Ok(())
            }
            Err(e) => {
                self.claim(Terminal::Failed(e.clone()));
                Err(e)
            }
        }
    }

    fn accept_inner(&mut self, chunk: &[u8]) -> Result<(), TransferError> {
        if self.cap > MAX_CHUNK_CAP_HARD {
            return Err(TransferError::InvalidCap { cap: self.cap });
        }
        if self.finished {
            return Err(TransferError::Corrupt { detail: "chunk after final" });
        }
        if chunk.len() > self.cap {
            // Mirrors rust-sdk receive() into a caller buffer: the frame
            // is consumed/drained upstream and cannot be reread. Abort.
            return Err(TransferError::BufferTooSmall { cap: self.cap, needed: chunk.len() });
        }
        if chunk.len() < HEADER_BYTES {
            return Err(TransferError::Corrupt { detail: "chunk shorter than header" });
        }
        if &chunk[0..4] != CHUNK_MAGIC {
            return Err(TransferError::Corrupt { detail: "bad magic" });
        }
        let version = chunk[4];
        if version != PAYLOAD_VERSION {
            return Err(TransferError::InvalidVersion(version));
        }
        let kind = chunk[5];
        let transfer_id = u64::from_le_bytes(chunk[6..14].try_into().expect("fixed width"));
        if transfer_id != self.transfer_id {
            return Err(TransferError::Corrupt { detail: "transfer id mismatch" });
        }
        let index = u32::from_le_bytes(chunk[14..18].try_into().expect("fixed width"));
        if index != self.expected_index {
            return Err(TransferError::ChunkIndex { expected: self.expected_index, got: index });
        }
        let flags = chunk[18];
        let covered_from = u64::from_le_bytes(chunk[19..27].try_into().expect("fixed width"));
        let covered_to = u64::from_le_bytes(chunk[27..35].try_into().expect("fixed width"));
        if covered_from > covered_to {
            return Err(TransferError::CoverageInvalid { detail: "covered_from > covered_to" });
        }
        let gap_count = u16::from_le_bytes(chunk[35..37].try_into().expect("fixed width")) as usize;
        let row_count = u32::from_le_bytes(chunk[37..41].try_into().expect("fixed width"));
        if row_count > MAX_ROWS_PER_CHUNK {
            return Err(TransferError::Corrupt { detail: "row count exceeds cap" });
        }
        let payload_len = u32::from_le_bytes(chunk[41..45].try_into().expect("fixed width")) as usize;
        if HEADER_BYTES + payload_len != chunk.len() {
            return Err(TransferError::Corrupt { detail: "payload length mismatch" });
        }
        let checksum = u64::from_le_bytes(chunk[45..53].try_into().expect("fixed width"));
        let payload = &chunk[HEADER_BYTES..];
        if fnv1a(payload) != checksum {
            return Err(TransferError::Corrupt { detail: "checksum mismatch" });
        }

        let meta = RangeMeta {
            covered_from,
            covered_to,
            truncated: flags & FLAG_TRUNCATED != 0,
            recorder_available: flags & FLAG_RECORDER_AVAILABLE != 0,
        };

        match kind {
            KIND_DATA | KIND_FINAL => {}
            KIND_ERROR => {
                let mut r = Reader { buf: payload, pos: 0 };
                // Error payload: session dict is still prefixed by the
                // encoder helpers only for data/final; error chunks built
                // by encode_chunk are never produced by chunk_transfer.
                let _ = &mut r;
                return Err(TransferError::AppError("error chunk received".to_string()));
            }
            _ => return Err(TransferError::Corrupt { detail: "unknown chunk kind" }),
        }

        let mut r = Reader { buf: payload, pos: 0 };
        let session_count = r.u16()? as usize;
        if session_count > MAX_SESSIONS_PER_CHUNK {
            return Err(TransferError::Corrupt { detail: "session count exceeds cap" });
        }
        let mut sessions = Vec::with_capacity(session_count.min(64));
        for _ in 0..session_count {
            let session = r.string()?;
            if session.is_empty() || session.len() > MAX_EPOCH_BYTES {
                return Err(TransferError::Corrupt { detail: "epoch identity empty or exceeds 128B" });
            }
            sessions.push(session);
        }
        let mut chunk_rows = Vec::with_capacity((row_count as usize).min(1024));
        for _ in 0..row_count {
            chunk_rows.push(decode_row(&mut r, &sessions)?);
        }
        let mut chunk_gaps = Vec::new();
        if kind == KIND_FINAL {
            // Payload repeats the gap count (encoder writes u16 len);
            // it must agree with the header count, and be consumed.
            let payload_gap_count = r.u16()? as usize;
            if payload_gap_count != gap_count {
                return Err(TransferError::Corrupt { detail: "gap count mismatch" });
            }
            for _ in 0..gap_count {
                chunk_gaps.push(decode_gap(&mut r)?);
            }
        }
        if r.remaining() != 0 {
            return Err(TransferError::Corrupt { detail: "trailing payload bytes" });
        }
        for row in chunk_rows {
            let key = row_key(&row);
            // Identity (session, sequence) is the dedup authority: report
            // duplicates before ordering so an equal key is not masked
            // as a generic out-of-order row.
            if self.seen.contains(&(row.session.clone(), row.sequence)) {
                return Err(TransferError::Duplicate { session: row.session.clone(), sequence: row.sequence });
            }
            if let Some(last) = &self.last_key {
                if &key <= last {
                    return Err(TransferError::OutOfOrder);
                }
            }
            if row.sequence == 0 {
                return Err(TransferError::Corrupt { detail: "sequence zero" });
            }
            self.seen.insert((row.session.clone(), row.sequence));
            self.last_key = Some(key);
            self.rows.push(row);
        }
        self.expected_index += 1;
        if kind == KIND_FINAL {
            // Gap fidelity cross-check at claim time: transferred
            // MissingSamples gaps must match gaps locally computable
            // from all reassembled rows (production computes them over
            // returned rows only). CorruptBlock gaps pass through as
            // server-reported (their rows are absent by definition).
            let transferred_ms: Vec<Gap> = chunk_gaps
                .iter()
                .filter(|g| g.reason == GapReason::MissingSamples)
                .cloned()
                .collect();
            let mut local_ms = sequence_gaps(&self.rows);
            let sort_key = |g: &Gap| (g.session.clone(), g.start_at, g.end_at, g.missing_frames);
            let mut transferred_sorted = transferred_ms;
            transferred_sorted.sort_by_key(sort_key);
            local_ms.sort_by_key(sort_key);
            if transferred_sorted != local_ms {
                return Err(TransferError::Corrupt { detail: "missing-samples gap mismatch" });
            }
            self.gaps = Some(chunk_gaps);
            self.meta = Some(meta);
            self.finished = true;
            // Completion is claimed only after full validation; a late
            // cancel can never regress a completed transfer.
            self.claim(Terminal::Completed);
        }
        Ok(())
    }

    pub fn finish(self) -> Result<Transfer, TransferError> {
        // Disposition is whatever terminal claim won the race; an
        // unclaimed receiver simply never received its final chunk.
        match &self.terminal {
            Some(Terminal::Completed) => Ok(Transfer {
                rows: self.rows,
                gaps: self.gaps.unwrap_or_default(),
                meta: self.meta.expect("final sets meta"),
            }),
            Some(Terminal::Cancelled) => Err(TransferError::Cancelled),
            Some(Terminal::Failed(e)) => Err(e.clone()),
            None => Err(TransferError::MissingFinal),
        }
    }

    pub fn provenance_snapshot(&self) -> ProvenanceSnapshot {
        let mut sessions: Vec<(String, usize)> = Vec::new();
        for row in &self.rows {
            match sessions.iter_mut().find(|(s, _)| *s == row.session) {
                Some((_, n)) => *n += 1,
                None => sessions.push((row.session.clone(), 1)),
            }
        }
        sessions.sort_by(|a, b| a.0.cmp(&b.0));
        let gaps = self.gaps.as_deref().unwrap_or(&[]);
        ProvenanceSnapshot {
            sessions,
            missing_samples_gaps: gaps.iter().filter(|g| g.reason == GapReason::MissingSamples).count(),
            corrupt_block_gaps: gaps.iter().filter(|g| g.reason == GapReason::CorruptBlock).count(),
            chunks_accepted: self.progress_chunks,
            terminal: self.terminal.as_ref().map(|t| t.label()),
        }
    }

    pub fn rows_so_far(&self) -> usize {
        self.rows.len()
    }
}

pub fn reassemble(chunks: &[Vec<u8>], transfer_id: u64, cap: usize) -> Result<Transfer, TransferError> {
    let mut rx = Reassembler::new(transfer_id, cap);
    for chunk in chunks {
        rx.accept(chunk)?;
    }
    rx.finish()
}

/// Canonical JSON encoding of the same projected records, for size
/// comparison only. Field order is fixed; absent mono is omitted (like
/// production `copy()` skipping nulls); hardware `None` prints `null`.
pub fn transfer_to_json(t: &Transfer) -> String {
    fn esc(s: &str) -> String {
        let mut out = String::with_capacity(s.len());
        for c in s.chars() {
            match c {
                '"' => out.push_str("\\\""),
                '\\' => out.push_str("\\\\"),
                _ => out.push(c),
            }
        }
        out
    }
    fn f64s(bits: u64) -> String {
        format!("{}", f64::from_bits(bits))
    }
    let mut out = String::from("{\"frames\":[");
    for (i, row) in t.rows.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str(&format!(
            "{{\"sequence\":{},\"capturedAt\":{},",
            row.sequence, row.captured_at
        ));
        if let Some(mono) = row.captured_mono_ms {
            out.push_str(&format!("\"capturedMonoMs\":{mono},"));
        }
        out.push_str(&format!(
            "\"reducedCadence\":{},\"recordingSession\":\"{}\",\"cpu\":{},\"usedMemory\":{},\"totalMemory\":{},\"logicalCpuUsage\":[",
            row.reduced_cadence,
            esc(&row.session),
            f64s(row.cpu_bits),
            row.used_memory,
            row.total_memory
        ));
        for (j, bits) in row.logical_cpu_bits.iter().enumerate() {
            if j > 0 {
                out.push(',');
            }
            out.push_str(&f64s(*bits));
        }
        out.push_str("],\"evidence\":[");
        for (j, e) in row.evidence.iter().enumerate() {
            if j > 0 {
                out.push(',');
            }
            out.push_str(&format!(
                "{{\"id\":\"{}\",\"group\":\"{}\",\"unit\":\"{}\",\"value\":{},\"at\":{},",
                esc(&e.id),
                esc(&e.group),
                esc(&e.unit),
                f64s(e.value_bits),
                e.at
            ));
            if let Some(mono) = e.mono_at_ms {
                out.push_str(&format!("\"monoAtMs\":{mono},"));
            }
            out.push_str(&format!("\"sourceSequence\":{},\"source\":\"{}\"}}", e.source_sequence, esc(&e.source)));
        }
        out.push_str("],\"hardware\":[");
        for (j, g) in row.hardware.iter().enumerate() {
            if j > 0 {
                out.push(',');
            }
            out.push_str(&format!(
                "{{\"source\":\"{}\",\"sequence\":{},\"capturedAt\":{},",
                esc(&g.source),
                g.sequence,
                g.captured_at
            ));
            if let Some(mono) = g.captured_mono_ms {
                out.push_str(&format!("\"capturedMonoMs\":{mono},"));
            }
            out.push_str(&format!("\"status\":\"{}\",\"readings\":[", esc(&g.status)));
            for (k, r) in g.readings.iter().enumerate() {
                if k > 0 {
                    out.push(',');
                }
                match r.value_bits {
                    Some(b) => out.push_str(&format!("{{\"id\":\"{}\",\"value\":{}}}", esc(&r.id), f64s(b))),
                    None => out.push_str(&format!("{{\"id\":\"{}\",\"value\":null}}", esc(&r.id))),
                }
            }
            out.push_str("]}");
        }
        out.push_str("]}");
    }
    out.push_str("],\"gaps\":[");
    for (i, g) in t.gaps.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        let reason = match g.reason {
            GapReason::MissingSamples => "missingSamples",
            GapReason::CorruptBlock => "corruptBlock",
        };
        match g.missing_frames {
            Some(n) => out.push_str(&format!(
                "{{\"recordingSession\":\"{}\",\"startAt\":{},\"endAt\":{},\"reason\":\"{reason}\",\"missingFrames\":{n}}}",
                esc(&g.session),
                g.start_at,
                g.end_at
            )),
            None => out.push_str(&format!(
                "{{\"recordingSession\":\"{}\",\"startAt\":{},\"endAt\":{},\"reason\":\"{reason}\",\"missingFrames\":null}}",
                esc(&g.session),
                g.start_at,
                g.end_at
            )),
        }
    }
    out.push_str(&format!(
        "],\"coveredFrom\":{},\"coveredTo\":{},\"truncated\":{},\"recorderAvailable\":{}}}",
        t.meta.covered_from, t.meta.covered_to, t.meta.truncated, t.meta.recorder_available
    ));
    out
}

/// Deterministic fixture transfer: two recording sessions (B is a restart
/// with its sequence reset and legacy mono-absent rows), a per-session
/// missing-sequence hole in B, one synthetic corrupt-block gap in A,
/// hardware null readings + an outage generation, allowlisted evidence,
/// reduced-cadence rows, and a truncated honest coverage span.
pub fn sample_transfer(n_rows: usize) -> Transfer {
    let mut state: u64 = 0x1234_5678_9abc_def0;
    let mut next = move || {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (state >> 33) as u32
    };
    let t0 = 1_800_000_000_000u64;
    let mut rows = Vec::new();
    let half = n_rows / 2;
    for i in 0..half {
        let at = t0 + i as u64 * 900;
        rows.push(Row {
            session: "epoch-A-session-0001".to_string(),
            sequence: i as u64 + 1,
            captured_at: at,
            captured_mono_ms: Some(1000 + i as u64 * 900),
            reduced_cadence: i % 50 == 49,
            cpu_bits: (((i * 37) % 900) as f64 / 10.0).to_bits(),
            used_memory: 4_000_000_000 + i as u64 * 4096,
            total_memory: 16_000_000_000,
            logical_cpu_bits: (0..4).map(|c| (((i + c) % 100) as f64).to_bits()).collect(),
            evidence: if i % 3 == 0 {
                vec![Evidence {
                    id: "disk:0 C:".to_string(),
                    group: "Disk".to_string(),
                    unit: "%".to_string(),
                    value_bits: ((i % 80) as f64).to_bits(),
                    at: at + 5,
                    mono_at_ms: Some(1000 + i as u64 * 900),
                    source_sequence: (i / 3 + 1) as u64,
                    source: "Windows PDH".to_string(),
                }]
            } else {
                Vec::new()
            },
            hardware: if i % 10 == 0 {
                vec![Generation {
                    source: "OpenHardwareMonitor WMI".to_string(),
                    sequence: (i / 10 + 1) as u64,
                    captured_at: at - 50,
                    captured_mono_ms: Some(950 + i as u64 * 900),
                    status: "ready".to_string(),
                    readings: vec![
                        Reading { id: "ohm:/cpu/0/temperature/0".to_string(), value_bits: Some(61.5f64.to_bits()) },
                        Reading { id: "ohm:/cpu/0/load/0".to_string(), value_bits: None },
                    ],
                }]
            } else if i % 10 == 5 {
                vec![Generation {
                    source: "OpenHardwareMonitor WMI".to_string(),
                    sequence: 9000 + (i / 10) as u64,
                    captured_at: at - 40,
                    captured_mono_ms: Some(960 + i as u64 * 900),
                    status: "unavailable".to_string(),
                    readings: vec![],
                }]
            } else {
                Vec::new()
            },
        });
    }
    // Session B: restart, sequence reset, mono absent (legacy), hole at 17-18.
    let b_start = t0 + half as u64 * 450;
    let mut seq = 0u64;
    for i in 0..(n_rows - half) {
        seq += 1;
        if seq == 17 || seq == 18 {
            continue; // missingSamples hole (still consumes no row)
        }
        let at = b_start + i as u64 * 900 + (next() % 30) as u64;
        rows.push(Row {
            session: "epoch-B-session-0002".to_string(),
            sequence: seq,
            captured_at: at,
            captured_mono_ms: None,
            reduced_cadence: false,
            cpu_bits: (((i * 53) % 850) as f64 / 10.0).to_bits(),
            used_memory: 5_000_000_000 + i as u64 * 8192,
            total_memory: 16_000_000_000,
            logical_cpu_bits: (0..4).map(|c| (((i * 2 + c) % 100) as f64).to_bits()).collect(),
            evidence: Vec::new(),
            hardware: Vec::new(),
        });
    }
    rows.sort_by(|a, b| row_key(a).cmp(&row_key(b)));
    let mut gaps = sequence_gaps(&rows);
    if !rows.is_empty() {
        gaps.push(Gap {
            session: "epoch-A-session-0001".to_string(),
            start_at: rows[0].captured_at + 9000,
            end_at: rows[0].captured_at + 15000,
            reason: GapReason::CorruptBlock,
            missing_frames: Some(60),
        });
    }
    gaps.sort_by_key(|g| g.start_at);
    let first_at = rows.first().map(|r| r.captured_at).unwrap_or(t0);
    let last_at = rows.last().map(|r| r.captured_at).unwrap_or(t0);
    Transfer {
        rows,
        gaps,
        meta: RangeMeta {
            covered_from: first_at + 4500,
            covered_to: last_at,
            truncated: true,
            recorder_available: true,
        },
    }
}

/// Estimated owned bytes of a decoded transfer (rows + strings +
/// per-item overhead). An estimate for reporting only — not an
/// allocator measurement; peak allocation is bounded by chunk caps.
pub fn owned_bytes_estimate(t: &Transfer) -> usize {
    let mut total = t.rows.len() * std::mem::size_of::<Row>();
    for row in &t.rows {
        total += row.session.len() + row.logical_cpu_bits.len() * 8;
        for e in &row.evidence {
            total += e.id.len() + e.group.len() + e.unit.len() + e.source.len() + 64;
        }
        for g in &row.hardware {
            total += g.source.len() + g.status.len() + 64;
            for r in &g.readings {
                total += r.id.len() + 16;
            }
        }
    }
    total
}

#[cfg(all(not(test), history_bench))]
fn percentile(sorted: &[u128], pct: usize) -> u128 {
    if sorted.is_empty() {
        return 0;
    }
    let idx = (sorted.len() * pct / 100).min(sorted.len() - 1);
    sorted[idx]
}

#[cfg(all(not(test), history_bench))]
fn main() {
    use std::time::Instant;
    let transfer = sample_transfer(720);
    let cancel = CancelToken::new();

    let json = transfer_to_json(&transfer);
    let json_bytes = json.len();

    let report = |cap: usize, label: &str| {
        let chunks = chunk_transfer(&transfer, 42, cap, &cancel).expect("chunking succeeds");
        let wire: usize = chunks.iter().map(|c| c.len()).sum();
        let back = reassemble(&chunks, 42, cap).expect("reassembly succeeds");
        assert_eq!(back, transfer, "packed round-trip must be exact");
        println!(
            "{label}: cap={cap} chunks={} wire_bytes={wire} json_bytes={json_bytes} ratio={:.3}",
            chunks.len(),
            wire as f64 / json_bytes as f64
        );
        (chunks, wire)
    };
    let (chunks256, _wire256) = report(DEFAULT_CHUNK_CAP, "packed-256KiB");
    let (_chunks64, _wire64) = report(SMALL_CHUNK_CAP, "packed-64KiB");

    // Latency: encode+decode packed (256KiB cap) vs JSON string build.
    // JSON decode is NOT measured (no parser in this standalone fixture);
    // no transport speedup claim is made from these numbers.
    let iters = 200u32;
    let mut packed_us: Vec<u128> = Vec::new();
    let mut json_us: Vec<u128> = Vec::new();
    for _ in 0..iters {
        let t = Instant::now();
        let cs = chunk_transfer(&transfer, 7, DEFAULT_CHUNK_CAP, &cancel).expect("chunk");
        let back = reassemble(&cs, 7, DEFAULT_CHUNK_CAP).expect("reassemble");
        assert_eq!(back.rows.len(), transfer.rows.len());
        packed_us.push(t.elapsed().as_micros());
        let t = Instant::now();
        let j = transfer_to_json(&transfer);
        std::hint::black_box(j.len());
        json_us.push(t.elapsed().as_micros());
    }
    packed_us.sort_unstable();
    json_us.sort_unstable();
    println!(
        "timing iters={iters} packed_encode_decode_us median={} p95={} | json_encode_only_us median={} p95={}",
        percentile(&packed_us, 50),
        percentile(&packed_us, 95),
        percentile(&json_us, 50),
        percentile(&json_us, 95)
    );
    println!(
        "memory rows={} decoded_owned_estimate_bytes={} (estimate, not allocator peak) chunk_cap={} chunks_256k={}",
        transfer.rows.len(),
        owned_bytes_estimate(&transfer),
        DEFAULT_CHUNK_CAP,
        chunks256.len()
    );
    println!("roundtrip_exact=true (asserted for both caps)");
}

/// Conversion from real projected `GraphRange` JSON (the exact shape
/// `Monitor::graph_range` serializes: `frames[]` rows with keys
/// sequence/capturedAt/capturedMonoMs?/reducedCadence/recordingSession?/
/// cpu/usedMemory/totalMemory/logicalCpuUsage?/evidence?/hardware?,
/// `gaps[]`, `coveredFrom`/`coveredTo`/`truncated`/
/// `recorderAvailable`) into the typed transfer model. Fail-closed:
/// any malformed required field yields `None` for the whole value —
/// never a partial or zero-filled row. Floats are preserved as bits
/// (finite only); hardware `value: null` stays a present-but-
/// unavailable reading; absent mono stays absent.
#[cfg(feature = "vectoripc")]
mod serde_conversion {
    use super::*;
    use serde_json::Value;

    fn finite_bits(v: Option<&Value>) -> Option<u64> {
        v.and_then(Value::as_f64).filter(|f| f.is_finite()).map(f64::to_bits)
    }

    fn opt_mono(v: Option<&Value>) -> Option<Option<u64>> {
        match v {
            None => Some(None),
            Some(x) if x.is_null() => Some(None),
            Some(x) => x.as_u64().map(Some),
        }
    }

    pub fn row_from_projected_value(v: &Value) -> Option<Row> {
        let cpu_bits = finite_bits(v.get("cpu"))?;
        let logical_cpu_bits: Vec<u64> = match v.get("logicalCpuUsage") {
            None => Vec::new(),
            Some(Value::Array(items)) => items
                .iter()
                .map(|x| finite_bits(Some(x)))
                .collect::<Option<Vec<_>>>()?,
            Some(_) => return None,
        };
        let evidence: Vec<Evidence> = match v.get("evidence") {
            None => Vec::new(),
            Some(Value::Array(items)) => items
                .iter()
                .map(|e| -> Option<Evidence> {
                    Some(Evidence {
                        id: e.get("id")?.as_str()?.to_string(),
                        group: e.get("group")?.as_str()?.to_string(),
                        unit: e.get("unit")?.as_str()?.to_string(),
                        value_bits: finite_bits(e.get("value"))?,
                        at: e.get("at")?.as_u64()?,
                        mono_at_ms: opt_mono(e.get("monoAtMs"))?,
                        source_sequence: e.get("sourceSequence")?.as_u64()?,
                        source: e.get("source")?.as_str()?.to_string(),
                    })
                })
                .collect::<Option<Vec<_>>>()?,
            Some(_) => return None,
        };
        let hardware: Vec<Generation> = match v.get("hardware") {
            None => Vec::new(),
            Some(Value::Array(items)) => items
                .iter()
                .map(|g| -> Option<Generation> {
                    let readings: Vec<Reading> = match g.get("readings") {
                        Some(Value::Array(rs)) => rs
                            .iter()
                            .map(|r| -> Option<Reading> {
                                let value_bits = match r.get("value") {
                                    None | Some(Value::Null) => None,
                                    Some(x) => Some(finite_bits(Some(x))?),
                                };
                                Some(Reading {
                                    id: r.get("id")?.as_str()?.to_string(),
                                    value_bits,
                                })
                            })
                            .collect::<Option<Vec<_>>>()?,
                        _ => return None,
                    };
                    Some(Generation {
                        source: g.get("source")?.as_str()?.to_string(),
                        sequence: g.get("sequence")?.as_u64()?,
                        captured_at: g.get("capturedAt")?.as_u64()?,
                        captured_mono_ms: opt_mono(g.get("capturedMonoMs"))?,
                        status: g.get("status")?.as_str()?.to_string(),
                        readings,
                    })
                })
                .collect::<Option<Vec<_>>>()?,
            Some(_) => return None,
        };
        Some(Row {
            session: v.get("recordingSession").and_then(Value::as_str).unwrap_or("").to_string(),
            sequence: v.get("sequence")?.as_u64()?,
            captured_at: v.get("capturedAt")?.as_u64()?,
            captured_mono_ms: opt_mono(v.get("capturedMonoMs"))?,
            reduced_cadence: v.get("reducedCadence").and_then(Value::as_bool).unwrap_or(false),
            cpu_bits,
            used_memory: v.get("usedMemory")?.as_u64()?,
            total_memory: v.get("totalMemory")?.as_u64()?,
            logical_cpu_bits,
            evidence,
            hardware,
        })
    }

    pub fn gap_from_value(v: &Value) -> Option<Gap> {
        let reason = match v.get("reason")?.as_str()? {
            "missingSamples" => GapReason::MissingSamples,
            "corruptBlock" => GapReason::CorruptBlock,
            _ => return None,
        };
        Some(Gap {
            session: v.get("recordingSession")?.as_str()?.to_string(),
            start_at: v.get("startAt")?.as_u64()?,
            end_at: v.get("endAt")?.as_u64()?,
            reason,
            missing_frames: opt_mono(v.get("missingFrames"))?,
        })
    }

    pub fn transfer_from_graph_range_value(v: &Value) -> Option<Transfer> {
        let rows: Vec<Row> = v
            .get("frames")?
            .as_array()?
            .iter()
            .map(row_from_projected_value)
            .collect::<Option<Vec<_>>>()?;
        let gaps: Vec<Gap> = match v.get("gaps") {
            None => Vec::new(),
            Some(Value::Array(items)) => items
                .iter()
                .map(gap_from_value)
                .collect::<Option<Vec<_>>>()?,
            Some(_) => return None,
        };
        Some(Transfer {
            rows,
            gaps,
            meta: RangeMeta {
                covered_from: v.get("coveredFrom")?.as_u64()?,
                covered_to: v.get("coveredTo")?.as_u64()?,
                truncated: v.get("truncated").and_then(Value::as_bool).unwrap_or(false),
                recorder_available: v.get("recorderAvailable").and_then(Value::as_bool).unwrap_or(false),
            },
        })
    }
}

#[cfg(feature = "vectoripc")]
pub use serde_conversion::{gap_from_value, row_from_projected_value, transfer_from_graph_range_value};

#[cfg(test)]
mod tests {
    use super::*;

    fn small_transfer() -> Transfer {
        let mut t = sample_transfer(40);
        // Exactness canaries: -0.0 bits and a present-but-null reading.
        t.rows[0].cpu_bits = (-0.0f64).to_bits();
        t
    }

    #[test]
    fn roundtrip_exact_including_nulls_missing_mono_and_negative_zero() {
        let t = small_transfer();
        let chunks = chunk_transfer(&t, 1, DEFAULT_CHUNK_CAP, &CancelToken::new()).unwrap();
        let back = reassemble(&chunks, 1, DEFAULT_CHUNK_CAP).unwrap();
        assert_eq!(back, t);
        assert_eq!(back.rows[0].cpu_bits, (-0.0f64).to_bits());
        // Session B rows keep mono absent (never synthesized from wall).
        assert!(back.rows.iter().filter(|r| r.session.contains("epoch-B")).all(|r| r.captured_mono_ms.is_none()));
        // Null hardware reading present and distinct from absent generation.
        let with_hw = back.rows.iter().find(|r| !r.hardware.is_empty()).expect("hardware row");
        assert!(with_hw.hardware[0].readings.iter().any(|r| r.value_bits.is_none()));
    }

    #[test]
    fn chunking_small_cap_preserves_rows_coverage_and_gaps() {
        let t = sample_transfer(120);
        let cap = 512usize;
        let chunks = chunk_transfer(&t, 9, cap, &CancelToken::new()).unwrap();
        assert!(chunks.len() > 2, "small cap must produce multiple chunks, got {}", chunks.len());
        assert!(chunks.iter().all(|c| c.len() <= cap));
        let back = reassemble(&chunks, 9, cap).unwrap();
        assert_eq!(back.rows, t.rows);
        assert_eq!(back.meta, t.meta);
        assert_eq!(back.gaps, t.gaps);
    }

    #[test]
    fn gaps_are_per_session_and_never_cross_sessions() {
        let t = sample_transfer(200);
        let gaps = sequence_gaps(&t.rows);
        let b_gap = gaps.iter().find(|g| g.session.contains("epoch-B")).expect("B hole");
        assert_eq!(b_gap.reason, GapReason::MissingSamples);
        assert_eq!(b_gap.missing_frames, Some(2));
        assert!(gaps.iter().all(|g| g.session.contains("epoch-A") || g.session.contains("epoch-B")));
        // Fixture also carries the synthetic corrupt-block gap for A.
        assert!(t.gaps.iter().any(|g| g.reason == GapReason::CorruptBlock));
    }

    #[test]
    fn duplicate_row_rejected_by_receiver() {
        let t = small_transfer();
        let sessions = vec![t.rows[0].session.clone()];
        let meta = t.meta;
        let c0 = encode_chunk(false, 3, 0, &meta, &[], &t.rows[0..1], &sessions, DEFAULT_CHUNK_CAP).unwrap();
        let c1 = encode_chunk(true, 3, 1, &meta, &[], &t.rows[0..1], &sessions, DEFAULT_CHUNK_CAP).unwrap();
        let mut rx = Reassembler::new(3, DEFAULT_CHUNK_CAP);
        rx.accept(&c0).unwrap();
        assert!(matches!(rx.accept(&c1), Err(TransferError::Duplicate { .. })));
    }

    #[test]
    fn out_of_order_rejected_by_receiver() {
        let t = small_transfer();
        let sessions = vec![t.rows[0].session.clone(), t.rows[1].session.clone()];
        let meta = t.meta;
        let mut pair = vec![t.rows[1].clone(), t.rows[0].clone()];
        pair.sort_by(|a, b| row_key(b).cmp(&row_key(a)));
        let c0 = encode_chunk(false, 4, 0, &meta, &[], &pair, &sessions, DEFAULT_CHUNK_CAP).unwrap();
        let mut rx = Reassembler::new(4, DEFAULT_CHUNK_CAP);
        assert_eq!(rx.accept(&c0), Err(TransferError::OutOfOrder));
    }

    #[test]
    fn corrupt_checksum_and_truncation_rejected() {
        let t = small_transfer();
        let mut chunks = chunk_transfer(&t, 5, DEFAULT_CHUNK_CAP, &CancelToken::new()).unwrap();
        let last = chunks.last_mut().unwrap();
        let n = last.len();
        last[n - 1] ^= 0xFF;
        assert!(matches!(
            reassemble(&chunks, 5, DEFAULT_CHUNK_CAP),
            Err(TransferError::Corrupt { .. })
        ));
        let t2 = small_transfer();
        let mut chunks2 = chunk_transfer(&t2, 5, DEFAULT_CHUNK_CAP, &CancelToken::new()).unwrap();
        chunks2[0].truncate(HEADER_BYTES + 2);
        assert!(reassemble(&chunks2, 5, DEFAULT_CHUNK_CAP).is_err());
    }

    #[test]
    fn chunk_index_skip_and_missing_final_rejected() {
        let t = sample_transfer(120);
        let chunks = chunk_transfer(&t, 6, 512, &CancelToken::new()).unwrap();
        let mut rx = Reassembler::new(6, 512);
        rx.accept(&chunks[0]).unwrap();
        assert!(matches!(
            rx.accept(&chunks[2]),
            Err(TransferError::ChunkIndex { expected: 1, got: 2 })
        ));
        let mut rx2 = Reassembler::new(6, 512);
        for c in &chunks[..chunks.len() - 1] {
            rx2.accept(c).unwrap();
        }
        assert_eq!(rx2.finish(), Err(TransferError::MissingFinal));
    }

    #[test]
    fn buffer_too_small_aborts_without_retry() {
        let t = small_transfer();
        let sessions = vec![t.rows[0].session.clone()];
        // Encode-time: single row chunk cannot fit a tiny cap.
        assert!(matches!(
            encode_chunk(false, 7, 0, &t.meta, &[], &t.rows[0..1], &sessions, HEADER_BYTES + 4),
            Err(TransferError::BufferTooSmall { .. })
        ));
        // Receive-time: chunk larger than the caller's buffer aborts.
        let chunks = chunk_transfer(&t, 7, DEFAULT_CHUNK_CAP, &CancelToken::new()).unwrap();
        let mut rx = Reassembler::new(7, 128);
        assert!(matches!(rx.accept(&chunks[0]), Err(TransferError::BufferTooSmall { .. })));
    }

    #[test]
    fn invalid_coverage_rejected() {
        let t = small_transfer();
        let sessions = vec![t.rows[0].session.clone()];
        let bad = RangeMeta { covered_from: 200, covered_to: 100, truncated: false, recorder_available: true };
        let c0 = encode_chunk(true, 8, 0, &bad, &[], &[], &sessions, DEFAULT_CHUNK_CAP).unwrap();
        let mut rx = Reassembler::new(8, DEFAULT_CHUNK_CAP);
        assert!(matches!(rx.accept(&c0), Err(TransferError::CoverageInvalid { .. })));
    }

    #[test]
    fn invalid_version_rejected() {
        let t = small_transfer();
        let sessions = vec![t.rows[0].session.clone()];
        let mut c0 = encode_chunk(true, 8, 0, &t.meta, &[], &[], &sessions, DEFAULT_CHUNK_CAP).unwrap();
        c0[4] = 99;
        let mut rx = Reassembler::new(8, DEFAULT_CHUNK_CAP);
        assert_eq!(rx.accept(&c0), Err(TransferError::InvalidVersion(99)));
    }

    #[test]
    fn cancellation_stops_chunking() {
        let t = sample_transfer(120);
        let cancel = CancelToken::new();
        cancel.cancel();
        assert_eq!(
            chunk_transfer(&t, 10, 512, &cancel),
            Err(TransferError::Cancelled)
        );
    }

    #[test]
    fn bounded_queue_backpressure_counts_drops() {
        let mut q = BoundedChunkQueue::new(2);
        q.try_push(vec![1]).unwrap();
        q.try_push(vec![2]).unwrap();
        assert_eq!(q.try_push(vec![3]), Err(TransferError::QueueFull { dropped: 1 }));
        assert_eq!(q.dropped(), 1);
        assert_eq!(q.len(), 2);
        assert_eq!(q.pop_front(), Some(vec![1]));
        q.try_push(vec![3]).unwrap();
        assert_eq!(q.dropped(), 1);
    }

    #[test]
    fn json_and_packed_encode_same_records() {
        let t = small_transfer();
        let json = transfer_to_json(&t);
        // Spot-check canonical JSON shape and null hardware reading.
        assert!(json.contains("\"coveredFrom\":"));
        assert!(json.contains("\"value\":null"));
        assert!(json.contains("\"reason\":\"corruptBlock\""));
        let packed = chunk_transfer(&t, 11, DEFAULT_CHUNK_CAP, &CancelToken::new()).unwrap();
        let wire: usize = packed.iter().map(|c| c.len()).sum();
        assert!(wire < json.len(), "packed {wire} must be smaller than json {}", json.len());
        assert_eq!(reassemble(&packed, 11, DEFAULT_CHUNK_CAP).unwrap(), t);
    }

    #[test]
    fn epoch_too_long_rejected_by_receiver() {
        let mut t = small_transfer();
        let long = "e".repeat(MAX_EPOCH_BYTES + 1);
        t.rows[0].session = long.clone();
        let sessions = vec![long];
        let c0 = encode_chunk(false, 21, 0, &t.meta, &[], &t.rows[0..1], &sessions, DEFAULT_CHUNK_CAP).unwrap();
        let mut rx = Reassembler::new(21, DEFAULT_CHUNK_CAP);
        assert!(matches!(
            rx.accept(&c0),
            Err(TransferError::Corrupt { detail: "epoch identity empty or exceeds 128B" })
        ));
    }

    #[test]
    fn duplicate_identity_different_time_rejected() {
        // (session, sequence) is the identity authority: the same pair at
        // a DIFFERENT captured_at is still a duplicate, not a new row.
        let t = small_transfer();
        let sessions = vec![t.rows[0].session.clone()];
        let mut dup = t.rows[0].clone();
        dup.captured_at += 999_999;
        let seq = dup.sequence;
        let c0 = encode_chunk(false, 22, 0, &t.meta, &[], &t.rows[0..1], &sessions, DEFAULT_CHUNK_CAP).unwrap();
        let c1 = encode_chunk(true, 22, 1, &t.meta, &[], &[dup], &sessions, DEFAULT_CHUNK_CAP).unwrap();
        let mut rx = Reassembler::new(22, DEFAULT_CHUNK_CAP);
        rx.accept(&c0).unwrap();
        assert!(matches!(rx.accept(&c1), Err(TransferError::Duplicate { sequence, .. }) if sequence == seq));
    }

    #[test]
    fn gap_crosscheck_tampered_missing_samples_rejected() {
        let t = sample_transfer(120);
        let chunks = chunk_transfer(&t, 23, 512, &CancelToken::new()).unwrap();
        let n = chunks.len();
        let mut tampered = t.gaps.clone();
        for g in tampered.iter_mut() {
            if g.reason == GapReason::MissingSamples {
                g.missing_frames = Some(99);
            }
        }
        let sessions = vec!["epoch-A-session-0001".to_string(), "epoch-B-session-0002".to_string()];
        let final_chunk = encode_chunk(true, 23, (n - 1) as u32, &t.meta, &tampered, &[], &sessions, 512).unwrap();
        let mut rx = Reassembler::new(23, 512);
        for c in &chunks[..n - 1] {
            rx.accept(c).unwrap();
        }
        // Wave 3: cross-check runs at final-accept claim time, so the
        // tampered final is rejected by accept() itself...
        assert!(matches!(
            rx.accept(&final_chunk),
            Err(TransferError::Corrupt { detail: "missing-samples gap mismatch" })
        ));
        // ...and Failed is sticky: finish() reports the same claim.
        assert!(matches!(
            rx.finish(),
            Err(TransferError::Corrupt { detail: "missing-samples gap mismatch" })
        ));
    }

    #[test]
    fn hard_chunk_cap_enforced_everywhere() {
        let t = small_transfer();
        let over = MAX_CHUNK_CAP_HARD + 1;
        assert_eq!(
            chunk_transfer(&t, 24, over, &CancelToken::new()),
            Err(TransferError::InvalidCap { cap: over })
        );
        let sessions = vec![t.rows[0].session.clone()];
        assert_eq!(
            encode_chunk(false, 24, 0, &t.meta, &[], &t.rows[0..1], &sessions, over),
            Err(TransferError::InvalidCap { cap: over })
        );
        let chunks = chunk_transfer(&t, 24, DEFAULT_CHUNK_CAP, &CancelToken::new()).unwrap();
        let mut rx = Reassembler::new(24, over);
        assert_eq!(rx.accept(&chunks[0]), Err(TransferError::InvalidCap { cap: over }));
    }

    #[test]
    fn receiver_cancellation_aborts_and_latches() {
        let t = sample_transfer(120);
        let chunks = chunk_transfer(&t, 25, 512, &CancelToken::new()).unwrap();
        let token = std::sync::Arc::new(CancelToken::new());
        let mut rx = Reassembler::new_with_token(25, 512, token.clone());
        rx.accept(&chunks[0]).unwrap();
        token.cancel();
        assert_eq!(rx.accept(&chunks[1]), Err(TransferError::Cancelled));
        assert_eq!(rx.accept(&chunks[1]), Err(TransferError::Cancelled));
        assert_eq!(rx.finish(), Err(TransferError::Cancelled));
    }

    #[test]
    fn dropped_chunk_backpressure_breaks_transfer_honestly() {
        let t = sample_transfer(120);
        let chunks = chunk_transfer(&t, 26, 512, &CancelToken::new()).unwrap();
        assert!(chunks.len() > 2);
        let mut q = BoundedChunkQueue::new(1);
        q.try_push(chunks[0].clone()).unwrap();
        assert_eq!(q.try_push(chunks[1].clone()), Err(TransferError::QueueFull { dropped: 1 }));
        assert_eq!(q.dropped(), 1);
        let mut forwarded = Vec::new();
        while let Some(c) = q.pop_front() {
            forwarded.push(c);
        }
        forwarded.extend(chunks[2..].iter().cloned());
        assert_eq!(
            reassemble(&forwarded, 26, 512),
            Err(TransferError::ChunkIndex { expected: 1, got: 2 })
        );
    }

    #[test]
    fn row_count_cap_is_typed_error() {
        let mut t = sample_transfer(40);
        let row = t.rows[0].clone();
        t.rows = vec![row; MAX_ROWS_PER_CHUNK as usize + 1];
        let sessions = vec![t.rows[0].session.clone()];
        assert_eq!(
            encode_chunk(false, 27, 0, &t.meta, &[], &t.rows, &sessions, DEFAULT_CHUNK_CAP),
            Err(TransferError::RowCountExceeded { count: MAX_ROWS_PER_CHUNK + 1 })
        );
    }

    #[test]
    fn terminal_completed_wins_over_late_cancel() {
        // First-terminal-wins: once the final chunk claims Completed, a
        // later cancel can neither regress it nor replace it.
        let t = sample_transfer(120);
        let chunks = chunk_transfer(&t, 31, 512, &CancelToken::new()).unwrap();
        let token = std::sync::Arc::new(CancelToken::new());
        let mut rx = Reassembler::new_with_token(31, 512, token.clone());
        for c in &chunks {
            rx.accept(c).unwrap();
        }
        assert_eq!(rx.progress_snapshot().terminal, Some("completed"));
        token.cancel();
        assert_eq!(
            rx.accept(&chunks[0]),
            Err(TransferError::Corrupt { detail: "chunk after final" })
        );
        let back = rx.finish().unwrap();
        assert_eq!(back.rows, t.rows);
    }

    #[test]
    fn terminal_failed_is_sticky() {
        let t = sample_transfer(120);
        let mut chunks = chunk_transfer(&t, 32, 512, &CancelToken::new()).unwrap();
        let n = chunks[0].len();
        chunks[0][n - 1] ^= 0xFF;
        let mut rx = Reassembler::new(32, 512);
        let expected = TransferError::Corrupt { detail: "checksum mismatch" };
        assert_eq!(rx.accept(&chunks[0]), Err(expected.clone()));
        // Even a perfectly valid chunk afterwards reports the FIRST claim.
        let good = chunk_transfer(&t, 32, 512, &CancelToken::new()).unwrap();
        assert_eq!(rx.accept(&good[0]), Err(expected.clone()));
        assert_eq!(rx.finish(), Err(expected));
    }

    #[test]
    fn progress_snapshot_two_sample_delta_and_freeze() {
        let t = sample_transfer(120);
        let chunks = chunk_transfer(&t, 33, 512, &CancelToken::new()).unwrap();
        let mut rx = Reassembler::new(33, 512);
        let s0 = rx.progress_snapshot();
        assert_eq!(s0, ProgressSnapshot { chunks_accepted: 0, rows: 0, terminal: None });
        rx.accept(&chunks[0]).unwrap();
        let s1 = rx.progress_snapshot();
        assert_eq!(s1.chunks_accepted, 1);
        assert!(s1.rows > 0 && s1.terminal.is_none());
        assert!(s1.chunks_accepted > s0.chunks_accepted, "two-sample delta proves progress");
        for c in &chunks[1..] {
            rx.accept(c).unwrap();
        }
        let s2 = rx.progress_snapshot();
        assert_eq!(s2.chunks_accepted, chunks.len() as u64);
        assert_eq!(s2.terminal, Some("completed"));
        // Frozen after terminal claim: a second sample shows no delta.
        let s3 = rx.progress_snapshot();
        assert_eq!(s2, s3);
    }

    #[test]
    fn epoch_restart_sequence_reset_not_duplicate() {
        // Session restart resets sequences: (A,1) and (B,1) are distinct
        // identities and both survive reassembly.
        let t = sample_transfer(200);
        let chunks = chunk_transfer(&t, 34, DEFAULT_CHUNK_CAP, &CancelToken::new()).unwrap();
        let back = reassemble(&chunks, 34, DEFAULT_CHUNK_CAP).unwrap();
        assert!(back.rows.iter().any(|r| r.session.contains("epoch-A") && r.sequence == 1));
        assert!(back.rows.iter().any(|r| r.session.contains("epoch-B") && r.sequence == 1));
        assert_eq!(back.rows.len(), t.rows.len());
        assert_eq!(back, t);
    }

    #[test]
    fn session_count_cap_rejected() {
        let mut rows = Vec::new();
        for i in 0..(MAX_SESSIONS_PER_CHUNK + 1) {
            rows.push(Row {
                session: format!("epoch-{i:04}"),
                sequence: 1,
                captured_at: 1_800_000_000_000 + i as u64 * 900,
                captured_mono_ms: None,
                reduced_cadence: false,
                cpu_bits: 0.0f64.to_bits(),
                used_memory: 1,
                total_memory: 2,
                logical_cpu_bits: Vec::new(),
                evidence: Vec::new(),
                hardware: Vec::new(),
            });
        }
        let t = Transfer {
            rows,
            gaps: Vec::new(),
            meta: RangeMeta { covered_from: 0, covered_to: u64::MAX, truncated: false, recorder_available: true },
        };
        assert!(matches!(
            chunk_transfer(&t, 41, DEFAULT_CHUNK_CAP, &CancelToken::new()),
            Err(TransferError::Corrupt { detail: "session count exceeds cap" })
        ));
    }

    #[test]
    fn provenance_snapshot_matches_rows_and_gaps() {
        let t = sample_transfer(200);
        let chunks = chunk_transfer(&t, 42, 512, &CancelToken::new()).unwrap();
        let mut rx = Reassembler::new(42, 512);
        rx.accept(&chunks[0]).unwrap();
        let pre = rx.provenance_snapshot();
        assert_eq!(pre.missing_samples_gaps, 0, "gaps unknown before final claim");
        assert_eq!(pre.corrupt_block_gaps, 0);
        assert_eq!(pre.sessions.iter().map(|(_, n)| *n).sum::<usize>(), rx.rows_so_far());
        assert_eq!(pre.chunks_accepted, 1);
        for c in &chunks[1..] {
            rx.accept(c).unwrap();
        }
        let post = rx.provenance_snapshot();
        let mut expected: Vec<(String, usize)> = Vec::new();
        for row in &t.rows {
            match expected.iter_mut().find(|(s, _)| *s == row.session) {
                Some((_, n)) => *n += 1,
                None => expected.push((row.session.clone(), 1)),
            }
        }
        expected.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(post.sessions, expected);
        assert_eq!(post.missing_samples_gaps, 1);
        assert_eq!(post.corrupt_block_gaps, 1);
        assert_eq!(post.chunks_accepted, chunks.len() as u64);
        assert_eq!(post.terminal, Some("completed"));
    }

    #[test]
    fn cancellation_before_packing_leaves_no_partial_output() {
        // Per-row cancel checks during packing: a pre-cancelled token
        // yields a typed error and no partial chunk vec (the Result
        // carries no partial output by construction).
        let t = sample_transfer(200);
        let cancel = CancelToken::new();
        cancel.cancel();
        assert_eq!(
            chunk_transfer(&t, 43, DEFAULT_CHUNK_CAP, &cancel),
            Err(TransferError::Cancelled)
        );
    }
}
