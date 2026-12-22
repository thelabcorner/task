# Task versus Windows Task Manager — original evidence-led parity audit

**Product decision, updated October 31:** Task intentionally does not mirror Microsoft's separate Details page. All relevant detailed process fields, selection and inspector diagnostics must be integrated into its single Processes workspace. An intermediate separate Details implementation was withdrawn. See [unified Processes correction](task-unified-processes-parity-2026-10-31.md). The original table below reflects historic reference feature differences, not a request to add a second process page.
Date: October 31, 2026. Workstation: Windows 11 Pro 23H2, build 22631, 24 logical CPUs. Canonical project: C:\Users\slooshied\WebstormProjects\task.

## Executive finding

**Task does not yet have complete Windows Task Manager feature, semantic, or live-UI parity.** It has a serious native core (NT process scanning, real CPU and memory counters, network/disk/WDDM, process identity, controls, Flight Recorder and MCP), but visual similarity and numerical plausibility do not establish a genuine replacement. The clearest observed symptom (Performance histories blank when the page is first visited) came from independently maintained frontend arrays rather than a lack of native acquisition. This continuation fixed that architecture at source level and added conservative tests. Task Manager 23H2 itself was not launched during this audit: the existing capture-taskmanager-etw.ps1 explicitly warns that opening it previously caused whole-system stalls. No freeze was risked.

### Scope and evidence standard

- Inspected live canonical Rust/Tauri/React code and Windows-native parity diagnostics and their saved reports; made no changes to IFEO, agent API, window-group ownership example, startup/services controls, registry, or existing running Task.
- Examined Microsoft's published behavior/APIs. Direct Microsoft Task Manager numeric/UI comparisons are **not performed** in this continuation; preexisting paired PDH/native data is independent reference evidence, not direct Taskmgr screenshots.
- Status glossary: **implemented** means source and tests exist; **reference-verified** means numeric independent Windows reference data exists; **source-gap** means feature absent or implementation semantically diverges; **unverified** means expected behavior has not received sufficient representative native desktop/release/OS-version testing; **changed** means repaired in this continuation with automated verification, not a certified installed release.
- Other lane currently owns application window/AUMID grouping in src-tauri/examples and docs; do not overlap, double count processes or imply those prototype groups are production truth. IFEO release/agent permissions independently owned.

## Parity inventory and gap register

| Priority | Task Manager capability | Task current implementation/evidence | Verdict and exact closure |
|---|---|---|---|
| P0 | Performance history already populated when entering page | Rust Monitor captures ~900ms and records 360 immutable history frames; React useMonitor formerly began with empty 90-frame arrays and never requested native replay | **CHANGED**: get_history_since(0,90) hydration on frontend start/restore, native exact-sequence replay, historical per-core capture, independent disk/network/WDDM keeper always mounted without chart Canvas. Verify actual native desktop cold launch and minimize/restore after rebuild |
| P0 | GPU utilization equivalent to Taskmgr | Existing WDDM physical engine node collector and NVML sensor; resource rail previously preferred NVML overall on matched GPUs | **CHANGED**: busiest WDDM engine is primary, NVML explicitly fallback when WDDM unavailable. Check physical GPUs, hotplug, linked devices, engine attribution and GPU memory on native OS |
| P0 | CPU % semantics match active Windows version | Native kernel CPU time, per PID CPU time, optional process-cycle approximation, independent PDH system Processor Utility; CPU chart currently shows time | **REFERENCE-VERIFIED for TIME, NOT Taskmgr GUI**. On this 23H2 host legacy Taskmgr may use frequency-weighted Utility in Processes/Performance. Starting 2025 certain Windows builds changed Taskmgr Processes/Performance/Users to normalized CPU time and moved old Utility into optional Details column. Add explicit OS/build-aware comparison profiles, visible source labels, paired GUI evidence. Never silently compare Utility to Time as equal |
| P0 | Processes “Apps”, “Background processes”, “Windows processes” categories | PID ancestry with subtree metrics, plus separate window/AUMID ownership diagnostic | **SOURCE-GAP** in production. PID descendants do not equal Taskmgr app group. Require stable top-level HWND/window AUMID, session/packaged identity, ownership, bounded freshness, no double-counting and direct Microsoft GUI group comparisons |
| P0 | Continuous monitoring under route switching and minimize | Native process sampler runs independently of React; minimized-efficiency **enabled by default** changes native 900ms to 8s; frontend pollers suspend when minimized | **PARTIAL**. Native history persists while running, but reduced cadence means fewer measured points, not Taskmgr-equivalent one-second continuity. Benchmark Taskmgr minimize behavior; add user-selectable high-fidelity versus low-overhead background policy, annotate gaps; app completely closed has no native Task sampling |
| P1 | Whole machine RAM, available, commit, pools | GlobalMemoryStatusEx/GetPerformanceInfo, asynchronous optional diagnostics, reference PDH comparison | **REFERENCE-VERIFIED** for available/commit/limit/pools in short windows. Cached memory is NOT yet Taskmgr-equivalent; Windows standby/modified semantics require precise OS memory list definitions, not PERFORMACE_INFORMATION.SystemCache = PDH Cache Bytes |
| P1 | Detailed CPU graph: sockets, cores, threads, logical layout, speed, processes/threads/handles, uptime | Native CPU and topology metadata, per-core sample, process metadata, stats in UI | **IMPLEMENTED, PARTIAL**. Dynamic frequency is based on sysinfo reported MHz, not necessarily Taskmgr current processor speed. Need actual parity of speed, base speed, caches, virtualization, socket/group/cross-NUMA and 64+ CPU scale and CPU Utility view selection |
| P1 | Disk per physical drive active time, throughput, response, queues, capacity and partitions | PDH PhysicalDisk + LogicalDisk, disk identity/volume mapping, physical disk counters independent of process I/O | **IMPLEMENTED; GUI PARITY UNVERIFIED**. Never mistake per-process I/O bytes for physical disk throughput. Validate NVMe, SATA, USB, virtual disks, GPT partitions and grouped volume histories |
| P1 | Ethernet/WiFi send receive rate, names, physical interface identities, link capacity | System device/network counters, NDIS on-demand, independent provider | **IMPLEMENTED; GUI PARITY UNVERIFIED**. Validate physical interface vs virtual VPN, adapter churn, link speed and combined traffic only when both channels exist |
| P1 | GPU engine/VRAM/shared memory | WDDM per-GPU engine nodes, VidMm memory, optional NVML sensors | **IMPLEMENTED; GUI PARITY UNVERIFIED**. WDDM first now fixed in rail. Dedicated/shared *per-process* memory cannot be summed as total because sharing double-counts; need per-engine/adapter and per-process regression |
| P1 | Windows Details-equivalent **features** inside Task's single Processes workspace | Existing dense sortable 29-column table, selection-driven inspector, native CPU time and PID identity. As of November 1, explicit token-backed SID/owner/elevation inspection is implemented | **PARTIAL**, by intentional product design: **NO Details page**. Preserve one canonical Processes view. Missing fields/actions (e.g., per-process WDDM GPU, full Efficiency Mode semantics, cross-group CPU Sets, wait chain, dumps) should be added to its columns or inspector. Native EcoQoS and single-group affinity have since been implemented in the inspector (November 1), not a second view; command line and VERSIONINFO already exist in the Image inspector |
| P1 | Windows “Users” first-class page | Process rows expose session ID; no native Users workspace | **SOURCE-GAP**. Need authenticated logon session identities and security boundary, per-session CPU/memory/disk/network aggregates with no process duplication, disconnect/sign-out actions narrowly guarded; protected sessions must remain visible as unavailable not guessed |
| P1 | Windows “App history” page | Flight Recorder stores 5-min history and optional archive, not Windows installed-app cumulative app resource usage | **SOURCE-GAP**. App History requires separate app/package attribution, lifetime/window policy, cumulative CPU and network (and appropriate Windows app history semantics), reset semantics; it is *not* fulfilled by Flight Recorder |
| P1 | Process actions (end task, tree, priority, efficiency, affinity, dump) | Identity-checked termination, tree termination, priority except Realtime; inspector diagnostics; bulk action safety | **PARTIAL**. November 1: native EcoQoS three-state policy and safe single-group CPU affinity are implemented and tested on disposable Windows child processes. Full Task Manager composite Efficiency Mode, multi-group CPU Sets, analyze wait chain, user-mode dumps, UAC virtualization, specific thread controls, app-aware close and full protected-process error presentation remain open |
| P1 | Run new task (including admin) | Native Rust process spawn via Command::new + raw_arg; UI dialog | **PARTIAL**. Explicit user launch works, but “Create this task with administrative privileges” UAC-elevated route, working directory, environment expansion and Taskmgr executable handling not certified |
| P1 | Startup apps incl startup impact | Startup registry/folders/scheduled/packaged app inventory and guarded mutations | **PARTIAL**. Windows Taskmgr startup impact (CPU/disk startup telemetry) absent; do not manufacture it from current process CPU/disk measurements. Also compare Settings vs Taskmgr startup enumeration and disabled paths |
| P1 | Services status/actions | Native SCM inventory, start/stop/restart/pause/resume/start-mode operations, real UI | **IMPLEMENTED; BEHAVIOR UNVERIFIED**. Must compare dependent services, permissions, disabled/trigger-start behavior, race transitions and errors with Taskmgr |
| P1 | Default start page, realtime update speed, pause, always-on-top, minimize on use, hide when minimized | App preferences for view, refresh interval and minimized efficiency; chart pause | **PARTIAL**. No evidence for native always-on-top, minimize-on-use, full update speed/paused state or Taskmgr-equivalent menu semantics. Chart pause does not equal pausing whole monitor |
| P1 | Keyboard/UI accessibility and native GUI | Six-workspace WebView2 UIA navigation observed in development; responsive/browser smoke | **PARTIAL**. No cold-start provider consistency proof, screen reader, high contrast, keyboard-first management, DPI/multimonitor parity, screenshot comparison under matching scaling |
| P1 | IFEO Task Manager replacement | Separate guarded controller/recovery prototype | **UNVERIFIED**. No system takeover or upgrade/uninstall restoration certified. Maintain fail-safe reversible ownership and emergency rescue; no registry activation in this audit |
| P1 | MCP agent operations/permission boundary | Seven native MCP read/navigation tools; identity-scoped process focusing | **PARTIAL**. Full production control receipts, grants, approvals, revocation, denial behavior and agent-origin audit separate lane; cannot claim safe autonomous mutation |
| P1 | Release installs correctly + installed native GUI | Source-attested clean NSIS payload, separate Windows Sandbox test harness | **UNVERIFIED**. Unsigned installer; no real install/upgrade/uninstall/rollback or installed native WebView2 certification, no sign-off |
| P2 | Extensions beyond Task Manager | Flight Recorder, process tree/inspector, ports, GPU node graphs, hardware sensors, VirusTotal, MCP | **REAL ADDITIONAL FUNCTIONALITY**. Keep these additive, never substitute for first-class OS Taskmgr functions or silently conflate different metric definitions |

## Native collection architecture: what to reuse

**Recommended**: own bounded, single-source Windows OS metrics, not an injected hook or telemetry dependency on Taskmgr.exe.

| Domain | Source/system and semantics | Requirements for comparability |
|---|---|---|
| Process roster | NtQuerySystemInformation/SystemProcessInformation (bounded native scanner) plus generation-tagged PID and verified GetProcessTimes handle only for target controls | Identity, stable generational snapshots, isolation from UI/optional expensive details |
| CPU Time | NT system/kernel/user processor times; per-process kernel+user; independently verify PDH Processor Time and Process V2 | Correct denominator, processor groups, synchronized intervals, no fabricated 0 from unreadable counters |
| CPU Utility | Windows PDH Processor Information/% Processor Utility (system); cycle-based per-process experimental analogue | Explicitly separate utility and time. Frequency-adjusted per-process historical Taskmgr algorithm is not an interchangeable API-guaranteed metric. Confirm target Windows version and GUI |
| Memory | GlobalMemoryStatusEx, GetPerformanceInfo, process working-set and private working-set | Process private memory vs total process working set vs system physical usage; cache/standby/modified and commit definitions; same interval |
| Disk | PDH physical disk / logical disk, native disk identity IOCTLs | Rates need two real counters; never attribute process I/O totals to physical disk throughput |
| Network | IP Helper/NDIS for adapter metadata and counters, per-port IP helper ownership | Avoid per-process physical network guesses, network adapters and VPN correctness |
| GPU | Windows WDDM VidSch and VidMm via supported OS/perf interfaces, DXGI adapter discovery | Per-physical-engine and engine max, not NVML aggregate or sum. NVML is richer *vendor-only* sensor data |
| Services/startup | Windows Service Control Manager, registry StartupApproved, startup folders, scheduled tasks, packaged startup | Permissions, policies, trigger-start, startup impact and protected-service semantics |
| App groups/user identities | Window HWND owner identity, shell window AUMID property, package family, Windows session and logon/security token IDs | No PID-only family claim; some PIDs own multiple window identities; don't double count |

Microsoft documents Task Manager's GPU utilization as the busiest WDDM engine and distinguishes aggregated memory vs shared per-process GPU allocation: https://devblogs.microsoft.com/directx/gpus-in-the-task-manager/ . Microsoft documents Windows Task Manager's major tabs and settings including Users, Details and App history: https://support.microsoft.com/en-us/accessibility/windows/use-a-screen-reader-to-navigate-windows-support-tools . The 2025 Task Manager CPU semantic change was announced via https://blogs.windows.com/windows-insider/2025/03/07/announcing-windows-11-insider-preview-build-27808-canary-channel/ and subsequent builds; compare the real operating system, not an assumed universal Taskmgr CPU formula. Microsoft Startup impact semantics: https://support.microsoft.com/en-gb/windows/experience/startup-boot/configure-startup-applications-in-windows .

**Do not hook Task Manager** for metrics: private functions/ABI/ETW registration are not a stable supported API, and any connection that relies on Taskmgr.exe running risks inheriting its stalls or access restrictions. Reference its documented metric semantics and independently collect Windows-kernel/perflib data. Existing warning in scripts/capture-taskmanager-etw.ps1 explicitly cautions against launching Task Manager on the user's host due to previous potential system freezes.

## Specific repaired cause of previously blank graphs

Old path:
1. Native Monitor starts sampler/history and collects independently of Performance tab.
2. React useMonitor initializes CPU/memory history as empty and only appends snapshots delivered after frontend boot, missing native already-recorded samples.
3. App deferred PerformanceTelemetryKeeper until first visiting Performance/Flight Recorder, so disk/network/WDDM chart arrays began cold on first visit.
4. When minimized, frontend polling stopped; reduced native cadence continued, but charts were not replayed on restore.

New source path:
1. src/lib/monitor-graph-hydration.ts merges generation-keyed native replay with concurrent live samples, bounded to 90. No synthetic old data, correct gaps.
2. src/hooks/use-monitor.ts hydrates get_history_since(0,90) at startup and on activity restore, without adding a native CPU worker. Live snapshots merge by exact sequence, preserving per-core readings over lower-detail recorder frames.
3. src-tauri/src/monitor_history.rs carries per-logical-CPU readings (bounded 256) in the existing native HistoryFrame. No additional OS sampler.
4. src/app.tsx mounts a renderless lightweight PerformanceTelemetryKeeper from boot, still with 4.5s off-view disk/device/WDDM polling. The GPU vendor/hardware optional keepers remain demand-lazy; all Canvas and charts remain only on active views.
5. src/lib/performance-gpu-rail.ts and src/components/performance-workspace.tsx now use WDDM first, NVML only labeled as fallback.

Caveats:
- This does not create history before Task itself was launched. Native OS counters like cumulative CPU time do not necessarily provide an existing minute-by-minute graph without a prior collector. Need compare actual Taskmgr cold launch vs minimized launch in a controlled guest to determine its true behavior.
- Task's default “minimized efficiency” preference reduces native capture to 8-second cadence, which preserves reality but gives fewer graph points; a documented selectable high-fidelity background mode is a separate decision.
- Native HistoryFrame currently transfers process leaderboards and evidence alongside the chart values in get_history_since. A future tightly bounded **metric-only batch** command should deliver just system CPU/memory/per-core/time for page hydration to reduce JSON and WebView2 overhead. This requires a backward-compatible native command and measured IPC benchmark, not yet done.
- New code is not yet proven visually on a freshly rebuilt/relaunched native Task. The existing user's debug app was left running, no OS Taskmgr process launched.

## Actual test evidence for this continuation

- New monitor-graph-hydration.test.mjs: 7/7 deterministic tests.
- New performance-gpu-rail.test.mjs: 5/5 deterministic tests.
- Native monitor_history targeted suite: 10 passed; 1 ignored.
- Complete Rust library suite: 182 passed, 0 failed, 32 ignored.
- Frontend full regression: 413 tests total, 410 passed, 0 failed, 3 intentionally skipped (live/opt-in).
- TypeScript full typecheck: passed.
- Browser UI Performance smoke: passed at 1440x900, 1050x760, 680x760, zero horizontal overflow, p95 Canvas draw ~0.9ms/0.5ms/0.7ms under synthetic fixtures; not native WebView2.
- Browser shared-device test: passed while Processes was initially selected, observing native-bridge mock device/physical reads before Performance's first visit; device reads 4, physical reads 3, legacy full inventory 0 in a 5.3s fixture.
- Previous real native UIA navigation and independent PDH diagnostics remain valid baseline evidence, but must be rerun against a rebuilt Task version to certify these changes.

### Prior independent quantitative Windows references

- On a 24-logical-CPU 23H2 host, native **system CPU Time** versus PDH Processor Time absolute p50 error: 0.0443 percentage points in default-load, 0.0639 pp one injected burner, 0.0355 pp four burners (10 matched observations each). Direct CPU Utility vs actual Task Manager GUI remains unqualified.
- Per-PID Process V2 CPU Time p50 absolute error: 0.00044 pp for running task.exe, 0.06659 pp for self-profiled CPU-loaded diagnostic; task.exe private-working-set comparison exact in 10/10 reported samples.
- Native available memory matched independent PDH at p50 0 bytes on one bounded aligned run; commit limit, paged pool, nonpaged pool had zero differences in the same run; cache excluded due metric non-equivalence.
- These are development-host observations, not release build acceptance, production p99, or guaranteed equal UI readings. Source details: docs/system-cpu-pdh-parity-2026-10-31.md; docs/system-memory-pdh-parity-2026-10-31.md.

## Ordered parity program and strict gates

**P0, immediately**:
1. Rebuild Task in a noninterfering instance/approved lane and verify native GUI: leave Processes open for >=60s, enter Performance; CPU/memory/disk/network/WDDM graphs must show pre-visit *actual* samples. Minimize for >=30s, restore and validate real times, gaps, no duplicated sequences, no blank reset. Capture source generations and UI graph point counts. Avoid OS Taskmgr startup on unstable host.
2. Align GPU engine/WDDM and CPU Time/Utility definitions across Windows 23H2 and newer releases, including source badges. Compare same-PID identity/time intervals and actual observed GUI counters, not disparate units.
3. Integrate the independently validated window-AUMID app-grouping model with production Processes only after an own-lane canonical data contract and matched Task Manager app list evidence.

**P1, feature completeness**:
4. Complete Microsoft Details-**equivalent fields and actions inside the single Processes view**, never create a Details page; separately evaluate Users and App history product surfaces. Present measured fields from the canonical native sampler and on-demand enrichments without duplicate long-running engines. See task-unified-processes-parity-2026-10-31.md and task-process-security-parity-2026-11-01.md.
5. Extend already-implemented process-specific EcoQoS and single-group CPU affinity toward **full** Task Manager Efficiency Mode and multi-group CPU Sets, then add dumps/wait-chain, startup impact and elevated run-new-task. Each needs strict exact-identity permission boundaries, representative Windows tests and a documented rollback behavior.
6. Formalize live background history contract: recording when running, minimize policy, 60/90s plotted windows and optional durable retention/Flight Recorder; keep observed gaps and provider provenance.
7. Complete disk/network/GPU topology and process attribution, memory category semantics, Windows sessions and packaged/UWP application examples.

**P1, beta distribution**:
8. Re-run real native UIA, screenshot DPI/high-contrast/keyboard tests on a rebuilt version; separate GPU/CPU stress and release idle/foreground/minimize memory/CPU budgets.
9. Finish separately owned MCP grants/actions/receipts and independently certified IFEO takeover/recovery, never conflating a passing read-only MCP prototype with production control.
10. Sign and install the source-attested NSIS into a disposable Windows environment, verify installer/upgrade/uninstall and rollback, and only then consider Task Manager substitution.

**Acceptance rule**: each Task Manager capability must have a documented counter/window/action contract, a named Windows reference API, at least one real Windows representative fixture, a deterministic negative test, a live native GUI test, and a pass/fail result for each OS version supported. “Looks close” or “has a graph” is never sufficient proof of parity.

## Outstanding blind spots and safe status

Current Windows Task Manager was **not launched or instrumented** in this session; comprehensive direct GUI comparative acceptance is therefore outstanding. Actual Task application was not relaunched or compiled into a new production installer. The independently compiled old source-attested installer must **not** be described as containing this new source. Source changes are located only in the canonical uncommitted checkout; a new frozen source/build commitment will be necessary for release provenance.

**Summary**: Task is a serious independently instrumented Windows monitoring application with several credible OS-counter references and features beyond Task Manager, but it is **not yet feature complete or empirically certified as a full replacement**. The blank pre-visit graph problem and the GPU WDDM/NVML source preference are now corrected in source and verified by scoped tests. The remaining critical gaps are clear and measurable, and the adjacent active ownership lanes were preserved.


## Additional Microsoft source findings

1. PDH's documented collection API explicitly warns against treating Windows Performance Counters as high-frequency (<1 s) profiling instruments. Task's 900-ms loop uses native kernel process/CPU sampling; slower independent PDH disk/WDDM/reference readers are architecturally appropriate. Source: https://learn.microsoft.com/en-us/windows/win32/perfctrs/about-performance-counters .
2. Task Manager's **Startup impact** is not a current-process snapshot. Microsoft defines thresholds based on startup CPU time and disk usage. Low: <300 ms and <292 KiB; high: >1 s CPU or >3 MiB disk; disabled: None; unavailable: Not Measured. Inventing startup impact using current utilization would be factually incorrect. Source: https://support.microsoft.com/en-gb/windows/experience/startup-boot/configure-startup-applications-in-windows .
3. Process Efficiency Mode/EcoQoS is not merely setting process priority. Windows exposes ProcessPowerThrottling via SetProcessInformation/PROCESS_POWER_THROTTLING_STATE, and uses separate scheduling/QoS hints. The proper action must be process-handle + generation verified, permission-checked, and explicitly reversible; default Task's own minimized-efficiency cadence toggle is **not** process Efficiency Mode. Sources: https://learn.microsoft.com/en-us/windows/win32/procthread/quality-of-service and https://learn.microsoft.com/windows/win32/api/processthreadsapi/ns-processthreadsapi-process_power_throttling_state .
4. Windows Task Manager can produce **user-mode process dumps and live kernel dumps**, the latter without crashing the machine when supported. Therefore a “Details” clone missing dumps is not full parity. The native Task release should not add the kernel dump mutation until it can enforce privileges, memory-pressure aborts, bounded storage and explicit consent. Source: https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/task-manager-live-dump .
5. Task Manager's updated CPU method is explicitly Windows-build-dependent. Microsoft announced the change to standard CPU workload for Processes, Performance and Users in preview builds and later Release Preview communications. Some historic builds used Processor Utility; direct GUI comparison must record exact Taskmgr.exe and OS versions rather than declare either the only formula. Sources: https://blogs.windows.com/windows-insider/2025/03/07/announcing-windows-11-insider-preview-build-27808-canary-channel/ and https://blogs.windows.com/windows-insider/2025/08/14/releasing-windows-11-build-26100-5061-to-the-release-preview-channel/ .


## Direct live Taskmgr.exe residency observation (new evidence)

Read-only Windows process inventory confirmed Microsoft Task Manager **was already running** on this host, even though this audit did not launch it:

- Executable: C:\Windows\System32\Taskmgr.exe; FileVersion: 10.0.22621.6133; operating system 22631 (Windows 11 23H2).
- Taskmgr.exe PID **10944**, start **2026-10-24 13:09:11** local, valid main HWND 20847384, working set ~783.9 MiB.
- Task.exe development PID **70824**, start **2026-10-31 22:59:44** local; its frontend has been running much less time.
- Bounded four-second read-only experiment on the *existing Taskmgr process* saw cumulative CPU time grow from 63,234.281 s to 63,234.938 s, an increase of 0.656 CPU-seconds over four wall-clock seconds. This establishes that Taskmgr.exe remained active during the observation, **not** that those cycles were specifically graph collection or that the UI history length matches its process uptime. The large cumulative CPU seconds and resident memory may reflect its past usage/load, not a controlled Task-vs-Taskmgr efficiency comparison.
- This meaningfully distinguishes the user's perception (“Task Manager always tracks before I open it”) from actual app-process lifetime. Its own process was already resident since October 24. A minimized but still-running Taskmgr can maintain previous samples; no evidence establishes that after *full process exit* a new Taskmgr.exe reconstructs a minute of past time-series history from OS-provided past graphs. Do not assume such an API exists.
- Do not terminate or relaunch Taskmgr.exe or invoke expensive UIA enumeration on this unstable workstation; previous project diagnostics warned that doing so might stall the machine. Reproduce cold-process and warm/minimized behavior on a disposable guest.

A strong product option beyond Windows Task Manager is a **user-opt-in login-started background Task collector** that holds a bounded native ring independent of the UI process and can feed Task at launch via authenticated local IPC. That is a distinct service/tray architecture requiring explicit consent, low-CPU proof, ownership, secure process identity and clean uninstall. It is not implemented by the graph hydration fix and should not be advertised as current behavior.
