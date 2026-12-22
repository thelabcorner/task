# Task / Windows Task Manager metric parity

Date: 2026-10-11. Scope: Windows x64 native `NtQuerySystemInformation(SystemProcessInformation)` collector and Processes UI.

## What was observed

On the same screen Task and Task Manager agreed on machine-wide CPU (96.0% vs 96%) and approximately agreed on physical RAM usage (81.6% vs 81%), but Task showed a single `junie.exe` PID at 18.0% CPU and 13.7 GB while Task Manager showed the grouped application `junie (3)` at 6.6% CPU and 12,939.5 MB. These screenshots are **not a paired same-PID, same-window sample** and do not establish which percentage is true at a given instant.

## Confirmed defects and corrections

### CPU and I/O rate-denominator mismatch after enumeration failure

Previous native loop advanced the `Instant` reference *before* calling `NativeScanner::snapshot()`, including on a failed call, while `previous_totals` retained the last valid process CPU and I/O counters. After one skipped 900ms tick, a subsequent valid sample could compute `1800ms of CPU time / 900ms elapsed`, inflating rates by approximately 2x. Two failures could inflate by 3x.

Now only successful snapshots advance `previous_valid_native_sample`; their time is anchored to the NT query midpoint. The same interval is used for both `ΔCPU` and `ΔI/O` calculations. First observation has no previous counters, so CPU and I/O rates are zero rather than invented. Failure resets and process PID+exact FILETIME identity logic remain intact.

Machine-normalized process CPU formula:

```
Process CPU % = 100 * Δ(user 100ns ticks + kernel 100ns ticks)
                    / (Δwall seconds * 10,000,000 ticks/second * logical CPUs)
```

The native timer correction is covered by `native_cpu_clock_never_counts_failed_samples_as_success`; native cumulative CPU fields are checked against Win32 `GetProcessTimes`. The process value reflects the actual elapsed collection interval, normally approximately 900ms, not a guaranteed synchronized Task Manager update.

### Two distinct kinds of per-process resident memory

Previously `ProcessRow.memory` used NT `WorkingSetSize` (full resident set, including shared pages). In Task Manager's **Processes** view, the default memory column is normally **private working set**. They are different counters, so comparing those raw numbers as equivalent is wrong.

Now:

- `row.memory`: native NT `WorkingSetPrivateSize` (64-bit `SYSTEM_PROCESS_INFORMATION` offset +8, validated ABI), exposed as `Memory (private)` in columns and inspector. Percent uses the same physical total as before.
- `row.workingSet`: NT `WorkingSetSize`, full resident set including shared pages, selectable as `Working set (total)` and visible in inspector.
- `row.virtualMemory`: unchanged virtual address space size. Neither `virtualMemory` nor *private committed bytes* should be substituted for private working set.
- Portable fallback: `sysinfo` resident memory is used if NT data is unavailable. Any optional NT join requires PID AND creation-second identity, preventing joins to recycled PIDs. Portable fallback memory does not promise exact Windows Task Manager parity.

The live Windows test `kernel_private_working_set_agrees_with_win32_ex2` independently reads documented `GetProcessMemoryInfo(PROCESS_MEMORY_COUNTERS_EX2)` and cross-checks native private and full working sets within bounded live drift. This is one Win32 call for the test process, **not** N `OpenProcess` calls on each monitoring tick. Documentation: https://learn.microsoft.com/en-us/windows/win32/api/psapi/ns-psapi-process_memory_counters_ex2

The React row reconciliation now invalidates on `workingSet` changes; raw process memory and its diagnostic column cannot silently remain stale after a new sample.

## Differences that are not collector defects

- **Aggregation:** `junie (3)` in Task Manager is a group of three related processes. Task's regular row is **one PID**. Only compare a matched PID in Task Manager's Details tab, or sum the exact same group of PIDs over the same interval. Totals can still disagree slightly when children appear or exit between scans.
- **Timing:** Task's native sampler is nominally 900ms; Task Manager uses its own refresh and averaging windows. Under heavy CPU load, both displays can show substantially different momentary values even with correct formulas. A paused/held Task order freezes sorting, **not** the value measurements.
- **This workstation's verified Windows version:** The current host returned **Windows 10.0.22631.6199 (Windows 11 23H2)** from `cmd /c ver`, and the 2026-10-10 reverse-engineering audit recorded `Taskmgr.exe` version **10.0.22621.6133**. The 24H2 CPU-accounting change therefore **does not apply to the currently installed OS**. On 23H2, the Processes CPU column can use the legacy **Processor Utility** basis, while Task deliberately reports time-normalized CPU. This is a separate, potentially substantial reason for a correct per-PID number not matching Task Manager's Processes page. Historical binary audit: `docs/taskmgr-native-performance-audit-2026-10-10.md`.
- **Windows versions:** In the May 2025 24H2 servicing update, Task Manager standardized the Processes CPU calculation with Performance/Users; older Windows builds could instead use CPU Utility. See https://www.windowslatest.com/2025/05/26/windows-11-24h2s-task-manager-new-cpu-usage-formula-rolls-out-to-everyone/ . Compare equivalent CPU columns, not Processor Utility against CPU Time.
- **Physical memory:** Task's system-wide used RAM is `total physical - available physical`; its percentage can differ by a fraction of a point due to asynchronous sampling, independent rounding, and source distinctions. Do not try to reconstruct global used RAM by summing process private sets: the kernel, caches, shared pages, and pool allocations have different accounting.
- **Units:** Windows Task Manager may label its base-2 values MB, while Task honors configurable unit preference (GB/GiB). Normalize raw bytes before comparing.

## Repeatable parity procedure

1. Run a fresh native Task build (do not compare to an already-running old binary).
2. Open Windows Task Manager → Details. Enable PID, CPU, Memory (private working set), and Working set columns; set update speed to approximately Task's interval where possible.
3. Compare a stable process with **the same PID** for at least 20 aligned observations, not a Task Manager aggregate. Use workload with idle, sustained 1-thread and multi-thread periods, and both ramp and settle phases.
4. Capture per-sample Task timestamp/sequence and kernel counters for a stable PID. Exclude first (zero-delta) sample from parity metrics; measure absolute error and p50/p95 after the correction, rather than claiming 1:1 fidelity from one screenshot.
5. Validate high-process-count and degraded modes (NT enumeration delays/failures; PID reuse; protected PIDs). A transient failure must not inflate CPU or I/O, must not change process identity, and must not block the UI.
6. For aggregated comparisons, explicitly match the exact parent/child PIDs. Do not mistake task tree ancestry for Task Manager's app-group heuristics.

## Evidence and limitations

The code changes and regression tests establish the fixed accounting defects and the private-memory definition. Exact screenshot-to-screenshot parity has **not** been independently quantified; the source screenshot contains neither aligned per-PID time series nor Task Manager's update timestamps. Avoid claiming a numerical percent-error reduction without a controlled matched-PID benchmark.

Relevant files: `src-tauri/src/monitor.rs`, `src-tauri/src/native_process_list.rs`, `src/lib/processes.ts`, `src/lib/snapshot-index.ts`, `src/components/process-table.tsx`, `src/lib/process-columns.ts`, `src/app.tsx`, `tests/structural-index.test.mjs`.

## Continuation: independent live Windows parity audit (2026-10-11)

A new **opt-in, read-only** tool, `src-tauri/src/bin/task-metric-parity.rs`, compares the production `NativeScanner` kernel snapshot to the separate, documented Win32 `GetProcessTimes` and `GetProcessMemoryInfo(PROCESS_MEMORY_COUNTERS_EX2)` APIs. Process identity is pinned by PID **and exact 64-bit FILETIME creation timestamp**, not an ambiguous executable name or integer PID alone. Target handles are opened once, only for explicitly selected processes, and released when the tool ends; the actual Task hot path remains one NT all-process query per tick.

Commands (from `src-tauri`):

```powershell
cargo run --bin task-metric-parity -- --name junie --samples 20 --interval 900
cargo run --bin task-metric-parity -- --pid 45444 --samples 20
cargo run --bin task-metric-parity -- --self-stress --samples 12 --interval 900
```

`--self-stress` runs a bounded single-core load **within the audit process only**, without spawning or modifying other processes. It stops after the requested samples and is never enabled by default. Each sample is JSON Lines with actual elapsed wall time, NT query duration, native and Win32 normalized process CPU%, private and full working-set bytes, and absolute difference in CPU **percentage points**; the final line includes p50/p95 and number of paired observations. This is a reproducible *counter-parity* test, not a direct capture of Task Manager's UI refresh pipeline.

Observed on Windows 11 23H2, 24 logical processors:

| Run | Paired intervals | Native-vs-Win32 CPU absolute error p50 / p95 | Max NT query | Qualifier |
| --- | ---: | ---: | ---: | --- |
| `--name junie --samples 12` | 24 (2 PID identities x 12) | 0.000 / 0.000 percentage points | 45.025 ms | Mostly idle; NT private and full resident memory matched Win32 every observed pair |
| `--self-stress --samples 12` (initial audit, superseded) | 12 (own PID) | **Invalid old p95**: rounding excluded a 1.396 pp startup outlier | 57.623 ms | Baselines were taken at different times, before target handles and the stress worker were ready. Not a trusted parity summary. |
| `--self-stress --samples 16` (corrected) | 16 (own PID) | 0.000 / **0.139** percentage points | **43.843 ms** | Same-process sustained 4.75–5.45% CPU; max absolute difference 0.140 pp; max private-working-set drift 192,512 bytes between sequential NT and Win32 reads. |

**Statistical correction:** The original diagnostic incorrectly used rounded `(n-1) × p` indexing for p95, suppressing extreme tail observations in small samples. It also took the first native CPU baseline before target handle resolution and stress-worker startup, producing an unmatched first interval (1.396 pp error in that run). The updated diagnostic refreshes and aligns both baselines after startup, uses Type-7 interpolated quantiles, reports the maximum absolute difference explicitly, and tests the 12-sample outlier case. Its opt-in busy worker is owned by an RAII guard and is stopped and joined even on a failed query. The superseded run is retained above to make the correction auditable.

No PID reuse, authorization failures or process exits occurred in those selected identities during the short tests. The independent Win32 reads immediately follow the NT query rather than occurring at *exactly* the same instant, so bursty workloads can produce a nonzero difference even with correct counters. These results validate *native CPU time* and resident-memory measurements, **not** numerical fidelity to legacy Task Manager CPU Utility on 23H2.

### Sampling provenance and honest warming behavior

- `Snapshot.cpuSampleIntervalMs`: actual monotonic time separating **successful** observations used for the process CPU / I/O denominators. A skipped NT sample contributes to this elapsed time when the next valid snapshot arrives.
- `Snapshot.cpuSampleSource`: `nt-kernel` for the native NT path, `sysinfo` on portable fallback. No UI claim that these sources always provide identical semantics.
- `Snapshot.capturedAt` on native Windows now reflects the approximate **NT query midpoint**, not the later moment when per-PID metadata work completes. Global system CPU is collected independently; this timestamp primarily describes the process roster.
- `ProcessRow.cpuReady`: false for a process identity with no prior valid sample; the UI displays `—` rather than treating **unmeasured** CPU as **measured zero**. It becomes true after a pair of valid observations for the exact process identity. Frontend structural sharing invalidates rows on this transition.
- The column is labeled **CPU (time)**, and the header/cell tooltips explain normalization, sample duration, and why it may differ from CPU Utility. No new per-PID Win32 calls are introduced in Task's production monitor loop.

### Remaining apples-to-apples verification

For Windows Task Manager **Details**, compare time-based CPU against time-based CPU for the same PID and matched sampling window. For the 23H2 **Processes** page, explicitly identify that the older `CPU Utility` definition may differ due to clock/performance-state scaling. Neither the raw cycle counter nor a single processor-frequency multiplier is a proven substitute for Windows' full utility metric. Only introduce an optional dedicated utility column after proving a kernel-counter mapping against controlled frequency changes on this OS; do not silently replace the accurate time-based measurement.

A rigorous direct comparison against the legacy Task Manager UI would require a synchronized per-PID capture or an equivalent independently documented CPU Utility reference. Task Manager's grouped `junie (3)` is not the same as matching all three executable names or summing one PID. Exact group membership must be determined separately.


### Degraded Windows fallback: consistent resident-memory semantics

A second defect was found during continuation. After native enumeration fails repeatedly, Task moves to the slower `sysinfo` process sampler. Previously, the fallback used a private working-set value whenever an *optional* NT supplement succeeded, but changed to total resident memory when the supplement failed. Those are not interchangeable counters; a flaky optional query could create apparent memory spikes unrelated to the process.

The fallback now **always** uses `sysinfo`'s resident working set for `row.memory`, while still joining optional native *metadata* with PID+creation-time validation. Its process table header becomes **Memory (resident)**, with a tooltip noting that shared pages are included and private-memory parity is not promised. On a healthy Windows native path, the primary column remains **Memory (private)** and the distinct `Working set (total)` column remains available. This avoids semantic switching without introducing per-process Win32 queries or another blocking collector in the UI path.


## Continuation: PID-ancestry attribution and CPU-cycle evidence

### Why this was next

The original screenshot compared a single `junie.exe` PID in Task against a Windows Task Manager application group `junie (3)`. Those are different populations. Correcting CPU time did not solve the comparison because the app-group membership and aggregation were not even being measured on equivalent cohorts.

Two new **opt-in** columns are implemented, with no additional production native process enumeration:

- **Subtree CPU**: sum of time-normalized `row.cpu` across the parent PID and every valid transitive descendant in the **complete process snapshot**. Remains invariant when searching or collapsing the tree. Displays unavailable if *any* included process has not accumulated a valid two-point CPU baseline; it never silently replaces missing CPU usage with zero.
- **Subtree memory**: sum of **private working-set** bytes across those distinct processes on the native Windows path. Full working sets must not be added across processes because shared pages would be double-counted. When Task has fallen back to `sysinfo` and has only complete resident sets, this column explicitly displays **unavailable**, rather than falsely presenting an additive quantity.

Neither column claims to reconstruct the Task Manager application-group classifier. In particular, a tree may include utility services Task Manager chooses to display separately, and app grouping may include processes outside simple ancestry. Both metrics are diagnostic attribution, not exact application-group parity.

### One canonical graph across table, search, and rollups

`canonicalProcessParentIndices()` in `src/lib/process-tree.ts` is now the single parent-edge authority for `flattenProcessTree`, `includeAncestors`, and `buildProcessSubtreeTotals`. It rejects self-parents, missing parents, and parents newer than a child; it breaks malformed parent cycles at the smallest PID, deterministically and independently of sort order. No recursive traversal or per-node copied ancestry arrays. A bottom-up leaf queue computes inclusive counts and additive metrics in O(processes) time and space; a 20,000-PID worst-case chain completed in 10.65 ms in one focused synthetic run (not a UI paint benchmark).

To distinguish Windows processes created **within the same second**, the Windows native monitor now carries the exact NT `creation_ticks` as a decimal `creationTicks` string interned with process metadata. Decimal comparisons avoid the precision loss of JavaScript numbers when handling Windows FILETIME values above 2^53. Older/portable rows retain the best available second-level safety check. This token is read-only: PID+creation identity verification for destructive actions remains on the native side.

Subtree metrics are generated only when the columns are selected or used as the sort key. Native process rows remain immutable, and the existing 20k-row UI tests continue to measure snapshot reconciliation and virtualization. Additional focused tests cover cycles in different input orders, search ancestry, changed creation tokens, same-second PID reuse, missing CPU baselines, degraded memory, and 20k linear complexity.

### CPU Utility investigation: no fabricated percentages

Microsoft documents the distinction between time-based CPU usage and processor utility (performance-state adjusted). On this host, `Processor Information(_Total)` provides both `% Processor Time` and `% Processor Utility`; `Process V2` offers per-PID `% Processor Time` but **no per-PID `% Processor Utility`**. Three system-wide PDH readings under changing load were:

| Sample | Processor Utility | Processor Time |
| --- | ---: | ---: |
| 1 | 33.411% | 36.523% |
| 2 | 59.734% | 62.449% |
| 3 | 33.789% | 35.294% |

These totals are not a valid multiplier for any specific PID. Relevant official guidance:
- https://learn.microsoft.com/en-US/troubleshoot/windows-client/performance/cpu-usage-exceeds-100
- https://learn.microsoft.com/en-us/windows/win32/perfctrs/collecting-performance-data
- https://learn.microsoft.com/en-us/windows/win32/api/realtimeapiset/nf-realtimeapiset-queryprocesscycletime

The native NT process scanner also reports `SYSTEM_PROCESS_INFORMATION.CycleTime` to the **audit** layer; the independent `QueryProcessCycleTime` Windows API validates these cumulative thread-cycle counters. An opt-in self-load diagnostic measured a per-PID ratio of roughly **3.26 to 4.34 billion cycles per CPU-time second** over 12 intervals, illustrating that a fixed frequency conversion would not be defensible. These cycles are **not** automatically converted to a `CPU Utility` column, since that would require a validated nominal-performance denominator and comparison against a true per-PID utility reference. The production process sampler retains the verified time-based CPU percentage, and has no new per-PID Win32 calls or extra heavy collection paths.

### Remaining verification limits

Native/Win32 counter agreement and synthetic tree tests do **not** prove pixel-level UI acceptance, an exact Task Manager 23H2 per-PID Utility correlation, or the proprietary application group classifier. An actual synchronized same-PID Task Manager display capture, with matched refresh intervals and a documented utility reference, remains separate work. No Task Manager binary modification or OS power-management setting changes were performed.

### Independent Process V2 PDH reference and sampled attribution (continuation)

`scripts/verify-process-metrics.ps1` is an opt-in, **read-only** Windows Process V2 counter collector. It resolves the counter instance by exact PID embedded in the counter path (e.g. `Process V2(junie:45444)`), records the process start time and rejects PID reuse, and captures the following in JSON Lines: timestamp, normalized `% Processor Time`, private working set, and **independent** system-wide Processor Time / Processor Utility. It does not assume a per-PID Utility counter exists or sample the private working set by scanning every PID.

```powershell
# From Task repository root; non-elevated, does not open or affect Task Manager
.\scripts\verify-process-metrics.ps1 -TargetPid 45444 -Samples 20
```

A paired **exploratory** stress run used `task-metric-parity --self-stress --samples 20` and started the independent PDH collector while that process was active. Four PDH samples completed before the test process exited and invalidated its counter; the original collector returned a PDH error and was updated to emit a classified `identity-lost` record on process exit or generation change. A subsequent 3-sample live PID probe of the updated collector completed successfully.

Nearest-timestamp native versus Process V2 machine-normalized CPU, with differing sampling windows:

| PDH CPU time % | Native CPU time % | Absolute difference (percentage points) | Midpoint delta |
| ---: | ---: | ---: | ---: |
| 4.818 | 5.154 | 0.336 | 412 ms |
| 4.954 | 5.035 | 0.081 | 37 ms |
| 5.321 | 5.426 | 0.106 | 251 ms |
| 5.380 | 5.241 | 0.139 | 322 ms |

**Do not treat the four observations as a full p95 validation:** the two collectors' windows are not synchronized and the sample count is low. The PDH sample recorded an active process in approximately the same 4.8–5.4% machine-normalized CPU band as native NT. Use longer, co-scheduled captures and aligned windows before reporting a firm quantified accuracy improvement, and continue to distinguish Task Manager's Process-group Utility on 23H2 from time-based per-PID metrics.

The production UI's compact footer now shows the collector source, scan duration, actual CPU delta interval, and capture timestamp. This makes asynchronous/slow samples easier to recognize directly instead of interpreting values as perfectly synchronized.

### Exact process lifetime identity throughout UI and action read paths

A subsequent audit discovered that the earlier frontend identity string used `pid:startedAt`, where `startedAt` has **whole-second** resolution. Although the existing native terminate and priority-write operations independently validate full FILETIME tokens, a PID recycled within the same second could still inherit stale frontend selection, a stable-sorting slot, a collapsed-tree state, or a cached reputation result. Particularly, a stale selection's `get_process_identity(pid, startedAt)` query previously accepted any process with that PID and creation **second** and returned the **new** process's full FILETIME, potentially making the confirmation operate on a different process than the one originally selected.

Corrections:
- `processKey(row)` now uses `PID:exact FILETIME string` whenever native `creationTicks` is present. Browser preview and old portable snapshots without this field preserve their previous `PID:startedAt` behavior. The token remains a decimal **string**, never a lossy JavaScript Number.
- React selection keys, virtual-row DOM IDs and `aria-activedescendant`, expanded/collapsed process-tree state, reputation lookup/sorting, and stable reordering all track the full lifetime token. A recycled PID becomes a **new** row and cannot inherit the previous process's actions or UI state.
- The native `get_process_identity` command accepts the selected optional `creationTicks` string and rejects a mismatch with the live Win32 full creation FILETIME, not merely the same integer second. Both file-reveal and terminate-token confirmation queries now supply it.
- Native `get_process_priority` accepts the optional selected full token and rejects a different live process identity. Priority mutations already check their exact creation identity on the mutation handle.
- Frontend ancestry uses one cycle-safe, exact-time-aware parent-link algorithm, so collapse/search and subtree statistics cannot disagree on who belongs to whom.

Tests add a same-second PID-reuse example with distinct FILETIMEs, stale selection index rejection, collapsed-state noninheritance, stable reordering after PID reuse, and static checks on UI/native identity-verification handoff.

This is a **correctness and action-target safety improvement**, not a claim that the old code performed an incorrect termination in a real observed session. It also does not transform Task's inclusive PID-ancestry group into Task Manager's application-group classifier.
