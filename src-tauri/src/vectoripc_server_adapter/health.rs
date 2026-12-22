// Native Task VectorIPC listener health. No secrets, process identifiers,
// user metrics, application payloads, global registries, or native allocations.
//
// All hot-path writes are relaxed atomics. A Release publication of a terminal
// phase follows the terminal reason/error fields; Acquire phase reads make
// those fields visible without locks. Counters are monotonic and individually
// sampled, NOT a transactional cross-field snapshot.

use std::sync::atomic::{AtomicU32, AtomicU64, AtomicU8, Ordering};

// Internal, never published as a terminal phase. The winner of a CAS from
// Listening/Stopping to this sentinel exclusively owns terminal metadata.
// Observers map this to Stopping and redact incomplete terminal fields.
const PUBLISHING_TERMINAL: u8 = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum ListenerPhase {
    Listening = 1,
    Stopping = 2,
    Stopped = 3,
    Failed = 4,
}
impl ListenerPhase {
    fn from_raw(value: u8) -> Self {
        match value {
            1 => Self::Listening,
            2 => Self::Stopping,
            3 => Self::Stopped,
            5 => Self::Stopping, // terminal metadata is being published
            _ => Self::Failed,   // invalid/future state always fails closed
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum TerminalReason {
    None = 0,
    RequestedStop = 1,
    GenerationRevoked = 2,
    AcceptFailure = 3,
    WorkerSpawnFailure = 4,
    WorkerPanic = 5,
    ListenerPanic = 6,
}
impl TerminalReason {
    fn from_raw(value: u8) -> Self {
        match value {
            0 => Self::None,
            1 => Self::RequestedStop,
            2 => Self::GenerationRevoked,
            3 => Self::AcceptFailure,
            4 => Self::WorkerSpawnFailure,
            5 => Self::WorkerPanic,
            _ => Self::ListenerPanic,
        }
    }
}

/// Safe-to-expose native operational diagnostics. No credentials or request
/// arguments. A nonzero native status is meaningful only for AcceptFailure.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ListenerHealthSnapshot {
    pub phase: ListenerPhase,
    pub terminal_reason: TerminalReason,
    pub native_status: u32,
    pub native_phase: u32,
    pub native_platform_code: u32,
    /// Listener-loop progress across bounded accepts, timeouts, and full capacity.
    /// Compare two samples: a single Listening phase does not prove progress.
    pub accept_sequence: u64,
    /// Full-capacity loop iterations; NOT a count of distinct refused clients.
    pub capacity_saturated_polls: u64,
    pub channels_accepted: u64,
    pub channels_active: u32,
    pub channels_finished: u64,
    pub recoverable_accept_disconnects: u64,
    pub requests_dispatched: u64,
    pub responses_sent: u64,
    pub authentication_rejections: u64,
    pub invalid_frames: u64,
    pub oversized_responses: u64,
}

#[derive(Debug)]
pub(crate) struct ListenerHealth {
    phase: AtomicU8,
    terminal_reason: AtomicU8,
    native_status: AtomicU32,
    native_phase: AtomicU32,
    native_platform_code: AtomicU32,
    accept_sequence: AtomicU64,
    capacity_saturated_polls: AtomicU64,
    channels_accepted: AtomicU64,
    channels_active: AtomicU32,
    channels_finished: AtomicU64,
    recoverable_accept_disconnects: AtomicU64,
    requests_dispatched: AtomicU64,
    responses_sent: AtomicU64,
    authentication_rejections: AtomicU64,
    invalid_frames: AtomicU64,
    oversized_responses: AtomicU64,
}

impl Default for ListenerHealth {
    fn default() -> Self {
        Self {
            // Constructed only after a real synchronous native bind succeeds.
            phase: AtomicU8::new(ListenerPhase::Listening as u8),
            terminal_reason: AtomicU8::new(TerminalReason::None as u8),
            native_status: AtomicU32::new(0),
            native_phase: AtomicU32::new(0),
            native_platform_code: AtomicU32::new(0),
            accept_sequence: AtomicU64::new(0),
            capacity_saturated_polls: AtomicU64::new(0),
            channels_accepted: AtomicU64::new(0),
            channels_active: AtomicU32::new(0),
            channels_finished: AtomicU64::new(0),
            recoverable_accept_disconnects: AtomicU64::new(0),
            requests_dispatched: AtomicU64::new(0),
            responses_sent: AtomicU64::new(0),
            authentication_rejections: AtomicU64::new(0),
            invalid_frames: AtomicU64::new(0),
            oversized_responses: AtomicU64::new(0),
        }
    }
}

impl ListenerHealth {
    pub fn snapshot(&self) -> ListenerHealthSnapshot {
        // Acquire of the FINAL phase synchronizes with the sole publisher's
        // Release store, making the reason/status triplet coherent. During
        // the CAS-reserved intermediate state, report Stopping + no terminal
        // metadata, never a torn code or a falsely healthy Listening state.
        let raw_phase = self.phase.load(Ordering::Acquire);
        let phase = ListenerPhase::from_raw(raw_phase);
        let terminal =
            raw_phase == ListenerPhase::Stopped as u8 || raw_phase == ListenerPhase::Failed as u8;
        ListenerHealthSnapshot {
            phase,
            terminal_reason: if terminal {
                TerminalReason::from_raw(self.terminal_reason.load(Ordering::Relaxed))
            } else {
                TerminalReason::None
            },
            native_status: if terminal {
                self.native_status.load(Ordering::Relaxed)
            } else {
                0
            },
            native_phase: if terminal {
                self.native_phase.load(Ordering::Relaxed)
            } else {
                0
            },
            native_platform_code: if terminal {
                self.native_platform_code.load(Ordering::Relaxed)
            } else {
                0
            },
            accept_sequence: self.accept_sequence.load(Ordering::Relaxed),
            capacity_saturated_polls: self.capacity_saturated_polls.load(Ordering::Relaxed),
            channels_accepted: self.channels_accepted.load(Ordering::Relaxed),
            channels_active: self.channels_active.load(Ordering::Relaxed),
            channels_finished: self.channels_finished.load(Ordering::Relaxed),
            recoverable_accept_disconnects: self
                .recoverable_accept_disconnects
                .load(Ordering::Relaxed),
            requests_dispatched: self.requests_dispatched.load(Ordering::Relaxed),
            responses_sent: self.responses_sent.load(Ordering::Relaxed),
            authentication_rejections: self.authentication_rejections.load(Ordering::Relaxed),
            invalid_frames: self.invalid_frames.load(Ordering::Relaxed),
            oversized_responses: self.oversized_responses.load(Ordering::Relaxed),
        }
    }

    pub fn begin_stop(&self) {
        // Failure must remain sticky, including after the owner requests
        // shutdown, so the UI cannot misreport an unexpectedly dead server.
        let _ = self.phase.compare_exchange(
            ListenerPhase::Listening as u8,
            ListenerPhase::Stopping as u8,
            Ordering::AcqRel,
            Ordering::Acquire,
        );
    }

    /// Claim exclusive publication from an active/stop-requested phase.
    /// The first finalizer wins: later normal stops cannot overwrite failure,
    /// nor may two simultaneous faults tear the native error triplet.
    fn claim_terminal(&self) -> bool {
        let mut observed = self.phase.load(Ordering::Acquire);
        loop {
            if observed != ListenerPhase::Listening as u8
                && observed != ListenerPhase::Stopping as u8
            {
                return false;
            }
            match self.phase.compare_exchange_weak(
                observed,
                PUBLISHING_TERMINAL,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return true,
                Err(next) => observed = next,
            }
        }
    }

    pub fn stopped(&self, reason: TerminalReason) {
        if !self.claim_terminal() {
            return;
        }
        self.terminal_reason.store(reason as u8, Ordering::Relaxed);
        self.phase
            .store(ListenerPhase::Stopped as u8, Ordering::Release);
    }

    pub fn fail(
        &self,
        reason: TerminalReason,
        native_status: u32,
        native_phase: u32,
        os_code: u32,
    ) {
        if !self.claim_terminal() {
            return;
        }
        self.native_status.store(native_status, Ordering::Relaxed);
        self.native_phase.store(native_phase, Ordering::Relaxed);
        self.native_platform_code.store(os_code, Ordering::Relaxed);
        self.terminal_reason.store(reason as u8, Ordering::Relaxed);
        self.phase
            .store(ListenerPhase::Failed as u8, Ordering::Release);
    }

    /// Progress pulse from the listener itself, including timeout and full
    /// capacity passes. Saturates rather than wrapping and falsely appearing
    /// to lose progress at the u64 boundary.
    pub fn acceptor_pass(&self) {
        let _ = self
            .accept_sequence
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |old| {
                Some(old.saturating_add(1))
            });
    }
    pub fn capacity_saturated(&self) {
        let _ =
            self.capacity_saturated_polls
                .try_update(Ordering::Relaxed, Ordering::Relaxed, |old| {
                    Some(old.saturating_add(1))
                });
    }

    pub fn accepted(&self) {
        self.channels_accepted.fetch_add(1, Ordering::Relaxed);
    }
    pub fn entered(&self) {
        self.channels_active.fetch_add(1, Ordering::Relaxed);
    }
    pub fn exited(&self) {
        self.channels_active.fetch_sub(1, Ordering::Relaxed);
        self.channels_finished.fetch_add(1, Ordering::Relaxed);
    }
    pub fn recovered_disconnect(&self) {
        self.recoverable_accept_disconnects
            .fetch_add(1, Ordering::Relaxed);
    }
    pub fn dispatched(&self) {
        self.requests_dispatched.fetch_add(1, Ordering::Relaxed);
    }
    pub fn responded(&self) {
        self.responses_sent.fetch_add(1, Ordering::Relaxed);
    }
    pub fn rejected_auth(&self) {
        self.authentication_rejections
            .fetch_add(1, Ordering::Relaxed);
    }
    pub fn invalid_frame(&self) {
        self.invalid_frames.fetch_add(1, Ordering::Relaxed);
    }
    pub fn oversized_response(&self) {
        self.oversized_responses.fetch_add(1, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn terminal_failure_is_sticky_even_when_shutdown_is_requested() {
        let h = ListenerHealth::default();
        assert_eq!(h.snapshot().phase, ListenerPhase::Listening);
        h.recovered_disconnect();
        h.accepted();
        h.entered();
        h.dispatched();
        h.responded();
        h.exited();
        let s = h.snapshot();
        assert_eq!(s.channels_accepted, 1);
        assert_eq!(s.channels_active, 0);
        assert_eq!(s.channels_finished, 1);
        assert_eq!(s.requests_dispatched, 1);
        assert_eq!(s.responses_sent, 1);
        assert_eq!(s.recoverable_accept_disconnects, 1);
        h.fail(TerminalReason::AcceptFailure, 8, 4, 109);
        h.begin_stop();
        h.stopped(TerminalReason::RequestedStop);
        h.fail(TerminalReason::WorkerSpawnFailure, 0, 0, 0);
        let final_state = h.snapshot();
        assert_eq!(final_state.phase, ListenerPhase::Failed);
        assert_eq!(final_state.terminal_reason, TerminalReason::AcceptFailure);
        assert_eq!(
            (
                final_state.native_status,
                final_state.native_phase,
                final_state.native_platform_code
            ),
            (8, 4, 109)
        );
    }

    #[test]
    fn requested_shutdown_has_a_distinct_nonfailure_terminal_state() {
        let h = ListenerHealth::default();
        h.begin_stop();
        assert_eq!(h.snapshot().phase, ListenerPhase::Stopping);
        h.stopped(TerminalReason::RequestedStop);
        let s = h.snapshot();
        assert_eq!(s.phase, ListenerPhase::Stopped);
        assert_eq!(s.terminal_reason, TerminalReason::RequestedStop);
        assert_eq!(
            (s.native_status, s.native_phase, s.native_platform_code),
            (0, 0, 0)
        );
    }

    #[test]
    fn intermediate_terminal_publication_never_exposes_partial_metadata() {
        let h = ListenerHealth::default();
        h.phase.store(PUBLISHING_TERMINAL, Ordering::Release);
        h.native_status.store(13, Ordering::Relaxed);
        h.native_phase.store(4, Ordering::Relaxed);
        h.terminal_reason
            .store(TerminalReason::AcceptFailure as u8, Ordering::Relaxed);
        let interim = h.snapshot();
        assert_eq!(interim.phase, ListenerPhase::Stopping);
        assert_eq!(interim.terminal_reason, TerminalReason::None);
        assert_eq!(
            (
                interim.native_status,
                interim.native_phase,
                interim.native_platform_code
            ),
            (0, 0, 0)
        );
        h.native_platform_code.store(109, Ordering::Relaxed);
        h.phase
            .store(ListenerPhase::Failed as u8, Ordering::Release);
        let s = h.snapshot();
        assert_eq!(s.phase, ListenerPhase::Failed);
        assert_eq!(s.terminal_reason, TerminalReason::AcceptFailure);
        assert_eq!(
            (s.native_status, s.native_phase, s.native_platform_code),
            (13, 4, 109)
        );
    }

    #[test]
    fn simultaneous_failures_cannot_tear_terminal_error_triplets() {
        use std::sync::{Arc, Barrier};
        for _ in 0..180 {
            let health = Arc::new(ListenerHealth::default());
            let gate = Arc::new(Barrier::new(3));
            let h = Arc::clone(&health);
            let b = Arc::clone(&gate);
            let a = std::thread::spawn(move || {
                b.wait();
                h.fail(TerminalReason::AcceptFailure, 12, 4, 109);
            });
            let h = Arc::clone(&health);
            let b = Arc::clone(&gate);
            let c = std::thread::spawn(move || {
                b.wait();
                h.fail(TerminalReason::WorkerSpawnFailure, 42, 7, 5);
            });
            gate.wait();
            a.join().unwrap();
            c.join().unwrap();
            let s = health.snapshot();
            assert_eq!(s.phase, ListenerPhase::Failed);
            let tuple = (
                s.terminal_reason,
                s.native_status,
                s.native_phase,
                s.native_platform_code,
            );
            assert!(
                tuple == (TerminalReason::AcceptFailure, 12, 4, 109)
                    || tuple == (TerminalReason::WorkerSpawnFailure, 42, 7, 5),
                "torn terminal tuple: {tuple:?}"
            );
        }
    }

    #[test]
    fn racing_normal_stop_failure_and_stop_request_publish_one_terminal_outcome() {
        use std::sync::{Arc, Barrier};
        for _ in 0..180 {
            let health = Arc::new(ListenerHealth::default());
            let gate = Arc::new(Barrier::new(4));
            let h = Arc::clone(&health);
            let b = Arc::clone(&gate);
            let a = std::thread::spawn(move || {
                b.wait();
                h.begin_stop();
            });
            let h = Arc::clone(&health);
            let b = Arc::clone(&gate);
            let c = std::thread::spawn(move || {
                b.wait();
                h.stopped(TerminalReason::RequestedStop);
            });
            let h = Arc::clone(&health);
            let b = Arc::clone(&gate);
            let d = std::thread::spawn(move || {
                b.wait();
                h.fail(TerminalReason::ListenerPanic, 90, 10, 111);
            });
            gate.wait();
            a.join().unwrap();
            c.join().unwrap();
            d.join().unwrap();
            let s = health.snapshot();
            match s.phase {
                ListenerPhase::Stopped => {
                    assert_eq!(s.terminal_reason, TerminalReason::RequestedStop);
                    assert_eq!(
                        (s.native_status, s.native_phase, s.native_platform_code),
                        (0, 0, 0)
                    );
                }
                ListenerPhase::Failed => {
                    assert_eq!(s.terminal_reason, TerminalReason::ListenerPanic);
                    assert_eq!(
                        (s.native_status, s.native_phase, s.native_platform_code),
                        (90, 10, 111)
                    );
                }
                _ => panic!("publisher never finalized: {s:?}"),
            }
            health.begin_stop();
            assert_eq!(health.snapshot().phase, s.phase);
            assert_eq!(health.snapshot().terminal_reason, s.terminal_reason);
        }
    }

    #[test]
    fn concurrent_normal_stops_preserve_first_terminal_reason() {
        use std::sync::{Arc, Barrier};
        for _ in 0..120 {
            let health = Arc::new(ListenerHealth::default());
            let gate = Arc::new(Barrier::new(3));
            let a = Arc::clone(&health);
            let ba = Arc::clone(&gate);
            let ta = std::thread::spawn(move || {
                ba.wait();
                a.stopped(TerminalReason::RequestedStop);
            });
            let b = Arc::clone(&health);
            let bb = Arc::clone(&gate);
            let tb = std::thread::spawn(move || {
                bb.wait();
                b.stopped(TerminalReason::GenerationRevoked);
            });
            gate.wait();
            ta.join().unwrap();
            tb.join().unwrap();
            let s = health.snapshot();
            assert_eq!(s.phase, ListenerPhase::Stopped);
            assert!(matches!(
                s.terminal_reason,
                TerminalReason::RequestedStop | TerminalReason::GenerationRevoked
            ));
            assert_eq!(
                (s.native_status, s.native_phase, s.native_platform_code),
                (0, 0, 0)
            );
            health.fail(TerminalReason::ListenerPanic, 1, 2, 3);
            assert_eq!(
                health.snapshot(),
                s,
                "late error must not replace finalized stop"
            );
        }
    }

    #[test]
    fn accept_progress_and_capacity_counters_saturate_without_wrap() {
        let h = ListenerHealth::default();
        h.accept_sequence.store(u64::MAX - 1, Ordering::Relaxed);
        h.capacity_saturated_polls
            .store(u64::MAX - 1, Ordering::Relaxed);
        h.acceptor_pass();
        h.capacity_saturated();
        h.acceptor_pass();
        h.capacity_saturated();
        let s = h.snapshot();
        assert_eq!(s.accept_sequence, u64::MAX);
        assert_eq!(s.capacity_saturated_polls, u64::MAX);
        assert_eq!(s.channels_accepted, 0);
    }

    #[test]
    fn operational_counters_never_capture_application_payloads_or_tokens() {
        let h = ListenerHealth::default();
        h.rejected_auth();
        h.invalid_frame();
        h.oversized_response();
        let s = h.snapshot();
        assert_eq!(
            (
                s.authentication_rejections,
                s.invalid_frames,
                s.oversized_responses
            ),
            (1, 1, 1)
        );
        let debug = format!("{s:?}");
        assert!(!debug.contains("token"));
        assert!(!debug.contains("payload"));
        assert!(!debug.contains("secret"));
    }
}
