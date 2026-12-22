# Taskmgr application-grouping rule — targeted decompilation (v1)

**Date:** 2026-11-11
**Lane:** C (process identity, grouping, classification)
**Target:** `Taskmgr.exe` 10.0.22621.6133, SHA-256 `4043A48F5A326AD7811255F8ACE0F1B90D6AEE38B98D41BE92B181F8A4F1FD46`
**Public PDB:** `W:/Temp/taskmgr-re/symbols/Taskmgr.pdb` (SHA-256 `E9A224FE89E173BD35A4BA438736EE4C1EDD2349384C3E253672E843409EC8A7`)
**Analysis copies:** `W:/Temp/taskmgr-re/c/ghidra` (Taskmgr) and `W:/Temp/taskmgr-re/c/ghidra-datalayer` (TaskManagerDataLayer). The original `W:/Temp/taskmgr-ghidra` was not modified.
**UIA cross-check:** `W:/Temp/taskmgr-re/c/analysis.json` (from the 2026-10-31 qualified captures: 681 PID rows, 374 groups, zero PID-matching ancestors).

Status tags: **CONFIRMED** (code/decompilation or signed file evidence), **STRONGLY INFERRED** (field/role interpretation consistent across callers), **TENTATIVE** (one plausible reading, not cross-checked), **OPEN** (not decided by evidence).

---

## 1. Executive result

**Taskmgr.exe does not own the application-membership key.** It activates an external WinRT component, `TaskManagerDataLayer.TaskManagerRuntime`, and consumes a snapshot of application/process entries from it:

- `Taskmgr!FUN_140091bd8` (reached from `wWinMain` `FUN_14009ead8` via `FUN_1400934e0`, around line 241) constructs the class name `L"TaskManagerDataLayer.TaskManagerRuntime"` and creates the runtime object; the object is stored in the global provider `DAT_1404ee2c0` by `FUN_14000fd30`.
- `WdcApplicationsMonitor::UpdateProcessAggregationFromSnapshotData` (`0x1400EF88C`) calls that provider with argument `1` and receives the snapshot used by the root/child passes.
- The provider is implemented in the signed Microsoft binary `C:\Windows\System32\TaskManagerDataLayer.dll` (828,928 bytes, SHA-256 `152A2DFF4B0F637744B211F199AC4427A59796DA4EF106281D8DD61D3F43AD16`, Authenticode valid, Microsoft Windows signer). Its RTTI/source strings identify `AggregatorDataMonitor`, `ProcessDataSource2/3`, `WindowDataSource2`, `StateRepositoryDataSource`, and `ImagePathDataSource`.

The recovered membership mechanism is therefore a **partition of the NT process tree induced by data-layer root identities**:

1. The data layer organizes processes into application/aggregator entries and supplies an entry tree.
2. Taskmgr selects **root processes** from that snapshot (status flags + non-empty child collection), creates one aggregator per root, and stores it in a global registry.
3. Taskmgr recursively adds the root process's **NT descendant tree** to the aggregator, stopping at descendants that are themselves root-like. Those nested roots form separate groups or standalone rows.
4. A process leaves when it is no longer in the root's snapshot subtree, when its root expires, or when the removal path unlinks it; presentation then recomputes parent/child rows.

What remains unknown is the **data-layer root key** — the exact window/AUMID/package/StateRepository predicate that decides which process is a root. That key is not in Taskmgr.exe; it is inside `TaskManagerDataLayer.dll`'s data sources.

---

## 2. Confirmed call relationships

### 2.1 Taskmgr.exe

| Function | Address | Confirmed callers / callees | Role |
|---|---:|---|---|
| `WdcApplicationsMonitor::Start` | `0x1400EF3B0` | → `WdcDataMonitor::Start` | Starts the applications data monitor. |
| `WdcApplicationsMonitor::Update` | `0x140070660` | → `UpdateProcess`, `UpdateAggregationPackageId`, `UpdateProcessAggregationViewAggregatorList` or `UpdateProcessAggregationFromSnapshotData` | Main collector-cycle body. |
| `WdcApplicationsMonitor::UpdateProcess` | `0x140074340` | caller: `Update` | Per-process record/status update. |
| `WdcApplicationsMonitor::UpdateAggregationPackageId` | `0x140017020` | caller: `Update`; callees include `WindowsCreateString`, `CompareStringOrdinal` | Resolves package/app identity into process `+0x538`. |
| `WdcApplicationsMonitor::_CalcProcessStatusAndResUsage` | `0x14001AC70` | callers: 2 (`Update` path) | Computes status/resource fields; not the membership key. |
| `WdcApplicationsMonitor::UpdateProcessAggregationFromSnapshotData` | `0x1400EF88C` | caller: `Update`; calls `RemoveExpiredRootAggregators` → `AddOrUpdateRootAggregators` → `AddOrUpdateChildAggregators` | Snapshot-driven aggregation pipeline. |
| `WdcApplicationsMonitor::AddOrUpdateRootAggregators` | `0x1400EAD54` | caller: `UpdateProcessAggregationFromSnapshotData`; calls `WdcDataMonitor::InfoFind`, relationship lambda | Selects roots and creates/updates root aggregators. |
| `WdcApplicationsMonitor::AddOrUpdateChildAggregators` | `0x1400EA6DC` | caller: `UpdateProcessAggregationFromSnapshotData`; calls `InsertChildNodesInDUIView_2` | Walks each root's snapshot child collection. |
| `WdcApplicationsMonitor::InsertChildNodesInDUIView_2` | `0x1400ED7D0` | caller: `AddOrUpdateChildAggregators`; recursively calls itself | Assigns each descendant entry to the same root. |
| `UpdateAggregatorRelationship` lambdas | `0x1400E7680`, `0x1400E772C`, `0x1400E77D8`, `0x1400E788C` | called by root/child passes | Add/remove a process tree against an aggregator. |
| `GetOrCreateAggregatorForRootProcess` | `0x1400ED1E0`, `0x1400ED2B4` | called by lambdas | Create root aggregator + add tree. |
| `_CreateAggregatorForRootProcess` | `0x140078A54` | called by `GetOrCreate…`; calls `ResolveImageIcon`, `ResolveImageFriendlyName`, `ResolveImagePublisher` | Allocates the aggregator and its package/image metadata. |
| `_AddProcessTreeToAggregator` | `0x1400F0884` | called by lambdas/`GetOrCreate…`; recurses over process `+0x520` child list | Adds a process and its non-root descendants. |
| `_AddProcessToAggregator` | `0x1400F0758` | called by `_AddProcessTreeToAggregator` | Sets state/links; stores aggregator pointer at `+0x540`. |
| `_RemoveProcessTreeFromAggregator` | `0x1400641C8` | called by relationship lambdas | Symmetric removal. |
| `_RemoveProcessFromAggregator` | `0x1400F4160` | called by `DataExpire` | Unlinks one member and clears `+0x540`/state. |
| `_IsAggregatableAsChild` | `0x1400F3CB4` | only caller: `_AddProcessTreeToAggregator` | Decides whether recursion continues into a child. |
| `_IsAggregatableAsRoot` | `0x140078FE0` | only caller: `_IsAggregatableAsChild` | Checks current root-registry membership, not an independent predicate. |
| `_ShouldAggregate` | `0x14004A470` | only caller: `_ShouldRenderAsParentRow` | **Presentation predicate only.** |
| `_ShouldRenderAsParentRow` | `0x140046E00` | 3 callers in view update | Chooses parent vs child row rendering. |
| `_IsRenderedAsChildRowOfAggregator` | `0x14003F900` | view update | Child row iff `0x3c & 0x44000000 == 0x44000000` and `+0x558 == aggregator`. |
| `RemoveExpiredRootAggregators` | `0x1400EDF70` | first stage of snapshot aggregation | Drops roots whose process/entry/flags disappeared. |
| `WdcApplicationsMonitor::DataExpire` | `0x14006F570` | monitor expire path | Removes expired members/trees. |
| `WdcWindowMonitor::DetermineProcessSubgroup` | `0x14003D710` | caller: `WdcWindowMonitor::UpdateWindow` | Maps window band/owner/style to a subgroup value. |
| `WdcWindowMonitor::UpdateWindowAUMID` | `0x140080950` | caller: `UpdateWindowData`; calls `IncrementWindowAUMIDCount` | Maintains window AUMID use counts. |
| `IncrementWindowAUMIDCount` / `DecrementWindowAUMIDCount` | `0x1400ED4B8` / `0x1400EC164` | window update / window expire | AUMID→count hash map. |
| `LoadStateRepositoryApplicationInfo` | `0x140063294` | caller: app details path | Loads app info keyed by a string at `+0x478`. |
| `ResolveImageIcon` | `0x140048490` | 3 callers incl. `_CreateAggregatorForRootProcess` | Icon lookup, not membership. |

### 2.2 TaskManagerDataLayer.dll

| Symbol / address | Role |
|---|---|
| `DllGetActivationFactory` `0x18000A490`; `TaskManagerDataLayer.TaskManagerRuntime` | WinRT activation surface consumed by Taskmgr. |
| `AggregatorDataMonitor` update `0x18001D800`, `0x18001D920`, `0x18001DC20`, `0x18001DF18` | Aggregator snapshot update/reconcile pipeline (`AggregatorDataMonitor.cpp`). |
| Aggregator list reconcile `0x18001EBBC`, `0x18001E890`, `0x18001EF3C`, `0x18001E35C` | Diff/merge by 32-bit ID and 64-bit secondary value. |
| `ProcessDataSource2` update `0x18003B834` | Iterates process snapshot buffers; fills process records. |
| `ProcessDataSource2` record fill `0x18003AAE8` | Copies PID/status/creation-like fields, image/package strings into a process record. |
| `ProcessDataSource2` image path `0x180039AB8` | Resolves process image path. |
| `ProcessDataSource2` package/identity `0x180039BC0` | `CoCreateInstance` (CLSID `0x18005D180`, IID `0x180063850`) then method with image path and property key `0x1800637E0`. |
| `WindowDataSource2` fields `0x1800400BC` | Reads window title, class, PID, owner PID, styles, visibility, owner window, ghost/hung state. |
| `WindowDataSource2` property store `0x180040BA8` | `SHGetPropertyStoreForWindow` + property array; filters child windows by `GetPropW(…, 0xA91B)`. |
| `WindowDataSource2` band `0x180040838` | `GetWindowBand`-based window classification. |
| `StateRepositoryDataSource` `0x180047B90`, `0x180047D20` | `ParseApplicationUserModelId` + State Repository query. |
| `ImagePathDataSource` `0x180045B64` | `PropVariantToStringAlloc` image/package string extraction. |

RTTI/source strings in the DLL confirm `AggregatorDataMonitor.cpp`, `ProcessDataSource2.cpp`, `ProcessDataSource3`, `WindowDataSource2.cpp`, `StateRepositoryDataSource.cpp`, and `ImagePathDataSource.cpp`. No WNF imports were found in the DLL; WNF subscription code exists in Taskmgr (`FUN_14009201C`, `NtQueryWnfStateData`, `RtlSubscribeWnfStateChangeNotification`), so the runtime object may receive OS notifications, but the data sources are local DLL code.

**Two aggregation modes.** `WdcApplicationsMonitor::Update` (`0x140070660`) selects between `UpdateProcessAggregationViewAggregatorList` (`0x1400EF9B4`, operating on the in-monitor view list `DAT_1404ef230`) and `UpdateProcessAggregationFromSnapshotData` (`0x1400EF88C`, consuming the TaskManagerDataLayer provider). The branch at `Update+0x807` depends on `DAT_1404f11b1` and `FUN_14009a148(&DAT_1404ee168)`; the exact flag semantics are **TENTATIVE**. The recovered root/tree rule below is the **snapshot path**. The view-list path uses the same aggregator structures but its input source was not decoded, so it is not claimed to be identical.

---

## 3. Recovered root/child rule (pseudocode)

### 3.1 Root pass — `AddOrUpdateRootAggregators` (`0x1400EAD54`)

For each entry in the data-layer snapshot:

```
entryId   = entry.get_id32()                  # FUN_18001ED474 / FUN_180019504 analog
process   = WdcDataMonitor::InfoFind(monitor, entryId)
if process is NULL: skip
if (process->flags3c & 0x40000000) == 0: skip          # row/list applicability flag
if (process->flags460 & 0x80000000) != 0: skip         # already child/aggregated marker
if entry.child_collection is empty: skip               # not an app root
process->flags3c |= 0x100000                           # root marker
create/update root aggregator for (entryId, secondary64)
```

**CONFIRMED** branches and offsets; **STRONGLY INFERRED** that `entryId` is the process identity used by `InfoFind`; **TENTATIVE** that `0x40000000` is a DUI/list "row is present/applicable" flag rather than an app-capability flag (it is ORed in `view.cpp` `FUN_14003FAA0` and `WdcDataMonitor::ListUpdate`, not in a domain classifier).

### 3.2 Child pass — `AddOrUpdateChildAggregators` (`0x1400EA6DC`) → `InsertChildNodesInDUIView_2` (`0x1400ED7D0`)

For each root aggregator in the global registry (`DAT_1404ef238`):

```
for each child entry of root.get_child_collection():
    process = InfoFind(monitor, childEntry.id)
    if process->aggregator == root: continue
    add_process_tree(root, process, is_root=...)
    recurse into childEntry.children with the same root
```

`_AddProcessTreeToAggregator` (`0x1400F0884`):

```
AddProcessToAggregator(root, process, is_root)
for each child in process->childProcessList (+0x520):
    if _IsAggregatableAsChild(child):
        AddProcessTreeToAggregator(root, child, is_root=false)
```

**CONFIRMED** recursion and list offsets. **STRONGLY INFERRED** that `+0x520` is the process monitor's child-process list, because the recursive node is `node - 0x510` and the process entry is `0x5E8` bytes. This is why a group can contain **many immediate parent PIDs**: they are all descendants of one root tree.

### 3.3 Join, leave, and presentation

- **Join:** `_AddProcessToAggregator` sets state `+0x530 = (isRoot ^ 1) + 2` (2 for root, 3 for child, tentative), links the process at `+0x548` into the aggregator's child list, and stores the aggregator pointer at `+0x540`.
- **Leave:** relationship lambdas call `_RemoveProcessTreeFromAggregator` when `+0x540 != 0`; `_RemoveProcessFromAggregator` unlinks `+0x548`, resets `+0x540 = 0`, `+0x530 = 0`.
- **Root expiry:** `RemoveExpiredRootAggregators` drops a root when its snapshot entry/process is missing or `(flags3c & 0x40000001) == 0`.
- **Presentation only:** `_IsRenderedAsChildRowOfAggregator` requires `0x3c & 0x44000000 == 0x44000000` and `+0x558 == aggregator`; `_ShouldRenderAsParentRow` uses `_ShouldAggregate` on the aggregator's `0x460` category bits and child list. `_ShouldAggregate` is **not** a membership test.

### 3.4 What the rule explains in the UIA evidence

- OpenFork 47 members across 19 immediate parents: one root process tree with many branches. `candidateMembers` shows `parentPid` values such as 18744, 86700, 92892, 26920, 6884, 91460 and 56484; all can be descendants of one root.
- ChatGPT 45 members across 17 parents: same tree partition.
- WindowsTerminal 13 members → 5 groups: the root's tree is cut at nested root-like processes (`node.exe`/`pnpm` chain becomes the Node.js group; `OpenConsole.exe` stays in Terminal; `cmd.exe` branches display standalone).
- WebStorm 11 → 6: `cef_server.exe` subtree becomes a nested CEF group; `node.exe`/`fsnotifier.exe` branches are not aggregated and display standalone.
- Task 7 → 2: `task.exe` is not recognized as its own root by the data layer and is pulled into the Node.js root; its six WebView2 children form the WebView2 Manager root.
- Same label in multiple groups: multiple root processes with the same display name (e.g., three Chrome roots: 54/12/9 members).

---

## 4. Grouping inputs tested against UIA

| Candidate input | Code evidence | UIA evidence | Verdict |
|---|---|---|---|
| **PID / parent PID as the key** | Taskmgr root/child passes use `InfoFind` by entry ID, not PPID. PPID is used only for descendant collection after a root is chosen. | 111/187 comparable members are not direct children of their anchor; OpenFork 19 parent PIDs; ChatGPT 17; same-parent splits (WindowsTerminal 13→5; WebStorm 11→6). | **Rejected as the root key.** The NT parent tree is a secondary collector, not the identity rule. |
| **HWND ownership / visible window** | `WindowDataSource2` reads HWND, PID, owner PID, visibility, title/class, band; Taskmgr's native anchor model uses nearest visible-window ancestor. | Pair precision 99.66%, recall 93.86%; WindowsTerminal 13→5, WebStorm 11→6, Task 7→2, dopus 3→3. | **Partial input, not sufficient.** A window is part of identity evidence, but the data layer adds/removes groups the window model cannot produce. |
| **Window AppUserModelID** | Data layer imports `SHGetPropertyStoreForWindow` and `ParseApplicationUserModelId`; Taskmgr's WindowMonitor calls `SHGetPropertyStoreForWindow`. | Three explicit window IDs in the capture; PID 47236 owns two; Chrome label appears in three distinct groups (54/12/9); the 54-member multi-ID anchor is excluded from comparison. | **Plausible input, not proven key.** No artifact joins a UIA group ID to an AUMID. |
| **Package family / State Repository identity** | `UpdateAggregationPackageId` stores package identity at `+0x538`; `_CreateAggregatorForRootProcess` copies `+0x538` to aggregator `+0xA7`; `StateRepositoryDataSource` parses AUMID and queries the state repository; Taskmgr imports `GetPackageFamilyName`/`GetPackageFullName`/`AppXGetPackageSid`. | 19 stable packaged processes, 2 families, 137/137 same-family pairs co-grouped; ChatGPT group contains 17 packaged and unpackaged members. | **Strong for packaged roots, not complete.** Package is preferred metadata/identity; cannot explain the unpackaged majority or cross-package groups. |
| **Session / user** | Taskmgr imports WTS/WinStation; the data layer targeted scan found **zero** WTS imports. All 18 anchors are session 1. | No cross-session capture. | **OPEN / no evidence for grouping use.** |
| **Executable path / image name** | `ResolveImageName`, `ResolveImagePath`, `ImagePathDataSource`, `pwahelper.exe` special case, Edge executable flag updates. | Mixed executables in one group; same executable in multiple groups; `cef_server.exe` split from `webstorm64.exe`. | **Rejected as root key; used for naming/icons/special cases.** |
| **Data-layer snapshot child tree** | `UpdateProcessAggregationFromSnapshotData` → root/child passes; `InsertChildNodesInDUIView_2` recursively walks snapshot child entries; `_AddProcessTreeToAggregator` then walks NT children. | The observed grouping is exactly a process-tree partition with nested roots; explains wide parent sets and same-parent splits. | **CONFIRMED mechanism; root-assignment predicate OPEN.** |

### 4.1 The concrete rule (Taskmgr side)

> A process appears under group **R** iff **R** is the data-layer root assigned to that process's application identity, and the process is reachable from R's process tree without crossing another root-eligible process. The presentation group is the connected component of the NT process tree rooted at R after cutting at nested roots.

This is a concrete, testable rule. The unresolved part is the **root assignment**: which process the data layer marks as the app root. Candidate rules, in order of evidence:

1. **Window/app identity rule** — the root is the process owning the primary visible window for a window AppUserModelID/shell app identity. Supported by `WindowDataSource2`, `SHGetPropertyStoreForWindow`, `ParseApplicationUserModelId`, and the fact that all observed group labels are app/window names.
2. **Package/StateRepository rule** — the root is the process whose package/State Repository application identity is the group; packaged apps attach their children. Supported by `StateRepositoryDataSource`, `UpdateAggregationPackageId`, 137/137 packaged pairs; weakened by unpackaged groups.
3. **Window-subgroup rule** — the root is determined by `DetermineProcessSubgroup`'s window band/owner classification (e.g., normal app vs background vs shell). Supported by the band/owner code; the enum values are not decoded.
4. **Process-class rule** — the data layer marks specific processes as roots by executable/class (e.g., `pwahelper.exe`, Edge, browser_broker), with everything else assigned by tree. Supported by special-case code; cannot explain the general app groups alone.

The evidence does not yet distinguish 1–3. That is the precise unresolved candidate set.

---

## 5. Corrections to the earlier grouping-rule v1

| Earlier claim | Correction | Evidence |
|---|---|---|
| `_ShouldAggregate` decides whether a process participates in an aggregator. | It is called **only** by `_ShouldRenderAsParentRow`; it is a rendering/parent-row predicate over an aggregator (`0x460` category bits + child list). | Caller list `0x14004A470`; `0x140046E00`. |
| `_IsAggregatableAsRoot` is an independent root-capability predicate. | It is called **only** by `_IsAggregatableAsChild`, and it checks whether `+0x540` is already in the root registry. It is a "is this node already a root member" check used to stop tree recursion. | Caller list `0x140078FE0`; `0x1400F3CB4`; registry at `DAT_1404ef238`. |
| Root eligibility is a domain flag (`0x40000000`) meaning app-capable. | The bit is ORed in `view.cpp` `FUN_14003FAA0` (DUI `ShiftChild`/clipped-child path) and `WdcDataMonitor::ListUpdate`; its exact domain meaning is tentative. It may mean "row is present/applicable in the current list". | `0x14003FD87`, `0x140067840`; decompiled `14003faa0`. |
| Child membership comes from the root's snapshot child list directly. | The snapshot child list is recursively walked, then **the NT process tree is recursively added** and cut at nested roots. This is why groups contain many parent PIDs. | `0x1400ED7D0` recursion; `0x1400F0884` recursion over `+0x520`. |
| Taskmgr computes the app identity itself. | The identity is supplied by `TaskManagerDataLayer.TaskManagerRuntime` (TaskManagerDataLayer.dll); Taskmgr only reconciles roots, pulls trees, and renders. | `Taskmgr!FUN_140091bd8`; `UpdateProcessAggregationFromSnapshotData`; data-layer RTTI/source strings. |

---

## 6. Unresolved questions

1. **Data-layer root key.** Exact predicate inside `AggregatorDataMonitor`/data sources that marks a process root. Candidate set in §4.1; requires decompilation inside `TaskManagerDataLayer.dll` of the aggregator entry construction path (not the reconcile helpers).
2. **Aggregator identity pair.** The data layer compares a 32-bit ID and a 64-bit value (`FUN_180019504` / `FUN_18001EB5C`). The 32-bit ID is strongly inferred PID; the 64-bit value is tentatively creation time or a data-layer app key.
3. **Meaning of `0x3c` bit `0x40000000`.** DUI/list applicability vs domain eligibility. It is set in `view.cpp` and `ListUpdate`, which suggests presentation state, but root pass depends on it.
4. **Meaning of `0x460` bit `0x80000000`.** Strongly inferred "already child/aggregated"; the setter was not isolated.
5. **Session filtering.** No cross-session capture; data layer has no WTS imports, Taskmgr does (Users page). Whether the data layer filters by session is unknown.
6. **AUMID vs State Repository priority.** `WindowDataSource2` reads window property-store AUMID; `StateRepositoryDataSource` parses AUMID and queries the state repository. Which one assigns the root is not decoded.
7. **Repeated labels.** Multiple roots with the same name vs stale/duplicate roots; the code supports multiple roots, but the exact reason for identical labels is not proven.
8. **Cross-build stability.** All claims are for 10.0.22621.6133 / 23H2. 24H2/25H2 may differ.
9. **Presentation flags.** `0x44000000` child-row condition and `0x558` aggregator pointer are confirmed; the full DUI flag map is not.

---

## 7. Reproduction and safety

Taskmgr copy:

```powershell
& "W:\Toolchains\Ghidra\12.1.4\support\analyzeHeadless.bat" `
  "W:\Temp\taskmgr-re\c\ghidra" TaskmgrCpuParity -process Taskmgr.exe -noanalysis `
  -scriptPath "W:\Temp\taskmgr-re\c\ghidra" `
  -postScript DecompileTargets.java "W:\Temp\taskmgr-re\c\decompiled"
```

Data-layer copy (fresh project, original files untouched):

```powershell
& "W:\Toolchains\Ghidra\12.1.4\support\analyzeHeadless.bat" `
  "W:\Temp\taskmgr-re\c\ghidra-datalayer" TaskManagerDataLayer `
  -import "C:\Windows\System32\TaskManagerDataLayer.dll"

& "W:\Toolchains\Ghidra\12.1.4\support\analyzeHeadless.bat" `
  "W:\Temp\taskmgr-re\c\ghidra-datalayer" TaskManagerDataLayer `
  -process TaskManagerDataLayer.dll -noanalysis `
  -scriptPath "W:\Temp\taskmgr-re\c\ghidra" `
  -postScript DecompileDataLayer.java "W:\Temp\taskmgr-re\c\decompiled-datalayer"
```

UIA cross-check:

```powershell
node "W:\Temp\taskmgr-re\c\analyze-grouping.mjs" > "W:\Temp\taskmgr-re\c\analysis.json"
```

No Taskmgr launch or manipulation, no process/service/registry mutation, no `src/**` or `src-tauri/**` edit. The original Ghidra project `W:\Temp\taskmgr-ghidra` was not modified; both analyses used copies.

---

## Appendix A — key offsets and fields

| Field | Meaning | Confidence |
|---|---|---|
| process `+0x3c` | DUI/list flags: `0x40000000` root-pass requirement; `0x100000` root marker; `0x44000000` child-row render condition; `0x10000000` list/update flag | CONFIRMED reads/writes; semantic labels TENTATIVE |
| process `+0x45c` | byte/int status; initialized 1 by `CreateEntry`, set 0 by `_SetPropertiesForProcess` for critical/system cases | STRONGLY INFERRED |
| process `+0x460` | category/eligibility flags: `0x300000` category bits, `0x80000000` child/already-aggregated marker, `0x40000000` aggregator flag set in `UpdateApplicationSpecificDetails` | STRONGLY INFERRED |
| process `+0x520` | child-process list node (recursion in `_AddProcessTreeToAggregator`) | STRONGLY INFERRED |
| process `+0x530` | aggregator membership state: 0 none, 1 standalone, 2 root, 3 child (tentative) | STRONGLY INFERRED |
| process `+0x538` | package/app identity string used for root metadata | CONFIRMED reads; exact string source OPEN |
| process `+0x540` | aggregator pointer | CONFIRMED |
| process `+0x548`/`+0x550` | aggregator child-list head/tail | CONFIRMED |
| process `+0x558` | alternate aggregator link used for child-row rendering | CONFIRMED |
| aggregator `+0x460` | category bits/child list used by `_ShouldAggregate` | CONFIRMED |
| aggregator `+0xA7` | package identity copied from process `+0x538` | CONFIRMED |

## Appendix B — evidence files

- `W:/Temp/taskmgr-re/c/decompiled/` — Taskmgr target functions (named after symbol application).
- `W:/Temp/taskmgr-re/c/decompiled-datalayer/` — TaskManagerDataLayer.dll target functions.
- `W:/Temp/taskmgr-re/c/targeted-symbols.tsv` — Taskmgr imports/strings.
- `W:/Temp/taskmgr-re/c/datalayer-symbols.tsv` — data-layer imports.
- `W:/Temp/taskmgr-re/c/datalayer-strings.txt` — data-layer RTTI/class/source strings.
- `W:/Temp/taskmgr-re/c/analysis.json` — UIA join/derived counts.
