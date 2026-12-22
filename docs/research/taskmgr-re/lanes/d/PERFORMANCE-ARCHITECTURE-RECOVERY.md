# Taskmgr.exe — sampling, scheduling, threading and publication architecture (v1)

Lane: d (performance architecture)
Date: 2026-11-11
Status: static recovery complete for the sampled slices; **no Taskmgr runtime instrumentation was performed**.

## 0. Evidence base and epistemic rules

| Property | Value | How verified |
|---|---|---|
| Binary | `C:\Windows\System32\Taskmgr.exe` | Ghidra `Program.getExecutablePath()` in our project copy |
| Build | 10.0.22621.6133 | recorded in `docs/taskmgr-native-performance-audit-2026-10-10.md`; matches analyzed image |
| SHA-256 | `4043a48f5a326ad7811255f8ace0f1b90d6aee38b98d41be92b181f8a4f1fd46` | `Program.getExecutableSHA256()` — **matches** the earlier audit document |
| Machine | x86:LE:64, image base `0x140000000` | Ghidra metadata |
| Functions | 17,014 (analyzed program) | `getFunctionCount()` |
| Symbols | public PDB symbols recovered by peer lane (`W:\Temp\taskmgr-re\symbols\Taskmgr.pdb`) | cross-checked against Ghidra addresses; used only where an address match exists |

Method: headless Ghidra 12.1.4 against **our own copy** at `W:\Temp\taskmgr-re\d\ghidra\taskmgr-ghidra` (project `TaskmgrCpuParity`, processed read-only). Scripts and raw extracts: `W:\Temp\taskmgr-re\d\scripts\`, `W:\Temp\taskmgr-re\d\out\`.

Labels used throughout:

- **[STATIC]** — read directly from the analyzed binary (decompiled body, import xref, pointer table). Deterministic for this build.
- **[INFERENCE]** — a conclusion that combines several static facts but is not itself proven by a single site.
- **[MEASURED]** — an actual runtime number. **There are no Taskmgr runtime measurements in this document.** Numbers quoted from `docs/*` describe the Task application (the Rust/Tauri clone), not Taskmgr, and are used only as hypotheses to test later.
- **[GAP]** — not recovered; must not be filled by assumption.

Scope warning: Taskmgr on Windows 11 is a DirectUI/native application (`Wdc*` classes, `DirectUI::` window elements, ETW trace points). Several recovered functions are 3–9 KB with inlined helpers; decompiler variable names are arbitrary. Function *ownership* below relies on PDB names where available and on literal strings/import sites otherwise.

---

## 1. Executive architecture

```
 WM_TIMER tick                    (UI thread, monitor window)
   SetTimer(hwnd, id, ms, WdcMonitor::UpdateTimer)          [0x1400BB0A4 -> 0x14008A500]
        |
        v
 WdcMonitor::UpdateTimer (0x14008A500)  ->  unnamed tick handler 0x140069820
        |                                   - foreground / Ctrl gating
        |                                   - TmTraceControl::Update (inlined)
        |                                   - SetEvent(monitor+0x60 | +0x68)
        v
 WdcDataMonitor::Start (0x1400A71B0)
   mode 1: CreateThread(..., WdcDataMonitor::UpdateThread 0x1400A78A0, this)
   mode 0: run update inline on the calling thread
        |
        v
 WdcDataMonitor::UpdateThread (0x1400A78A0)
   -> virtual UpdateInitialize   (WdcApplicationsMonitor: 0x1400EF580)
   -> WdcApplicationsMonitor::Update (0x140070660)   <-- long-lived update loop / thread body
        -> WdcDataMonitor::Update (0x140028E90)      <-- dispatch to sub-monitors
        -> per-process WdcApplicationsMonitor::UpdateProcess (0x140074340)
        -> publication: SetEvent / PostMessageW(0x4DD) / QueueUserWorkItem(icon queue)
   -> virtual UpdateUninitialize (WdcApplicationsMonitor: 0x1400F0570)
        |
        v
 WdcDataMonitor::Stop (0x1400A7390)
   SetEvent(stop) -> CancelSynchronousIo(thread) -> WaitForSingleObject(thread, INFINITE)
```

Key structural finding: **one timer drives the periodic tick, and one dedicated thread (per data monitor, when configured) performs collection and publication**. Collection is *not* done on the UI thread. The UI thread's role is: arm/disarm the timer, run the timer callback, and repaint on posted messages.

---

## 2. Timer / refresh layer

### 2.1 Refresh interval control

| Address | Symbol | Role | Evidence |
|---|---|---|---|
| `0x1400C4050` | `WdcMonitor::SetRefreshRate` | validates the requested rate, notifies property 5, calls the arming helper | [STATIC] string `WdcMonitor::SetRefreshRate`, `monitor.cpp`; body calls `FUN_14010FDD0(monitor+0x168, rate, 5)` then `FUN_1400BB0A4(monitor->[0x158], rate)` |
| `0x1400BB0A4` | *(unnamed)* — refresh-timer arm helper | stores the interval, kills the previous timer, `SetTimer(hwnd, timer_id, interval_ms, WdcMonitor::UpdateTimer)` | [STATIC] decompiled; `SetTimer` import at `0x1400bb137` |
| `0x1400BB6B4` | *(unnamed)* — timer disarm helper | `KillTimer(hwnd, timer_id)` | [STATIC] decompiled; `KillTimer` import at `0x1400bb6e6` |
| `0x1400BB2E8` | `TmTraceControl::Stop` | kills timer, signals two events, waits ≤200 ms each, closes five handles, `SetThreadPriority(current, 0)`, `SetProcessWorkingSetSize(currentProcess, -1, -1)` | [STATIC] strings `TmTraceControl::Stop`, `control.cpp:599`, `0x274`, `0x27a` |
| `0x14008A500` | `WdcMonitor::UpdateTimer` | `WM_TIMER` callback; forwards to `0x140069820` | [STATIC] PDB symbol + 14-byte body `FUN_140069820(*(param_3+0x158), 0)` |
| `0x140069820` | *(unnamed)* — timer tick handler | foreground/Ctrl predicate, `TmTraceControl::Update` (inlined), per-5-tick work, `SetEvent(monitor+0x60/+0x68)`, conditional `KillTimer` | [STATIC] decompiled; imports `GetForegroundWindow`, `GetKeyState(0x11)`, strings `TmTraceControl::Update`, `control.cpp` |

Interval semantics ([STATIC]):

- The interval is stored in a **process-global** `DAT_1404e9f38` (dword), which is `0` in the file image (set only at runtime).
- `0x1F5` (**501**) is a **sentinel meaning "no timer / paused"**: the arm helper skips `SetTimer` when the requested value equals it, and two other sites test the same constant (`0x140064660` at `0x140064d..`, `0x14010FDD0`).
- One UI command block in `0x140064660` (command IDs `0x7708`–`0x770B`) calls `SetRefreshRate(..., 1000)`. So **1000 ms is a confirmed rate constant**; the per-menu-item mapping for the other speed entries was **not** separable in the decompiled switch. [GAP]
- `WdcApplicationsMonitor::Update` converts the interval to seconds (`DAT_1404e9f38 < 1000 ? 1 : DAT_1404e9f38 / 1000`) and uses it as the **target period of a randomized slow-path gate**: an MT19937 draw is accepted when `(rand % 300 + 1) <= seconds`, then `FUN_1400eed58` runs. [STATIC] at `0x1400723..`–`0x1400723fb`. Net effect: an expensive optional update runs with probability ≈ `seconds/300` per tick, roughly once per 300 s on average, independent of the visible refresh rate. **This is not the CPU-percentage divisor** — that is `d(reference_cycles) * N` (lane B, `docs/research/taskmgr-re/lanes/b/METRIC-SEMANTICS-RECOVERY.md`).
- `FUN_1400eed58` is reached **only** from this gate and itself calls `NtQuerySystemInformation`; its purpose is not recovered. [GAP]

### 2.2 Secondary timers

| Address | Symbol | Behaviour | Evidence |
|---|---|---|---|
| `0x1400C4F30` | `WdcMonitor::UIRefreshWorkaroundForLegacyTabsTimerProc` | one-shot `WM_TIMER` for id `0x7533`; kills itself and `PostMessageW(hwnd, 0x407, 1, 0)` | [STATIC] decompiled |
| `0x1400BB6F8` | *(unnamed)* | `KillTimer(hwnd,0x7533)` then `SetTimer(hwnd,0x7533,150,0x1400C4F30)` — **150 ms one-shot** UI workaround; on failure posts `0x407` | [STATIC] decompiled |
| `0x1400C3E70` | `WdcMonitor::SetDelayedContentionTimer` | named contention timer (body not yet decompiled) | PDB name only [GAP] |
| `0x140035390` | *(unnamed, generic helper)* | `CreateThreadpoolTimer(FUN_1400904b0, ...)` then `SetThreadpoolTimer(timer, due=-2.9e9, 0, period=75000)` **75,000 ms**, under `AcquireSRWLockExclusive`; appends 16-byte records to a growable vector | [STATIC] decompiled |

`0x140035390` is included because it is one of the few threadpool-timer registrations in the image, but **its ownership is not established**: it has no `Wdc*` string references, manipulates a global vector under an SRW lock, and has the shape of a periodic flush/telemetry helper rather than the process sampler. Do **not** treat 75,000 ms as a sampling period. [GAP: class/owner]

---

## 3. Threading model

### 3.1 Data-monitor update thread (the collector)

`WdcDataMonitor::Start` — `0x1400A71B0` [STATIC]:

1. Creates a **manual-reset event** (`CreateEventW(NULL, TRUE, FALSE, NULL)`) stored at `this+0x2200`.
2. Reads mode `this+0x1FF8`:
   - **mode 1** → creates a second auto-reset event at `this+0x21F8`, then `CreateThread(NULL, 0, WdcDataMonitor::UpdateThread /*0x1400A78A0*/, this, 0, &tid)`; the thread handle is stored at `this+0x2208`.
   - **mode 0** → runs the update sequence **inline on the calling thread**.
3. Calls `SetThreadPriority(GetCurrentThread(), 2)` — **`THREAD_PRIORITY_HIGHEST` (2)** on the *calling* thread. Note it is the starter's thread, not the newly created thread. [STATIC, but the reason is unknown — GAP]

`WdcDataMonitor::UpdateThread` — `0x1400A78A0` [STATIC]: virtual `UpdateInitialize` → virtual update → virtual `UpdateUninitialize`; sets/clears `this+0x62`.

`WdcDataMonitor::Stop` — `0x1400A7390` [STATIC]:
`state(+0x2278)=1` → `SetEvent(+0x2200)` → (threaded mode) `CancelSynchronousIo(+0x2208)` → `WaitForSingleObject(+0x2208, INFINITE)` → virtual `UpdateUninitialize` → close/clear handles, `this+0x60 = 0`.
The `CancelSynchronousIo` is important: it implies the update thread is expected to be blocked in synchronous I/O and must be force-unblocked for shutdown.

`WdcApplicationsMonitor::Update` — `0x140070660` (8,824 bytes) [STATIC]:

- Waits up to **10 s** on global handle `DAT_1404ee2c8` before starting work (`WaitForSingleObject(..., 0x2710)`), then sets `DAT_1404eec50 = 1`.
- Reads system uptime via `NtQuerySystemInformation(class 3 /*SystemTimeOfDayInformation*/, buf, 0x30, &ret)` and stores `CurrentTime − BootTime` at `this+0x22B8`.
- Enters `EnterCriticalSection(this+8)` for the process list update.
- Iterates the snapshot array (`this+0x22A0` cursor / `this+0x22A8` length) and calls `WdcApplicationsMonitor::UpdateProcess` (`0x140074340`) per process.
- State machine at `this+0x35E4` (`0..6`); when idle it uses `MsgWaitForMultipleObjectsEx(1, &this+0x35F8, INFINITE, 0, msgMask)`; the "long idle" branch compares QPC deltas against **29,999,999** (≈3.0 s in 100 ns units) before an update is considered overdue.
- Publishes via `SetEvent(this+0x35E8)`, `PostMessageW(hwnd, 0x4DD, 0, 0)`, tray message `0x464`, and `QueueUserWorkItem(WdcApplicationsMonitor::s_IconQueueThread /*0x1400F5250*/, this, 0x10)`.
- Emits ETW-style markers `"UpdateStarted"` and `"UpdateFinalized"` carrying the update serial.

`UpdateProcess` (`0x140074340`) does per-process resolution: image name (`svchost.exe`, `ntoskrnl.exe` special cases), immersive property store lookup, file-version info, and status/RAM-usage calculation via `_CalcProcessStatusAndResUsage` (`0x14001AC70`). [STATIC strings]

### 3.2 Other recovered threads

| Address | Symbol | Purpose evidence |
|---|---|---|
| `0x1400F67E0` | `WdcProcessMonitor::HangDetectionThread` | PDB; waits via `WaitForMultipleObjects` (`0x1401310A7`, `0x1401312AB`) |
| `0x1400F9B34` | `WdcProcessMonitor::_CreateHangDetectionThread` | PDB; `CreateThread` + `CreateEventW` sites |
| `0x1400F3634` | `WdcApplicationsMonitor::_IconQueueThread` | PDB + `SetTimer`-adjacent UI work |
| `0x1400F5250` | `WdcApplicationsMonitor::s_IconQueueThread` | PDB; queued with `QueueUserWorkItem` from the update loop |
| `0x140060540` | `WdcServiceCache::_InitBackgroundThread` | PDB; `CreateThread`/`CreateEventW` |
| `0x14005EEFC` / `0x1400E6CC0` | `WdcServiceCache::_InformClientsThread` / `s_InformClientsThread` | PDB |
| `0x1400A78A0` | `WdcDataMonitor::UpdateThread` | the collector thread above |

Sub-monitor classes that own collection logic (PDB names, all on the update thread): `WdcProcessMonitor`, `WdcCpuMonitor`, `WdcMemoryMonitor`, `WdcDiskMonitor`, `WdcGpuMonitor`, `WdcServiceMonitor`, `WdcStartupMonitor`, `WdcUserMonitor`, `WdcWindowMonitor`, `WdcAppHistoryMonitor`, `WdcTrayIconMonitor`.

### 3.3 Priorities

- [STATIC] `WdcDataMonitor::Start` → `SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST /*2*/)`.
- [STATIC] `TmTraceControl::Stop` → `SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_NORMAL /*0*/)` and `SetProcessWorkingSetSize(GetCurrentProcess(), -1, -1)` (working-set trim).
- No `SetPriorityClass` call was found in the recovered sampling paths. The import exists (`SetPriorityClass`), but no xref was attributed to the monitor code. [GAP]

The HIGHEST/NORMAL pair is suspicious and worth flagging: a component raises the starter thread to HIGHEST and a *different* component (trace control stop) restores NORMAL and trims the working set. Whether these are the same thread in practice is not proven. [INFERENCE]

---

## 4. Query / collection layer (who touches the system)

| Address | Symbol | Queries | Evidence |
|---|---|---|---|
| `0x140025B70` | `WdcQueryProcessInformation` | `NtQuerySystemInformation` (bulk process snapshot) | PDB; 30 xrefs to `NtQuerySystemInformation` image-wide |
| `0x140025640` | `WdcGetTimeStampCounter` | QPC/cycle time source | PDB |
| `0x14002B8FC` | `WdcGetDpcIsrCycleTime` | `GetProcessorSystemCycleTime` (single xref, `0x14002b94d`) | PDB + import xref |
| `0x140029810` | `WdcProcessMonitor::Update` | orchestrates per-process update | PDB |
| `0x140029C50` | `WdcProcessMonitor::UpdateProcess` | per-process counters | PDB |
| `0x14002B73C` | `WdcProcessMonitor::UpdateQuery` | query refresh | PDB |
| `0x140038230` | `WdcProcessMonitor::UpdateQuantum` | CPU quantum accounting | PDB |
| `0x1400308A0` | `WdcProcessMonitor::UpdateProcessMemUsage` | memory counters | PDB |
| `0x140045730` | `WdcProcessMonitor::UpdateHangStatus` | hang state | PDB |
| `0x14001AC70` | `WdcApplicationsMonitor::_CalcProcessStatusAndResUsage` | 4 × `NtQuerySystemInformation` sites (`0x14001bc27`, `0x14001bd8b`, `0x14001bf74`, `0x14001c445`) | PDB + import xrefs |
| `0x1400263D0` | *(unnamed)* | `NtQueryInformationProcess` (`0x140026621`), `GetProcessTimes` (`0x14002653d`) | import xrefs |
| `0x140051CE0` | *(unnamed)* — GPU query update | `PdhCollectQueryData` ×2, `GetFormattedData`, `GetRawData`, adapter construction `0x140136B4C` | decompiled |
| `0x1400FECF0` | `WdcCpuMonitor::InitializePCWQuery` | per-CPU PCW/PDH counters | PDB |
| `0x140100968` | `WdcMemoryMonitor::InitializePCWQuery` | memory counters | PDB |
| `0x1400F68A8` | `WdcProcessMonitor::InitializePCWQuery` | calls `NtQueryTimerResolution` (`0x1400f6a8e`) | PDB + import xref |

`NtQuerySystemInformation` has **30 static call sites** in 24 functions; `NtQueryInformationProcess` has 7 sites in 7 functions. Presence and count are static facts only — neither implies frequency or cost.

---

## 5. Publication and UI consumption

[STATIC] The update path never calls a UI method directly. Publication is:

1. **Shared state under locks** — process/aggregate collections mutated while holding `CRITICAL_SECTION` at monitor `+8`; nested regions `+0x20F8` (RUM helper: disk/network metrics) and `+0x41F` (per-process aggregation ring, 503-entry loop at `0x140071...`).
2. **Event signalling** — `SetEvent(this+0x35E8)` (update complete) and `SetEvent(monitor+0x60|+0x68)` from the timer tick.
3. **Window messages** — `PostMessageW(hwnd, 0x4DD, 0, 0)` (refresh/view invalidation), `PostMessageW(hwnd, 0x464, 0, &utilization)` (tray utilization payload), `PostMessageW(hwnd, 0x407, 1, 0)` (legacy-tab UI refresh workaround).
4. **Work items** — `QueueUserWorkItem(WdcApplicationsMonitor::s_IconQueueThread, this, 0x10)` for icon metadata.
5. **View binding** — `WdcApplicationsMonitor::_UpdateView` (`0x14001FD68`) and `WdcApplicationsMonitor::UpdateView` (`0x14005BB00`); `WdcDataPortal::InitializePortal` (`0x14010A494`); the XAML layer consumes it through `TaskManager::View::Xaml::ViewModels::ProcessMonitorViewModel::Update` (PDB name).

[INFERENCE] The message-based handoff means the collector can complete a generation while the UI is busy; the UI processes the latest posted state rather than a queue of snapshots. Consequence: **the UI never blocks the sampler on rendering**, but the sampler can outrun the UI (coalescing). Not measured.

**Hypothesis H-PUB-1** (untested): with a 500 ms refresh and slow UI frames, multiple updates coalesce and the visible table can lag by one generation. Static support: events/messages carry no sequence payload except the `0x464` tray struct. No runtime confirmation. [GAP]

---

## 6. Synchronization boundaries and contention hypotheses

All items here are **static structure**, not measured cost.

| Boundary | Type | Where | Risk shape |
|---|---|---|---|
| Process-list CS | `CRITICAL_SECTION` | `this+8`; taken for the whole enumeration in `WdcApplicationsMonitor::Update` (`0x140070a...)` | Held across per-process `UpdateProcess` work (image-name resolution, property store, file-version info) [STATIC]. Long hold would block UI readers — **[INFERENCE]** |
| RUM helper CS | `CRITICAL_SECTION` | `this+0x20F8`; `CRUMHelper::CalcSysDiskMetrics` / `CalcSysNetMetrics` inside the process-list hold | Nested under the process-list CS. Disk/network metric retrieval under a lock is a plausible stall source. [INFERENCE] |
| Aggregation CS | `CRITICAL_SECTION` | `this+0x41F`; 503-iteration ring update | Short, fixed loop; nested? Not proven. [GAP] |
| Trace-control CS | `CRITICAL_SECTION` | `monitor+0x2E8` region; state flag `+0x350` | Short critical section around update-serial bookkeeping [STATIC] |
| Threadpool helper lock | `SRWLOCK` | `DAT_1404eb080` in `0x140035390` | Exclusive lock held while growing a vector and calling `CreateThreadpoolTimer`/`SetThreadpoolTimer` [STATIC] |
| Start gate | Event + 10 s timeout | `WaitForSingleObject(DAT_1404ee2c8, 10000)` at the very top of `WdcApplicationsMonitor::Update` | A timeout here would delay first sample by 10 s; failure logs `applications.cpp:0xfb0`. [STATIC] |
| Idle wait | `MsgWaitForMultipleObjectsEx(INFINITE)` + 3 s QPC threshold | `0x140070c..` | Busy-ish loop bounded by 3 s inactivity. [STATIC] |

**Contention hypotheses (explicitly unmeasured):**

- **H-LOCK-1**: expensive per-process metadata (file version, AppX property store, icon/name resolution) executes while the process-list critical section is held, so a slow filesystem or property-store call inflates the critical-section hold time and delays every reader. Static support: call order inside `0x140070660`/`0x140074340`. Cost unknown. **[INFERENCE]**
- **H-LOCK-2**: nested `+8` → `+0x20F8` ordering creates a lock hierarchy that must be respected on every path; any inverse acquisition elsewhere would deadlock. Only one direction was observed. **[INFERENCE, not a defect claim]**
- **H-IO-1**: shutdown uses `CancelSynchronousIo` on the update thread, which proves at least one synchronous blocking I/O path is expected. Its normal-case latency is unknown. **[STATIC → INFERENCE]**
- **H-TIMER-1**: `WM_TIMER` is a low-priority synthesized message; if the UI thread is busy, ticks coalesce and the effective sampling period stretches. Static support: `SetTimer` semantics, no catch-up code in `0x140069820`. **[INFERENCE]**

No claim is made that any of these caused historical freezes. A Ghidra call graph cannot attribute runtime cost.

---

## 7. Refresh behaviour, minimized/visibility, lazy init, buffers, optional metadata

| Behaviour | Evidence | Status |
|---|---|---|
| User-selectable refresh interval (ms) | `WdcMonitor::SetRefreshRate` `0x1400C4050`; global `DAT_1404e9f38`; **1000 ms** confirmed constant | [STATIC] |
| Paused state | sentinel `0x1F5` (501) skips `SetTimer` entirely | [STATIC] |
| Timer re-arm kills the old timer first | `0x1400BB6B4` then `SetTimer` in `0x1400BB0A4` | [STATIC] |
| UI refresh decoupled from sampling | 150 ms one-shot `0x7533` → `PostMessageW(0x407)` | [STATIC] |
| Foreground/Ctrl gating of a tick sub-path | `GetForegroundWindow() != Taskmgr && GetParent(fg) != Taskmgr` **or** `GetKeyState(VK_CONTROL) < 0` in `0x140069820` | [STATIC predicate; semantics **[INFERENCE]**] |
| Minimized behaviour | settings strings `HideWhenMinimized`, `HideWhenMinimizedIsChecked`; `IsIconic` used only in window-rect/UI code (`0x1400C4F78`, `0x140064660`) — **no `IsIconic`/`IsWindowVisible` on the sampler path** | [STATIC absence; **[GAP]** for the actual hide/pause mechanism] |
| Auto-pause on power state | strings `AutoPausedEnabled`, `PowerNotificationsRefreshRateStatus`, `CurrentRefreshRate` (no direct code xrefs — resolved through a settings abstraction) | [GAP] |
| Lazy initialization | `WdcDataMonitor::DelayInitialize` (`0x1400A6D40`), `WdcProcessMonitor::DelayInitialize` (`0x1400F5C20`), `WdcServiceMonitor::DelayInitialize` (`0x1400FAE50`), `WdcDataMonitor::Initialize` / `UpdateInitialize` split | [STATIC names] |
| Startup gating | 10 s wait on `DAT_1404ee2c8` before the first update | [STATIC] |
| Buffer reuse | no per-tick heap growth observed in the hot parse path; the update loop reuses the snapshot array at `this+0x22A0` and retains process entries across ticks (entry create/free helpers `CreateEntry 0x1400608B0`, `FreeEntry 0x14006FEBC`, `DataExpire 0x14006F570`) | [INFERENCE from structure; no allocator trace] |
| Optional/expensive metadata | image path/version/publisher resolved per process in `UpdateProcess`; icon work explicitly queued to a separate work item/thread (`s_IconQueueThread`) rather than done inline | [STATIC] |
| Adaptive/spread sampling | the update loop computes `uVar19 % DAT_1404e722c` and updates a process only when the remainder is 0 (or the process is the current PID) | [STATIC pattern; meaning **[INFERENCE]** — likely a per-process refresh divider] |

---

### 7.1 Cross-lane metric semantics that constrain this lane

Lane B recovered the exact column semantics (`docs/research/taskmgr-re/lanes/b/METRIC-SEMANTICS-RECOVERY.md`). Three of its findings bound the performance reasoning here:

- The per-PID percentage in this build is **"Cycle"**, not "CPU Utility": `cycle_pct = 100 · d(CycleTime) / (d(reference_cycles) · N)`, with `reference_cycles` from `WdcGetTimeStampCounter` (`0x140025640`, via `NtQueryInformationThread(class 0x17)`) and `N = DAT_1404EEC10` (logical CPU count, written by `WdcCpuMonitor::Query 0x140051470`).
- The CPU-time path clamps at 99.0 and **never adds DPC/ISR**, even though `WdcGetDpcIsrCycleTime` (`0x14002B8FC`) exists — import availability is not evidence of use in a given column (same rule I apply to `NtQuerySystemInformation` call-site counts).
- Therefore per-tick sampler cost scales with **process count and per-process metadata resolution**, not with the number of utilization columns. That keeps hypothesis H-LOCK-1 (metadata under the process-list lock) the highest-value contention candidate from this lane.

## 8. Graphics candidate `0x140136B4C` — verification and correction

**Address validity: CONFIRMED for this build.** `0x140136B4C` is a real function entry (2,167 bytes) in the analyzed image whose SHA-256 matches the audit document. The three imports that motivated the candidate each have exactly one static xref, all inside this function:

| Import | IAT slot | Call site | Containing function |
|---|---|---|---|
| `D3D11CreateDevice` | `0x1402adcb8` | `0x14013701c` | `0x140136B4C` |
| `D3D12CreateDevice` | `0x1402adcc8` | `0x140136f9d` | `0x140136B4C` |
| `CreateDXGIFactory2` | `0x1402adcf8` | `0x140136f39` | `0x140136B4C` |

**Interpretation correction.** The earlier audit called this a "graphics-initialization candidate". Decompilation shows it is a **per-GPU-adapter descriptor constructor used by the GPU performance query path**, not the creation of a rendering device for the UI:

1. `LoadLibrary`-style resolve of `d3d9.dll` + `GetProcAddress("Direct3DCreate9Ex")` — a capability probe only (result only gates a fallback branch).
2. `DXCoreCreateAdapterFactory` → adapter factory object.
3. Reads adapter properties through COM vtable slots (indices 7, 8, 9, 0xB) into fields `+0x78`, `+0x80`, `+0x88`, `+0x29`.
4. `CreateDXGIFactory2(0, ...)` → `EnumAdapters1` (vtable) → adapter `IDXGIAdapter1`.
5. `D3D12CreateDevice(adapter, 0xB000 /*D3D_FEATURE_LEVEL_11_0*/, ...)` probe.
6. Loop of up to nine `D3D11CreateDevice(adapter, ...)` attempts.
7. `SetupDiGetClassDevsW` + `SetupDiEnumDeviceInfo` over the display-adapter device class; matches PCI **vendor id (`+0x20`)**, **device id (`+0x24`)** and **subsystem id (`+0x30`)**; pulls driver properties (`+0x90`, `+0x98`, `+0xA0`), driver **date** via `FileTimeToSystemTime` + `GetDateFormatW` (`+0xA8`), and a driver-version/description string (`+0xB8`).
8. Formats a display label `"%s (FL %s)"` — "feature level".

**Caller chain** ([STATIC]): `WdcGpuMonitor::Initialize` (`0x1400FFBF0`) → `0x140137B40` → `0x140051CE0` (GPU PDH query update: `PdhCollectQueryData` ×2, `GetFormattedData`, `GetRawData`) → `0x140136B4C` (three call sites, one per adapter/attempt, allocating `0xC0` bytes each; a global sequence counter `DAT_1404e9b98` starts at `-1`).

**Conclusion.** `0x140136B4C` is GPU **adapter enumeration + feature-level/driver-metadata acquisition**, reachable from GPU performance collection and from adapter-table refresh. It is not evidence of graphics-device creation on the UI/render path, and **it does not explain historical freezes**. The `D3D11/D3D12CreateDevice` calls here are capability probes on an `IDXGIAdapter`, and they are the only occurrences in the image.

Residual risk that remains unmeasured: whether these probes are executed on the UI thread at first GPU-tab activation (they are reached from `WdcGpuMonitor::Initialize`, and no thread affinity was proven). [GAP]

---

## 9. What is measured vs. not

| Claim type | Status |
|---|---|
| Function addresses, imports, call sites, object offsets, timer periods, sentinel values | **[STATIC]** — reproducible from `W:\Temp\taskmgr-re\d\out\*` |
| "Sampler runs on a dedicated thread", "UI is notified by message", "critical section held across metadata work" | **[STATIC structure] / [INFERENCE]** as marked above |
| Any CPU time, latency, priority effect, frame impact, freeze cause | **NOT MEASURED**. No ETW/WPA trace exists for Taskmgr on this machine. |
| Numbers in `docs/*` (e.g. 58.6 ms native enumeration, 19.765 ms PDH read, 95% JSON reduction) | **Measured on the Task application**, not Taskmgr. Valid only as hypotheses about where cost *could* be. |

---

## 10. Open gaps / unresolved hypotheses

1. **Refresh-rate menu constants** — only 1000 ms is confirmed; High/Low values and the paused UI path are not recovered. [GAP]
2. **Minimized behaviour** — the mechanism behind `HideWhenMinimized` and `AutoPausedEnabled` was not located. No `IsIconic`/`IsWindowVisible` on the sampler path, so "minimized stops sampling" is **not** supported by static evidence. [GAP]
3. **Event topology** — at least three event sets exist (`monitor+0x60/+0x68`, `WdcDataMonitor+0x2200/+0x21F8`, `WdcApplicationsMonitor+0x35E8/+0x35F8`). Which one the timer ultimately wakes is inferred, not proven. [GAP]
4. **`0x1F5` semantics** — treated as "paused" from three consistent tests; the enum definition is not recovered. [GAP]
5. **Ownership of `0x140035390`** (75,000 ms threadpool timer) — generic helper; not attributed to the sampler. [GAP]
6. **Priority rationale** — HIGHEST on the starter thread vs NORMAL + working-set trim at trace stop is unexplained and may be unrelated components. [GAP]
7. **GPU probe thread affinity** — whether `WdcGpuMonitor::Initialize` runs on the UI thread at tab activation is unproven. [GAP]
8. **Contention** — H-LOCK-1/2, H-IO-1, H-TIMER-1, H-PUB-1 are all unmeasured. The only way to settle them is ETW/WPA (CPU Usage (Precise) ready/wait times, CS contention events, file I/O stacks) on this machine, opt-in and without forcing a freeze.
9. **`WdcMonitor::UpdateTimer` dual role** — the same timer is armed by refresh-rate control and torn down by `TmTraceControl::Stop`; whether sampling and trace capture share one tick is inferred. [GAP]
10. **`FUN_1400eed58` purpose** — probabilistically gated expensive path that calls `NtQuerySystemInformation`; its information class and payload are not recovered. [GAP]

---

## 11. Reproduction

```powershell
# our copy; original project untouched
& "W:\ToolchainBin\analyzeHeadless.cmd" "W:\Temp\taskmgr-re\d\ghidra\taskmgr-ghidra" TaskmgrCpuParity `
  -process Taskmgr.exe -noanalysis -readOnly -scriptPath "W:\Temp\taskmgr-re\d\scripts" `
  -postScript DecompileFuncs.java "W:\Temp\taskmgr-re\d\out\decomp" 140070660 1400c4050 140136b4c
```

Artifacts: `W:\Temp\taskmgr-re\d\out\` (`meta.txt`, `functions.tsv`, `import_xrefs.tsv`, `externals.tsv`, `symbols_all.tsv`, `calls_*.txt`, `strings_refresh.txt`, `data_tables.txt`, `decomp/*.c`).
