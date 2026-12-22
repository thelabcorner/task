# Task · Physical disk performance closeout
**Date:** October 10, 2026  
**Scope:** One highest-impact open functionality gap — trustworthy per-physical-disk read/write throughput.

## Why this candidate
The existing Devices → Disks view showed `sysinfo`-based mounted-volume capacity and availability, but explicitly marked physical read/write rates unavailable. Disk throughput is essential when diagnosing "everything is frozen" scenarios and differentiating memory pressure from storage starvation. The codebase gained NVML GPU monitoring and startup/service inventory concurrently, so no redundant implementation was attempted.

## Architecture
- `src-tauri/src/physical_disk.rs`: independent single-threaded Windows PDH monitor. Open one PDH query containing English-language counters `\\PhysicalDisk(*)\\Disk Read Bytes/sec`, `\\PhysicalDisk(*)\\Disk Write Bytes/sec`, optionally `% Disk Time` and `Avg. Disk Queue Length`; collect initial baseline and sample at **2-second intervals**.
- `PdhAddEnglishCounterW` avoids localized counter-name lookup, and a query is reused for the lifetime of the sampler. No administrator-only disk handles, IOCTL_DISK_PERFORMANCE reference-counter mutation, WMI service spin-up, PowerShell, subprocesses, shell aliases or expensive filesystem traversal.
- `PDH_FMT_DOUBLE` arrays are explicitly bounded to **128 KiB per counter**, **256 raw entries**, and **64 published physical disk instances**. Unsafe pointers are inspected only after validation that they fall within the aligned output buffer; returned names are capped at 130 UTF-16 code units.
- Data validity is checked before publishing. Startup has an initializing state; failed providers and unavailable counters expose `null`/unavailable, **not zero**. PDH errors trigger a **20-second retry** without ever blocking the hot process sampler or UI loop.
- Snapshot publication swaps immutable `Arc<PhysicalDiskSnapshot>` under short `RwLock` write sections. Delta IPC `get_physical_disk_snapshot_since(sequence)` replies with `null` for unchanged generations.
- `src/hooks/use-physical-disks.ts`: only the visible storage page polls the shared native snapshot; one in-flight request, reduced hidden-tab cadence.
- `src/components/physical-disk-panel.tsx` and `src/devices.css`: dense Inter/zinc tabular display, sortable physical disks, live read/write, disk time and average queue length; user-selected size/rate units are honored.
- Existing mounted-volume capacity is retained directly underneath a clearly separate heading. **Disk 1 may contain C: and other partitions; PDH physical-disk totals are NOT per-volume I/O.**
- PDH disk time can exceed 100% on concurrent devices and must not be capped or labeled as an exact exclusive utilization percentage. PDH `Avg. Disk Queue Length` is a sampled **average**, not instantaneous queue depth.

## Direct Windows evidence
Probe on the user's live Windows machine: four PDH PhysicalDisk instances were observed:
- Disk 0
- Disk 1 C:
- Disk 2 D:
- Disk 3 W:

Reported byte rates, time, and queue length were actual Windows PDH values, not synthetic or inferred from process I/O.

Explicit bounded 64-iteration `PdhCollectQueryData + four counter-array reads` benchmark:
| Metric | Observed |
|---|---:|
| Median collection + read | **0.252 ms** |
| P95 | **0.497 ms** |
| P99 | **2.246 ms** |
| Disk readings | 256 across 64 iterations |
| Sleep between benchmark iterations | 30 ms |

These are local debug-profile single-run measurements and *not* Task end-to-end renderer latency, nor are they directly comparable to prior OHM WMI measurements (which enumerate different devices/sensors).

## Acceptance evidence
- Browser mocked-Tauri-IPC smoke exercises the new 2-disk table, exact data/units, sorting by measured write throughput, accurate average queue length, per-volume disclaimer, and screenshot at `artifacts/task-physical-disks-mock.png`.
- Real Windows PDH probe passed and printed actual physical disk counters.
- All other device panel features (GPU via NVML/OHM, network, volume capacity) retained.
- Full `cargo clippy --all-targets -- -D warnings` passed after tightening safe metrics and pointer alignment checks.
- `pnpm build` passed; 65/65 frontend unit tests passed; `pnpm test:ui` passed with zero browser page exceptions.
- Full native Rust test suite passed (60 executed, 1 deliberately ignored opt-in performance benchmark).
- No running app process was terminated and no destructive disk APIs were invoked.

## Limitations and next gates
- Windows native WebView2 application must be restarted and visually inspected; Chromium browser mocks are not real PDH IPC.
- PDH sources expose physical disk instances, not exact installed model, NVMe controller or vendor/SMART health. Mapping PhysicalDisk to mounted volumes is an association only. Exact per-volume attribution needs a distinct source and should never duplicate physical data.
- Some providers/local Windows configurations disable PDH disk counters. An unavailable status is intentional; service does not silently substitute unrelated process I/O.
- Warm counter reads were fast but Task's separate 20,000-process scrolling smoke showed an elevated, highly variable frame-time tail while concurrent workloads were active. This does **not** certify 60 FPS; performance gates must be measured separately on native WebView2.
- Aggregate physical total and long-run historical graphs can be added **only after** verifying PDH provider stability over long runs.
- Drive identity hotplug, remapping, and counter discontinuity should be reconciled with OS disk enumeration if persistent per-disk charts are introduced. Current snapshots use PDH-provided instance names and never fabricate continuity.
- Do not modify production user disk, power policy, fans or driver settings to benchmark read-only telemetry.

## References
- Microsoft: `PdhAddEnglishCounterW`, `PdhCollectQueryData`, `PdhGetFormattedCounterArrayW`.
- Microsoft: `PhysicalDisk\\Disk Read Bytes/sec`, `PhysicalDisk\\Disk Write Bytes/sec`, `PhysicalDisk\\% Disk Time`, `PhysicalDisk\\Avg. Disk Queue Length`.

**Developer:** `cd C:\Users\slooshied\WebstormProjects\task; pnpm test; pnpm test:ui; pnpm build`  
**Native:** `cd src-tauri; cargo test --lib; cargo clippy --all-targets -- -D warnings`  
**Opt-in performance probe:** `cargo test --lib physical_disk::tests::benchmark_pdh_refresh_overhead -- --ignored --nocapture`
