//! Offline-only trace-correlation contract tests; no ETW sessions or OS mutation.
#[path = "../src/resource_trace_correlation.rs"]
mod core;
use core::{
    Decision, DiskBinding, DiskCompletion, DiskDirection, DiskInitiation, ExactProcess,
    InterfaceCapability, TraceCorrelation, UnknownReason, interface_capability,
};
fn binding(number: u32, generation: u64) -> DiskBinding {
    DiskBinding {
        disk_number: number,
        generation,
        physical_identity: format!("verified-device-{generation}"),
        verified_at_ms: 100,
    }
}
fn read(serial: u64, at_ms: u64, disk: u32, generation: u64, tid: u32) -> DiskCompletion {
    DiskCompletion {
        serial,
        at_ms,
        disk_number: disk,
        disk_generation: generation,
        direction: DiskDirection::Read,
        transfer_bytes: 8192,
        issuing_thread_id: tid,
        irp: serial,
    }
}
fn write(serial: u64, at_ms: u64, disk: u32, generation: u64, tid: u32) -> DiskCompletion {
    DiskCompletion {
        direction: DiskDirection::Write,
        transfer_bytes: 4096,
        ..read(serial, at_ms, disk, generation, tid)
    }
}
/// Legacy accounting test fixture provides a synthetic initiation just before
/// each completion. The adversarial tests below call the two events separately
/// to prove asynchronous TID reuse cannot remap an already-issued IRP.
fn record(state: &mut TraceCorrelation, event: DiskCompletion) -> Decision {
    state.record_initiation(DiskInitiation {
        at_ms: event.at_ms.saturating_sub(1),
        irp: event.irp,
        direction: event.direction,
        issuing_thread_id: event.issuing_thread_id,
    });
    state.record_disk(event)
}
#[test]
fn verified_disk_and_exact_thread_generation_are_required() {
    let mut state = TraceCorrelation::default();
    assert!(state.register_disk(binding(3, 7)));
    state.thread_started(55, 3210, "134000000000000001", 110);
    assert_eq!(
        record(&mut state, read(1, 140, 3, 7, 55)),
        Decision::Attributed
    );
    assert_eq!(
        record(&mut state, write(2, 160, 3, 7, 999)),
        Decision::Unattributed(UnknownReason::MissingThread)
    );
    let w = state.disk_window(3).unwrap();
    assert_eq!(w.measured.read, 8192);
    assert_eq!(w.measured.write, 4096);
    assert_eq!(w.unattributed.write, 4096);
    assert_eq!(w.process_bytes.len(), 1);
    assert_eq!(w.process_bytes.iter().next().unwrap().0.pid, 3210);
    assert!(!w.fully_attributed());
    assert_eq!(state.drain_windows().len(), 1);
    assert!(state.disk_window(3).is_none());
    assert_eq!(
        record(&mut state, read(3, 170, 3, 7, 55)),
        Decision::Attributed
    );
}
#[test]
fn unknown_and_hotplugged_disk_generations_never_share_attribution() {
    let mut state = TraceCorrelation::default();
    state.thread_started(5, 100, "134000000000000002", 101);
    assert_eq!(
        record(&mut state, read(1, 125, 5, 1, 5)),
        Decision::Unattributed(UnknownReason::UnknownDisk)
    );
    assert!(state.disk_window(5).is_none());
    assert!(!state.register_disk(DiskBinding {
        disk_number: 5,
        generation: 0,
        physical_identity: "".into(),
        verified_at_ms: 0
    }));
    assert!(state.register_disk(binding(5, 1)));
    assert_eq!(
        record(&mut state, read(2, 130, 5, 1, 5)),
        Decision::Attributed
    );
    assert!(state.register_disk(binding(5, 2)));
    assert!(state.disk_window(5).is_none());
    assert_eq!(
        record(&mut state, read(3, 140, 5, 1, 5)),
        Decision::Unattributed(UnknownReason::DeviceGenerationChanged)
    );
    assert!(state.disk_window(5).is_none());
    assert_eq!(
        record(&mut state, read(4, 150, 5, 2, 5)),
        Decision::Attributed
    );
    assert_eq!(state.disk_window(5).unwrap().disk_generation, 2);
    assert_eq!(state.stats().scope_resets, 1);
}
#[test]
fn thread_and_pid_reuse_do_not_merge_unrelated_processes() {
    let mut state = TraceCorrelation::default();
    assert!(state.register_disk(binding(0, 1)));
    state.thread_started(8, 1500, "134000000000000010", 100);
    assert_eq!(
        record(&mut state, read(1, 110, 0, 1, 8)),
        Decision::Attributed
    );
    state.thread_ended(8, 1500, 120);
    state.thread_started(8, 1500, "134000000000000011", 130);
    assert_eq!(
        record(&mut state, write(2, 140, 0, 1, 8)),
        Decision::Attributed
    );
    assert_eq!(state.disk_window(0).unwrap().process_bytes.len(), 2);
    assert_eq!(
        record(&mut state, read(3, 115, 0, 1, 8)),
        Decision::Unattributed(UnknownReason::EventReordered)
    );
}
#[test]
fn overlapping_thread_start_remains_unresolved_after_end() {
    let mut state = TraceCorrelation::default();
    assert!(state.register_disk(binding(1, 1)));
    state.thread_started(8, 1500, "134000000000000001", 101);
    state.thread_started(8, 2000, "134000000000000002", 110);
    assert_eq!(
        record(&mut state, read(1, 115, 1, 1, 8)),
        Decision::Unattributed(UnknownReason::AmbiguousThread)
    );
    state.thread_ended(8, 2000, 120);
    state.thread_started(8, 2000, "134000000000000002", 125);
    assert_eq!(
        record(&mut state, read(2, 130, 1, 1, 8)),
        Decision::Unattributed(UnknownReason::AmbiguousThread)
    );
}
#[test]
fn missing_birth_token_and_early_thread_event_remain_unattributed() {
    let mut state = TraceCorrelation::default();
    assert!(state.register_disk(binding(1, 1)));
    state.thread_started(5, 42, "", 110);
    assert_eq!(
        record(&mut state, read(1, 125, 1, 1, 5)),
        Decision::Unattributed(UnknownReason::UnknownProcessIdentity)
    );
    state.thread_started(6, 0, "134000000000000013", 110);
    assert_eq!(
        record(&mut state, read(2, 130, 1, 1, 6)),
        Decision::Unattributed(UnknownReason::UnknownProcessIdentity)
    );
    state.thread_started(7, 100, "134000000000000012", 170);
    assert_eq!(
        record(&mut state, read(3, 140, 1, 1, 7)),
        Decision::Unattributed(UnknownReason::BeforeThreadStart)
    );
    assert!(ExactProcess::parse(1, "18446744073709551616").is_none());
}
#[test]
fn duplicate_serials_and_gaps_do_not_double_count_or_claim_full_coverage() {
    let mut state = TraceCorrelation::default();
    assert!(state.register_disk(binding(1, 1)));
    state.thread_started(10, 1, "134000000000000040", 101);
    assert_eq!(
        record(&mut state, read(1, 115, 1, 1, 10)),
        Decision::Attributed
    );
    assert_eq!(
        record(&mut state, read(1, 115, 1, 1, 10)),
        Decision::IgnoredDuplicate
    );
    assert_eq!(
        record(&mut state, read(4, 150, 1, 1, 10)),
        Decision::Attributed
    );
    assert_eq!(state.disk_window(1).unwrap().measured.read, 16384);
    assert_eq!(state.stats().disk_events_duplicate, 1);
    assert_eq!(state.stats().producer_lost_events, 2);
    assert!(!state.disk_window(1).unwrap().fully_attributed());
    state.note_event_loss(5);
    assert_eq!(state.stats().producer_lost_events, 7);
}
#[test]
fn bounded_thread_and_process_history_safely_degrades_unknown_events() {
    let mut state = TraceCorrelation::with_limits(1, 1);
    assert!(state.register_disk(binding(1, 1)));
    state.thread_started(10, 100, "134000000000000050", 101);
    state.thread_started(20, 200, "134000000000000060", 102);
    assert_eq!(state.stats().thread_records_evicted, 1);
    assert_eq!(
        record(&mut state, read(1, 120, 1, 1, 10)),
        Decision::Unattributed(UnknownReason::MissingThread)
    );
    assert_eq!(
        record(&mut state, read(2, 130, 1, 1, 20)),
        Decision::Attributed
    );
    state.thread_ended(20, 200, 131);
    state.thread_started(30, 300, "134000000000000070", 132);
    assert_eq!(
        record(&mut state, read(3, 140, 1, 1, 30)),
        Decision::Unattributed(UnknownReason::CapacityExceeded)
    );
    assert_eq!(state.disk_window(1).unwrap().measured.read, 3 * 8192);
    assert_eq!(state.disk_window(1).unwrap().unattributed.read, 2 * 8192);
    assert_eq!(state.disk_window(1).unwrap().process_bytes.len(), 1);
}
#[test]
fn event_loss_qualifies_only_its_own_window_not_every_future_window() {
    let mut state = TraceCorrelation::default();
    assert!(state.register_disk(binding(8, 1)));
    state.thread_started(42, 812, "134000000000000100", 101);
    assert_eq!(
        record(&mut state, read(1, 120, 8, 1, 42)),
        Decision::Attributed
    );
    state.note_event_loss(1);
    assert_eq!(state.disk_window(8).unwrap().lost_events, 1);
    assert!(!state.disk_window(8).unwrap().fully_attributed());
    let finished = state.drain_windows();
    assert_eq!(finished[0].lost_events, 1);
    assert_eq!(
        record(&mut state, read(2, 150, 8, 1, 42)),
        Decision::Unattributed(UnknownReason::MissingThread),
        "lost thread End/Start events invalidate old process association"
    );
    assert_eq!(state.disk_window(8).unwrap().lost_events, 0);
    assert!(!state.disk_window(8).unwrap().fully_attributed());
    assert_eq!(state.stats().thread_associations_invalidated, 1);
    state.drain_windows();
    state.thread_started(42, 812, "134000000000000100", 160);
    assert_eq!(
        record(&mut state, read(3, 175, 8, 1, 42)),
        Decision::Attributed,
        "fresh validated lifecycle evidence restores attribution"
    );
    assert!(state.disk_window(8).unwrap().fully_attributed());
    assert_eq!(
        state.stats().producer_lost_events,
        1,
        "cumulative diagnostics must survive per-window reset"
    );
}
#[test]
fn disk_before_verified_clock_and_forget_disk_fail_closed() {
    let mut state = TraceCorrelation::default();
    assert!(state.register_disk(binding(8, 1)));
    state.thread_started(42, 812, "134000000000000100", 101);
    assert_eq!(
        record(&mut state, read(1, 50, 8, 1, 42)),
        Decision::Unattributed(UnknownReason::UnverifiedClock)
    );
    assert!(state.disk_window(8).is_none());
    assert_eq!(
        record(&mut state, read(2, 150, 8, 1, 42)),
        Decision::Attributed
    );
    assert_eq!(
        state.disk_window(8).unwrap().physical_identity,
        "verified-device-1"
    );
    state.forget_disk(8);
    assert!(state.disk_window(8).is_none());
    assert_eq!(
        record(&mut state, read(3, 175, 8, 1, 42)),
        Decision::Unattributed(UnknownReason::UnknownDisk)
    );
}
#[test]
fn conflicting_or_older_physical_inventory_is_rejected_not_used_as_truth() {
    let mut state = TraceCorrelation::default();
    assert!(state.register_disk(binding(3, 5)));
    let before = DiskBinding {
        disk_number: 3,
        generation: 4,
        physical_identity: "verified-device-4".into(),
        verified_at_ms: 100,
    };
    assert!(
        !state.register_disk(before),
        "older generation cannot roll back a newer physical device"
    );
    let contradictory = DiskBinding {
        disk_number: 3,
        generation: 5,
        physical_identity: "different-device".into(),
        verified_at_ms: 100,
    };
    assert!(
        !state.register_disk(contradictory),
        "same generation with different disk identity is contradictory evidence"
    );
    assert!(
        !state.register_disk(DiskBinding {
            disk_number: 3,
            generation: 5,
            physical_identity: "verified-device-5".into(),
            verified_at_ms: 99,
        }),
        "source verification timestamps cannot regress"
    );
    state.thread_started(5, 100, "134000000000000001", 101);
    assert_eq!(
        record(&mut state, read(1, 150, 3, 5, 5)),
        Decision::Attributed
    );
    assert_eq!(
        state.disk_window(3).unwrap().physical_identity,
        "verified-device-5"
    );
}
#[test]
fn repeated_identical_thread_start_does_not_evict_a_live_mapping() {
    let mut state = TraceCorrelation::with_limits(1, 4);
    assert!(state.register_disk(binding(2, 1)));
    for _ in 0..1000 {
        state.thread_started(7, 108, "134000000000000011", 110);
    }
    assert_eq!(state.stats().thread_records_evicted, 0);
    assert_eq!(
        record(&mut state, read(1, 150, 2, 1, 7)),
        Decision::Attributed
    );
    assert_eq!(state.disk_window(2).unwrap().process_bytes.len(), 1);
}
#[test]
fn physical_disk_read_write_must_remain_separate_between_devices() {
    let mut state = TraceCorrelation::default();
    assert!(state.register_disk(binding(1, 1)));
    assert!(state.register_disk(binding(2, 2)));
    state.thread_started(7, 108, "134000000000000011", 110);
    assert_eq!(
        record(&mut state, read(1, 120, 1, 1, 7)),
        Decision::Attributed
    );
    assert_eq!(
        record(&mut state, write(2, 130, 2, 2, 7)),
        Decision::Attributed
    );
    assert_eq!(
        record(&mut state, read(3, 140, 2, 2, 99)),
        Decision::Unattributed(UnknownReason::MissingThread)
    );
    let a = state.disk_window(1).unwrap();
    let b = state.disk_window(2).unwrap();
    assert_eq!(a.measured.read, 8192);
    assert_eq!(a.measured.write, 0);
    assert_eq!(b.measured.read, 8192);
    assert_eq!(b.measured.write, 4096);
    assert_eq!(b.unattributed.read, 8192);
    assert_eq!(a.unattributed.read, 0);
}
#[test]
fn invalid_observations_mark_interval_partial_not_measured_zero() {
    let mut state = TraceCorrelation::default();
    assert!(state.register_disk(binding(1, 1)));
    state.thread_started(7, 108, "134000000000000011", 110);
    assert_eq!(
        record(
            &mut state,
            DiskCompletion {
                transfer_bytes: 0,
                ..read(1, 120, 1, 1, 7)
            }
        ),
        Decision::Unattributed(UnknownReason::InvalidEvent)
    );
    assert_eq!(
        record(&mut state, read(2, 140, 1, 1, 7)),
        Decision::Attributed
    );
    let w = state.disk_window(1).unwrap();
    assert_eq!(w.lost_events, 1);
    assert_eq!(w.measured.read, 8192);
    assert!(!w.fully_attributed());
    assert_eq!(state.stats().disk_events_invalid, 1);
}
fn init_io(
    state: &mut TraceCorrelation,
    irp: u64,
    at_ms: u64,
    tid: u32,
    direction: DiskDirection,
) -> bool {
    state.record_initiation(DiskInitiation {
        irp,
        at_ms,
        issuing_thread_id: tid,
        direction,
    })
}
#[test]
fn asynchronous_completion_uses_identity_at_initiation_not_recycled_thread_id() {
    let mut state = TraceCorrelation::default();
    state.register_disk(binding(1, 1));
    state.thread_started(17, 500, "134000000000000001", 110);
    assert!(init_io(&mut state, 81, 120, 17, DiskDirection::Read));
    state.thread_ended(17, 500, 130);
    state.thread_started(17, 600, "134000000000000002", 140);
    assert_eq!(
        state.record_disk(DiskCompletion {
            irp: 81,
            ..read(1, 160, 1, 1, 17)
        }),
        Decision::Attributed
    );
    let window = state.disk_window(1).unwrap();
    assert_eq!(window.process_bytes.len(), 1);
    assert_eq!(
        window.process_bytes.keys().next().unwrap().pid,
        500,
        "late completion must belong to the original issuer, never the recycled TID"
    );
    assert_eq!(window.unattributed.read, 0);
}
#[test]
fn completion_without_matching_initiation_is_unattributed_even_with_known_thread() {
    let mut state = TraceCorrelation::default();
    state.register_disk(binding(1, 1));
    state.thread_started(17, 500, "134000000000000001", 110);
    assert_eq!(
        state.record_disk(read(1, 150, 1, 1, 17)),
        Decision::Unattributed(UnknownReason::MissingInitiation)
    );
    assert_eq!(state.disk_window(1).unwrap().measured.read, 8192);
    assert_eq!(state.disk_window(1).unwrap().process_bytes.len(), 0);
    assert_eq!(state.stats().completions_without_init, 1);
}
#[test]
fn overlapping_irp_starts_cannot_assign_completion_to_either_process() {
    let mut state = TraceCorrelation::default();
    state.register_disk(binding(1, 1));
    state.thread_started(17, 500, "134000000000000001", 110);
    state.thread_started(18, 600, "134000000000000002", 115);
    assert!(init_io(&mut state, 77, 120, 17, DiskDirection::Read));
    assert!(!init_io(&mut state, 77, 125, 18, DiskDirection::Read));
    assert_eq!(
        state.record_disk(DiskCompletion {
            irp: 77,
            ..read(1, 140, 1, 1, 17)
        }),
        Decision::Unattributed(UnknownReason::AmbiguousInitiation)
    );
    assert_eq!(state.stats().inflight_ambiguities, 1);
    assert_eq!(state.disk_window(1).unwrap().unattributed.read, 8192);
}
#[test]
fn identical_irp_initiations_are_not_assumed_to_be_duplicate_events() {
    let mut state = TraceCorrelation::default();
    state.register_disk(binding(1, 1));
    state.thread_started(17, 500, "134000000000000001", 110);
    assert!(init_io(&mut state, 90, 120, 17, DiskDirection::Read));
    assert!(
        !init_io(&mut state, 90, 120, 17, DiskDirection::Read),
        "same-millisecond IRP reuse is indistinguishable from a duplicate trace event"
    );
    assert_eq!(
        state.record_disk(DiskCompletion {
            irp: 90,
            ..read(1, 150, 1, 1, 17)
        }),
        Decision::Unattributed(UnknownReason::AmbiguousInitiation)
    );
    assert!(init_io(&mut state, 90, 160, 17, DiskDirection::Read));
    assert_eq!(
        state.record_disk(DiskCompletion {
            irp: 90,
            ..read(2, 180, 1, 1, 17)
        }),
        Decision::Attributed
    );
}
#[test]
fn wrong_irp_direction_and_tid_cannot_use_valid_but_unrelated_initiation() {
    let mut state = TraceCorrelation::default();
    state.register_disk(binding(1, 1));
    state.thread_started(17, 500, "134000000000000001", 110);
    assert!(init_io(&mut state, 101, 120, 17, DiskDirection::Read));
    assert_eq!(
        state.record_disk(DiskCompletion {
            irp: 101,
            ..write(1, 140, 1, 1, 17)
        }),
        Decision::Unattributed(UnknownReason::InitiationMismatch)
    );
    assert!(init_io(&mut state, 102, 150, 17, DiskDirection::Read));
    assert_eq!(
        state.record_disk(DiskCompletion {
            irp: 102,
            ..read(2, 170, 1, 1, 99)
        }),
        Decision::Unattributed(UnknownReason::InitiationMismatch)
    );
    assert_eq!(state.disk_window(1).unwrap().process_bytes.len(), 0);
}
#[test]
fn producer_loss_clears_pending_irp_ownership_as_well_as_thread_identity() {
    let mut state = TraceCorrelation::default();
    state.register_disk(binding(1, 1));
    state.thread_started(17, 500, "134000000000000001", 110);
    assert!(init_io(&mut state, 121, 120, 17, DiskDirection::Read));
    state.note_event_loss(1);
    assert_eq!(
        state.record_disk(DiskCompletion {
            irp: 121,
            ..read(1, 145, 1, 1, 17)
        }),
        Decision::Unattributed(UnknownReason::MissingInitiation)
    );
    assert_eq!(state.stats().inflight_invalidated_by_loss, 1);
    assert_eq!(state.disk_window(1).unwrap().process_bytes.len(), 0);
}
#[test]
fn bounded_irp_cache_evicts_old_requests_without_assigning_new_completions() {
    let mut state = TraceCorrelation::with_limits_and_irps(4, 4, 1);
    state.register_disk(binding(1, 1));
    state.thread_started(17, 500, "134000000000000001", 110);
    assert!(init_io(&mut state, 130, 120, 17, DiskDirection::Read));
    assert!(init_io(&mut state, 131, 121, 17, DiskDirection::Read));
    assert_eq!(state.stats().inflight_evictions, 1);
    assert_eq!(
        state.record_disk(DiskCompletion {
            irp: 130,
            ..read(1, 145, 1, 1, 17)
        }),
        Decision::Unattributed(UnknownReason::MissingInitiation)
    );
    assert_eq!(
        state.record_disk(DiskCompletion {
            irp: 131,
            ..read(2, 150, 1, 1, 17)
        }),
        Decision::Attributed
    );
    assert_eq!(state.disk_window(1).unwrap().unattributed.read, 8192);
}
#[test]
fn absent_thread_at_initiation_cannot_be_backfilled_by_later_start() {
    let mut state = TraceCorrelation::default();
    state.register_disk(binding(1, 1));
    assert!(init_io(&mut state, 140, 120, 17, DiskDirection::Read));
    state.thread_started(17, 500, "134000000000000001", 130);
    assert_eq!(
        state.record_disk(DiskCompletion {
            irp: 140,
            ..read(1, 150, 1, 1, 17)
        }),
        Decision::Unattributed(UnknownReason::MissingThread)
    );
}
#[test]
fn disk_replacement_during_outstanding_irp_keeps_new_device_bytes_unattributed() {
    let mut state = TraceCorrelation::default();
    state.register_disk(binding(1, 1));
    state.thread_started(17, 500, "134000000000000001", 110);
    assert!(init_io(&mut state, 300, 120, 17, DiskDirection::Read));
    state.register_disk(DiskBinding {
        disk_number: 1,
        generation: 2,
        physical_identity: "verified-device-2".into(),
        verified_at_ms: 130,
    });
    assert_eq!(
        state.record_disk(DiskCompletion {
            irp: 300,
            ..read(1, 150, 1, 2, 17)
        }),
        Decision::Unattributed(UnknownReason::InitiationMismatch)
    );
    assert_eq!(state.disk_window(1).unwrap().measured.read, 8192);
    assert_eq!(state.disk_window(1).unwrap().unattributed.read, 8192);
}
#[test]
fn adapter_attribution_remains_gated_without_independent_interface_evidence() {
    assert_eq!(interface_capability(), InterfaceCapability::Unverified);
    // The disk event input intentionally carries neither an ETW header PID
    // nor a network interface. Neither is evidence of NIC-scoped traffic.
}
