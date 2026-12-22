# TASK Resource Composition — Disk / Network Trace Evidence and Qualification

> Status: **offline trace correlation and bounded interval projection compiled but dormant; NO live ETW collector or device-scoped process graph.**
> Date: 2026-12-01. Governing: [RESOURCE_COMPOSITION_PLAN.md](RESOURCE_COMPOSITION_PLAN.md), [RESOURCE_COMPOSITION_STYLE_SPEC.md](RESOURCE_COMPOSITION_STYLE_SPEC.md), and [../STYLE_GUIDE.md](../STYLE_GUIDE.md).
> This document is NOT authorization to start ETW, elevate, alter IFEO, mutate user processes, build an installer, capture packet payloads or publish data.

## Implemented and tested

**src-tauri/src/resource_trace_correlation.rs** is a pure Rust offline core, with **src-tauri/tests/resource_trace_correlation.rs** as its isolated executable test harness. **src-tauri/src/resource_trace_pipeline.rs** is a bounded, offline event admission and interval projection layer with **src-tauri/tests/resource_trace_pipeline.rs** as its test harness. They perform no ETW calls, OS enumeration or telemetry collection. Both are compiled through the native library but have **no Tauri command, active session, subscription or startup hook**; TASK cannot activate either by simply switching a chart mode.

- Normalized disk completion: physical disk number + externally validated binding generation/fingerprint, read/write direction, transfer bytes, event timestamp, issuing thread ID, opaque IRP and strictly increasing **disk-completion-only** serial. DiskIo event-header PID is NOT the process owner.
- **Critical asynchronous attribution repair (2026-12-01):** Windows DiskIo ReadInit/WriteInit (TypeGroup2) includes the IRP and issuing thread ID; TypeGroup1 completion includes the matching IRP and transfer size. The engine now captures the exact issuing process **at initiation** and matches it by IRP at completion. A thread may exit and its TID may be reused between the two events; resolving the TID at completion was unsafe and has been removed. A completion without a matching verified initiation remains physically measured but **unattributed**. A mismatched direction/TID or overlapping IRP starts also remains unattributed. Identical starts cannot be distinguished from same-millisecond pointer reuse and fail closed.
- Trusted thread start/end lifecycle observations establish a time-bounded issuing TID -> PID relationship **at initiation**, combined with a separately verified exact Windows creation FILETIME represented as an unsigned decimal string. PID or executable name alone is not identity. A live adapter must validate both token and time domain independently.
- Bounded live data: maximum 8,192 thread mappings, **16,384 in-flight IRP associations**, 32 disk bindings and 4,096 distinct process keys per disk per drained window (all configurable lower). Thread and IRP FIFO queues are separately bounded. Duplicate thread lifecycle starts are idempotent, but ambiguous/replayed IRP starts are not assumed safe.
- Each physical disk window retains separate measured **read bytes**, **write bytes**, known process read/write and **unattributed measured read/write**. Physical busy time is NOT broken down per process. Loss, invalid data and capacity flags are explicit. No storage/network names, file paths, payloads or user activity are persisted.
- Identical/completely duplicate disk **completion** events count only once. Disk serial gaps are omitted disk events, not made-up zeros. An explicit producer event-loss report also invalidates **all** retained thread-process and in-flight IRP ownership because a thread end/start or an IRP reuse might have been lost. Only fresh trusted lifecycle **and initiation** evidence can restore attribution. Lost-event quality is per drained interval, cumulative diagnostics retained.
- A reused physical disk index must have an updated verified generation/fingerprint. Older generations, contradictory same-generation identifiers and clock regressions cannot overwrite a newer binding.
- If an IRP was initiated **before** the currently verified physical device generation, completion bytes are still measured for that disk, but the process owner is not inferred across a possible disk replacement.
- Network interface attribution remains **disabled**: InterfaceCapability::Unverified. TCP/UDP process events alone do not prove a specific adapter/LUID route.

### Offline interval projection and hard gates

- The pipeline accepts input only after a trusted future source adapter **asserts** all SourceEvidence requirements: nonzero session and clock generations, explicit user opt-in, session ownership, validated disk **completion AND initiation** schemas, validated thread schema, independently verified physical disk identity and trustworthy lost-event reporting. The boolean evidence contract does **not** prove the adapter's claims: it must not be populated from UI preference state or synthetic data in a live build.
- Each normalized event carries the source/clock epoch. An event from another epoch is ignored. Malformed or out-of-order events are rejected and reported as lost coverage, invalidating any cached thread association that might no longer be trustworthy. Event queues are capped at 8,192 entries, with a 2,048 default; overflow drops the pending queue and explicitly invalidates trust.
- The worker projection accepts half-open, strictly sequential time intervals, no longer than 30 seconds. Future records remain queued. A late record can never be moved into the wrong interval to make its chart look complete. A sample is emitted **only when a verified disk completion actually occurred**; an inactive or empty source does not create an artificial all-zero reading.
- Measured physical-disk read and write bytes are normalized using the actual observed interval duration. Known process rates and unknown/unattributed rates remain distinct. Exact 64-bit process birth tokens are serialized as **strings**. Quality, generation, physical scope and lost-event counts are explicit. A missing measurement returns None, not zero.
- History retains at most 360 samples or 24 MiB (8 MiB default), whichever binds first; dropped samples, queue loss and over-budget accounting are counted. The pipeline also retains up to 16 retired device-generation windows within an interval, preserving measured bytes when a disk index is reused or a device disappears. Excess churn is counted as an explicit loss instead of silently combining devices.
- Device fingerprint prerequisite is **not satisfied** by TASK's existing DiskIdentity metadata alone. Its model, capacity, bus/media classification and mapped volume letters may be useful for display but are not unique stable physical-device identifiers. A future source must verify a collision-resistant device identity using an appropriate native Windows identifier and prove how an ETW DiskNumber maps to it.
- The current Rust source adapter remains **offline only**. A qualified real provider must still implement ETW ownership, bounded nonblocking callback-to-worker admission, validated source decoding, privilege checks, error/permission UI and truthful opt-in state. No connection to Windows disk/network event providers is claimed.

## Source contracts and rejected inferences

| Measured source | Acceptable use | Do not claim |
| --- | --- | --- |
| Windows DiskIo TypeGroup1 completion: DiskNumber, TransferSize, IssuingThreadId where supported | Physical disk read/write byte attribution following provider version qualification, trusted disk identity and thread lifecycle join | PID from header, guaranteed stable disk number, volume identity, disk active-time share |
| Windows Thread TypeGroup1 ProcessId/TThreadId Start/End | Time-limited TID -> PID join with separately verified PID + creation generation | Event-record header PID as owner, complete pre-start history, safe reuse without end |
| Windows TCP/IP events | Candidate process-level network evidence | Verified traffic on a named NIC without interface/LUID correlation |
| TASK PDH aggregate disk and IP Helper/adapter counters | Independent aggregate resource measurements | Exact equality with ETW completed bytes from asynchronous clocks |
| TASK process read/write byte counters | Generic per-process I/O | Physical disk, network adapter or disk busy-time accounting |

Windows ETW documentation:
- [Microsoft DiskIo TypeGroup1 — read/write completion IRP and bytes](https://learn.microsoft.com/en-us/windows/win32/etw/diskio-typegroup1)
- [Microsoft DiskIo TypeGroup2 — read/write initiation IRP and TID](https://learn.microsoft.com/en-us/windows/win32/etw/diskio-typegroup2)
- [Microsoft Thread TypeGroup1](https://learn.microsoft.com/en-us/windows/win32/etw/thread-typegroup1)
- [Microsoft TCPIP events](https://learn.microsoft.com/en-us/windows/win32/etw/tcpip)
- [Microsoft ETW tracing overview](https://learn.microsoft.com/en-us/windows/win32/etw/about-event-tracing)
- [Microsoft ETW session controllers](https://learn.microsoft.com/en-us/windows/win32/etw/configuring-and-starting-an-event-tracing-session)
- [Microsoft System Providers](https://learn.microsoft.com/en-us/windows/win32/etw/system-providers)
- [Microsoft event metadata and TDH](https://learn.microsoft.com/en-us/windows/win32/etw/event-metadata-overview)

**Provider-version qualification is mandatory:** Some Windows versions/providers do not expose IssuingThreadId reliably. The future adapter must prove the **initiation AND completion IRP fields**, start-event issuing thread, appropriate event versions and timestamp normalization into the SAME monotonic domain as thread events. No fallback to an arbitrary event-header PID, and no process ownership solely from completion-time TID. The offline core trusts normalized inputs and cannot prove provider provenance on its own.

On supported modern Windows versions, Microsoft documents the System IO Provider (disk keyword) and System Process Provider (thread keyword). These require an ETW session in SYSTEM_LOGGER_MODE, and the provider GUID used to enable events does **not** replace the original event metadata identity of emitted classic kernel events. Use verified TDH/MOF decoding, not a fixed unvalidated EVENT_RECORD UserData cast. Windows 8 and later support system trace multiplexing with restrictions; NT Kernel Logger itself is singleton and must never be taken over. Trace controllers require an appropriately privileged context. None of these details constitutes permission to start a live trace.

## Failure policy / correlation gates

| Case | Offline disposition |
| --- | --- |
| Missing physical disk binding or conflicting/old generation | Reject attribution, no guessed device |
| Event predates binding verification | Unverified clock, no attributed bytes |
| PID generation token absent, overflowing or nondecimal | Measured disk bytes unattributed |
| Missing TID at initiation, ambiguous overlapping thread starts | Measured disk bytes unattributed; once thread lifetimes overlap, an End with PID alone does NOT restore trust |
| Missing DiskIo ReadInit/WriteInit or unverified IRP schema | Completion bytes physically measured but not assigned to a process |
| IRP mismatch, direction mismatch, wrong issuing thread, duplicate/overlapping initiation | Mark completion unattributed; never infer process from current owner of TID |
| I/O initiated before the current verified physical disk generation | Count bytes against the completed device, leave process ownership unknown |
| TID reuse with witnessed end/new start | Separate process generation keys; never collapse identities |
| Explicit lost producer events | Invalidate all cached TID and in-flight IRP ownership; require fresh trusted lifecycle AND disk initiation evidence |
| Missing *disk-only* serial | Mark interval incomplete; retain otherwise trusted TID mapping |
| Replayed disk serial | Ignore duplicate without double counting |
| Out-of-order completion timestamp | Count physical bytes but not process ownership |
| Invalid zero-byte/zero-time/zero-serial observation | Mark interval incomplete, never counted as an observed-zero sample |
| Per-thread, in-flight IRP or per-process retention budget exceeded | Preserve measured totals; account unassignable bytes as unattributed |
| Lost-event-free new interval after fresh lifecycle | Can recover fully attributed status; historical lost window remains partial |
| Disk hotplug/removal in the same interval | Retain separate bounded old/new generation windows, preserve byte totals without mixing device identities |
| Missing sample in a per-disk history query | Return unavailable/None, never a fabricated measured-zero throughput |
| Unverified interface adapter/LUID | Interface composition unavailable; never distribute one process total among NICs |
| Disk active time and queue activity | Aggregate only until separately validated process busy-time model |

DiskWindow::fully_attributed() is a *local event-stream* predicate, NOT a guarantee that the ETW provider captured every physical transfer, clock-skew has been resolved against PDH or the OS disk counters should match exactly. Real source telemetry must back its lost-event numbers.

## Remaining live integration gates (NOT performed)

1. **Permission and session ownership:** explicit user consent to an accurately named trace and privacy explanation, approved ETW privileges, unique controlled logger, no auto-elevation, no grabbing/stopping/reconfiguring foreign sessions; deterministic stop/release on cancellation/crash.
2. **Provider evidence:** qualify Windows DiskIo TypeGroup1 AND TypeGroup2 (read/write completion AND initiation), IRP pointer sizes, both event types/directions, actual IssuingThreadId, lifecycle Thread Start/End, exact creation FILETIME, device fingerprint/generation, monotonic clocks and sleep/resume. A process that predates observation or lacks initiation remains unknown until verified. Validate an asynchronous I/O completing after TID exit/reuse.
3. **Loss and backpressure:** bounded nonblocking queue; ETW lost buffers and events, invalid records, session ownership and consumer failure propagate into confidence/coverage; no additional essential sampler enumeration. Profile native sampler p95/p99 with and without optional tracing.
4. **Physical disk scope:** only test-owned read/write workloads on two real physical devices with verifiable disk identities and counter comparison. Preserve read/write bytes and actual sampled durations, do not allocate queue/busy time as proportional process activity or fake sums to PDH.
5. **Interface scope:** verify packet/event -> NIC/LUID binding including VPN, loopback, virtual NICs, route changes and retransmission. If not proved, keep per-adapter composition disabled.
6. **Visual and operational QA:** native WebView2 themes/zoom/DPI/keyboard, 100/533/2,000-process workload, rapid process/thread reuse, denied permissions, logger collision, event loss/overflow, long-running resource/handle soak, and explicit release gate before shipping.

## Verification performed (offline only)

- 2026-12-01: cargo test --test resource_trace_correlation **23 passed, 0 failed**. Includes device-generation changes during in-flight I/O, PID/TID reuse, async initiation-to-completion identity, IRP reuse/collision, mismatched directions/TIDs, missing init, unknown birth, event loss, bounded IRP cache and NIC gating.
- 2026-12-01: cargo test --test resource_trace_pipeline **21 passed, 0 failed**. Includes source-evidence rejection (including initiation schema), epoch/clock mismatches, bounded event queue, exact rates/units, real init/completion sequencing through process exit/TID reuse, absent initiation, invalid/lost records, history, source identity and device-generation changes.
- rustfmt --edition 2024 on the new Rust module and test harness, passed.
- After the asynchronous IRP correction was compiled into TASK's dormant native library: cargo check passed; cargo test --lib **356 passed, 0 failed, 32 ignored**; rustfmt passed. Existing frontend checks from the earlier CPU/memory implementation remain valid but real WebView2 trace-chart QA has not occurred.
- Source is compiled as dormant native modules, but no ETW trace or privileged collection was started, no Tauri command was exposed, no installation changed, and no user activity was captured.

**Exit gate:** real disk and Ethernet per-process composition remains explicitly unavailable until separately authorized and validated event sources and UI integration pass their acceptance tests.
