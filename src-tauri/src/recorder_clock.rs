//! Shared process-local monotonic epoch for relative timing across Task's
//! independently sampled Windows subsystems. Never serialize Instant itself.
//! Wall clock remains available separately for human date/time labels.
use std::sync::OnceLock;
use std::time::Instant;

static EPOCH: OnceLock<Instant> = OnceLock::new();

#[inline]
pub fn milliseconds() -> u64 {
    milliseconds_at(Instant::now())
}

/// Convert the actual observation instant, not its eventual publication time.
#[inline]
pub fn milliseconds_at(observed: Instant) -> u64 {
    let elapsed = observed.saturating_duration_since(*EPOCH.get_or_init(|| observed));
    (elapsed.as_millis().min(u128::from(u64::MAX - 1)) as u64) + 1
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn monotonic_epoch_never_decreases() {
        let first = milliseconds();
        let second = milliseconds();
        assert!(first > 0 && second >= first);
    }
    #[test]
    fn observation_timestamp_is_stable_after_delayed_publication() {
        let observed = Instant::now();
        let first = milliseconds_at(observed);
        std::thread::sleep(std::time::Duration::from_millis(15));
        assert_eq!(milliseconds_at(observed), first);
        assert!(milliseconds() > first);
    }
}
