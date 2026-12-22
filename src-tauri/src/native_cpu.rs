//! Native, processor-group-aware system CPU time accounting.
//!
//! Query the same cumulative Windows kernel processor counters used for
//! performance monitoring instead of mixing the NT per-process collector
//! with an independently timed sysinfo global CPU refresh. The optional
//! system query is O(logical CPUs), not O(processes), with no process handles.
//! On >64-CPU hosts, the legacy NtQuerySystemInformation(8) query only
//! observes the caller's processor group. Query every group using its Ex
//! variant instead of silently publishing partial machine-wide totals.
//! This measures % Processor Time, NOT the frequency-weighted legacy
//! % Processor Utility that Task Manager's old Processes view may show.
use std::ffi::c_void;
use std::mem::size_of;
use std::ops::Range;

const SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION: u32 = 8;
const MAX_LOGICAL_CPUS: usize = 4096;
const ALL_PROCESSOR_GROUPS: u16 = 0xffff;

#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
struct ProcessorTime {
    idle: i64,
    kernel: i64,
    user: i64,
    dpc: i64,
    interrupt: i64,
    interrupt_count: u32,
}

#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtQuerySystemInformation(
        information_class: u32,
        buffer: *mut c_void,
        length: u32,
        result_length: *mut u32,
    ) -> i32;
    fn NtQuerySystemInformationEx(
        information_class: u32,
        input_buffer: *const c_void,
        input_length: u32,
        output_buffer: *mut c_void,
        output_length: u32,
        result_length: *mut u32,
    ) -> i32;
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetActiveProcessorGroupCount() -> u16;
    fn GetActiveProcessorCount(group_number: u16) -> u32;
}

/// Unlike process affinity APIs, this reports ALL processor groups.
/// Check the OS-reported count instead of treating sysinfo's current-process
/// CPU view as authoritative on high-core-count Windows machines.
pub fn active_logical_processors() -> Option<usize> {
    let count = unsafe { GetActiveProcessorCount(ALL_PROCESSOR_GROUPS) } as usize;
    (1..=MAX_LOGICAL_CPUS).contains(&count).then_some(count)
}

#[inline]
fn group_span(offset: usize, count: usize, total: usize) -> Option<Range<usize>> {
    if count == 0 || count > 64 {
        return None;
    }
    let end = offset.checked_add(count)?;
    (end <= total).then_some(offset..end)
}

pub struct CpuSample {
    pub total_percent: f32,
    pub per_logical_cpu: Vec<f32>,
}

#[derive(Default)]
pub struct NativeCpuSampler {
    previous: Option<Vec<ProcessorTime>>,
    buffer: Vec<ProcessorTime>,
    previous_groups: Vec<usize>,
    groups: Vec<usize>,
}

/// Numerator excludes idle, because Windows KernelTime already INCLUDES idle.
/// DPC/interrupt time is included in kernel time (never add it twice).
fn percentage(before: ProcessorTime, after: ProcessorTime) -> Option<(u128, u128)> {
    // Kernel time includes idle time. Reject impossible absolute readings
    // as well as impossible deltas; user time cannot make an invalid
    // idle/kernel relationship valid.
    for reading in [before, after] {
        if reading.idle < 0 || reading.kernel < reading.idle || reading.user < 0 {
            return None;
        }
    }
    let idle = after.idle.checked_sub(before.idle)?;
    let kernel = after.kernel.checked_sub(before.kernel)?;
    let user = after.user.checked_sub(before.user)?;
    if idle < 0 || kernel < idle || user < 0 {
        return None;
    }
    let total = (kernel as u128).checked_add(user as u128)?;
    if total == 0 || idle as u128 > total {
        return None;
    }
    Some((total - idle as u128, total))
}

fn compute_sample(previous: &[ProcessorTime], current: &[ProcessorTime]) -> Option<CpuSample> {
    if previous.is_empty() || previous.len() != current.len() {
        return None;
    }
    let mut busy_total = 0u128;
    let mut capacity_total = 0u128;
    let mut per_logical_cpu = Vec::with_capacity(current.len());
    for (&old, &new) in previous.iter().zip(current) {
        let (busy, capacity) = percentage(old, new)?;
        busy_total = busy_total.checked_add(busy)?;
        capacity_total = capacity_total.checked_add(capacity)?;
        per_logical_cpu.push((100.0 * busy as f64 / capacity as f64).clamp(0.0, 100.0) as f32);
    }
    (capacity_total != 0).then_some(CpuSample {
        total_percent: (100.0 * busy_total as f64 / capacity_total as f64).clamp(0.0, 100.0) as f32,
        per_logical_cpu,
    })
}

impl NativeCpuSampler {
    /// A topology change or a failed independent CPU counter query must
    /// establish a new baseline before a busy rate can be compared to
    /// adjacent per-process observations.
    pub fn reset_baseline(&mut self) {
        self.previous = None;
        self.previous_groups.clear();
    }

    pub fn sample(&mut self, logical_cpus: usize) -> Result<Option<CpuSample>, String> {
        let result = self.sample_inner(logical_cpus);
        if result.is_err() {
            self.reset_baseline();
        }
        result
    }

    fn sample_inner(&mut self, logical_cpus: usize) -> Result<Option<CpuSample>, String> {
        if !(1..=MAX_LOGICAL_CPUS).contains(&logical_cpus) {
            return Err("Invalid logical processor count for native CPU accounting".into());
        }
        // A non-Ex NT query is limited to the calling thread's processor
        // group. Validate the active groups before choosing the fast path.
        let group_count = unsafe { GetActiveProcessorGroupCount() };
        if group_count == 0 {
            return Err("Windows processor group count is unavailable".into());
        }
        self.buffer.resize(logical_cpus, ProcessorTime::default());
        self.groups.clear();
        let mut offset = 0usize;
        for group in 0..group_count {
            let count = unsafe { GetActiveProcessorCount(group) } as usize;
            let Some(span) = group_span(offset, count, logical_cpus) else {
                return Err("Invalid native Windows processor group layout".into());
            };
            self.groups.push(count);
            let size = count * size_of::<ProcessorTime>();
            let mut returned = 0u32;
            let target = self.buffer[span.clone()].as_mut_ptr();
            let status = if group_count == 1 {
                // Preserve the legacy single-group query on ordinary hosts.
                unsafe {
                    NtQuerySystemInformation(
                        SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION,
                        target.cast(),
                        size as u32,
                        &mut returned,
                    )
                }
            } else {
                unsafe {
                    NtQuerySystemInformationEx(
                        SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION,
                        (&raw const group).cast(),
                        size_of::<u16>() as u32,
                        target.cast(),
                        size as u32,
                        &mut returned,
                    )
                }
            };
            if status < 0 {
                return Err(format!(
                    "NT processor counters group {group}: 0x{:08X}",
                    status as u32
                ));
            }
            if returned != 0 && returned as usize != size {
                return Err("Unexpected native processor-group counter count".into());
            }
            offset = span.end;
        }
        if offset != logical_cpus {
            return Err("Windows active processor count changed during sampling".into());
        }
        // A same-total redistribution between processor groups changes the
        // index mapping. Never pair counters belonging to different CPUs.
        if self.groups != self.previous_groups {
            self.previous = None;
        }
        // Detect a layout change during the collection itself.
        if unsafe { GetActiveProcessorGroupCount() } != group_count ||
            self.groups.iter().enumerate().any(|(i, count)|
                unsafe { GetActiveProcessorCount(i as u16) } as usize != *count) {
            return Err("Windows processor group layout changed during sampling".into());
        }
        let current = &self.buffer;
        let result = self
            .previous
            .as_deref()
            .and_then(|previous| compute_sample(previous, current));
        // Only a successful OS read advances the baseline. A failed NT
        // processor-counter query clears it via sample(), since process
        // counters may have advanced independently in that same tick.
        // Reuse the previous-sample buffer across ticks: no per-tick heap
        // allocation even on hosts with hundreds of logical CPUs.
        self.previous
            .get_or_insert_with(Vec::new)
            .clone_from(current);
        std::mem::swap(&mut self.groups, &mut self.previous_groups);
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn abi_matches_nt_processor_layout() {
        assert_eq!(size_of::<ProcessorTime>(), 48);
    }
    #[test]
    fn kernel_reports_all_active_logical_cpus() {
        let count = active_logical_processors().expect("Windows active processor count");
        let groups = unsafe { GetActiveProcessorGroupCount() };
        assert!(groups > 0);
        let by_group = (0..groups)
            .map(|group| unsafe { GetActiveProcessorCount(group) } as usize)
            .sum::<usize>();
        assert_eq!(by_group, count);
        assert!(by_group >= 1);
    }
    #[test]
    fn multi_group_ranges_are_bounded_and_nonoverlapping() {
        let a = group_span(0, 64, 152).unwrap();
        let b = group_span(a.end, 64, 152).unwrap();
        let c = group_span(b.end, 24, 152).unwrap();
        assert_eq!((a, b, c), (0..64, 64..128, 128..152));
        assert!(group_span(128, 25, 152).is_none());
        assert!(group_span(64, 65, 200).is_none());
        assert!(group_span(64, 0, 200).is_none());
        assert!(group_span(usize::MAX, 1, usize::MAX).is_none());
    }
    #[test]
    fn group_specific_nt_query_ex_is_available_on_current_windows() {
        // Exercise the >64-CPU implementation's ABI even on our 24-CPU host:
        // one group-0 Ex call must return a correctly-sized counter array.
        let group = 0u16;
        let count = unsafe { GetActiveProcessorCount(group) } as usize;
        assert!((1..=64).contains(&count));
        let mut counters = vec![ProcessorTime::default(); count];
        let mut returned = 0u32;
        let status = unsafe {
            NtQuerySystemInformationEx(
                SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION,
                (&raw const group).cast(),
                size_of::<u16>() as u32,
                counters.as_mut_ptr().cast(),
                (count * size_of::<ProcessorTime>()) as u32,
                &mut returned,
            )
        };
        assert!(status >= 0, "group-0 Ex query NTSTATUS {status:#010x}");
        assert!(returned == 0 || returned as usize == count * size_of::<ProcessorTime>());
        assert!(counters.iter().any(|cpu| cpu.kernel > 0 && cpu.idle >= 0));
    }
    #[test]
    fn idle_is_part_of_kernel_and_interrupt_time_is_not_double_counted() {
        let before = ProcessorTime::default();
        let after = ProcessorTime {
            idle: 60,
            kernel: 80,
            user: 20,
            dpc: 12,
            interrupt: 8,
            ..ProcessorTime::default()
        };
        assert_eq!(percentage(before, after), Some((40, 100)));
        assert_eq!(percentage(after, before), None);
        assert_eq!(percentage(before, before), None);
    }
    #[test]
    fn live_native_cpu_read_has_processor_group_count() {
        let logical = sysinfo::System::new_all().cpus().len();
        let mut sampler = NativeCpuSampler::default();
        assert!(sampler.sample(logical).unwrap().is_none());
        std::thread::sleep(std::time::Duration::from_millis(100));
        let measured = sampler
            .sample(logical)
            .unwrap()
            .expect("second valid NT CPU sample");
        assert_eq!(measured.per_logical_cpu.len(), logical);
        assert!((0.0..=100.0).contains(&measured.total_percent));
        assert!(
            measured
                .per_logical_cpu
                .iter()
                .all(|v| (0.0..=100.0).contains(v))
        );
    }
    #[test]
    fn system_percentage_is_capacity_weighted_and_not_an_unweighted_average() {
        let zero = ProcessorTime::default();
        let current = [
            ProcessorTime {
                idle: 0,
                kernel: 80,
                ..zero
            },
            ProcessorTime {
                idle: 120,
                kernel: 120,
                ..zero
            },
        ];
        let reading = compute_sample(&[zero, zero], &current).unwrap();
        assert_eq!(reading.per_logical_cpu, vec![100.0, 0.0]);
        assert_eq!(reading.total_percent, 40.0); // 80 busy / 200 total
        assert!(compute_sample(&[zero], &current).is_none());
    }
    #[test]
    fn failed_processor_query_invalidates_the_interval_baseline() {
        // The process sampler can advance while the independent processor
        // counter query fails. Recovery must warm up instead of reporting
        // a multi-interval busy rate alongside one-interval process deltas.
        let logical = active_logical_processors().expect("active Windows CPUs");
        let mut sampler = NativeCpuSampler::default();
        assert!(sampler.sample(logical).unwrap().is_none());
        assert!(sampler.previous.is_some());
        assert!(sampler.sample(0).is_err());
        assert!(
            sampler.previous.is_none(),
            "a failed query must discard the stale baseline"
        );
        assert!(
            sampler.sample(logical).unwrap().is_none(),
            "the first successful read after failure establishes a fresh baseline"
        );
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert!(sampler.sample(logical).unwrap().is_some());
    }
    #[test]
    fn impossible_idle_or_negative_absolute_counters_are_not_busy_measurements() {
        let zero = ProcessorTime::default();
        let invalid_idle = ProcessorTime {
            idle: 60,
            kernel: 40,
            user: 40,
            ..zero
        };
        assert!(
            percentage(zero, invalid_idle).is_none(),
            "idle cannot exceed kernel time even when user ticks make total larger"
        );
        let negative = ProcessorTime {
            idle: -1,
            kernel: -1,
            user: -1,
            ..zero
        };
        assert!(
            percentage(negative, zero).is_none(),
            "invalid absolute counters cannot be a valid interval baseline"
        );
    }
    #[test]
    fn regressed_processor_counter_invalidates_the_entire_sample() {
        let previous = [ProcessorTime {
            kernel: 100,
            idle: 40,
            ..ProcessorTime::default()
        }];
        let current = [ProcessorTime {
            kernel: 90,
            idle: 41,
            ..ProcessorTime::default()
        }];
        assert!(compute_sample(&previous, &current).is_none());
    }
    #[test]
    #[ignore = "read-only system CPU sampler microbenchmark"]
    fn benchmark_native_cpu_vs_sysinfo_refresh() {
        use std::time::Instant;
        let mut system = sysinfo::System::new_all();
        let logical = system.cpus().len();
        let mut sampler = NativeCpuSampler::default();
        sampler.sample(logical).unwrap();
        let mut native = Vec::with_capacity(200);
        let mut fallback = Vec::with_capacity(200);
        for _ in 0..200 {
            let start = Instant::now();
            sampler.sample(logical).unwrap();
            native.push(start.elapsed().as_secs_f64() * 1000.0);
            let start = Instant::now();
            system.refresh_cpu_usage();
            fallback.push(start.elapsed().as_secs_f64() * 1000.0);
        }
        for (label, mut values) in [("nt", native), ("sysinfo", fallback)] {
            values.sort_by(f64::total_cmp);
            eprintln!(
                "SYSTEM_CPU_BENCH source={label} logical={logical} median_ms={:.4} p95_ms={:.4} max_ms={:.4}",
                values[values.len() / 2],
                values[values.len() * 95 / 100],
                values[values.len() - 1]
            );
        }
    }
}
