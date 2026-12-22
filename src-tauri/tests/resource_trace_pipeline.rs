//! Synthetic, offline bridge tests. No ETW logger or OS process is started.
#[path = "../src/resource_trace_correlation.rs"]
#[allow(dead_code)]
mod resource_trace_correlation;
#[path = "../src/resource_trace_pipeline.rs"]
#[allow(dead_code)]
mod resource_trace_pipeline;
use resource_trace_correlation::{DiskBinding, DiskCompletion, DiskDirection, DiskInitiation};
use resource_trace_pipeline::{
    Admission, DataQuality, FlushError, SourceEvidence, TracePipeline, ValidatedEvent,
    ValidatedEventKind,
};
fn proof() -> SourceEvidence {
    SourceEvidence {
        session_epoch: 50,
        clock_epoch: 500,
        user_opted_in: true,
        session_owned: true,
        disk_schema_verified: true,
        disk_initiation_schema_verified: true,
        thread_schema_verified: true,
        physical_disk_identity_verified: true,
        lost_event_reporting_verified: true,
    }
}
fn new() -> TracePipeline {
    TracePipeline::qualified(proof(), 256, 8 * 1024 * 1024).unwrap()
}
fn ev(at_ms: u64, kind: ValidatedEventKind) -> ValidatedEvent {
    ValidatedEvent {
        session_epoch: 50,
        clock_epoch: 500,
        at_ms,
        kind,
    }
}
fn device(at: u64, number: u32, generation: u64) -> ValidatedEvent {
    ev(
        at,
        ValidatedEventKind::Device(DiskBinding {
            disk_number: number,
            generation,
            physical_identity: format!("serial-{number}-{generation}"),
            verified_at_ms: at,
        }),
    )
}
fn start(at: u64, thread_id: u32, pid: u32, token: &str) -> ValidatedEvent {
    ev(
        at,
        ValidatedEventKind::ThreadStarted {
            thread_id,
            pid,
            creation_ticks: token.to_string(),
        },
    )
}
fn disk(
    at: u64,
    serial: u64,
    number: u32,
    generation: u64,
    thread_id: u32,
    direction: DiskDirection,
    bytes: u32,
) -> ValidatedEvent {
    ev(
        at,
        ValidatedEventKind::Disk(DiskCompletion {
            serial,
            at_ms: at,
            disk_number: number,
            disk_generation: generation,
            issuing_thread_id: thread_id,
            irp: serial,
            direction,
            transfer_bytes: bytes,
        }),
    )
}
/// Legacy accounting fixtures include a synthetic initiation immediately
/// preceding completion. Adversarial cases below use separate event records.
fn offer_disk(p: &mut TracePipeline, completion: ValidatedEvent) -> Admission {
    if let ValidatedEventKind::Disk(ref disk) = completion.kind {
        let at_ms = disk.at_ms.saturating_sub(1);
        p.offer(ev(
            at_ms,
            ValidatedEventKind::DiskInitiated(DiskInitiation {
                at_ms,
                irp: disk.irp,
                direction: disk.direction,
                issuing_thread_id: disk.issuing_thread_id,
            }),
        ));
    }
    p.offer(completion)
}
fn initiate(at_ms: u64, irp: u64, thread_id: u32, direction: DiskDirection) -> ValidatedEvent {
    ev(
        at_ms,
        ValidatedEventKind::DiskInitiated(DiskInitiation {
            at_ms,
            irp,
            issuing_thread_id: thread_id,
            direction,
        }),
    )
}
#[test]
fn no_live_source_is_constructed_by_default_or_without_all_evidence() {
    let mut config = proof();
    for incomplete in [
        SourceEvidence {
            session_epoch: 0,
            ..config
        },
        SourceEvidence {
            clock_epoch: 0,
            ..config
        },
        SourceEvidence {
            user_opted_in: false,
            ..config
        },
        SourceEvidence {
            session_owned: false,
            ..config
        },
        SourceEvidence {
            disk_schema_verified: false,
            ..config
        },
        SourceEvidence {
            disk_initiation_schema_verified: false,
            ..config
        },
        SourceEvidence {
            thread_schema_verified: false,
            ..config
        },
        SourceEvidence {
            physical_disk_identity_verified: false,
            ..config
        },
        SourceEvidence {
            lost_event_reporting_verified: false,
            ..config
        },
    ] {
        assert!(TracePipeline::qualified(incomplete, 256, 8 * 1024 * 1024).is_none());
    }
    config.user_opted_in = true;
    assert!(TracePipeline::qualified(config, 256, 8 * 1024 * 1024).is_some());
}
#[test]
fn idle_does_not_invent_measured_zeros_without_a_verified_heartbeat() {
    let mut p = new();
    assert_eq!(p.flush(100, 1100), Ok(0));
    assert_eq!(p.history_len(), 0);
    assert_eq!(p.samples_for_disk(1, 1).len(), 0);
    assert_eq!(p.measured_total(1, 1, DiskDirection::Read), None);
}
#[test]
fn qualified_disk_events_project_exact_per_device_process_rates() {
    let mut p = new();
    assert_eq!(p.offer(device(100, 1, 9)), Admission::Accepted);
    assert_eq!(
        p.offer(start(110, 15, 1234, "134000000000000011")),
        Admission::Accepted
    );
    assert_eq!(
        offer_disk(&mut p, disk(200, 1, 1, 9, 15, DiskDirection::Read, 8192)),
        Admission::Accepted
    );
    assert_eq!(
        offer_disk(&mut p, disk(250, 2, 1, 9, 15, DiskDirection::Write, 2048)),
        Admission::Accepted
    );
    assert_eq!(p.flush(100, 1100), Ok(1));
    let samples = p.samples_for_disk(1, 9);
    let s = samples[0];
    assert_eq!(s.from_ms, 100);
    assert_eq!(s.to_ms, 1100);
    assert_eq!(s.physical_identity, "serial-1-9");
    assert_eq!(s.read_bytes_per_sec, 8192.);
    assert_eq!(s.write_bytes_per_sec, 2048.);
    assert_eq!(s.processes.len(), 1);
    assert_eq!(s.processes[0].process.pid, 1234);
    assert_eq!(s.processes[0].bytes.read, 8192);
    assert_eq!(s.processes[0].bytes.write, 2048);
    assert_eq!(s.quality, DataQuality::Measured);
    assert_eq!(p.history_len(), 1);
    assert_eq!(p.measured_total(1, 9, DiskDirection::Read), Some(8192.));
    assert_eq!(p.queue_len(), 0);
}
#[test]
fn unmatched_thread_measured_disk_bytes_are_unattributed_not_silently_lost() {
    let mut p = new();
    p.offer(device(100, 1, 1));
    offer_disk(&mut p, disk(300, 1, 1, 1, 999, DiskDirection::Write, 4096));
    assert_eq!(p.flush(100, 1100), Ok(1));
    let s = p.samples_for_disk(1, 1)[0];
    assert_eq!(s.measured_bytes.write, 4096);
    assert_eq!(s.unattributed_bytes.write, 4096);
    assert_eq!(s.unattributed_write_bytes_per_sec, 4096.);
    assert_eq!(s.processes.len(), 0);
    assert_eq!(s.quality, DataQuality::Partial);
}
#[test]
fn replayed_other_session_or_clock_epoch_cannot_alter_this_source() {
    let mut p = new();
    let mut old = device(100, 1, 1);
    old.session_epoch = 49;
    assert_eq!(p.offer(old), Admission::IgnoredPreviousSession);
    let mut clock = device(100, 1, 1);
    clock.clock_epoch = 499;
    assert_eq!(p.offer(clock), Admission::IgnoredPreviousSession);
    assert_eq!(p.queue_len(), 0);
    assert_eq!(p.stats().previous_epoch_rejected, 2);
    assert_eq!(p.flush(100, 1100), Ok(0));
}
#[test]
fn malformed_records_mark_coverage_unknown_and_never_enter_graph_as_zero() {
    let mut p = new();
    assert_eq!(p.offer(device(100, 1, 1)), Admission::Accepted);
    let mut wrong = disk(140, 1, 1, 1, 5, DiskDirection::Read, 800);
    if let ValidatedEventKind::Disk(ref mut event) = wrong.kind {
        event.at_ms = 139;
    }
    assert_eq!(p.offer(wrong), Admission::RejectedInvalid);
    assert_eq!(
        offer_disk(&mut p, disk(150, 1, 1, 1, 5, DiskDirection::Write, 0)),
        Admission::RejectedInvalid
    );
    assert_eq!(
        p.offer(start(155, 5, 123, "134000000000000010")),
        Admission::Accepted
    );
    assert_eq!(
        offer_disk(&mut p, disk(200, 2, 1, 1, 5, DiskDirection::Read, 4000)),
        Admission::Accepted
    );
    assert_eq!(p.flush(100, 1100), Ok(1));
    let s = p.samples_for_disk(1, 1)[0];
    assert_eq!(s.measured_bytes.read, 4000);
    assert_eq!(s.lost_events, 2);
    assert_eq!(s.quality, DataQuality::Partial);
    assert_eq!(p.stats().invalid_events_rejected, 2);
}
#[test]
fn malformed_identity_strings_cannot_expand_bounded_pending_queue_memory() {
    let mut p = new();
    let oversized = start(100, 8, 123, &"9".repeat(80_000));
    assert_eq!(p.offer(oversized), Admission::RejectedInvalid);
    let mut long_device = device(110, 3, 1);
    if let ValidatedEventKind::Device(ref mut binding) = long_device.kind {
        binding.physical_identity = "x".repeat(80_000);
    }
    assert_eq!(p.offer(long_device), Admission::RejectedInvalid);
    assert_eq!(p.queue_len(), 0);
    assert_eq!(p.stats().invalid_events_rejected, 2);
    assert_eq!(p.flush(100, 1100), Ok(0));
}
#[test]
fn future_events_remain_queued_for_the_following_half_open_bucket() {
    let mut p = new();
    p.offer(device(100, 1, 1));
    p.offer(start(110, 5, 123, "134000000000000010"));
    offer_disk(&mut p, disk(999, 1, 1, 1, 5, DiskDirection::Read, 1000));
    offer_disk(&mut p, disk(1100, 2, 1, 1, 5, DiskDirection::Write, 2000));
    assert_eq!(p.flush(100, 1100), Ok(1));
    assert_eq!(p.queue_len(), 1);
    assert_eq!(p.samples_for_disk(1, 1)[0].measured_bytes.write, 0);
    assert_eq!(p.flush(1100, 2100), Ok(1));
    assert_eq!(p.queue_len(), 0);
    assert_eq!(p.samples_for_disk(1, 1).len(), 2);
    assert_eq!(p.samples_for_disk(1, 1)[1].measured_bytes.write, 2000);
    assert_eq!(p.flush(2100, 2100), Err(FlushError::InvalidInterval));
    assert_eq!(p.flush(2200, 3200), Err(FlushError::NonSequentialWindow));
}
#[test]
fn source_loss_erases_thread_bindings_until_fresh_verified_start() {
    let mut p = new();
    p.offer(device(100, 1, 1));
    p.offer(start(110, 5, 123, "134000000000000010"));
    offer_disk(&mut p, disk(150, 1, 1, 1, 5, DiskDirection::Read, 2000));
    p.offer(ev(160, ValidatedEventKind::ProducerLoss { lost: 1 }));
    offer_disk(&mut p, disk(170, 2, 1, 1, 5, DiskDirection::Read, 1000));
    assert_eq!(p.flush(100, 1100), Ok(1));
    let s = p.samples_for_disk(1, 1)[0];
    assert_eq!(s.processes[0].bytes.read, 2000);
    assert_eq!(s.unattributed_bytes.read, 1000);
    assert_eq!(s.lost_events, 1);
    assert_eq!(s.quality, DataQuality::Partial);
    p.offer(start(1110, 5, 123, "134000000000000010"));
    offer_disk(&mut p, disk(1200, 3, 1, 1, 5, DiskDirection::Read, 3000));
    assert_eq!(p.flush(1100, 2100), Ok(1));
    assert_eq!(p.samples_for_disk(1, 1)[1].quality, DataQuality::Measured);
}
#[test]
fn timestamp_regression_for_thread_events_prevents_stale_identity_reassignment() {
    let mut p = new();
    p.offer(device(100, 1, 1));
    p.offer(start(150, 5, 123, "134000000000000010"));
    offer_disk(&mut p, disk(180, 1, 1, 1, 5, DiskDirection::Read, 1000));
    p.offer(start(140, 5, 999, "134000000000000020"));
    offer_disk(&mut p, disk(200, 2, 1, 1, 5, DiskDirection::Read, 2000));
    assert_eq!(p.flush(100, 1100), Ok(1));
    let s = p.samples_for_disk(1, 1)[0];
    assert_eq!(s.processes[0].bytes.read, 1000);
    assert_eq!(s.unattributed_bytes.read, 2000);
    assert_eq!(s.quality, DataQuality::Partial);
    assert_eq!(p.stats().timestamp_regressions, 1);
}
#[test]
fn bounded_queue_overflow_discards_pending_before_processing_and_reports_loss() {
    let mut p = TracePipeline::qualified(proof(), 2, 1024 * 1024).unwrap();
    assert_eq!(p.offer(device(100, 1, 1)), Admission::Accepted);
    assert_eq!(
        p.offer(start(110, 5, 123, "134000000000000010")),
        Admission::Accepted
    );
    assert_eq!(
        p.offer(disk(120, 1, 1, 1, 5, DiskDirection::Read, 1000)),
        Admission::OverflowLost
    );
    assert_eq!(p.queue_len(), 0);
    assert_eq!(p.stats().discarded_queue_events, 3);
    assert_eq!(p.flush(100, 1100), Ok(0));
    assert_eq!(p.offer(device(1200, 1, 1)), Admission::Accepted);
    assert_eq!(
        p.offer(disk(1210, 2, 1, 1, 5, DiskDirection::Read, 2000)),
        Admission::Accepted
    );
    assert_eq!(p.flush(1100, 2100), Ok(1));
    let sample = p.samples_for_disk(1, 1)[0];
    assert_eq!(sample.quality, DataQuality::Partial);
    assert_eq!(
        sample.lost_events, 0,
        "loss belonged to the previous unobserved interval, not this later window"
    );
    assert_eq!(p.stats().discarded_queue_events, 3);
    assert_eq!(sample.processes.len(), 0);
}
#[test]
fn historical_samples_are_strictly_capped_by_count_and_estimated_heap_size() {
    let mut p = TracePipeline::qualified(proof(), 256, 1024).unwrap();
    p.offer(device(100, 1, 1));
    p.flush(100, 200).unwrap();
    for i in 0..400 {
        let begin = 200 + i * 1000;
        offer_disk(
            &mut p,
            disk(begin + 10, i + 1, 1, 1, 9, DiskDirection::Read, 256),
        );
        p.flush(begin, begin + 1000).unwrap();
        assert!(p.history_len() <= 360);
        assert!(p.history_bytes() <= 1024);
    }
    assert!(p.stats().samples_evicted > 0 || p.stats().samples_over_budget > 0);
}
#[test]
fn late_disk_completion_cannot_be_placed_into_an_unrelated_future_interval() {
    let mut p = new();
    p.offer(device(100, 1, 1));
    p.offer(start(110, 5, 123, "134000000000000010"));
    offer_disk(&mut p, disk(200, 1, 1, 1, 5, DiskDirection::Read, 1000));
    p.flush(100, 1100).unwrap();
    offer_disk(&mut p, disk(300, 2, 1, 1, 5, DiskDirection::Read, 4000));
    offer_disk(&mut p, disk(1200, 3, 1, 1, 5, DiskDirection::Read, 800));
    assert_eq!(p.flush(1100, 2100), Ok(1));
    let s = p.samples_for_disk(1, 1)[1];
    assert_eq!(s.measured_bytes.read, 800);
    assert_eq!(
        s.unattributed_bytes.read, 800,
        "late source event triggers loss, invalidating prior thread ownership"
    );
    assert_eq!(s.quality, DataQuality::Partial);
    assert_eq!(
        p.stats().late_events_rejected,
        2,
        "both the late initiation and completion are rejected, never rehomed"
    );
}

#[test]
fn wire_sample_preserves_lossless_process_generation_and_declares_physical_scope() {
    let mut p = new();
    p.offer(device(100, 7, 3));
    p.offer(start(110, 77, 3210, "134000000000000001"));
    offer_disk(&mut p, disk(130, 1, 7, 3, 77, DiskDirection::Read, 1024));
    p.flush(100, 1100).unwrap();
    let v = serde_json::to_value(p.samples_for_disk(7, 3)[0]).unwrap();
    assert_eq!(v["diskNumber"], 7);
    assert_eq!(v["physicalIdentity"], "serial-7-3");
    assert_eq!(v["generation"], 3);
    assert_eq!(v["fromMs"], 100);
    assert_eq!(v["toMs"], 1100);
    assert_eq!(v["quality"], "measured");
    assert_eq!(v["measuredBytes"]["read"], 1024);
    assert_eq!(
        v["processes"][0]["process"]["creationTicks"],
        "134000000000000001"
    );
    assert_eq!(v["processes"][0]["readBytesPerSec"], 1024.);
    assert!(v["processes"][0]["process"].get("name").is_none());
    assert!(
        v.get("activeTimePercent").is_none(),
        "disk throughput is not a fabricated per-process busy-time percentage"
    );
}

#[test]
fn physical_device_replacement_preserves_separate_generations_in_one_time_window() {
    let mut p = new();
    p.offer(device(100, 4, 1));
    p.offer(start(105, 15, 123, "134000000000000011"));
    offer_disk(&mut p, disk(110, 1, 4, 1, 15, DiskDirection::Read, 512));
    p.offer(device(120, 4, 2));
    offer_disk(&mut p, disk(130, 2, 4, 2, 15, DiskDirection::Write, 256));
    assert_eq!(p.flush(100, 1100), Ok(2));
    let old = p.samples_for_disk(4, 1);
    let new = p.samples_for_disk(4, 2);
    assert_eq!(old.len(), 1);
    assert_eq!(new.len(), 1);
    assert_eq!(old[0].physical_identity, "serial-4-1");
    assert_eq!(new[0].physical_identity, "serial-4-2");
    assert_eq!(old[0].measured_bytes.read, 512);
    assert_eq!(old[0].measured_bytes.write, 0);
    assert_eq!(new[0].measured_bytes.read, 0);
    assert_eq!(new[0].measured_bytes.write, 256);
}
#[test]
fn removed_disk_keeps_measured_interval_before_disconnection() {
    let mut p = new();
    p.offer(device(100, 8, 1));
    offer_disk(&mut p, disk(110, 1, 8, 1, 500, DiskDirection::Read, 256));
    p.offer(ev(
        150,
        ValidatedEventKind::DeviceRemoved { disk_number: 8 },
    ));
    assert_eq!(p.flush(100, 1100), Ok(1));
    assert_eq!(p.samples_for_disk(8, 1)[0].measured_bytes.read, 256);
    assert_eq!(p.samples_for_disk(8, 1)[0].unattributed_bytes.read, 256);
    assert_eq!(p.samples_for_disk(8, 2).len(), 0);
}
#[test]
fn extreme_device_generation_churn_is_bounded_not_silently_merged() {
    let mut p = new();
    for generation in 1..=18u64 {
        let time = 100 + generation * 10;
        p.offer(device(time, 9, generation));
        offer_disk(
            &mut p,
            disk(
                time + 1,
                generation,
                9,
                generation,
                100,
                DiskDirection::Read,
                128,
            ),
        );
    }
    assert_eq!(p.flush(100, 1100), Ok(17));
    assert_eq!(p.stats().retired_device_windows_discarded, 1);
    assert_eq!(p.samples_for_disk(9, 1).len(), 1);
    assert!(p.samples_for_disk(9, 17).is_empty());
    assert_eq!(p.samples_for_disk(9, 18).len(), 1);
}
#[test]
fn async_io_owner_is_frozen_at_init_even_if_the_tid_is_recycled_before_completion() {
    let mut p = new();
    p.offer(device(100, 1, 1));
    p.offer(start(110, 17, 500, "134000000000000001"));
    p.offer(initiate(120, 201, 17, DiskDirection::Read));
    p.offer(ev(
        130,
        ValidatedEventKind::ThreadEnded {
            thread_id: 17,
            pid: 500,
        },
    ));
    p.offer(start(140, 17, 600, "134000000000000002"));
    let mut completed = disk(150, 1, 1, 1, 17, DiskDirection::Read, 4096);
    if let ValidatedEventKind::Disk(ref mut data) = completed.kind {
        data.irp = 201;
    }
    p.offer(completed);
    assert_eq!(p.flush(100, 1100), Ok(1));
    let sample = p.samples_for_disk(1, 1)[0];
    assert_eq!(sample.processes.len(), 1);
    assert_eq!(sample.processes[0].process.pid, 500);
    assert_eq!(sample.processes[0].bytes.read, 4096);
    assert_eq!(sample.quality, DataQuality::Measured);
}
#[test]
fn completion_without_verified_initiation_does_not_infer_owner_from_known_tid() {
    let mut p = new();
    p.offer(device(100, 1, 1));
    p.offer(start(110, 17, 500, "134000000000000001"));
    p.offer(disk(150, 1, 1, 1, 17, DiskDirection::Read, 4096));
    assert_eq!(p.flush(100, 1100), Ok(1));
    let sample = p.samples_for_disk(1, 1)[0];
    assert_eq!(sample.processes.len(), 0);
    assert_eq!(sample.unattributed_bytes.read, 4096);
    assert_eq!(sample.quality, DataQuality::Partial);
}
#[test]
fn source_loss_between_io_init_and_completion_invalidates_old_owner() {
    let mut p = new();
    p.offer(device(100, 1, 1));
    p.offer(start(110, 17, 500, "134000000000000001"));
    p.offer(initiate(120, 201, 17, DiskDirection::Read));
    p.offer(ev(130, ValidatedEventKind::ProducerLoss { lost: 1 }));
    let mut completed = disk(150, 1, 1, 1, 17, DiskDirection::Read, 4096);
    if let ValidatedEventKind::Disk(ref mut data) = completed.kind {
        data.irp = 201;
    }
    p.offer(completed);
    assert_eq!(p.flush(100, 1100), Ok(1));
    let sample = p.samples_for_disk(1, 1)[0];
    assert_eq!(sample.processes.len(), 0);
    assert_eq!(sample.unattributed_bytes.read, 4096);
    assert_eq!(sample.lost_events, 1);
}
#[test]
fn unverified_or_invalid_initiation_is_never_accepted_as_process_evidence() {
    let mut p = new();
    let mut broken = initiate(120, 0, 17, DiskDirection::Read);
    assert_eq!(p.offer(broken.clone()), Admission::RejectedInvalid);
    if let ValidatedEventKind::DiskInitiated(ref mut start) = broken.kind {
        start.irp = 300;
        start.at_ms = 119;
    }
    assert_eq!(p.offer(broken), Admission::RejectedInvalid);
    assert_eq!(p.queue_len(), 0);
    assert_eq!(p.stats().invalid_events_rejected, 2);
}
