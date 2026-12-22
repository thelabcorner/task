# Taskmgr.exe Architecture Recovery - Lane A v1

Status: complete (2026-11-11)
Lane: `lane-a-architecture`
Scope: provenance recovery and first architecture map for `C:\Windows\System32\Taskmgr.exe`, build `10.0.22621.6133`, using a read-only copy of the existing Ghidra project.

This lane owns only `docs/research/taskmgr-re/lanes/a/**` and `W:\Temp\taskmgr-re\a/**`. No top-level atlas files were created.

## 0. Result summary

- The Ghidra project copy opens in Ghidra 12.1.4 headless in `-readOnly -noanalysis` mode and was never saved. The original `W:\Temp\taskmgr-ghidra` project remains byte-identical to its pre-copy state (10/10 files, SHA-256).
- The analyzed program identity is resolved with direct evidence: the Ghidra program metadata stores executable path `/C:/Windows/System32/Taskmgr.exe`, MD5 `ee0850f23402af294fff9ec823a794fa`, and SHA-256 `4043a48f5a326ad7811255f8ace0f1b90d6aee38b98d41be92b181f8a4f1fd46`. This matches the current System32 binary exactly.
- A public-symbol PDB made 985 exact address joins to Ghidra function entries out of 1,241 tag-10 public function symbols. This is the main name-provenance source for named functions.
- 52 high-value functions were mapped across startup, UI/window, process monitoring, system metrics, worker/thread lifecycle, services, shutdown, and exception handling. 39 are high confidence, 6 medium-high, 7 medium. The machine-readable map is `function-map.fragment.jsonl`; every record includes address, Ghidra name, provenance, confidence, caller/callee edges, APIs, source-path strings, and embedded-string evidence.
- No Taskmgr process was launched, injected, debug-attached, suspended, or terminated. No full autoanalysis was run.

## 1. Safety and immutability

Protection checks performed:

| Check | Result |
|---|---|
| Original project pre-copy manifest | 10 files, 216,990,784 bytes, SHA-256 recorded in `W:\Temp\taskmgr-re\a\copy-manifest.sha256` |
| Original project after all analysis | 10/10 files match the pre-copy manifest; all original timestamps still 2026-10-13 |
| Copy after provenance/inventory headless runs | 10/10 files still match the pre-copy manifest; read-only mode did not rewrite the copy |
| Taskmgr process interaction | none; file reads and Ghidra project reads only |
| Task app source (`src/**`, `src-tauri/**`) | untouched |
| Autoanalysis on original | not run; original not opened |

## 2. Target binary identity

### 2.1 Current System32 file

Command:

```powershell
Get-Item -LiteralPath 'C:\Windows\System32\Taskmgr.exe' |
  Select-Object FullName,Length,@{n='Version';e={$_.VersionInfo.FileVersion}}
Get-FileHash -LiteralPath 'C:\Windows\System32\Taskmgr.exe' -Algorithm SHA256
Get-FileHash -LiteralPath 'C:\Windows\System32\Taskmgr.exe' -Algorithm MD5
```

Observed:

| Field | Value |
|---|---|
| Path | `C:\Windows\System32\Taskmgr.exe` |
| Size | 5,451,576 bytes |
| File version | `10.0.22621.6133 (WinBuild.160101.0800)` |
| SHA-256 | `4043A48F5A326AD7811255F8ACE0F1B90D6AEE38B98D41BE92B181F8A4F1FD46` |
| MD5 | `EE0850F23402AF294FFF9EC823A794FA` |

The SHA-256 and version match the assignment's expected values exactly.

### 2.2 Ghidra program identity

Raw output: `W:\Temp\taskmgr-re\a\provenance.txt`.

| Field | Value |
|---|---|
| Project | `W:\Temp\taskmgr-re\a\ghidra\TaskmgrCpuParity` |
| Program | `/Taskmgr.exe` |
| Domain file ID | `c0a8381779d1695501804712700` |
| Program creation | 2026-10-13 19:30:41 CDT |
| Domain last modified | 2026-10-13 19:39:22 CDT |
| Ghidra | 12.1.4 PUBLIC |
| Language | `x86:LE:64:default` (Intel/AMD 64-bit x86) |
| Compiler spec | `windows` / Visual Studio |
| Compiler | `visualstudio:unknown` |
| Image base | `0x140000000` |
| Memory size | 5,423,796 bytes |
| Executable path | `/C:/Windows/System32/Taskmgr.exe` |
| Executable format | Portable Executable (PE) |
| Executable MD5 | `ee0850f23402af294fff9ec823a794fa` |
| Executable SHA-256 | `4043a48f5a326ad7811255f8ace0f1b90d6aee38b98d41be92b181f8a4f1fd46` |

The program metadata also records:

- `Executable Location = /C:/Windows/System32/Taskmgr.exe`
- `Analyzed = true`
- `# of Functions = 17014`
- `# of Symbols = 100558`
- `# of Instructions = 603151`
- `# of Defined Data = 93451`
- `PDB File = Taskmgr.pdb`
- `PDB GUID = 7483f7cd-32d1-4c74-ebf9-75e76a317f95`
- `PDB Age = 1`
- `PDB Version = RSDS`
- PE `FileVersion = 10.0.22621.6133 (WinBuild.160101.0800)`

### 2.3 Hash provenance conclusion

The Ghidra API exposes the imported executable hashes directly (`Program.getExecutableMD5()` and `Program.getExecutableSHA256()`). Both hashes stored in the program match the current System32 file exactly, and the stored executable location is that same file. This is direct identity evidence, not inference from metadata shape or section bytes.

The program memory size (5,423,796 bytes) is slightly smaller than the on-disk file (5,451,576 bytes, difference 27,780 bytes). That is expected for a loaded PE image: file alignment/padding and overlay are not part of the mapped memory image. It does not contradict the hash match.

### 2.4 Section map (from the program memory blocks)

| Block | Start | End | Size (bytes) | Permissions | Initialized |
|---|---|---|---:|---|---|
| Headers | `0x140000000` | `0x140000fff` | 4,096 | R-- | yes |
| `.text` | `0x140001000` | `0x140281fff` | 2,625,536 | R-X | yes |
| `.imrsiv` | `0x140282000` | `0x140282003` | 4 | RW- | no |
| `.rdata` | `0x140283000` | `0x1403e4fff` | 1,449,984 | R-- | yes |
| `.data` | `0x1403e5000` | `0x1404f3a5f` | 1,108,576 | RW- | yes |
| `.pdata` | `0x1404f4000` | `0x14051bfff` | 163,840 | R-- | yes |
| `.didat` | `0x14051c000` | `0x14051cfff` | 4,096 | RW- | yes |
| `.rsrc` | `0x14051d000` | `0x14051dfff` | 4,096 | R-- | yes |
| `.reloc` | `0x14051e000` | `0x14052bfff` | 57,344 | R-- | yes |
| `tdb` | `0xff00000000` | `0xff0000184f` | 6,224 | RW- | yes |

### 2.5 PDB cross-check

A public-symbol PDB was recovered in the sibling lane at `W:\Temp\taskmgr-re\symbols\Taskmgr.pdb` (19,738,624 bytes, SHA-256 `E9A224FE89E173BD35A4BA438736EE4C1EDD2349384C3E253672E843409EC8A7`). Lane A did not re-parse the PDB GUID header. Corroboration used here is address-level:

- `Wdc-symbols.tsv`: 1,162 rows
- `ProcessMonitor-symbols.tsv`: 141 rows
- Combined tag-10 public function symbols: 1,241
- Exact VA-to-Ghidra-function-entry joins: **985**
- Unmatched tag-10 symbols: **256** (aliases/ICF or non-entry public symbols; not individually resolved)

The 985 exact joins include the key CPU and process-monitor addresses independently named in the peer lane, for example `WdcGetTimeStampCounter @ 0x140025640` and `WdcQueryProcessInformation @ 0x140025b70`.

## 3. Copy and read-only headless execution

### 3.1 Copy

Command:

```powershell
New-Item -ItemType Directory -Path 'W:\Temp\taskmgr-re\a' -Force
robocopy 'W:\Temp\taskmgr-ghidra' 'W:\Temp\taskmgr-re\a\ghidra' /E /COPY:DAT /DCOPY:DAT /R:1 /W:1 /NFL /NDL /NP /NJH /NJS
```

Result: `robocopy exit=1` (success; one or more files copied), 10 files, 216,990,784 bytes. A full relative-path + SHA-256 manifest of source and copy compared clean: `ALL SHA256 MATCH`.

### 3.2 Headless validation

Exact command used (single line; wrapped here for readability):

```powershell
& 'W:\Toolchains\Ghidra\current\support\analyzeHeadless.bat' `
  'W:\Temp\taskmgr-re\a\ghidra' TaskmgrCpuParity `
  -readOnly -noanalysis -process Taskmgr.exe `
  -scriptPath 'W:\Temp\taskmgr-re\a\scripts' `
  -postScript TaskmgrLaneAProvenance.java 'W:\Temp\taskmgr-re\a' `
  -postScript TaskmgrLaneAInventory.java 'W:\Temp\taskmgr-re\a' `
  -log 'W:\Temp\taskmgr-re\a\headless.log' `
  -scriptlog 'W:\Temp\taskmgr-re\a\script.log'
```

Observed headless lines:

```text
INFO  Opening existing project: W:\Temp\taskmgr-re\a\ghidra\TaskmgrCpuParity
INFO  Opening project: W:\Temp\taskmgr-re\a\ghidra\TaskmgrCpuParity
INFO  REPORT: Processing read-only project file: /Taskmgr.exe
INFO  SCRIPT: W:\Temp\taskmgr-re\a\scripts\TaskmgrLaneAProvenance.java
INFO  TaskmgrLaneAProvenance.java> Taskmgr Lane A provenance written to W:\Temp\taskmgr-re\a\provenance.txt
INFO  SCRIPT: W:\Temp\taskmgr-re\a\scripts\TaskmgrLaneAInventory.java
INFO  TaskmgrLaneAInventory.java> Taskmgr Lane A inventory complete: refs=398628 edges=68282 functions=15867 externals=1175 data=93451 stringMatches=4613
EXIT=0
```

A second provenance-only run was used to close the function-count accounting question; it also exited 0. Logs: `headless-provenance-only.log` and `script-provenance-only.log`.

### 3.3 Function/symbol counts (resolved)

| Metric | Value | Source |
|---|---:|---|
| `FunctionManager.getFunctionCount()` | 17,014 | provenance.txt |
| Program-space functions enumerated by `getFunctions(true)` | 15,867 | provenance.txt |
| Non-thunk program-space functions | 15,565 | provenance.txt |
| Thunks | 302 | provenance.txt |
| External function placeholders (`getExternalFunctions()`) | 1,147 | provenance.txt |
| Symbols (all) | 100,558 | provenance.txt |
| External symbols | 1,175 | provenance.txt |
| External entry points | 1 | `0x14008c960` |
| References walked | 398,628 | inventory script |
| Primary call edges written | 68,282 | call-edges.tsv |
| Defined data walked | 93,451 | inventory script |

Accounting: `17,014 = 15,867 + 1,147`. The 1,147 external function placeholders are included in `getFunctionCount()` but are not enumerated by `getFunctions(true)`; `getFunctionsNoStubs(true)` also returns 15,867. This is an observed API behavior, not an analysis gap.

### 3.4 Inventory artifacts

| File | Rows/lines | Content |
|---|---:|---|
| `provenance.txt` | 87 | program identity, hashes, blocks, counts, entry points |
| `functions.tsv` | 15,868 | all enumerated functions: entry, name, namespace, size, thunk/external, source type, call-site counts |
| `call-edges.tsv` | 68,283 | primary direct call edges: caller, site, target, ref type |
| `external-symbols.tsv` | 1,176 | imported/external symbols with namespace, source, ref count |
| `api-xrefs.tsv` | 1,457 | curated import cross-references with containing function and call site |
| `string-xrefs.tsv` | 4,825 | curated UI/API strings and referencing functions |
| `source-paths.tsv` | 1,162 | 121 unique embedded source paths and referencing functions |

## 4. Architecture map v1

### 4.1 Confidence rubric

| Label | Score | Meaning |
|---|---:|---|
| high | 0.90-1.00 | Public PDB symbol joins a Ghidra entry exactly, or an embedded self-naming string plus API/source evidence identifies the function |
| medium-high | 0.75-0.89 | Multiple independent evidence types agree (API set, embedded string, source path, call graph, or lifecycle position), but no exact public name |
| medium | 0.60-0.74 | Inferred from embedded UI string, API use, or one strong call-graph position; behavior not decompiled in this lane |
| low | <0.60 | Not used in this fragment except for explicitly marked weak leads |

### 4.1.1 Fragment format

`function-map.fragment.jsonl` contains one meta record followed by 52 function records, one JSON object per line.

Meta record: `record_type`, `schema` (`taskmgr-re.function-map.fragment/v1`), `lane`, `generated_at`, `binary` (path/version/size/hashes), `ghidra_program` (project/program/version/hash/image base/language/compiler), `counts`, `evidence_files`, `notes`.

Function record: `record_type`, `address`, `ghidra_name`, `ghidra_source_type`, `name`, `name_provenance`, `subsystem`, `role`, `confidence`, `confidence_label`, `size_bytes`, `caller_count`, `callee_count`, `call_sites_in`, `call_sites_out`, `callers[]`, `callees[]` (top 10), `callees_truncated`, and `evidence` (`pdb_symbol`, `pdb_source`, `apis[]`, `source_paths[]`, `strings[]`, `notes`).

`name_provenance` is one of `public`, `inferred`, or `ghidra`. `public` means the address joined exactly to a public PDB tag-10 symbol; `ghidra` means the name came from Ghidra analysis symbols; `inferred` means lane-A reasoning from embedded strings, API sets, source paths, and call position.

Caller/callee counts below are **unique direct call edges**. Indirect calls, vtable dispatch, window callbacks, and thread-proc registration are not resolved, so a count of 0 does not mean unused.

### 4.2 Startup, entry, and monitor initialization

| Address | Name | Provenance | Conf. | Callers | Callees | Evidence |
|---|---|---|---:|---:|---:|---|
| `0x14008c960` | `entry` | Ghidra | high | 0 | 2 | PE entry point; calls `0x14008c7d0` and `__security_init_cookie` |
| `0x14008c7d0` | CRT startup (`__scrt_common_main_seh` pattern) | inferred | high | 1 | 19 | `__scrt_*` helpers, `_initterm`, `_o__get_wide_winmain_command_line`, then `0x14009ead8` |
| `0x14009ead8` | Taskmgr main / `wWinMain` | inferred | medium-high | 1 | 103 | Embedded `Diag_Taskmgr_Launch`; `main.cpp`; `GetMessageW`, `DispatchMessageW`, `SetProcessShutdownParameters`; caller is CRT startup |
| `0x1400969f0` | TaskManagerWindow create/show | inferred | medium-high | 1 | 74 | Embedded `TaskManagerWindow`; `main.cpp`; `ShowWindow`, `DwmSetWindowAttribute`, `SetWindowTheme`; caller is main |
| `0x1400979e8` | TaskManagerWindow single-instance activation | inferred | medium-high | 1 | 11 | Embedded `TaskManagerWindow`; `main.cpp`; `CreateMutexW`, `FindWindowW`, `SendMessageTimeoutW`, `AllowSetForegroundWindow` |
| `0x1400bf42c` | `WdcMonitor::WdcMonitor` | public PDB | high | 1 | 6 | Exact PDB join; `monitor.cpp`; embedded `TaskManagerMain`; caller `WdcMonitor::Create` |
| `0x1400bfea4` | `WdcMonitor::Create` | public PDB | high | 1 | 45 | Exact PDB join; `monitor.cpp`; `SetErrorMode`, window setup APIs |
| `0x1400a71b0` | `WdcDataMonitor::Start` | public PDB | high | 3 | 10 | Exact PDB join; `data.cpp`; `CreateThread`, `CreateEventW`, `SetThreadPriority` |
| `0x1400a7890` | `WdcDataMonitor::UpdateInitialize` | public PDB | high | 0 | 0 | Exact PDB join; initialization stage with no direct edges (indirect/vtable dispatch) |
| `0x1400ef580` | `WdcApplicationsMonitor::UpdateInitialize` | public PDB | high | 0 | 14 | Exact PDB join; applications-monitor update initialization |
| `0x1400f95b0` | `WdcProcessMonitor::UpdateInitialize` | public PDB | high | 0 | 5 | Exact PDB join; process-monitor update initialization |
| `0x1400fb010` | `WdcServiceMonitor::Initialize` | public PDB | high | 0 | 10 | Exact PDB join; services-monitor initialization |
| `0x1400fda90` | `WdcDiskMonitor::Initialize` | public PDB | high | 0 | 10 | Exact PDB join; disk-monitor initialization |
| `0x1400ffbf0` | `WdcGpuMonitor::Initialize` | public PDB | high | 0 | 12 | Exact PDB join; `gpu.cpp`; GPU-monitor initialization |
| `0x1401320a0` | `WdcStartupMonitor::Initialize` | public PDB | high | 0 | 6 | Exact PDB join; startup-apps monitor initialization |

### 4.3 UI, window, render, and command dispatch

| Address | Name | Provenance | Conf. | Callers | Callees | Evidence |
|---|---|---|---:|---:|---:|---|
| `0x140064660` | Main window procedure / lifecycle handler | inferred | medium-high | 0 | 130 | No direct caller (window callback). `DefWindowProcW`, `DestroyWindow`, `PostQuitMessage`, `SetTimer`, `ShowWindow`; embedded `TaskManagerLifecycleReliabilityTipTest` and `Externally activated by another instance of TaskMgr` |
| `0x140068420` | Control timer/render pump | inferred | medium-high | 2 | 35 | `control.cpp`; `SetTimer`; calls `WdcMonitor::Render`; page-startup tip strings; called by WndProc and main |
| `0x140044b70` | RUM data-source message-pump thread | inferred | medium | 0 | 22 | `rumdatasrcs.cpp`; `PeekMessageW`, `DispatchMessageW`, `CreateTimerQueueTimer`, `MsgWaitForMultipleObjectsEx`; no direct caller (thread proc) |
| `0x1400b65e4` | Always-on-top command handler | inferred | medium | 1 | 8 | Embedded `Always On Top`; called directly by `0x14009ead8`; window-state APIs |
| `0x1400b4eac` | End-task command handler | inferred | medium | 1 | 1 | Embedded `End task`; called by `0x1400b54ac`; forwards to `0x140040ed0` |
| `0x1400b4ae4` | Efficiency-mode command handler | inferred | medium | 1 | 2 | Embedded `; Efficiency mode`; calls `0x1400b4fa0` |
| `0x1400b51a8` | Efficiency Mode action/label handler | inferred | medium | 2 | 0 | Embedded `Efficiency Mode`; two direct callers; no direct callees |

### 4.4 Process and application monitoring

| Address | Name | Provenance | Conf. | Callers | Callees | Evidence |
|---|---|---|---:|---:|---:|---|
| `0x140025b70` | `WdcQueryProcessInformation` | public PDB | high | 0 | 4 | Exact PDB join; `processcommon.cpp`; `NtQuerySystemInformation` |
| `0x140029810` | `WdcProcessMonitor::Update` | public PDB | high | 0 | 19 | Exact PDB join; `SetEvent`/`WaitForSingleObject` synchronization |
| `0x140029c50` | `WdcProcessMonitor::UpdateProcess` | public PDB | high | 1 | 45 | Exact PDB join; `NtQueryInformationProcess`, `OpenProcess`, `OpenProcessToken` |
| `0x14002b73c` | `WdcProcessMonitor::UpdateQuery` | public PDB | high | 1 | 5 | Exact PDB join; process-monitor query/update helper |
| `0x140038230` | `WdcProcessMonitor::UpdateQuantum` | public PDB | high | 1 | 3 | Exact PDB join; quantum/CPU accounting update |
| `0x140070660` | `WdcApplicationsMonitor::Update` | public PDB | high | 0 | 81 | Exact PDB join; `NtQuerySystemInformation`, `GlobalMemoryStatusEx`, `QueueUserWorkItem`; embedded `RegisterServiceProcessEnumerationError` |
| `0x1400ef9b4` | `WdcApplicationsMonitor::UpdateProcessAggregationViewAggregatorList` | public PDB | high | 1 | 38 | Exact PDB join; `applications.cpp`; rebuilds aggregated application rows |
| `0x1400f7afc` | `WdcProcessMonitor::OnProcessCommand` | public PDB | high | 5 | 29 | Exact PDB join; `TerminateProcess`; `process.cpp`, `inline.cpp`; process command dispatch |
| `0x140127b88` | `TmEndTaskHandler::QueueKillService` | inferred | high | 1 | 14 | Embedded self-naming string `TmEndTaskHandler::QueueKillService`; `endtask.cpp`; `QueueUserWorkItem` |
| `0x140128538` | Process termination helper (end-task call path) | inferred | medium | 2 | 31 | `TerminateProcess`, `WdcSafeOpenProcess`, `CoInitializeEx`; callers `0x1401275e8`/`0x140129450` (endtask.cpp); no PDB name |

### 4.5 System metric collectors

| Address | Name | Provenance | Conf. | Callers | Callees | Evidence |
|---|---|---|---:|---:|---:|---|
| `0x140025640` | `WdcGetTimeStampCounter` | public PDB | high | 2 | 6 | Exact PDB join plus embedded self-naming string; `NtQueryInformationThread`; prior decompilation shows information class `0x17` |
| `0x14002b8fc` | `WdcGetDpcIsrCycleTime` | public PDB | high | 1 | 2 | Exact PDB join; prior CPU analysis export |
| `0x140051470` | `WdcCpuMonitor::Query` | public PDB | high | 0 | 7 | Exact PDB join; `cpu.cpp`; CPU performance query path |
| `0x140025700` | `WdcMemoryMonitor::Query` | public PDB | high | 0 | 12 | Exact PDB join; `NtQuerySystemInformation` |
| `0x140031c10` | `WdcNetworkMonitor::Query` | public PDB | high | 0 | 7 | Exact PDB join; network query path |
| `0x14004c700` | `WdcDiskMonitor::Query` | public PDB | high | 0 | 9 | Exact PDB join; disk query path |
| `0x140051b30` | `WdcGpuMonitor::Query` | public PDB | high | 0 | 10 | Exact PDB join; `gpu.cpp`; GPU query path |
| `0x1400259d0` | `WdcNtQuerySystemSuperfetchInformation` | public PDB | high | 1 | 4 | Exact PDB join; `NtQuerySystemInformation` |

Cross-lane corroboration: lane B independently established that this build exposes the frequency-sensitive per-process percentage as **Cycle**, not "CPU Utility", and confirmed the reference equation and the roles of `0x140025640` and `0x140051470`. This does not change the lane-A map; it sharpens the metric-collector semantics. See `docs/research/taskmgr-re/lanes/b/METRIC-SEMANTICS-RECOVERY.md`.

### 4.6 Worker lifecycle, threads, and timers

| Address | Name | Provenance | Conf. | Callers | Callees | Evidence |
|---|---|---|---:|---:|---:|---|
| `0x1400f9b34` | `WdcProcessMonitor::_CreateHangDetectionThread` | public PDB | high | 1 | 6 | Exact PDB join; `CreateThread`, `CreateEventW` |
| `0x1400f67e0` | `WdcProcessMonitor::HangDetectionThread` | public PDB | high | 0 | 4 | Exact PDB join; hang-detection worker loop; no direct caller (thread proc) |
| `0x1400f3634` | `WdcApplicationsMonitor::_IconQueueThread` | public PDB | high | 0 | 14 | Exact PDB join; message-pump APIs; no direct caller (thread proc) |
| `0x140060540` | `WdcServiceCache::_InitBackgroundThread` | public PDB | high | 1 | 6 | Exact PDB join plus embedded self-naming string; `CreateThread`, `CreateEventW` |
| `0x1400dcf3c` | Worker thread spawn wrapper | inferred | medium | 1 | 26 | `CreateThread`, `GetExitCodeThread`, `WaitForSingleObject`; called by `0x1400dc098`; no PDB/string name |

### 4.7 Services, shutdown, and exception handling

| Address | Name | Provenance | Conf. | Callers | Callees | Evidence |
|---|---|---|---:|---:|---:|---|
| `0x1400e10e0` | `WdcStartServiceCallback` | public PDB | high | 0 | 11 | Exact PDB join; `OpenSCManagerW`, `OpenServiceW`, `StartServiceW` |
| `0x1400e1470` | `WdcStopServiceCallback` | public PDB | high | 0 | 10 | Exact PDB join; `ControlService`, `OpenSCManagerW`, `OpenServiceW` |
| `0x14005ef90` | `WdcServiceCache::_InformClients` | public PDB | high | 1 | 24 | Exact PDB join; service-cache client notification; `servicecache.cpp` |
| `0x1400f9620` | `WdcProcessMonitor::UpdateUninitialize` | public PDB | high | 0 | 3 | Exact PDB join; teardown stage; `SetEvent`, `WaitForSingleObject`, `CoUninitialize`; no direct caller (indirect dispatch) |
| `0x1400e24f0` | `MiniDumpThreadProc` | inferred | high | 0 | 21 | Embedded self-naming string `MiniDumpThreadProc`; `MiniDumpWriteDump`, `CoCreateInstance`, `CreateEventW`; no direct caller (thread proc) |
| `0x14008cd50` | CRT unhandled-exception filter setup | inferred | medium-high | 4 | 9 | `SetUnhandledExceptionFilter` and `UnhandledExceptionFilter`; CRT exception-init path |
| `0x14008f9b0` | `__raise_securityfailure` | Ghidra | high | 2 | 3 | Ghidra analysis symbol; `SetUnhandledExceptionFilter`, `UnhandledExceptionFilter`, `TerminateProcess` |

The main WndProc (`0x140064660`) is also the shutdown-relevant UI function: it directly references `DestroyWindow` and `PostQuitMessage`. The shutdown story is therefore split between the window callback (UI shutdown) and `WdcProcessMonitor::UpdateUninitialize` plus `WdcServiceCache` teardown (monitor/service shutdown). No single top-level shutdown routine was identified in this pass; that remains an open item.

### 4.8 Call-graph observations

Direct-call skeleton around the main path:

```text
entry 0x14008c960
  -> CRT startup 0x14008c7d0
       -> Taskmgr main 0x14009ead8
            -> TaskManagerWindow create/show 0x1400969f0
            -> TaskManagerWindow single-instance 0x1400979e8
            -> control timer/render pump 0x140068420
            -> always-on-top handler 0x1400b65e4
```

- `0x14009ead8` has 103 unique direct callees and is the highest-fan-out candidate after the WndProc; it is the application main, not just a window helper.
- `0x140064660` (WndProc) has no direct callers in the call-edge table, consistent with being registered as a window procedure. It has 130 unique direct callees.
- `0x140068420` is called directly by both the WndProc and the main routine and calls `WdcMonitor::Render`; it is the best candidate for the control/timer render pump.
- Thread procedures (`0x140044b70`, `0x1400f67e0`, `0x1400f3634`, `0x1400e24f0`) have 0 direct callers because their addresses are passed to `CreateThread` or equivalent. Do not read 0 callers as dead code.
- The process-monitor chain is `WdcProcessMonitor::Update -> UpdateProcess/UpdateQuery/UpdateQuantum` with `OnProcessCommand` as the command entry point; the end-task path converges on `TmEndTaskHandler::QueueKillService` and the termination helper.

## 5. Evidence highlights

1. **Identity is exact.** `provenance.txt` records `executable.sha256 = 4043a48f...fd46` and `executable.md5 = ee0850f2...4fa`; both equal the current System32 file. The recorded executable path is `/C:/Windows/System32/Taskmgr.exe`.
2. **Copy is genuinely read-only.** After three headless executions, the copy still matches its pre-open SHA-256 manifest, and the original still matches its pre-copy manifest.
3. **PDB naming is address-verified.** 985 of 1,241 tag-10 public symbols land exactly on Ghidra function entries. The fragment only uses a public name when that join exists; otherwise the name is marked inferred.
4. **Embedded self-naming strings are strong secondary evidence.** Examples: `WdcGetTimeStampCounter` at `0x140025640`, `MiniDumpThreadProc` at `0x1400e24f0`, `TmEndTaskHandler::QueueKillService` at `0x140127b88`, `WdcServiceCache::_InitBackgroundThread` at `0x140060540`.
5. **UI inference is corroborated, not decompiled.** Main window and command-handler names come from embedded labels/strings plus API sets and call positions. They are intentionally medium/medium-high confidence, not high.
6. **Source-path strings identify modules.** `source-paths.tsv` contains 121 unique embedded source paths, including `main.cpp`, `main\window.cpp`, `main\process.cpp`, `main\endtask.cpp`, `main\control.cpp`, `main\monitor.cpp`, `view\xaml\xamlhost.cpp`, `view\xaml\windowmanager.cpp`, `actions\LiveMemoryDumpAction.cpp`, and the monitor files. These were used as module-level provenance, not as proof of a specific function body.

## 6. Blockers, limits, and open questions

1. **No public names inside the original Ghidra program.** The program was created without applied PDB names; 15,565 non-thunk functions still have Ghidra `FUN_*` names. Lane A joined the peer-recovered public PDB externally. 256 tag-10 PDB symbols did not match a Ghidra entry (aliases/ICF or non-entry publics) and were not resolved.
2. **Direct call graph only.** Vtable dispatch, function-pointer callbacks, window procedures, and thread-proc registration are not reconstructed. Caller counts of 0 are common and expected for those roles.
3. **UI command handlers are string-inferred.** The four `ui-command` entries (`End task`, `Efficiency mode`, `Always On Top`, `Efficiency Mode`) are tied to embedded labels and call positions, but lane A did not decompile their control flow. Treat their exact semantics as medium confidence.
4. **No full autoanalysis was run.** The original project already records `Analyzed = true` (603,151 instructions, 93,451 defined data, 17,014 functions). Lane A relied on that analysis and did not re-run analyzers, per the safety constraint. If a later lane needs proof that every code region was discovered, that is a separate validation task.
5. **External function placeholders are counted but not mapped.** The 1,147 external function placeholders account for the difference between `getFunctionCount()` (17,014) and enumerated program-space functions (15,867). They were counted with `getExternalFunctions()`; individual placeholder objects were not added to the map because the external-symbol table (1,175 entries) is the useful import inventory.
6. **Single entry point.** The program exposes one external entry point, `0x14008c960`. Exported-function surface is otherwise absent in this image, so public-symbol recovery is the only practical naming route.
7. **PDB provenance is external to this lane.** The PDB file is owned by the sibling recovery lane. Lane A verified its usefulness by 985 exact address joins, not by repacking or modifying the Ghidra program.

## 7. Reproduction

### 7.1 Hash and copy

```powershell
Get-FileHash -LiteralPath 'C:\Windows\System32\Taskmgr.exe' -Algorithm SHA256
Get-FileHash -LiteralPath 'C:\Windows\System32\Taskmgr.exe' -Algorithm MD5

New-Item -ItemType Directory -Path 'W:\Temp\taskmgr-re\a' -Force
robocopy 'W:\Temp\taskmgr-ghidra' 'W:\Temp\taskmgr-re\a\ghidra' /E /COPY:DAT /DCOPY:DAT /R:1 /W:1 /NFL /NDL /NP /NJH /NJS
```

### 7.2 Provenance and inventory

```powershell
& 'W:\Toolchains\Ghidra\current\support\analyzeHeadless.bat' `
  'W:\Temp\taskmgr-re\a\ghidra' TaskmgrCpuParity `
  -readOnly -noanalysis -process Taskmgr.exe `
  -scriptPath 'W:\Temp\taskmgr-re\a\scripts' `
  -postScript TaskmgrLaneAProvenance.java 'W:\Temp\taskmgr-re\a' `
  -postScript TaskmgrLaneAInventory.java 'W:\Temp\taskmgr-re\a' `
  -log 'W:\Temp\taskmgr-re\a\headless.log' `
  -scriptlog 'W:\Temp\taskmgr-re\a\script.log'
```

### 7.3 Fragment generation

```powershell
& 'W:\Temp\taskmgr-re\a\scripts\build-fragment.ps1'
```

This reads `functions.tsv`, `call-edges.tsv`, `api-xrefs.tsv`, `string-xrefs.tsv`, `source-paths.tsv`, and the two peer PDB symbol TSVs, then writes the 52-record fragment.

## 8. Artifact index

Lane workspace:

- `W:\Temp\taskmgr-re\a\ghidra\` - read-only copy of the original Ghidra project
- `W:\Temp\taskmgr-re\a\provenance.txt`
- `W:\Temp\taskmgr-re\a\functions.tsv`
- `W:\Temp\taskmgr-re\a\call-edges.tsv`
- `W:\Temp\taskmgr-re\a\external-symbols.tsv`
- `W:\Temp\taskmgr-re\a\api-xrefs.tsv`
- `W:\Temp\taskmgr-re\a\string-xrefs.tsv`
- `W:\Temp\taskmgr-re\a\source-paths.tsv`
- `W:\Temp\taskmgr-re\a\copy-manifest.sha256`
- `W:\Temp\taskmgr-re\a\candidate-map-draft.jsonl`
- `W:\Temp\taskmgr-re\a\headless.log`, `script.log`, `headless-provenance-only.log`, `script-provenance-only.log`
- `W:\Temp\taskmgr-re\a\scripts\TaskmgrLaneAProvenance.java`
- `W:\Temp\taskmgr-re\a\scripts\TaskmgrLaneAInventory.java`
- `W:\Temp\taskmgr-re\a\scripts\build-fragment.ps1`

Lane deliverables:

- `docs/research/taskmgr-re/lanes/a/ARCHITECTURE-RECOVERY.md` (this report)
- `docs/research/taskmgr-re/lanes/a/function-map.fragment.jsonl` (meta record + 52 function records)

Read-only sibling inputs:

- `W:\Temp\taskmgr-re\symbols\Taskmgr.pdb`
- `W:\Temp\taskmgr-re\symbols\Wdc-symbols.tsv`
- `W:\Temp\taskmgr-re\symbols\ProcessMonitor-symbols.tsv`

Historical CPU exports consulted for corroboration:

- `W:\Temp\taskmgr-cpu-analysis.txt` (270,012 bytes, 7,475 lines)
- `W:\Temp\taskmgr-cpu-callgraph.txt` (138,306 bytes, 3,439 lines)
- `W:\Temp\taskmgr-cpu-functions.txt` (59,110 bytes, 1,642 lines)

## 9. Handoff notes for the coordinator

- The fragment is authoritative for lane-A records; do not regenerate top-level atlas files from this lane.
- If the atlas needs a single "main" address, use `0x14009ead8` (application main), with `0x1400969f0` (window create/show) and `0x1400979e8` (single-instance activation) as its immediate UI children.
- If the atlas needs a WndProc address, use `0x140064660`, but label it inferred/medium-high, not public.
- If the atlas needs the CPU collection chain, use `WdcGetTimeStampCounter 0x140025640` -> `WdcCpuMonitor::Query 0x140051470` -> `WdcProcessMonitor::Update/UpdateProcess`, and keep lane B's Cycle-vs-Utility correction.
- If the atlas needs exception handling, use `MiniDumpThreadProc 0x1400e24f0` and the CRT filter setup `0x14008cd50`; `__raise_securityfailure 0x14008f9b0` is the terminal security-failure path.
