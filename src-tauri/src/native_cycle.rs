//! Read-only Windows Task Manager compatible cycle-clock sampling.
//!
//! On Windows 11 23H2, the installed Taskmgr.exe WdcProcessMonitor::Update
//! takes an NT ThreadCycleTime (class 0x17) timestamp before and after its
//! bulk SystemProcessInformation (class 5) scan. Its per-process cycle
//! percentage divides the change in each SYSTEM_PROCESS_INFORMATION CycleTime
//! by the elapsed reference clock cycles and the logical CPU count.
//!
//! This module reads only the reference clock, not per-process handles.
//! No allocations and at most two NtQueryInformationThread calls per tick.
//! This is a *cycle-normalized* metric; validation against the Windows GUI
//! is still required before calling it exact legacy CPU Utility parity.
use std::ffi::c_void;

use windows_sys::Win32::System::Threading::GetCurrentThread;

const THREAD_CYCLE_TIME: u32 = 0x17;

#[repr(C)]
#[derive(Default)]
struct ThreadCycleTimeInformation {
    accumulated_cycles: u64,
    current_cycle_count: u64,
}

#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtQueryInformationThread(
        thread_handle: *mut c_void,
        information_class: u32,
        information: *mut c_void,
        information_length: u32,
        return_length: *mut u32,
    ) -> i32;
}

/// One allocation-free read. A failure never yields a fabricated counter.
pub fn reference_cycles() -> Option<u64> {
    let mut info = ThreadCycleTimeInformation::default();
    let status = unsafe {
        NtQueryInformationThread(
            GetCurrentThread(),
            THREAD_CYCLE_TIME,
            (&raw mut info).cast(),
            std::mem::size_of::<ThreadCycleTimeInformation>() as u32,
            std::ptr::null_mut(),
        )
    };
    (status >= 0 && info.current_cycle_count != 0).then_some(info.current_cycle_count)
}

/// The kernel's system-process query runs over a nonzero time interval.
/// Read the reference counter on each side and associate its midpoint with
/// the process-counter observation. Unlike a fixed frequency or sysinfo MHz,
/// this uses the exact clock domain observed in the legacy Taskmgr binary.
pub fn midpoint(start: Option<u64>, end: Option<u64>) -> Option<u64> {
    let (start, end) = (start?, end?);
    (end >= start).then(|| start + (end - start) / 2)
}

/// Recovered Cycle-column denominator in Taskmgr 10.0.22621.6133.
pub fn taskmgr_reference_delta(previous_pre: Option<u64>, current_pre: Option<u64>,
    current_post: Option<u64>) -> Option<u64> {
    let (previous, pre, post) = (previous_pre?, current_pre?, current_post?);
    if pre < previous || post < pre { return None; }
    post.checked_sub(previous).filter(|delta| *delta != 0)
}

/// No clamping to 100: turbo/performance weighting may exceed 100 in a
/// cycle-based metric, and Taskmgr's cycle path does not apply that clamp.
/// Invalid/recycled/regressed clocks are NOT treated as measured 0%.
pub fn percent(
    now: u64,
    previous: Option<u64>,
    reference_elapsed: Option<u64>,
    logical_cpus: usize,
) -> Option<f32> {
    let previous = previous?;
    let reference = reference_elapsed?;
    if now < previous || reference == 0 || logical_cpus == 0 {
        return None;
    }
    let result = 100. * (now - previous) as f64 / (reference as f64 * logical_cpus as f64);
    (result.is_finite() && (0.0..=1_000.0).contains(&result)).then_some(result as f32)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn thread_cycle_information_abi_is_two_u64s() {
        assert_eq!(std::mem::size_of::<ThreadCycleTimeInformation>(), 16);
    }
    #[test]
    fn cycle_clock_monotonically_advances_on_current_thread() {
        let before = reference_cycles().expect("Windows ThreadCycleTime reference");
        std::thread::sleep(std::time::Duration::from_millis(35));
        let after = reference_cycles().expect("Windows ThreadCycleTime reference");
        assert!(after > before, "reference clock must advance across sleep");
        assert_eq!(
            midpoint(Some(before), Some(after)),
            Some(before + (after - before) / 2)
        );
    }
    #[test]
    fn process_cycles_normalize_against_reference_cycles_and_cpu_count() {
        assert_eq!(percent(700, Some(200), Some(1_000), 2), Some(25.));
        assert_eq!(percent(700, Some(200), Some(100), 2), Some(250.));
        assert_eq!(percent(700, None, Some(1_000), 2), None);
        assert_eq!(percent(100, Some(200), Some(1_000), 2), None);
        assert_eq!(percent(700, Some(200), None, 2), None);
        assert_eq!(percent(700, Some(200), Some(0), 2), None);
        assert_eq!(percent(700, Some(200), Some(1_000), 0), None);
    }
    #[test]
    fn invalid_midpoint_does_not_silently_clamp() {
        assert_eq!(midpoint(None, Some(123)), None);
        assert_eq!(midpoint(Some(200), Some(100)), None);
        assert_eq!(percent(u64::MAX, Some(0), Some(1), 1), None);
    }
    #[test]
    fn recovered_cycle_reference_uses_full_bracket() {
        assert_eq!(taskmgr_reference_delta(Some(100), Some(200), Some(220)), Some(120));
        assert_eq!(taskmgr_reference_delta(Some(100), Some(99), Some(220)), None);
        assert_eq!(taskmgr_reference_delta(Some(100), Some(200), Some(199)), None);
        assert_eq!(taskmgr_reference_delta(Some(100), Some(100), Some(100)), None);
        assert_eq!(taskmgr_reference_delta(None, Some(200), Some(220)), None);
    }
    #[test]
    #[ignore = "live read-only NT cycle sampler benchmark; does not mutate processes"]
    fn benchmark_reference_clock_read_cost() {
        use std::time::Instant;
        let mut durations = Vec::with_capacity(2_000);
        let mut previous = reference_cycles().unwrap();
        for _ in 0..2_000 {
            let started = Instant::now();
            let current = reference_cycles().unwrap();
            durations.push(started.elapsed().as_secs_f64() * 1_000_000.0);
            assert!(current >= previous);
            previous = current;
        }
        durations.sort_by(f64::total_cmp);
        eprintln!(
            "NT_THREAD_CYCLE_CLOCK us_p50={:.3} us_p95={:.3} us_max={:.3}",
            durations[1_000], durations[1_900], durations[1_999]
        );
    }
    #[test]
    fn native_process_cycle_share_is_finite_under_idle_and_load() {
        use crate::native_process_list::NativeScanner;
        let logical = sysinfo::System::new_all().cpus().len().max(1);
        let mut scanner = NativeScanner::default();
        let before_clock = reference_cycles();
        let before = scanner.snapshot().unwrap();
        let before_end = reference_cycles();
        std::thread::sleep(std::time::Duration::from_millis(900));
        let after_clock = reference_cycles();
        let after = scanner.snapshot().unwrap();
        let after_end = reference_cycles();
        let reference = midpoint(after_clock, after_end)
            .unwrap()
            .checked_sub(midpoint(before_clock, before_end).unwrap())
            .unwrap();
        let mut valid = 0;
        let mut cycle_sum = 0.0f64;
        let indexed: std::collections::HashMap<_, _> = before
            .iter()
            .map(|p| ((p.pid, p.creation_ticks), p.cpu_cycles))
            .collect();
        for entry in &after {
            let prior = indexed.get(&(entry.pid, entry.creation_ticks)).copied();
            if let Some(value) = percent(entry.cpu_cycles, prior, Some(reference), logical) {
                valid += 1;
                cycle_sum += value as f64;
            }
        }
        eprintln!(
            "PROCESS_CYCLES_PROBE logical={} matched={} total_process_cycle_percent={:.3}",
            logical, valid, cycle_sum
        );
        assert!(valid > 30);
        assert!(cycle_sum.is_finite());
    }
}
