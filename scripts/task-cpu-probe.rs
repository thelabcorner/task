//! Temporary bounded workload for read-only Task Manager accounting comparison.
//! Compile directly with rustc, not part of Task's production build.
//! Usage: task-cpu-probe.exe <workers 1..8> <seconds 3..60>
use std::hint::black_box;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use std::thread;

fn main() {
    let args: Vec<_> = std::env::args().collect();
    let workers = args.get(1).and_then(|value| value.parse::<usize>().ok()).unwrap_or(1).clamp(1, 8);
    let seconds = args.get(2).and_then(|value| value.parse::<u64>().ok()).unwrap_or(22).clamp(3, 60);
    let stop = Arc::new(AtomicBool::new(false));
    eprintln!("CPU_PARITY_LOAD pid={} workers={} seconds={}",std::process::id(),workers,seconds);
    let mut handles = Vec::with_capacity(workers);
    for i in 0..workers {
        let end = Arc::clone(&stop);
        handles.push(thread::spawn(move || {
            let mut state = (i as u64).wrapping_add(1);
            while !end.load(Ordering::Relaxed) {
                for _ in 0..10_000 {
                    state = black_box(state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407));
                }
            }
            black_box(state);
        }));
    }
    let deadline = Instant::now() + Duration::from_secs(seconds);
    while Instant::now() < deadline { thread::sleep(Duration::from_millis(100)); }
    stop.store(true,Ordering::Relaxed);
    for handle in handles { handle.join().unwrap(); }
}
