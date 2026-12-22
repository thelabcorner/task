# Taskmgr metric semantics — Lane B recovery (CPU accounting first)

Date: 2026-11-11. Lane: B (metrics and numerical semantics).
Scope: installed, unmodified `C:\Windows\System32\Taskmgr.exe`, Windows 11 23H2 host.
Status: strongest evidence-backed reconstruction available in this pass; unresolved items are listed explicitly rather than closed by inference.

This document is a **lane output**. It is not an atlas. It does not edit `src/**` or `src-tauri/**`, does not launch, stress or instrument Task Manager, and does not modify the original Ghidra project.

## 0. Build identity and evidence base

| Item | Value |
|---|---|
| Image | `C:\Windows\System32\Taskmgr.exe` |
| File / product version | `10.0.22621.6133 (WinBuild.160101.0800)` |
| SHA-256 | `4043A48F5A326AD7811255F8ACE0F1B90D6AEE38B98D41BE92B181F8A4F1FD46` |
| Host OS | Windows 11 23H2, build 22631, 24 logical processors |
| Ghidra | 12.1.4, program `Taskmgr.exe`, image base `0x140000000` |
| PDB | `W:\Temp\taskmgr-re\symbols\Taskmgr.pdb`, GUID `{7483F7CD-32D1-4C74-EBF9-75E76A317F95}`, matches the PE CodeView GUID; PDB age 2 vs PE age 1 (same link identity, different iteration) |

Primary evidence used:

1. Pre-existing decompilation exports `W:\Temp\taskmgr-cpu-functions.txt`, `W:\Temp\taskmgr-cpu-analysis.txt`, `W:\Temp\taskmgr-cpu-callgraph.txt` (Ghidra 12.1.4, Oct 13 2026) and `artifacts/taskmgr-imports.tsv`, `artifacts/taskmgr-callsite-report.tsv`.
2. Peer-recovered public symbols (`W:\Temp\taskmgr-re\symbols\Wdc-symbols.tsv`, `ProcessMonitor-symbols.tsv`). Cross-lane message from the symbols owner confirmed `WdcProcessMonitor::Update 0x140029810`, `UpdateProcess 0x140029C50`, `WdcGetTimeStampCounter 0x140025640`, `WdcGetDpcIsrCycleTime 0x14002B8FC`, `UpdateQuery 0x14002B73C`, `UpdateQuantum 0x140038230`.
3. **New targeted decompilation** (this lane, on a copy): `WdcCpuMonitor::Query 0x140051470`, `WdcCpuMonitor::UpdateQuery 0x1400251A8`, `WdcProcessMonitor::UpdateProcessMemUsage 0x1400308A0`, `WdcProcessMonitor::UpdateQuantum 0x140038230`, `WdcApplicationsMonitor::_UpdateSystemUtilizationColumns 0x14005477C`, `WdcApplicationsMonitor::GetMemoryPercentage 0x1400ED10C`, `TmFormatCPUTimeForDisplay 0x1400A759C`.
4. Raw read-only PE inspection (this lane, PowerShell): import/string scan of `Taskmgr.exe`, UTF-16 string scan of the localized resource `C:\Windows\System32\en-US\taskmgr.exe.mui`, and 8-byte reads of named globals.
5. Repo docs listed in the task (`cpu-accounting-parity-2026-10-13.md`, `taskmanager-metric-parity-2026-10-11.md`, `system-cpu-pdh-parity-2026-10-31.md`, `system-memory-pdh-parity-2026-10-31.md`, `gpu-performance-parity.md`, `taskmgr-native-performance-audit-2026-10-10.md`).

Nothing in this lane executed Task Manager, attached a debugger, ETW-traced, or mutated the image or the original Ghidra project.

## 1. Executive adjudication

### 1.1 CPU Time vs CPU Utility — resolved at binary level

`WdcProcessMonitor::UpdateProcess` computes **two distinct per-process utilization numbers on every update**, into two distinct object fields:

* **CPU time basis** — `Δ(UserTime + KernelTime)` over elapsed system time, normalized by logical processor count, scaled by 100, then **clamped to 99.0**.
* **Cycle basis** — `Δ(CycleTime)` over a separately measured reference-cycle delta, normalized by logical processor count, scaled by 100, **with no clamp**.

They are not aliases. They use different cumulative counters, different denominators, different guards, and different clamps. The CPU-time number cannot be derived from the cycle number on a frequency-varying machine, and vice versa.

The installed build's own localized column set is

```
Name | PID | User name | Session ID | CPU | CPU time | Cycle | Working set (memory) | Peak working set (memory) |
Working set delta (memory) | Memory (active private working set) | Memory (private working set) |
Memory (shared working set) | Commit size | Paged pool | NP pool | PF Delta | Page faults | ...
```

with tooltips (same MUI resource, immediately adjacent strings):

* `CPU` → “Total processor utilization across all cores”
* `CPU time` → “Total processor time, in seconds, used by a process since it started”
* `Cycle` → “Current percent of CPU cycle time consumption by the process”

Therefore, on **10.0.22621.6133**:

| Question | Adjudication | Confidence |
|---|---|---|
| Are “CPU” and “CPU time” the same? | No. “CPU” is an interval percentage; “CPU time” is cumulative seconds since process start. | Confirmed (code + MUI) |
| Is there a per-PID “CPU Utility” column in this build? | **No.** The localized column list contains `CPU`, `CPU time`, `Cycle`; the only `Utility` string in the MUI is the Edge/Chromium process type. | Confirmed for this build |
| Is the cycle-based percentage labeled Utility here? | No; it is labeled `Cycle` and its tooltip says “percent of CPU cycle time”. | Confirmed |
| Does the cycle path correspond to Microsoft's “Processor Utility” concept? | Not established. The arithmetic is frequency-sensitive in principle, but the installed binary does not name it Utility and there is no per-PID Utility PDH counter on this host. | Strongly inferred only as a hypothesis; **not confirmed** |

Consequence for the repo: the statement in `docs/taskmanager-metric-parity-2026-10-11.md` / `docs/cpu-accounting-parity-2026-10-13.md` that Windows 11 23H2 exposes a per-PID **CPU Utility** column is **not supported by this binary's resources**. What exists is a per-PID **Cycle** percentage. The 24H2 “Processes CPU standardized with Performance” change may have renamed or re-sourced a column on later builds; that is a cross-version question this lane cannot close from a 23H2 image.

### 1.2 Historical cycle equation — confirmed, but for the Cycle path

Claim under test:

```
100 × Δprocess_cycles / (Δreference_cycles × logical_processor_count)
```

**Confirmed**, exactly, for the cycle-basis field of `WdcProcessMonitor::UpdateProcess` (see §3.2). The scale factor is not a literal in the function: it is the double constant at **RVA `0x1402B8048` = `100.0`** (`00 00 00 00 00 00 59 40`). The logical-processor count is the 16-bit global **`DAT_1404EEC10`**, written by `WdcCpuMonitor::Query` from `+0x212` of its monitor object, with a divide-by-zero fallback of 1.

It does **not** map to a column named “CPU Utility” in this build. It maps to the column named **Cycle**. It also is **not** the path that produces the normal `CPU` percentage; that is the time-based path.

## 2. Data flow

### 2.1 One refresh of the process monitor

`WdcProcessMonitor::Update` (`0x140029810`), driven by the UI/timer loop:

1. Read `KUSER_SHARED_DATA.SystemTime` (`0x7FFE0014`, seqlock retry on `0x7FFE0018 != 0x7FFE001C`). This is a 100 ns since-1601 timestamp.
2. `WdcGetTimeStampCounter(&pre)` (`0x140025640`) **before** the process query.
3. `WdcExpandingCall(WdcQueryProcessInformation, ...)` (`0x140025EC0` / `0x140025B70`) — one bulk `NtQuerySystemInformation(SystemProcessInformation = 5)` with a growing buffer.
4. `WdcGetDpcIsrCycleTime(&DAT_1404F12E8)` (`0x14002B8FC`) — independent system DPC/ISR cycle total.
5. Re-read `SystemTime`, then `WdcGetTimeStampCounter(&post)` **after** the query.
6. Compute and store two independent denominators:
   * elapsed system time = `SystemTime_now − SystemTime_previous_start` (100 ns);
   * reference-cycle delta = `post − previous_pre` (cycles), only when the previous reference is non-zero and `post >= previous_pre`.
   Store `pre` as the new reference baseline.
7. `WdcProcessMonitor::UpdateQuery` (`0x14002B73C`) — post-processes the bulk buffer.
8. For each `SYSTEM_PROCESS_INFORMATION` record: `WdcProcessMonitor::UpdateProcess` (`0x140029C50`), accumulating `AllProcessCpuUsage` and `AllProcessCycleUsage` into two doubles.
9. Call `UpdateProcess` once more on a **synthetic record** `&DAT_1404F12D0` with `_DAT_1404F1320 = 1` — the aggregate pseudo-process path.
10. `WdcProcessMonitor::UpdateQuantum` (`0x140038230`) per list entry, using the accumulated time-based total.
11. Post a UI invalidation message.

Important structural point: the two denominators cover **different windows**. The time denominator runs previous-update-start → current-update-start; the reference-cycle denominator runs previous-update-pre-query → current-update-post-query, i.e. it includes the current query duration. The two percentages are therefore not strictly co-windowed, even before any frequency effect.

### 2.2 Per-process field map proven from code

`SYSTEM_PROCESS_INFORMATION` base (x64) as used by `UpdateProcess`:

| Offset | Field | Proven by |
|---:|---|---|
| `0x18` | `CycleTime` (u64, cumulative cycles) | cycle branch `local_3c8[3]` |
| `0x20` | `CreateTime` (u64, FILETIME) | identity check against cached `[0xDA]`/`[0xD7]` |
| `0x28` | `UserTime` (u64, 100 ns) | CPU-time branch |
| `0x30` | `KernelTime` (u64, 100 ns) | CPU-time branch |
| `0x50` | `UniqueProcessId` | `local_3e8[0] = *(uint *)(param_2 + 10)` |
| `0x64` | `SessionId` | `*(uint *)(plVar19 + 100)` copied into the process object |

Cached per-process state in the monitor object (`local_3b8[...]`):

| Slot | Meaning |
|---:|---|
| `[0x29]` | CPU time percentage (time basis), clamped |
| `[0x2D]` | previous cumulative `UserTime + KernelTime` (100 ns) |
| `[0x31]` | **Cycle percentage** |
| `[0xDA]` | previous cumulative `CycleTime` (cycles) |
| `[0xD5]` | running integral of CPU percentage (history/heat data) |
| `[0xDC]` | previous CPU percentage used by that integral |
| `[0xD7]` | cached creation time (identity) |
| `[0xE7]` | non-zero once CPU-time baselines exist |

`WdcGetDpcIsrCycleTime` is a **separate** quantity: `GetProcessorSystemCycleTime` is called per active processor group, the returned per-processor `CycleTime` values are summed, and the result is stored in `DAT_1404F12E8`. It is never added to `UserTime + KernelTime` of any process. This matches the repo doc's warning not to re-add DPC/ISR time.

## 3. Equations and adjudication

Units: `100ns` = Windows tick; `cycles` = CPU cycle-counter units; `N` = logical processor count (16-bit); percentages are machine-normalized (0–100 across all logical CPUs).

### 3.1 Process CPU time percentage (Details “CPU”)

```
cpu_pct = min( 100 × Δ(UserTime_100ns + KernelTime_100ns) / (ΔSystemTime_100ns × N), 99.0 )
```

Implementation: `dVar31 = ((Δcpu / Δsys) / N) × 100.0`, then `dVar32 = min(dVar31, 99.0)` using `DAT_1402DE650 = 99.0` (RVA `0x2DE650`).

* Only computed when the process object already had a baseline and `prev_total < current_total`; otherwise the stored percentage is `0.0`.
* First sample and counter-regression semantics therefore depend on how a new object initializes `[0x2D]`; the visible arithmetic would produce a large value clamped to 99 if the slot were zero. Initialization elsewhere is **not yet proven** (see §8).
* PID 1 (`System`) is special-cased to `param_1[0x498]` instead of the generic delta. The producer of that value is not in the exported function set (**unresolved**).
* The clamp is per-process and applies to the time path only.

### 3.2 Process Cycle percentage (Details “Cycle”)

```
cycle_pct = 100 × ΔCycleTime_cycles / (ΔReference_cycles × N)
```

Implementation (verbatim shape):

```c
if (param_4 != 0 && N != 0) {                     // param_4 = reference-cycle delta
  if (prev_CycleTime < curr_CycleTime) {
    dVar29 = ((double)(curr_CycleTime - prev_CycleTime) / (double)param_4)
             / (double)N * dVar30;                // dVar30 = 100.0
  }
}
```

* No clamp; values above 100 are representable.
* `ΔCycleTime <= 0` (reset, reuse, or regression) yields `0.0`, not “unavailable”.
* `ΔReference == 0` yields `0.0`.
* Reference source: `WdcGetTimeStampCounter` reads `NtQueryInformationThread(GetCurrentThread(), ThreadCycleTime = 0x17, buffer16)` and returns the **second** `u64` of the 16-byte output (offset +8). The public `THREAD_CYCLE_TIME_INFORMATION` documents one `ULONGLONG`; the second qword is undocumented and its kernel meaning is **not established here** (see §8).
* Because the reference is the *monitor thread's* counter, the denominator is sensitive to that thread's own scheduling and to whether it runs at the same P-state as the measured process. This is a real methodological difference from a machine-wide constant-rate clock and is **not** equivalent to wall time in general.

**Verdict on the historical claim:** confirmed exactly as the Cycle path. “Maps to CPU Utility” is **not** confirmed; on this build it maps to the `Cycle` column, and no `CPU Utility` column exists.

### 3.3 Cumulative CPU time (Details “CPU time”)

```
cpu_seconds = (UserTime_100ns + KernelTime_100ns) / 10,000,000
```

Evidence: the process monitor stores the cumulative 100 ns count; `TmFormatCPUTimeForDisplay` (`0x1400A759C`) passes it to `RtlTimeToElapsedTimeFields` and formats an elapsed time (the same 100 ns base), and the MUI tooltip says “Total processor time, in seconds, used by a process since it started”. `CPU time` is therefore monotonic cumulative time, not an interval rate.

### 3.4 System memory usage percentage (Performance memory gauge)

```
mem_pct = 100 × (TotalPhysicalBytes − AvailableBytes) / TotalPhysicalBytes
```

Evidence: `WdcMemoryMonitor::Query` (`0x140025700`) queries `NtQuerySystemInformation(0xB6, buf, 0x38, 0)`, takes `buf[0]` as total and `buf[1]` as available (bytes), stores `total − available`, and multiplies the ratio by `_DAT_1402B8048 = 100.0`.

### 3.5 Installed physical memory

`GetPhysicallyInstalledSystemMemory(&kb)` — result is in **kilobytes** and is stored separately from the class-0xB6 bytes. This is “Total installed memory”; it is not `TotalPhysicalBytes` and should not be conflated with usable physical memory.

### 3.6 Committed bytes / commit limit

`AtmMemoryView::UpdateMemPerfData` (`0x140143CF0`) queries class `0xB6` into a 0x38-byte buffer and multiplies the u64 at **+0x18** (`CommittedBytes`) and **+0x20** (`CommittedLimit/CommitLimitBytes`) by **`2^-20`** (`DAT_1402B7BA8 = 9.5367431640625e-07`) to display MiB. The class-182 record layout is consistent with the documented `SYSTEM_MEMORY_USAGE_INFORMATION`, but the layout identification is inferred from arithmetic + field order, not from a symbol type.

### 3.7 Paged / non-paged pool (system)

`NtQuerySystemInformation(SystemPerformanceInformation = 2, buf, 0x158)` in the same memory-view function, then two `u32` page counts at **+0x70** and **+0x74** are each converted through a page-count helper with the page size held at monitor `+0x288`. Offsets match `SYSTEM_PERFORMANCE_INFORMATION.PagedPoolPages` / `NonPagedPoolPages`; the page-size multiplication is **strongly inferred**, because the helper itself was not named.

### 3.8 Per-process memory counters

`WdcProcessMonitor::UpdateProcessMemUsage` (`0x1400308A0`) reads and shifts to KiB (`>> 10`):

| NT offset | Field | UI column |
|---:|---|---|
| `0x08` | `WorkingSetPrivateSize` | Memory (private working set) / Memory (active private working set) |
| `0x80` | `PageFaultCount` | Page faults, PF Delta (delta vs cached) |
| `0x88` | `PeakWorkingSetSize` | Peak working set (memory) |
| `0x90` | `WorkingSetSize` | Working set (memory) |
| `0xA0` | `QuotaPagedPoolUsage` | Paged pool |
| `0xB0` | `QuotaNonPagedPoolUsage` | NP pool |

This is the strongest binary evidence in the lane that Taskmgr's per-process memory columns are NT snapshot fields, not PDH.

### 3.9 System disk rate

In `CRUMHelper::CalcSysDiskMetrics` (inside `WdcApplicationsMonitor::Update`, `0x140070660`):

```
interval_s = max( 1, round_half_up( (SystemTime_now_100ns − SystemTime_prev_100ns) / 10^7 ) )
rate       = Δcumulative_counter / interval_s
```

The rounding `(+5,000,000) / 10,000,000` and floor-at-1 are visible. The rate is cached into the monitor object and clamped at 100 in the summary-series path. Which underlying cumulative counter is differenced (system-wide transfer counts vs a device counter) is **not** resolved in this pass.

### 3.10 GPU (providers confirmed; equations depend on PDH)

Literal UTF-16 counter paths present in `Taskmgr.exe`:

```
\GPU Engine(*)\Utilization Percentage
\GPU Engine(*)\Running Time
\GPU Adapter Memory(*)\Dedicated Usage
\GPU Adapter Memory(*)\Shared Usage
\GPU Adapter Memory(*)\Total Committed
\GPU Local Adapter Memory(*)\Local Usage
\GPU Non Local Adapter Memory(*)\Non Local Usage
\GPU Process Memory(*)\Dedicated Usage
\GPU Process Memory(*)\Shared Usage
\GPU Process Memory(*)\Total Committed
\GPU Process Memory(*)\Local Usage
\GPU Process Memory(*)\Non Local Usage
```

`PdhAddCounterW` is called for each of these (graphics module). `Utilization Percentage` is a provider-computed percentage (PDH formatted), not a delta the app divides. `Running Time` is a cumulative counter that Taskmgr can use for per-engine busy-time attribution. `Dedicated Usage` etc. are byte counters (per-process for `GPU Process Memory`, adapter-wide for `GPU Adapter Memory`). “Local/Non-local” are NUMA/link topology concepts and must not be collapsed into “dedicated/shared”.

### 3.11 Network

`CalcSysNetMetrics` calls a monitor vtable slot (index 6) and then a helper; the provider is not visible in the decompiled body. `Taskmgr.exe` imports `GetIfEntry2` and `GetAdaptersAddresses` from `IPHLPAPI.DLL`, which is the plausible source for per-interface octet counters and link speed. The MUI exposes “Network utilization”, “Send (B/sec)”, “Receive (B/sec)”, “Downloads”, “Uploads”. The exact counter and the utilization denominator (link speed vs observed maximum) are **unresolved**.

## 4. Metric map (source / sampling / numerator / denominator / consumer)

Confidence: **C** = confirmed from code or binary data; **S** = strongly inferred; **T** = tentative.

| # | Metric | Source (API/provider) | Cumulative or instantaneous | Sampling | Numerator / denominator | Scale | Consumer | Version | Conf. |
|---:|---|---|---|---|---|---|---|---|---|
| 1 | Process CPU % (“CPU”) | NT `SystemProcessInformation` user+kernel; `KUSER_SHARED_DATA.SystemTime` | instantaneous rate over two cumulative snapshots | process monitor refresh (~1 s class; exact period resolved by UI timer, not measured here) | `Δ(User+Kernel)` / `ΔSystemTime × N` | ×100, clamp 99 | Processes/Details “CPU” | 22621.6133 | C code / S UI binding |
| 2 | Process CPU time (“CPU time”) | same NT snapshot | cumulative | per snapshot, no delta needed | `(User+Kernel)` alone | ÷1e7 → s | Details “CPU time” | 22621.6133 | C |
| 3 | Process Cycle % (“Cycle”) | NT `CycleTime`; reference `ThreadCycleTime` (0x17) | instantaneous rate | same refresh, bracketed reference | `ΔCycleTime` / `ΔReference × N` | ×100, no clamp | Details “Cycle” | 22621.6133 | C code / S UI binding |
| 4 | System CPU % (Performance) | PCW/perflib-V2 counter arrays (`WdcCpuMonitor::UpdateQuery 0x1400251A8`), `PdhCollectQueryData 0x140051CE0` for the PDH side | instantaneous rate | CPU monitor cadence (independent thread) | per-instance `(counterΔ / timebaseΔ)`, aggregated | ×100, clamp 100 in `WdcCpuMonitor::Query` | Performance CPU chart / sidebar | 22621.6133 | S (equation visible; counter IDs not) |
| 5 | DPC/ISR system cycle time | `GetProcessorSystemCycleTime` per group (`WdcGetDpcIsrCycleTime 0x14002B8FC`) | cumulative, summed per group | per process refresh | per-processor cycle sums | raw cycles | internal / system accounting | 22621.6133 | C |
| 6 | Installed physical memory | `GetPhysicallyInstalledSystemMemory` | static-ish | on monitor init/refresh | returned KB | KB | Memory “Total installed” | 22621.6133 | C |
| 7 | Memory usage % | NT class `0xB6` (0x38 B) | instantaneous ratio of cumulative counters | memory monitor cadence | `(TotalBytes − AvailableBytes)` / `TotalBytes` | ×100 | Memory gauge/chart | 22621.6133 | C |
| 8 | Committed / commit limit | NT class `0xB6` offsets 0x18 / 0x20 | cumulative | memory view | bytes | ×2^-20 → MiB | Memory page | 22621.6133 | C arithmetic / S layout |
| 9 | Paged / non-paged pool | NT `SystemPerformanceInformation` (2), offsets 0x70 / 0x74 | cumulative pages | memory view | pages × page size | bytes | Memory page | 22621.6133 | S |
| 10 | Per-process working set / private WS / peak WS / paged / NP pool / page faults | NT `SystemProcessInformation` offsets 0x90 / 0x08 / 0x88 / 0xA0 / 0xB0 / 0x80 | cumulative (PF Delta = delta) | per process refresh | field value, `>>10` to KiB | KiB | Details memory columns | 22621.6133 | C |
| 11 | System disk transfer rate | helper inside `WdcApplicationsMonitor::Update` (rumhelper) | instantaneous rate | rounded to whole seconds, min 1 s | `Δcumulative` / `interval_s` | bytes/s (formatted B/s…GB/s) | Performance disk panel | 22621.6133 | S (equation C, counter source unresolved) |
| 12 | GPU engine utilization | PDH `\GPU Engine(*)\Utilization Percentage` (+ `Running Time`) | provider-computed %; Running Time cumulative | GPU sampler cadence | provider-defined | % | GPU charts / all-engines grid | 22621.6133 | C provider path |
| 13 | GPU memory usage | PDH `\GPU Adapter Memory(*)\{Dedicated,Shared,Total Committed}` and `\GPU Process Memory(*)…` | cumulative bytes | GPU sampler cadence | provider value | bytes | GPU memory chart / per-process GPU memory | 22621.6133 | C provider path |
| 14 | Network rate / utilization | IPHLPAPI (`GetIfEntry2`, `GetAdaptersAddresses`) via monitor vtable | instantaneous rate | network sampler cadence | `Δoctets` / interval; utilization denominator unresolved | B/s, % | Network panel | 22621.6133 | T |

## 5. Memory taxonomy — kept distinct

The MUI itself defines the intended semantics, and they are not interchangeable:

* **Total installed memory** — `GetPhysicallyInstalledSystemMemory` KB. Firmware-visible installed amount.
* **Total physical (usable)** — class 0xB6 `TotalPhysicalBytes` (bytes). This is the denominator of memory usage %.
* **Available** — class 0xB6 `AvailableBytes` (bytes); tooltip: “Amount of memory (including Standby and Free memory) that is immediately available for use by processes, drivers, or the operating system”.
* **In use** — computed as `Total − Available` for the percentage gauge. Do **not** reconstruct it by summing per-process private working sets; kernel, cache, shared pages and pools are outside that sum.
* **Cached** — tooltip: “Amount of memory (including standby and modified memory) containing cached data and code…” ⇒ Cached = Standby + Modified, not equal to `SystemCache`.
* **Standby** — tooltip: memory “not currently in use, and that will be repurposed first…”.
* **Modified** — tooltip: “Memory whose contents must be written to disk before it can be used for another purpose”.
* **Free** — tooltip: “Memory that is not currently in use, and that will be repurposed first…” (free vs standby wording overlaps; keep the two as distinct list membership, not synonyms).
* **Committed / commit limit** — class 0xB6 bytes; commit is a charge against the pagefile+RAM limit, not resident memory.
* **Paged pool / Non-paged pool** — kernel pool page counts from class 2, converted to bytes; these are kernel allocations, not process private bytes.
* **Per-process private working set** — `WorkingSetPrivateSize` (0x08). This is the Task Manager Processes default memory column, and it is not the full working set.
* **Per-process working set (total)** — `WorkingSetSize` (0x90), includes shared pages; must not be summed across processes.
* **Commit size** — `PagefileUsage`/private committed bytes; not the same as private working set.
* **Memory composition bar** — `BarchartInuse`, `BarchartModified`, `BarchartStandby`, `BarchartFree`, `BarchartAvailable` resource names exist, but the provider that fills the four segments is **not** recovered in this pass. Treat the segment values as unresolved.

The repo's `system-memory-pdh-parity-2026-10-31.md` already excludes `\Memory\Cache Bytes` from like-for-like scoring; this binary evidence supports that exclusion: Taskmgr's “Cached” is a UI composition concept (standby+modified), while `SystemCache`/`Cache Bytes` are different accounting scopes.

## 6. System process records

`WdcProcessMonitor::Update` walks the NT process list and calls `UpdateProcess` for every record, then calls it once more on a synthetic record at `&DAT_1404F12D0` with `_DAT_1404F1320 = 1`. The accumulated doubles `AllProcessCpuUsage` and `AllProcessCycleUsage` are passed as the per-record contribution outputs, and `AllProcessCpuUsage` is logged if it exceeds 100.

Consequences:

* The synthetic record participates in the same arithmetic but is not a real PID record; its identity fields and baseline initialization are internal.
* PID 1 (`System`) bypasses the generic CPU-time delta and reads `param_1[0x498]`; the producer of that value is not in the recovered set. Do not assume the System row is computed like an ordinary process.
* The Processes page aggregation (`UpdateQuantum`, `0x140038230`) is fed the **time-based** total (`param_3`), not the cycle total. That is evidence that group/aggregate CPU consumption is time-based; it does not by itself prove what the per-row `CPU` column binds to.

## 7. What is confirmed vs inferred vs tentative

### Confirmed (code or binary data)

1. Two independent per-process percentages exist; fields `[0x29]` (time) and `[0x31]` (cycle).
2. Time equation, 100 ns units, `N` normalization, `min(..., 99.0)` clamp.
3. Cycle equation, reference-cycle denominator, 100.0 scale, no clamp, zero-on-reset.
4. `_DAT_1402B8048` is exactly `100.0`; `DAT_1402DE650` is exactly `99.0` (8-byte `.data` reads at RVA `0x2B8048` / `0x2DE650`).
5. `DAT_1404EEC10` is a 16-bit logical processor count sourced from `WdcCpuMonitor::Query` `+0x212`.
6. `WdcGetDpcIsrCycleTime` sums `GetProcessorSystemCycleTime` across processor groups and is separate from process times.
7. Process CPU time percentage uses `UserTime + KernelTime` only; DPC/ISR are not added.
8. Installed RAM source is `GetPhysicallyInstalledSystemMemory` (KB); memory usage % is `(total − available)/total × 100` on class-0xB6 bytes.
9. Per-process memory columns map to specific `SYSTEM_PROCESS_INFORMATION` offsets listed in §3.8.
10. GPU counter paths are literal in the image; PDH is used for GPU.
11. The localized Details column set on this build is `CPU`, `CPU time`, `Cycle` (no `CPU Utility`).

### Strongly inferred

1. UI binding: `CPU` ↔ field `[0x29]`, `Cycle` ↔ field `[0x31]`, `CPU time` ↔ cumulative 100 ns. Based on the code's value semantics plus the ordered MUI tooltips; no synchronized GUI capture was made.
2. System CPU % uses PCW/perflib-V2 raw counter arrays and computes per-instance ratios of value-delta over timebase-delta, clamped to 100.
3. Pool byte conversion is `page_count × page_size` (`page_size` at monitor `+0x288`).
4. Disk rate counter is a system-wide cumulative byte/operation count, not a per-device PDH instance.
5. Network data comes from IPHLPAPI interface rows (`InOctets`/`OutOctets` and link speed).

### Tentative

1. `ThreadCycleTime`'s second qword is a constant-rate reference clock. The call shape and use are confirmed; the kernel semantics of the second qword are not documented in the public structure.
2. The cycle percentage is the historical “utility-like” metric. Frequency sensitivity is plausible; equivalence to Microsoft `% Processor Utility` is not proven.
3. The memory composition segments come from the Superfetch/prefetch memory-list query in `WdcMemoryMonitor::Query` (`local_80`, 0x30-byte records, page-size multiply).
4. GPU `Running Time` is used to build per-engine busy-time charts.

## 8. Unresolved and contradictory evidence

1. **`CPU Utility` column does not exist on 10.0.22621.6133.** The repo docs assert a 23H2 per-PID Utility column; the MUI and the binary do not contain one. Either the docs describe a different build (24H2+), or the term was used loosely for the Cycle column. This must be settled by a build-specific resource check on the target OS before any parity claim.
2. **ThreadCycleTime second qword.** Public `THREAD_CYCLE_TIME_INFORMATION` is a single `ULONGLONG`; the binary reads a 16-byte output and uses offset +8. What that counter measures (TSC vs core cycles vs reference clock) is unknown. It determines whether the cycle percentage is wall-rate-normalized or frequency-normalized.
3. **Reference denominator window.** It spans previous-pre-query → current-post-query, while the time denominator spans previous-start → current-start. The mismatch is real in code; its numerical effect is unmeasured.
4. **First-sample and reset behavior for the CPU-time percentage.** The code yields `0.0` when a baseline exists and the counter does not advance; a zero-initialized baseline would produce a large value clamped to 99. The initialization of `[0x2D]` for newly created records was not recovered.
5. **PID 1 special case.** `param_1[0x498]` source is outside the recovered functions.
6. **System CPU counter identity.** `WdcCpuMonitor::UpdateQuery` parses PCW arrays with `"%u,%u"` instance names and computes ratios, but the counter IDs/paths (Time vs Utility vs Performance) are not visible in the decompiled body.
7. **Disk counter source.** The rate equation is visible; the cumulative counter being differenced is not.
8. **Network provider and utilization denominator.** Vtable dispatch obscures it; whether “Network utilization” is link-speed-normalized or peak-normalized is unknown.
9. **Memory composition provider.** The four bar segments are named resources but their arithmetic was not recovered.
10. **Processor topology.** `DAT_1404EEC10` is a 16-bit count from the CPU monitor. Behavior above 64 logical processors / multiple processor groups in Taskmgr's process normalization was not tested; the binary does call `GetActiveProcessorGroupCount` for DPC/ISR, which suggests group awareness there but not necessarily in process CPU normalization.
11. **Build scope.** Every binary claim here is for `10.0.22621.6133`. The 24H2 CPU-accounting change is external documentation, not verified in this image.
12. **The Task app's own claims** about 23H2 Utility parity remain unverified; this lane did not run Task or Task Manager, and did not modify either.

## 9. Reproduction

### 9.1 Decompilation (this lane, safe copy)

The original project `W:\Temp\taskmgr-ghidra\TaskmgrCpuParity` was copied (not moved, not modified):

```powershell
robocopy "W:\Temp\taskmgr-ghidra" "W:\Temp\taskmgr-re\b\ghidra" /E
& "W:\Toolchains\Ghidra\current\support\analyzeHeadless.bat" `
  "W:\Temp\taskmgr-re\b\ghidra" TaskmgrCpuParity `
  -process "Taskmgr.exe" -noanalysis `
  -scriptPath "W:\Temp\taskmgr-re\d\scripts" `
  -postScript DecompileFuncs.java "W:\Temp\taskmgr-re\b\out\decomp" `
  140051470 1400251a8 1400308a0 140038230 14005477c 1400ed10c 1400a759c
```

Outputs: `W:\Temp\taskmgr-re\b\out\decomp\func_*.c` (git-ignored temp workspace, not a deliverable).

### 9.2 Constant reads (PowerShell, read-only)

RVA → file offset via the PE section table, then 8 bytes read as IEEE-754 double:

| RVA | Value | Use |
|---:|---:|---|
| `0x2B8048` | `100.0` | percent scale |
| `0x2DE650` | `99.0` | CPU-time clamp |
| `0x2B7BA8` | `9.5367431640625E-07` (2⁻²⁰) | bytes → MiB |
| `0x2B97F8` | `0.0001` | epsilon in RUM helper |
| `0x2DE5E8` | `0.5` | rounding |

### 9.3 Symbol lookup

`W:\Temp\taskmgr-re\b\symbols\publics-rva.tsv` (this lane) and the peer-owned `Wdc-symbols.tsv` / `ProcessMonitor-symbols.tsv`. Public-symbol RVA = `0x1000 + section-1 offset`; verified against `WdcQueryProcessInformation` (PDB `0001:150384` → VA `0x140025B70`).

## 10. Lane fragments

* `fragments/cpu-accounting.md` — field-level CPU/cycle data flow and equations.
* `fragments/memory-taxonomy.md` — memory terms, sources, and non-equivalences.
* `fragments/io-net-gpu.md` — disk, network, GPU evidence.
* `fragments/metrics.jsonl` — one machine-readable record per metric (source, sampling, numerator, denominator, consumer, version, confidence).

## 11. Bottom line for downstream lanes

1. Treat Taskmgr's `CPU` and `CPU time` as different measurements, and its `Cycle` as a third. Never label `Cycle` as `CPU Utility` without a build-specific resource check.
2. The historical cycle equation is exact for the Cycle path: `100 × ΔCycleTime / (ΔReferenceCycles × N)`.
3. The reference denominator is the monitor thread's `ThreadCycleTime` counter, not a system-wide clock; this is the main semantic caveat.
4. Do not use the cycle path as a validated per-PID Utility replacement. It is unclamped, reset-to-zero, and has no proven `% Processor Utility` correlation.
5. Taskmgr's memory columns are NT snapshot fields; its memory headline is `(total−available)/total` on class-0xB6 bytes; its “Cached” is a composition concept, not `SystemCache`.
