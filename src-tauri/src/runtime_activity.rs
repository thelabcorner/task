//! Native activity gate for the primary window. Keeps minimized sampling cheap
//! without penalizing the first foreground frame on restore. No busy polling,
//! timer-resolution changes, CPU-priority tweaks, or working-set trimming.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

struct ActivityGate {
    minimized: AtomicBool,
    efficient: AtomicBool,
    revision: Mutex<u64>,
    wake: Condvar,
}
impl ActivityGate {
    fn new() -> Self {
        Self {
            minimized: AtomicBool::new(false),
            efficient: AtomicBool::new(false),
            revision: Mutex::new(0),
            wake: Condvar::new(),
        }
    }
    fn is_minimized(&self) -> bool {
        self.minimized.load(Ordering::Acquire)
    }
    fn set_minimized(&self, value: bool) -> bool {
        if self.minimized.swap(value, Ordering::AcqRel) == value {
            return false;
        }
        self.notify_change();
        true
    }
    fn set_efficiency(&self, value: bool) {
        if self.efficient.swap(value, Ordering::AcqRel) != value {
            self.notify_change();
        }
    }
    fn notify_change(&self) {
        if let Ok(mut revision) = self.revision.lock() {
            *revision = revision.wrapping_add(1);
            self.wake.notify_all();
        }
    }
    fn cadence(&self, visible: Duration, hidden: Duration) -> Duration {
        if self.is_minimized() && self.efficient.load(Ordering::Acquire) {
            hidden
        } else {
            visible
        }
    }
    fn wait_for_next(&self, start: Instant, visible: Duration, hidden: Duration) {
        let Ok(mut revision) = self.revision.lock() else {
            std::thread::sleep(visible.saturating_sub(start.elapsed()));
            return;
        };
        let mut observed = *revision;
        loop {
            let remaining = self
                .cadence(visible, hidden)
                .saturating_sub(start.elapsed());
            if remaining.is_zero() {
                return;
            }
            let Ok((next, _)) = self.wake.wait_timeout(revision, remaining) else {
                return;
            };
            revision = next;
            if *revision != observed {
                observed = *revision;
                if !self.is_minimized() {
                    // Process sampler and essential UI data wake without
                    // waiting for the (potentially 15s) minimized interval.
                    return;
                }
            }
        }
    }
}

static GATE: OnceLock<ActivityGate> = OnceLock::new();
fn gate() -> &'static ActivityGate {
    GATE.get_or_init(ActivityGate::new)
}

pub fn set_minimized(minimized: bool) -> bool {
    gate().set_minimized(minimized)
}
pub fn is_minimized() -> bool {
    gate().is_minimized()
}
/// True only when the native sampler actually uses its slower minimized
/// cadence. A minimized window with efficiency disabled is not presumed
/// to explain a missing history sample.
pub fn uses_minimized_cadence() -> bool {
    let activity = gate();
    activity.is_minimized() && activity.efficient.load(Ordering::Acquire)
}
pub fn set_efficiency(enabled: bool) {
    gate().set_efficiency(enabled);
}

pub fn wait_for_next(start: Instant, visible: Duration, minimized: Duration) {
    gate().wait_for_next(start, visible, minimized);
}

/// Optional subsystems must not race the rescue/process sampler for the first
/// maximized paint. Apply bounded lag only after waking from an efficient
/// minimized interval, never during ordinary foreground monitoring.
pub fn wait_for_next_optional(
    start: Instant,
    visible: Duration,
    minimized: Duration,
    restore_lag: Duration,
) {
    let gate = gate();
    let was_dormant =
        gate.cadence(visible, minimized) == minimized && minimized > visible && gate.is_minimized();
    gate.wait_for_next(start, visible, minimized);
    if was_dormant && !gate.is_minimized() && !restore_lag.is_zero() {
        std::thread::sleep(restore_lag);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn minimizing_does_not_reduce_native_sampling_by_default() {
        let gate=ActivityGate::new();
        gate.set_minimized(true);
        assert_eq!(gate.cadence(Duration::from_millis(900),Duration::from_secs(8)),Duration::from_millis(900));
    }

    #[test]
    fn minimized_cadence_reduces_collection_frequency() {
        let gate = ActivityGate::new();
        assert_eq!(gate.cadence(Duration::from_millis(900),Duration::from_secs(8)),Duration::from_millis(900));
        gate.set_efficiency(true);
        let normal = Duration::from_millis(900);
        let idle = Duration::from_secs(8);
        assert_eq!(gate.cadence(normal, idle), normal);
        assert!(gate.set_minimized(true));
        assert!(!gate.set_minimized(true));
        assert_eq!(gate.cadence(normal, idle), idle);
        gate.set_efficiency(false);
        assert_eq!(gate.cadence(normal, idle), normal);
        gate.set_efficiency(true);
        assert_eq!(gate.cadence(normal, idle), idle);
    }

    #[test]
    fn a_restore_wakes_a_long_minimized_sleep_without_polling() {
        let gate = Arc::new(ActivityGate::new());
        gate.set_efficiency(true);
        gate.set_minimized(true);
        let start = Instant::now();
        let worker = Arc::clone(&gate);
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let handle = std::thread::spawn(move || {
            worker.wait_for_next(start, Duration::from_millis(30), Duration::from_secs(5));
            tx.send(Instant::now()).unwrap();
        });
        std::thread::sleep(Duration::from_millis(55));
        assert!(rx.try_recv().is_err(), "idle poll fired prematurely");
        let restored = Instant::now();
        assert!(gate.set_minimized(false));
        let completed = rx
            .recv_timeout(Duration::from_millis(700))
            .expect("restoration wake missed");
        assert!(completed.duration_since(restored) < Duration::from_millis(500));
        handle.join().unwrap();
    }

    #[test]
    fn minimize_transition_extends_the_existing_foreground_deadline() {
        let gate = ActivityGate::new();
        gate.set_efficiency(true);
        gate.set_minimized(true);
        let started = Instant::now();
        gate.wait_for_next(started, Duration::from_millis(1), Duration::from_millis(25));
        assert!(started.elapsed() >= Duration::from_millis(20));
    }

    #[test]
    fn ordinary_visible_collection_is_never_delayed_by_optional_restore_lag() {
        let start = Instant::now() - Duration::from_millis(15);
        wait_for_next_optional(
            start,
            Duration::from_millis(10),
            Duration::from_secs(5),
            Duration::from_secs(3),
        );
        assert!(
            start.elapsed() < Duration::from_millis(500),
            "restore staggering may never affect ordinary active sampling"
        );
    }

    #[test]
    fn disabling_efficiency_wakes_a_minimized_worker() {
        let gate = Arc::new(ActivityGate::new());
        gate.set_efficiency(true);
        gate.set_minimized(true);
        let worker = Arc::clone(&gate);
        let (sender, receiver) = std::sync::mpsc::channel();
        let start = Instant::now();
        let handle = std::thread::spawn(move || {
            worker.wait_for_next(start, Duration::from_millis(20), Duration::from_secs(4));
            sender.send(()).unwrap();
        });
        std::thread::sleep(Duration::from_millis(50));
        assert!(receiver.try_recv().is_err());
        gate.set_efficiency(false);
        receiver
            .recv_timeout(Duration::from_millis(500))
            .expect("native continuous-sampling preference did not wake worker");
        handle.join().unwrap();
    }
}
