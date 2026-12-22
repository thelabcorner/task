//! Opt-in system RAM, commit, cache, and kernel-pool parity audit.
//!
//! Uses Task's actual Win32 memory-reading code as its production reference,
//! independently collecting PDH counters in the same diagnostic process.
//! This binary does NOT modify Task's native sampler, sample cadence, UI,
//! Windows Task Manager, or Windows configuration.
//!
//! cargo run --manifest-path src-tauri/Cargo.toml --bin task-system-memory-parity -- --samples 30 --interval 1000

#[cfg(windows)]
#[path = "../performance_metadata.rs"]
mod performance_metadata;

#[cfg(not(windows))]
fn main() {
    eprintln!("task-system-memory-parity requires Windows");
    std::process::exit(1);
}

#[cfg(windows)]
mod audit {
    use crate::performance_metadata::{
        PhysicalMemoryStatus, SystemCounters, counters, memory_status, topology,
    };
    use std::{
        collections::BTreeMap,
        env,
        ptr::{null, null_mut},
        thread,
        time::{Duration, Instant, SystemTime, UNIX_EPOCH},
    };
    use windows_sys::Win32::System::Performance::{
        PDH_FMT_COUNTERVALUE, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY, PdhAddEnglishCounterW,
        PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterValue, PdhOpenQueryW,
    };

    const PATHS: [(&str, &str); 6] = [
        ("available", r"\Memory\Available Bytes"),
        ("committed", r"\Memory\Committed Bytes"),
        ("commit_limit", r"\Memory\Commit Limit"),
        ("cached", r"\Memory\Cache Bytes"),
        ("paged_pool", r"\Memory\Pool Paged Bytes"),
        ("nonpaged_pool", r"\Memory\Pool Nonpaged Bytes"),
    ];

    #[derive(Debug, Clone, Copy)]
    struct Args {
        samples: usize,
        interval_ms: u64,
        require_complete: bool,
    }
    fn args_from(values: impl IntoIterator<Item = String>) -> Result<Args, String> {
        let mut out = Args {
            samples: 30,
            interval_ms: 1000,
            require_complete: false,
        };
        let mut iter = values.into_iter();
        while let Some(flag) = iter.next() {
            if flag == "--require-complete" {
                out.require_complete = true;
                continue;
            }
            if flag == "--help" || flag == "-h" {
                return Err(
                    "Usage: task-system-memory-parity [--samples 3..120] [--interval 250..5000] [--require-complete]"
                        .into(),
                );
            }
            let value = iter
                .next()
                .ok_or_else(|| format!("Missing value for {flag}"))?;
            match flag.as_str() {
                "--samples" => {
                    out.samples = value.parse().map_err(|_| "Invalid sample count")?;
                    if !(3..=120).contains(&out.samples) {
                        return Err("Sample count must be 3..120".into());
                    }
                }
                "--interval" => {
                    out.interval_ms = value.parse().map_err(|_| "Invalid interval")?;
                    if !(250..=5000).contains(&out.interval_ms) {
                        return Err("Interval must be 250..5000 ms".into());
                    }
                }
                _ => return Err(format!("Unknown flag: {flag}")),
            }
        }
        Ok(out)
    }

    struct PdhCounter {
        name: &'static str,
        handle: PDH_HCOUNTER,
    }
    struct PdhSnapshot {
        values: BTreeMap<&'static str, Option<u64>>,
        duration_ms: f64,
    }
    struct PdhMemory {
        query: PDH_HQUERY,
        active: Vec<PdhCounter>,
    }
    impl PdhMemory {
        fn open() -> Result<(Self, Vec<String>), String> {
            let mut query = null_mut();
            let rc = unsafe { PdhOpenQueryW(null(), 0, &mut query) };
            if rc != 0 {
                return Err(format!("PDH query unavailable: 0x{rc:08X}"));
            }
            let mut result = Self {
                query,
                active: Vec::new(),
            };
            let mut unsupported = Vec::new();
            for (key, path) in PATHS {
                let encoded = path
                    .encode_utf16()
                    .chain(std::iter::once(0))
                    .collect::<Vec<_>>();
                let mut handle = null_mut();
                let rc = unsafe { PdhAddEnglishCounterW(query, encoded.as_ptr(), 0, &mut handle) };
                if rc == 0 {
                    result.active.push(PdhCounter { name: key, handle });
                } else {
                    unsupported.push(format!("{key}: PDH 0x{rc:08X}"));
                }
            }
            if result.active.is_empty() {
                return Err("No supported Windows memory PDH counters".into());
            }
            Ok((result, unsupported))
        }
        fn collect(&self) -> PdhSnapshot {
            let started = Instant::now();
            let mut values = BTreeMap::new();
            let ok = unsafe { PdhCollectQueryData(self.query) } == 0;
            for counter in &self.active {
                let reading = if !ok {
                    None
                } else {
                    let mut value = PDH_FMT_COUNTERVALUE::default();
                    let status = unsafe {
                        PdhGetFormattedCounterValue(
                            counter.handle,
                            PDH_FMT_DOUBLE,
                            null_mut(),
                            &mut value,
                        )
                    };
                    if status != 0 || value.CStatus > 1 {
                        None
                    } else {
                        exact_byte_value(unsafe { value.Anonymous.doubleValue })
                    }
                };
                values.insert(counter.name, reading);
            }
            PdhSnapshot {
                values,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            }
        }
    }
    impl Drop for PdhMemory {
        fn drop(&mut self) {
            unsafe { PdhCloseQuery(self.query) };
        }
    }
    fn exact_byte_value(value: f64) -> Option<u64> {
        // PDH_DOUBLE is able to exactly represent the present workstation's
        // byte counts, but not arbitrary future/invalid huge values.
        (value.is_finite()
            && value >= 0.0
            && value <= u64::MAX as f64
            && value <= 9_007_199_254_740_991.0
            && value.fract() == 0.0)
            .then_some(value as u64)
    }
    fn native_value(
        name: &str,
        physical: Option<PhysicalMemoryStatus>,
        sys: SystemCounters,
    ) -> Option<u64> {
        match name {
            "available" => physical.map(|v| v.available).or(sys.available_bytes),
            "committed" => sys.committed_bytes,
            "commit_limit" => sys.commit_limit_bytes,
            "cached" => sys.cached_bytes,
            "paged_pool" => sys.paged_pool_bytes,
            "nonpaged_pool" => sys.nonpaged_pool_bytes,
            _ => None,
        }
    }
    fn stable_comparison(name: &str) -> bool {
        // Windows PERF_INFO.SystemCache is not guaranteed to mean the same
        // thing as PDH \Memory\Cache Bytes (and neither represents Task
        // Manager's entire standby+modified cache). Capture it, not score it.
        name != "cached"
    }
    fn complete_reference(
        samples: usize,
        physical_count: usize,
        capacity_changed: bool,
        counts: &BTreeMap<&'static str, usize>,
        errors: &BTreeMap<&'static str, Vec<u64>>,
        max_skew_ms: f64,
    ) -> bool {
        samples > 0
            && physical_count == samples
            && !capacity_changed
            && max_skew_ms.is_finite()
            && max_skew_ms <= 250.0
            && PATHS
                .iter()
                .filter(|(name, _)| stable_comparison(name))
                .all(|(name, _)| counts.get(name).copied() == Some(samples))
            && errors.get("commit_limit").is_some_and(|differences| {
                differences.len() == samples && differences.iter().all(|v| *v == 0)
            })
    }
    fn discrepancy(a: Option<u64>, b: Option<u64>) -> Option<u64> {
        a.zip(b).map(|(left, right)| left.abs_diff(right))
    }
    /// The production GetPerformanceInfo query takes a nontrivial period of
    /// time. Two independent PDH samples, immediately before and after,
    /// establish an observational envelope. This does not assume the kernel
    /// metric was monotonic *inside* the window, so a zero gap is supporting
    /// evidence, not proof of an atomic equality.
    fn outside_bracket(
        native: Option<u64>,
        before: Option<u64>,
        after: Option<u64>,
    ) -> Option<u64> {
        let (value, before, after) = (native?, before?, after?);
        let low = before.min(after);
        let high = before.max(after);
        Some(if value < low {
            low - value
        } else {
            value.saturating_sub(high)
        })
    }
    fn midpoint(before: Instant, after: Instant) -> Instant {
        before + after.duration_since(before) / 2
    }
    fn quantile(mut values: Vec<f64>, pct: f64) -> Option<f64> {
        if values.is_empty() || !(0.0..=1.0).contains(&pct) {
            return None;
        }
        values.sort_by(f64::total_cmp);
        let position = (values.len() - 1) as f64 * pct;
        let lower = position.floor() as usize;
        let upper = position.ceil() as usize;
        Some(values[lower] + (values[upper] - values[lower]) * (position - lower as f64))
    }
    pub fn run() -> Result<(), String> {
        let args = args_from(env::args().skip(1))?;
        let (pdh, missing) = PdhMemory::open()?;
        let cpu_topology = topology();
        // Warm PDH without counting unavailable initial readings as zero.
        let _ = pdh.collect();
        let mut results = BTreeMap::<&'static str, Vec<u64>>::new();
        let mut outside_bracket_errors = BTreeMap::<&'static str, Vec<u64>>::new();
        let mut available_counts = BTreeMap::<&'static str, usize>::new();
        let mut total_bytes = Vec::<u64>::new();
        let mut native_times = Vec::<f64>::new();
        let mut reference_times = Vec::<f64>::new();
        let mut skews = Vec::<f64>::new();
        let mut reported = 0usize;
        println!(
            "{}",
            serde_json::json!({
                "type":"configuration","samples":args.samples,"intervalMs":args.interval_ms,
                "pdhCounters":pdh.active.iter().map(|c|c.name).collect::<Vec<_>>(),
                "unsupportedCounters":missing,
                "requireComplete":args.require_complete,
                "physicalCores":cpu_topology.cores,"cpuSockets":cpu_topology.sockets,
                "numaNodes":cpu_topology.numa_nodes,
                "l1Bytes":cpu_topology.l1_bytes,"l2Bytes":cpu_topology.l2_bytes,
                "l3Bytes":cpu_topology.l3_bytes,
                "source":"Task production GlobalMemoryStatusEx + GetPerformanceInfo",
                "reference":"Independent Windows PDH Memory counters",
                "pairing":"Bracket each native API with an immediately subsequent PDH collection; compare available against physical-memory query and commit/pools against performance-info query.",
                "warning":"Cache metrics are not like-for-like; background memory pressure changes rapidly. No Task Manager GUI parity claim."
            })
        );
        for index in 0..args.samples {
            thread::sleep(Duration::from_millis(args.interval_ms));
            let physical_started = Instant::now();
            let physical = memory_status();
            let physical_ended = Instant::now();
            let available_pdh_started = Instant::now();
            let available_reference = pdh.collect();
            let available_pdh_ended = Instant::now();
            let performance_started = Instant::now();
            let current = counters();
            let performance_ended = Instant::now();
            let counters_pdh_started = Instant::now();
            let counters_reference = pdh.collect();
            let counters_pdh_ended = Instant::now();
            let physical_skew_ms = midpoint(available_pdh_started, available_pdh_ended)
                .duration_since(midpoint(physical_started, physical_ended))
                .as_secs_f64()
                * 1000.0;
            let performance_skew_ms = midpoint(counters_pdh_started, counters_pdh_ended)
                .duration_since(midpoint(performance_started, performance_ended))
                .as_secs_f64()
                * 1000.0;
            let skew_ms = physical_skew_ms.max(performance_skew_ms);
            let wall_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis()
                .min(u64::MAX as u128) as u64;
            let native_duration = physical_ended
                .duration_since(physical_started)
                .as_secs_f64()
                * 1000.0
                + performance_ended
                    .duration_since(performance_started)
                    .as_secs_f64()
                    * 1000.0;
            native_times.push(native_duration);
            reference_times.push(available_reference.duration_ms + counters_reference.duration_ms);
            skews.push(skew_ms);
            let mut fields = serde_json::Map::new();
            for (name, _) in PATHS {
                let native = native_value(name, physical, current);
                let reference = if name == "available" && physical.is_some() {
                    available_reference.values.get(name).copied().flatten()
                } else {
                    counters_reference.values.get(name).copied().flatten()
                };
                let difference = discrepancy(native, reference);
                let bracket_error = if name != "available" && stable_comparison(name) {
                    outside_bracket(
                        native,
                        available_reference.values.get(name).copied().flatten(),
                        counters_reference.values.get(name).copied().flatten(),
                    )
                } else {
                    None
                };
                if stable_comparison(name) {
                    if let Some(diff) = difference {
                        results.entry(name).or_default().push(diff);
                        *available_counts.entry(name).or_default() += 1;
                    }
                    if let Some(diff) = bracket_error {
                        outside_bracket_errors.entry(name).or_default().push(diff);
                    }
                }
                fields.insert(
                    name.to_string(),
                    serde_json::json!({
                        "nativeBytes":native,"referenceBytes":reference,
                        "midpointSkewMs":if name=="available" && physical.is_some() {
                            physical_skew_ms
                        } else {performance_skew_ms},
                        "absoluteDifferenceBytes":if stable_comparison(name){difference}else{None},
                        "outsideBeforeAfterBracketBytes":bracket_error,
                        "comparable":stable_comparison(name),
                    }),
                );
            }
            let total = physical.map(|p| p.total);
            let available = physical.map(|p| p.available);
            let used = physical.map(|p| p.total - p.available);
            if let Some(total) = total {
                total_bytes.push(total);
            }
            if total.is_some() {
                reported += 1;
            }
            println!(
                "{}",
                serde_json::json!({
                    "type":"sample","index":index,"capturedUnixMs":wall_ms,
                    "physicalTotalBytes":total,"physicalAvailableBytes":available,
                    "physicalUsedBytes":used,
                    "physicalUsedPercent":total.zip(used).map(|(total,used)|used as f64*100.0/total as f64),
                    "nativeApiDurationMs":native_duration,
                    "nativeMemoryStatusMs":physical_ended.duration_since(physical_started).as_secs_f64()*1000.0,
                    "nativePerformanceInfoMs":performance_ended.duration_since(performance_started).as_secs_f64()*1000.0,
                    "pdhApiDurationMs":available_reference.duration_ms+counters_reference.duration_ms,
                    "physicalMidpointSkewMs":physical_skew_ms,
                    "performanceMidpointSkewMs":performance_skew_ms,
                    "nativeThreads":current.threads,"nativeHandles":current.handles,
                    "midpointSkewMs":skew_ms,"counters":fields,
                })
            );
        }
        let capacity_changed = total_bytes.windows(2).any(|pair| pair[0] != pair[1]);
        let max_skew_ms = skews.iter().copied().reduce(f64::max).unwrap_or(f64::NAN);
        let strict_pass = complete_reference(
            args.samples,
            reported,
            capacity_changed,
            &available_counts,
            &results,
            max_skew_ms,
        );
        let mut fields = serde_json::Map::new();
        for (name, _) in PATHS {
            let values = results.remove(name).unwrap_or_default();
            let bracketed = outside_bracket_errors.remove(name).unwrap_or_default();
            let count = available_counts.get(name).copied().unwrap_or(0);
            fields.insert(name.to_string(),serde_json::json!({
                "pairedSamples":count,
                "absoluteErrorP50Bytes":quantile(values.iter().map(|v|*v as f64).collect(),0.50),
                "absoluteErrorP95Bytes":quantile(values.iter().map(|v|*v as f64).collect(),0.95),
                "absoluteErrorMaxBytes":values.iter().max().copied(),
                "bracketedSamples":bracketed.len(),
                "outsideBracketP95Bytes":quantile(bracketed.iter().map(|v|*v as f64).collect(),0.95),
                "outsideBracketMaxBytes":bracketed.iter().max().copied(),
                "scored":stable_comparison(name),
            }));
        }
        println!(
            "{}",
            serde_json::json!({
                "type":"summary","totalPhysicalSamples":reported,
                "capacityChanged":capacity_changed,
                "requireComplete":args.require_complete,"completeReferencePass":strict_pass,
                "maxMidpointSkewMs":max_skew_ms,
                "nativeQueryP95Ms":quantile(native_times,0.95),
                "pdhQueryP95Ms":quantile(reference_times,0.95),
                "skewP95Ms":quantile(skews,0.95),
                "counters":fields,
                "limitations":"Native APIs and independent PDH sampled sequentially. Before/after PDH brackets are observational, not a monotonicity proof. Does not compare Microsoft Task Manager GUI or certify release p99."
            })
        );
        if reported == 0 {
            return Err("No valid native physical-memory samples".into());
        }
        if available_counts.values().all(|c| *c == 0) {
            return Err("No comparable native/PDH memory readings".into());
        }
        if args.require_complete && !strict_pass {
            return Err(
                "Incomplete or inconsistent PDH reference in strict certification mode".into(),
            );
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn arguments_are_bounded_and_unknown_flags_fail() {
            assert!(args_from(["--samples".into(), "0".into()]).is_err());
            assert!(args_from(["--interval".into(), "200".into()]).is_err());
            assert!(
                args_from([
                    "--samples".into(),
                    "5".into(),
                    "--interval".into(),
                    "500".into()
                ])
                .is_ok()
            );
            assert!(args_from(["--bad".into(), "1".into()]).is_err());
            assert!(
                args_from(["--require-complete".into()])
                    .unwrap()
                    .require_complete
            );
        }
        #[test]
        fn strict_mode_requires_every_reference_and_static_commit_limit() {
            let mut counts = BTreeMap::new();
            let mut errors = BTreeMap::new();
            for (name, _) in PATHS.iter().filter(|(name, _)| stable_comparison(name)) {
                counts.insert(*name, 3);
                errors.insert(*name, vec![0, 0, 0]);
            }
            assert!(complete_reference(3, 3, false, &counts, &errors, 10.0));
            counts.insert("committed", 2);
            assert!(!complete_reference(3, 3, false, &counts, &errors, 10.0));
            counts.insert("committed", 3);
            errors.insert("commit_limit", vec![0, 4096, 0]);
            assert!(!complete_reference(3, 3, false, &counts, &errors, 10.0));
            errors.insert("commit_limit", vec![0, 0, 0]);
            assert!(!complete_reference(3, 3, true, &counts, &errors, 10.0));
            assert!(!complete_reference(3, 3, false, &counts, &errors, 251.0));
        }
        #[test]
        fn missing_invalid_and_inexact_pdh_bytes_cannot_appear_as_valid_zero() {
            assert_eq!(exact_byte_value(f64::NAN), None);
            assert_eq!(exact_byte_value(-1.0), None);
            assert_eq!(exact_byte_value(1.5), None);
            assert_eq!(exact_byte_value(9_007_199_254_740_992.0), None);
            assert_eq!(exact_byte_value(1_234_567.0), Some(1_234_567));
            assert_eq!(discrepancy(None, Some(20)), None);
            assert_eq!(discrepancy(Some(20), Some(30)), Some(10));
            assert_eq!(outside_bracket(None, Some(10), Some(20)), None);
            assert_eq!(outside_bracket(Some(15), None, Some(20)), None);
            assert_eq!(outside_bracket(Some(15), Some(10), Some(20)), Some(0));
            assert_eq!(outside_bracket(Some(9), Some(10), Some(20)), Some(1));
            assert_eq!(outside_bracket(Some(30), Some(20), Some(10)), Some(10));
        }
        #[test]
        fn non_equivalent_cache_metrics_are_not_scored() {
            assert!(!stable_comparison("cached"));
            for name in [
                "available",
                "committed",
                "commit_limit",
                "paged_pool",
                "nonpaged_pool",
            ] {
                assert!(stable_comparison(name));
            }
        }
        #[test]
        fn quantile_preserves_high_tail() {
            assert_eq!(quantile(Vec::new(), 0.95), None);
            assert!((quantile(vec![0.0, 0.0, 0.0, 10.0], 0.95).unwrap() - 8.5).abs() < 1e-10);
        }
    }
}

#[cfg(windows)]
fn main() {
    if let Err(error) = audit::run() {
        eprintln!("task-system-memory-parity: {error}");
        std::process::exit(1);
    }
}
