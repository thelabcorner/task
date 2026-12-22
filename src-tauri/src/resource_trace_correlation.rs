//! Offline, bounded Windows resource-trace correlation logic.
//!
//! **This is NOT an ETW session controller/consumer.** No native tracing,
//! privilege escalation, process enumeration, file access, or application
//! integration happens here. Inputs must be normalized, time-domain-verified
//! observations from a future independently qualified provider.
//!
//! DiskIo_TypeGroup1 exposes DiskNumber, TransferSize and IssuingThreadId,
//! not a trustworthy process creation identity. Thread_TypeGroup1 exposes
//! TThreadId/ProcessId, but ETW event-header PID is not authoritative for
//! thread creation. An event without a contemporaneous, exact-identity thread
//! lifecycle association remains physically measured but **unattributed**.
//!
//! Microsoft source contracts:
//! https://learn.microsoft.com/en-us/windows/win32/etw/diskio-typegroup1
//! https://learn.microsoft.com/en-us/windows/win32/etw/thread-typegroup1
//! https://learn.microsoft.com/en-us/windows/win32/etw/tcpip
//!
//! TCP/UDP process events do not establish an interface/LUID binding.
//! The interface gate below deliberately stays unsupported.
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, VecDeque};

pub const MAX_THREAD_MAPPINGS: usize = 8_192;
pub const MAX_DISK_BINDINGS: usize = 32;
pub const MAX_PROCESS_KEYS_PER_DISK: usize = 4_096;
pub const MAX_INFLIGHT_DISK_IRPS: usize = 16_384;

#[derive(Clone, Debug, Eq, Hash, PartialEq, Ord, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExactProcess {
    pub pid: u32,
    /// Original unsigned Windows FILETIME as decimal text; never an f64.
    pub creation_ticks: String,
}
impl ExactProcess {
    pub fn parse(pid: u32, token: &str) -> Option<Self> {
        if pid == 0
            || token.is_empty()
            || token.len() > 20
            || !token.bytes().all(|b| b.is_ascii_digit())
        {
            return None;
        }
        let value: u64 = token.parse().ok()?;
        if value == 0 {
            return None;
        }
        Some(Self {
            pid,
            creation_ticks: token.to_owned(),
        })
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DiskDirection {
    Read,
    Write,
}

#[derive(Clone, Debug)]
pub struct DiskBinding {
    pub disk_number: u32,
    /// A verified physical device fingerprint from the device enumerator,
    /// not a drive letter or display name.
    pub physical_identity: String,
    pub generation: u64,
    pub verified_at_ms: u64,
}
impl DiskBinding {
    fn valid(&self) -> bool {
        !self.physical_identity.trim().is_empty()
            && self.physical_identity.len() <= 512
            && self.generation > 0
            && self.verified_at_ms > 0
    }
}

#[derive(Clone, Copy, Debug)]
pub struct DiskCompletion {
    /// Strictly increasing **disk-event-only** consumer sequence.
    pub serial: u64,
    /// Event completion time normalized into the thread-event clock domain.
    pub at_ms: u64,
    pub disk_number: u32,
    /// Captured physical disk binding generation at event observation time.
    pub disk_generation: u64,
    pub direction: DiskDirection,
    pub transfer_bytes: u32,
    /// This is DiskIo's IssuingThreadId, NOT an ETW event-header PID.
    pub issuing_thread_id: u32,
    /// Qualified DiskIo_TypeGroup1 Irp pointer, normalized as opaque u64.
    /// It is neither a PID nor a stable global identifier.
    pub irp: u64,
}

/// DiskIo_TypeGroup2 ReadInit / WriteInit, issued before completion.
/// Asynchronous I/O can finish after its issuing thread has exited.
#[derive(Clone, Copy, Debug)]
pub struct DiskInitiation {
    pub at_ms: u64,
    pub irp: u64,
    pub direction: DiskDirection,
    pub issuing_thread_id: u32,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum UnknownReason {
    UnknownDisk,
    DeviceGenerationChanged,
    UnverifiedClock,
    MissingThread,
    AmbiguousThread,
    BeforeThreadStart,
    UnknownProcessIdentity,
    MissingInitiation,
    AmbiguousInitiation,
    InitiationMismatch,
    EventReordered,
    InvalidEvent,
    CapacityExceeded,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Decision {
    Attributed,
    Unattributed(UnknownReason),
    IgnoredDuplicate,
}

#[derive(Default, Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferBytes {
    pub read: u64,
    pub write: u64,
}
impl TransferBytes {
    fn add(&mut self, direction: DiskDirection, bytes: u64) -> bool {
        let target = match direction {
            DiskDirection::Read => &mut self.read,
            DiskDirection::Write => &mut self.write,
        };
        match target.checked_add(bytes) {
            Some(updated) => {
                *target = updated;
                true
            }
            None => false,
        }
    }
    pub fn total(self) -> u64 {
        self.read.saturating_add(self.write)
    }
}

#[derive(Default, Clone, Debug)]
pub struct DiskWindow {
    pub disk_number: u32,
    pub disk_generation: u64,
    pub physical_identity: String,
    pub measured: TransferBytes,
    pub unattributed: TransferBytes,
    pub process_bytes: BTreeMap<ExactProcess, TransferBytes>,
    pub events: u64,
    /// Producer/serial losses affecting this particular measurement interval.
    pub lost_events: u64,
    pub oldest_ms: Option<u64>,
    pub newest_ms: Option<u64>,
    pub overflowed: bool,
}
impl DiskWindow {
    /// True only for a complete event stream, no unknown attribution and no
    /// counter overflow. Even then this is BYTES, never disk active time.
    pub fn fully_attributed(&self) -> bool {
        self.lost_events == 0 && !self.overflowed && self.unattributed.total() == 0
    }
}
#[derive(Clone, Debug)]
struct ThreadBinding {
    started_at_ms: u64,
    process: Option<ExactProcess>,
    ambiguous: bool,
}
#[derive(Clone, Debug)]
struct InFlightIo {
    initiated_at_ms: u64,
    issuing_thread_id: u32,
    direction: DiskDirection,
    /// Frozen at request initiation, never looked up at completion.
    process: Option<ExactProcess>,
    unknown: Option<UnknownReason>,
}
#[derive(Default, Clone, Debug)]
pub struct TraceStats {
    pub disk_events_seen: u64,
    pub disk_events_invalid: u64,
    pub disk_events_duplicate: u64,
    pub disk_events_reordered: u64,
    pub disk_events_scope_unknown: u64,
    pub thread_records_evicted: u64,
    pub unverified_process_records: u64,
    /// A producer loss may include thread lifecycle records. Discarding these
    /// associations is required before any later disk completion is trusted.
    pub thread_associations_invalidated: u64,
    pub inflight_ambiguities: u64,
    pub inflight_evictions: u64,
    pub inflight_invalidated_by_loss: u64,
    pub completions_without_init: u64,
    pub producer_lost_events: u64,
    pub scope_resets: u64,
}
pub struct TraceCorrelation {
    disks: HashMap<u32, DiskBinding>,
    windows: HashMap<u32, DiskWindow>,
    threads: HashMap<u32, ThreadBinding>,
    thread_fifo: VecDeque<(u32, u64)>,
    inflight: HashMap<u64, InFlightIo>,
    inflight_fifo: VecDeque<(u64, u64)>,
    last_disk_serial: u64,
    last_disk_time: u64,
    window_lost_events: u64,
    max_threads: usize,
    max_process_keys: usize,
    max_inflight: usize,
    stats: TraceStats,
}
impl Default for TraceCorrelation {
    fn default() -> Self {
        Self::with_limits(MAX_THREAD_MAPPINGS, MAX_PROCESS_KEYS_PER_DISK)
    }
}
impl TraceCorrelation {
    pub fn with_limits(max_threads: usize, max_process_keys_per_disk: usize) -> Self {
        Self::with_limits_and_irps(
            max_threads,
            max_process_keys_per_disk,
            MAX_INFLIGHT_DISK_IRPS,
        )
    }
    pub fn with_limits_and_irps(
        max_threads: usize,
        max_process_keys_per_disk: usize,
        max_inflight: usize,
    ) -> Self {
        Self {
            disks: HashMap::new(),
            windows: HashMap::new(),
            threads: HashMap::new(),
            thread_fifo: VecDeque::new(),
            inflight: HashMap::new(),
            inflight_fifo: VecDeque::new(),
            last_disk_serial: 0,
            last_disk_time: 0,
            window_lost_events: 0,
            max_threads: max_threads.max(1).min(MAX_THREAD_MAPPINGS),
            max_process_keys: max_process_keys_per_disk
                .max(1)
                .min(MAX_PROCESS_KEYS_PER_DISK),
            max_inflight: max_inflight.max(1).min(MAX_INFLIGHT_DISK_IRPS),
            stats: TraceStats::default(),
        }
    }

    /// Only a validated external physical-disk inventory may establish this
    /// binding. A replaced generation must never be mixed with its predecessor.
    pub fn register_disk(&mut self, binding: DiskBinding) -> bool {
        self.register_disk_preserving_window(binding).is_ok()
    }
    /// Returns the previous in-progress bucket when a device identity changes,
    /// allowing a bounded history adapter to retain it as a separate device.
    /// Invalid/stale inventory is rejected WITHOUT touching existing buckets.
    pub fn register_disk_preserving_window(
        &mut self,
        binding: DiskBinding,
    ) -> Result<Option<DiskWindow>, ()> {
        if !binding.valid()
            || (!self.disks.contains_key(&binding.disk_number)
                && self.disks.len() >= MAX_DISK_BINDINGS)
        {
            return Err(());
        }
        if self.disks.get(&binding.disk_number).is_some_and(|prior| {
            binding.generation < prior.generation
                || (binding.generation == prior.generation
                    && (binding.physical_identity != prior.physical_identity
                        || binding.verified_at_ms < prior.verified_at_ms))
        }) {
            // A stale inventory or contradictory device identity may not
            // rewrite an already-verified physical disk scope.
            return Err(());
        }
        let retired = if self.disks.get(&binding.disk_number).is_some_and(|prior| {
            prior.generation != binding.generation
                || prior.physical_identity != binding.physical_identity
        }) {
            self.stats.scope_resets = self.stats.scope_resets.saturating_add(1);
            self.windows.remove(&binding.disk_number)
        } else {
            None
        };
        self.disks.insert(binding.disk_number, binding);
        Ok(retired)
    }
    pub fn forget_disk(&mut self, disk_number: u32) {
        let _ = self.forget_disk_preserving_window(disk_number);
    }
    pub fn forget_disk_preserving_window(&mut self, disk_number: u32) -> Option<DiskWindow> {
        if self.disks.remove(&disk_number).is_some() {
            self.stats.scope_resets = self.stats.scope_resets.saturating_add(1);
            self.windows.remove(&disk_number)
        } else {
            None
        }
    }
    /// Only a trusted Thread Start/DCStart payload with an exact process
    /// generation from the native process roster qualifies. A duplicate
    /// conflicting start without a corresponding end poisons that thread ID.
    pub fn thread_started(&mut self, thread_id: u32, pid: u32, creation_ticks: &str, at_ms: u64) {
        if thread_id == 0 || at_ms == 0 {
            return;
        }
        let process = ExactProcess::parse(pid, creation_ticks);
        if self.threads.get(&thread_id).is_some_and(|prior| {
            !prior.ambiguous && prior.started_at_ms == at_ms && prior.process == process
        }) {
            // Duplicate lifecycle events are idempotent. In particular, they
            // cannot flood the FIFO and evict a still-active thread.
            return;
        }
        if process.is_none() {
            self.stats.unverified_process_records =
                self.stats.unverified_process_records.saturating_add(1);
        }
        let ambiguous = self.threads.get(&thread_id).is_some_and(|prior| {
            prior.ambiguous || prior.started_at_ms != at_ms || prior.process != process
        });
        self.threads.insert(
            thread_id,
            ThreadBinding {
                started_at_ms: at_ms,
                process,
                ambiguous,
            },
        );
        self.thread_fifo.push_back((thread_id, at_ms));
        while self.threads.len() > self.max_threads {
            let Some((old_id, old_started)) = self.thread_fifo.pop_front() else {
                break;
            };
            if self
                .threads
                .get(&old_id)
                .is_some_and(|thread| thread.started_at_ms == old_started)
            {
                self.threads.remove(&old_id);
                self.stats.thread_records_evicted =
                    self.stats.thread_records_evicted.saturating_add(1);
            }
        }
        // Refresh records and exact same-time duplicate starts can add FIFO
        // entries without increasing the map. Bound the FIFO independently.
        while self.thread_fifo.len() > self.max_threads.saturating_mul(3) {
            if let Some((old_id, old_started)) = self.thread_fifo.pop_front() {
                if self
                    .threads
                    .get(&old_id)
                    .is_some_and(|thread| thread.started_at_ms == old_started)
                {
                    self.threads.remove(&old_id);
                    self.stats.thread_records_evicted =
                        self.stats.thread_records_evicted.saturating_add(1);
                }
            }
        }
    }
    /// Capture an exact process identity at DiskIo ReadInit/WriteInit, never
    /// extrapolate it from the TID's *later* owner at completion. The IRP is
    /// an ephemeral pointer and can be reused; overlapping initializations
    /// with the same IRP are ambiguous until their completion.
    pub fn record_initiation(&mut self, init: DiskInitiation) -> bool {
        if init.irp == 0 || init.at_ms == 0 || init.issuing_thread_id == 0 {
            self.note_event_loss(1);
            return false;
        }
        if let Some(existing) = self.inflight.get_mut(&init.irp) {
            // Even an identical pointer/TID/timestamp tuple might be a
            // recycled IRP within the same millisecond. Without a distinct
            // provider event identity we cannot prove it is a duplicate.
            existing.process = None;
            existing.unknown = Some(UnknownReason::AmbiguousInitiation);
            self.stats.inflight_ambiguities = self.stats.inflight_ambiguities.saturating_add(1);
            return false;
        }
        let (process, unknown) = match self.threads.get(&init.issuing_thread_id) {
            None => (None, Some(UnknownReason::MissingThread)),
            Some(t) if t.ambiguous => (None, Some(UnknownReason::AmbiguousThread)),
            Some(t) if init.at_ms < t.started_at_ms => {
                (None, Some(UnknownReason::BeforeThreadStart))
            }
            Some(t) if t.process.is_none() => (None, Some(UnknownReason::UnknownProcessIdentity)),
            Some(t) => (t.process.clone(), None),
        };
        self.inflight.insert(
            init.irp,
            InFlightIo {
                initiated_at_ms: init.at_ms,
                issuing_thread_id: init.issuing_thread_id,
                direction: init.direction,
                process,
                unknown,
            },
        );
        self.inflight_fifo.push_back((init.irp, init.at_ms));
        while self.inflight.len() > self.max_inflight
            || self.inflight_fifo.len() > self.max_inflight.saturating_mul(2)
        {
            let Some((irp, at)) = self.inflight_fifo.pop_front() else {
                break;
            };
            if self
                .inflight
                .get(&irp)
                .is_some_and(|v| v.initiated_at_ms == at)
            {
                self.inflight.remove(&irp);
                self.stats.inflight_evictions = self.stats.inflight_evictions.saturating_add(1);
            }
        }
        true
    }
    /// End records also contain their own thread and process IDs. A mismatched
    /// end is treated as ambiguous, not permission to attach a new process.
    pub fn thread_ended(&mut self, thread_id: u32, pid: u32, at_ms: u64) {
        if let Some(thread) = self.threads.get_mut(&thread_id) {
            if thread.ambiguous
                || at_ms < thread.started_at_ms
                || thread.process.as_ref().is_some_and(|p| p.pid != pid)
            {
                thread.ambiguous = true;
            } else {
                self.threads.remove(&thread_id);
            }
        }
    }
    pub fn note_event_loss(&mut self, number: u64) {
        if number == 0 {
            return;
        }
        // An ETW consumer lost-events report may hide a thread End and a
        // recycled thread Start. Every existing TID->process association is
        // potentially stale. Never trust it after a discontinuity.
        self.stats.thread_associations_invalidated = self
            .stats
            .thread_associations_invalidated
            .saturating_add(self.threads.len() as u64);
        self.threads.clear();
        self.thread_fifo.clear();
        self.stats.inflight_invalidated_by_loss = self
            .stats
            .inflight_invalidated_by_loss
            .saturating_add(self.inflight.len() as u64);
        self.inflight.clear();
        self.inflight_fifo.clear();
        self.note_disk_event_loss(number);
    }
    fn note_disk_event_loss(&mut self, number: u64) {
        self.stats.producer_lost_events = self.stats.producer_lost_events.saturating_add(number);
        self.window_lost_events = self.window_lost_events.saturating_add(number);
        for window in self.windows.values_mut() {
            window.lost_events = window.lost_events.saturating_add(number);
        }
    }

    pub fn record_disk(&mut self, event: DiskCompletion) -> Decision {
        self.stats.disk_events_seen = self.stats.disk_events_seen.saturating_add(1);
        if event.serial == 0 || event.transfer_bytes == 0 || event.at_ms == 0 {
            self.stats.disk_events_invalid = self.stats.disk_events_invalid.saturating_add(1);
            // An invalid observation is not a valid measured zero. Mark its
            // interval incomplete before a later valid completion can arrive.
            self.note_disk_event_loss(1);
            return Decision::Unattributed(UnknownReason::InvalidEvent);
        }
        if event.serial <= self.last_disk_serial {
            self.stats.disk_events_duplicate = self.stats.disk_events_duplicate.saturating_add(1);
            return Decision::IgnoredDuplicate;
        }
        let reordered = event.at_ms < self.last_disk_time;
        if event.serial > self.last_disk_serial.saturating_add(1) && self.last_disk_serial > 0 {
            // These serials cover ONLY disk-completion events. No thread
            // lifecycle event is implied missing; retain verified TID state.
            self.note_disk_event_loss(event.serial - self.last_disk_serial - 1);
        }
        self.last_disk_serial = event.serial;
        self.last_disk_time = self.last_disk_time.max(event.at_ms);
        // Each completion consumes its initiation, even when the device scope
        // is missing. A reused IRP must never inherit an earlier request's
        // owner. A missing initiation is measured disk traffic, not PID zero.
        let issued = if event.irp == 0 {
            None
        } else {
            self.inflight.remove(&event.irp)
        };
        if issued.is_none() {
            self.stats.completions_without_init =
                self.stats.completions_without_init.saturating_add(1);
        }
        let initiation_time = issued.as_ref().map(|init| init.initiated_at_ms);
        let mut owner = match issued {
            None => Err(UnknownReason::MissingInitiation),
            Some(ref init)
                if event.at_ms < init.initiated_at_ms
                    || event.issuing_thread_id != init.issuing_thread_id
                    || event.direction != init.direction =>
            {
                Err(UnknownReason::InitiationMismatch)
            }
            Some(init) => match (init.process, init.unknown) {
                (Some(owner), None) => Ok(owner),
                (_, Some(reason)) => Err(reason),
                _ => Err(UnknownReason::UnknownProcessIdentity),
            },
        };
        let Some(binding) = self.disks.get(&event.disk_number) else {
            self.stats.disk_events_scope_unknown =
                self.stats.disk_events_scope_unknown.saturating_add(1);
            return Decision::Unattributed(UnknownReason::UnknownDisk);
        };
        if event.disk_generation != binding.generation {
            self.stats.disk_events_scope_unknown =
                self.stats.disk_events_scope_unknown.saturating_add(1);
            return Decision::Unattributed(UnknownReason::DeviceGenerationChanged);
        }
        if event.at_ms < binding.verified_at_ms {
            self.stats.disk_events_scope_unknown =
                self.stats.disk_events_scope_unknown.saturating_add(1);
            return Decision::Unattributed(UnknownReason::UnverifiedClock);
        }
        // An IRP issued before this physical device generation was verified
        // cannot prove ownership of bytes on a disk that may have been
        // replaced while I/O was outstanding. Retain the measured bytes,
        // but keep process attribution unknown across the scope boundary.
        if initiation_time.is_some_and(|time| time < binding.verified_at_ms) {
            owner = Err(UnknownReason::InitiationMismatch);
        }
        let window = self
            .windows
            .entry(event.disk_number)
            .or_insert_with(|| DiskWindow {
                disk_number: binding.disk_number,
                disk_generation: binding.generation,
                physical_identity: binding.physical_identity.clone(),
                lost_events: self.window_lost_events,
                ..DiskWindow::default()
            });
        window.events = window.events.saturating_add(1);
        window.oldest_ms = Some(
            window
                .oldest_ms
                .map_or(event.at_ms, |old| old.min(event.at_ms)),
        );
        window.newest_ms = Some(
            window
                .newest_ms
                .map_or(event.at_ms, |newest| newest.max(event.at_ms)),
        );
        if !window
            .measured
            .add(event.direction, u64::from(event.transfer_bytes))
        {
            window.overflowed = true;
            return Decision::Unattributed(UnknownReason::CapacityExceeded);
        }
        if reordered {
            self.stats.disk_events_reordered = self.stats.disk_events_reordered.saturating_add(1);
        }
        if let Some(process) = if reordered { None } else { owner.as_ref().ok() } {
            if !window.process_bytes.contains_key(&process)
                && window.process_bytes.len() >= self.max_process_keys
            {
                if !window
                    .unattributed
                    .add(event.direction, u64::from(event.transfer_bytes))
                {
                    window.overflowed = true;
                }
                return Decision::Unattributed(UnknownReason::CapacityExceeded);
            }
            if !window
                .process_bytes
                .entry(process.clone())
                .or_default()
                .add(event.direction, u64::from(event.transfer_bytes))
            {
                window.overflowed = true;
                return Decision::Unattributed(UnknownReason::CapacityExceeded);
            }
            Decision::Attributed
        } else {
            if !window
                .unattributed
                .add(event.direction, u64::from(event.transfer_bytes))
            {
                window.overflowed = true;
            }
            let reason = if reordered {
                UnknownReason::EventReordered
            } else {
                owner.err().unwrap_or(UnknownReason::UnknownProcessIdentity)
            };
            Decision::Unattributed(reason)
        }
    }

    pub fn disk_window(&self, number: u32) -> Option<&DiskWindow> {
        self.windows.get(&number)
    }
    pub fn stats(&self) -> &TraceStats {
        &self.stats
    }
    /// One bucket is drained per consumer-defined interval; process-lifetime
    /// associations remain active while the trace owns this correlator.
    pub fn drain_windows(&mut self) -> Vec<DiskWindow> {
        let mut windows: Vec<DiskWindow> = self.windows.drain().map(|(_, value)| value).collect();
        windows.sort_by_key(|window| window.disk_number);
        self.window_lost_events = 0;
        windows
    }
}

/// No NetworkInterface attribution can be claimed merely from TCP/UDP kernel
/// process fields. A separate, independently verified packet-to-NIC/LUID join
/// is a future source contract, deliberately absent from this module.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InterfaceCapability {
    Unverified,
}
pub fn interface_capability() -> InterfaceCapability {
    InterfaceCapability::Unverified
}
