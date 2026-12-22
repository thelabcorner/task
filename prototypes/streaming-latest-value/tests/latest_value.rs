//! Pure-state fixture tests for the bounded latest-value hub.
//!
//! The fixture mirrors `monitor::Snapshot` provenance without importing
//! production code: a per-stream `sequence`, an publisher `epoch`, a
//! `source_tag` for the sampler source identity, independently
//! timestamped mono/wall observations, a `reduced_cadence` flag, and an
//! immutable shared payload slice (the `Arc<[ProcessRow]>` analogue).

use std::sync::Arc;
use std::time::{Duration, Instant};

use streaming_latest_value_prototype::{
    LatestValueHub, PollOutcome, PublishError, ResyncReason, Stamp, SubscribeError,
};

#[derive(Clone, Debug)]
struct Fixture {
    sequence: u64,
    epoch: u64,
    source_tag: u64,
    mono_ms: Option<u64>,
    wall_ms: Option<u64>,
    reduced: bool,
    /// Stand-in for `Arc<[ProcessRow]>`: shared, never copied by the hub.
    words: Arc<[u64]>,
}

impl Fixture {
    fn snap(sequence: u64, words: &[u64]) -> Self {
        Self {
            sequence,
            epoch: 0,
            source_tag: 7,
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
            source_tag: self.source_tag,
            captured_mono_ms: self.mono_ms,
            captured_wall_ms: self.wall_ms,
            reduced_cadence: self.reduced,
            // Fixture estimate: fixed header cost + payload words.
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
    // Sequence 0 is the production "not ready" sentinel, never published.
    assert_eq!(
        h.publish(Arc::new(Fixture::snap(0, &[1]))),
        Err(PublishError::ZeroSequence)
    );
    assert!(matches!(h.poll(sub), PollOutcome::Empty));
    assert_eq!(h.stats().rejected, 1);
    assert_eq!(h.stats().published, 0);
}

#[test]
fn first_poll_is_initial_then_unchanged() {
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
    match h.poll(sub) {
        PollOutcome::Unchanged { latest } => {
            assert_eq!(latest.unwrap().sequence, 1);
        }
        other => panic!("expected Unchanged, got {other:?}"),
    }
}

#[test]
fn slow_consumer_coalesces_with_explicit_skip_count() {
    let h = hub();
    let sub = h.subscribe().unwrap();
    pub1(&h, Fixture::snap(1, &[1]));
    assert!(matches!(h.poll(sub), PollOutcome::Initial { .. }));
    // Slow consumer: four more generations land before the next poll.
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
            assert_eq!(skipped, 3, "generations 2..=4 were coalesced away");
            assert!(!requires_full);
        }
        other => panic!("expected Update, got {other:?}"),
    }
    // Publisher never queued: four publishes, three slot replacements.
    assert_eq!(h.stats().coalesced_replacements, 3);
    assert_eq!(h.stats().published, 5);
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
    assert_eq!(h.stats().published, 1);
    assert_eq!(h.stats().rejected, 2);
}

#[test]
fn reconnect_with_cursor_gets_latest_not_history() {
    let h = hub();
    for seq in 1..=10 {
        pub1(&h, Fixture::snap(seq, &[seq]));
    }
    // Reconnecting consumer last delivered sequence 4 (epoch 0, same
    // source). It receives the latest value only, with the gap counted;
    // generations 5..=9 are not replayed (exact history is not this
    // lane's job).
    let cursor = Fixture::snap(4, &[]).stamp();
    let sub = h.subscribe_with_cursor(Some(cursor), usize::MAX).unwrap();
    match h.poll(sub) {
        PollOutcome::Update {
            published,
            skipped, ..
        } => {
            assert_eq!(published.stamp().sequence, 10);
            assert_eq!(skipped, 5);
        }
        other => panic!("expected catch-up Update, got {other:?}"),
    }
}

#[test]
fn cursor_ahead_requires_explicit_resync() {
    let h = hub();
    pub1(&h, Fixture::snap(2, &[2]));
    // Cursor from a previous publisher incarnation is ahead of latest.
    let cursor = Fixture::snap(9, &[]).stamp();
    let sub = h.subscribe_with_cursor(Some(cursor), usize::MAX).unwrap();
    match h.poll(sub) {
        PollOutcome::ResyncRequired { reason, latest } => {
            assert_eq!(
                reason,
                ResyncReason::CursorAhead {
                    cursor_sequence: 9,
                    latest_sequence: 2,
                }
            );
            assert_eq!(latest.unwrap().stamp().sequence, 2);
        }
        other => panic!("expected ResyncRequired, got {other:?}"),
    }
    // Not adopted silently: polling again still resyncs.
    assert!(matches!(h.poll(sub), PollOutcome::ResyncRequired { .. }));
    assert!(h.acknowledge_resync(sub));
    match h.poll(sub) {
        PollOutcome::Unchanged { latest } => {
            assert_eq!(latest.unwrap().sequence, 2);
        }
        other => panic!("expected Unchanged after ack, got {other:?}"),
    }
}

#[test]
fn epoch_rollover_resets_domain_and_requires_resync() {
    let h = hub();
    let sub = h.subscribe().unwrap();
    pub1(&h, Fixture::snap(5, &[5]));
    assert!(matches!(h.poll(sub), PollOutcome::Initial { .. }));
    // New publisher epoch: sequence restarts low values legitimately.
    let mut rolled = Fixture::snap(1, &[100]);
    rolled.epoch = 1;
    pub1(&h, rolled);
    match h.poll(sub) {
        PollOutcome::ResyncRequired { reason, latest } => {
            assert_eq!(
                reason,
                ResyncReason::EpochChanged {
                    delivered_epoch: 0,
                    latest_epoch: 1,
                }
            );
            assert_eq!(latest.unwrap().stamp().sequence, 1);
        }
        other => panic!("expected epoch ResyncRequired, got {other:?}"),
    }
    assert!(h.acknowledge_resync(sub));
    // Old-epoch publishes are now stale.
    assert!(matches!(
        h.publish(Arc::new(Fixture::snap(6, &[6]))),
        Err(PublishError::StaleEpoch { .. })
    ));
    // New epoch advances normally from the resynced cursor.
    let mut next = Fixture::snap(2, &[101]);
    next.epoch = 1;
    pub1(&h, next);
    match h.poll(sub) {
        PollOutcome::Update {
            published, skipped, ..
        } => {
            assert_eq!(published.stamp().sequence, 2);
            assert_eq!(skipped, 0);
        }
        other => panic!("expected Update in new epoch, got {other:?}"),
    }
}

#[test]
fn source_transition_sets_requires_full() {
    let h = hub();
    let sub = h.subscribe().unwrap();
    pub1(&h, Fixture::snap(1, &[1]));
    assert!(matches!(h.poll(sub), PollOutcome::Initial { .. }));
    let mut switched = Fixture::snap(2, &[2]);
    switched.source_tag = 9; // e.g. cpu_sample_source changed
    pub1(&h, switched);
    match h.poll(sub) {
        PollOutcome::Update { requires_full, .. } => assert!(requires_full),
        other => panic!("expected Update, got {other:?}"),
    }
}

#[test]
fn oversized_generation_skipped_for_that_subscriber_only() {
    let h = hub();
    // Budget fits 1-word payloads (64+8=72) but not 2-word (80).
    let small = h.subscribe_with_cursor(None, 72).unwrap();
    let big = h.subscribe_with_cursor(None, 80).unwrap();
    pub1(&h, Fixture::snap(1, &[1]));
    assert!(matches!(h.poll(small), PollOutcome::Initial { .. }));
    assert!(matches!(h.poll(big), PollOutcome::Initial { .. }));
    pub1(&h, Fixture::snap(2, &[1, 2])); // oversized for `small` only
    match h.poll(small) {
        PollOutcome::OversizedSkipped { stamp, budget_bytes } => {
            assert_eq!(stamp.sequence, 2);
            assert_eq!(budget_bytes, 72);
        }
        other => panic!("expected OversizedSkipped, got {other:?}"),
    }
    // Reported once, not on every poll.
    assert!(matches!(h.poll(small), PollOutcome::Unchanged { .. }));
    // The other subscriber is unaffected (slow-consumer isolation).
    match h.poll(big) {
        PollOutcome::Update { published, .. } => {
            assert_eq!(published.stamp().sequence, 2);
        }
        other => panic!("expected Update for big budget, got {other:?}"),
    }
    // Next in-budget generation reaches `small` with the gap counted.
    pub1(&h, Fixture::snap(3, &[3]));
    match h.poll(small) {
        PollOutcome::Update {
            published, skipped, ..
        } => {
            assert_eq!(published.stamp().sequence, 3);
            assert_eq!(skipped, 1, "generation 2 was oversized-skipped");
        }
        other => panic!("expected Update, got {other:?}"),
    }
}

#[test]
fn subscriber_cap_and_unsubscribe_frees_slot() {
    let h = LatestValueHub::with_config(
        streaming_latest_value_prototype::Config {
            max_subscribers: 2,
        },
        |s: &Fixture| s.stamp(),
    );
    let a = h.subscribe().unwrap();
    let b = h.subscribe().unwrap();
    assert_eq!(
        h.subscribe(),
        Err(SubscribeError::TooManySubscribers { max: 2 })
    );
    assert!(h.unsubscribe(a));
    assert!(!h.unsubscribe(a), "unsubscribe is idempotent");
    assert!(matches!(h.poll(a), PollOutcome::UnknownSubscriber));
    let c = h.subscribe().expect("slot freed by unsubscribe");
    assert_ne!(c, a);
    assert_eq!(h.subscriber_count(), 2);
    let _ = b;
}

#[test]
fn no_subscriber_publish_does_no_notification_work() {
    let h = hub();
    for seq in 1..=100 {
        pub1(&h, Fixture::snap(seq, &[seq]));
    }
    let stats = h.stats();
    assert_eq!(stats.published, 100);
    assert_eq!(stats.notifications, 0, "zero subscribers => zero wakeups");
    assert_eq!(stats.coalesced_replacements, 0);
    assert_eq!(h.latest_stamp().unwrap().sequence, 100);
}

#[test]
fn missing_timestamps_stay_unknown_never_zero() {
    let h = hub();
    let sub = h.subscribe().unwrap();
    let mut f = Fixture::snap(1, &[1]);
    f.mono_ms = None;
    f.wall_ms = None;
    pub1(&h, f);
    match h.poll(sub) {
        PollOutcome::Initial { published } => {
            let stamp = published.stamp();
            assert_eq!(stamp.captured_mono_ms, None);
            assert_eq!(stamp.captured_wall_ms, None);
            assert_eq!(stamp.is_fresh(60_000, 5_000), None);
        }
        other => panic!("expected Initial, got {other:?}"),
    }
    // A stamp with a mono timestamp: fresh within budget, stale beyond,
    // and unknown (not fresh) when `now` predates it.
    let mut stamp = Fixture::snap(1, &[1]).stamp();
    stamp.captured_mono_ms = Some(10_000);
    assert_eq!(stamp.is_fresh(12_000, 5_000), Some(true));
    assert_eq!(stamp.is_fresh(99_000, 5_000), Some(false));
    assert_eq!(stamp.is_fresh(5_000, 5_000), None);
}

#[test]
fn reduced_cadence_flag_passes_through_verbatim() {
    let h = hub();
    let sub = h.subscribe().unwrap();
    let mut f = Fixture::snap(1, &[1]);
    f.reduced = true; // minimized + efficiency cadence in production
    pub1(&h, f);
    match h.poll(sub) {
        PollOutcome::Initial { published } => {
            assert!(published.stamp().reduced_cadence);
        }
        other => panic!("expected Initial, got {other:?}"),
    }
}

#[test]
fn wait_for_update_times_out_finite_and_wakes_on_publish() {
    let h = Arc::new(hub());
    let sub = h.subscribe().unwrap();
    let started = Instant::now();
    let outcome = h.wait_for_update(sub, Duration::from_millis(30));
    assert!(matches!(outcome, PollOutcome::Empty));
    assert!(started.elapsed() >= Duration::from_millis(25));
    assert!(started.elapsed() < Duration::from_secs(2));

    let waiter_hub = Arc::clone(&h);
    let waiter = std::thread::spawn(move || {
        waiter_hub.wait_for_update(sub, Duration::from_secs(5))
    });
    std::thread::sleep(Duration::from_millis(30));
    pub1(&h, Fixture::snap(1, &[42]));
    let outcome = waiter.join().expect("waiter thread");
    match outcome {
        PollOutcome::Initial { published } => {
            assert_eq!(&*published.value().words, &[42]);
        }
        other => panic!("expected Initial wake, got {other:?}"),
    }
}

#[test]
fn close_revokes_publication_and_subscriptions() {
    let h = hub();
    let sub = h.subscribe().unwrap();
    pub1(&h, Fixture::snap(1, &[1]));
    h.close();
    assert!(h.is_closed());
    assert_eq!(
        h.publish(Arc::new(Fixture::snap(2, &[2]))),
        Err(PublishError::Closed)
    );
    assert_eq!(h.subscribe(), Err(SubscribeError::Closed));
    assert!(matches!(h.poll(sub), PollOutcome::Closed));
    assert!(matches!(
        h.wait_for_update(sub, Duration::from_millis(10)),
        PollOutcome::Closed
    ));
}

// ---- Reseed-strengthened evidence (2026-12-13): stop, backpressure, cap churn ----

#[test]
fn fast_and_slow_subscribers_diverge_with_exact_backpressure_accounting() {
    let h = hub();
    let fast = h.subscribe().unwrap();
    let slow = h.subscribe().unwrap();
    pub1(&h, Fixture::snap(1, &[1]));
    assert!(matches!(h.poll(fast), PollOutcome::Initial { .. }));
    assert!(matches!(h.poll(slow), PollOutcome::Initial { .. }));
    // Publisher never blocks on the slow consumer: five more generations,
    // fast polls each, slow never polls until the end.
    for seq in 2..=6 {
        pub1(&h, Fixture::snap(seq, &[seq]));
        match h.poll(fast) {
            PollOutcome::Update {
                published, skipped, ..
            } => {
                assert_eq!(published.stamp().sequence, seq);
                assert_eq!(skipped, 0, "fast consumer misses nothing");
            }
            other => panic!("expected fast Update seq={seq}, got {other:?}"),
        }
    }
    match h.poll(slow) {
        PollOutcome::Update {
            published, skipped, ..
        } => {
            assert_eq!(published.stamp().sequence, 6);
            assert_eq!(skipped, 4, "generations 2..=5 coalesced for slow consumer");
        }
        other => panic!("expected slow catch-up Update, got {other:?}"),
    }
    let stats = h.stats();
    assert_eq!(stats.published, 6);
    assert_eq!(
        stats.coalesced_replacements, 4,
        "only the slow consumer's single slot was ever replaced (seq 3,4,5,6 over pending)"
    );
}

#[test]
fn close_wakes_blocked_waiter_with_closed() {
    let h = Arc::new(hub());
    let sub = h.subscribe().unwrap();
    pub1(&h, Fixture::snap(1, &[1]));
    assert!(matches!(h.poll(sub), PollOutcome::Initial { .. }));
    let waiter_hub = Arc::clone(&h);
    let waiter = std::thread::spawn(move || {
        waiter_hub.wait_for_update(sub, Duration::from_secs(5))
    });
    std::thread::sleep(Duration::from_millis(30));
    h.close();
    let outcome = waiter.join().expect("waiter thread");
    assert!(
        matches!(outcome, PollOutcome::Closed),
        "close must wake a blocked waiter with Closed, got {outcome:?}"
    );
}

#[test]
fn unsubscribe_wakes_blocked_waiter_and_frees_cap_slot() {
    let h = Arc::new(LatestValueHub::<Fixture>::with_config(
        streaming_latest_value_prototype::Config {
            max_subscribers: 1,
        },
        |s: &Fixture| s.stamp(),
    ));
    let sub = h.subscribe().unwrap();
    assert!(matches!(h.subscribe(), Err(SubscribeError::TooManySubscribers { .. })));
    let waiter_hub = Arc::clone(&h);
    let waiter = std::thread::spawn(move || {
        waiter_hub.wait_for_update(sub, Duration::from_secs(5))
    });
    std::thread::sleep(Duration::from_millis(30));
    assert!(h.unsubscribe(sub));
    let outcome = waiter.join().expect("waiter thread");
    assert!(
        matches!(outcome, PollOutcome::UnknownSubscriber),
        "unsubscribe must wake a blocked waiter as UnknownSubscriber, got {outcome:?}"
    );
    // Cap slot freed by the stop: resubscribe succeeds and sees Empty.
    let next = h.subscribe().expect("cap slot freed by unsubscribe");
    assert!(matches!(h.poll(next), PollOutcome::Empty));
}

#[test]
fn cap_churn_never_exceeds_configured_bound() {
    let h = LatestValueHub::<Fixture>::with_config(
        streaming_latest_value_prototype::Config {
            max_subscribers: 3,
        },
        |s: &Fixture| s.stamp(),
    );
    let mut held = Vec::new();
    for _ in 0..10 {
        // Fill to the cap, one beyond always fails, then release one.
        while let Ok(id) = h.subscribe() {
            held.push(id);
        }
        assert_eq!(held.len(), 3);
        assert_eq!(h.subscriber_count(), 3);
        let released = held.pop().unwrap();
        assert!(h.unsubscribe(released));
        assert_eq!(h.subscriber_count(), 2);
    }
    for id in held {
        assert!(h.unsubscribe(id));
    }
    assert_eq!(h.subscriber_count(), 0);
}

// ---- Wave 2 evidence: concurrent single publisher / many subscribers ----

#[test]
fn concurrent_single_publisher_four_subscribers_monotonic_bounded() {
    // One publisher thread (this test's main thread) offers already-built
    // immutable values; four subscriber threads pull concurrently. The
    // hub library itself spawns no thread, sampler, or poller.
    let hub = Arc::new(hub());
    let mut handles = Vec::new();
    for _ in 0..4 {
        let sub = hub.subscribe().unwrap();
        let worker_hub = Arc::clone(&hub);
        handles.push(std::thread::spawn(move || {
            let mut last = 0_u64;
            let mut deliveries = 0_u64;
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                // wait_for_update delivers (advances the cursor) just
                // like poll, so its outcome must be consumed here —
                // discarding it would lose the final delivery.
                match worker_hub.wait_for_update(sub, Duration::from_millis(10)) {
                    PollOutcome::Initial { published }
                    | PollOutcome::Update { published, .. } => {
                        let seq = published.stamp().sequence;
                        assert!(
                            seq > last,
                            "delivered sequence regressed: {seq} after {last}"
                        );
                        last = seq;
                        deliveries += 1;
                        if seq == 500 {
                            break;
                        }
                    }
                    PollOutcome::Unchanged { .. } | PollOutcome::Empty => {
                        assert!(
                            Instant::now() < deadline,
                            "subscriber timed out at sequence {last}"
                        );
                    }
                    other => panic!("unexpected outcome for subscriber: {other:?}"),
                }
            }
            (last, deliveries)
        }));
    }
    for seq in 1..=500_u64 {
        pub1(&hub, Fixture::snap(seq, &[seq]));
    }
    for handle in handles {
        let (last, deliveries) = handle.join().expect("subscriber thread");
        assert_eq!(last, 500);
        assert!(deliveries >= 1);
    }
    assert_eq!(hub.stats().published, 500);
    assert_eq!(hub.subscriber_count(), 4);
}

// ---- Wave 3 evidence: fairness + competing-publisher serialization ----

#[test]
fn fairness_eight_subscribers_equal_treatment_under_backpressure() {
    // Every subscriber owns an independent single pending slot, so a
    // publish touches all of them identically: none can starve another,
    // and a slow poller coalesces in its own slot only.
    let hub = hub();
    let mut subs = Vec::new();
    for _ in 0..8 {
        subs.push(hub.subscribe().unwrap());
    }
    pub1(&hub, Fixture::snap(1, &[1]));
    for sub in &subs {
        assert!(matches!(hub.poll(*sub), PollOutcome::Initial { .. }));
    }
    for seq in 2..=100_u64 {
        pub1(&hub, Fixture::snap(seq, &[seq]));
    }
    for sub in &subs {
        match hub.poll(*sub) {
            PollOutcome::Update {
                published, skipped, ..
            } => {
                assert_eq!(published.stamp().sequence, 100);
                assert_eq!(skipped, 98, "every subscriber coalesced 2..=99 equally");
            }
            other => panic!("expected fair catch-up Update, got {other:?}"),
        }
    }
    let stats = hub.stats();
    assert_eq!(stats.published, 100);
    assert_eq!(stats.coalesced_replacements, 8 * 98);
}

#[test]
fn competing_publishers_serialized_by_generation_no_duplicate_acceptance() {
    // Prototype-mechanics evidence only (production has exactly one
    // sampler; this hub creates none): even if two producer threads
    // race the same generation range, the hub lock + monotonic check
    // serialize acceptance — each generation is accepted at most once,
    // duplicates are typed rejections, and latest converges to 100.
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
    let (mut accepted_total, mut rejected_total) = (0_u64, 0_u64);
    for handle in handles {
        let (accepted, rejected) = handle.join().expect("publisher thread");
        accepted_total += accepted;
        rejected_total += rejected;
    }
    assert_eq!(accepted_total + rejected_total, 200);
    assert!(
        (1..=100).contains(&accepted_total),
        "accepted must be a strictly increasing subsequence ending at 100, got {accepted_total}"
    );
    assert_eq!(hub.latest_stamp().unwrap().sequence, 100);
    assert_eq!(hub.stats().published, accepted_total);
    assert_eq!(hub.stats().rejected, rejected_total);
    match hub.poll(sub) {
        PollOutcome::Initial { published } => {
            assert_eq!(published.stamp().sequence, 100);
        }
        other => panic!("expected Initial at latest generation, got {other:?}"),
    }
}

// ---- Wave 4 evidence: dropped-sample conservation accounting ----

#[test]
fn dropped_samples_conservation_accounting() {
    // Conservation invariant for one subscriber in one epoch: every
    // published generation is accounted exactly once across deliveries
    // as either delivered (1) or explicitly skipped (coalesced away).
    // accounted == final_sequence - initial_sequence + 1, and the sum
    // of per-delivery skipped counts equals hub coalesced replacements
    // when no oversized/resync path intervenes.
    let hub = hub();
    let sub = hub.subscribe().unwrap();
    let mut accounted = 0_u64;
    let mut total_skipped = 0_u64;

    pub1(&hub, Fixture::snap(1, &[1]));
    match hub.poll(sub) {
        PollOutcome::Initial { published } => {
            assert_eq!(published.stamp().sequence, 1);
            accounted += 1;
        }
        other => panic!("expected Initial, got {other:?}"),
    }

    // seq 2 is dropped (coalesced into seq 3) — counted, never invented.
    pub1(&hub, Fixture::snap(2, &[2]));
    pub1(&hub, Fixture::snap(3, &[3]));
    match hub.poll(sub) {
        PollOutcome::Update {
            published, skipped, ..
        } => {
            assert_eq!(published.stamp().sequence, 3);
            assert_eq!(skipped, 1);
            accounted += 1 + skipped;
            total_skipped += skipped;
        }
        other => panic!("expected Update seq=3, got {other:?}"),
    }

    pub1(&hub, Fixture::snap(4, &[4]));
    match hub.poll(sub) {
        PollOutcome::Update {
            published, skipped, ..
        } => {
            assert_eq!(published.stamp().sequence, 4);
            assert_eq!(skipped, 0);
            accounted += 1 + skipped;
            total_skipped += skipped;
        }
        other => panic!("expected Update seq=4, got {other:?}"),
    }

    // seq 5 and 6 dropped into seq 7.
    for seq in 5..=7_u64 {
        pub1(&hub, Fixture::snap(seq, &[seq]));
    }
    match hub.poll(sub) {
        PollOutcome::Update {
            published, skipped, ..
        } => {
            assert_eq!(published.stamp().sequence, 7);
            assert_eq!(skipped, 2);
            accounted += 1 + skipped;
            total_skipped += skipped;
        }
        other => panic!("expected Update seq=7, got {other:?}"),
    }

    assert_eq!(accounted, 7, "delivered + explicitly skipped conserves 1..=7");
    assert_eq!(total_skipped, 3);
    let stats = hub.stats();
    assert_eq!(stats.published, 7);
    assert_eq!(stats.coalesced_replacements, total_skipped);
    assert_eq!(stats.oversized_skips, 0);
    assert_eq!(hub.latest_stamp().unwrap().sequence, 7);
}
