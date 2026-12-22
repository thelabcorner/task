//! Offline, bounded adapter between qualified trace observations and measured
//! per-device interval history. There are NO ETW APIs or runtime subscriptions
//! here: the future controller must independently verify provider schemas,
//! authorization, time domain, device binding and event-loss coverage.
use crate::resource_trace_correlation::{
    DiskBinding, DiskCompletion, DiskDirection, DiskInitiation, DiskWindow, ExactProcess,
    TraceCorrelation, TransferBytes,
};
use serde::Serialize;
use std::collections::VecDeque;

pub const DEFAULT_QUEUE_LIMIT: usize = 2_048;
pub const MAX_QUEUE_LIMIT: usize = 8_192;
pub const MAX_HISTORY_SAMPLES: usize = 360;
pub const DEFAULT_HISTORY_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_HISTORY_BYTES: usize = 24 * 1024 * 1024;
pub const MAX_INTERVAL_MS: u64 = 30_000;
pub const MAX_RETIRED_DEVICE_WINDOWS: usize = 16;

/// Evidence assertions are only meaningful when supplied by a trusted,
/// independently qualified source adapter. This layer cannot prove the
/// correctness of an ETW provider implementation or its authorization.
#[derive(Clone, Copy, Debug, Default)]
pub struct SourceEvidence {
    pub session_epoch: u64,
    pub clock_epoch: u64,
    pub user_opted_in: bool,
    pub session_owned: bool,
    pub disk_schema_verified: bool,
    pub disk_initiation_schema_verified: bool,
    pub thread_schema_verified: bool,
    pub physical_disk_identity_verified: bool,
    pub lost_event_reporting_verified: bool,
}
impl SourceEvidence {
    pub fn complete(&self) -> bool {
        self.session_epoch != 0
            && self.clock_epoch != 0
            && self.user_opted_in
            && self.session_owned
            && self.disk_schema_verified
            && self.disk_initiation_schema_verified
            && self.thread_schema_verified
            && self.physical_disk_identity_verified
            && self.lost_event_reporting_verified
    }
}
#[derive(Clone, Debug)]
pub enum ValidatedEventKind {
    Device(DiskBinding),
    DeviceRemoved {
        disk_number: u32,
    },
    ThreadStarted {
        thread_id: u32,
        pid: u32,
        creation_ticks: String,
    },
    ThreadEnded {
        thread_id: u32,
        pid: u32,
    },
    Disk(DiskCompletion),
    DiskInitiated(DiskInitiation),
    /// Source-wide event or buffer loss; may include ThreadStart/ThreadEnd.
    ProducerLoss {
        lost: u64,
    },
}
#[derive(Clone, Debug)]
pub struct ValidatedEvent {
    pub session_epoch: u64,
    pub clock_epoch: u64,
    pub at_ms: u64,
    pub kind: ValidatedEventKind,
}
impl ValidatedEvent {
    fn structurally_valid(&self) -> bool {
        if self.at_ms == 0 {
            return false;
        }
        match &self.kind {
            ValidatedEventKind::Disk(data) => {
                data.at_ms == self.at_ms && data.serial > 0 && data.transfer_bytes > 0
            }
            ValidatedEventKind::DiskInitiated(data) => {
                data.at_ms == self.at_ms && data.irp > 0 && data.issuing_thread_id > 0
            }
            ValidatedEventKind::Device(binding) => {
                binding.verified_at_ms == self.at_ms
                    && binding.generation > 0
                    && binding.physical_identity.len() <= 512
                    && !binding.physical_identity.trim().is_empty()
            }
            ValidatedEventKind::DeviceRemoved { .. } => true,
            ValidatedEventKind::ThreadStarted {
                thread_id,
                pid,
                creation_ticks,
            } => *thread_id > 0 && ExactProcess::parse(*pid, creation_ticks).is_some(),
            ValidatedEventKind::ThreadEnded { thread_id, pid } => *thread_id > 0 && *pid > 0,
            ValidatedEventKind::ProducerLoss { lost } => *lost > 0,
        }
    }
}
#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub enum Admission {
    Accepted,
    IgnoredPreviousSession,
    RejectedInvalid,
    OverflowLost,
}
#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub enum FlushError {
    InvalidInterval,
    NonSequentialWindow,
}
#[derive(Debug, Clone, Copy, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum DataQuality {
    Measured,
    Partial,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessRate {
    pub process: ExactProcess,
    pub read_bytes_per_sec: f64,
    pub write_bytes_per_sec: f64,
    pub bytes: TransferBytes,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhysicalDiskSample {
    pub disk_number: u32,
    pub physical_identity: String,
    pub generation: u64,
    pub from_ms: u64,
    pub to_ms: u64,
    pub read_bytes_per_sec: f64,
    pub write_bytes_per_sec: f64,
    pub unattributed_read_bytes_per_sec: f64,
    pub unattributed_write_bytes_per_sec: f64,
    pub processes: Vec<ProcessRate>,
    pub measured_bytes: TransferBytes,
    pub unattributed_bytes: TransferBytes,
    pub lost_events: u64,
    pub quality: DataQuality,
    /// A measured interval with no disk completions is not emitted as a
    /// fabricated all-process zero. Only event-backed samples appear here.
    pub events: u64,
}
impl PhysicalDiskSample {
    pub fn estimated_bytes(&self) -> usize {
        // Conservative upper bound for owned Rust heap allocations.
        std::mem::size_of::<Self>()
            + self.physical_identity.capacity()
            + self.processes.capacity() * std::mem::size_of::<ProcessRate>()
            + self
                .processes
                .iter()
                .map(|x| x.process.creation_ticks.capacity())
                .sum::<usize>()
    }
}
#[derive(Default, Clone, Debug)]
pub struct PipelineStats {
    pub events_accepted: u64,
    pub previous_epoch_rejected: u64,
    pub invalid_events_rejected: u64,
    pub timestamp_regressions: u64,
    pub late_events_rejected: u64,
    pub queue_overflows: u64,
    pub discarded_queue_events: u64,
    pub samples_evicted: u64,
    pub samples_over_budget: u64,
    pub source_events_processed: u64,
    pub retired_device_windows_discarded: u64,
}
pub struct TracePipeline {
    source: SourceEvidence,
    correlator: TraceCorrelation,
    queued: VecDeque<ValidatedEvent>,
    retired: Vec<DiskWindow>,
    queue_limit: usize,
    history: VecDeque<PhysicalDiskSample>,
    history_limit_bytes: usize,
    history_bytes: usize,
    last_processed_ms: u64,
    last_flushed_ms: Option<u64>,
    stats: PipelineStats,
}
impl TracePipeline {
    /// A future trusted ETW adapter MUST supply the facts in SourceEvidence;
    /// runtime TASK never constructs this pipeline while trace qualification
    /// remains disabled. Returning None is the fail-closed default.
    pub fn qualified(
        source: SourceEvidence,
        queue_limit: usize,
        history_bytes: usize,
    ) -> Option<Self> {
        if !source.complete() {
            return None;
        }
        Some(Self {
            source,
            correlator: TraceCorrelation::default(),
            queued: VecDeque::new(),
            retired: Vec::new(),
            queue_limit: queue_limit.max(1).min(MAX_QUEUE_LIMIT),
            history: VecDeque::new(),
            history_limit_bytes: history_bytes.max(1024).min(MAX_HISTORY_BYTES),
            history_bytes: 0,
            last_processed_ms: 0,
            last_flushed_ms: None,
            stats: PipelineStats::default(),
        })
    }
    pub fn offer(&mut self, event: ValidatedEvent) -> Admission {
        if event.session_epoch != self.source.session_epoch
            || event.clock_epoch != self.source.clock_epoch
        {
            self.stats.previous_epoch_rejected =
                self.stats.previous_epoch_rejected.saturating_add(1);
            return Admission::IgnoredPreviousSession;
        }
        if !event.structurally_valid() {
            self.stats.invalid_events_rejected =
                self.stats.invalid_events_rejected.saturating_add(1);
            self.correlator.note_event_loss(1);
            return Admission::RejectedInvalid;
        }
        if self.queued.len() >= self.queue_limit {
            let lost = self.queued.len().saturating_add(1) as u64;
            self.queued.clear();
            self.stats.queue_overflows = self.stats.queue_overflows.saturating_add(1);
            self.stats.discarded_queue_events =
                self.stats.discarded_queue_events.saturating_add(lost);
            self.correlator.note_event_loss(lost);
            return Admission::OverflowLost;
        }
        self.queued.push_back(event);
        self.stats.events_accepted = self.stats.events_accepted.saturating_add(1);
        Admission::Accepted
    }
    fn retire_device_window(&mut self, window: DiskWindow) {
        if self.retired.len() < MAX_RETIRED_DEVICE_WINDOWS {
            self.retired.push(window);
        } else {
            self.stats.retired_device_windows_discarded = self
                .stats
                .retired_device_windows_discarded
                .saturating_add(1);
            self.correlator.note_event_loss(1);
        }
    }
    fn process(&mut self, event: ValidatedEvent, lower_ms: u64) {
        if event.at_ms < lower_ms {
            self.stats.late_events_rejected = self.stats.late_events_rejected.saturating_add(1);
            self.correlator.note_event_loss(1);
            return;
        }
        if event.at_ms < self.last_processed_ms {
            self.stats.timestamp_regressions = self.stats.timestamp_regressions.saturating_add(1);
            self.correlator.note_event_loss(1);
            return;
        }
        self.last_processed_ms = event.at_ms;
        self.stats.source_events_processed = self.stats.source_events_processed.saturating_add(1);
        match event.kind {
            ValidatedEventKind::Device(binding) => {
                match self.correlator.register_disk_preserving_window(binding) {
                    Ok(Some(prior)) => self.retire_device_window(prior),
                    Ok(None) => (),
                    Err(()) => self.correlator.note_event_loss(1),
                }
            }
            ValidatedEventKind::DeviceRemoved { disk_number } => {
                if let Some(prior) = self.correlator.forget_disk_preserving_window(disk_number) {
                    self.retire_device_window(prior);
                }
            }
            ValidatedEventKind::ThreadStarted {
                thread_id,
                pid,
                creation_ticks,
            } => self
                .correlator
                .thread_started(thread_id, pid, &creation_ticks, event.at_ms),
            ValidatedEventKind::ThreadEnded { thread_id, pid } => {
                self.correlator.thread_ended(thread_id, pid, event.at_ms)
            }
            ValidatedEventKind::Disk(data) => {
                self.correlator.record_disk(data);
            }
            ValidatedEventKind::DiskInitiated(data) => {
                self.correlator.record_initiation(data);
            }
            ValidatedEventKind::ProducerLoss { lost } => self.correlator.note_event_loss(lost),
        }
    }
    /// One caller-owned, nonoverlapping, monotonic clock bucket [from, to).
    /// Future records stay queued for the next interval, not smeared backwards.
    /// Never invoke this on the ETW callback thread; the future worker owns it.
    pub fn flush(&mut self, from_ms: u64, to_ms: u64) -> Result<usize, FlushError> {
        if from_ms == 0 || to_ms <= from_ms || to_ms - from_ms > MAX_INTERVAL_MS {
            return Err(FlushError::InvalidInterval);
        }
        if self.last_flushed_ms.is_some_and(|prev| from_ms != prev) {
            return Err(FlushError::NonSequentialWindow);
        }
        while self.queued.front().is_some_and(|event| event.at_ms < to_ms) {
            if let Some(event) = self.queued.pop_front() {
                self.process(event, from_ms);
            }
        }
        let mut added = 0;
        let mut windows = std::mem::take(&mut self.retired);
        windows.extend(self.correlator.drain_windows());
        windows.sort_by_key(|w| (w.disk_number, w.disk_generation));
        for window in windows {
            if window.events == 0 {
                continue;
            }
            let fully_attributed = window.fully_attributed();
            let duration = to_ms - from_ms;
            let rate = |bytes: u64| bytes as f64 * 1000. / duration as f64;
            let mut processes = Vec::with_capacity(window.process_bytes.len());
            for (process, bytes) in window.process_bytes {
                processes.push(ProcessRate {
                    process,
                    read_bytes_per_sec: rate(bytes.read),
                    write_bytes_per_sec: rate(bytes.write),
                    bytes,
                });
            }
            let sample = PhysicalDiskSample {
                disk_number: window.disk_number,
                physical_identity: window.physical_identity,
                generation: window.disk_generation,
                from_ms,
                to_ms,
                read_bytes_per_sec: rate(window.measured.read),
                write_bytes_per_sec: rate(window.measured.write),
                unattributed_read_bytes_per_sec: rate(window.unattributed.read),
                unattributed_write_bytes_per_sec: rate(window.unattributed.write),
                processes,
                measured_bytes: window.measured,
                unattributed_bytes: window.unattributed,
                lost_events: window.lost_events,
                quality: if fully_attributed {
                    DataQuality::Measured
                } else {
                    DataQuality::Partial
                },
                events: window.events,
            };
            let estimated = sample.estimated_bytes();
            if estimated > self.history_limit_bytes {
                self.stats.samples_over_budget = self.stats.samples_over_budget.saturating_add(1);
                continue;
            }
            while self.history.len() >= MAX_HISTORY_SAMPLES
                || self.history_bytes.saturating_add(estimated) > self.history_limit_bytes
            {
                let Some(old) = self.history.pop_front() else {
                    break;
                };
                self.history_bytes = self.history_bytes.saturating_sub(old.estimated_bytes());
                self.stats.samples_evicted = self.stats.samples_evicted.saturating_add(1);
            }
            self.history_bytes += estimated;
            self.history.push_back(sample);
            added += 1;
        }
        self.last_flushed_ms = Some(to_ms);
        Ok(added)
    }
    pub fn samples_for_disk(&self, number: u32, generation: u64) -> Vec<&PhysicalDiskSample> {
        self.history
            .iter()
            .filter(|s| s.disk_number == number && s.generation == generation)
            .collect()
    }
    pub fn stats(&self) -> &PipelineStats {
        &self.stats
    }
    pub fn queue_len(&self) -> usize {
        self.queued.len()
    }
    pub fn history_len(&self) -> usize {
        self.history.len()
    }
    pub fn history_bytes(&self) -> usize {
        self.history_bytes
    }
    pub fn source_epoch(&self) -> u64 {
        self.source.session_epoch
    }
    /// None means no measured sample; never manufacture a 0 B/s for a missing,
    /// unsupported, evicted or never-verified physical disk interval.
    pub fn measured_total(
        &self,
        number: u32,
        generation: u64,
        direction: DiskDirection,
    ) -> Option<f64> {
        self.samples_for_disk(number, generation)
            .last()
            .map(|s| match direction {
                DiskDirection::Read => s.read_bytes_per_sec,
                DiskDirection::Write => s.write_bytes_per_sec,
            })
    }
}
