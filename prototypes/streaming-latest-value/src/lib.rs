//! Demand-driven bounded latest-value publication over *existing* state.
//!
//! Isolated prototype for the Task x VectorIPC `streaming` lane. This crate
//! is transport-agnostic pure state: it owns no sampler, poller, collector,
//! thread, endpoint, socket, or listener, and it links no production code.
//! A publisher that already holds an immutable snapshot (in production
//! terms: `task/src-tauri/src/monitor.rs` `Snapshot { sequence, rows:
//! Arc<[ProcessRow]>, captured_mono_ms, reduced_cadence, cpu_sample_source,
//! .. }`, published by the single authoritative sampler thread) offers the
//! snapshot's `Arc` to [`LatestValueHub::publish`]. Subscribers then pull
//! the latest value when they are ready.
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
    OversizedSkipped {
        stamp: Stamp,
        budget_bytes: usize,
    },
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
    let sub = inner
        .subs
        .get_mut(&id)
        .expect("subscriber checked above");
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
        Some(delivered) if delivered.sequence == latest_stamp.sequence => {
            PollOutcome::Unchanged {
                latest: Some(latest_stamp),
            }
        }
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
