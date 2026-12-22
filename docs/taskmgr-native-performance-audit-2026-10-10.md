# Task Manager native-performance audit
Date: 2026-10-10  
Target: `C:\Windows\System32\Taskmgr.exe` build `10.0.22621.6133` on Windows `22631`  
SHA-256: `4043A48F5A326AD7811255F8ACE0F1B90D6AEE38B98D41BE92B181F8A4F1FD46`

## Evidence and epistemic status

1. **Observed static evidence (Ghidra 12.1.4, PE imports):** The installed `Taskmgr.exe` directly imports native `NtQuerySystemInformation`, `NtQueryInformationProcess`, `NtQueryInformationThread`, `NtQueryObject`, PDH collection and counter-array APIs, several D3DKMT/DXGI/D3D APIs, thread-pool timers, and SCM service enumeration. Exact report: `artifacts/taskmgr-imports.tsv` (1,175 external symbols; 67 query-matching imports).
2. **Unknown until full call-graph reconstruction:** Which routines invoke those APIs in refresh loops vs initialization, how often they execute, whether calls block the UI thread, memory lifetimes, how DXGI and PDH are scheduled, and whether kernel contention arises during initialization. Imports are declarations; neither their presence nor xref counts establish runtime frequency.
3. **Unknown until tracing:** Actual causes of Task Manager-triggered freezes on this workstation. A Ghidra call graph is static and cannot replace ETW/WPA measurements. Do not attribute freezes to WinUI, Windows bloat, GPU or high-priority scheduling without runtime evidence.
4. **Full Ghidra autoanalysis:** Initial attempt timed out after **our own** `-analysisTimeoutPerFile 120` setting. The initial `.py` postscript also failed because standard headless Ghidra was not launched with PyGhidra; it was replaced by Java scripts. **A new pass with a 240-second limit completed successfully in 230 seconds**, recovering 17,014 functions and a focused static call-site inventory. See `artifacts/taskmgr-callsite-report.tsv`.
5. **Safe runtime tracing:** `scripts/capture-taskmanager-etw.ps1` uses the installed Windows Performance Recorder; opt-in elevated PowerShell only. Its default **does not launch Task Manager**. Trace files can contain potentially sensitive kernel and process information.

## Direct native process-snapshot prototype

### Notable Ghidra call-site findings

| Imported native API | Recovered static references | Important interpretation |
|---|---:|---|
| `NtQuerySystemInformation` | 30 | Multiple code paths reference bulk native queries. Neither the precise info classes nor hot-path frequency are established. |
| `NtQueryInformationProcess` | 7 | Several per-process info paths exist. |
| `GetProcessTimes` | 7 | Timing/process accounting paths exist. |
| `PdhCollectQueryData` | 2 | Performance-counter collection is referenced. |
| `D3D11CreateDevice`, `D3D12CreateDevice`, `CreateDXGIFactory2` | 1 each | **All originate in recovered function `FUN_140136b4c` at `0x140136B4C`**. This is a focused candidate for graphics-initialization decompilation, not proof of a graphics bottleneck. |
| `CreateThreadpoolTimer`, `SetThreadpoolTimer` | 3 each | Timer scheduling is referenced. |
| `EnumServicesStatusExW` | 1 | Native SCM service enumeration path is referenced. |

Ghidra's crossreferences are static sites, not runtime invocation counts, execution cost, ownership of UI threads or critical-path attribution. Without Microsoft PDB symbols, the recovered functions are mostly automatically named `FUN_...`. Further decompilation can annotate intended control flow; only ETW/WPA can establish performance causality.

`src-tauri/src/native_process_list.rs` is an independent read-only process enumeration primitive using `NtQuerySystemInformation(SystemProcessInformation)` on x64 with max 32 MiB buffer; it returns PID, parent PID, process name, working set, thread and handle counts. It does not open N process handles. It checks pointer ranges, strides, sizes, alignment, max process count, and NTSTATUS; tests verify layout and a real Windows self-PID. Does not assume the newer `SystemBasicProcessInformation` is available on Windows 22631.

`task-rescue list` prefers this primitive and falls back to `sysinfo` when incompatible. `task-rescue list-fast` requires the NT path and fails rather than silently falling back. Destructive `task-rescue kill` remains separately gated by the exact process creation FILETIME token and explicit `--yes`; no kill was executed.

One cold-session `cargo run --bin task-bench-sampler -- 30` measured ~800 processes:

| Collection | Median ms | p95 ms | Full metric parity? |
|---|---:|---:|---|
| sysinfo memory-only refresh | 48.07 | 57.54 | No |
| sysinfo CPU+memory+I/O | 105.61 | 188.29 | Yes, except metadata |
| sysinfo CPU+memory+I/O+exe | 107.63 | 225.94 | Existing main sampler |
| Direct NT snapshot | 46.27 | **Not measured** | No, lacks CPU and IO deltas |

The native median speedup over the full sampler is about 2.33×, **not an apples-to-apples performance win**. Against a similar reduced-field memory-only path, median is about 1.04×. The current measurement is wall-clock collector time without WebView2/React, not release-build benchmarks, and no Task Manager comparative timing was recorded.

## Actual bottleneck discrimination via ETW

Collect a short opt-in trace (prefer 10-20 seconds), safely, without forcing a known freeze:

```powershell
# Run an Administrator PowerShell session in the Task repo.
.\scripts\capture-taskmanager-etw.ps1 -DurationSeconds 20
# Only if intentional and safe:
.\scripts\capture-taskmanager-etw.ps1 -DurationSeconds 15 -LaunchTaskManager
```

The default script never launches Task Manager. It uses `wpr.exe -start GeneralProfile -filemode`, then stops with `wpr.exe -stop` under `finally`. The ETL is stored in `artifacts`, not uploaded or shared. Verify locally which WPR profiles/features are captured and add explicit DPC/ISR/GPU provider profiles if needed.

In Windows Performance Analyzer, correlate the trigger timestamp with:
- **CPU Usage (Precise):** which Taskmgr/UI thread is runnable but starved (ready time) vs waiting on synchronization/I/O (wait time); stack/call tree when symbols are available.
- **CPU Usage (Sampled):** high self CPU, function call stacks, expensive rendering or collection.
- **DPC/ISR:** kernel driver latency that preempts *all* user-mode threads, even a high-priority rescue UI.
- **Disk I/O:** storage queue and thread-blocking waits from file/metadata enumeration.
- **GPU/graphics:** initialization/device operations; add GPU providers when not covered by the selected WPR profile.
- **Main thread responsiveness:** isolate which operation blocks the UI thread and compare to concurrent worker activity.

Trace at least a control period *without* Task Manager and an explicit trigger period if safe. Distinguish cold start and already-open refresh. No automatic driver changes, elevation escalation, or real process termination.

## Architecture implications for Task

- Emergency `task-rescue` stays native, independently launchable, small, with no WebView, OHM/WMI, GPU, JS or shared IPC dependency.
- Main process sampler remains isolated on its worker thread with immutable `Arc` snapshots. UI polling never performs N Win32 per-process handle queries synchronously.
- Slow optional metadata, sensors, services, startup registration, disk enumerations and port inspections are distinct, bounded, demand-driven subsystems.
- Consider version-gated native process batch collection for *baseline* PID/name/memory instead of blind full-frequency `sysinfo`, but preserve CPU and IO semantics and validate field parity before switching. The NT snapshot prototype is not yet the main sampler.
- Never upgrade the entire rich desktop app to REALTIME_PRIORITY_CLASS. An emergency control path can be tested with targeted elevated priorities and watchdog isolation, but kernel/DPC starvation cannot be solved with user-mode priority alone.
- Respect the user's premium software UI: process numbers/selection stay usable under pressure; preserve virtualized rows, current renderer sample guard, and fast no-data fallback.

## Closeout gates

- [x] SHA-256 and Windows build recorded.
- [x] Ghidra import-table report for actual Taskmgr.exe.
- [x] Native one-shot NT enumeration tests pass.
- [x] `task-rescue list` native fast path works locally.
- [x] Read-only collector A/B measurements with clear unequal-field caveat.
- [x] WPR opt-in recorder script, without auto-trigger.
- [x] Full Ghidra autoanalysis and bounded callsite crossreferences successfully captured after 230 seconds.
- [ ] ETW/WPA trigger trace on the affected machine with safe opt-in.
- [ ] Paired Task Manager vs Task timings under controlled conditions.
- [ ] Release-mode p50/p95/p99 on saturated CPU / high disk IO / process churn.
- [ ] Native process batch parity validation across protected, WOW64, PID churn, CPU groups.
