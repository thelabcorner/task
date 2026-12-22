//! Opt-in, read-only diagnostic for comparing Task's NT process counters
//! against independently queried Win32 process counters.
//!
//! cargo run --release --bin task-metric-parity -- --pid 1234 --samples 20
//! cargo run --release --bin task-metric-parity -- --name junie --samples 20
//! cargo run --release --bin task-metric-parity -- --self-stress --samples 12
//!
//! The output is JSON Lines. It does NOT assert Task Manager UI equality:
//! Windows Task Manager 23H2 may display Processor Utility, and process
//! application-group membership is not equivalent to executable-name matching.
//!
//! Two cycle-reference models are reported side by side for the same exact
//! (PID, creation FILETIME) target. `midpoint` brackets a scan and uses the
//! midpoint of the two reference reads. `taskmgr-reference` reproduces the
//! version-qualified ``10.0.22621.6133`` formula recovered from
//! `WdcProcessMonitor::Update`: the reference read *after* the current scan
//! minus the reference read *before* the previous scan. Neither model is a
//! per-PID Processor Utility substitute, and no UI parity is claimed.
#![allow(clippy::cast_precision_loss)]

#[cfg(not(windows))]
fn main() {
    eprintln!("This audit requires Windows");
}

#[cfg(windows)]
mod windows_audit {
    use std::{
        collections::HashMap,
        env,
        ffi::c_void,
        mem::size_of,
        sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        },
        thread,
        time::{Duration, Instant, SystemTime, UNIX_EPOCH},
    };
    use task_lib::native_cycle;
    use task_lib::native_process_list::{NativeEntry, NativeScanner};
    use windows_sys::Win32::System::Performance::{
        PDH_FMT_COUNTERVALUE, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY, PdhAddEnglishCounterW,
        PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterValue, PdhOpenQueryW,
    };
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE},
        System::Threading::{
            GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ,
        },
    };

    #[repr(C)]
    #[derive(Default)]
    struct MemoryEx2 {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_nonpaged_pool_usage: usize,
        quota_nonpaged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
        private_usage: usize,
        private_working_set_size: usize,
        shared_commit_usage: u64,
    }
    #[link(name = "psapi")]
    unsafe extern "system" {
        fn GetProcessMemoryInfo(handle: HANDLE, info: *mut c_void, size: u32) -> i32;
    }
    // QueryProcessCycleTime is documented in realtimeapiset.h; currently
    // absent from the enabled windows-sys Threading module.
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn QueryProcessCycleTime(handle: HANDLE, cycles: *mut u64) -> i32;
    }

    fn ticks(t: FILETIME) -> u64 {
        (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime)
    }
    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CloseHandle(self.0) };
            }
        }
    }
    struct Target {
        pid: u32,
        creation: u64,
        name: String,
        handle: Option<Handle>,
        previous_native: u64,
        previous_win32: Option<u64>,
        previous_native_cycles: u64,
        previous_win32_cycles: Option<u64>,
        pdh: Option<ProcessPdhQuery>,
    }

    // Windows Process V2 has stable name:PID counter instances, unlike the
    // ambiguous Process(name#N) counterset. This is an opt-in single-handle
    // diagnostic, not an extra production sampler collector.
    struct ProcessPdhQuery {
        query: PDH_HQUERY,
        cpu: PDH_HCOUNTER,
        private_working_set: PDH_HCOUNTER,
    }
    fn process_v2_counter_path(name: &str, pid: u32, counter: &str) -> Option<String> {
        let stem = if name.to_ascii_lowercase().ends_with(".exe") {
            &name[..name.len() - 4]
        } else {
            name
        };
        if pid <= 4
            || stem.is_empty()
            || stem.len() > 260
            || stem
                .chars()
                .any(|c| matches!(c, '(' | ')' | '#' | '\\' | '*'))
        {
            return None;
        }
        Some(format!(r"\Process V2({stem}:{pid})\{counter}"))
    }
    impl ProcessPdhQuery {
        fn new(name: &str, pid: u32) -> Result<Self, String> {
            use std::ptr::{null, null_mut};
            let mut query = null_mut();
            let status = unsafe { PdhOpenQueryW(null(), 0, &mut query) };
            if status != 0 {
                return Err(format!("PDH open error 0x{status:08X}"));
            }
            let mut instance = Self {
                query,
                cpu: null_mut(),
                private_working_set: null_mut(),
            };
            for (counter, destination) in [
                ("% Processor Time", &mut instance.cpu),
                ("Working Set - Private", &mut instance.private_working_set),
            ] {
                let path = process_v2_counter_path(name, pid, counter)
                    .ok_or("Process name cannot be safely represented as a PDH instance")?;
                let path = path
                    .encode_utf16()
                    .chain(std::iter::once(0))
                    .collect::<Vec<_>>();
                let status =
                    unsafe { PdhAddEnglishCounterW(instance.query, path.as_ptr(), 0, destination) };
                if status != 0 {
                    return Err(format!("Process V2 PDH counter 0x{status:08X}"));
                }
            }
            Ok(instance)
        }
        fn read_value(&self, counter: PDH_HCOUNTER) -> Option<f64> {
            let mut value = PDH_FMT_COUNTERVALUE::default();
            let status = unsafe {
                PdhGetFormattedCounterValue(
                    counter,
                    PDH_FMT_DOUBLE | 0x8000,
                    std::ptr::null_mut(),
                    &mut value,
                )
            };
            if status != 0 || value.CStatus > 1 {
                return None;
            }
            let number = unsafe { value.Anonymous.doubleValue };
            number.is_finite().then_some(number)
        }
        fn collect(&self, logical_cpus: usize) -> (Option<f64>, Option<u64>) {
            if unsafe { PdhCollectQueryData(self.query) } != 0 {
                return (None, None);
            }
            let cpu = self.read_value(self.cpu).and_then(|v| {
                (v >= 0.0 && v <= logical_cpus as f64 * 110.0).then_some(v / logical_cpus as f64)
            });
            let private = self.read_value(self.private_working_set).and_then(|v| {
                ((0.0..=9_007_199_254_740_991.0).contains(&v) && v.fract() == 0.0)
                    .then_some(v as u64)
            });
            (cpu, private)
        }
    }
    impl Drop for ProcessPdhQuery {
        fn drop(&mut self) {
            unsafe { PdhCloseQuery(self.query) };
        }
    }
    fn win32_times(handle: HANDLE) -> Option<(u64, u64)> {
        let mut created = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let mut exit = created;
        let mut kernel = created;
        let mut user = created;
        let ok =
            unsafe { GetProcessTimes(handle, &mut created, &mut exit, &mut kernel, &mut user) };
        (ok != 0).then(|| (ticks(created), ticks(kernel).saturating_add(ticks(user))))
    }
    fn win32_cycles(handle: HANDLE) -> Option<u64> {
        let mut cycles = 0u64;
        (unsafe { QueryProcessCycleTime(handle, &mut cycles) } != 0).then_some(cycles)
    }
    fn win32_memory(handle: HANDLE) -> Option<(u64, u64)> {
        let mut info = MemoryEx2 {
            cb: size_of::<MemoryEx2>() as u32,
            ..Default::default()
        };
        let ok = unsafe { GetProcessMemoryInfo(handle, (&raw mut info).cast(), info.cb) };
        (ok != 0).then_some((
            info.private_working_set_size as u64,
            info.working_set_size as u64,
        ))
    }
    fn midpoint(start: Instant, end: Instant) -> Instant {
        start + end.duration_since(start) / 2
    }
    /// Version-qualified reference interval from Taskmgr 10.0.22621.6133
    /// `WdcProcessMonitor::Update` (0x140029810): the thread cycle reference
    /// read *after* this process query minus the reference read *before* the
    /// previous process query. This differs from the midpoint approximation,
    /// and it is a cycle denominator, never a per-PID Utility value.
    fn taskmgr_reference_delta(
        post_query: Option<u64>,
        previous_pre_query: Option<u64>,
    ) -> Option<u64> {
        post_query?
            .checked_sub(previous_pre_query?)
            .filter(|delta| *delta != 0)
    }
    /// Type-7 interpolated quantile: small-sample p95 includes tail influence.
    fn quantile(sorted: &[f64], fraction: f64) -> Option<f64> {
        if sorted.is_empty() || !(0.0..=1.0).contains(&fraction) {
            return None;
        }
        let position = (sorted.len() - 1) as f64 * fraction;
        let lo = position.floor() as usize;
        let hi = position.ceil() as usize;
        Some(sorted[lo] + (sorted[hi] - sorted[lo]) * (position - lo as f64))
    }

    struct LoadGuard {
        stop: Arc<AtomicBool>,
        worker: Option<thread::JoinHandle<u64>>,
    }
    impl Drop for LoadGuard {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            if let Some(worker) = self.worker.take() {
                let _ = worker.join();
            }
        }
    }

    fn pct(delta: u64, elapsed: Duration, cores: usize) -> f64 {
        if elapsed.is_zero() {
            return 0.0;
        }
        delta as f64 * 100.0 / (elapsed.as_secs_f64() * 10_000_000.0 * cores.max(1) as f64)
    }
    fn cumulative_delta(now: u64, previous: u64) -> Option<u64> {
        // A reset/wrapped counter is missing evidence, not "0% CPU".
        now.checked_sub(previous)
    }
    struct ParityArgs {
        pid: Option<u32>,
        name: Option<String>,
        samples: usize,
        interval_ms: u64,
        self_stress: bool,
        pdh_v2: bool,
    }
    fn args() -> Result<ParityArgs, String> {
        let mut pid = None;
        let mut name = None;
        let mut samples = 20usize;
        let mut interval_ms = 900u64;
        let mut self_stress = false;
        let mut pdh_v2 = false;
        let mut iterator = env::args().skip(1);
        while let Some(flag) = iterator.next() {
            if flag == "--self-stress" {
                self_stress = true;
                continue;
            }
            if flag == "--pdh-v2" {
                pdh_v2 = true;
                continue;
            }
            let value = iterator
                .next()
                .ok_or_else(|| format!("Missing value for {flag}"))?;
            match flag.as_str() {
                "--pid" => pid = Some(value.parse().map_err(|_| "Invalid PID")?),
                "--name" => name = Some(value),
                "--samples" => {
                    samples = value
                        .parse::<usize>()
                        .map_err(|_| "Invalid samples")?
                        .clamp(3, 120)
                }
                "--interval" => {
                    interval_ms = value
                        .parse::<u64>()
                        .map_err(|_| "Invalid interval")?
                        .clamp(200, 5000)
                }
                _ => return Err(format!("Unknown argument: {flag}")),
            }
        }
        if self_stress {
            if pid.is_some() || name.is_some() {
                return Err("--self-stress cannot be combined with --pid/--name".into());
            }
            pid = Some(std::process::id());
        }
        if pid.is_none() && name.is_none() {
            return Err("Specify --pid, --name or --self-stress".into());
        }
        if pid.is_some() && name.is_some() {
            return Err("Choose --pid OR --name".into());
        }
        Ok(ParityArgs {
            pid,
            name,
            samples,
            interval_ms,
            self_stress,
            pdh_v2,
        })
    }
    pub fn run() -> Result<(), String> {
        let ParityArgs {
            pid,
            name,
            samples,
            interval_ms,
            self_stress,
            pdh_v2,
        } = args()?;
        let mut scanner = NativeScanner::default();
        let initial = scanner.snapshot()?;
        let logical_cpus = sysinfo::System::new_with_specifics(
            sysinfo::RefreshKind::nothing().with_cpu(sysinfo::CpuRefreshKind::everything()),
        )
        .cpus()
        .len()
        .max(1);
        let mut targets = Vec::new();
        for entry in &initial {
            if pid.is_some_and(|id| entry.pid != id)
                || name.as_ref().is_some_and(|needle| {
                    !entry.name.eq_ignore_ascii_case(needle)
                        && !entry.name.eq_ignore_ascii_case(&format!("{needle}.exe"))
                })
            {
                continue;
            }
            let raw = unsafe {
                OpenProcess(
                    PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ,
                    0,
                    entry.pid,
                )
            };
            let handle = (!raw.is_null()).then_some(Handle(raw));
            let reference = handle
                .as_ref()
                .and_then(|h| win32_times(h.0))
                .filter(|(created, _)| *created == entry.creation_ticks)
                .map(|(_, cpu)| cpu);
            let reference_cycles = handle.as_ref().and_then(|h| win32_cycles(h.0));
            targets.push(Target {
                pid: entry.pid,
                creation: entry.creation_ticks,
                name: entry.name.clone(),
                handle,
                previous_native: entry.cpu_time_100ns,
                previous_win32: reference,
                previous_native_cycles: entry.cpu_cycles,
                previous_win32_cycles: reference_cycles,
                pdh: pdh_v2
                    .then(|| ProcessPdhQuery::new(&entry.name, entry.pid).ok())
                    .flatten(),
            });
        }
        if targets.is_empty() {
            return Err("No matching process in initial NT snapshot".into());
        }
        println!(
            "{}",
            serde_json::json!({
                "type":"configuration", "targetPid":pid, "targetName":name,
                "samples":samples, "intervalMs":interval_ms, "captureIntervalMs":interval_ms,
                "logicalCpus":logical_cpus, "selfStress":self_stress,
                "pdhProcessV2Requested":pdh_v2,
                "pdhProcessV2AvailablePids":targets.iter().filter(|t|t.pdh.is_some()).map(|t|t.pid).collect::<Vec<_>>(),
                "selectedPids":targets.iter().map(|t| t.pid).collect::<Vec<_>>(),
                "selectedIdentities":targets.iter().map(|t| serde_json::json!({
                    "pid":t.pid,"creationTicks":t.creation,"name":t.name
                })).collect::<Vec<_>>(),
                "definition":"CPU% = 100 * delta(100ns process user+kernel time) / (elapsed wall seconds * 1e7 * logical CPUs)",
                "cycleReferenceModel":"taskmgr-10.0.22621.6133-post-query-minus-previous-pre-query",
                "cycleReferenceComparison":"midpoint and taskmgr-reference deltas are reported side by side for the same exact (PID, creationTicks) target; neither is a per-PID Processor Utility value",
                "qualification":"Targets are pinned by PID plus exact 64-bit creation FILETIME. Nominal capture interval is the requested sleep; elapsedMs is the measured wall interval between scan midpoints. Cycle seconds are normalized by the version-qualified reference model, not by a fixed clock or frequency.",
                "warning":"Win32 references and NT samples are slightly asynchronous. Name matches are NOT Task Manager application groups. Do not infer per-PID Utility or claim GUI parity from this output."
            })
        );
        // Opt-in, single busy worker. Approximately 1 logical CPU worth of
        // work, bounded by samples × interval; leaves the rest of the machine alone.
        let stop = Arc::new(AtomicBool::new(false));
        let burner = if self_stress {
            let flag = Arc::clone(&stop);
            Some(thread::spawn(move || {
                let mut value: u64 = 1;
                while !flag.load(Ordering::Relaxed) {
                    for _ in 0..8192 {
                        value = std::hint::black_box(
                            value.wrapping_mul(6364136223846793005).wrapping_add(1),
                        );
                    }
                }
                value
            }))
        } else {
            None
        };
        // A failed NT query must not leave a detached busy worker spinning.
        let _load_guard = LoadGuard {
            stop,
            worker: burner,
        };
        // Target discovery, handle resolution, and stress startup occur after
        // the first snapshot; discard those counters and re-baseline all
        // target identities against fresh NT and Win32 readings together.
        let baseline_ref_start = native_cycle::reference_cycles();
        let baseline_started = Instant::now();
        let baseline_rows = scanner.snapshot()?;
        let baseline_ref_end = native_cycle::reference_cycles();
        let mut baseline_reference = native_cycle::midpoint(baseline_ref_start, baseline_ref_end);
        // Taskmgr's previous pre-query reference for the first measured scan.
        let mut previous_pre_query_reference = baseline_ref_start;
        let mut baseline_time = midpoint(baseline_started, Instant::now());
        let baseline_by_pid: HashMap<u32, &NativeEntry> =
            baseline_rows.iter().map(|row| (row.pid, row)).collect();
        for target in &mut targets {
            let row = baseline_by_pid
                .get(&target.pid)
                .filter(|row| row.creation_ticks == target.creation)
                .ok_or_else(|| format!("PID {} exited/reused before baseline", target.pid))?;
            target.previous_native = row.cpu_time_100ns;
            target.previous_native_cycles = row.cpu_cycles;
            target.previous_win32_cycles = target.handle.as_ref().and_then(|h| win32_cycles(h.0));
            target.previous_win32 = target
                .handle
                .as_ref()
                .and_then(|handle| win32_times(handle.0))
                .filter(|(created, _)| *created == target.creation)
                .map(|(_, cpu)| cpu);
            if let Some(pdh) = &target.pdh {
                let _ = pdh.collect(logical_cpus);
            }
        }
        let mut errors = Vec::new();
        let mut cycle_errors = Vec::new();
        let mut taskmgr_cycle_errors = Vec::new();
        let mut pdh_cpu_errors = Vec::new();
        let mut pdh_memory_errors = Vec::new();
        let mut max_query_ms: f64 = 0.0;
        for index in 0..samples {
            thread::sleep(Duration::from_millis(interval_ms));
            let sample_ref_start = native_cycle::reference_cycles();
            let began = Instant::now();
            let rows = scanner.snapshot()?;
            let ended = Instant::now();
            let sample_ref_end = native_cycle::reference_cycles();
            let current_reference = native_cycle::midpoint(sample_ref_start, sample_ref_end);
            let cycle_reference_delta = current_reference
                .zip(baseline_reference)
                .and_then(|(now, previous)| now.checked_sub(previous))
                .filter(|delta| *delta != 0);
            // Exact Taskmgr 10.0.22621.6133 denominator: post-query reference
            // minus the previous scan's pre-query reference.
            let taskmgr_cycle_reference_delta =
                taskmgr_reference_delta(sample_ref_end, previous_pre_query_reference);
            let next_time = midpoint(began, ended);
            // Same approximation as Task's native process sampler. Enables
            // approximate (not synchronized) comparisons to independent PDH.
            let sampled_unix_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64
                - (ended.duration_since(began).as_millis() as u64 / 2);
            let elapsed = next_time.duration_since(baseline_time);
            let query_ms = ended.duration_since(began).as_secs_f64() * 1000.0;
            max_query_ms = max_query_ms.max(query_ms);
            let lookup: HashMap<u32, &NativeEntry> =
                rows.iter().map(|row| (row.pid, row)).collect();
            let mut valid = 0;
            for target in &mut targets {
                let Some(row) = lookup
                    .get(&target.pid)
                    .filter(|row| row.creation_ticks == target.creation)
                else {
                    println!(
                        "{}",
                        serde_json::json!({"type":"missing", "index":index, "pid":target.pid})
                    );
                    continue;
                };
                let native_cpu_delta = cumulative_delta(row.cpu_time_100ns, target.previous_native);
                let native_cpu = native_cpu_delta.map(|delta| pct(delta, elapsed, logical_cpus));
                let reference = target
                    .handle
                    .as_ref()
                    .and_then(|handle| win32_times(handle.0))
                    .filter(|(creation, _)| *creation == target.creation)
                    .map(|(_, cpu)| cpu);
                let reference_cpu = reference
                    .zip(target.previous_win32)
                    .and_then(|(now, previous)| cumulative_delta(now, previous))
                    .map(|delta| pct(delta, elapsed, logical_cpus));
                let cycles = target.handle.as_ref().and_then(|h| win32_cycles(h.0));
                let native_cycle_delta =
                    cumulative_delta(row.cpu_cycles, target.previous_native_cycles);
                let native_cycle_percent = native_cycle::percent(
                    row.cpu_cycles,
                    Some(target.previous_native_cycles),
                    cycle_reference_delta,
                    logical_cpus,
                );
                let win32_cycle_delta = cycles
                    .zip(target.previous_win32_cycles)
                    .and_then(|(now, prior)| cumulative_delta(now, prior));
                let (win32_cycle_percent, win32_cycle_percent_taskmgr) =
                    match cycles.zip(target.previous_win32_cycles) {
                        Some((now, prior)) => (
                            native_cycle::percent(
                                now,
                                Some(prior),
                                cycle_reference_delta,
                                logical_cpus,
                            ),
                            native_cycle::percent(
                                now,
                                Some(prior),
                                taskmgr_cycle_reference_delta,
                                logical_cpus,
                            ),
                        ),
                        None => (None, None),
                    };
                let native_cycle_percent_taskmgr = native_cycle::percent(
                    row.cpu_cycles,
                    Some(target.previous_native_cycles),
                    taskmgr_cycle_reference_delta,
                    logical_cpus,
                );
                let cycle_error = native_cycle_percent
                    .zip(win32_cycle_percent)
                    .map(|(native, win32)| (f64::from(native) - f64::from(win32)).abs());
                if let Some(error) = cycle_error {
                    cycle_errors.push(error);
                }
                let cycle_error_taskmgr = native_cycle_percent_taskmgr
                    .zip(win32_cycle_percent_taskmgr)
                    .map(|(native, win32)| (f64::from(native) - f64::from(win32)).abs());
                if let Some(error) = cycle_error_taskmgr {
                    taskmgr_cycle_errors.push(error);
                }
                let memory = target.handle.as_ref().and_then(|h| win32_memory(h.0));
                let cpu_error = native_cpu
                    .zip(reference_cpu)
                    .map(|(nt, ref_cpu)| (ref_cpu - nt).abs());
                if let Some(error) = cpu_error {
                    errors.push(error);
                }
                let (pdh_cpu, pdh_memory) = target
                    .pdh
                    .as_ref()
                    .map(|pdh| pdh.collect(logical_cpus))
                    .unwrap_or((None, None));
                let pdh_cpu_error = native_cpu.zip(pdh_cpu).map(|(nt, cpu)| (nt - cpu).abs());
                let pdh_memory_error =
                    pdh_memory.map(|memory| row.private_working_set.abs_diff(memory));
                if let Some(error) = pdh_cpu_error {
                    pdh_cpu_errors.push(error);
                }
                if let Some(error) = pdh_memory_error {
                    pdh_memory_errors.push(error);
                }
                println!(
                    "{}",
                    serde_json::json!({
                        "type":"sample", "index":index, "pid":target.pid,
                        "creationTicks":target.creation, "name":target.name,
                        "nominalIntervalMs":interval_ms,
                        "elapsedMs":elapsed.as_secs_f64()*1000.0, "ntQueryMs":query_ms,
                        "ntSampleUnixMs":sampled_unix_ms,
                        "ntCpuPercent":native_cpu, "win32CpuPercent":reference_cpu,
                        "ntCycleDelta":native_cycle_delta, "win32CycleDelta":win32_cycle_delta,
                        "cycleReferenceModel":"taskmgr-10.0.22621.6133-post-query-minus-previous-pre-query",
                        "ntCyclePercent":native_cycle_percent, "win32CyclePercent":win32_cycle_percent,
                        "cycleReferenceDelta":cycle_reference_delta,
                        "cycleReferenceDeltaMidpoint":cycle_reference_delta,
                        "cycleReferenceDeltaTaskmgr":taskmgr_cycle_reference_delta,
                        "ntCyclePercentMidpoint":native_cycle_percent,
                        "win32CyclePercentMidpoint":win32_cycle_percent,
                        "ntCyclePercentTaskmgrReference":native_cycle_percent_taskmgr,
                        "win32CyclePercentTaskmgrReference":win32_cycle_percent_taskmgr,
                        "cycleAbsoluteDifferencePoints":cycle_error,
                        "cycleAbsoluteDifferenceMidpointPoints":cycle_error,
                        "cycleAbsoluteDifferenceTaskmgrReferencePoints":cycle_error_taskmgr,
                        "ntCycleRateHz":native_cycle_delta.map(|delta|delta as f64 / elapsed.as_secs_f64()),
                        "ntCyclesPerCpuTimeSecond":native_cycle_delta.zip(native_cpu_delta)
                            .and_then(|(cycles,ticks)|(ticks>0).then_some(
                                cycles as f64 * 10_000_000.0/ticks as f64)),
                        "cpuAbsoluteDifferencePoints":cpu_error,
                        "processV2CpuTimePercent":pdh_cpu,
                        "processV2CpuAbsoluteDifferencePoints":pdh_cpu_error,
                        "processV2PrivateWorkingSetBytes":pdh_memory,
                        "processV2PrivateMemoryAbsoluteDifferenceBytes":pdh_memory_error,
                        "ntPrivateWorkingSetBytes":row.private_working_set,
                        "win32PrivateWorkingSetBytes":memory.map(|m|m.0),
                        "ntTotalWorkingSetBytes":row.working_set,
                        "win32TotalWorkingSetBytes":memory.map(|m|m.1),
                    })
                );
                target.previous_native = row.cpu_time_100ns;
                target.previous_win32 = reference;
                target.previous_native_cycles = row.cpu_cycles;
                target.previous_win32_cycles = cycles;
                valid += 1;
            }
            baseline_time = next_time;
            baseline_reference = current_reference;
            previous_pre_query_reference = sample_ref_start;
            if valid == 0 {
                break;
            }
        }
        errors.sort_by(f64::total_cmp);
        cycle_errors.sort_by(f64::total_cmp);
        taskmgr_cycle_errors.sort_by(f64::total_cmp);
        pdh_cpu_errors.sort_by(f64::total_cmp);
        pdh_memory_errors.sort_unstable();
        let percentile = |fraction: f64| quantile(&errors, fraction);
        println!(
            "{}",
            serde_json::json!({
                "type":"summary","pairedSamples":errors.len(),
                "cpuAbsoluteDifferenceP50Points":percentile(0.50),
                "cpuAbsoluteDifferenceP95Points":percentile(0.95),
                "cpuAbsoluteDifferenceMaxPoints":errors.last().copied(),
                "pairedCycleSamples":cycle_errors.len(),
                "cycleAbsoluteDifferenceP50Points":quantile(&cycle_errors, 0.50),
                "cycleAbsoluteDifferenceP95Points":quantile(&cycle_errors, 0.95),
                "cycleAbsoluteDifferenceMaxPoints":cycle_errors.last().copied(),
                "pairedTaskmgrCycleSamples":taskmgr_cycle_errors.len(),
                "cycleAbsoluteDifferenceTaskmgrReferenceP50Points":quantile(&taskmgr_cycle_errors, 0.50),
                "cycleAbsoluteDifferenceTaskmgrReferenceP95Points":quantile(&taskmgr_cycle_errors, 0.95),
                "cycleAbsoluteDifferenceTaskmgrReferenceMaxPoints":taskmgr_cycle_errors.last().copied(),
                "pairedProcessV2CpuSamples":pdh_cpu_errors.len(),
                "processV2CpuAbsoluteDifferenceP50Points":quantile(&pdh_cpu_errors,0.50),
                "processV2CpuAbsoluteDifferenceP95Points":quantile(&pdh_cpu_errors,0.95),
                "pairedProcessV2MemorySamples":pdh_memory_errors.len(),
                "processV2PrivateMemoryAbsoluteDifferenceMaxBytes":pdh_memory_errors.last().copied(),
                "quantileMethod":"type-7-linear-interpolation",
                "cycleReferenceModel":"taskmgr-10.0.22621.6133-post-query-minus-previous-pre-query",
                "maxNtQueryMs":max_query_ms,
                "limitation":"Optional Process V2 readings are sequential, not atomic with NT/Win32. The midpoint and taskmgr-reference cycle models are both self-referential API comparisons, not Windows Task Manager GUI/app-group parity, and neither is a per-PID Utility measurement."
            })
        );
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::{cumulative_delta, process_v2_counter_path, quantile, taskmgr_reference_delta};
        #[test]
        fn counter_regression_is_unavailable_and_not_a_fabricated_zero() {
            assert_eq!(cumulative_delta(10, 10), Some(0));
            assert_eq!(cumulative_delta(12, 10), Some(2));
            assert_eq!(cumulative_delta(9, 10), None);
        }
        #[test]
        fn taskmgr_reference_delta_uses_previous_pre_query_not_a_midpoint() {
            // previous pre=100, previous post=160 => midpoint 130.
            // current pre=220, current post=300 => midpoint 260.
            // midpoint delta = 130, Taskmgr delta = 300 - 100 = 200.
            let previous_midpoint = 100 + (160 - 100) / 2;
            let current_midpoint = 220 + (300 - 220) / 2;
            assert_eq!(current_midpoint - previous_midpoint, 130);
            assert_eq!(
                taskmgr_reference_delta(Some(300), Some(100)),
                Some(200),
                "Taskmgr uses post-query minus the previous pre-query, not midpoint subtraction"
            );
            // A regressed, zero-length, or absent reference is unmeasured.
            assert_eq!(taskmgr_reference_delta(Some(100), Some(100)), None);
            assert_eq!(taskmgr_reference_delta(Some(99), Some(100)), None);
            assert_eq!(taskmgr_reference_delta(None, Some(100)), None);
            assert_eq!(taskmgr_reference_delta(Some(300), None), None);
        }
        #[test]
        fn process_v2_name_is_pid_scoped_and_refuses_ambiguous_instances() {
            assert_eq!(
                process_v2_counter_path("task.exe", 123, "% Processor Time").as_deref(),
                Some(r"\Process V2(task:123)\% Processor Time")
            );
            assert_eq!(
                process_v2_counter_path("TASK.EXE", 123, "Working Set - Private").as_deref(),
                Some(r"\Process V2(TASK:123)\Working Set - Private")
            );
            assert!(process_v2_counter_path("task.exe", 4, "% Processor Time").is_none());
            assert!(
                process_v2_counter_path("suspicious(name).exe", 123, "% Processor Time").is_none()
            );
            assert!(process_v2_counter_path("name#2.exe", 123, "% Processor Time").is_none());
            assert!(process_v2_counter_path("path\\name.exe", 123, "% Processor Time").is_none());
            assert!(process_v2_counter_path("", 123, "% Processor Time").is_none());
        }
        #[test]
        fn small_sample_p95_includes_the_largest_observation() {
            let mut observed = vec![0.0; 11];
            observed.push(1.0);
            assert_eq!(quantile(&observed, 0.50), Some(0.0));
            assert!((quantile(&observed, 0.95).unwrap() - 0.45).abs() < 1e-12);
            assert_eq!(quantile(&observed, 1.0), Some(1.0));
            assert_eq!(quantile(&[], 0.95), None);
            assert_eq!(quantile(&observed, f64::NAN), None);
        }
    }
}
#[cfg(windows)]
fn main() {
    if let Err(error) = windows_audit::run() {
        eprintln!("task-metric-parity: {error}");
        std::process::exit(1);
    }
}
