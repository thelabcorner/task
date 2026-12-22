//! Independent opt-in Windows CPU-time/utility parity experiment.
//!
//! cargo run --manifest-path src-tauri/Cargo.toml --bin task-system-cpu-parity -- --samples 12 --interval 1000
//! cargo run --manifest-path src-tauri/Cargo.toml --bin task-system-cpu-parity -- --samples 12 --interval 1000 --load single
//! cargo run --manifest-path src-tauri/Cargo.toml --bin task-system-cpu-parity -- --samples 12 --interval 1000 --load multi --workers 4
//!
//! Two COUNTERS with explicit, different definitions:
//!   NT SystemProcessorPerformanceInformation => CPU execution TIME, normalized 0..100%
//!   PDH Processor Information(_Total) % Processor Time => independent system CPU time reference
//!   PDH Processor Information(_Total) % Processor Utility => frequency-weighted, NOT an equivalent metric
//!
//! The same bounded diagnostic process collects both sources. It neither modifies
//! Task's sampler nor probes individual processes or changes system-wide policy.
//! No Windows Task Manager UI equality is implied by this measurement.
#[cfg(not(windows))]
fn main() {
    eprintln!("task-system-cpu-parity requires Windows.");
    std::process::exit(1);
}

// Reuse the exact production implementation without broadening its public
// library surface or touching the sampler owned by another development lane.
#[cfg(windows)]
#[path = "../native_cpu.rs"]
mod native_cpu;

#[cfg(windows)]
mod audit {
    use crate::native_cpu::{NativeCpuSampler, active_logical_processors};
    use std::{
        hint::black_box,
        ptr::{null, null_mut},
        sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        },
        thread,
        time::{Duration, Instant, SystemTime, UNIX_EPOCH},
    };
    use windows_sys::Win32::System::Performance::{
        PDH_FMT_COUNTERVALUE, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY, PdhAddEnglishCounterW,
        PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterValue, PdhOpenQueryW,
    };

    // Preserve a real >100% Utility value (Turbo Boost can produce it).
    const PDH_FMT_NOCAP100: u32 = 0x8000;
    const TIME_COUNTER: &str = r"\Processor Information(_Total)\% Processor Time";
    const UTILITY_COUNTER: &str = r"\Processor Information(_Total)\% Processor Utility";

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Load {
        None,
        Single,
        Multi,
    }
    #[derive(Clone, Copy, Debug)]
    struct Args {
        samples: usize,
        interval_ms: u64,
        load: Load,
        workers: usize,
    }
    fn parse_args(values: impl IntoIterator<Item = String>) -> Result<Args, String> {
        let mut result = Args {
            samples: 12,
            interval_ms: 1000,
            load: Load::None,
            workers: 4,
        };
        let mut args = values.into_iter();
        while let Some(arg) = args.next() {
            if arg == "--help" || arg == "-h" {
                return Err("Usage: task-system-cpu-parity [--samples 3..120] [--interval 300..5000] [--load none|single|multi] [--workers 1..8]".into());
            }
            let value = args
                .next()
                .ok_or_else(|| format!("{arg} requires a value"))?;
            match arg.as_str() {
                "--samples" => {
                    result.samples = value.parse().map_err(|_| "Invalid samples value")?;
                    if !(3..=120).contains(&result.samples) {
                        return Err("Samples must be 3..120".into());
                    }
                }
                "--interval" => {
                    result.interval_ms = value.parse().map_err(|_| "Invalid interval value")?;
                    if !(300..=5000).contains(&result.interval_ms) {
                        return Err("Interval must be 300..5000 ms".into());
                    }
                }
                "--workers" => {
                    result.workers = value.parse().map_err(|_| "Invalid worker count")?;
                    if !(1..=8).contains(&result.workers) {
                        return Err("Workers must be 1..8".into());
                    }
                }
                "--load" => {
                    result.load = match value.as_str() {
                        "none" => Load::None,
                        "single" => Load::Single,
                        "multi" => Load::Multi,
                        _ => return Err("Load must be none, single, or multi".into()),
                    }
                }
                _ => return Err(format!("Unknown argument {arg}")),
            }
        }
        Ok(result)
    }

    struct PdhPair {
        query: PDH_HQUERY,
        time: PDH_HCOUNTER,
        utility: PDH_HCOUNTER,
    }
    impl PdhPair {
        fn new() -> Result<Self, String> {
            let mut query = null_mut();
            let rc = unsafe { PdhOpenQueryW(null(), 0, &mut query) };
            if rc != 0 {
                return Err(format!("PdhOpenQueryW failed: 0x{rc:08x}"));
            }
            let mut pair = Self {
                query,
                time: null_mut(),
                utility: null_mut(),
            };
            for (name, counter) in [
                (TIME_COUNTER, &mut pair.time),
                (UTILITY_COUNTER, &mut pair.utility),
            ] {
                let path: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
                let rc = unsafe { PdhAddEnglishCounterW(pair.query, path.as_ptr(), 0, counter) };
                if rc != 0 {
                    return Err(format!("PdhAddEnglishCounterW {name}: 0x{rc:08x}"));
                }
            }
            Ok(pair)
        }
        fn percent(&self, counter: PDH_HCOUNTER, max: f64) -> Option<f64> {
            let mut result = PDH_FMT_COUNTERVALUE::default();
            let rc = unsafe {
                PdhGetFormattedCounterValue(
                    counter,
                    PDH_FMT_DOUBLE | PDH_FMT_NOCAP100,
                    null_mut(),
                    &mut result,
                )
            };
            if rc != 0 || result.CStatus > 1 {
                return None;
            }
            let reading = unsafe { result.Anonymous.doubleValue };
            (reading.is_finite() && (0.0..=max).contains(&reading)).then_some(reading)
        }
        fn collect(&self) -> Option<(Option<f64>, Option<f64>)> {
            (unsafe { PdhCollectQueryData(self.query) } == 0).then(|| {
                (
                    self.percent(self.time, 110.0),
                    self.percent(self.utility, 1000.0),
                )
            })
        }
    }
    impl Drop for PdhPair {
        fn drop(&mut self) {
            unsafe { PdhCloseQuery(self.query) };
        }
    }

    struct Workload {
        stop: Arc<AtomicBool>,
        threads: Vec<thread::JoinHandle<()>>,
    }
    impl Workload {
        fn start(load: Load, workers: usize, logical: usize) -> Self {
            let stop = Arc::new(AtomicBool::new(false));
            let count = match load {
                Load::None => 0,
                Load::Single => 1,
                Load::Multi => workers.min(logical).min(8),
            };
            let threads = (0..count)
                .map(|_| {
                    let stop = Arc::clone(&stop);
                    thread::spawn(move || {
                        let mut state = 0x123456789abcdef0u64;
                        while !stop.load(Ordering::Relaxed) {
                            for _ in 0..4096 {
                                state = black_box(
                                    state.wrapping_mul(6364136223846793005).wrapping_add(1),
                                );
                            }
                        }
                        black_box(state);
                    })
                })
                .collect();
            Self { stop, threads }
        }
    }
    impl Drop for Workload {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            for thread in self.threads.drain(..) {
                let _ = thread.join();
            }
        }
    }
    fn quantile(mut values: Vec<f64>, fraction: f64) -> Option<f64> {
        if values.is_empty() || !(0.0..=1.0).contains(&fraction) {
            return None;
        }
        values.sort_by(f64::total_cmp);
        let index = (values.len() - 1) as f64 * fraction;
        let low = index.floor() as usize;
        let high = index.ceil() as usize;
        Some(values[low] + (values[high] - values[low]) * (index - low as f64))
    }
    fn midpoint(before: Instant, after: Instant) -> Instant {
        before + after.duration_since(before) / 2
    }
    fn valid_pair(native: Option<f32>, pdh: Option<f64>, max_skew_ms: f64) -> Option<f64> {
        match (native, pdh) {
            (Some(n), Some(p))
                if n.is_finite()
                    && p.is_finite()
                    && (0.0..=100.0).contains(&n)
                    && (0.0..=110.0).contains(&p)
                    && max_skew_ms <= 250.0 =>
            {
                Some((f64::from(n) - p).abs())
            }
            _ => None,
        }
    }

    pub fn run() -> Result<(), String> {
        let args = parse_args(std::env::args().skip(1))?;
        let logical =
            active_logical_processors().ok_or("Unknown active logical processor count")?;
        let mut native = NativeCpuSampler::default();
        let pdh = PdhPair::new()?;
        let _load = Workload::start(args.load, args.workers, logical);
        // Warm up both rate-based sources before the first scored observation.
        let baseline_nt_start = Instant::now();
        let _ = native.sample(logical)?;
        let mut previous_native_center = midpoint(baseline_nt_start, Instant::now());
        let baseline_pdh_start = Instant::now();
        let _ = pdh.collect();
        let mut previous_pdh_center = midpoint(baseline_pdh_start, Instant::now());
        let mut errors = Vec::new();
        let mut nt_ms = Vec::new();
        let mut pdh_ms = Vec::new();
        let mut skews = Vec::new();
        let mut missing = 0usize;
        println!(
            "{}",
            serde_json::json!({
                "type":"configuration","samples":args.samples,"intervalMs":args.interval_ms,
                "load":match args.load {Load::None=>"none",Load::Single=>"single",Load::Multi=>"multi"},
                "workers":match args.load {Load::None=>0,Load::Single=>1,Load::Multi=>args.workers.min(logical)},
                "logicalCpus":logical,
                "nativeSource":"NT SystemProcessorPerformanceInformation grouped CPU execution time",
                "pdhTimeSource":TIME_COUNTER,"pdhUtilitySource":UTILITY_COUNTER,
                "note":"PDH and NT are sampled sequentially, not atomically; errors are absolute percentage points, not Task Manager GUI parity."
            })
        );
        for index in 0..args.samples {
            thread::sleep(Duration::from_millis(args.interval_ms));
            let n0 = Instant::now();
            let nt = native.sample(logical);
            let n1 = Instant::now();
            let p0 = Instant::now();
            let pair = pdh.collect();
            let p1 = Instant::now();
            let midpoint_nt = midpoint(n0, n1);
            let midpoint_pdh = midpoint(p0, p1);
            let skew_ms = midpoint_pdh.duration_since(midpoint_nt).as_secs_f64() * 1000.0;
            let native_window_ms = midpoint_nt
                .duration_since(previous_native_center)
                .as_secs_f64()
                * 1000.0;
            let pdh_window_ms = midpoint_pdh
                .duration_since(previous_pdh_center)
                .as_secs_f64()
                * 1000.0;
            let window_difference_ms = (native_window_ms - pdh_window_ms).abs();
            previous_native_center = midpoint_nt;
            previous_pdh_center = midpoint_pdh;
            // A wall-clock anchor permits later screenshot/ETW correlation.
            // The paired error itself uses monotonic Instants, so clock jumps
            // cannot corrupt the rate calculation.
            let collected_unix_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis()
                .min(u64::MAX as u128) as u64;
            let native_unix_ms =
                collected_unix_ms.saturating_sub(p1.duration_since(midpoint_nt).as_millis() as u64);
            let pdh_unix_ms = collected_unix_ms
                .saturating_sub(p1.duration_since(midpoint_pdh).as_millis() as u64);
            let native_ms = n1.duration_since(n0).as_secs_f64() * 1000.0;
            let reference_ms = p1.duration_since(p0).as_secs_f64() * 1000.0;
            let native_time = nt
                .as_ref()
                .ok()
                .and_then(|s| s.as_ref().map(|s| s.total_percent));
            let reported_logical_cpus = nt
                .as_ref()
                .ok()
                .and_then(|s| s.as_ref().map(|s| s.per_logical_cpu.len()));
            let pdh_time = pair.as_ref().and_then(|s| s.0);
            let pdh_utility = pair.as_ref().and_then(|s| s.1);
            let error = valid_pair(native_time, pdh_time, skew_ms);
            if let Some(value) = error {
                errors.push(value);
            } else {
                missing += 1;
            }
            nt_ms.push(native_ms);
            pdh_ms.push(reference_ms);
            skews.push(skew_ms);
            println!(
                "{}",
                serde_json::json!({
                    "type":"sample","index":index,"nativeTimePercent":native_time,
                    "nativeLogicalCpus":reported_logical_cpus,
                    "nativeUnixMs":native_unix_ms,"pdhUnixMs":pdh_unix_ms,
                    "nativeWindowMs":native_window_ms,"pdhWindowMs":pdh_window_ms,
                    "samplingWindowDifferenceMs":window_difference_ms,
                    "pdhTimePercent":pdh_time,"pdhUtilityPercent":pdh_utility,
                    "absoluteTimeErrorPoints":error,"nativeQueryMs":native_ms,
                    "pdhQueryMs":reference_ms,"midpointSkewMs":skew_ms,
                    "nativeError":nt.err(),
                })
            );
        }
        let paired = errors.len();
        println!(
            "{}",
            serde_json::json!({
                "type":"summary","requestedSamples":args.samples,"pairedSamples":paired,
                "unpairedSamples":missing,
                "absoluteTimeErrorP50Points":quantile(errors.clone(),0.50),
                "absoluteTimeErrorP95Points":quantile(errors.clone(),0.95),
                "absoluteTimeErrorMaxPoints":quantile(errors,1.0),
                "nativeQueryP95Ms":quantile(nt_ms,0.95),
                "pdhQueryP95Ms":quantile(pdh_ms,0.95),
                "midpointSkewP95Ms":quantile(skews,0.95),
                "quantileMethod":"type-7-linear-interpolation",
                "limitations":"Asynchronous sequential read of different sampling windows; does not compare the actual Microsoft Task Manager application UI or its frequency-weighted per-process utility."
            })
        );
        if paired == 0 {
            return Err("No synchronized-quality native/PDH CPU-time pairs available".into());
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn rejects_invalid_or_unbounded_acquisition_arguments() {
            assert!(parse_args(["--samples".into(), "0".into()]).is_err());
            assert!(parse_args(["--interval".into(), "10".into()]).is_err());
            assert!(parse_args(["--workers".into(), "100".into()]).is_err());
            assert!(parse_args(["--load".into(), "arbitrary".into()]).is_err());
            assert!(parse_args(["--oops".into(), "1".into()]).is_err());
            assert!(
                parse_args([
                    "--samples".into(),
                    "12".into(),
                    "--load".into(),
                    "single".into()
                ])
                .is_ok()
            );
        }
        #[test]
        fn invalid_or_missing_sources_never_become_zero_error_points() {
            assert_eq!(valid_pair(None, Some(1.0), 0.0), None);
            assert_eq!(valid_pair(Some(1.0), None, 0.0), None);
            assert_eq!(valid_pair(Some(f32::NAN), Some(1.0), 0.0), None);
            assert_eq!(valid_pair(Some(90.0), Some(f64::NAN), 0.0), None);
            assert_eq!(valid_pair(Some(10.0), Some(10.0), 300.0), None);
            assert_eq!(valid_pair(Some(10.0), Some(12.0), 2.0), Some(2.0));
        }
        #[test]
        fn quantiles_do_not_hide_upper_tail_or_make_up_missing_samples() {
            assert_eq!(quantile(Vec::new(), 0.95), None);
            assert_eq!(quantile(vec![0.0, 0.0, 0.0, 10.0], 0.5), Some(0.0));
            assert!((quantile(vec![0.0, 0.0, 0.0, 10.0], 0.95).unwrap() - 8.5).abs() < 1e-10);
        }
    }
}
#[cfg(windows)]
fn main() {
    if let Err(error) = audit::run() {
        eprintln!("task-system-cpu-parity: {error}");
        std::process::exit(1);
    }
}
