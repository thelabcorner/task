//! Isolated, optional Windows PDH Processor Utility reference.
//!
//! The Windows 11 23H2 Task Manager Processes/Performance view may report
//! frequency-adjusted utility instead of normalized CPU execution time.
//! Windows provides a machine-wide Processor Utility performance counter,
//! but no equivalent per-PID Process V2 counter on this host. Expose that
//! real OS measurement without inventing a per-process utility percentage.
//! PDH never runs on the critical NT process enumeration thread.
use std::{
    ptr::{null, null_mut},
    sync::{
        Arc, RwLock,
        mpsc::{SyncSender, sync_channel},
    },
    thread,
    time::{Duration, Instant},
};
// pdh.h flag; windows-sys 0.61 exposes PDH_FMT_DOUBLE but omits this modifier.
const PDH_FMT_NOCAP100: u32 = 0x0000_8000;
use windows_sys::Win32::System::Performance::{
    PDH_FMT_COUNTERVALUE, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY, PdhAddEnglishCounterW,
    PdhCloseQuery, PdhCollectQueryDataWithTime, PdhGetFormattedCounterValue, PdhOpenQueryW,
};

#[derive(Clone, Copy)]
pub struct UtilityReading {
    pub percent: f32,
    observed: Instant,
    pub observation: crate::monitor::CpuUtilityObservation,
}

// Keep the previous event as well: a PDH collection completing just after
// the NT capture must not erase the most recent reading eligible for it.
#[derive(Clone, Copy)]
struct UtilityEvent {
    at: Instant,
    reading: Option<UtilityReading>,
}

#[derive(Default)]
struct UtilityState {
    newest: Option<UtilityEvent>,
    previous: Option<UtilityEvent>,
}
impl UtilityState {
    fn publish(&mut self, event: UtilityEvent) {
        self.previous = self.newest;
        self.newest = Some(event);
    }
    fn at(&self, captured: Instant, max_age: Duration) -> Option<UtilityReading> {
        // A failure is a tombstone, not permission to resurrect old data.
        [self.newest, self.previous].into_iter().flatten()
            .find(|event| event.at <= captured)
            .and_then(|event| event.reading)
            .filter(|reading| captured.checked_duration_since(reading.observed)
                .is_some_and(|age| age <= max_age))
    }
}

pub struct UtilityQuery {
    query: PDH_HQUERY,
    counter: PDH_HCOUNTER,
}

impl UtilityQuery {
    pub fn open() -> Result<Self, u32> {
        let mut query = null_mut();
        let status = unsafe { PdhOpenQueryW(null(), 0, &mut query) };
        if status != 0 {
            return Err(status);
        }
        let mut counter = null_mut();
        let path: Vec<u16> = "\\Processor Information(_Total)\\% Processor Utility"
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let status = unsafe { PdhAddEnglishCounterW(query, path.as_ptr(), 0, &mut counter) };
        if status != 0 {
            unsafe { PdhCloseQuery(query) };
            return Err(status);
        }
        Ok(Self { query, counter })
    }
    /// PDH rate counters need at least two consecutive collects. A failed
    /// read stays unavailable rather than displaying an invented zero.
    #[cfg(test)]
    pub fn collect(&mut self) -> Option<f32> {
        self.collect_status().1
    }
    fn collect_status(&mut self) -> (Option<(Instant, u64)>, Option<f32>) {
        let started = Instant::now();
        let mut filetime = 0_i64;
        if unsafe { PdhCollectQueryDataWithTime(self.query, &mut filetime) } != 0 {
            return (None, None);
        }
        // The PDH API provides the first counter's actual FILETIME.
        // Bracket raw collection only, never include formatting work.
        let observed = started + started.elapsed() / 2;
        let observed_at = (filetime.max(0) as u64 / 10_000).saturating_sub(11_644_473_600_000);
        let stamp = Some((observed, observed_at));
        let mut value = PDH_FMT_COUNTERVALUE::default();
        let status = unsafe {
            PdhGetFormattedCounterValue(
                self.counter,
                PDH_FMT_DOUBLE | PDH_FMT_NOCAP100,
                null_mut(),
                &mut value,
            )
        };
        // PDH_CSTATUS_VALID_DATA = 0; PDH_CSTATUS_NEW_DATA = 1.
        if status != 0 || value.CStatus > 1 {
            return (stamp, None);
        }
        let utility = unsafe { value.Anonymous.doubleValue };
        (stamp, (utility.is_finite() && (0.0..=1000.0).contains(&utility)).then_some(utility as f32))
    }
}

impl Drop for UtilityQuery {
    fn drop(&mut self) {
        unsafe { PdhCloseQuery(self.query) };
    }
}

/// The monitor drives PDH acquisition on its own tick. This channel is
/// bounded and never blocks the primary NT collector. Dropping the monitor
/// closes the receiver without waiting for an in-flight OS call.
pub struct UtilityWorker {
    state: Arc<RwLock<UtilityState>>,
    requests: SyncSender<Instant>,
}

impl UtilityWorker {
    pub fn request(&self, tick: Instant) {
        // No accumulating backlog if PDH is slow or unavailable.
        let _ = self.requests.try_send(tick);
    }
}

/// Failure to initialize PDH does not affect Task's native sampler.
/// A one-slot, independent worker never holds the lock during a PDH call;
/// process sampling uses try_read to avoid contention or priority inversion.
pub fn spawn_worker() -> UtilityWorker {
    let shared = Arc::new(RwLock::new(UtilityState::default()));
    let slot = Arc::clone(&shared);
    let (requests, receiver) = sync_channel::<Instant>(1);
    let _ = thread::Builder::new()
        .name("task-optional-processor-utility".into())
        .spawn(move || {
            let mut query = None::<UtilityQuery>;
            let mut previous_raw: Option<Instant> = None;
            let mut retry_after = Instant::now();
            let mut invalid_streak = 0_u8;
            while let Ok(tick) = receiver.recv() {
                // A queued request left behind by a slow PDH call is not a
                // synchronized measurement. Wait for the next actual tick.
                if tick.elapsed() > Duration::from_millis(250) {
                    continue;
                }
                if query.is_none() {
                    if Instant::now() < retry_after { continue; }
                    query = UtilityQuery::open().ok();
                    if query.is_none() {
                        retry_after = Instant::now() + Duration::from_secs(10);
                        if let Ok(mut guard) = slot.write() {
                            guard.publish(UtilityEvent { at: Instant::now(), reading: None });
                        }
                        continue;
                    }
                }
                let (stamp, percent) = query.as_mut().expect("opened PDH query").collect_status();
                let event_at = stamp.map(|(at, _)| at).unwrap_or_else(Instant::now);
                if stamp.is_none() {
                    // A collection failure leaves the PDH internal pair
                    // ambiguous. Reopen and require a fresh baseline.
                    query = None;
                    previous_raw = None;
                    retry_after = Instant::now() + Duration::from_secs(2);
                    invalid_streak = 0;
                } else if percent.is_none() {
                    invalid_streak = invalid_streak.saturating_add(1);
                } else {
                    invalid_streak = 0;
                }
                let reading = stamp.and_then(|(observed, observed_at)| {
                    let interval_ms = previous_raw.replace(observed)
                        .map(|previous| observed.saturating_duration_since(previous).as_millis() as u64)?;
                    if interval_ms == 0 || observed_at == 0 { return None; }
                    percent.map(|percent| UtilityReading {
                        percent,
                        observed,
                        observation: crate::monitor::CpuUtilityObservation {
                            observed_at,
                            observed_mono_ms: crate::recorder_clock::milliseconds_at(observed),
                            interval_ms,
                        },
                    })
                });
                if let Ok(mut guard) = slot.write() {
                    guard.publish(UtilityEvent { at: event_at, reading });
                }
                // The first formatted read is ordinarily unready. Persistent
                // failure is not; periodically reacquire the counter.
                if invalid_streak >= 3 {
                    query = None;
                    previous_raw = None;
                    invalid_streak = 0;
                    retry_after = Instant::now() + Duration::from_secs(2);
                }
            }
        });
    UtilityWorker {
        state: shared,
        requests,
    }
}

pub fn latest_at(worker: &UtilityWorker, captured: Instant, reduced: bool) -> Option<UtilityReading> {
    latest_reading(&worker.state, captured, reduced)
}

fn latest_reading(shared: &RwLock<UtilityState>, captured: Instant, reduced: bool) -> Option<UtilityReading> {
    let max_age = Duration::from_secs(if reduced { 12 } else { 3 });
    shared.try_read().ok().and_then(|guard| guard.at(captured, max_age))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pdh_utility_counter_is_available_and_live() {
        let mut query = UtilityQuery::open().expect("Windows Processor Utility counter exists");
        let _ = query.collect();
        std::thread::sleep(Duration::from_millis(1_100));
        let value = query
            .collect()
            .expect("Second PDH collection must produce real utility");
        assert!(value >= 0.0 && value.is_finite());
    }
    #[test]
    fn stale_utility_never_masquerades_as_live_data() {
        let observed = Instant::now() - Duration::from_secs(4);
        let mut data = UtilityState::default();
        data.publish(UtilityEvent { at: observed, reading: Some(UtilityReading {
            percent: 99.0,
            observed,
            observation: crate::monitor::CpuUtilityObservation { observed_at: 1, observed_mono_ms: 1, interval_ms: 900 },
        }) });
        let state = RwLock::new(data);
        let now = Instant::now();
        assert!(latest_reading(&state, now, false).is_none());
        assert!(latest_reading(&state, now, true).is_some());
        assert!(latest_reading(&state, now - Duration::from_secs(5), true).is_none());
    }
    #[test]
    fn newer_event_does_not_erase_prior_eligible_reading_or_resurrect_failure() {
        let now = Instant::now();
        let old = now - Duration::from_millis(900);
        let make = |at, percent| UtilityEvent { at, reading: Some(UtilityReading {
            percent, observed: at, observation: crate::monitor::CpuUtilityObservation {
                observed_at: 1, observed_mono_ms: 1, interval_ms: 900,
            },
        }) };
        let mut state = UtilityState::default();
        state.publish(make(old, 12.));
        state.publish(make(now, 34.));
        assert_eq!(state.at(now - Duration::from_millis(1), Duration::from_secs(3)).unwrap().percent, 12.);
        assert_eq!(state.at(now, Duration::from_secs(3)).unwrap().percent, 34.);
        state.publish(UtilityEvent { at: now + Duration::from_millis(1), reading: None });
        assert!(state.at(now + Duration::from_millis(2), Duration::from_secs(3)).is_none());
        assert_eq!(state.at(now, Duration::from_secs(3)).unwrap().percent, 34.);
    }
}
