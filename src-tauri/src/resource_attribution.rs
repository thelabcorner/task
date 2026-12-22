//! Bounded per-process CPU and memory attribution history derived from the
//! existing optional 900 ms snapshot worker. This module never enumerates
//! processes and never touches the primary sampler; it only projects immutable
//! snapshots that were already produced for the Flight Recorder.
//!
//! Accounting boundaries:
//! - Process CPU is an interval rate; `ready == false` means there is no valid
//!   baseline yet and must never be presented as a measured zero.
//! - Process memory is the native sampler's private resident working set
//!   (`memoryKind == "private"`). The portable fallback reports total resident
//!   working set (`memoryKind == "resident"`) and is not additive RAM.
//! - The sum of process contributions can exceed the whole-machine totals.
//!   Totals are stored verbatim; no residual is clamped or fabricated.
use crate::monitor::{ProcessRow, Snapshot};
use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;

const MAX_DIRECT_WIRE_ID: u64 = (1_u64 << 31) - 1;

// Recorder-local IDs restart at one. The OS-generated GUID distinguishes
// generations across independent TASK runtimes so numeric IDs are never
// silently rebound to another process by a surviving client cursor.
fn new_dictionary_epoch() -> String {
    #[cfg(windows)]
    {
        let mut guid = windows_sys::core::GUID::default();
        if unsafe { windows_sys::Win32::System::Com::CoCreateGuid(&mut guid) } >= 0 {
            let tail: String = guid
                .data4
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect();
            return format!(
                "{:08x}-{:04x}-{:04x}-{}-{}",
                guid.data1,
                guid.data2,
                guid.data3,
                &tail[..4],
                &tail[4..]
            );
        }
    }
    // Portable test fallback and an exceptional OS GUID-provider failure.
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT_EPOCH: AtomicU64 = AtomicU64::new(1);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!(
        "fallback-{stamp:032x}-{:08x}-{:016x}",
        std::process::id(),
        NEXT_EPOCH.fetch_add(1, Ordering::Relaxed)
    )
}

/// Matches the Flight Recorder's five-minute, 900 ms bounded window.
pub const MAX_FRAMES: usize = 360;

/// Conservative retained history budget. Each interned process identity
/// and all process samples count against it, including unknown-birth
/// frame-local identities that cannot safely be reused.
const DEFAULT_MAX_BYTES: usize = 24 * 1024 * 1024;

/// Per-frame structural overhead used for byte-budget eviction accounting.
const FRAME_OVERHEAD_BYTES: usize = 128;

/// `[identity id, cpu percent, private/resident bytes, ready 0/1]`.
/// A tuple serializes as a compact JSON array on the wire.
pub type ProcessSample = (u64, f32, u64, u8);

/// Only *verified-format* exact process births are eligible for continuity.
/// An absent or malformed birth token NEVER forms a stable identity key,
/// because Windows may recycle its PID between any two observations.
type IdentityKey = (u32, Arc<str>);

/// Conservative retained-allocation estimate, including hash-map slack for
/// reverse identities, reference counts, cached metadata and Arc headers.
/// This is not an exact allocator measurement; the single-newest-frame
/// exception below is still explicitly documented and tested.
const IDENTITY_OVERHEAD_BYTES: usize = 256;

fn canonical_creation_ticks(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with('0')
        && value.bytes().all(|byte| byte.is_ascii_digit())
        && value.parse::<u64>().is_ok_and(|ticks| ticks > 0)
}

fn identity_bytes(identity: &ProcessIdentity) -> usize {
    IDENTITY_OVERHEAD_BYTES
        .saturating_add(identity.name.len())
        .saturating_add(
            identity
                .creation_ticks
                .as_ref()
                .map_or(0, |ticks| ticks.len()),
        )
}

fn is_false(value: &bool) -> bool {
    !*value
}

fn memory_kind(cpu_sample_source: &str) -> &'static str {
    match cpu_sample_source {
        "nt-kernel" => "private",
        "sysinfo" => "resident",
        _ => "unavailable",
    }
}

fn bounded_cpu(value: f32) -> f32 {
    if value.is_finite() { value } else { 0.0 }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessIdentity {
    pub id: u64,
    pub pid: u32,
    pub creation_ticks: Option<Arc<str>>,
    pub started_at: u64,
    pub name: Arc<str>,
    pub parent_pid: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttributionFrame {
    pub sequence: u64,
    pub captured_at: u64,
    pub captured_mono_ms: u64,
    pub sample_interval_ms: u64,
    pub total_cpu: f32,
    pub used_memory: u64,
    pub total_memory: u64,
    pub cpu_source: &'static str,
    /// Independent system-total provider; a sysinfo fallback cannot be
    /// forcibly reconciled against kernel process CPU-time percentages.
    pub system_cpu_source: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_cpu_window_aligned: Option<bool>,
    pub memory_kind: &'static str,
    /// Only emitted when the native sampler intentionally used the reduced
    /// minimized cadence. Absent means the normal 900 ms cadence was used.
    #[serde(default, skip_serializing_if = "is_false")]
    pub reduced_cadence: bool,
    pub processes: Arc<[ProcessSample]>,
    #[serde(skip)]
    bytes: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttributionResponse {
    pub frames: Vec<AttributionFrame>,
    /// Self-contained packet metadata: every id referenced by `frames` is
    /// resolved here so a client never needs a prior response.
    pub identities: Vec<ProcessIdentity>,
    pub dropped_history: u64,
    /// Older matching frames were omitted (or evicted before the cursor), so
    /// the client must resynchronise instead of assuming continuity.
    pub truncated: bool,
}

/// The server retains no client state. A verified epoch and acknowledged
/// monotonic identity watermark select only newly minted metadata; initial
/// or restarted clients receive all currently retained identities.
pub struct SyncedAttributionResponse {
    pub packet: AttributionResponse,
    pub epoch: String,
    pub known_through: u64,
    pub reset: bool,
    pub use_legacy_wire: bool,
}

fn frame_bytes(process_count: usize) -> usize {
    FRAME_OVERHEAD_BYTES
        .saturating_add(process_count.saturating_mul(std::mem::size_of::<ProcessSample>()))
}

/// Bounded history plus a monotonic identity dictionary.
pub struct AttributionStore {
    identities: HashMap<u64, ProcessIdentity>,
    reverse: HashMap<IdentityKey, u64>,
    /// Reference counts make explicit metadata pruning O(new + evicted rows)
    /// instead of rescanning the whole retained window on every sampler tick.
    references: HashMap<u64, u32>,
    next_id: u64,
    epoch: String,
    frames: VecDeque<AttributionFrame>,
    total_recorded: u64,
    overwritten: u64,
    /// Estimated frame + identity dictionary/index bytes, not just frame rows.
    retained_bytes: usize,
    max_frames: usize,
    max_bytes: usize,
}

impl Default for AttributionStore {
    fn default() -> Self {
        Self::with_limits(MAX_FRAMES, DEFAULT_MAX_BYTES)
    }
}

impl AttributionStore {
    pub fn with_limits(max_frames: usize, max_bytes: usize) -> Self {
        Self {
            identities: HashMap::new(),
            reverse: HashMap::new(),
            references: HashMap::new(),
            // Zero is reserved so a client can use `sequence == 0` as an
            // initial-subscription cursor without colliding with an identity.
            next_id: 1,
            epoch: new_dictionary_epoch(),
            frames: VecDeque::new(),
            total_recorded: 0,
            overwritten: 0,
            retained_bytes: 0,
            max_frames: max_frames.max(1),
            max_bytes: max_bytes.max(1),
        }
    }

    /// Project one already-produced snapshot. Out-of-order or duplicate
    /// generations are ignored so a delayed history worker cannot reorder the
    /// monotonic sequence stream.
    pub fn push(&mut self, snapshot: &Snapshot) {
        if self
            .frames
            .back()
            .is_some_and(|frame| frame.sequence >= snapshot.sequence)
        {
            return;
        }
        let frame = self.build_frame(snapshot);
        let bytes = frame.bytes;
        if self.frames.len() == self.max_frames {
            self.evict_oldest();
        }
        self.frames.push_back(frame);
        self.retained_bytes = self.retained_bytes.saturating_add(bytes);
        self.total_recorded = self.total_recorded.saturating_add(1);
        // Keep the newest frame even if a single snapshot alone exceeds the
        // budget; dropping it would discard the only current evidence.
        while self.frames.len() > 1 && self.retained_bytes > self.max_bytes {
            self.evict_oldest();
        }
        self.compact_metadata_if_sparse();
    }

    /// Newest `limit` records strictly after `sequence`, returned oldest-first.
    /// `sequence == 0` therefore means "latest N", not "oldest N". `truncated`
    /// is true when matching frames were omitted by the limit or evicted before
    /// the cursor.
    pub fn query(&self, sequence: u64, limit: usize, dropped_history: u64) -> AttributionResponse {
        let limit = limit.clamp(1, self.max_frames);
        let mut selected: Vec<&AttributionFrame> = Vec::new();
        let mut matching = 0usize;
        for frame in self.frames.iter().rev() {
            if sequence != 0 && frame.sequence <= sequence {
                break;
            }
            matching += 1;
            if selected.len() < limit {
                selected.push(frame);
            }
        }
        let evicted_before_oldest = sequence != 0
            && self
                .frames
                .front()
                .is_some_and(|oldest| oldest.sequence > sequence.saturating_add(1));
        selected.reverse();
        let frames: Vec<AttributionFrame> = selected.into_iter().cloned().collect();
        // A sequence jump inside the returned window is a dropped admission,
        // not an uninterrupted cadence; the client must not interpolate it.
        let gap = frames
            .windows(2)
            .any(|pair| pair[1].sequence != pair[0].sequence.saturating_add(1));
        let truncated = matching > frames.len() || evicted_before_oldest || gap;
        // A five-minute initial backfill often includes the complete bounded
        // native ring. Reference accounting already proves the dictionary
        // contains precisely the identities used by those retained frames:
        // avoid rehashing 360 x 2,000 sample IDs just to rediscover it.
        // Partial-window and cursor queries still collect ONLY selected IDs.
        let mut identities: Vec<ProcessIdentity> = if frames.len() == self.frames.len() {
            self.identities.values().cloned().collect()
        } else {
            let mut ids: HashSet<u64> = HashSet::new();
            for frame in &frames {
                ids.extend(frame.processes.iter().map(|sample| sample.0));
            }
            ids.into_iter()
                .filter_map(|id| self.identities.get(&id).cloned())
                .collect()
        };
        identities.sort_unstable_by_key(|identity| identity.id);
        AttributionResponse {
            frames,
            identities,
            dropped_history,
            truncated,
        }
    }

    /// Stateless identity synchronization: an initial request includes the
    /// full retained native dictionary, even for a narrow visible window.
    /// An acknowledged watermark skips that metadata thereafter, including
    /// on zoom/backfill. IDs and metadata are immutable within the epoch and
    /// a pruned ID cannot return under the same number.
    pub fn query_synced(
        &self,
        sequence: u64,
        limit: usize,
        dropped_history: u64,
        client_epoch: Option<&str>,
        client_known_through: Option<u64>,
    ) -> SyncedAttributionResponse {
        let mut packet = self.query(sequence, limit, dropped_history);
        let known_through = self.next_id.saturating_sub(1);
        // The high bit is reserved for CPU readiness. If the process has
        // emitted more than 2^31 IDs, retain TAC1's lossless dictionary
        // representation instead of truncating or recycling an identity.
        // If Windows cannot provide a fresh OS GUID, do not trust a
        // timestamp-derived fallback token for cross-restart synchronization:
        // preserve safety with TAC1's self-contained dictionary instead.
        let use_legacy_wire = known_through > MAX_DIRECT_WIRE_ID
            || (cfg!(windows) && self.epoch.starts_with("fallback-"));
        let reset = client_epoch != Some(self.epoch.as_str())
            || client_known_through.is_none_or(|id| id > known_through)
            || use_legacy_wire;
        if !use_legacy_wire {
            let acknowledged = if reset {
                0
            } else {
                client_known_through.unwrap_or(0)
            };
            packet.identities = self
                .identities
                .values()
                .filter(|identity| identity.id > acknowledged)
                .cloned()
                .collect();
            packet
                .identities
                .sort_unstable_by_key(|identity| identity.id);
        }
        SyncedAttributionResponse {
            packet,
            epoch: self.epoch.clone(),
            known_through,
            reset,
            use_legacy_wire,
        }
    }

    #[cfg(any(test, all(windows, feature = "diagnostics")))]
    pub fn retained_frames(&self) -> usize {
        self.frames.len()
    }

    #[cfg(any(test, all(windows, feature = "diagnostics")))]
    pub fn retained_bytes(&self) -> usize {
        self.retained_bytes
    }

    #[cfg(any(test, all(windows, feature = "diagnostics")))]
    pub fn identity_count(&self) -> usize {
        self.identities.len()
    }

    #[cfg(test)]
    pub fn overwritten_frames(&self) -> u64 {
        self.overwritten
    }

    #[cfg(test)]
    pub fn total_recorded(&self) -> u64 {
        self.total_recorded
    }

    fn build_frame(&mut self, snapshot: &Snapshot) -> AttributionFrame {
        let mut processes = Vec::with_capacity(snapshot.rows.len());
        for row in snapshot.rows.iter() {
            // NtQuerySystemInformation includes PID 0 (System Idle Process).
            // Its cumulative kernel CPU time counts processor *idleness*,
            // not busy activity. The global CPU total already excludes idle,
            // so including PID 0 would falsely show e.g. 73% process usage
            // alongside 20% busy CPU. This is NOT Windows System (PID 4),
            // which remains a genuine measured CPU/memory contributor.
            if row.pid == 0 {
                continue;
            }
            let (id, known_birth) = self.intern(row);
            // A negative/NaN/Inf counter is not a measured CPU share even if
            // the upstream readiness bit was accidentally set. An unknown
            // exact birth also cannot prove an interval CPU delta belongs to
            // the same process generation rather than a reused PID.
            let ready = known_birth && row.cpu_ready && row.cpu.is_finite() && row.cpu >= 0.0;
            processes.push((
                id,
                if ready { bounded_cpu(row.cpu) } else { 0.0 },
                row.memory,
                u8::from(ready),
            ));
        }
        let processes: Arc<[ProcessSample]> = processes.into();
        AttributionFrame {
            sequence: snapshot.sequence,
            captured_at: snapshot.captured_at,
            captured_mono_ms: snapshot.captured_mono_ms,
            sample_interval_ms: snapshot.cpu_sample_interval_ms,
            total_cpu: bounded_cpu(snapshot.cpu),
            used_memory: snapshot.used_memory,
            total_memory: snapshot.total_memory,
            cpu_source: snapshot.cpu_sample_source,
            system_cpu_source: snapshot.system_cpu_source,
            system_cpu_window_aligned: snapshot.system_cpu_window_aligned,
            memory_kind: memory_kind(snapshot.cpu_sample_source),
            reduced_cadence: snapshot.reduced_cadence,
            bytes: frame_bytes(processes.len()),
            processes,
        }
    }

    fn intern(&mut self, row: &ProcessRow) -> (u64, bool) {
        let trusted_birth = row
            .creation_ticks
            .as_ref()
            .filter(|value| canonical_creation_ticks(value))
            .cloned();
        let known_birth = trusted_birth.is_some();
        let key = trusted_birth
            .as_ref()
            .map(|ticks| (row.pid, Arc::clone(ticks)));
        let known = key.as_ref().and_then(|key| self.reverse.get(key)).copied();
        let id = if let Some(id) = known {
            id
        } else {
            let id = self.next_id;
            // Saturating at u64::MAX is unreachable in a runtime; IDs are never
            // deliberately recycled even when an identity is pruned.
            self.next_id = self.next_id.saturating_add(1);
            // Unknown-birth rows intentionally have NO reverse key, even
            // when the same PID appears in adjacent 900ms snapshots.
            if let Some(key) = key {
                self.reverse.insert(key, id);
            }
            let identity = ProcessIdentity {
                id,
                pid: row.pid,
                creation_ticks: trusted_birth,
                started_at: row.started_at,
                name: Arc::clone(&row.name),
                parent_pid: row.parent_pid,
            };
            self.retained_bytes = self
                .retained_bytes
                .saturating_add(identity_bytes(&identity));
            self.identities.insert(id, identity);
            id
        };
        let references = self.references.entry(id).or_insert(0);
        *references = references.saturating_add(1);
        (id, known_birth)
    }

    fn evict_oldest(&mut self) {
        if let Some(frame) = self.frames.pop_front() {
            for sample in frame.processes.iter() {
                let unreferenced = if let Some(references) = self.references.get_mut(&sample.0) {
                    *references = references.saturating_sub(1);
                    *references == 0
                } else {
                    false
                };
                if unreferenced {
                    self.references.remove(&sample.0);
                    if let Some(identity) = self.identities.remove(&sample.0) {
                        self.retained_bytes = self
                            .retained_bytes
                            .saturating_sub(identity_bytes(&identity));
                        if let Some(ticks) = identity.creation_ticks {
                            let key = (identity.pid, ticks);
                            if self.reverse.get(&key).is_some_and(|id| *id == sample.0) {
                                self.reverse.remove(&key);
                            }
                        }
                    }
                }
            }
            self.retained_bytes = self.retained_bytes.saturating_sub(frame.bytes);
            self.overwritten = self.overwritten.saturating_add(1);
        }
    }
}

// Intentionally outside the public API: this is optional recorder state, not
// a global heap-trimming operation.
impl AttributionStore {
    /// HashMaps retain high-water bucket capacity even after their entries
    /// expire. Shrink only after severe churn (not every 900ms) so an
    /// unverified-source burst cannot reserve a large dictionary indefinitely.
    fn compact_metadata_if_sparse(&mut self) {
        let should_compact =
            |capacity: usize, active: usize| capacity > active.saturating_mul(4).max(8_192);
        if should_compact(self.identities.capacity(), self.identities.len()) {
            self.identities.shrink_to_fit();
        }
        if should_compact(self.reverse.capacity(), self.reverse.len()) {
            self.reverse.shrink_to_fit();
        }
        if should_compact(self.references.capacity(), self.references.len()) {
            self.references.shrink_to_fit();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(pid: u32, creation: &str, name: &str, cpu: f32, ready: bool, memory: u64) -> ProcessRow {
        ProcessRow {
            pid,
            parent_pid: Some(1),
            started_at: 1_700_000_000,
            creation_ticks: Some(Arc::from(creation)),
            name: Arc::from(name),
            executable: None,
            cpu,
            cpu_ready: ready,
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
    }

    fn snapshot(sequence: u64, cpu_source: &'static str, rows: Vec<ProcessRow>) -> Snapshot {
        Snapshot {
            sequence,
            captured_at: sequence * 900,
            captured_mono_ms: sequence * 900,
            cpu_sample_interval_ms: 900,
            cpu_sample_source: cpu_source,
            total_memory: 64 * 1024 * 1024 * 1024,
            used_memory: 32 * 1024 * 1024 * 1024,
            cpu: 42.5,
            process_count: rows.len(),
            rows: rows.into(),
            ..Snapshot::empty()
        }
    }

    fn point(response: &AttributionResponse, frame: usize, pid: u32) -> ProcessSample {
        let identity = response
            .identities
            .iter()
            .find(|identity| identity.pid == pid)
            .expect("identity must be present");
        *response.frames[frame]
            .processes
            .iter()
            .find(|sample| sample.0 == identity.id)
            .expect("process sample must be present")
    }

    #[test]
    fn synchronized_dictionary_is_epoch_qualified_restart_safe_and_lossless() {
        let mut store = AttributionStore::with_limits(2, DEFAULT_MAX_BYTES);
        store.push(&snapshot(
            1,
            "nt-kernel",
            vec![row(
                21,
                "134000000000000021",
                "older.exe",
                1.25,
                true,
                (1_u64 << 40) + 7,
            )],
        ));
        store.push(&snapshot(
            2,
            "nt-kernel",
            vec![row(31, "134000000000000031", "newer.exe", 3.5, true, 8192)],
        ));
        let initial = store.query_synced(0, 1, 3, None, None);
        assert!(initial.reset);
        assert_eq!(initial.known_through, 2);
        assert!(!initial.use_legacy_wire);
        assert_eq!(initial.packet.frames.len(), 1);
        assert_eq!(
            initial.packet.identities.len(),
            2,
            "first narrow query must include older retained source identity"
        );
        let epoch = initial.epoch.clone();
        let bytes = crate::resource_attribution_wire::encode_synced(&initial).unwrap();
        assert_eq!(&bytes[..4], b"TAC2");
        let size = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
        let meta: serde_json::Value = serde_json::from_slice(&bytes[8..8 + size]).unwrap();
        assert_eq!(meta["reset"], true);
        assert_eq!(meta["epoch"], epoch);
        assert_eq!(meta["knownThrough"], 2);
        assert_eq!(meta["droppedHistory"], 3);
        let source = initial.packet.frames[0].processes[0];
        let flags = u32::from_le_bytes(bytes[8 + size..12 + size].try_into().unwrap());
        assert_eq!(flags & 0x7fff_ffff, source.0 as u32);
        assert_eq!(flags >> 31, u32::from(source.3));
        assert_eq!(
            f32::from_le_bytes(bytes[12 + size..16 + size].try_into().unwrap()).to_bits(),
            source.1.to_bits()
        );
        assert_eq!(
            u64::from_le_bytes(bytes[16 + size..24 + size].try_into().unwrap()),
            source.2
        );

        let acknowledged = store.query_synced(2, 3, 3, Some(&epoch), Some(2));
        assert!(!acknowledged.reset);
        assert_eq!(acknowledged.known_through, 2);
        assert!(acknowledged.packet.identities.is_empty());
        assert_eq!(acknowledged.packet.frames.len(), 0);
        store.push(&snapshot(
            3,
            "nt-kernel",
            vec![row(41, "134000000000000041", "third.exe", 5.0, true, 32)],
        ));
        let next = store.query_synced(2, 3, 0, Some(&epoch), Some(2));
        assert_eq!(next.known_through, 3);
        assert_eq!(next.packet.identities.len(), 1);
        assert_eq!(next.packet.identities[0].pid, 41);
        assert_eq!(next.packet.frames.len(), 1);
        let backfill = store.query_synced(0, 2, 0, Some(&epoch), Some(3));
        assert!(backfill.packet.identities.is_empty());
        assert_eq!(backfill.packet.frames.len(), 2);
        assert_eq!(backfill.packet.frames[0].sequence, 2);
        let refreshed = store.query_synced(0, 1, 0, None, None);
        assert!(refreshed.reset);
        assert_eq!(
            refreshed.packet.identities.len(),
            2,
            "evicted first generation is excluded from a new full handshake"
        );
        assert_eq!(refreshed.known_through, 3);
        assert!(
            store.query_synced(3, 1, 0, Some(&epoch), Some(5)).reset,
            "an acknowledged future cursor must never be trusted"
        );

        let mut restarted = AttributionStore::default();
        restarted.push(&snapshot(
            1,
            "nt-kernel",
            vec![row(
                900,
                "134000000000000900",
                "different.exe",
                12.0,
                true,
                128,
            )],
        ));
        let new_session = restarted.query_synced(2, 1, 0, Some(&epoch), Some(3));
        assert_ne!(new_session.epoch, epoch);
        assert!(new_session.reset);
        assert_eq!(new_session.known_through, 1);
        assert_eq!(new_session.packet.identities[0].pid, 900);
        assert!(
            new_session.packet.frames.is_empty(),
            "a stale sequence after a restart must trigger a client backfill"
        );
        #[cfg(windows)]
        {
            // An OS GUID-provider failure cannot justify trusting an
            // approximate timestamp as a restart-safe synchronization key.
            // In that exceptional case retain fully self-contained TAC1.
            store.epoch = "fallback-untrusted".into();
            let safe = store.query_synced(0, 2, 0, None, None);
            assert!(safe.use_legacy_wire);
            assert_eq!(
                &crate::resource_attribution_wire::encode_synced(&safe).unwrap()[..4],
                b"TAC1"
            );
        }
    }

    #[test]
    fn packed_wire_preserves_actual_source_rows_and_rejects_invalid_packet() {
        let mut store = AttributionStore::default();
        store.push(&snapshot(
            1,
            "nt-kernel",
            vec![
                row(
                    21,
                    "134000000000000021",
                    "fixture.exe",
                    1.2345679,
                    true,
                    (1_u64 << 40) + 7,
                ),
                row(31, "0", "unverified.exe", 9.0, true, 8192),
            ],
        ));
        let packet = store.query(0, 360, 5);
        let encoded = crate::resource_attribution_wire::encode(&packet).unwrap();
        assert_eq!(&encoded[..4], b"TAC1");
        let header_len = u32::from_le_bytes(encoded[4..8].try_into().unwrap()) as usize;
        let header: serde_json::Value =
            serde_json::from_slice(&encoded[8..8 + header_len]).unwrap();
        assert_eq!(header["droppedHistory"], 5);
        assert_eq!(header["frames"][0]["rowCount"], 2);
        assert_eq!(
            header["identities"],
            serde_json::to_value(&packet.identities).unwrap()
        );
        let mut offset = 8 + header_len;
        for frame in &packet.frames {
            for &(id, cpu, memory, ready) in frame.processes.iter() {
                let flags = u32::from_le_bytes(encoded[offset..offset + 4].try_into().unwrap());
                assert_eq!(packet.identities[(flags & 0x7fff_ffff) as usize].id, id);
                assert_eq!(flags >> 31, u32::from(ready));
                assert_eq!(
                    u32::from_le_bytes(encoded[offset + 4..offset + 8].try_into().unwrap()),
                    cpu.to_bits()
                );
                assert_eq!(
                    u64::from_le_bytes(encoded[offset + 8..offset + 16].try_into().unwrap()),
                    memory
                );
                offset += 16;
            }
        }
        assert_eq!(offset, encoded.len());
        let mut invalid = packet.clone();
        invalid.identities.clear();
        assert!(crate::resource_attribution_wire::encode(&invalid).is_err());
        let mut invalid = packet.clone();
        let mut rows = invalid.frames[0].processes.to_vec();
        rows[0].2 = 1_u64 << 53;
        invalid.frames[0].processes = rows.into();
        assert!(crate::resource_attribution_wire::encode(&invalid).is_err());
    }

    #[test]
    fn idle_pid_zero_is_not_a_busy_cpu_process_or_private_memory_contributor() {
        let mut store = AttributionStore::default();
        let mut raw = snapshot(
            1,
            "nt-kernel",
            vec![
                // Native NT SystemProcessInformation includes PID 0 (Idle).
                // Its ~73% accounting measures idle processor time, not busy CPU.
                row(0, "0", "<system>", 73.0, true, 0),
                // PID 4 is the genuine Windows System process and must be kept.
                row(4, "134000000000000004", "System", 2.0, true, 10),
                row(100, "134000000000000100", "worker.exe", 5.0, true, 20),
            ],
        );
        raw.cpu = 20.0;
        store.push(&raw);
        let response = store.query(0, 1, 0);
        assert!(
            response.identities.iter().all(|identity| identity.pid != 0),
            "System Idle (PID 0) is not a busy-CPU or private-memory process"
        );
        assert_eq!(
            response.frames[0].processes.len(),
            2,
            "only the genuine System process and busy user process count"
        );
        assert_eq!(
            point(&response, 0, 4).1,
            2.0,
            "genuine Windows System PID 4 must remain visible"
        );
        assert_eq!(point(&response, 0, 100).1, 5.0);
        assert_eq!(response.frames[0].total_cpu, 20.0);
        let measured: f32 = response.frames[0]
            .processes
            .iter()
            .filter(|row| row.3 == 1)
            .map(|row| row.1)
            .sum();
        assert_eq!(measured, 7.0);
        assert_eq!(response.frames[0].total_cpu - measured, 13.0);
    }

    #[test]
    fn stable_identity_is_not_reused_when_pid_is_recycled() {
        let mut store = AttributionStore::default();
        let first = snapshot(
            1,
            "nt-kernel",
            vec![row(100, "1000", "one.exe", 5.0, true, 10)],
        );
        store.push(&first);
        store.push(&snapshot(
            2,
            "nt-kernel",
            vec![row(100, "1000", "one.exe", 6.0, true, 11)],
        ));
        let reused_pid = snapshot(
            3,
            "nt-kernel",
            vec![row(100, "2000", "two.exe", 7.0, true, 12)],
        );
        store.push(&reused_pid);

        let response = store.query(0, 10, 0);
        let original = response
            .identities
            .iter()
            .find(|identity| identity.creation_ticks.as_deref() == Some("1000"))
            .expect("original identity");
        let recycled = response
            .identities
            .iter()
            .find(|identity| identity.creation_ticks.as_deref() == Some("2000"))
            .expect("recycled identity");
        assert_ne!(original.id, recycled.id);
        assert_eq!(
            response.frames[0]
                .processes
                .iter()
                .find(|sample| sample.0 == original.id)
                .unwrap()
                .1,
            5.0
        );
    }

    #[test]
    fn missing_creation_token_never_asserts_continuity_for_a_reused_pid() {
        let mut store = AttributionStore::default();
        for sequence in 1..=3 {
            let mut source = row(200, "unused", "unverified.exe", sequence as f32, true, 100);
            source.creation_ticks = None;
            store.push(&snapshot(sequence, "sysinfo", vec![source]));
        }
        let answer = store.query(0, 3, 0);
        let ids: Vec<u64> = answer.frames.iter().map(|f| f.processes[0].0).collect();
        assert_eq!(ids.len(), 3);
        assert!(
            ids[0] < ids[1] && ids[1] < ids[2],
            "each observation with unknown exact birth is a distinct source identity"
        );
        assert_eq!(answer.identities.len(), 3);
        assert!(answer.identities.iter().all(|i| i.creation_ticks.is_none()));
    }

    #[test]
    fn malformed_birth_tokens_cannot_be_trusted_as_exact_process_identity() {
        let mut store = AttributionStore::default();
        for (sequence, token) in ["0", "not-a-filetime", "01", "42"].into_iter().enumerate() {
            let source = row(300, token, "maybe.exe", 1.0, true, 100);
            store.push(&snapshot(sequence as u64 + 1, "nt-kernel", vec![source]));
        }
        let answer = store.query(0, 4, 0);
        let ids: Vec<u64> = answer.frames.iter().map(|f| f.processes[0].0).collect();
        assert_eq!(ids.len(), 4);
        assert!(ids.windows(2).all(|p| p[0] < p[1]));
        assert_eq!(
            answer
                .identities
                .iter()
                .filter(|i| i.creation_ticks.is_none())
                .count(),
            3
        );
        assert_eq!(
            answer
                .identities
                .iter()
                .filter(|i| i.creation_ticks.as_deref() == Some("42"))
                .count(),
            1
        );
    }

    #[test]
    fn evicted_identity_is_pruned_and_a_returning_process_gets_a_new_id() {
        let mut store = AttributionStore::with_limits(2, DEFAULT_MAX_BYTES);
        let original = snapshot(
            1,
            "nt-kernel",
            vec![row(7, "700", "seven.exe", 1.0, true, 7)],
        );
        store.push(&original);
        let original_id = store.query(0, 10, 0).identities[0].id;
        assert_eq!(store.identity_count(), 1);

        store.push(&snapshot(2, "nt-kernel", Vec::new()));
        store.push(&snapshot(3, "nt-kernel", Vec::new()));
        assert_eq!(store.retained_frames(), 2);
        assert_eq!(store.identity_count(), 0, "unreferenced metadata is pruned");

        let returning = snapshot(
            4,
            "nt-kernel",
            vec![row(7, "700", "seven.exe", 2.0, true, 8)],
        );
        store.push(&returning);
        let response = store.query(0, 10, 0);
        let new_id = response.identities[0].id;
        assert!(
            new_id > original_id,
            "identifiers are monotonic, never reused"
        );
    }

    #[test]
    fn initial_query_returns_the_latest_limit_in_ascending_order() {
        let mut store = AttributionStore::default();
        for sequence in 1..=10 {
            store.push(&snapshot(
                sequence,
                "nt-kernel",
                vec![row(sequence as u32, "1", "p.exe", 1.0, true, 1)],
            ));
        }
        let response = store.query(0, 3, 0);
        assert_eq!(
            response
                .frames
                .iter()
                .map(|frame| frame.sequence)
                .collect::<Vec<_>>(),
            vec![8, 9, 10]
        );
        assert!(response.truncated);

        let all = store.query(0, MAX_FRAMES as usize, 0);
        assert_eq!(all.frames.len(), 10);
        assert!(!all.truncated);
    }

    #[test]
    fn incremental_query_is_exclusive_ascending_and_reports_truncation() {
        let mut store = AttributionStore::default();
        for sequence in 1..=10 {
            store.push(&snapshot(sequence, "nt-kernel", Vec::new()));
        }
        let newest = store.query(5, 2, 0);
        assert_eq!(
            newest
                .frames
                .iter()
                .map(|frame| frame.sequence)
                .collect::<Vec<_>>(),
            vec![9, 10]
        );
        assert!(newest.truncated);

        let exact = store.query(8, 2, 0);
        assert_eq!(
            exact
                .frames
                .iter()
                .map(|frame| frame.sequence)
                .collect::<Vec<_>>(),
            vec![9, 10]
        );
        assert!(!exact.truncated);
        assert!(store.query(10, 2, 0).frames.is_empty());
    }

    #[test]
    fn dropped_sequence_gap_flags_truncation() {
        let mut store = AttributionStore::default();
        store.push(&snapshot(1, "nt-kernel", Vec::new()));
        store.push(&snapshot(3, "nt-kernel", Vec::new()));
        let response = store.query(0, MAX_FRAMES, 1);
        assert!(response.truncated);
        assert_eq!(response.dropped_history, 1);
    }

    #[test]
    fn missing_cpu_baseline_is_preserved_as_not_ready() {
        let mut store = AttributionStore::default();
        store.push(&snapshot(
            1,
            "nt-kernel",
            vec![
                row(1, "10", "cold.exe", 0.0, false, 100),
                row(2, "20", "warm.exe", 12.5, true, 200),
            ],
        ));
        let response = store.query(0, 1, 0);
        let cold = point(&response, 0, 1);
        let warm = point(&response, 0, 2);
        assert_eq!(cold.3, 0);
        assert_eq!(cold.1, 0.0);
        assert_eq!(warm.3, 1);
        assert_eq!(warm.1, 12.5);
    }

    #[test]
    fn unverified_creation_time_never_asserts_a_cpu_delta_across_pid_reuse() {
        let mut store = AttributionStore::default();
        for sequence in 1..=2 {
            let mut row = row(733, "0", "kernel-unverified.exe", 73.0, true, 100);
            row.creation_ticks = None;
            store.push(&snapshot(sequence, "nt-kernel", vec![row]));
        }
        let query = store.query(0, 2, 0);
        assert_ne!(
            query.frames[0].processes[0].0,
            query.frames[1].processes[0].0
        );
        assert_eq!(
            query.frames[0].processes[0].3, 0,
            "a native PID-only delta cannot prove the same process lifetime"
        );
        assert_eq!(
            query.frames[1].processes[0].3, 0,
            "unverified process CPU is missing, not a confidently measured 73%"
        );
        assert!(
            query
                .identities
                .iter()
                .all(|identity| identity.creation_ticks.is_none())
        );
    }

    #[test]
    fn negative_cpu_or_nonfinite_counter_is_unready_not_a_measured_zero() {
        let mut store = AttributionStore::default();
        store.push(&snapshot(
            1,
            "nt-kernel",
            vec![
                row(1, "10", "negative.exe", -5.0, true, 100),
                row(2, "20", "nan.exe", f32::NAN, true, 200),
                row(3, "30", "inf.exe", f32::INFINITY, true, 300),
                row(4, "40", "measured.exe", 8.5, true, 400),
            ],
        ));
        let response = store.query(0, 1, 0);
        for pid in [1, 2, 3] {
            let sample = point(&response, 0, pid);
            assert_eq!(sample.3, 0, "invalid CPU counter is not ready");
            assert_eq!(
                sample.1, 0.0,
                "zero is only a wire placeholder with ready=0"
            );
        }
        assert_eq!(point(&response, 0, 4).3, 1);
        assert_eq!(point(&response, 0, 4).1, 8.5);
    }

    #[test]
    fn memory_kind_tracks_native_private_and_fallback_resident() {
        let native = snapshot(1, "nt-kernel", vec![row(1, "10", "a.exe", 1.0, true, 500)]);
        let mut store = AttributionStore::default();
        store.push(&native);
        assert_eq!(store.query(0, 1, 0).frames[0].memory_kind, "private");

        let fallback = snapshot(2, "sysinfo", vec![row(2, "20", "b.exe", 1.0, true, 600)]);
        store.push(&fallback);
        let response = store.query(0, 1, 0);
        assert_eq!(response.frames[0].memory_kind, "resident");
        assert_eq!(response.frames[0].used_memory, 32 * 1024 * 1024 * 1024);
        assert_eq!(response.frames[0].total_memory, 64 * 1024 * 1024 * 1024);
    }

    #[test]
    fn process_sums_may_exceed_totals_without_clamping() {
        let rows = vec![
            row(1, "10", "a.exe", 90.0, true, 20 * 1024 * 1024 * 1024),
            row(2, "20", "b.exe", 90.0, true, 20 * 1024 * 1024 * 1024),
        ];
        let mut store = AttributionStore::default();
        store.push(&snapshot(1, "nt-kernel", rows));
        let frame = &store.query(0, 1, 0).frames[0];
        let sum: u64 = frame.processes.iter().map(|sample| sample.2).sum();
        assert!(sum > frame.used_memory, "no invented balancing residual");
        assert_eq!(frame.used_memory, 32 * 1024 * 1024 * 1024);
        assert_eq!(frame.total_cpu, 42.5);
    }

    #[test]
    fn history_is_bounded_to_360_frames_with_oldest_first_eviction() {
        let mut store = AttributionStore::default();
        for sequence in 1..=400 {
            store.push(&snapshot(sequence, "nt-kernel", Vec::new()));
        }
        assert_eq!(store.retained_frames(), MAX_FRAMES);
        assert_eq!(store.overwritten_frames(), 40);
        assert_eq!(store.total_recorded(), 400);
        let response = store.query(0, MAX_FRAMES as usize, 0);
        assert_eq!(response.frames.first().unwrap().sequence, 41);
        assert_eq!(response.frames.last().unwrap().sequence, 400);
        assert!(!response.truncated);
        assert!(store.query(0, MAX_FRAMES as usize, 0).frames.len() == MAX_FRAMES);
    }

    #[test]
    fn byte_budget_evicts_oldest_frames() {
        let budget = 2_000usize;
        let mut store = AttributionStore::with_limits(MAX_FRAMES, budget);
        for sequence in 1..=100 {
            store.push(&snapshot(
                sequence,
                "nt-kernel",
                vec![
                    row(1, "1", "a.exe", 1.0, true, 1),
                    row(2, "2", "b.exe", 1.0, true, 1),
                ],
            ));
        }
        assert!(store.retained_frames() < 100);
        assert!(store.retained_bytes() <= budget);
        let response = store.query(0, MAX_FRAMES as usize, 0);
        assert_eq!(response.frames.last().unwrap().sequence, 100);
        assert_eq!(
            response.frames.first().unwrap().sequence as usize,
            101 - response.frames.len()
        );
    }

    #[test]
    fn unknown_birth_process_churn_is_bounded_by_metadata_and_frame_bytes() {
        let budget = 12_000usize;
        let mut store = AttributionStore::with_limits(MAX_FRAMES, budget);
        let long_name = format!("fallback-{}.exe", "x".repeat(160));
        for sequence in 1..=75 {
            let rows = (0..10)
                .map(|i| {
                    let mut source = row(900 + i, "0", &long_name, i as f32, true, 4096);
                    source.creation_ticks = None;
                    source
                })
                .collect();
            store.push(&snapshot(sequence, "sysinfo", rows));
            assert!(
                store.retained_bytes() <= budget,
                "unverified process identities must count against retention budget"
            );
            assert!(store.retained_frames() <= 3);
            assert_eq!(
                store.reverse.len(),
                0,
                "unknown process creation tokens must never enter reverse identity index"
            );
            assert_eq!(store.references.len(), store.identity_count());
        }
        let result = store.query(0, MAX_FRAMES, 0);
        assert!(result.frames.len() >= 2);
        assert_eq!(result.frames.last().unwrap().sequence, 75);
        assert_eq!(result.identities.len(), result.frames.len() * 10);
        assert!(
            result
                .identities
                .iter()
                .all(|identity| identity.creation_ticks.is_none())
        );
        let all_ids: HashSet<u64> = result
            .frames
            .iter()
            .flat_map(|frame| frame.processes.iter().map(|sample| sample.0))
            .collect();
        assert_eq!(
            all_ids.len(),
            result.identities.len(),
            "no ID can span two observations without an exact process birth token"
        );
        let frame_only = result
            .frames
            .iter()
            .map(|frame| frame_bytes(frame.processes.len()))
            .sum::<usize>();
        assert!(
            store.retained_bytes() > frame_only,
            "the estimated budget must include identity names, keys and indexes"
        );
    }

    #[test]
    fn one_oversize_frame_stays_self_contained_without_retaining_previous_metadata() {
        let mut store = AttributionStore::with_limits(MAX_FRAMES, 1_024);
        for sequence in 1..=3 {
            let name = format!("long-{}-{}.exe", sequence, "x".repeat(2_000));
            let source = row(sequence as u32, &sequence.to_string(), &name, 2.0, true, 10);
            store.push(&snapshot(sequence, "nt-kernel", vec![source]));
            assert_eq!(
                store.retained_frames(),
                1,
                "preserve the newest complete frame when it alone exceeds the budget"
            );
            assert_eq!(store.identity_count(), 1);
            assert_eq!(store.references.len(), 1);
            assert_eq!(store.reverse.len(), 1);
            assert!(
                store.retained_bytes() > 1_024,
                "document the single-frame exception rather than claiming a hard cap"
            );
        }
        let packet = store.query(0, MAX_FRAMES, 0);
        assert_eq!(packet.frames[0].sequence, 3);
        assert_eq!(packet.identities.len(), 1);
        assert_eq!(packet.identities[0].pid, 3);
    }

    #[test]
    fn full_ring_dictionary_fast_path_and_partial_query_return_exact_id_sets() {
        let mut store = AttributionStore::with_limits(3, DEFAULT_MAX_BYTES);
        store.push(&snapshot(
            1,
            "nt-kernel",
            vec![row(1, "100", "old.exe", 2.0, true, 10)],
        ));
        store.push(&snapshot(
            2,
            "nt-kernel",
            vec![
                row(1, "100", "old.exe", 2.0, true, 10),
                row(2, "200", "later.exe", 3.0, true, 20),
            ],
        ));
        store.push(&snapshot(
            3,
            "nt-kernel",
            vec![row(2, "200", "later.exe", 5.0, true, 30)],
        ));
        let all = store.query(0, 3, 0);
        assert_eq!(all.identities.len(), 2);
        assert_eq!(all.frames.len(), 3);
        assert!(
            all.identities[0].id < all.identities[1].id,
            "the optimized full-ring query still has deterministic ordering"
        );
        let latest = store.query(0, 1, 0);
        assert_eq!(
            latest.identities.len(),
            1,
            "a partial query must not leak identities from unselected older frames"
        );
        assert_eq!(latest.identities[0].pid, 2);
        store.push(&snapshot(4, "nt-kernel", Vec::new()));
        store.push(&snapshot(5, "nt-kernel", Vec::new()));
        assert_eq!(
            store.identity_count(),
            1,
            "evict the last reference to pid 1 while retaining pid 2"
        );
        let complete = store.query(0, 3, 0);
        assert_eq!(complete.identities.len(), 1);
        assert_eq!(complete.identities[0].pid, 2);
    }

    #[test]
    fn severe_process_churn_releases_retired_hashmap_bucket_capacity() {
        let mut store = AttributionStore::with_limits(1, DEFAULT_MAX_BYTES);
        let mut rows = Vec::with_capacity(10_000);
        for i in 0..10_000u32 {
            let mut source = row(10_000 + i, "0", "unverified.exe", 1.0, true, 1);
            source.creation_ticks = None;
            rows.push(source);
        }
        store.push(&snapshot(1, "sysinfo", rows));
        assert_eq!(store.identity_count(), 10_000);
        assert!(store.identities.capacity() > 8_192);
        assert!(store.references.capacity() > 8_192);

        store.push(&snapshot(
            2,
            "nt-kernel",
            vec![row(1, "133900000000000000", "stable.exe", 2.0, true, 4)],
        ));
        assert_eq!(store.retained_frames(), 1);
        assert_eq!(store.identity_count(), 1);
        assert!(store.identities.capacity() <= 8_192);
        assert!(store.references.capacity() <= 8_192);
        assert_eq!(store.reverse.len(), 1);
        assert_eq!(store.query(0, 1, 0).identities[0].pid, 1);
    }

    /// Run explicitly with:
    /// cargo test --lib resource_attribution::tests::synthetic_2000_process_history_profile -- --ignored --nocapture
    /// This does NOT enumerate user processes or run ETW. Timing includes
    /// optional store admission, queries and JSON encoding, not the OS sampler,
    /// IPC transport, WebView2 deserialization or actual system allocator size.
    #[test]
    #[ignore = "explicit synthetic 2000-process 360-frame performance characterization"]
    fn synthetic_2000_process_history_profile() {
        use std::time::Instant;

        const PROCESS_COUNT: u32 = 2_000;
        const SNAPSHOT_COUNT: u64 = 360;
        let source: Vec<ProcessRow> = (1..=PROCESS_COUNT)
            .map(|pid| {
                let creation = (134_000_000_000_000_000_u64 + pid as u64).to_string();
                row(
                    pid + 10_000,
                    &creation,
                    "synthetic-worker.exe",
                    0.25,
                    true,
                    4_096,
                )
            })
            .collect();
        let mut stable = AttributionStore::default();
        let mut frame = snapshot(1, "nt-kernel", source);
        let mut push_us = Vec::with_capacity(SNAPSHOT_COUNT as usize);
        for sequence in 1..=SNAPSHOT_COUNT {
            frame.sequence = sequence;
            frame.captured_at = sequence * 900;
            let started = Instant::now();
            stable.push(&frame);
            push_us.push(started.elapsed().as_micros() as u64);
        }
        assert_eq!(stable.retained_frames(), 360);
        assert_eq!(stable.identity_count(), PROCESS_COUNT as usize);
        assert!(stable.retained_bytes() <= DEFAULT_MAX_BYTES);
        push_us.sort_unstable();
        let started = Instant::now();
        let initial = stable.query(0, MAX_FRAMES, 0);
        let initial_query_ms = started.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(initial.frames.len(), 360);
        assert_eq!(initial.identities.len(), PROCESS_COUNT as usize);
        assert!(!initial.truncated);
        let started = Instant::now();
        let initial_json = serde_json::to_vec(&initial).unwrap();
        let full_serialize_ms = started.elapsed().as_secs_f64() * 1000.0;
        let started = Instant::now();
        let latest = stable.query(359, 1, 0);
        let latest_query_ms = started.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(latest.frames.len(), 1);
        assert_eq!(latest.identities.len(), PROCESS_COUNT as usize);
        let latest_json = serde_json::to_vec(&latest).unwrap();
        println!(
            "TASK_SYNTHETIC_STABLE processes={} frames=360 estimated_bytes={} push_p50_us={} push_p95_us={} initial_query_ms={:.3} full_json_ms={:.3} full_json_bytes={} incremental_query_ms={:.3} incremental_json_bytes={}",
            PROCESS_COUNT,
            stable.retained_bytes(),
            push_us[push_us.len() / 2],
            push_us[push_us.len() * 95 / 100],
            initial_query_ms,
            full_serialize_ms,
            initial_json.len(),
            latest_query_ms,
            latest_json.len(),
        );

        // Failure-mode test: the same apparent PIDs arrive with no exact
        // creation tokens. Safely distinguish samples even if this degrades
        // the five-minute retention depth. Never merge them across snapshots.
        let unknown_rows: Vec<ProcessRow> = (1..=PROCESS_COUNT)
            .map(|pid| {
                let mut entry = row(pid + 10_000, "0", "unknown-worker.exe", 0.25, true, 4_096);
                entry.creation_ticks = None;
                entry
            })
            .collect();
        let mut unknown = AttributionStore::default();
        let mut frame = snapshot(1, "sysinfo", unknown_rows);
        for sequence in 1..=SNAPSHOT_COUNT {
            frame.sequence = sequence;
            frame.captured_at = sequence * 900;
            unknown.push(&frame);
            assert!(unknown.retained_bytes() <= DEFAULT_MAX_BYTES);
        }
        let retained = unknown.retained_frames();
        assert!(retained < 360, "retain safety over invented PID continuity");
        assert_eq!(unknown.identity_count(), retained * PROCESS_COUNT as usize);
        let answer = unknown.query(0, MAX_FRAMES, 0);
        assert_eq!(answer.identities.len(), unknown.identity_count());
        assert!(
            answer
                .frames
                .iter()
                .all(|frame| frame.processes.iter().all(|row| row.3 == 0))
        );
        println!(
            "TASK_SYNTHETIC_UNKNOWN processes={} requested_frames=360 retained_frames={} estimated_bytes={} identity_count={} retention_seconds_approx={:.1}",
            PROCESS_COUNT,
            retained,
            unknown.retained_bytes(),
            unknown.identity_count(),
            retained as f64 * 0.9,
        );
    }

    #[test]
    fn duplicate_and_out_of_order_sequences_are_ignored() {
        let mut store = AttributionStore::default();
        store.push(&snapshot(2, "nt-kernel", Vec::new()));
        store.push(&snapshot(2, "nt-kernel", Vec::new()));
        store.push(&snapshot(1, "nt-kernel", Vec::new()));
        assert_eq!(store.retained_frames(), 1);
        assert_eq!(store.total_recorded(), 1);
    }

    #[test]
    fn response_identities_are_self_contained_and_cover_returned_frames() {
        let mut store = AttributionStore::default();
        store.push(&snapshot(
            1,
            "nt-kernel",
            vec![row(10, "100", "a.exe", 1.0, true, 1)],
        ));
        store.push(&snapshot(
            2,
            "nt-kernel",
            vec![row(20, "200", "b.exe", 1.0, true, 1)],
        ));
        let response = store.query(0, 1, 0);
        let known: HashSet<u64> = response
            .identities
            .iter()
            .map(|identity| identity.id)
            .collect();
        assert_eq!(known.len(), 1);
        for frame in &response.frames {
            for sample in frame.processes.iter() {
                assert!(known.contains(&sample.0));
            }
        }
        assert_eq!(response.identities[0].pid, 20);
    }

    #[test]
    fn dropped_history_passthrough_and_reduced_cadence_metadata() {
        let mut store = AttributionStore::default();
        let mut reduced = snapshot(1, "nt-kernel", Vec::new());
        reduced.reduced_cadence = true;
        store.push(&reduced);
        let response = store.query(0, 1, 7);
        assert_eq!(response.dropped_history, 7);
        assert!(response.frames[0].reduced_cadence);
        assert_eq!(response.frames[0].sample_interval_ms, 900);
    }

    #[test]
    fn wire_shape_is_camel_case_with_compact_process_arrays() {
        let mut store = AttributionStore::default();
        let mut frame = snapshot(
            1,
            "nt-kernel",
            vec![row(4242, "777", "worker.exe", 3.5, true, 4096)],
        );
        frame.captured_mono_ms = 1234;
        frame.cpu_sample_interval_ms = 900;
        store.push(&frame);
        let value = serde_json::to_value(store.query(0, 1, 2)).unwrap();

        assert_eq!(value["droppedHistory"], 2);
        assert_eq!(value["truncated"], false);
        let frame = &value["frames"][0];
        for key in [
            "sequence",
            "capturedAt",
            "capturedMonoMs",
            "sampleIntervalMs",
            "totalCpu",
            "usedMemory",
            "totalMemory",
            "cpuSource",
            "memoryKind",
            "processes",
        ] {
            assert!(!frame[key].is_null(), "missing {key}");
        }
        assert_eq!(frame["capturedMonoMs"], 1234);
        assert_eq!(frame["sampleIntervalMs"], 900);
        let process = &frame["processes"][0];
        assert!(process.is_array());
        assert_eq!(process.as_array().unwrap().len(), 4);
        assert_eq!(process[0], 1);
        assert_eq!(process[1], 3.5);
        assert_eq!(process[2], 4096);
        assert_eq!(process[3], 1);

        let identity = &value["identities"][0];
        for key in [
            "id",
            "pid",
            "creationTicks",
            "startedAt",
            "name",
            "parentPid",
        ] {
            assert!(!identity[key].is_null(), "missing {key}");
        }
        assert_eq!(identity["pid"], 4242);
        assert_eq!(identity["creationTicks"], "777");
        assert_eq!(identity["name"], "worker.exe");
        assert_eq!(identity["parentPid"], 1);
    }
}
