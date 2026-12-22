//! Demand-driven bounded latest-value publication over *existing* state.
//!
//! Task telemetry subscription seam (`streaming` lane): transport-agnostic
//! pure state. It owns no sampler, poller, collector, thread, endpoint,
//! socket, or listener, and allocates no VectorIPC operation. A publisher
//! that already holds an immutable snapshot (in production terms:
//! `monitor.rs` `Snapshot { sequence, rows: Arc<[ProcessRow]>,
//! captured_mono_ms, captured_at, reduced_cadence, cpu_sample_source }`,
//! published by the single authoritative sampler thread) offers the
//! snapshot's `Arc` to [`LatestValueHub::publish`] with a [`Stamp`] built
//! by [`stamp_from_snapshot_fields`]. Subscribers pull the latest value
//! when they are ready.
//!
//! Integration status: UNWIRED. This module is intentionally not declared
//! in `lib.rs` (integration owns `lib.rs`/`agent_bridge.rs`/manifests):
//! no listener exists, no default UI/agent surface changes, and no
//! production code links it until the integration owner registers the
//! module and connects the existing sampler publication point behind the
//! opt-in transport selection. Standalone validation:
//! `rustc --test --edition 2021 src/vectoripc_telemetry.rs`.
//!
//! Semantics, mirroring the audited production patterns:
//!
//! * **Coalescible live observations only.** Each subscriber owns exactly
//!   one pending slot. A newer publish replaces an unconsumed pending value
//!   and the replacement is counted; generations skipped between deliveries
//!   are reported explicitly via `PollOutcome::Update.skipped`. Nothing is
//!   replayed, interpolated, or invented. Exact history remains the
//!   `HistoryRing` / PcodecRecorder domain (`monitor_history.rs`), which
//!   this prototype does not touch.
//! * **Sequence is the generation.** Sequence `0` means "not ready" (as in
//!   `Monitor::snapshot_since` / `Snapshot::empty`) and is rejected.
//!   Duplicate or regressing sequences in the same epoch are rejected.
//!   A new `epoch` (publisher-session generation, cf. recorder epoch in
//!   `monitor_history.rs`) starts a fresh sequence domain and forces an
//!   explicit resync; it is never adopted silently.
//! * **Source transitions require a full value.** `source_tag` abstracts
//!   provenance such as `cpu_sample_source`; when it changes between
//!   deliveries, `requires_full` is set (cf. `process_delta::envelope`,
//!   which falls back to `Full` on a source transition). The hub itself
//!   always carries full `Arc` values; the flag is advisory for any future
//!   delta encoder above it.
//! * **Timestamps are never aligned or invented.** `captured_mono_ms` and
//!   `captured_wall_ms` are carried per stream, verbatim, as `Option`s.
//!   Independent samplers keep independent sequence/clock domains; there
//!   is no cross-stream clock alignment anywhere in this crate.
//! * **Demand-driven.** With zero subscribers, `publish` is a sequence
//!   check plus one pointer swap: no per-subscriber work, no notification,
//!   no allocation beyond the publisher's own `Arc`. (Wire the publisher
//!   side only once a subscription exists in a future adapter.)
//! * **Slow-consumer isolation.** The publisher never blocks and never
//!   queues: pending memory per subscriber is bounded by one shared `Arc`
//!   plus a per-subscriber estimated-bytes budget. Oversized generations
//!   are skipped for that subscriber only and reported, not delivered.
//! * **Finite waits only.** [`LatestValueHub::wait_for_update`] takes an
//!   explicit `Duration` (zero = immediate poll) and waits on a condvar
//!   with a deadline — the same no-busy-poll shape as
//!   `runtime_activity.rs`. There is no unbounded wait API.
//!
//! Nothing here freezes a VectorIPC endpoint, app operation, budget, or
//! channel kind for production. Those remain architecture decisions
//! (task-audit SS10.3: any subscription op needs its own explicit budget;
//! the 16 MiB transport cap is not a product cap).
//!
//! Illustrative semantics only (architecture review condition,
//! 2026-12-13): the `epoch` / `source_tag` / resync mechanics and the
//! default caps in this prototype are test fixtures for coalescing
//! behavior. They are NOT the production generation/clock contract.
//! Production generation remains `Snapshot.sequence` for live process
//! snapshots and the recorder `(epoch, sequence)` composite for recorded
//! frames (task-audit SS3/SS6); any production stream-resync contract is
//! a separate later architecture decision, and prototype budgets/drops
//! must not be inferred as production policy.

use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// Prototype default subscriber cap. A fixture parameter, NOT a production
/// freeze: architecture must decide the real bound (cf. security-review
/// checklist item H5: pending/unauthenticated channel cap).
pub const DEFAULT_MAX_SUBSCRIBERS: usize = 64;

/// Provenance stamp extracted from a published value by the caller's
/// extractor closure — the analogue of reading `Snapshot.sequence`,
/// `captured_mono_ms`, `reduced_cadence`, and `cpu_sample_source` off a
/// `monitor::Snapshot` without importing it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Stamp {
    /// Generation counter within `epoch`. `0` is reserved for "not ready"
    /// and is rejected by `publish`.
    pub sequence: u64,
    /// Publisher-session generation (illustrative/test-only in this
    /// prototype; see crate docs). A change starts a new sequence
    /// domain; subscribers must explicitly resync (see
    /// `PollOutcome::ResyncRequired`).
    pub epoch: u64,
    /// Opaque publisher source identity, illustrative/test-only here
    /// (e.g. a hash of the sampler's source string). A change between
    /// deliveries sets `requires_full`.
    pub source_tag: u64,
    /// Publisher-local monotonic timestamp, if the source provides one.
    /// Never compared across streams.
    pub captured_mono_ms: Option<u64>,
    /// Wall-clock timestamp, if the source provides one. Display only;
    /// never used for ordering or freshness decisions here.
    pub captured_wall_ms: Option<u64>,
    /// True when the source sampled at reduced cadence (cf.
    /// `Snapshot.reduced_cadence`: minimized + efficiency).
    pub reduced_cadence: bool,
    /// Publisher-estimated serialized size, used only for the integer
    /// per-subscriber pending budget check. The hub never allocates from
    /// this number; it is a trusted in-process estimate supplied by the
    /// publisher, not parsed from any wire header.
    pub estimated_bytes: usize,
}

impl Stamp {
    pub const fn new(sequence: u64, estimated_bytes: usize) -> Self {
        Self {
            sequence,
            epoch: 0,
            source_tag: 0,
            captured_mono_ms: None,
            captured_wall_ms: None,
            reduced_cadence: false,
            estimated_bytes,
        }
    }

    /// Freshness against the publisher's own monotonic clock domain.
    /// Returns `None` when the stamp carries no monotonic timestamp or
    /// when `now_mono_ms` predates the stamp (clock-domain mismatch):
    /// unknown freshness is reported as unknown, never as fresh, and no
    /// zero is invented.
    pub fn is_fresh(&self, now_mono_ms: u64, max_age_ms: u64) -> Option<bool> {
        self.captured_mono_ms.map(|captured| {
            if now_mono_ms < captured {
                return None;
            }
            Some(now_mono_ms - captured <= max_age_ms)
        })?
    }
}

/// One published value plus the stamp extracted from it. Cloning is an
/// `Arc` bump only; payloads are never copied.
pub struct Published<T> {
    stamp: Stamp,
    value: Arc<T>,
}

impl<T> Published<T> {
    pub fn stamp(&self) -> Stamp {
        self.stamp
    }
    pub fn value(&self) -> &Arc<T> {
        &self.value
    }
}

impl<T> Clone for Published<T> {
    fn clone(&self) -> Self {
        Self {
            stamp: self.stamp,
            value: Arc::clone(&self.value),
        }
    }
}

impl<T: fmt::Debug> fmt::Debug for Published<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Published")
            .field("stamp", &self.stamp)
            .field("value", &self.value)
            .finish()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PublishError {
    /// Sequence `0` is the production "no snapshot yet" sentinel.
    ZeroSequence,
    /// Same epoch, sequence not ahead of the current latest. Stamps are
    /// boxed so the error stays small on the rejection path
    /// (clippy::result_large_err); allocation happens only when a
    /// publish is already being rejected.
    StaleOrDuplicate {
        latest: Box<Stamp>,
        attempted: Box<Stamp>,
    },
    /// Attempted epoch is older than the current epoch.
    StaleEpoch {
        latest_epoch: u64,
        attempted_epoch: u64,
    },
    /// Hub has been closed; no listener-equivalent state remains.
    Closed,
}

impl fmt::Display for PublishError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PublishError::ZeroSequence => write!(f, "sequence 0 means not ready"),
            PublishError::StaleOrDuplicate { latest, attempted } => write!(
                f,
                "stale or duplicate sequence {} in epoch {} (latest {})",
                attempted.sequence, attempted.epoch, latest.sequence
            ),
            PublishError::StaleEpoch {
                latest_epoch,
                attempted_epoch,
            } => write!(
                f,
                "stale epoch {attempted_epoch} (latest epoch {latest_epoch})"
            ),
            PublishError::Closed => write!(f, "hub is closed"),
        }
    }
}

impl std::error::Error for PublishError {}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SubscribeError {
    TooManySubscribers { max: usize },
    Closed,
}

impl fmt::Display for SubscribeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SubscribeError::TooManySubscribers { max } => {
                write!(f, "subscriber cap {max} reached")
            }
            SubscribeError::Closed => write!(f, "hub is closed"),
        }
    }
}

impl std::error::Error for SubscribeError {}

/// Opaque subscriber handle. Remains valid until `unsubscribe`/`close`;
/// reuse after removal yields `PollOutcome::UnknownSubscriber`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct SubscriberId(pub u64);

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ResyncReason {
    EpochChanged {
        delivered_epoch: u64,
        latest_epoch: u64,
    },
    CursorAhead {
        cursor_sequence: u64,
        latest_sequence: u64,
    },
}

#[derive(Clone, Debug)]
pub enum PollOutcome<T> {
    /// First delivery for this subscriber: the current latest value
    /// (reconnect initial snapshot; no history is replayed).
    Initial { published: Published<T> },
    /// A newer generation than the last delivery. `skipped` counts the
    /// generations between the previously delivered sequence and this
    /// one that were coalesced away (explicit loss, never replayed).
    /// `requires_full` is set when the source tag changed since the last
    /// delivery (delta baselines are invalid across source transitions).
    Update {
        published: Published<T>,
        skipped: u64,
        requires_full: bool,
    },
    /// Nothing newer than the subscriber's delivered cursor. `latest`
    /// is the current hub stamp, if any value has ever been published.
    Unchanged { latest: Option<Stamp> },
    /// The subscriber's cursor cannot be reconciled with the latest
    /// value (epoch rollover or cursor ahead of the publisher, e.g.
    /// after a publisher restart). The delivered cursor is NOT advanced;
    /// call `acknowledge_resync` to adopt `latest` explicitly.
    ResyncRequired {
        reason: ResyncReason,
        latest: Option<Published<T>>,
    },
    /// The newest generation exceeds this subscriber's pending-bytes
    /// budget and was skipped for this subscriber only. Reported once
    /// per oversized generation; `delivered` cursor is not advanced, so
    /// a later in-budget generation reports the gap in `skipped`.
    OversizedSkipped { stamp: Stamp, budget_bytes: usize },
    /// No value has been published yet (sequence-0 state).
    Empty,
    /// Hub closed while the subscription existed.
    Closed,
    /// No such subscription (never existed, unsubscribed, or closed
    /// and removed).
    UnknownSubscriber,
}

/// Cumulative hub counters. `notifications` counts publishes that had at
/// least one subscriber to wake; with zero subscribers it stays flat,
/// which is the no-subscriber cost invariant the benchmark asserts.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Stats {
    pub published: u64,
    pub rejected: u64,
    pub notifications: u64,
    /// Times a publish replaced an unconsumed pending slot (slow
    /// consumers coalescing instead of queueing).
    pub coalesced_replacements: u64,
    /// Times a publish was oversized for at least one subscriber.
    pub oversized_skips: u64,
}

#[derive(Clone, Copy, Debug)]
pub struct Config {
    pub max_subscribers: usize,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            max_subscribers: DEFAULT_MAX_SUBSCRIBERS,
        }
    }
}

struct SubState<T> {
    delivered: Option<Stamp>,
    pending: Option<Published<T>>,
    max_pending_bytes: usize,
    /// Last (epoch, sequence) for which an oversized skip was reported,
    /// so repeated polls do not re-report the same generation.
    oversized_reported: Option<(u64, u64)>,
}

struct Inner<T> {
    latest: Option<Published<T>>,
    subs: HashMap<u64, SubState<T>>,
    next_id: u64,
    closed: bool,
    stats: Stats,
}

/// Bounded latest-value hub. See the crate docs for the full semantics.
///
/// The extractor runs on the publisher's side before the lock is taken,
/// keeping the critical section to pointer swaps — the same discipline
/// as `Monitor::snapshot_delta`, which releases its locks before any
/// O(processes) work.
pub struct LatestValueHub<T> {
    inner: Mutex<Inner<T>>,
    changed: Condvar,
    config: Config,
    extractor: Arc<dyn Fn(&T) -> Stamp + Send + Sync>,
}

impl<T> LatestValueHub<T> {
    pub fn new(extractor: impl Fn(&T) -> Stamp + Send + Sync + 'static) -> Self {
        Self::with_config(Config::default(), extractor)
    }

    pub fn with_config(
        config: Config,
        extractor: impl Fn(&T) -> Stamp + Send + Sync + 'static,
    ) -> Self {
        Self {
            inner: Mutex::new(Inner {
                latest: None,
                subs: HashMap::new(),
                next_id: 0,
                closed: false,
                stats: Stats::default(),
            }),
            changed: Condvar::new(),
            config,
            extractor: Arc::new(extractor),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner<T>> {
        match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    /// Offer a new immutable value. The publisher never blocks: delivery
    /// to subscribers is a single pending-slot pointer swap each, and
    /// with zero subscribers this is only the monotonicity check plus
    /// the latest-pointer swap.
    pub fn publish(&self, value: Arc<T>) -> Result<Stamp, PublishError> {
        let stamp = (self.extractor)(value.as_ref());
        let published = Published { stamp, value };
        let mut inner = self.lock();
        if inner.closed {
            inner.stats.rejected += 1;
            return Err(PublishError::Closed);
        }
        if stamp.sequence == 0 {
            inner.stats.rejected += 1;
            return Err(PublishError::ZeroSequence);
        }
        if let Some(latest) = &inner.latest {
            let cur = latest.stamp;
            if stamp.epoch < cur.epoch {
                inner.stats.rejected += 1;
                return Err(PublishError::StaleEpoch {
                    latest_epoch: cur.epoch,
                    attempted_epoch: stamp.epoch,
                });
            }
            if stamp.epoch == cur.epoch && stamp.sequence <= cur.sequence {
                inner.stats.rejected += 1;
                return Err(PublishError::StaleOrDuplicate {
                    latest: Box::new(cur),
                    attempted: Box::new(stamp),
                });
            }
        }
        // Epoch advance (or first publish) starts a new sequence domain.
        let mut coalesced = 0_u64;
        let mut oversized = 0_u64;
        for sub in inner.subs.values_mut() {
            if stamp.estimated_bytes > sub.max_pending_bytes {
                // Newest value supersedes any pending one, but this
                // subscriber cannot take it: drop the slot for them and
                // count the skip. Other subscribers are unaffected.
                if sub.pending.take().is_some() {
                    coalesced += 1;
                }
                oversized += 1;
                continue;
            }
            if sub.pending.replace(published.clone()).is_some() {
                coalesced += 1;
            }
        }
        inner.latest = Some(published);
        inner.stats.published += 1;
        inner.stats.coalesced_replacements += coalesced;
        inner.stats.oversized_skips += oversized;
        let has_subscribers = !inner.subs.is_empty();
        if has_subscribers {
            inner.stats.notifications += 1;
        }
        drop(inner);
        if has_subscribers {
            self.changed.notify_all();
        }
        Ok(stamp)
    }

    /// Subscribe with no cursor and no pending-bytes limit. The first
    /// `poll` returns `Initial` with the then-latest value.
    pub fn subscribe(&self) -> Result<SubscriberId, SubscribeError> {
        self.subscribe_with_cursor(None, usize::MAX)
    }

    /// Subscribe with a reconnect cursor (the stamp this consumer last
    /// delivered, if any) and a per-subscriber pending-bytes budget
    /// (`usize::MAX` = unbounded pending *estimate*, still one slot).
    ///
    /// A cursor from a different epoch, or ahead of the latest sequence,
    /// surfaces as `ResyncRequired` on the first poll — reconnect never
    /// silently replays history or assumes continuity.
    pub fn subscribe_with_cursor(
        &self,
        cursor: Option<Stamp>,
        max_pending_bytes: usize,
    ) -> Result<SubscriberId, SubscribeError> {
        let mut inner = self.lock();
        if inner.closed {
            return Err(SubscribeError::Closed);
        }
        if inner.subs.len() >= self.config.max_subscribers {
            return Err(SubscribeError::TooManySubscribers {
                max: self.config.max_subscribers,
            });
        }
        inner.next_id = inner
            .next_id
            .checked_add(1)
            .expect("subscriber id exhausted");
        let id = inner.next_id;
        inner.subs.insert(
            id,
            SubState {
                delivered: cursor,
                pending: None,
                max_pending_bytes,
                oversized_reported: None,
            },
        );
        Ok(SubscriberId(id))
    }

    /// Non-blocking pull. See [`PollOutcome`] for the delivery rules.
    pub fn poll(&self, id: SubscriberId) -> PollOutcome<T> {
        let mut inner = self.lock();
        poll_inner(&mut inner, id.0)
    }

    /// Finite-deadline wait for a deliverable outcome, mirroring the
    /// production `runtime_activity` condvar pattern: no busy polling,
    /// spurious wakeups re-check, and `Duration::ZERO` is an immediate
    /// poll. `Unchanged`/`Empty` are the only outcomes that wait.
    pub fn wait_for_update(&self, id: SubscriberId, timeout: Duration) -> PollOutcome<T> {
        let deadline = Instant::now().checked_add(timeout);
        let mut inner = self.lock();
        loop {
            let outcome = poll_inner(&mut inner, id.0);
            match &outcome {
                PollOutcome::Unchanged { .. } | PollOutcome::Empty => {}
                _ => return outcome,
            }
            let deadline = match deadline {
                Some(d) => d,
                None => return outcome,
            };
            let now = Instant::now();
            if now >= deadline {
                return outcome;
            }
            let remaining = deadline - now;
            inner = match self.changed.wait_timeout(inner, remaining) {
                Ok((guard, _)) => guard,
                Err(poisoned) => poisoned.into_inner().0,
            };
        }
    }

    /// Adopt the hub's latest value after a `ResyncRequired` outcome.
    /// Returns `false` when there is no such subscriber, no latest
    /// value, or the latest value exceeds this subscriber's budget
    /// (then resubscribe instead of acknowledging blindly). Clears any
    /// pending slot: the resync payload supersedes it.
    pub fn acknowledge_resync(&self, id: SubscriberId) -> bool {
        let mut inner = self.lock();
        let stamp = match inner.latest.as_ref().map(|p| p.stamp) {
            Some(stamp) => stamp,
            None => return false,
        };
        let sub = match inner.subs.get_mut(&id.0) {
            Some(sub) => sub,
            None => return false,
        };
        if stamp.estimated_bytes > sub.max_pending_bytes {
            return false;
        }
        sub.delivered = Some(stamp);
        sub.pending = None;
        sub.oversized_reported = None;
        true
    }

    /// Remove a subscription, freeing its pending slot. Idempotent:
    /// returns `false` when the id was not present. Waiting pollers on
    /// this id wake and observe `UnknownSubscriber`.
    pub fn unsubscribe(&self, id: SubscriberId) -> bool {
        let mut inner = self.lock();
        let removed = inner.subs.remove(&id.0).is_some();
        drop(inner);
        if removed {
            self.changed.notify_all();
        }
        removed
    }

    /// Close the hub: publishing and subscribing fail, existing
    /// subscribers observe `PollOutcome::Closed`, and current/future
    /// waiters wake. The analogue of disable = no listener.
    pub fn close(&self) {
        let mut inner = self.lock();
        inner.closed = true;
        drop(inner);
        self.changed.notify_all();
    }

    pub fn is_closed(&self) -> bool {
        self.lock().closed
    }

    pub fn subscriber_count(&self) -> usize {
        self.lock().subs.len()
    }

    pub fn latest_stamp(&self) -> Option<Stamp> {
        self.lock().latest.as_ref().map(|p| p.stamp)
    }

    pub fn stats(&self) -> Stats {
        self.lock().stats
    }
}

fn poll_inner<T>(inner: &mut Inner<T>, id: u64) -> PollOutcome<T> {
    if !inner.subs.contains_key(&id) {
        return PollOutcome::UnknownSubscriber;
    }
    if inner.closed {
        return PollOutcome::Closed;
    }
    let latest = match inner.latest.clone() {
        Some(latest) => latest,
        None => return PollOutcome::Empty,
    };
    let latest_stamp = latest.stamp;
    let sub = inner.subs.get_mut(&id).expect("subscriber checked above");
    if let Some(delivered) = sub.delivered {
        if delivered.epoch != latest_stamp.epoch {
            return PollOutcome::ResyncRequired {
                reason: ResyncReason::EpochChanged {
                    delivered_epoch: delivered.epoch,
                    latest_epoch: latest_stamp.epoch,
                },
                latest: Some(latest),
            };
        }
        if delivered.sequence > latest_stamp.sequence {
            return PollOutcome::ResyncRequired {
                reason: ResyncReason::CursorAhead {
                    cursor_sequence: delivered.sequence,
                    latest_sequence: latest_stamp.sequence,
                },
                latest: Some(latest),
            };
        }
    }
    // Deliver a pending slot first: it is the newest generation the
    // publisher offered this subscriber within budget.
    if let Some(pending) = sub.pending.take() {
        return deliver(sub, pending);
    }
    // No pending slot. Either nothing new exists, this is a fresh or
    // reconnecting subscriber whose cursor predates the latest value,
    // or the newest generation was oversized for this subscriber.
    match sub.delivered {
        None => {
            if latest_stamp.estimated_bytes > sub.max_pending_bytes {
                return oversized_outcome(sub, latest_stamp);
            }
            sub.delivered = Some(latest_stamp);
            PollOutcome::Initial { published: latest }
        }
        Some(delivered) if delivered.sequence == latest_stamp.sequence => PollOutcome::Unchanged {
            latest: Some(latest_stamp),
        },
        Some(_) => {
            if latest_stamp.estimated_bytes > sub.max_pending_bytes {
                return oversized_outcome(sub, latest_stamp);
            }
            // Reconnect catch-up: pending was never set for a cursor
            // subscriber, so deliver the latest value directly. Any
            // intermediate generations are reported as `skipped`.
            deliver(sub, latest)
        }
    }
}

fn oversized_outcome<T>(sub: &mut SubState<T>, stamp: Stamp) -> PollOutcome<T> {
    let key = (stamp.epoch, stamp.sequence);
    if sub.oversized_reported == Some(key) {
        return PollOutcome::Unchanged {
            latest: Some(stamp),
        };
    }
    sub.oversized_reported = Some(key);
    PollOutcome::OversizedSkipped {
        stamp,
        budget_bytes: sub.max_pending_bytes,
    }
}

fn deliver<T>(sub: &mut SubState<T>, published: Published<T>) -> PollOutcome<T> {
    let stamp = published.stamp;
    match sub.delivered {
        None => {
            sub.delivered = Some(stamp);
            PollOutcome::Initial { published }
        }
        Some(delivered) => {
            // Same-epoch is guaranteed by poll_inner's resync checks.
            let skipped = stamp
                .sequence
                .saturating_sub(delivered.sequence.saturating_add(1));
            let requires_full = delivered.source_tag != stamp.source_tag;
            sub.delivered = Some(stamp);
            PollOutcome::Update {
                published,
                skipped,
                requires_full,
            }
        }
    }
}

/// Deterministic provenance tag for a snapshot source string
/// (`Snapshot.cpu_sample_source`, e.g. `"nt-kernel"` / `"sysinfo"`).
/// FNV-1a 64 over the raw bytes: same source strings always tag
/// equally, any source change tags differently (within hash-collision
/// limits), with no allocation and no string interning in the hub.
pub fn source_tag(source: &str) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for &byte in source.as_bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// Build a [`Stamp`] from the exact provenance fields of an existing
/// `monitor::Snapshot` — the only place this seam touches snapshot
/// semantics, and it copies scalars only:
///
/// - `sequence`: `Snapshot.sequence` (0 = not ready; `publish` rejects
///   it, mirroring `Monitor::snapshot_since`),
/// - `captured_mono_ms`: `Snapshot.captured_mono_ms`,
/// - `captured_wall_ms`: `Snapshot.captured_at`,
/// - `reduced_cadence`: `Snapshot.reduced_cadence`,
/// - `cpu_sample_source`: `Snapshot.cpu_sample_source`, tagged via
///   [`source_tag`] so a source transition surfaces as
///   `requires_full` on the next delivery,
/// - `row_count`: `Snapshot.rows.len()`, used only for the integer
///   `estimated_bytes` budget compare (fixed per-row estimate,
///   saturating — never an allocation size),
/// - `epoch`: caller-supplied publisher-session generation. The wire
///   wiring owner decides how this maps to recorder epochs; this
///   module never invents one from wall time or row content.
///
/// No field is fabricated: timestamps pass through verbatim and
/// availability-shaped (`Option`) facts stay `Option` upstream of
/// this mapping in the generic core.
pub fn stamp_from_snapshot_fields(
    sequence: u64,
    captured_mono_ms: u64,
    captured_wall_ms: u64,
    reduced_cadence: bool,
    cpu_sample_source: &str,
    row_count: usize,
    epoch: u64,
) -> Stamp {
    Stamp {
        sequence,
        epoch,
        source_tag: source_tag(cpu_sample_source),
        captured_mono_ms: Some(captured_mono_ms),
        captured_wall_ms: Some(captured_wall_ms),
        reduced_cadence,
        estimated_bytes: 1024_usize.saturating_add(row_count.saturating_mul(96)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    /// Fixture snapshot mirroring `monitor::Snapshot` provenance without
    /// importing the production crate: per-stream sequence, publisher
    /// epoch, source string, independently timestamped mono/wall
    /// observations, reduced-cadence flag, shared immutable payload.
    #[derive(Clone, Debug)]
    struct Fixture {
        sequence: u64,
        epoch: u64,
        source: &'static str,
        mono_ms: Option<u64>,
        wall_ms: Option<u64>,
        reduced: bool,
        words: Arc<[u64]>,
    }

    impl Fixture {
        fn snap(sequence: u64, words: &[u64]) -> Self {
            Self {
                sequence,
                epoch: 0,
                source: "nt-kernel",
                mono_ms: Some(1_000 + sequence * 900),
                wall_ms: Some(1_700_000_000_000 + sequence * 900),
                reduced: false,
                words: Arc::from(words),
            }
        }
        fn stamp(&self) -> Stamp {
            Stamp {
                sequence: self.sequence,
                epoch: self.epoch,
                source_tag: source_tag(self.source),
                captured_mono_ms: self.mono_ms,
                captured_wall_ms: self.wall_ms,
                reduced_cadence: self.reduced,
                estimated_bytes: 64 + self.words.len() * 8,
            }
        }
    }

    fn hub() -> LatestValueHub<Fixture> {
        LatestValueHub::new(|s: &Fixture| s.stamp())
    }
    fn pub1(h: &LatestValueHub<Fixture>, f: Fixture) -> Stamp {
        h.publish(Arc::new(f)).expect("publish accepted")
    }

    #[test]
    fn empty_hub_and_zero_sequence() {
        let h = hub();
        let sub = h.subscribe().unwrap();
        assert!(matches!(h.poll(sub), PollOutcome::Empty));
        assert_eq!(
            h.publish(Arc::new(Fixture::snap(0, &[1]))),
            Err(PublishError::ZeroSequence)
        );
        assert_eq!(h.stats().rejected, 1);
    }

    #[test]
    fn first_poll_initial_then_unchanged() {
        let h = hub();
        pub1(&h, Fixture::snap(1, &[10]));
        let sub = h.subscribe().unwrap();
        match h.poll(sub) {
            PollOutcome::Initial { published } => {
                assert_eq!(published.stamp().sequence, 1);
                assert_eq!(&*published.value().words, &[10]);
            }
            other => panic!("expected Initial, got {other:?}"),
        }
        assert!(matches!(h.poll(sub), PollOutcome::Unchanged { .. }));
    }

    #[test]
    fn slow_consumer_coalesces_with_explicit_skip_count() {
        let h = hub();
        let sub = h.subscribe().unwrap();
        pub1(&h, Fixture::snap(1, &[1]));
        assert!(matches!(h.poll(sub), PollOutcome::Initial { .. }));
        for seq in 2..=5 {
            pub1(&h, Fixture::snap(seq, &[seq]));
        }
        match h.poll(sub) {
            PollOutcome::Update {
                published,
                skipped,
                requires_full,
            } => {
                assert_eq!(published.stamp().sequence, 5);
                assert_eq!(skipped, 3);
                assert!(!requires_full);
            }
            other => panic!("expected Update, got {other:?}"),
        }
        assert_eq!(h.stats().coalesced_replacements, 3);
    }

    #[test]
    fn stale_duplicate_and_regressing_sequences_rejected() {
        let h = hub();
        pub1(&h, Fixture::snap(3, &[3]));
        assert!(matches!(
            h.publish(Arc::new(Fixture::snap(3, &[3]))),
            Err(PublishError::StaleOrDuplicate { .. })
        ));
        assert!(matches!(
            h.publish(Arc::new(Fixture::snap(2, &[2]))),
            Err(PublishError::StaleOrDuplicate { .. })
        ));
        assert_eq!(h.latest_stamp().unwrap().sequence, 3);
        assert_eq!(h.stats().rejected, 2);
    }

    #[test]
    fn reconnect_with_cursor_gets_latest_not_history() {
        let h = hub();
        for seq in 1..=10 {
            pub1(&h, Fixture::snap(seq, &[seq]));
        }
        let cursor = Fixture::snap(4, &[]).stamp();
        let sub = h.subscribe_with_cursor(Some(cursor), usize::MAX).unwrap();
        match h.poll(sub) {
            PollOutcome::Update {
                published, skipped, ..
            } => {
                assert_eq!(published.stamp().sequence, 10);
                assert_eq!(skipped, 5);
            }
            other => panic!("expected catch-up Update, got {other:?}"),
        }
    }

    #[test]
    fn cursor_ahead_and_epoch_rollover_require_explicit_resync() {
        let h = hub();
        pub1(&h, Fixture::snap(2, &[2]));
        let cursor = Fixture::snap(9, &[]).stamp();
        let sub = h.subscribe_with_cursor(Some(cursor), usize::MAX).unwrap();
        match h.poll(sub) {
            PollOutcome::ResyncRequired { reason, .. } => assert_eq!(
                reason,
                ResyncReason::CursorAhead {
                    cursor_sequence: 9,
                    latest_sequence: 2,
                }
            ),
            other => panic!("expected CursorAhead resync, got {other:?}"),
        }
        assert!(h.acknowledge_resync(sub));

        let h2 = hub();
        let sub2 = h2.subscribe().unwrap();
        pub1(&h2, Fixture::snap(5, &[5]));
        assert!(matches!(h2.poll(sub2), PollOutcome::Initial { .. }));
        let mut rolled = Fixture::snap(1, &[100]);
        rolled.epoch = 1;
        pub1(&h2, rolled);
        match h2.poll(sub2) {
            PollOutcome::ResyncRequired { reason, .. } => assert_eq!(
                reason,
                ResyncReason::EpochChanged {
                    delivered_epoch: 0,
                    latest_epoch: 1,
                }
            ),
            other => panic!("expected EpochChanged resync, got {other:?}"),
        }
        assert!(h2.acknowledge_resync(sub2));
        assert!(matches!(
            h2.publish(Arc::new(Fixture::snap(6, &[6]))),
            Err(PublishError::StaleEpoch { .. })
        ));
    }

    #[test]
    fn source_transition_sets_requires_full() {
        let h = hub();
        let sub = h.subscribe().unwrap();
        pub1(&h, Fixture::snap(1, &[1]));
        assert!(matches!(h.poll(sub), PollOutcome::Initial { .. }));
        let mut switched = Fixture::snap(2, &[2]);
        switched.source = "sysinfo";
        pub1(&h, switched);
        match h.poll(sub) {
            PollOutcome::Update { requires_full, .. } => assert!(requires_full),
            other => panic!("expected Update, got {other:?}"),
        }
    }

    #[test]
    fn oversized_generation_skipped_for_that_subscriber_only() {
        let h = hub();
        let small = h.subscribe_with_cursor(None, 72).unwrap();
        let big = h.subscribe_with_cursor(None, 80).unwrap();
        pub1(&h, Fixture::snap(1, &[1]));
        assert!(matches!(h.poll(small), PollOutcome::Initial { .. }));
        assert!(matches!(h.poll(big), PollOutcome::Initial { .. }));
        pub1(&h, Fixture::snap(2, &[1, 2]));
        match h.poll(small) {
            PollOutcome::OversizedSkipped { stamp, .. } => {
                assert_eq!(stamp.sequence, 2);
            }
            other => panic!("expected OversizedSkipped, got {other:?}"),
        }
        assert!(matches!(h.poll(small), PollOutcome::Unchanged { .. }));
        match h.poll(big) {
            PollOutcome::Update { published, .. } => {
                assert_eq!(published.stamp().sequence, 2);
            }
            other => panic!("expected Update, got {other:?}"),
        }
        pub1(&h, Fixture::snap(3, &[3]));
        match h.poll(small) {
            PollOutcome::Update {
                published, skipped, ..
            } => {
                assert_eq!(published.stamp().sequence, 3);
                assert_eq!(skipped, 1);
            }
            other => panic!("expected Update, got {other:?}"),
        }
    }

    #[test]
    fn subscriber_cap_and_unsubscribe_frees_slot() {
        let h = LatestValueHub::with_config(Config { max_subscribers: 2 }, |s: &Fixture| s.stamp());
        let a = h.subscribe().unwrap();
        let _b = h.subscribe().unwrap();
        assert_eq!(
            h.subscribe(),
            Err(SubscribeError::TooManySubscribers { max: 2 })
        );
        assert!(h.unsubscribe(a));
        assert!(!h.unsubscribe(a));
        assert!(matches!(h.poll(a), PollOutcome::UnknownSubscriber));
        assert!(h.subscribe().is_ok());
    }

    #[test]
    fn no_subscriber_publish_does_no_notification_work() {
        let h = hub();
        for seq in 1..=100 {
            pub1(&h, Fixture::snap(seq, &[seq]));
        }
        assert_eq!(h.stats().notifications, 0);
        assert_eq!(h.stats().published, 100);
    }

    #[test]
    fn missing_timestamps_stay_unknown_never_zero() {
        let mut stamp = Fixture::snap(1, &[1]).stamp();
        stamp.captured_mono_ms = None;
        assert_eq!(stamp.is_fresh(60_000, 5_000), None);
        stamp.captured_mono_ms = Some(10_000);
        assert_eq!(stamp.is_fresh(12_000, 5_000), Some(true));
        assert_eq!(stamp.is_fresh(99_000, 5_000), Some(false));
        assert_eq!(stamp.is_fresh(5_000, 5_000), None);
    }

    #[test]
    fn wait_for_update_times_out_finite_and_wakes_on_publish() {
        let h = Arc::new(hub());
        let sub = h.subscribe().unwrap();
        let started = Instant::now();
        assert!(matches!(
            h.wait_for_update(sub, Duration::from_millis(30)),
            PollOutcome::Empty
        ));
        assert!(started.elapsed() >= Duration::from_millis(25));
        let waiter_hub = Arc::clone(&h);
        let waiter =
            std::thread::spawn(move || waiter_hub.wait_for_update(sub, Duration::from_secs(5)));
        std::thread::sleep(Duration::from_millis(30));
        pub1(&h, Fixture::snap(1, &[42]));
        match waiter.join().expect("waiter thread") {
            PollOutcome::Initial { published } => {
                assert_eq!(&*published.value().words, &[42]);
            }
            other => panic!("expected Initial wake, got {other:?}"),
        }
    }

    #[test]
    fn close_and_unsubscribe_wake_blocked_waiters() {
        let h = Arc::new(hub());
        let sub = h.subscribe().unwrap();
        pub1(&h, Fixture::snap(1, &[1]));
        assert!(matches!(h.poll(sub), PollOutcome::Initial { .. }));
        let waiter_hub = Arc::clone(&h);
        let waiter =
            std::thread::spawn(move || waiter_hub.wait_for_update(sub, Duration::from_secs(5)));
        std::thread::sleep(Duration::from_millis(30));
        h.close();
        assert!(matches!(
            waiter.join().expect("waiter thread"),
            PollOutcome::Closed
        ));
        assert_eq!(
            h.publish(Arc::new(Fixture::snap(2, &[2]))),
            Err(PublishError::Closed)
        );

        let h2 = Arc::new(hub());
        let sub2 = h2.subscribe().unwrap();
        let waiter_hub = Arc::clone(&h2);
        let waiter =
            std::thread::spawn(move || waiter_hub.wait_for_update(sub2, Duration::from_secs(5)));
        std::thread::sleep(Duration::from_millis(30));
        assert!(h2.unsubscribe(sub2));
        assert!(matches!(
            waiter.join().expect("waiter thread"),
            PollOutcome::UnknownSubscriber
        ));
    }

    #[test]
    fn fairness_eight_subscribers_equal_under_backpressure() {
        let h = hub();
        let mut subs = Vec::new();
        for _ in 0..8 {
            subs.push(h.subscribe().unwrap());
        }
        pub1(&h, Fixture::snap(1, &[1]));
        for sub in &subs {
            assert!(matches!(h.poll(*sub), PollOutcome::Initial { .. }));
        }
        for seq in 2..=100_u64 {
            pub1(&h, Fixture::snap(seq, &[seq]));
        }
        for sub in &subs {
            match h.poll(*sub) {
                PollOutcome::Update {
                    published, skipped, ..
                } => {
                    assert_eq!(published.stamp().sequence, 100);
                    assert_eq!(skipped, 98);
                }
                other => panic!("expected fair Update, got {other:?}"),
            }
        }
        assert_eq!(h.stats().coalesced_replacements, 8 * 98);
    }

    #[test]
    fn competing_publishers_serialized_no_duplicate_acceptance() {
        let hub = Arc::new(hub());
        let sub = hub.subscribe().unwrap();
        let mut handles = Vec::new();
        for _ in 0..2 {
            let producer = Arc::clone(&hub);
            handles.push(std::thread::spawn(move || {
                let (mut accepted, mut rejected) = (0_u64, 0_u64);
                for seq in 1..=100_u64 {
                    match producer.publish(Arc::new(Fixture::snap(seq, &[seq]))) {
                        Ok(_) => accepted += 1,
                        Err(PublishError::StaleOrDuplicate { .. }) => rejected += 1,
                        Err(e) => panic!("unexpected publish error: {e}"),
                    }
                }
                (accepted, rejected)
            }));
        }
        let (mut a_total, mut r_total) = (0_u64, 0_u64);
        for handle in handles {
            let (accepted, rejected) = handle.join().expect("publisher thread");
            a_total += accepted;
            r_total += rejected;
        }
        assert_eq!(a_total + r_total, 200);
        assert!((1..=100).contains(&a_total));
        assert_eq!(hub.latest_stamp().unwrap().sequence, 100);
        assert_eq!(hub.stats().published, a_total);
        assert_eq!(hub.stats().rejected, r_total);
        assert!(matches!(hub.poll(sub), PollOutcome::Initial { .. }));
    }

    #[test]
    fn dropped_samples_conservation_accounting() {
        let h = hub();
        let sub = h.subscribe().unwrap();
        let mut accounted = 0_u64;
        let mut total_skipped = 0_u64;
        pub1(&h, Fixture::snap(1, &[1]));
        match h.poll(sub) {
            PollOutcome::Initial { published } => {
                assert_eq!(published.stamp().sequence, 1);
                accounted += 1;
            }
            other => panic!("expected Initial, got {other:?}"),
        }
        pub1(&h, Fixture::snap(2, &[2]));
        pub1(&h, Fixture::snap(3, &[3]));
        match h.poll(sub) {
            PollOutcome::Update {
                published, skipped, ..
            } => {
                assert_eq!(published.stamp().sequence, 3);
                accounted += 1 + skipped;
                total_skipped += skipped;
            }
            other => panic!("expected Update, got {other:?}"),
        }
        pub1(&h, Fixture::snap(4, &[4]));
        match h.poll(sub) {
            PollOutcome::Update {
                published, skipped, ..
            } => {
                assert_eq!(published.stamp().sequence, 4);
                accounted += 1 + skipped;
                total_skipped += skipped;
            }
            other => panic!("expected Update, got {other:?}"),
        }
        for seq in 5..=7_u64 {
            pub1(&h, Fixture::snap(seq, &[seq]));
        }
        match h.poll(sub) {
            PollOutcome::Update {
                published, skipped, ..
            } => {
                assert_eq!(published.stamp().sequence, 7);
                accounted += 1 + skipped;
                total_skipped += skipped;
            }
            other => panic!("expected Update, got {other:?}"),
        }
        assert_eq!(accounted, 7);
        assert_eq!(h.stats().coalesced_replacements, total_skipped);
        assert_eq!(h.stats().oversized_skips, 0);
    }

    #[test]
    fn stamp_from_snapshot_fields_maps_provenance_verbatim() {
        let stamp =
            stamp_from_snapshot_fields(42, 123_456, 1_700_000_000_000, true, "nt-kernel", 17, 3);
        assert_eq!(stamp.sequence, 42);
        assert_eq!(stamp.epoch, 3);
        assert_eq!(stamp.captured_mono_ms, Some(123_456));
        assert_eq!(stamp.captured_wall_ms, Some(1_700_000_000_000));
        assert!(stamp.reduced_cadence);
        assert_eq!(stamp.source_tag, source_tag("nt-kernel"));
        assert_ne!(stamp.source_tag, source_tag("sysinfo"));
        assert_eq!(stamp.estimated_bytes, 1024 + 17 * 96);
        // Saturating estimate: huge row counts cannot overflow-wrap.
        let huge = stamp_from_snapshot_fields(1, 0, 0, false, "sysinfo", usize::MAX, 0);
        assert_eq!(huge.estimated_bytes, usize::MAX);
        // A hub driven by the field extractor rejects sequence 0 like
        // Monitor::snapshot_since's not-ready sentinel.
        let h: LatestValueHub<Fixture> = LatestValueHub::new(|f: &Fixture| {
            stamp_from_snapshot_fields(
                f.sequence,
                f.mono_ms.unwrap_or(0),
                f.wall_ms.unwrap_or(0),
                f.reduced,
                f.source,
                f.words.len(),
                f.epoch,
            )
        });
        assert_eq!(
            h.publish(Arc::new(Fixture::snap(0, &[1]))),
            Err(PublishError::ZeroSequence)
        );
        assert_eq!(pub1(&h, Fixture::snap(1, &[1])).sequence, 1);
    }
}
