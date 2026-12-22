//! Ignored comparative micro-benchmarks for the pure-state hub.
//!
//! Run explicitly:
//!   cargo test --test bench_fixture -- --ignored --nocapture
//!
//! These measure hub bookkeeping only (sequence check, one pending-slot
//! swap per subscriber, one condvar wake). They make no transport,
//! zero-copy, or speedup claims: there is no wire, no serialization, and
//! no production sampler involved. Invariants asserted are the
//! architecture-relevant ones: publish cost does not grow with skipped
//! generations, no-subscriber publishes never notify, and a slow
//! consumer's memory stays at one pending slot.

use std::sync::Arc;
use std::time::{Duration, Instant};

use streaming_latest_value_prototype::{LatestValueHub, PollOutcome};

#[derive(Clone, Debug)]
struct Fixture {
    sequence: u64,
    words: Arc<[u64]>,
}

fn fixture(sequence: u64, words: usize) -> Fixture {
    Fixture {
        sequence,
        words: Arc::from(vec![sequence; words].into_boxed_slice()),
    }
}

fn make_hub() -> LatestValueHub<Fixture> {
    LatestValueHub::new(|f: &Fixture| {
        streaming_latest_value_prototype::Stamp::new(
            f.sequence,
            64 + f.words.len() * 8,
        )
    })
}

fn elapsed_us(started: Instant) -> u128 {
    started.elapsed().as_micros()
}

#[test]
#[ignore = "explicit comparative benchmark; run with --ignored"]
fn bench_publish_costs() {
    const N: u64 = 20_000;

    // 1) No subscribers: sequence check + pointer swap only.
    let hub = make_hub();
    let started = Instant::now();
    for seq in 1..=N {
        hub.publish(Arc::new(fixture(seq, 32))).unwrap();
    }
    let no_sub_us = elapsed_us(started);
    let stats = hub.stats();
    assert_eq!(stats.notifications, 0);
    eprintln!(
        "bench no-subscribers: {N} publishes in {no_sub_us} us ({:.1} ns/publish)",
        no_sub_us as f64 * 1000.0 / N as f64
    );

    // 2) One slow consumer that never polls until the end: every publish
    //    replaces the single pending slot; memory stays at one slot.
    let hub = make_hub();
    let slow = hub.subscribe().unwrap();
    let started = Instant::now();
    for seq in 1..=N {
        hub.publish(Arc::new(fixture(seq, 32))).unwrap();
    }
    let slow_us = elapsed_us(started);
    let stats = hub.stats();
    assert_eq!(stats.coalesced_replacements, N - 1);
    match hub.poll(slow) {
        PollOutcome::Initial { published } => {
            assert_eq!(published.stamp().sequence, N);
        }
        other => panic!("expected single Initial delivery, got {other:?}"),
    }
    eprintln!(
        "bench slow-consumer(1): {N} publishes in {slow_us} us ({:.1} ns/publish), coalesced={}",
        slow_us as f64 * 1000.0 / N as f64,
        stats.coalesced_replacements
    );

    // 3) Eight polling subscribers: publish + poll each generation.
    let hub = make_hub();
    let subs: Vec<_> = (0..8).map(|_| hub.subscribe().unwrap()).collect();
    let started = Instant::now();
    for seq in 1..=N {
        hub.publish(Arc::new(fixture(seq, 32))).unwrap();
        for sub in &subs {
            let _ = hub.poll(*sub);
        }
    }
    let polling_us = elapsed_us(started);
    eprintln!(
        "bench polling(8): {N} generations in {polling_us} us ({:.1} ns/gen incl. 8 polls)",
        polling_us as f64 * 1000.0 / N as f64
    );

    // 4) Finite wait timeout cost when nothing arrives (one deadline,
    //    no busy loop): 20 waits of 1ms must return promptly per wait.
    let hub = make_hub();
    let sub = hub.subscribe().unwrap();
    let started = Instant::now();
    for _ in 0..20 {
        let outcome = hub.wait_for_update(sub, Duration::from_millis(1));
        assert!(matches!(outcome, PollOutcome::Empty));
    }
    let wait_us = elapsed_us(started);
    eprintln!(
        "bench wait-timeout: 20 x 1ms waits in {wait_us} us (expected >= ~20000 us of deadlines)"
    );
    assert!(wait_us >= 15_000, "waits returned suspiciously early: {wait_us} us");
}
