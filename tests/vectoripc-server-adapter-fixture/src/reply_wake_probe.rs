// Controlled async reply wake probe. Scheduling only, NOT native transport.
use std::sync::mpsc;
use std::time::{Duration, Instant};

async fn polled() -> Duration {
    let (tx, rx) = mpsc::channel::<()>();
    let (go_tx, go_rx) = mpsc::channel::<()>();
    let producer = std::thread::spawn(move || {
        go_rx.recv().expect("trigger");
        tx.send(()).expect("reply");
    });
    assert!(matches!(rx.try_recv(), Err(mpsc::TryRecvError::Empty)));
    let start = Instant::now();
    go_tx.send(()).expect("signal");
    loop {
        match rx.try_recv() {
            Ok(()) => break,
            Err(mpsc::TryRecvError::Empty) => tokio::time::sleep(Duration::from_millis(1)).await,
            Err(mpsc::TryRecvError::Disconnected) => panic!("disconnected"),
        }
    }
    producer.join().expect("joined");
    start.elapsed()
}

async fn oneshot() -> Duration {
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    let (go_tx, go_rx) = mpsc::channel::<()>();
    let producer = std::thread::spawn(move || {
        go_rx.recv().expect("trigger");
        tx.send(()).expect("reply");
    });
    let start = Instant::now();
    go_tx.send(()).expect("signal");
    rx.await.expect("oneshot");
    producer.join().expect("joined");
    start.elapsed()
}

fn show(kind: &str, samples: &mut [Duration]) {
    samples.sort_unstable();
    let p50 = samples[(samples.len() - 1) / 2].as_secs_f64() * 1000.0;
    let p95 = samples[(samples.len() * 95).div_ceil(100) - 1].as_secs_f64() * 1000.0;
    let max = samples.last().unwrap().as_secs_f64() * 1000.0;
    eprintln!(
        "CLIENT_REPLY_WAKE_ONLY kind={kind} n={} p50_ms={p50:.4} p95_ms={p95:.4} max_ms={max:.4} (no native pipe)",
        samples.len()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn polling_vs_event_driven_reply_wakeup() {
    const RUNS: usize = 48;
    let mut polling = Vec::with_capacity(RUNS);
    let mut event = Vec::with_capacity(RUNS);
    for i in 0..RUNS {
        if i % 2 == 0 {
            polling.push(polled().await);
            event.push(oneshot().await);
        } else {
            event.push(oneshot().await);
            polling.push(polled().await);
        }
    }
    show("mpsc_try_recv_plus_tokio_sleep_1ms", &mut polling);
    show("tokio_oneshot", &mut event);
    assert_eq!(polling.len(), RUNS);
    assert_eq!(event.len(), RUNS);
}
