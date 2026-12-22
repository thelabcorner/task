# Task CPU accounting: native time and Windows Processor Utility

Date: 2026-10-13. Scope: Windows native process sampler, system processor telemetry, and the Performance/Processes UI.

## Compatibility matrix

| Task metric | Source and definition | Comparable Windows reference | Status |
|---|---|---|---|
| Per-PID **CPU (time)** | One NT `SystemProcessInformation` snapshot, `Δ(UserTime + KernelTime) / (Δseconds × 10,000,000 × logical CPUs)` | Task Manager **Details > CPU** / updated 24H2 **Processes > CPU**, same PID and matched interval | Kernel counters independently checked with `GetProcessTimes`; live Task Manager UI pairing still pending |
| System **CPU time** | One `SystemProcessorPerformanceInformation` query, for each processor: `Δ(KernelTime + UserTime − IdleTime) / Δ(KernelTime + UserTime)`, aggregated by numerator/denominator | `\Processor Information(_Total)\% Processor Time` | Native Windows live test and arithmetic unit tests pass; synchronized PDH numeric comparison pending |
| System **CPU utility (Windows)** | `\Processor Information(_Total)\% Processor Utility` via PDH | Task Manager legacy frequency/performance-state-adjusted CPU utility | Live PDH counter succeeds; separate asynchronous measurement, NOT substituted into process CPU |
| Per-PID **CPU Utility** | No validated per-PID utility mapping in Task yet | Older Windows 11 23H2 Task Manager **Processes > CPU** / **Details > CPU Utility** | **Not implemented.** Do not estimate from a fixed MHz multiplier or label CPU time as utility |
| Per-PID **CPU (cycles)** | Bulk NT `SystemProcessInformation.CycleTime` delta divided by the kernel `ThreadCycleTime.CurrentCycleCount` midpoint-reference delta and logical-CPU count | Separately verified legacy Task Manager `WdcProcessMonitor::UpdateProcess` **cycle-usage arithmetic**, not yet visually correlated to the Processes CPU Utility column | **Implemented** as opt-in CPU (cycles) column with nullable readings and version-specific provenance. GUI parity remains unverified. |
| App/process grouping | Exact PID + creation FILETIME; ancestry subtree available separately | Task Manager Processes groups (e.g. `app (3)`) | Semantics differ. No claim that tree descendants exactly reproduce Task Manager application groups |

Relevant documentation:

- Microsoft NT system/processor structures: https://learn.microsoft.com/en-us/windows/win32/api/winternl/nf-winternl-ntquerysysteminformation
- Microsoft utility and Turbo Boost semantics: https://github.com/MicrosoftDocs/SupportArticles-docs/blob/main/support/windows-client/performance/cpu-usage-exceeds-100.md
- Microsoft PDH: https://learn.microsoft.com/en-us/windows/win32/api/pdh/nf-pdh-pdhgetformattedcountervalue
- Windows 11 24H2 accounting update: https://www.windowslatest.com/2025/05/26/windows-11-24h2s-task-manager-new-cpu-usage-formula-rolls-out-to-everyone/

## Collector design

1. The native process worker continues to collect the entire process roster in one bounded NT query, with process identity `(PID, exact creation FILETIME)`. Only successful snapshots advance the process-CPU and I/O delta clocks. New/recycled PIDs and regressed cumulative CPU time are **unmeasured**, not a fabricated zero.
2. After each **successful** process query, the same thread queries native cumulative processor time once per ~900 ms update using a reusable buffer. A failed process enumeration does **not** advance either process or system CPU baselines. Windows kernel time includes idle; DPC and interrupt time must not be added again. All logical-processor busy and capacity deltas are summed before division; do **not** take the unweighted mean of individual CPU percentages.
3. When NT system processor counters are absent, malformed, or an initial baseline is unavailable, the existing `sysinfo` CPU time fallback remains. The snapshot exposes `systemCpuSource` separately from `cpuSampleSource`; they must never be conflated.
4. An independent, best-effort, single-worker PDH query collects system `% Processor Utility` about once a second. Its lifetime is owned by the Windows monitor, so it **remains available on the `sysinfo` process-roster fallback** but cannot block either sampler. It stops if the whole monitor exits. Missing, failed, stale (older than 3 seconds), or nonfinite utility is represented as **unavailable**, not zero. `PDH_FMT_NOCAP100` preserves valid >100% utility results.
5. The Performance view exposes **CPU time** and **CPU utility (Windows)** as different measurements. They are not atomically sampled; instantaneous differences are normal. The CPU chart and header continue to chart the normalized time-based metric.
6. No per-PID `OpenProcess` calls were added to the production hot path. No processes are terminated or reprioritized during CPU telemetry.

### Tested workstation

- Windows 11 23H2 (build 22631), 24 logical processors.
- `Process V2` exposes `% Processor Time`, but no per-process `% Processor Utility` counter. `Processor Information(_Total)` exposes both system CPU Time and Utility counters.
- Two independent live PDH readings (not aligned to a Task sample): Utility **16.51%**, Time **17.15%**; next Utility **10.82%**, Time **10.22%**. This demonstrates they cannot be silently treated as the same metric.
- Read-only 200-iteration native system-CPU microbenchmark (`cargo test --lib native_cpu::tests -- --include-ignored --nocapture`, debug test build):
  - NT processor counters: **median 0.1653 ms**, **p95 0.4831 ms**, maximum 1.5027 ms.
  - `sysinfo` CPU refresh: **median 0.3657 ms**, **p95 0.9465 ms**, maximum 5.4869 ms.
  - These are API call costs on a warm, actively loaded workstation; they are **not** a total-sampler benchmark, end-to-end UI latency, or a release-build performance claim.
- Independent opt-in **full native snapshot publication** benchmark (`cargo test --lib monitor::tests::benchmark_native_sampler_publish_latency -- --ignored --nocapture`, 10 samples, debug build): **828 processes**, reported snapshot duration **median 35 ms, maximum 86 ms**. This is monitor-side work, not UI rendering or Windows Task Manager wall-time parity; no release p95/p99 claim is implied.

## Closeout gates

- [x] Match native per-PID process CPU clocks against Win32 `GetProcessTimes`, including stable process identity.
- [x] Handle failed NT snapshots and new/recycled process identities without false CPU spikes.
- [x] Validate NT processor layout and count, idle/kernel accounting, capacity-weighted overall CPU, and regressed clocks.
- [x] Read native system CPU on the workstation; avoid `sysinfo` full CPU refresh on the successful hot path.
- [x] Read real Windows system CPU Utility through PDH off-thread and expose it separately.
- [x] Establish bounded sample freshness, tests, and microbenchmark.
- [ ] Direct synchronized Task Manager **Details > CPU** vs Task per-PID run with aligned intervals and p50/p95 absolute error.
- [ ] Direct synchronized `Processor Information(_Total)\% Processor Time` vs Task's native system CPU time with controlled 1-thread, n-thread and idle workloads.
- [ ] Investigate a kernel/ETW-backed, verifiable legacy **per-PID Processor Utility** source on 23H2 before offering an alternative Processes CPU mode. Raw `CycleTime` alone and a fixed frequency coefficient are insufficient.
- [ ] Correct Task Manager GUI/process-group membership independently of PID ancestry, then validate like-for-like grouped sums.
- [ ] Validate on Windows 11 24H2/25H2 and >64 logical processors/processor groups, including hotplug and degraded fallback.
- [ ] Measure complete release-native sampler p50/p95/p99 and CPU consumption under saturation before claiming end-to-end improvement.

Important: Feature parity is the target, but fidelity should be established per metric and per Windows release rather than hiding known differences under a generic `CPU` label.

## October 13 follow-up: Ghidra interoperability findings (Windows 11 23H2)

Inspected installed, unmodified `C:\Windows\System32\Taskmgr.exe`, file version **10.0.22621.6133**, with Ghidra 12.1.4. Analysis project and raw read-only decompilation evidence live under `W:\Temp\taskmgr-ghidra\TaskmgrCpuParity` and `W:\Temp\taskmgr-cpu-{analysis,callgraph,functions}.txt`. Reproducible Ghidra extraction scripts are in `scripts/TaskmgrCpuAudit.java`, `TaskmgrCpuCallGraph.java`, and `TaskmgrCpuFunctions.java`. These are **binary-specific static analysis results**, not a general contract for every Windows build.

- `0x140025b70`: `WdcQueryProcessInformation` queries `NtQuerySystemInformation(5, ...)`, exactly the bulk process information class Task uses.
- `0x140029810`: `WdcProcessMonitor::Update` gets reference-clock timestamps around the process query; calls `NtQuerySystemInformation` via an expanding buffer; captures `GetProcessorSystemCycleTime` separately for DPC/interrupts; runs process accounting per PID and a synthetic system process. It also logs **AllProcessCpuUsage** and **AllProcessCycleUsage** separately.
- `0x140025640`: `WdcGetTimeStampCounter` queries `NtQueryInformationThread(GetCurrentThread(), 0x17, ...)` and returns the second u64 of the two-u64 `ThreadCycleTime` structure. This is its **reference-clock** source; it is *not* an instruction to use `GetProcessorSystemCycleTime` for total CPU cycles.
- `0x140029c50`: `WdcProcessMonitor::UpdateProcess` uses **two distinct divisions**: delta(process user+kernel time) / delta(system timestamp) / logical processors for CPU-time percent, and delta(process `CycleTime`) / delta(reference `ThreadCycleTime` counter) / logical processors for cycle usage. The binary uses 100 as its scale factor; the cycle calculation has no visible per-PID 100% clamp in the relevant path.

### Resulting implementation

- `src-tauri/src/native_cycle.rs`: two small, allocation-free NT thread reference-clock reads bracket each successful bulk process snapshot; a validated midpoint aligns the clock with the process sample. Invalid, regressed, absent, or first-time references yield null instead of a fabricated zero. Successful process queries alone advance the baseline.
- `src-tauri/src/monitor.rs`: retains `cpu_cycles` as one extra `u64` per PID in the existing counter map; serializes nullable `cycleCpu` per process with `cycleCpuSampleSource`. The established CPU-time percentage remains the default. Fallback collectors explicitly report cycle measurement unavailable. No per-PID process handle is opened for cycle accounting.
- `src/lib/process-columns.ts` / process-table: adds an optional **CPU (cycles)** column, including sorting, with a precise explanatory tooltip. It is not yet labeled *CPU Utility* because a synchronized Task Manager GUI comparison has not occurred.
- `src-tauri/src/native_process_list.rs`: optional identity-based name decoder skips redundant UTF-16 heap allocations, retaining correctness for recycled PIDs; standalone snapshots still include all names. A subsequent optimization replaced the initial **two-table alternating map** with **one generational hash table** that overwrites counters in place and reclaims unseen entries after a successful enumeration, retaining allocation capacity while avoiding a second O(PIDs) allocation.

### Performance qualification

With 859 process records, 300 alternating **debug** parser-only iterations measured a median of **0.6987 ms** with all names decoded versus **0.3891 ms** for cached-identity decoding, roughly **44%** lower. p95 was **1.2878** versus **0.6874 ms**. This isolates the parser: the separate scanner-end-to-end benchmark, dominated by the NT system call, did not show an end-to-end speedup (35.489 vs 35.825 ms median under load). Do not claim this reduces full frame latency by 44%; release builds and wall-time/CPU-time baselines remain to be measured.

Read-only `native_cycle::tests::benchmark_reference_clock_read_cost` (2,000 calls on the installed 23H2 host) measured **0.20 µs median, 0.30 µs p95** per `NtQueryInformationThread(ThreadCycleTime)` reference-clock read. The two extra per-snapshot kernel timestamp reads therefore contribute about **0.4 µs** in median API wall time, excluding process enumeration, calculations, or rendering. Live two-snapshot probe with a 900 ms interval found **853 identity-matched processes** on **24 logical CPUs** and a combined cycle share of **87.320%**; this is a sanity check only, not proof of the GUI metric's label or exact alignment.

### Open parity gates

- Exact mapping of the legacy Processes CPU / Details CPU Utility GUI presentation to Taskmgr's independently verified **cycle-usage** arithmetic (requires matched PID/sampling period and controlled frequency-states). No unverified alias has been introduced.
- Validate diverse hosts: >64 processors, heterogeneous frequencies, virtual machines, sleep/resume, counter rollback, PID reuse, and release sampler p95/p99 under saturation.
- Verify that NT `ThreadCycleTime` reference is available and trustworthy on Windows builds beyond installed 23H2; preserve unavailable/fallback semantics where it is not.

## October 13 continued — quantitative reference checks and compatibility boundaries

### Independent per-PID cycle and time audit

The opt-in CLI `cargo run --release --bin task-metric-parity -- --self-stress --samples 12 --interval 900` now reports **two independent API comparisons** for the same exact (PID, creation FILETIME) process. The Task algorithm uses the NT snapshot's `CycleTime` and `UserTime + KernelTime`; the reference uses `QueryProcessCycleTime` and `GetProcessTimes`, with the same NT thread reference clock and elapsed wall-time denominator. This is not yet a direct GUI comparison, and slight disagreements are inevitable because the two API reads occur sequentially.

On the tested 24-logical-CPU Windows 11 23H2 machine under a single busy worker (release build), **12 paired samples** yielded:

| Difference (absolute percentage points) | Median | p95 | Maximum |
|---|---:|---:|---:|
| NT cycle CPU vs Win32 process cycle CPU | 0.01562 | 0.04810 | 0.04937 |
| NT CPU time vs Win32 process CPU time | 0.00000 | 0.06964 | 0.06975 |

The observed NT snapshot read took roughly 29–43 ms in the sampled intervals on an actively loaded machine. This measurement is diagnostic rather than a fixed CPU or latency guarantee.

### Independent direct Task Manager GUI experiments

Task Manager's Processes page can **substitute an application group** when filtering by the exact PID of a child process. A four-worker run showed a parent **Electron** group labeled at roughly 17–32% even when the filter contained the test PID, whereas the isolated process's CPU-time and cycle values were approximately 10–17% and 12–14%. The application group value cannot legitimately be treated as same-PID CPU parity evidence. The one-worker test sometimes displayed a standalone process row and sometimes an application group. The initial UI sample after switching/filtering also temporarily displayed 0% for a running busy process; ignore UI warm-up frames.

For a single busy worker, an eight-interval native reference series measured cycle CPU **4.13–4.16%**, and CPU time **4.90–5.82%**. An independently filtered three-frame GUI capture showed the standalone test row at 0%, 4.0%, 4.6%, compared with 3.73%, 3.90%, 3.97% cycle CPU and 3.43%, 3.20%, 4.34% CPU time. **These are not synchronized 900-ms Task Manager internal sampling intervals** and cannot distinguish the legacy CPU Utility algorithm unequivocally. Do not relabel the cycle column as Utility.

Further four-worker GUI measurements attempted to isolate the PID, but the filtered Processes page displayed an **Electron application-group row** (17–32% group CPU) instead of the test process; individual native CPU time was 10.57–16.93% and native cycles 12.08–13.60%. These are invalid like-for-like comparisons. The attempt to programmatically navigate the installed Task Manager UI to **Details** did not take effect reliably from the noninteractive diagnostic process. The diagnostic tooling consequently exposes only the **Processes** view and does not advertise a working Details automation mode. A future direct per-PID comparison must first verify that Details is actually selected and the exact PID is visible, then align sampling periods.

Opt-in isolated test artifacts: `scripts/task-cpu-probe.rs` compiles with `rustc -O` and runs a bounded 1–8 worker CPU load; `scripts/taskmgr-parity-frames.ps1` captures Task Manager's window only, reads the native API counters at each interval, stores timestamps, and restores the previous foreground and cursor. No production daemon includes these scripts or runs the load. Temporary evidence lives under `W:\Temp\taskmgr-parity*`.

### Processor groups and correctness on large systems

A genuine bug existed in `src-tauri/src/native_cpu.rs`: `NtQuerySystemInformation(SystemProcessorPerformanceInformation)` only captured the calling thread's group on systems with more than 64 logical processors. The native collector now uses `GetActiveProcessorCount(ALL_PROCESSOR_GROUPS)` for its denominator, one low-overhead traditional query on single-group systems, and per-group `NtQuerySystemInformationEx` with 2-byte USHORT group identifiers for multi-group systems. The output is packed contiguously into one reused buffer, with checked processor-range validation and total-count reconciliation. A topology change resets cycle and CPU-time baselines.

The extended API was **actually executed successfully for group 0** on the current 24-logical-CPU host. Synthetic unit tests verify contiguous, nonoverlapping output spans for **64+64+24=152 logical processors**, overflow, zero-sized groups, and group sizes over 64. **Live multi-group correctness and p99 latency are still unverified** until a >64-CPU Windows host is available. Microsoft documents the processor accounting structures and warns that native APIs may vary by Windows version: https://learn.microsoft.com/en-us/windows/win32/api/winternl/nf-winternl-ntquerysysteminformation . An independent reference implementation exists in `shirou/gopsutil`'s Windows CPU collector.

After the group-aware change, an independent **200-call debug-build** system CPU microbenchmark on 24 logical processors measured NT p50 **0.1776 ms**, p95 **0.3718 ms**, versus sysinfo p50 **0.3647 ms**, p95 **0.7323 ms**. The kernel query remains about **2.05× faster at p50**, without measuring complete sampler time. The final Rust library run passed **127 tests, 26 intentionally ignored**; `cargo check --all-targets`, TypeScript checking, frontend tests and the Vite production build passed. The GUI's exact cycle/utility relationship is explicitly **not** certified by these results.

Frontend cycle-column sorting now puts missing/nonfinite cycle values at the end **regardless of sort direction**, separately from measured 0%, with regression tests. The default CPU (time) column remains unchanged.

## 2026-12-12 diagnostic harness update — version-qualified Taskmgr cycle reference

Static reverse-engineering evidence in `docs/research/taskmgr-re/lanes/b/fragments/cpu-accounting.md` is specific to installed Taskmgr `10.0.22621.6133` (SHA-256 `4043A48F5A326AD7811255F8ACE0F1B90D6AEE38B98D41BE92B181F8A4F1FD46`). In `WdcProcessMonitor::Update` (0x140029810), Taskmgr reads the ThreadCycleTime reference (`NtQueryInformationThread(..., 0x17, ...)` → second u64) before and after the bulk `SystemProcessInformation` query. In `WdcProcessMonitor::UpdateProcess` (0x140029C50), the cycle percentage is:

```text
100 * ΔSYSTEM_PROCESS_INFORMATION.CycleTime / (param_4 * N)
param_4 = post_query_ref(current scan) - pre_query_ref(previous scan)
N       = logical processor count
```

This is **not** the midpoint approximation and **not** a per-PID Processor Utility value. The time path uses `Δ(UserTime + KernelTime) / ΔKUSER_SHARED_DATA.SystemTime / N * 100` and is clamped in the recovered binary; the cycle path has no equivalent clamp in the recovered fragment. The diagnostic harness therefore reports the midpoint and Taskmgr-reference denominators side by side for the same exact target and treats absent, zero, or regressed references as unavailable rather than measured zero.

### Harness changes

- `src-tauri/src/bin/task-metric-parity.rs`
  - Configuration now emits `selectedIdentities[]` with exact `pid`, `creationTicks`, and `name`, plus `captureIntervalMs`, `cycleReferenceModel=taskmgr-10.0.22621.6133-post-query-minus-previous-pre-query`, a comparison qualification, and a warning not to infer per-PID Utility or GUI parity.
  - Each sample now includes `creationTicks`, `nominalIntervalMs`, measured `elapsedMs`, `ntQueryMs`, `cycleReferenceDeltaMidpoint`, `cycleReferenceDeltaTaskmgr`, midpoint percents/differences, and Taskmgr-reference percents/differences (`ntCyclePercentTaskmgrReference`, `win32CyclePercentTaskmgrReference`, `cycleAbsoluteDifferenceTaskmgrReferencePoints`). Existing midpoint field names are retained for compatibility.
  - Summary now includes `pairedTaskmgrCycleSamples` and Taskmgr-reference cycle p50/p95/max.
  - New unit test `taskmgr_reference_delta_uses_previous_pre_query_not_a_midpoint` proves the formula is post-query minus previous pre-query and that zero/regressed/missing references are `None`.

- `scripts/taskmgr-parity-frames.ps1`
  - Brackets each `QueryProcessCycleTime` call with ThreadCycleTime reference reads, records exact workload `creationTicks`, verifies `(PID, creationTicks)` every frame (`identityVerified`), and stops/nulls readings on identity or reference failure instead of fabricating zero.
  - Emits measured `captureIntervalMs`, `nominalIntervalMs`, `cycleReferenceDeltaMidpoint`, `cycleReferenceDeltaTaskmgr`, `cyclePercentMidpoint`, and `cyclePercentTaskmgrReference`; `cyclePercent` remains the midpoint model for compatibility. No field aliases either model as Utility.
  - Adds opt-in `-DetailsProbe`: a read-only UIA check that never navigates, focuses, restores, or activates Task Manager. If UI Automation is unavailable, Details is not already selected, or the read fails, it records a limitation. A PID-token match would be candidate-only because UIA does not expose creation FILETIME.

### Rebuilt diagnostic smoke (not GUI parity)

`cargo test --bin task-metric-parity --features diagnostics` passed 4 tests, including the new reference-delta test. A rebuilt debug diagnostic was run as `--self-stress --samples 6 --interval 500` on a 24-logical-CPU host and exited 0. For the first sample, the midpoint reference delta was `2,213,998,857` cycles while the Taskmgr-reference delta was `2,325,438,444` cycles, demonstrating that the denominators are intentionally different. Six paired samples reported absolute-difference p50/p95/max of `0.00000/0.09263/0.12350` points for CPU time, `0.01351/0.05038/0.06253` for midpoint cycle percent, and `0.01281/0.04802/0.05962` for Taskmgr-reference cycle percent. This is a debug-build, in-process, sequential NT-vs-Win32 API smoke check only; it does not validate the Task Manager GUI label, application groups, or per-PID Utility on any build.

### Read-only Details identity check

On 2026-12-12, UI Automation assemblies were available and a read-only inspection of the already-running Task Manager window found `Processes selected=true` and `Details selected=false`, with Task Manager identity stable before/after. I did not navigate to Details, focus the window, restore/minimize it, or start synthetic load for this check. Therefore Details exact-PID identity remains **unvalidated**; the limitation is recorded rather than converted into a Utility or parity claim. A future GUI validation must start from a desktop state where Details is already selected (or be explicitly user-present), verify the exact PID row, and still account for the fact that UIA does not expose creation FILETIME.

Remaining gate unchanged: no direct synchronized Task Manager Details GUI comparison has been established, and the recovered formula is qualified only to Taskmgr `10.0.22621.6133`.

## 2026-12-12 follow-up: observation integrity

- The PDH worker retains the two most recent acquisition events, including explicit failure events. A newer observation cannot hide a prior eligible sample, and a failure cannot resurrect an older reading. Failed opens/collections retry with bounded backoff and a new baseline.
- Native system CPU fallback requires consecutive sysinfo refreshes and a compatible logical CPU count; the first refresh after a healthy NT run is not a current measurement. Explicit systemCpuReady=false remains unavailable through live views, graph hydration, recorder summaries, archive statistics and agent responses. Numeric legacy wire fields remain compatible; consumers must honor the readiness bit.
- Source-qualified history is not overwritten by unqualified replay. Mixed NT/sysinfo history is labelled as mixed. Late PDH observations retain their original acquisition time; overlapping placeholder gaps are removed. The graph recovers at the latest wall-clock epoch without altering source timestamps. Recorder navigation uses the containing frame's exact identity and timestamp rather than the independent PDH clock.
- Native CPU collection checks group layout before committing a baseline, including changes that preserve the total logical CPU count. A change during enumeration invalidates the sample.

### Rebuilt system CPU diagnostic

`cargo run --offline --manifest-path src-tauri/Cargo.toml --features diagnostics --bin task-system-cpu-parity -- --samples 6 --interval 500 --load none` completed successfully on the installed 24-logical-CPU host with Taskmgr file version 10.0.22621.6133. Six of six NT/PDH Processor Time pairs were available. Absolute difference p50/p95/max: 0.09090/0.41454/0.49918 percentage points. Native query p95: 0.22730 ms; NT/PDH midpoint skew p95: 0.37253 ms. The workload was uncontrolled desktop activity, not a controlled or synchronized GUI comparison. This result does not certify per-PID Utility, Task Manager group membership, or live multi-group hosts.
