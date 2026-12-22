//! Read-only native Windows process enumeration shared by the Task sampler
//! and the independent no-WebView rescue executable.
//!
//! The x64 SYSTEM_PROCESS_INFORMATION ABI is version-sensitive. One bounded
//! NtQuerySystemInformation call (or bounded growth/retry on first invocation)
//! gathers names, PIDs, CPU and I/O counters, memory and thread counts.
//! Continuous samplers reuse their query buffer; one-shot callers may use
//! snapshot(). Callers retain their portable fallback when NT fails.
#[derive(Clone)]
pub struct NativeEntry {
    pub pid: u32,
    pub parent_pid: u32,
    pub name: String,
    pub working_set: u64,
    /// Resident pages private to the process. Matches the default Memory
    /// column on Windows Task Manager's Processes tab (unlike working_set).
    pub private_working_set: u64,
    pub thread_count: u32,
    pub handle_count: u32,
    pub base_priority: i32,
    pub session_id: u32,
    pub page_faults: u32,
    pub peak_working_set: u64,
    pub peak_virtual_memory: u64,
    /// Kernel-reported process creation FILETIME (100 ns units since 1601).
    pub creation_ticks: u64,
    /// Accumulated CPU time in 100 ns units; excludes other processes.
    pub cpu_time_100ns: u64,
    /// Kernel-reported cumulative process thread cycles (separate from CPU
    /// time). Diagnostic only: cycles are NOT a validated CPU Utility %.
    pub cpu_cycles: u64,
    /// Cumulative process I/O transfer bytes (not necessarily physical disk).
    pub read_bytes_total: u64,
    pub written_bytes_total: u64,
    pub virtual_memory: u64,
}

#[cfg(all(windows, target_pointer_width = "64"))]
mod windows {
    use super::NativeEntry;
    use std::{
        ffi::c_void,
        mem::{align_of, size_of},
        time::Instant,
    };

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct UnicodeString {
        length: u16,
        capacity: u16,
        buffer: *const u16,
    }
    #[repr(C)]
    struct ProcessHeader {
        next_offset: u32,
        threads: u32,
        private_working_set: i64,
        hard_fault_count: u32,
        thread_high_watermark: u32,
        cycle_time: u64,
        creation_time: i64,
        user_time: i64,
        kernel_time: i64,
        name: UnicodeString,
        base_priority: i32,
        _pad: u32,
        pid: usize,
        parent: usize,
        handles: u32,
        session: u32,
        _reserved3: usize,
        peak_virtual: usize,
        virtual_size: usize,
        page_faults: u32,
        _pad2: u32,
        peak_working_set: usize,
        working_set: usize,
        quotas: [usize; 4],
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
        private_page_count: usize,
        read_operations: i64,
        write_operations: i64,
        other_operations: i64,
        read_transfer: i64,
        write_transfer: i64,
        other_transfer: i64,
    }
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtQuerySystemInformation(
            information_class: u32,
            buffer: *mut c_void,
            length: u32,
            result_length: *mut u32,
        ) -> i32;
    }
    const SYSTEM_PROCESS_INFORMATION: u32 = 5;
    const INFO_LENGTH_MISMATCH: u32 = 0xC0000004;
    const INITIAL_CAPACITY: usize = 256 * 1024;
    const MAX_CAPACITY: usize = 32 * 1024 * 1024;
    const MAX_PROCESSES: usize = 131_072;
    /// Do not bother shrinking at or below this size: the buffer is small enough
    /// that reuse is always worth more than the few hundred KiB it would return.
    const SHRINK_FLOOR: usize = 1024 * 1024;
    /// A sample must need less than 1/SHRINK_RATIO of the current capacity before
    /// shrinking is considered, so an ordinarily large table is never resized.
    const SHRINK_RATIO: usize = 4;
    /// Consecutive small samples required before releasing memory. A one-off lull
    /// in a normally large process table must not force re-growth on the next tick.
    const SHRINK_STREAK_LIMIT: u8 = 3;

    fn bounded_name(value: UnicodeString, memory: &[u64]) -> Result<String, String> {
        if value.length == 0 {
            return Ok(String::new());
        }
        if !value.length.is_multiple_of(2)
            || value.length as usize > 2048
            || value.length > value.capacity
            || value.buffer.is_null()
        {
            return Err("Invalid native process image name length".into());
        }
        let start = memory.as_ptr() as usize;
        let end = start
            .checked_add(memory.len() * 8)
            .ok_or("Invalid native snapshot range")?;
        let pointer = value.buffer as usize;
        if pointer < start
            || pointer
                .checked_add(value.length as usize)
                .is_none_or(|v| v > end)
            || !pointer.is_multiple_of(align_of::<u16>())
        {
            return Err("Native process name pointer outside snapshot".into());
        }
        let chars = unsafe { std::slice::from_raw_parts(value.buffer, value.length as usize / 2) };
        Ok(String::from_utf16_lossy(chars))
    }

    fn parse_snapshot_with_names(
        buffer: &[u64],
        size: usize,
        needs_name: impl Fn(u32, u64) -> bool,
    ) -> Result<Vec<NativeEntry>, String> {
        if size > buffer.len() * 8 || size < size_of::<ProcessHeader>() {
            return Err("Invalid native process snapshot length".into());
        }
        let mut rows = Vec::with_capacity(512);
        let mut offset = 0usize;
        loop {
            if rows.len() >= MAX_PROCESSES {
                return Err("Native process snapshot exceeded limit".into());
            }
            if !offset.is_multiple_of(align_of::<ProcessHeader>())
                || offset
                    .checked_add(size_of::<ProcessHeader>())
                    .is_none_or(|n| n > size)
            {
                return Err("Malformed native process entry offset".into());
            }
            let header = unsafe {
                &*(buffer
                    .as_ptr()
                    .cast::<u8>()
                    .add(offset)
                    .cast::<ProcessHeader>())
            };
            let pid = u32::try_from(header.pid).map_err(|_| "Invalid native PID")?;
            let creation_ticks = u64::try_from(header.creation_time).unwrap_or(0);
            // Cached process identities do not need another UTF-16 conversion
            // and heap allocation on every refresh.
            let decode_name = needs_name(pid, creation_ticks);
            let name = if decode_name {
                bounded_name(header.name, buffer)?
            } else {
                String::new()
            };
            rows.push(NativeEntry {
                pid,
                parent_pid: u32::try_from(header.parent).unwrap_or(0),
                name: if decode_name && name.is_empty() {
                    "<system>".into()
                } else {
                    name
                },
                working_set: header.working_set as u64,
                private_working_set: u64::try_from(header.private_working_set)
                    .unwrap_or(0)
                    .min(header.working_set as u64),
                thread_count: header.threads,
                handle_count: header.handles,
                base_priority: header.base_priority,
                session_id: header.session,
                page_faults: header.page_faults,
                peak_working_set: header.peak_working_set as u64,
                peak_virtual_memory: header.peak_virtual as u64,
                creation_ticks,
                cpu_time_100ns: u64::try_from(header.user_time)
                    .unwrap_or(0)
                    .saturating_add(u64::try_from(header.kernel_time).unwrap_or(0)),
                cpu_cycles: header.cycle_time,
                read_bytes_total: u64::try_from(header.read_transfer).unwrap_or(0),
                written_bytes_total: u64::try_from(header.write_transfer).unwrap_or(0),
                virtual_memory: header.virtual_size as u64,
            });
            if header.next_offset == 0 {
                return Ok(rows);
            }
            let next = header.next_offset as usize;
            if next < size_of::<ProcessHeader>() {
                return Err("Invalid process entry stride".into());
            }
            offset = offset
                .checked_add(next)
                .ok_or("Native process offset overflow")?;
        }
    }

    /// Reuses the NT query buffer across samples. The kernel requires a
    /// caller-owned buffer and may need multiple round trips to discover the
    /// actual size; starting at 256 KiB on every 900-ms tick forces needless
    /// STATUS_INFO_LENGTH_MISMATCH queries on machines with many threads.
    ///
    /// Own this scanner on one sampling thread, not a global mutex: the
    /// independent rescue enumerator and UI diagnostics remain unaffected.
    #[derive(Default)]
    pub struct NativeScanner {
        buffer: Vec<u64>,
        /// Consecutive samples that needed far less than the current capacity.
        shrink_streak: u8,
    }

    impl NativeScanner {
        /// Release retained capacity once the process table has been consistently
        /// much smaller than the buffer that was sized for a past peak. Without
        /// this the buffer only ever grows (up to MAX_CAPACITY) and every Task
        /// session permanently retains the largest table it has ever seen.
        ///
        /// Shrinking happens strictly between queries: a successful query's rows
        /// are fully parsed before the buffer is resized, so no pointer derived
        /// from the snapshot is held across the resize.
        fn shrink_after_success(&mut self, readable: usize) {
            let capacity = self.buffer.len().saturating_mul(8);
            if capacity <= SHRINK_FLOOR
                || readable == 0
                || readable.saturating_mul(SHRINK_RATIO) >= capacity
            {
                self.shrink_streak = 0;
                return;
            }
            self.shrink_streak = self.shrink_streak.saturating_add(1);
            if self.shrink_streak < SHRINK_STREAK_LIMIT {
                return;
            }
            self.shrink_streak = 0;
            let target = readable
                .saturating_mul(2)
                .next_power_of_two()
                .clamp(INITIAL_CAPACITY, MAX_CAPACITY);
            if target < capacity {
                self.buffer.truncate(target.div_ceil(8));
                self.buffer.shrink_to_fit();
            }
        }

        pub fn snapshot(&mut self) -> Result<Vec<NativeEntry>, String> {
            self.snapshot_with_name_filter(|_, _| true)
        }

        /// When a process identity already has interned immutable metadata,
        /// its name is returned empty to avoid UTF-16 conversion/allocation.
        /// The caller MUST use its existing exact (PID, creation) name cache.
        pub fn snapshot_with_name_filter(
            &mut self,
            needs_name: impl Fn(u32, u64) -> bool,
        ) -> Result<Vec<NativeEntry>, String> {
            self.snapshot_with_query_hooks(needs_name, || (), |()| ())
                .map(|(rows, ())| rows)
        }

        /// Bracket the successful kernel call itself, excluding allocation,
        /// rejected buffer-size attempts, name decoding and metadata work.
        /// Callers that do not need observation clocks compile to no-op hooks.
        pub fn snapshot_with_query_hooks<T, R>(
            &mut self,
            needs_name: impl Fn(u32, u64) -> bool,
            mut before: impl FnMut() -> T,
            mut after: impl FnMut(T) -> R,
        ) -> Result<(Vec<NativeEntry>, R), String> {
            let mut size = (self.buffer.len() * 8).max(INITIAL_CAPACITY);
            for _ in 0..9 {
                if size > MAX_CAPACITY {
                    break;
                }
                if self.buffer.len() * 8 < size {
                    self.buffer.resize(size.div_ceil(8), 0);
                }
                let mut returned = 0u32;
                let start = before();
                let status = unsafe {
                    NtQuerySystemInformation(
                        SYSTEM_PROCESS_INFORMATION,
                        self.buffer.as_mut_ptr().cast::<c_void>(),
                        size as u32,
                        &mut returned,
                    )
                };
                if status >= 0 {
                    let observation = after(start);
                    // Returned length may be zero on some NT builds; successful
                    // queries still provide a terminated list in the buffer.
                    let readable = if returned >= size_of::<ProcessHeader>() as u32 {
                        (returned as usize).min(size)
                    } else {
                        size
                    };
                    let rows = parse_snapshot_with_names(&self.buffer, readable, needs_name)?;
                    // Safe here: every row above owns its data, and no pointer into
                    // the query buffer outlives this function.
                    self.shrink_after_success(readable);
                    return Ok((rows, observation));
                }
                if status as u32 != INFO_LENGTH_MISMATCH {
                    return Err(format!(
                        "Native process query failed: NTSTATUS 0x{:08X}",
                        status as u32
                    ));
                }
                size = size
                    .saturating_mul(2)
                    .max((returned as usize).saturating_add(128 * 1024));
            }
            Err("Native process snapshot exceeds bounded memory budget".into())
        }
    }

    pub fn snapshot() -> Result<Vec<NativeEntry>, String> {
        NativeScanner::default().snapshot()
    }

    pub fn benchmark(rounds: usize) -> Result<(f64, usize), String> {
        let mut durations = Vec::with_capacity(rounds);
        let mut count = 0;
        for _ in 0..rounds {
            let started = Instant::now();
            let value = snapshot()?;
            count = value.len();
            durations.push(started.elapsed().as_secs_f64() * 1000.0);
        }
        durations.sort_unstable_by(|a, b| a.total_cmp(b));
        Ok((durations[durations.len() / 2], count))
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn native_win11_layout_has_correct_offset() {
            assert_eq!(size_of::<UnicodeString>(), 16);
            assert_eq!(std::mem::offset_of!(ProcessHeader, private_working_set), 8);
            assert_eq!(std::mem::offset_of!(ProcessHeader, name), 56);
            assert_eq!(std::mem::offset_of!(ProcessHeader, pid), 80);
            assert_eq!(std::mem::offset_of!(ProcessHeader, working_set), 144);
            assert_eq!(std::mem::offset_of!(ProcessHeader, creation_time), 32);
            assert_eq!(std::mem::offset_of!(ProcessHeader, read_transfer), 232);
            assert_eq!(std::mem::offset_of!(ProcessHeader, write_transfer), 240);
            assert_eq!(size_of::<ProcessHeader>(), 256);
        }
        #[test]
        fn scanner_releases_capacity_after_sustained_small_samples() {
            // Regression for the ratchet: the NT query buffer used to be
            // resize-only, so every Task session permanently retained the largest
            // process table it had ever seen (up to MAX_CAPACITY).
            let mut scanner = NativeScanner::default();
            scanner.buffer.resize(8 * 1024 * 1024 / 8, 0); // an 8 MiB past peak
            let peak = scanner.buffer.len();
            let small = 256 * 1024; // far below capacity / SHRINK_RATIO

            // A single lull must not release memory: the table may simply be quiet.
            scanner.shrink_after_success(small);
            scanner.shrink_after_success(small);
            assert_eq!(scanner.buffer.len(), peak, "must not thrash on one or two small samples");

            // Sustained small samples do release it.
            scanner.shrink_after_success(small);
            assert!(scanner.buffer.len() < peak, "sustained small samples must release capacity");
            assert!(
                scanner.buffer.len() * 8 >= INITIAL_CAPACITY,
                "the buffer must never drop below the reuse floor"
            );

            // A large table must not be shrunk at all.
            scanner.buffer.resize(4 * 1024 * 1024 / 8, 0);
            let large = scanner.buffer.len();
            for _ in 0..8 {
                scanner.shrink_after_success(4 * 1024 * 1024);
            }
            assert_eq!(scanner.buffer.len(), large, "a full table must never be shrunk");
        }

        #[test]
        fn scanner_shrink_respects_the_floor_and_unknown_lengths() {
            let mut scanner = NativeScanner::default();
            // At or below the floor, reuse is always worth more than the release.
            scanner.buffer.resize(SHRINK_FLOOR / 8, 0);
            let floor = scanner.buffer.len();
            for _ in 0..8 {
                scanner.shrink_after_success(1);
            }
            assert_eq!(scanner.buffer.len(), floor, "small buffers are never shrunk");

            // `readable == 0` means the NT build did not report a length; the
            // caller falls back to the full size, so shrinking would be guesswork.
            scanner.buffer.resize(8 * 1024 * 1024 / 8, 0);
            let unknown = scanner.buffer.len();
            for _ in 0..8 {
                scanner.shrink_after_success(0);
            }
            assert_eq!(scanner.buffer.len(), unknown, "unknown length must not shrink");
        }

        #[test]
        fn reusable_scanner_matches_public_native_snapshot() {
            let mut scanner = NativeScanner::default();
            let first = scanner.snapshot().expect("Initial bounded NT scan");
            let allocated = scanner.buffer.len();
            let pointer = scanner.buffer.as_ptr();
            assert!(allocated * 8 >= INITIAL_CAPACITY);
            let next = scanner.snapshot().expect("Repeated native scan");
            // Two samples are not enough to trigger the shrink policy, so reuse
            // must preserve the allocation. If a live process surge legitimately
            // required a larger buffer, growth is allowed here.
            if scanner.buffer.len() != allocated {
                assert!(
                    scanner.buffer.len() > allocated,
                    "reuse must not shrink before SHRINK_STREAK_LIMIT small samples"
                );
            } else {
                assert_eq!(scanner.buffer.as_ptr(), pointer);
            }
            let self_pid = std::process::id();
            let a = first
                .iter()
                .find(|entry| entry.pid == self_pid)
                .expect("self present");
            let b = next
                .iter()
                .find(|entry| entry.pid == self_pid)
                .expect("self present");
            assert_eq!(a.creation_ticks, b.creation_ticks);
            assert_eq!(a.name, b.name);
            assert!(b.cpu_time_100ns >= a.cpu_time_100ns);
            assert!(a.private_working_set <= a.working_set);
            assert!(b.private_working_set <= b.working_set);
        }

        #[test]
        #[ignore = "benchmarks NT kernel process enumeration on live machine"]
        fn benchmark_reusable_native_scanner_vs_fresh_buffer() {
            const RUNS: usize = 14;
            let mut reused = NativeScanner::default();
            let mut original = Vec::with_capacity(RUNS);
            let mut cached = Vec::with_capacity(RUNS);
            let mut count = 0;
            reused.snapshot().expect("warm native scan");
            for index in 0..(RUNS * 2) {
                let start = Instant::now();
                let rows = if index % 2 == 0 {
                    snapshot() // old allocation/query strategy
                } else {
                    reused.snapshot()
                }
                .expect("native snapshot");
                let elapsed = start.elapsed().as_secs_f64() * 1000.;
                assert!(rows.len() > 30);
                count = rows.len();
                if index % 2 == 0 {
                    original.push(elapsed);
                } else {
                    cached.push(elapsed);
                }
            }
            original.sort_by(f64::total_cmp);
            cached.sort_by(f64::total_cmp);
            eprintln!(
                "NATIVE_SCANNER_AB count={} fresh_median_ms={:.3} reused_median_ms={:.3} fresh_max_ms={:.3} reused_max_ms={:.3} cached_buffer_bytes={}",
                count,
                original[RUNS / 2],
                cached[RUNS / 2],
                original[RUNS - 1],
                cached[RUNS - 1],
                reused.buffer.len() * 8
            );
        }

        #[test]
        fn name_filter_skips_decoding_only_for_known_exact_identity() {
            let mut scanner = NativeScanner::default();
            let first = scanner.snapshot().expect("Native snapshot");
            let self_pid = std::process::id();
            let expected = first.iter().find(|e| e.pid == self_pid).unwrap();
            let identity = (expected.pid, expected.creation_ticks);
            assert!(!expected.name.is_empty());
            let filtered = scanner
                .snapshot_with_name_filter(|pid, creation| (pid, creation) != identity)
                .expect("Second native snapshot");
            let self_row = filtered.iter().find(|e| e.pid == self_pid).unwrap();
            assert_eq!(self_row.creation_ticks, identity.1);
            assert!(self_row.name.is_empty());
            assert!(
                filtered
                    .iter()
                    .filter(|e| (e.pid, e.creation_ticks) != identity)
                    .all(|e| !e.name.is_empty())
            );
        }

        #[test]
        #[ignore = "read-only live benchmark comparing name decoding cost"]
        fn benchmark_cached_name_fast_path() {
            const RUNS: usize = 40;
            let mut scanner = NativeScanner::default();
            let mut full = Vec::with_capacity(RUNS);
            let mut skipped = Vec::with_capacity(RUNS);
            scanner.snapshot().unwrap();
            for index in 0..RUNS * 2 {
                let started = Instant::now();
                if index % 2 == 0 {
                    let entries = scanner.snapshot().unwrap();
                    assert!(entries.len() > 30);
                    full.push(started.elapsed().as_secs_f64() * 1_000.);
                } else {
                    let entries = scanner.snapshot_with_name_filter(|_, _| false).unwrap();
                    assert!(entries.len() > 30);
                    assert!(entries.iter().all(|entry| entry.name.is_empty()));
                    skipped.push(started.elapsed().as_secs_f64() * 1_000.);
                }
            }
            full.sort_by(f64::total_cmp);
            skipped.sort_by(f64::total_cmp);
            eprintln!(
                "NATIVE_NAME_SKIP full_p50_ms={:.3} skip_p50_ms={:.3} full_p95_ms={:.3} skip_p95_ms={:.3}",
                full[RUNS / 2],
                skipped[RUNS / 2],
                full[RUNS * 95 / 100],
                skipped[RUNS * 95 / 100]
            );
        }

        #[test]
        #[ignore = "isolated pure-parser benchmark without NT syscall scheduling noise"]
        fn benchmark_name_decode_parser_only() {
            use std::collections::HashSet;
            const RUNS: usize = 300;
            let mut scanner = NativeScanner::default();
            let baseline = scanner.snapshot().unwrap();
            let known: HashSet<_> = baseline
                .iter()
                .map(|row| (row.pid, row.creation_ticks))
                .collect();
            let size = scanner.buffer.len() * 8;
            let mut full = Vec::with_capacity(RUNS);
            let mut cached = Vec::with_capacity(RUNS);
            for index in 0..RUNS * 2 {
                let started = Instant::now();
                let rows = if index % 2 == 0 {
                    parse_snapshot_with_names(&scanner.buffer, size, |_, _| true).unwrap()
                } else {
                    parse_snapshot_with_names(&scanner.buffer, size, |pid, created| {
                        !known.contains(&(pid, created))
                    })
                    .unwrap()
                };
                std::hint::black_box(rows.len());
                let elapsed = started.elapsed().as_secs_f64() * 1_000.;
                if index % 2 == 0 {
                    full.push(elapsed);
                } else {
                    cached.push(elapsed);
                }
            }
            full.sort_by(f64::total_cmp);
            cached.sort_by(f64::total_cmp);
            eprintln!(
                "NATIVE_PARSE_AB processes={} name_full_p50_ms={:.4} name_cache_p50_ms={:.4} full_p95_ms={:.4} cache_p95_ms={:.4}",
                known.len(),
                full[RUNS / 2],
                cached[RUNS / 2],
                full[RUNS * 95 / 100],
                cached[RUNS * 95 / 100]
            );
        }

        #[test]
        fn kernel_snapshot_contains_exact_current_process() {
            let entries = snapshot().expect("Native all-process query");
            assert!(entries.iter().any(|p| p.pid == std::process::id()));
            assert!(entries.len() > 30);
            for entry in &entries {
                assert!(entry.private_working_set <= entry.working_set);
            }
        }

        #[test]
        fn kernel_private_working_set_agrees_with_win32_ex2() {
            // Microsoft PROCESS_MEMORY_COUNTERS_EX2 (Windows 11 / supported
            // Windows 10). An independent, documented API confirms that
            // SYSTEM_PROCESS_INFORMATION offset +8 is private working set,
            // rather than private COMMIT or the full resident working set.
            #[repr(C)]
            #[derive(Default)]
            struct ProcessMemoryCountersEx2 {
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
                fn GetProcessMemoryInfo(
                    process: *mut std::ffi::c_void,
                    counters: *mut ProcessMemoryCountersEx2,
                    size: u32,
                ) -> i32;
            }
            use windows_sys::Win32::System::Threading::GetCurrentProcess;
            let native = snapshot()
                .unwrap()
                .into_iter()
                .find(|row| row.pid == std::process::id())
                .expect("Current process is enumerable");
            let mut win32 = ProcessMemoryCountersEx2 {
                cb: size_of::<ProcessMemoryCountersEx2>() as u32,
                ..Default::default()
            };
            assert_ne!(
                unsafe {
                    GetProcessMemoryInfo(
                        GetCurrentProcess(),
                        &mut win32,
                        size_of::<ProcessMemoryCountersEx2>() as u32,
                    )
                },
                0,
                "Windows EX2 private working set must be available"
            );
            // 8-byte header + 10 SIZE_T fields + 8-byte shared commit.
            assert_eq!(size_of::<ProcessMemoryCountersEx2>(), 96);
            const LIVE_RACE_TOLERANCE: u64 = 16 * 1024 * 1024;
            assert!(
                native
                    .private_working_set
                    .abs_diff(win32.private_working_set_size as u64)
                    < LIVE_RACE_TOLERANCE,
                "NT and Win32 private working sets must agree within live sampling drift"
            );
            assert!(
                native.working_set.abs_diff(win32.working_set_size as u64) < LIVE_RACE_TOLERANCE,
                "NT and Win32 total working sets must agree"
            );
        }

        #[test]
        fn kernel_io_bytes_match_win32_process_counters() {
            #[repr(C)]
            #[derive(Default)]
            struct IoCounters {
                read_operation_count: u64,
                write_operation_count: u64,
                other_operation_count: u64,
                read_transfer_count: u64,
                write_transfer_count: u64,
                other_transfer_count: u64,
            }
            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn GetProcessIoCounters(process: *mut std::ffi::c_void, io: *mut IoCounters)
                -> i32;
            }
            use windows_sys::Win32::System::Threading::GetCurrentProcess;
            let row = snapshot()
                .unwrap()
                .into_iter()
                .find(|row| row.pid == std::process::id())
                .expect("Current process must be visible");
            let mut io = IoCounters::default();
            assert_ne!(
                unsafe { GetProcessIoCounters(GetCurrentProcess(), &mut io) },
                0
            );
            assert!(
                row.read_bytes_total <= io.read_transfer_count,
                "Native read counters must not run ahead of later Win32 counters"
            );
            assert!(
                row.written_bytes_total <= io.write_transfer_count,
                "Native write counters must not run ahead of later Win32 counters"
            );
            assert!(
                io.read_transfer_count - row.read_bytes_total < 16 * 1024 * 1024,
                "Native read-transfer count must agree with Win32"
            );
            assert!(
                io.write_transfer_count - row.written_bytes_total < 16 * 1024 * 1024,
                "Native write-transfer count must agree with Win32"
            );
        }

        #[test]
        fn kernel_cycles_are_bracketed_by_independent_win32_cycle_reads() {
            use windows_sys::Win32::System::Threading::GetCurrentProcess;
            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn QueryProcessCycleTime(process: *mut std::ffi::c_void, cycles: *mut u64) -> i32;
            }
            let mut before = 0u64;
            assert_ne!(
                unsafe { QueryProcessCycleTime(GetCurrentProcess(), &mut before) },
                0
            );
            let row = snapshot()
                .unwrap()
                .into_iter()
                .find(|entry| entry.pid == std::process::id())
                .expect("Native scan must include the current process");
            let mut after = 0u64;
            assert_ne!(
                unsafe { QueryProcessCycleTime(GetCurrentProcess(), &mut after) },
                0
            );
            assert!(
                before <= row.cpu_cycles && row.cpu_cycles <= after,
                "NT process cycle counter must fall between two Win32 reads"
            );
        }

        #[test]
        fn kernel_process_times_match_native_win32_process_identity() {
            use windows_sys::Win32::{
                Foundation::FILETIME,
                System::Threading::{GetCurrentProcess, GetProcessTimes},
            };
            let row = snapshot()
                .unwrap()
                .into_iter()
                .find(|row| row.pid == std::process::id())
                .expect("Our process must be visible in the native snapshot");
            let mut created = FILETIME {
                dwLowDateTime: 0,
                dwHighDateTime: 0,
            };
            let mut exited = created;
            let mut kernel = created;
            let mut user = created;
            assert_ne!(
                unsafe {
                    GetProcessTimes(
                        GetCurrentProcess(),
                        &mut created,
                        &mut exited,
                        &mut kernel,
                        &mut user,
                    )
                },
                0
            );
            let ticks =
                (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
            assert_eq!(row.creation_ticks, ticks);
            let win32_cpu_ticks = ((u64::from(kernel.dwHighDateTime) << 32)
                | u64::from(kernel.dwLowDateTime))
            .saturating_add((u64::from(user.dwHighDateTime) << 32) | u64::from(user.dwLowDateTime));
            assert!(
                row.cpu_time_100ns <= win32_cpu_ticks,
                "Native snapshot cannot run ahead of later GetProcessTimes"
            );
            assert!(
                win32_cpu_ticks - row.cpu_time_100ns < 5_000_000,
                "CPU times must be within 0.5 seconds of the same native process"
            );
        }
    }
}

#[cfg(all(windows, target_pointer_width = "64"))]
pub use windows::{NativeScanner, benchmark, snapshot};
#[cfg(not(all(windows, target_pointer_width = "64")))]
#[derive(Default)]
pub struct NativeScanner;
#[cfg(not(all(windows, target_pointer_width = "64")))]
impl NativeScanner {
    pub fn snapshot(&mut self) -> Result<Vec<NativeEntry>, String> {
        Err("Native fast enumeration requires 64-bit Windows".into())
    }
}
#[cfg(not(all(windows, target_pointer_width = "64")))]
pub fn snapshot() -> Result<Vec<NativeEntry>, String> {
    Err("Native fast enumeration requires 64-bit Windows".into())
}
#[cfg(not(all(windows, target_pointer_width = "64")))]
pub fn benchmark(_rounds: usize) -> Result<(f64, usize), String> {
    Err("Native fast enumeration requires 64-bit Windows".into())
}
