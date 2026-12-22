//! Read-only, low-impact A/B measurement of Windows process sampler options.
//!
//! Usage: cargo run --release --bin task-bench-sampler -- [rounds]
//! Runs no process actions, UI, WMI, OHM, Task Manager or other programs.
//! Warmed measurements use alternating order to reduce cache/time bias.
use serde::Serialize;
use std::{
    thread,
    time::{Duration, Instant},
};
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use task_lib::native_process_list;

#[derive(Clone, Serialize)]
struct Distribution {
    runs: usize,
    median_ms: f64,
    p95_ms: f64,
    p99_ms: f64,
    max_ms: f64,
}
fn summarize(samples: &[f64]) -> Distribution {
    let mut ordered: Vec<_> = samples.iter().copied().filter(|v| v.is_finite()).collect();
    ordered.sort_unstable_by(|a, b| a.total_cmp(b));
    let quantile = |q: f64| -> f64 {
        let idx = ((ordered.len() - 1) as f64 * q).round() as usize;
        ordered[idx]
    };
    Distribution {
        runs: ordered.len(),
        median_ms: quantile(0.50),
        p95_ms: quantile(0.95),
        p99_ms: quantile(0.99),
        max_ms: *ordered.last().unwrap(),
    }
}
fn sample(system: &mut System, kind: ProcessRefreshKind) -> (f64, usize) {
    let start = Instant::now();
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
    (
        start.elapsed().as_secs_f64() * 1000.0,
        system.processes().len(),
    )
}
fn main() {
    let rounds = std::env::args()
        .nth(1)
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(30)
        .clamp(5, 80);
    let modes = [
        ("basic_memory", ProcessRefreshKind::nothing().with_memory()),
        (
            "cpu_memory_io",
            ProcessRefreshKind::nothing()
                .with_cpu()
                .with_memory()
                .with_disk_usage(),
        ),
        (
            "full_executable",
            ProcessRefreshKind::nothing()
                .with_cpu()
                .with_memory()
                .with_disk_usage()
                .with_exe(UpdateKind::OnlyIfNotSet),
        ),
    ];
    let mut systems: Vec<_> = modes.iter().map(|_| System::new()).collect();
    let mut values = vec![Vec::<f64>::with_capacity(rounds); modes.len()];
    let mut count = 0;
    for tick in 0..(rounds + 4) {
        // Rotate treatment order to avoid consistent warmed/cold favoritism.
        for offset in 0..modes.len() {
            let index = (tick + offset) % modes.len();
            let (elapsed, observed) = sample(&mut systems[index], modes[index].1);
            count = count.max(observed);
            if tick >= 4 {
                values[index].push(elapsed);
            }
        }
        // Keep impact low on the workstation being diagnosed.
        thread::sleep(Duration::from_millis(20));
    }
    let result: Vec<_> = modes.iter().enumerate().map(|(index, (name, _))|
        serde_json::json!({"name": name, "latency": summarize(&values[index])})
    ).collect();
    let native = native_process_list::benchmark(rounds.min(80))
        .ok()
        .map(|(median_ms, count)| {
            serde_json::json!({
                "name": "single_nt_kernel_snapshot",
                "median_ms": median_ms,
                "count": count,
                "note": "PID/name/working set/threads/handles; excludes CPU and I/O deltas",
            })
        });
    println!(
        "{}",
        serde_json::to_string_pretty(&serde_json::json!({
            "processCountObserved": count,
            "rounds": rounds,
            "units": "wall-clock ms; native Windows process refresh only; no end-to-end UI",
            "results": result,
            "native": native,
        }))
        .unwrap()
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn quantiles_are_deterministic_and_bounded() {
        let stats = summarize(&[9.0, 7.0, 11.0, 6.0, 8.0]);
        assert_eq!(stats.median_ms, 8.0);
        assert!(stats.p95_ms >= stats.median_ms);
        assert_eq!(stats.max_ms, 11.0);
    }
}
