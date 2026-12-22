# Lane C — Taskmgr process identity, application grouping, classification and management-feature recovery (v1)

**Date:** 2026-11-11
**Lane:** C (process identity, grouping, classification, UIA and management semantics)
**Repository:** `C:\Users\slooshied\WebstormProjects\task` (unborn `main`; no commits or staging)
**Windows evidence:** Windows 11 23H2 build 22631, Taskmgr.exe FileVersion `10.0.22621.6133`
**Write scope used:** `docs/research/taskmgr-re/lanes/c/**`, `W:\Temp\taskmgr-re\c/**`. No `src/**` or `src-tauri/**` edit. No Taskmgr launch, no process/service/registry mutation, no destructive action.

This report recovers what the **existing evidence actually proves**. It deliberately does not upgrade Task's candidate grouping model into "Task Manager parity".

> **Follow-up (2026-11-11):** `GROUPING-RULE.md` recovers the actual mechanism. Taskmgr activates `TaskManagerDataLayer.TaskManagerRuntime` (signed `TaskManagerDataLayer.dll`) and partitions the NT process tree at data-layer-defined roots. The root identity key lives in the data layer, not in `Taskmgr.exe`; the "exact root key" open item below is narrowed accordingly. This earlier report remains the UIA/artifact evidence record.

### Status vocabulary

| Tag | Meaning in this document |
|---|---|
| **OBSERVED** | Directly present in a saved artifact, a qualified acquisition, a binary import/string/symbol, or a passing source-level test. |
| **INFERRED** | A reasoned interpretation that goes beyond the saved fields. Stated with its basis and limits. |
| **OPEN** | Not decided by available evidence. Written as a question with the evidence that would settle it. |
| **CONFLICT** | A historical statement contradicts a current product decision, current source, or another saved artifact. |

---

## 1. Evidence base

### 1.1 The three-snapshot grouping capture (primary)

All UIA fields below come from one qualified capture. `audit-taskmgr-process-uia.ps1` pins exactly one `Taskmgr.exe` (PID **10944**, birth `134373389515997111`), temporarily restores a minimized window only with `-TemporarilyRestore`, navigates to Processes through `SelectionItemPattern.Select()`, and restores the original tab and minimized state in `finally`.

| Source | Artifact | Observed (UTC) | Governing numbers | Validity |
|---|---|---|---:|---|
| Native before | `artifacts/taskmgr-native-before-20261031.json` | 2026-11-01 04:07:41 | roster 688; 30 visible top-level windows; 18 identity-verified anchors; 248 candidate members | Two-roster FILETIME pinning; DWM fail-closed; 0 unverified owners |
| Microsoft UIA | `artifacts/taskmgr-process-hierarchy-20261031.json` | 2026-11-01 04:07:51 | 859 raw TreeItems; **681 PID rows**; 46 unparseable `Process:` rows; 132 other TreeItems; 682 stable Win32 PIDs; 678 matched; `durationMs` 11,237 | `originalTabRestored=true`, `minimizationRestored=true`, `concurrentUserNavigationDetected=false`, `initialMinimized=true` |
| Native after | `artifacts/taskmgr-native-after-20261031.json` | 2026-11-01 04:07:53 | 246 candidate members; 18 anchors | Same identity rules |
| Independent comparison | `artifacts/taskmgr-native-group-comparison-20261031.json` | — | 187 comparable stable PIDs; 17 native candidate families; 30 UIA presentation groups; precision 0.996566, recall 0.938561 | `passed:true`, `completeUiHierarchy:false`, 2 unavailable UIA parents |

Total bracket: **11.764 s** before-to-after; UIA observation **9.931 s** after native-before. Both native snapshots validate independently; the comparison requires exact PID + 64-bit FILETIME in every source and a `<120 s` bracket.

UIA PID identity is **not** a Windows contract. The acquisition records `uiPidSource`:
`Undocumented Taskmgr TreeItem AutomationId suffix; candidate only; no creation identity in UIA row`.
PID rows are candidates; the stable-Win32 two-sample intersection is what qualifies them. Missing stable PIDs in this capture: **3820, 20852, 33920**; UIA-only candidate PIDs: **96624, 103712, 105340**.

### 1.2 The package capture (separate)

| Source | Artifact | Observed (UTC) | Numbers |
|---|---|---|---:|
| Native before | `artifacts/taskmgr-package-before-20261031.json` | 2026-11-01 04:52:57 | 307 candidates; 19 packaged; 283 unpackaged; 5 unavailable; package stage 6.37 ms |
| Microsoft UIA | `artifacts/taskmgr-package-uia-20261031.json` | 2026-11-01 04:53:16 | 900 raw TreeItems; 717 PID rows; 45 unparseable; 695 stable; 693 matched |
| Native after | `artifacts/taskmgr-package-after-20261031.json` | (bracketed) | 283 candidates |
| Comparison | `artifacts/taskmgr-package-comparison-20261031.json` | — | 19 stable packaged; 2 package families; 137/137 coassigned pairs; precision = recall = 1.0 |

This is a **different live capture** from §1.1 (different candidate counts and a 717-row UIA read). It is not three more views of the same instant. `completeUiHierarchy:false` applies here too.

### 1.3 Task-side source/evidence

Current source (read only): `src-tauri/src/process_*.rs`, `src-tauri/src/lib.rs`, `src/components/process-inspector-tabs.tsx`, `tests/process-*.test.mjs`.
Focused source-level tests run read-only for this report: `process-wait-chain`, `process-dump-controls`, `process-cpu-sets`, `process-efficiency-mode-lane-a` — **21 tests, 21 passed, 0 failed**. These are source/contract tests, not an installed-release certificate.

### 1.4 Binary evidence (targeted, copied project)

The original Ghidra project `W:\Temp\taskmgr-ghidra\TaskmgrCpuParity` was **not modified**. It was copied to `W:\Temp\taskmgr-re\c\ghidra\` and analyzed there with `-noanalysis` and two targeted scripts:

- `TargetedSymbolAudit.java` → `W:\Temp\taskmgr-re\c\targeted-symbols.tsv` (1,175 external symbols; 11 feature groups; 93,451 defined strings scanned).
- `DecompileTargets.java` → `W:\Temp\taskmgr-re\c\decompiled\` (8 allowlisted functions; later 4 more).

Public PDB symbols were supplied by the PDB-recovery peer workstream: `W:\Temp\taskmgr-re\symbols\Taskmgr.pdb` (19,738,624 bytes, SHA-256 `E9A224FE89E173BD35A4BA438736EE4C1EDD2349384C3E253672E843409EC8A7`), plus `Wdc-symbols.tsv` and `ProcessMonitor-symbols.tsv`. PDB names are used as **navigation evidence**; only the allowlisted functions were decompiled.

Binary claims are for **this exact build** (`10.0.22621.6133`). Import presence is not proof of use on every path; import absence from the matched subset is not proof of absence unless the targeted scan covered the name family.

---

## 2. Observed UIA grouping structure

These are properties of the saved hierarchy artifact, not an interpretation of Task Manager's design.

| # | Observation | Artifact evidence |
|---|---|---|
| G1 | The Processes tree has exactly **two levels**: a PID row is either top-level or the direct child of one opaque TreeItem. No row had more than one TreeItem ancestor. | `hierarchyRows[*].treeAncestorCount` histogram `{0: 332, 1: 349}` |
| G2 | **No process row has a PID-bearing TreeItem ancestor.** Group headers are not process rows and do not expose a PID. | `hierarchyRows[*].ancestorCandidatePids` all `[]`; `rowsWithUiParentPid = 0` |
| G3 | **681** PID-bearing rows: **349** nested under **42** distinct opaque group TreeItems, **332** top-level (330 with a `ControlType.DataGrid` parent, 2 with an unavailable parent lookup). | `hierarchyRows`; `parentKind` histogram `{TreeItem: 349, DataGrid: 330, null: 2}` |
| G4 | The capture contains **46** `Process:`-named TreeItems whose AutomationId does not parse as a PID. **42** of those opaque IDs are used as the nearest parent of at least one row; the other 4 are not parents of any captured row. | `processRowsWithPid=681`; `unparseableProcessRows=46`; 42 distinct `nearestTreeParentAutomationId`; identity `681+46+132=859` raw TreeItems |
| G5 | Group headers are presentation containers: their AutomationId suffix is 20 digits (`18446744069414602171`), while row PIDs are 1–10 decimal digits. | `nearestTreeParentAutomationId` values vs `Get-TreeRowPid` regex `^[0-9]+:([0-9]{1,10})$` |
| G6 | **374 memberships** are observed: 332 top-level rows + 42 non-empty group headers. Group-size histogram: 334 singletons (top-level + empty-ish), then 9×2, 1×3, 5×4, 6×5, 7×6, 2×7, 1×8, 3×9, 1×11, 1×12, 1×15, and 1 each of 46, 47, 54. | `analysis.json` `uiCensus.groupSizeHistogram` derived from `hierarchyRows` |
| G7 | The **same display label appears in multiple distinct groups**: Google Chrome ×3 (54/12/9 members), WebView2 Manager ×3, Node.js JavaScript Runtime ×2, NVIDIA Container ×2, OpenFork ×2, Windows Subsystem for Linux ×2. A label is not a group key. | 42 group IDs, 34 distinct labels; duplicate-label grouping in `analysis.json` |
| G8 | **No Apps / Background processes / Windows processes category hint was captured** for any row. | `hierarchyRows[*].categoryHint` all `null`; `categoryHints = {}` |
| G9 | **All 349 nested rows are `offscreen`**; 311/332 top-level rows are offscreen. UIA virtualizes the tree; membership is still explicit, but the captured rows were not all painted at capture time. | `processRows[*].offscreen` joined by PID |
| G10 | Group labels are not limited to executable/process names. They include document/window-title-shaped strings: `Process: README.md - MarkText`, `Process: art - Discord`, `Process: Containers - Docker Desktop`, `Process: T3 Code (Nightly)`. | `hierarchyRows[pid=87756].nearestTreeParentLabel`; label census |
| G11 | All 18 native anchors are in **Windows session 1**. No cross-session anchor exists in this capture. | `anchors[*].sessionId` unique set `{1}` |

**G4 is the count that matters for "presentation-only":** 46 `Process:`-named UI nodes are not process rows, 42 are actually used as parents, and 4 remain unattributed. The safe statement is "42 non-empty presentation groups were observed; 4 additional opaque `Process:` nodes cannot be classified from this artifact." It is not safe to say "Task Manager has exactly 42 application groups".

---

## 3. Rule-by-rule assessment

| Candidate rule | What the artifact directly shows | Verdict |
|---|---|---|
| Visible HWND ownership (Task's nearest identity-verified visible-window ancestor) | 17 native candidate families; 187 comparable PIDs; pair precision 99.66%, recall 93.86%; **152** native pairs split by UIA; **8** UIA pairs span different native owners | **Partially supported, not sufficient.** Strong approximation, not the rule. |
| Taskmgr's own visible-window predicate | Binary imports `EnumWindows` (2 refs), `IsWindowVisible` (8), `GetWindowThreadProcessId` (10), `GetWindowTextW` (5), `GetAncestor` (2), `GetWindowLongW` (11); PDB has `WdcWindowMonitor` | **OBSERVED binary surface, predicate OPEN.** Import presence does not reconstruct the predicate. |
| AppUserModelID (window `System.AppUserModel.ID`) | Native property store read succeeded on 4 windows; 3 explicit IDs (`Chrome`, `Chrome.DevToolsApp`, `Chrome.openwrtchromeprofile.Default`); PID 47236 owns two distinct IDs; Taskmgr imports `SHGetPropertyStoreForWindow` (called from `WdcWindowMonitor::DetermineDllhostProcessNameFromWindow`, `WdcWindowMonitor::EnumerateWindowTabs`), `ParseApplicationUserModelId`, `PropVariantToStringAlloc` | **PLAUSIBLE INPUT, not established as membership key.** No artifact joins a UIA group ID to an AUMID. |
| Package identity | 2 stable package families; 17 `OpenAI.Codex` + 2 `Microsoft.WindowsTerminal` processes; every packaged member co-grouped; **137/137** same-family pairs coassigned | **Consistent, underdetermined.** Only 19/307 candidates were packaged; the ChatGPT group also contains unpackaged processes. |
| Parent PID | **111 of 187** comparable members do not have their anchor as immediate parent; OpenFork group spans **19** parent PIDs; ChatGPT **17**; same parent splits across groups (WindowsTerminal, webstorm64) | **Rejected as a sole rule.** Contains real signal (deep descendants are often inherited) but cannot explain membership. |
| Windows session / user | All anchors session 1; Taskmgr imports `WTSEnumerateSessionsW`, `WTSQuerySessionInformationW`, `WTSDisconnectSession`, `WTSLogoffSession`, `WinStationGetProcessSid`; no cross-session capture | **OPEN.** Session filtering is plausible; untested. |
| Child coassignment | 349/681 rows are nested; deep descendants (node → pnpm → cmd → cargo/rustup) co-group; direct children can be top-level | **Partial inheritance at most.** Not a deterministic child-follows-parent rule. |
| Executable image name | ChatGPT group contains `ChatGPT.exe`, `node.exe`, `cmd.exe`, `conhost.exe`, `node_repl.exe`, `codex*.exe`; OpenFork group contains PowerShell/cmd/bash/wsl/conhost/cloudflared; webstorm's CEF children form a differently named group | **Rejected as a sole rule.** |
| Presentation-only membership | Group headers are not processes (G2/G4); the same label repeats; a process with its own visible window can sit inside another app's group | **CONFIRMED.** Presentation grouping is not process identity. |

### 3.1 What the grouping is *not*

- It is not a projection of NT parent PID. The same-parent/different-group and different-parent/same-group cases below are direct counterexamples.
- It is not a projection of one executable name. Mixed executables share groups; one executable can span groups (Chrome labels ×3; webstorm's `cef_server.exe` separated from `webstorm64.exe`).
- It is not a projection of one visible-window owner. One native family splits into up to six groups; one UIA group merges two native owners.
- It is not a unique label/AUMID partition. Identical labels occur in distinct group IDs.
- It is not proof of the Apps / Background processes / Windows processes sections. Those labels were not exposed by this UIA provider configuration.

### 3.2 Strongest positive statement supported by the data

Task's **nearest identity-verified visible-window ancestor** model is a high-agreement *approximation* of Taskmgr presentation coassignment on the stable subset (99.66% pair precision, 93.86% recall). It is not Taskmgr's rule, and the residual disagreements are structured, not random: terminal/IDE/electron families split too broadly; Task's own `task.exe` and its WebView2 children separate where Taskmgr groups them differently.

### 3.3 Cross-check against the recovered code-backed grouping rule v1

The coordinator's `grouping-rule-v1.md` (currently at the workspace path `C:\Users\slooshied\WebstormProjects\docs\research\taskmgr-re\subsystems\grouping-rule-v1.md`, outside this checkout; **not runtime-verified**) reconstructs an applications-monitor aggregator from the same build:

- `WdcApplicationsMonitor::UpdateProcessAggregationFromSnapshotData` (`0x1400EF88C`) runs `RemoveExpiredRootAggregators` → `AddOrUpdateRootAggregators` → `AddOrUpdateChildAggregators`.
- `_ShouldAggregate` (`0x14004A470`), `_IsAggregatableAsRoot` (`0x140078FE0`) and `_IsAggregatableAsChild` (`0x1400F3CB4`) partition root/child eligibility by process status flags, a root-capable byte and a registry key, **not** by NT parent PID.
- `UpdateAggregationPackageId` (`0x140017020`) prefers a resolved package/AUMID identity and falls back to an image/identity string; `browser_broker.exe` is explicitly special-cased.
- Membership is a linked list on the aggregator; expiry removes roots whose process is gone or no longer root-eligible.

Check against the UIA evidence in this report:

| Rule-v1 element | UIA check | Result |
|---|---|---|
| Root/child aggregator reconciliation, not a PID tree | 111/187 indirect members; same-parent splits (C2/C3); cross-parent groups (C4/C5); cross-owner merge (C6) | **Consistent.** UIA cannot see the aggregator, but the observed non-tree membership is what this model produces. |
| Root eligibility is flag/key-based, not "has a visible window" | `task.exe` 70824 owns a visible window yet sits inside the Node.js group; its WebView2 children form a separate group (C1) | **Consistent and explanatory.** A Task visible window is not sufficient to make the process a root. |
| Child assignment uses a root's snapshot child list, not NT parent PID | WindowsTerminal 13→5 with direct child `cmd.exe` 57940 top-level; OpenFork 47 across 19 parents | **Consistent.** The child-list key is not NT parent PID. |
| Package/AUMID identity preferred, image fallback | 19 packaged/2 families 137/137; ChatGPT group mixes 17 packaged with unpackaged processes; labels include app/image names | **Consistent.** Package is a strong root-identity signal, not a complete partition. |
| Multiple root aggregators may share a label | Chrome ×3 (54/12/9), WebView2 Manager ×3, Node.js ×2 | **Consistent**; favors multiple roots over one AUMID/label group. |
| Category/eligibility bits `0x300000` | Categories absent from UIA; `conhost.exe` 57940 is top-level despite having child `pnpm.exe` 75716 | **Unverifiable.** Top-level display does not mean `_ShouldAggregate` returned false. |
| `browser_broker.exe` special case | `msedgewebview2.exe` consistently forms WebView2 Manager groups; `svchost.exe`/`ntoskrnl.exe` special-cased in `ResolveImageName` | **Analogous executable-specific policy observed**; `browser_broker.exe` itself is not in this sample. |

**Net:** every §4 counterexample is compatible with rule v1, and the rule supplies a mechanism for C1/C6 that Task's visible-window model lacks. The rule does **not** identify the snapshot root key or child-list key, so it is not yet an implementable algorithm, and it has no runtime transition test.

---

## 4. PID-only counterexamples

Each case is inside the independently qualified 187-process comparable set or the full 681-row hierarchy. Field paths are authoritative; the artifacts are compact JSON, so fields and PID selectors are cited rather than line numbers. In each table the **fields are observed**; the "why PID fails" paragraph is an interpretation of those fields.

### C1 — `task.exe` (Task's own process) is inside the Node.js group, its WebView2 children are not

| Fact | Evidence |
|---|---|
| `task.exe` PID **70824** has `nearestTreeParentLabel="Process: Node.js JavaScript Runtime"`, one TreeItem ancestor, opaque group `2147483650:18446744069414602151` | `taskmgr-process-hierarchy-20261031.json` `hierarchyRows[pid=70824]` |
| Its six WebView2 processes (**97920, 106000, 106068, 109116, 110136, 113532**) are all in `Process: WebView2 Manager` (`…:18446744069414602182`) | `hierarchyRows[pid in 97920..113532]`; `analysis.json` `focusFamilies[anchorPid=70824]` |
| Native membership makes **70824** its own anchor; its parent is **106928** (cargo.exe) | `taskmgr-native-before-20261031.json` `candidateMembers[pid=70824]` (`anchorPid=70824`, `parentPid=106928`) |
| The parent chain is `106928 cargo.exe ← 107996 rustup.exe ← 76624 node.exe`; all three are in the Node.js group | `candidateMembers` for those PIDs; `hierarchyRows` labels |
| Task's own visible-window anchor family is therefore split **7 → 2 groups** (1 + 6), 6 native pairs separated | `taskmgr-native-group-comparison-20261031.json` `summary.largestNativeGroupsSplitByUi[anchorProcessName="task.exe"]` |

**Why PID fails:** a parent/child walk from 70824 would place `task.exe` with cargo/rustup/node (it is in the Node.js group by observation), but would also place the six WebView2 children with it. Taskmgr separates the WebView2 children into their own group. Neither the parent chain nor the visible-window anchor family produces the observed two groups.

### C2 — same immediate parent, different presentation groups (Windows Terminal)

| Fact | Evidence |
|---|---|
| Anchor **46536** (`WindowsTerminal.exe`) has 13 comparable members across **5** UIA groups: Node.js (8), Terminal (2), and three standalone rows | `analysis.json` `focusFamilies[anchorPid=46536]` |
| `OpenConsole.exe` PID **26088**, parent **46536**, is in `Process: Terminal` | `candidateMembers[pid=26088]` (`parentPid=46536`); `hierarchyRows[pid=26088]` |
| `cmd.exe` PID **57940**, also parent **46536**, is **top-level** (`treeAncestorCount=0`, `parentKind="ControlType.DataGrid"`) | `candidateMembers[pid=57940]`; `hierarchyRows[pid=57940]` |
| `cmd.exe` PID 67892 and `pnpm.exe` 75716 (descendants of 57940) are also top-level | `hierarchyRows[pid=67892,75716]` |
| The group comparison reports 13 members → 5 groups, 49 native pairs split | `taskmgr-native-group-comparison-20261031.json` `largestNativeGroupsSplitByUi[anchorPid=46536]` |

**Why PID fails:** two children of the same PID 46536 land in different groups; a third branch of the same tree is top-level. Immediate parent PID has no deterministic mapping to the presentation group.

### C3 — same immediate parent, different groups (WebStorm / CEF)

| Fact | Evidence |
|---|---|
| Anchor **82348** (`webstorm64.exe`) has 11 members across **6** groups (one 6-member CEF group + 5 standalone rows) | `analysis.json` `focusFamilies[anchorPid=82348]` |
| `cef_server.exe` **87656**, parent **82348**, is in `Process: Server with Chromium Embedded Framework` | `candidateMembers[pid=87656]` (`parentPid=82348`); `hierarchyRows[pid=87656]` |
| `node.exe` **63328** and `fsnotifier.exe` **85004**, both parent **82348**, are top-level | `candidateMembers`; `hierarchyRows` (`treeAncestorCount=0`) |
| `webstorm64.exe` itself (82348) is top-level, not a group header | `hierarchyRows[pid=82348]` (`parentKind="ControlType.DataGrid"`) |

**Why PID fails:** three children of 82348 are in three different presentation states (nested CEF group, top-level node, top-level fsnotifier), and the visible-window owner itself is top-level. A PID subtree model cannot choose between them.

### C4 — one group spans 19 different parent PIDs (OpenFork)

| Fact | Evidence |
|---|---|
| 47 comparable processes in `Process: OpenFork` (`…:18446744069414602171`) | `hierarchyRows`; `analysis.json` `sameUiDifferentParent[0]` |
| Those 47 have **19 distinct `parentPid` values** (18744, 86700, 92892, 26920, 6884, 91460, 56484, 6908, 75220, 102116, 81296, 14768, …) | `before.candidateMembers` joined by PID; `analysis.json` `sameUiDifferentParent[0].parents` |
| Members include `powershell.exe`, `cmd.exe`, `bash.exe`, `wsl.exe`, `wslhost.exe`, `conhost.exe`, `tunnel-client.exe`, `cloudflared.exe`, `bun.exe`, `OpenFork Dev.exe` | `candidateMembers[*].processName` |
| One native-family member (**109308**, `conhost.exe`, parent **33920**) is top-level; PID 33920 is absent from the UIA rows | `hierarchyRows[pid=109308]`; `missingEligibleStablePids` contains 33920 |

**Why PID fails:** 47 members do not share a parent chain; the closest common structure is an application identity, not a PID. Conversely, one member of the same native family is excluded from the group, so "same ancestor" alone is also insufficient.

### C5 — one group spans 17 parent PIDs across mixed executables (ChatGPT)

| Fact | Evidence |
|---|---|
| 45 comparable members in `Process: ChatGPT`; the full hierarchy group has 46 PID rows | `analysis.json` `sameUiDifferentParent[1]`; `hierarchyRows` label census |
| 17 distinct parent PIDs, including 6668, 57900, 65864, 103764, 1152, 68584, 90096, 11460, 37236, 104444, 67520, 87664 | `before.candidateMembers`; `analysis.json` |
| Members include `ChatGPT.exe`, `node.exe`, `node_repl.exe`, `cmd.exe`, `conhost.exe`, `codex*.exe`, `pwsh.exe`, `esbuild.exe` | `candidateMembers[*].processName` |
| Only 17 of the group's members are Windows-packaged `OpenAI.Codex_2p2nqsd0c76g0`; the group is not package-only | `taskmgr-package-comparison-20261031.json` `packageGroups[0]` (`processCount=17`); `taskmgr-package-before` packaged rows |

**Why PID fails:** the group crosses many independent process trees and executable names. Package identity explains a subset (17), not the whole group.

### C6 — one UIA group merges two visible-window owner families

| Fact | Evidence |
|---|---|
| `Process: Node.js JavaScript Runtime` group `…:18446744069414602151` has **9** comparable members and **2** native candidate owners: `WindowsTerminal.exe` (46536) and `task.exe` (70824) | `analysis.json` `uiGroupsMultiOwner[0]` |
| 8 pairs are coassigned in UIA but belong to different native owners | `taskmgr-native-group-comparison-20261031.json` `largestUiGroupsSpanningNativeOwners[0].uiPairsAcrossDifferentNativeOwners=8` |
| Members are `node.exe`, `pnpm.exe`, `cmd.exe`, `cargo.exe`, `rustup.exe`, `task.exe` with eight distinct parent PIDs | `analysis.json` `sameUiDifferentParent[2]` |

**Why PID fails / why owner fails:** one presentation group merges two different visible-window owner families. A one-PID/one-owner partition cannot represent it. This is also the reverse of C1: Task's own process is pulled into a Node.js group while its WebView2 children form another group.

### C7 — identical label, three distinct groups (Google Chrome)

| Fact | Evidence |
|---|---|
| Label `Process: Google Chrome` occurs **75** times across **3** distinct group AutomationIds (`…147`, `…153`, `…163`), with sizes 9, 54 and 12 | `hierarchyRows`; `analysis.json` `uiCensus.largestGroups` and duplicate-label census |
| The 12-member group is the comparable `chrome.exe` anchor **3424** family; the 54-member anchor **47236** is excluded from comparison because it has two distinct explicit window AppUserModelIDs | `native-before` `anchors[pid=47236].hasDistinctWindowAppIds=true`; comparison `excluded.multipleWindowIdentities=54` |

**Why a label/AUMID-key fails:** the same human-readable label and the same executable produce multiple distinct presentation groups. Group identity is not the label, and one PID can own multiple window identities.

---

## 5. Observed vs inferred vs open

### 5.1 Observed (safe to depend on)

1. UIA exposes a two-level Processes tree: PID rows and opaque presentation group headers.
2. No UIA process row has a PID-bearing ancestor; group headers are not processes.
3. 681 candidate PID rows, 678 matched to the stable roster, 3 missing, 3 UIA-only in the grouping capture; 349 nested under 42 non-empty opaque groups; 332 top-level; 2 unavailable parents.
4. 46 `Process:`-named opaque TreeItems exist; 42 are used as parents; 4 are unattributed.
5. Labels repeat across distinct groups (Chrome ×3, WebView2 Manager ×3, Node.js ×2, NVIDIA Container ×2, OpenFork ×2, WSL ×2).
6. Categories Apps/Background processes/Windows processes were not exposed; `categoryHint` is null everywhere.
7. The native comparables show 111/187 members whose immediate parent is not their anchor; 152 native pairs split by UIA; 8 UIA pairs across different native owners.
8. Windows Terminal 13 members → 5 groups; WebStorm 11 → 6; Task 7 → 2; Directory Opus 3 → 3; explorer 8 → 2.
9. OpenFork group spans 19 parent PIDs; ChatGPT 45 spans 17 parent PIDs.
10. Package evidence: 19 stable packaged processes, 2 families, 137/137 same-family pairs co-grouped; the ChatGPT group also contains unpackaged processes.
11. Explicit window AUMIDs exist: 3 IDs on 4 windows; PID 47236 owns 2 IDs; the 54-member Chrome family is excluded from comparison for that reason.
12. All 18 anchors are session 1; no cross-session evidence.
13. All 349 nested rows were `offscreen` at capture; virtualized-but-present membership is real.
14. Taskmgr binary imports and strings establish presence of: window enumeration/visibility/PID mapping, window property-store AUMID retrieval, package identity APIs, session/WTS APIs, priority/affinity/QoS APIs, WCT, MiniDump, service control, startup-approved registry and startup-impact helpers, Efficiency Mode strings and a deny list.
15. Task source currently implements guarded Efficiency Mode (composite), EcoQoS, priority, single-group affinity, CPU Sets (group-aware read; mutation fail-closed above one group), wait chain, MiniDumpNormal, exact-identity termination, startup inventory/mutations (Startup workspace), and SCM inventory/state changes (Services workspace). Process-level actions are mounted in the single Processes inspector.

### 5.2 Inferred (useful, not certified)

1. Taskmgr's grouping is a **root/child aggregator reconciliation over a process/window/package snapshot**, with root eligibility from process status/category flags and a registry key, package/AUMID identity preferred, image fallback, and membership stored as an aggregator child list. Basis: coordinator `grouping-rule-v1.md` (code-backed, not runtime-verified), `WdcApplicationsMonitor::UpdateProcessAggregation*`, `RemoveExpiredRootAggregators`, `_IsAggregatableAsRoot`, `_IsAggregatableAsChild`, plus the observed UIA behavior.
2. Group headers correspond to root aggregators/processes, not to unique labels or AUMIDs. Multiple roots can share a label. Basis: rule v1's one-root-per-process shape plus three Chrome and three WebView2 groups; the exact root key is inferred.
3. Taskmgr likely has executable/process special cases: rule v1's `browser_broker.exe` package special case; `UpdateProcess`/`ResolveImageName` literals include `svchost.exe` and `ntoskrnl.exe`; `msedgewebview2.exe` consistently forms "WebView2 Manager" groups; `conhost.exe` follows terminal/console groups inconsistently. Basis: decompiled string references, PDB symbols and repeated observation; exact branches not reconstructed.
4. Task's nearest-visible-owner model is the closest available approximation, but it systematically over-joins terminal/IDE child trees and does not reproduce Taskmgr's aggregator roots (WebView2 Manager, Node.js). Basis: measured precision/recall plus specific splits.
5. Group labels can embed window/document titles (`README.md - MarkText`, `art - Discord`). Basis: observed labels plus `GetFriendlyNameFromWindow`; the provenance is inferred, not instrumented.
6. Taskmgr itself contains at least one executable-specific identity policy (`browser_broker.exe`), so "derive grouping only from generic Windows-owned evidence, never an app-name exception" is a Task product rule, not a description of Taskmgr. Basis: rule v1 §6.

### 5.3 Open hypotheses (must not be presented as fact)

- **H1:** The aggregator root key is a snapshot/window/package-derived identity; window AUMID is a plausible component. No saved field joins a UIA group to an AUMID, and rule v1's `+0x540` key source is unresolved.
- **H2:** Membership key is package family for packaged apps and window/AUMID for unpackaged apps. The 137/137 package result is consistent but only two families.
- **H3:** Categories (Apps/Background/Windows) depend on a separate classification pass that this UIA configuration does not expose. No evidence.
- **H4:** Repeated labels represent separate root aggregators (e.g., multiple browser root processes) or per-window instances, rather than one group per label/AUMID. Rule v1's one-root-per-process shape favors separate roots; not testable from opaque IDs alone.
- **H5:** Taskmgr filters the Processes view to the interactive session. All observed anchors are session 1; no cross-session capture.
- **H6:** The 4 unattributed `Process:` TreeItems are childless groups, collapsed groups, or malformed rows. Unknown.
- **H7:** Group membership is recomputed per refresh and can retain exited roots temporarily (`RemoveExpiredRootAggregators` suggests expiration exists). Not measured.
- **H8:** Taskmgr's `End task` sends a graceful close before termination. Imports (`PostMessageW` 63 refs, `SendMessageTimeoutW` 5, `TerminateProcess` 4) are consistent, but the order and target windows were not observed.
- **H9:** The snapshot child-list key that assigns a non-root process to a root (window, package, session, creation time, or another process field) is unknown; rule v1 explicitly leaves this open.

---

## 6. Management-feature evidence map

No destructive action was performed. Taskmgr evidence is static (imports/strings/symbols/callsites); Task evidence is current source plus read-only tests. "Task status" means **source-level capability in this worktree**, not an installed-release certificate.

| Feature | Taskmgr evidence (build 10.0.22621.6133) | Task current source evidence | Status / gap |
|---|---|---|---|
| **Efficiency Mode (composite)** | Strings `Efficiency Mode`, `Efficiency mode`, `EfficiencyModeDenyList`, `AtmViewItem::UpdateSuspendedOrEfficiencyModeStatus`, `IsToggleEfficiencyModeEnabled`; imports `SetPriorityClass` (3 refs) and `SetProcessInformation` (3 refs, callers `FUN_140161368`, `FUN_140161570`); PDB `WdcProcessMonitor::ToggleEcoMode` `0x1400F9564` | `src-tauri/src/process_efficiency_mode.rs` — Low priority + EcoQoS as two guarded legs, explicit expected/target triple, non-atomic with conditional restore, verification; commands `get_process_efficiency_mode` / `set_process_efficiency_mode_exact` (`lib.rs:391-421`); mounted at `process-inspector-tabs.tsx:191`; 3 source-contract tests pass | **Implemented (source)**: Task is explicit that this is not Taskmgr-internal equivalence and not atomic. Taskmgr's exact API sequence/deny-list semantics were not reconstructed. |
| **EcoQoS (execution-speed policy)** | `SetProcessInformation`/`GetProcessInformation` imports; Taskmgr efficiency feature above | `process_eco_qos.rs` (three-state automatic/eco/high, full ControlMask/StateMask preservation), commands `get_process_eco_qos` / `set_process_eco_qos_exact`; UI `process-eco-qos-fields.tsx` | **Implemented (source)**, on-demand, exact identity. |
| **Priority** | `GetPriorityClass` (6), `SetPriorityClass` (3), `SetThreadPriority` (8), `GetThreadPriority` (3) | `process_actions.rs` exact-identity Get/Set; realtime explicitly refused (`process_actions.rs:35-36`); command `set_process_priority_exact` | **Implemented (source)**: process priority. Thread priority UI not equivalent/verified. |
| **Affinity (classic mask)** | `GetProcessAffinityMask` (2), `SetProcessAffinityMask` (2; caller `WdcProcessMonitor::SetAffinity` `0x1400F9330`), `GetProcessGroupAffinity` (2) | `process_affinity.rs` exact identity; refuses self; **mutation fail-closed when `GetActiveProcessorGroupCount() > 1`** (`process_affinity.rs:126-137`) | **Implemented (source, single-group)**. Multi-group uses CPU Sets path below; classic mask is deliberately not misrepresented. |
| **CPU Sets (group-aware)** | Targeted import scan found **no** `Get/SetProcessDefaultCpuSets` or `SetThreadSelectedCpuSets` imports in the matched external set; Taskmgr uses affinity mask + `GetProcessGroupAffinity` | `process_cpu_sets.rs` — `GetProcessDefaultCpuSets`/`SetProcessDefaultCpuSets`, exact u32 IDs, flags distinguished from selection, mutation fails closed on multi-group hosts (`process_cpu_sets.rs:21-22`, `231`, `655`); commands `get_process_cpu_sets` / `set_process_cpu_sets_exact` | **Task capability present; Taskmgr use of CPU Sets not observed.** Absence in the matched import set is weak negative evidence because the audit only matches symbol-name families. |
| **Wait chain** | `OpenThreadWaitChainSession` (2), `GetThreadWaitChain` (2), `CloseThreadWaitChainSession` (3), `RegisterWaitChainCOMCallback` (3); strings `base\diagnosis\pdui\atm\main\waitchain.cpp`, `TaskManagerApp.WaitChainViewModel`, `WaitChainList`; `WdcProcessMonitor` PDB surface | `process_wait_chain.rs` — read-only WCT, async session, 16-node/64-thread caps, per-thread 250 ms default, 3 s aggregate budget, exact PID+FILETIME, thread-handle pinning, single-flight command; UI `process-wait-chain.tsx`; 5 source tests pass | **Implemented (source)**; Taskmgr parity of node rendering/state labels not compared. |
| **Dump creation** | `MiniDumpWriteDump` (2 refs, caller `FUN_1400e24f0`), strings `CreateMiniDump`, `MiniDumpThreadProc`, `DialogPage_LKD_Dialog_Title_MiniDump`, pending/dump dialog text; Microsoft documents Taskmgr live kernel dumps | `process_dump.rs` — `MiniDumpNormal` only, 256 MiB write-time cap, 1 GiB directory quota, 512 MiB free-space floor, fixed per-user folder `%LOCALAPPDATA%\Task\ProcessDumps`, reparse-point rejection, `CREATE_NEW`, `MDMP` check, consent required, refuses Task/Taskmgr and protected/critical processes (`process_dump.rs:1-22`, `38`, `445-450`); command `create_process_dump`; UI `process-dump-controls.tsx`; 4 tests pass | **Implemented (source)**: user-mode minidump only. **No live kernel dump**; Taskmgr kernel-dump capability not implemented. |
| **Termination** | `TerminateProcess` (4 refs), `PostMessageW` (63), `SendMessageTimeoutW` (5), `WTSSendMessageW` (2) | `process_control.rs` / `terminate_process_exact` — exact PID+FILETIME, one handle, protected/critical refusal; bulk actions re-verify each identity (`tests/process-bulk-actions.test.mjs`) | **Implemented (source)**: hard termination. **Application-aware graceful close is absent** (no `WM_CLOSE`/`PostMessage`/`SendMessageTimeout` in `src-tauri/src`). |
| **Startup apps** | `RegQueryValueExW`/`RegSetValueExW`; strings `Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved`, `TmColStartupImpact`, `CStartupImpactHelper::{SIInitialize,ReadProcessAttributes,ReadProcessInfo,GetStartupImpact,GetSIFileNames,GetStartupProcessesIndex,GetChildProcessIndex,GetCurrentUserSidStr}`, `StartupImpact` | `startup_management.rs` + `system_inventory.rs` + `change_startup_entry`; Startup workspace; no `startup_impact` symbol/field anywhere in `src-tauri/src` | **Inventory/mutation present; startup impact absent.** Taskmgr computes a startup-impact property from startup telemetry; Task does not synthesize it from current CPU/disk. |
| **Services** | `EnumServicesStatusExW` (2), `QueryServiceStatus` (2), `QueryServiceStatusEx` (2), `QueryServiceConfigW` (2), `ControlService` (2), `StartServiceW` (2) | `services_scm.rs` inventory/details, `services_control.rs` explicit state changes with expected state/start mode, `change_service` / `get_service_details` | **Implemented (source)**; behavior parity (dependents, trigger-start, error UX) not certified. |
| **Users / sessions** (adjacent) | `WTSEnumerateSessionsW`, `WTSQuerySessionInformationW`, `WTSDisconnectSession`, `WTSLogoffSession`, `WinStationGetProcessSid`, `WinStationConnectW`, `WTSSendMessageW` | Session ID column in Processes; on-demand TokenUser SID/account/elevation in Overview (`process_security.rs`); **no Users workspace** | **Users page absent** (documented source-gap). Session/user grouping rule remains open (§3). |
| **GPU per process** (adjacent) | PDH GPU Engine / GPU Process Memory counter strings; `D3DKMTQueryAdapterInfo`; Taskmgr per-process GPU documented as busiest engine | `process_gpu_attribution.rs` on-demand PDH per PID; UI mount | **Implemented (source)**; not part of grouping. |

### 6.1 Management evidence caveats

- Import presence proves the binary **links** the API; it does not prove which UI path calls it or with what arguments. For Taskmgr, only the Efficiency Mode, dump, wait-chain and service families have corroborating strings/symbols.
- "Taskmgr has X" is not a claim that Task should copy X. Task's implementation deliberately narrows scope (e.g., user-mode dump only, single-group affinity refusal, no Realtime).
- The Task source tree contains modules not described by the October/November 1 documents (wait chain, dump, CPU Sets, composite Efficiency Mode). Those documents are stale, not wrong at their time (§7).

---

## 7. Historical documents vs current product decision

Current decision: **Task has one Processes workspace and no separate Details tab/page** (`docs/task-unified-processes-parity-2026-10-31.md:5`; repeated in `task-process-security-parity-2026-11-01.md:7` and `task-process-scheduling-parity-2026-11-01.md:7`).

| Document | Conflict | Disposition |
|---|---|---|
| `docs/task-manager-parity-continuation-2026-10-31.md` | Body still describes "Delivered: first-class Details page", a dedicated Details navigation/route, `details-model.ts`, `ui-details.mjs`, etc. | **CONFLICT as a body text; already superseded by its own header** (`Historical parity continuation (superseded: Details route withdrawn)`). Historical record only. Do not use as current UX guidance. |
| `docs/task-manager-parity-audit-2026-10-31.md` | Its Details row is correctly framed as "Details-equivalent features inside the single Processes workspace", and the top banner says no separate page. But it lists wait chain, dumps, full Efficiency Mode and cross-group CPU Sets as remaining gaps. | **No product-decision conflict.** **Stale capability status**: current source has all four. |
| `docs/task-process-scheduling-parity-2026-11-01.md` §4 | Says "user-mode dumps, wait-chain analysis, ... >64-CPU CPU Sets ... remain open". | **CONFLICT with current source.** At that date it was accurate; now `process_dump.rs`, `process_wait_chain.rs`, `process_cpu_sets.rs`, `process_efficiency_mode.rs` exist and are mounted. Mark this section stale. |
| `docs/taskmgr-native-process-uia-parity-2026-10-31.md` | Says "Neither window text nor document titles are captured." | **CONFLICT with its own artifact.** Group labels captured by the same script include `Process: README.md - MarkText` and `Process: art - Discord`. The script never captures *window text fields*, but UIA group labels can embed title text. Treat the privacy claim as too strong. |
| `docs/task-desktop-app-ownership-2026-10-31.md` | Explicitly says candidate descendant association is not Task Manager membership. | **Consistent** with all later evidence. |
| `docs/task-hwnd-appmodel-parity-2026-10-31.md` | Says window AUMID is not process AUMID and must not be labeled certified Taskmgr groups. | **Consistent.** |
| `docs/task-package-membership-qualification-2026-10-31.md` | Says 137/137 is conditional, two families only, not general parity. | **Consistent**; preserve the qualifier. |
| `docs/taskmanager-metric-parity-2026-10-11.md` | Refers to "Task Manager's Details tab" only as Microsoft's comparison surface. | **No conflict**: it does not propose a Task Details page. |
| `docs/task-unified-processes-parity-2026-10-31.md` | Current decision; no Details page; no second process roster. | **Authoritative.** |

Additional documentation-integrity issue: the UIA audit doc says the saved JSON includes "no executable paths or command lines". True. It does not claim group labels are absent. The stronger sentence "Neither window text nor document titles is captured" is contradicted by the observed labels; a follow-up should either redact/classify group labels or soften the claim.

---

## 8. Unresolved questions

1. **Membership key.** Rule v1 establishes a root/child aggregator, but the source of the root key (`+0x540`) and the snapshot child-list key that assigns non-root processes remain unknown. Window AUMID, package family, session and window/creation identity are all candidates. No saved artifact links a UIA group ID to any of them.
2. **Category classification.** Apps / Background processes / Windows processes were not exposed. A separate behavioral capture (different UIA configuration or screenshot corpus) is required.
3. **Repeated labels.** Why do Chrome/WebView2/Node/NVIDIA/OpenFork/WSL labels occur in multiple distinct groups? Rule v1's one-root-per-process shape implies separate root processes; per-window instances, per-session roots, or stale roots are still compatible.
4. **The 4 unattributed `Process:` nodes.** 46 opaque nodes vs 42 used as parents. Unknown whether empty groups or malformed rows.
5. **Session filtering.** All anchors are session 1. Taskmgr imports WTS/WinStation APIs, but no cross-session capture exists.
6. **Multi-AUMID PIDs.** PID 47236 owns two explicit window IDs and was excluded. How Taskmgr assigns its 54-member Chrome family is unmeasured.
7. **Title privacy.** Group labels appear to embed window/document titles. Which Taskmgr API/name path supplies them, and whether they can be suppressed/redacted, is unresolved.
8. **Cross-build stability.** Every binary/string claim is for `10.0.22621.6133` (23H2). 24H2/25H2 grouping and Efficiency Mode semantics are unmeasured.
9. **Taskmgr Efficiency Mode internals.** Task follows the documented composite (Low priority + EcoQoS). The exact Taskmgr order, deny-list behavior and failure rollback are not reconstructed.
10. **App-aware close.** `End task` graceful-close behavior was not observed; imports are consistent but not proof.
11. **Startup impact.** `CStartupImpactHelper` exists in the binary; its inputs/thresholds were not recovered. Microsoft's documented thresholds are not a substitute for this build's implementation.

---

## 9. Reproduction and safety

Read-only artifact analysis:

```powershell
node "W:\Temp\taskmgr-re\c\analyze-grouping.mjs" > "W:\Temp\taskmgr-re\c\analysis.json"
```

The script joins `taskmgr-native-before/after`, `taskmgr-process-hierarchy`, `taskmgr-package-*` and reproduces every number in §2–§4. It fails on malformed evidence and does not touch the desktop.

Targeted binary analysis (copied project only):

```powershell
& "W:\Toolchains\Ghidra\12.1.4\support\analyzeHeadless.bat" `
  "W:\Temp\taskmgr-re\c\ghidra" TaskmgrCpuParity -process Taskmgr.exe -noanalysis `
  -scriptPath "W:\Temp\taskmgr-re\c\ghidra" `
  -postScript TargetedSymbolAudit.java "W:\Temp\taskmgr-re\c\targeted-symbols.tsv"

& "W:\Toolchains\Ghidra\12.1.4\support\analyzeHeadless.bat" `
  "W:\Temp\taskmgr-re\c\ghidra" TaskmgrCpuParity -process Taskmgr.exe -noanalysis `
  -scriptPath "W:\Temp\taskmgr-re\c\ghidra" `
  -postScript DecompileTargets.java "W:\Temp\taskmgr-re\c\decompiled"
```

Source-level management tests (read-only):

```powershell
node --test tests\process-wait-chain.test.mjs tests\process-dump-controls.test.mjs `
  tests\process-cpu-sets.test.mjs tests\process-efficiency-mode-lane-a.test.mjs
```

Safety performed: no Taskmgr launch/manipulation, no process/service/registry mutation, no `src/**` or `src-tauri/**` edit, original Ghidra project untouched. The only writes were this lane's research files and the `W:\Temp\taskmgr-re\c` analysis copy.

---

## Appendix A — key JSON field pointers

| Claim | Artifact | Selector |
|---|---|---|
| 681 rows / 46 unparseable / 42 non-empty groups | `taskmgr-process-hierarchy-20261031.json` | `processRowsWithPid`, `unparseableProcessRows`, `otherTreeItems`, `hierarchyRows[*].nearestTreeParentAutomationId` |
| Two-level tree | same | `hierarchyRows[*].treeAncestorCount` ∈ {0,1} |
| No PID ancestors | same | `hierarchyRows[*].ancestorCandidatePids` = `[]` |
| Task in Node.js group | same | `hierarchyRows[pid=70824].nearestTreeParentLabel` |
| WebView2 children group | same | `hierarchyRows[pid=97920].nearestTreeParentAutomationId` |
| Same parent split | same + `taskmgr-native-before-20261031.json` | `hierarchyRows[pid=57940]` + `candidateMembers[pid=57940].parentPid` |
| 111/187 indirect | `taskmgr-native-before` + `taskmgr-native-after` + hierarchy | `candidateMembers[*].parentPid` vs `anchorPid`; replay of `compare-taskmgr-native-app-groups.mjs` eligibility |
| Pair precision/recall | `taskmgr-native-group-comparison-20261031.json` | `summary.pairCoassignmentPrecision`, `summary.pairCoassignmentRecall`, `summary.largestNativeGroupsSplitByUi` |
| Package families | `taskmgr-package-comparison-20261031.json` | `summary.packageGroups`, `summary.matchingCoassignmentPairs` |
| AUMID groups | `taskmgr-native-before-20261031.json` | `explicitWindowIdentityGroups`, `anchors[*].windowExplicitAppUserModelIds` |
| Session | same | `anchors[*].sessionId` |
| Binary imports | `artifacts/taskmgr-imports.tsv` + `W:\Temp\taskmgr-re\c\targeted-symbols.tsv` | API rows / `SYM` rows |
| PDB symbols | `W:\Temp\taskmgr-re\symbols\Wdc-symbols.tsv`, `ProcessMonitor-symbols.tsv` | function name/address |
| Decompiled targets | `W:\Temp\taskmgr-re\c\decompiled\*.c` | `140074340`, `1400EF88C`, `1400EF9B4`, `1400ECD0C`, `1400F9F30`, `1400F5D7C`, `1400F9564`, `1400F9330` |
