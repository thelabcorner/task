# Task — measured Microsoft Task Manager group coassignment (2026-10-31)

## Engineering target and strict non-overlap

The Task product must match the **observable behavior** of Windows Task Manager where definitions actually match, while retaining its independent process-history advantages and low overhead. Native NT parent PID ancestry is not equivalent to the Windows Task Manager Processes-page presentation groups. The goal of this lane is to measure the difference **from actual Windows evidence**, not invent a grouping algorithm or alter the consumer UI prematurely.

This work operates only in the canonical `C:\Users\slooshied\WebstormProjects\task` repo, with no Git staging or initial commit. It does **not** edit the production Rust sampler, Task UI, existing native WebView2 lane, agent/MCP bridge, IFEO worktree, or installer/release lane.

Files implemented or extended in this continuation:
- `scripts/audit-taskmgr-process-uia.ps1` — optional `-InspectHierarchy` acquisition of parent UIA TreeItem relationships, with bounded fresh-root retry, explicit unavailable-parent states, and guaranteed original-tab/minimized-state restoration
- `scripts/validate-taskmgr-process-hierarchy.mjs` — independent fail-closed structural integrity checker, distinguishing a valid but **incomplete** hierarchy from complete evidence
- `tests/taskmgr-process-hierarchy-validation.test.mjs` — deterministic adversarial tests
- `scripts/compare-taskmgr-native-app-groups.mjs` — three-snapshot, identity-filtered, two-partition coassignment comparison
- `tests/taskmgr-app-group-coassignment.test.mjs` — deterministic pairwise grouping correctness tests
- `artifacts/taskmgr-native-before-20261031.json`, `artifacts/taskmgr-process-hierarchy-20261031.json`, `artifacts/taskmgr-native-after-20261031.json` — actual before/UIA/after evidence
- `artifacts/taskmgr-native-group-comparison-20261031.json` — independently qualified comparison with disagreement attribution

## New observed native Windows Task Manager behavior

A UIA `TreeItem` with `Process: <display name>` and an **opaque, non-PID AutomationId** may own multiple actual `Process:` PID-bearing child rows. This reflects a Windows Task Manager **presentation grouping**, not proof that the displayed parent is the corresponding native parent PID, package root or AppUserModelID. Categories `Apps`, `Background processes`, and `Windows processes` were not exposed as normal named UIA `Group` controls in the observed configuration; do not infer the missing labels from group names.

One qualified live hierarchy observation recorded **699** PID-bearing rows: **349** nested beneath UIA group TreeItems, **344** had an observed direct/non-group parent, and **6** had unavailable UIA parents. The independent checker accepted the internally consistent evidence but correctly reported `completeHierarchy:false`. Those six rows must not silently become inferred top-level groups. A later comparison used a different live capture.

## Actual three-snapshot comparison

To minimize PID reuse and process churn errors:

1. Run Task's on-demand `task-app-window-ownership` native Cargo example with `--require-anchors --include-members`, storing exact PID and 64-bit FILETIME birth identities and closest *verified visible HWND owner* candidates.
2. Temporarily restore Microsoft's minimized Task Manager, navigate to Processes by UIA selection, read UIA presentation groups, sample Win32 processes both before and after the UIA read, and restore its prior selected tab and minimized state. Reject any failed desktop restoration or ambiguous source identity.
3. Run the exact same Task-native diagnostic a second time.
4. Validate **both** native snapshots and the UIA evidence independently. Require timestamp bracketing under 120 seconds and exact PID+FILETIME identity stability in all sources. Drop unstable/changed native ancestry, unverified UIA parent, missing UIA row and owners exposing multiple explicit window AppUserModelIDs (ambiguous for a one-PID/one-app partition).
5. Coassign two eligible processes only when both sources put them in the same respective candidate group. Compute pair precision and recall via O(N) frequency maps and `n*(n-1)/2`, rather than O(N²) process-pair materialization. An all-singleton partition returns null for an undefined denominator, **never a fabricated 100%**.

Reproduce on this Windows installation after building the existing native Cargo example:

```powershell
$first = & 'src-tauri/target/debug/examples/task-app-window-ownership.exe' --require-anchors --include-members
[IO.File]::WriteAllText((Join-Path (Get-Location) 'artifacts/taskmgr-native-before-20261031.json'), $first, [Text.UTF8Encoding]::new($false))
powershell -NoProfile -NonInteractive -File scripts/audit-taskmgr-process-uia.ps1 -InspectProcesses -InspectHierarchy -TemporarilyRestore -OutputPath artifacts/taskmgr-process-hierarchy-20261031.json
$last = & 'src-tauri/target/debug/examples/task-app-window-ownership.exe' --require-anchors --include-members
[IO.File]::WriteAllText((Join-Path (Get-Location) 'artifacts/taskmgr-native-after-20261031.json'), $last, [Text.UTF8Encoding]::new($false))
node scripts/compare-taskmgr-native-app-groups.mjs artifacts/taskmgr-native-before-20261031.json artifacts/taskmgr-process-hierarchy-20261031.json artifacts/taskmgr-native-after-20261031.json
```

The examples above are separate manual commands; for strict temporal bracketing, run them **consecutively** without interacting with the desktop. The user-readable CLI shows the result and rejects invalid/unbracketed evidence.

### One actual measured comparison

| Metric | Result |
|---|---:|
| Native-before candidate associated processes | 248 |
| Native-after candidate associated processes | 246 |
| Microsoft UIA PID-bearing process rows | 681 |
| Exactly matched, comparable stable processes | **187** |
| Candidate native visible-window ancestry families | 17 |
| Distinct Microsoft UIA presentation groups represented | 30 |
| Native coassigned process pairs | 2,474 |
| UIA coassigned process pairs | 2,330 |
| Pairs coassigned by *both* | 2,322 |
| UI grouping pair precision relative to native candidates | **99.66%** |
| Native candidate grouping pair recall relative to UI | **93.86%** |
| UIA parent unavailable globally | 2 |
| Unavailable UIA parent among *compared* processes | 0 |

Exclusion accounting on the native-before roster: 6 exited or changed process identity, 54 had a verified owner with **multiple explicit window IDs**, 1 lacked the matching UIA process row, 0 had changed anchor identity, and no compared process had an unavailable UIA parent. The 187 remaining processes are the only legitimate denominator for the pair metrics.

**Do not call 99.66%/93.86% “Task Manager parity accuracy.”** Both are conditional, partition-relative coassignment measurements on a selected subset, not Apps/Background/Windows-process category fidelity or per-process CPU/memory aggregation agreement.

### Concrete disagreement cases

The source-native visible-owner ancestry sometimes groups too broadly for Microsoft's displayed process groups. Largest observed splits among *stable, comparable* processes:

| Verified native visible owner | Comparable members | Microsoft presentation groups | Native coassigned pairs split by UIA |
|---|---:|---:|---:|
| Windows Terminal | 13 | 5 | 49 |
| OpenFork Dev | 48 | 2 | 47 |
| WebStorm | 11 | 6 | 40 |
| Windows Explorer | 8 | 2 | 7 |
| Task | 7 | 2 | 6 |
| Directory Opus | 3 | 3 | 3 |

Total discordant pairs: **152** pairs coassigned by native candidates but separated in Microsoft UIA, and **8** pairs coassigned in one Microsoft UI group but attributed to different native visible-window owners. The combined shape suggests that indiscriminately inheriting a visible ancestor's app identity through **every** descendant is over-inclusive, particularly for terminal/IDE-related child processes. It does **not** establish a correct universal splitting rule based on executable name. Such ad hoc app-name exceptions are explicitly outside this lane.

## Implementation gates for Task's eventual production grouping

- Treat native process parentage (PID+birth), verified HWND owner, explicit **window-level AppUserModelID** and Microsoft UIA presentation hierarchy as *distinct facts*. UIA group IDs are internal reference observations, not production APIs or globally stable identifiers.
- Add user-facing grouping only behind a separately verified, low-cadence native model with immutable observation epoch and exact process identity, never another continuous process sampler.
- A process with two explicit window IDs must **not** have its full CPU and private memory added twice. Use one canonical per-PID metric sample, separate window membership, and policy-specific aggregation only with validated attribution.
- Reject stale PID reuse, cross-session grouping and missing metrics; label unknown quantities as unavailable, not zero.
- Certify the next production slice against a pinned corpus of stable examples (terminal/IDE child processes, Chromium child hosts, UWP/packaged apps, native Windows processes) **and** actual Microsoft Task Manager screenshots/UIA with synchronized CPU Utility and resource columns. This diagnostic itself does not certify exact three-section Apps/Background/Windows categorization.

## Tests and safety

`node --test tests/taskmgr-process-hierarchy-validation.test.mjs` validates incomplete UIA providers, unknown ancestry, unsupported categories, duplicate/missing PIDs and identity integrity. `node --test tests/taskmgr-app-group-coassignment.test.mjs` validates exact and divergent partitions, undefined denominators and duplicate process rejection. Standard UIA acquisition remains opt-in for desktop navigation and restores the original minimized state.

No Windows registry/IFEO changes, service/startup mutations, process termination, privileged operation, installer modification, Git reset or commit is performed.

## Final validation and preservation

- `pnpm test`: **429 total, 426 passed, 0 failed, 3 skipped** (the opt-in live UIA and Windows installer tests remain off by default).
- `pnpm exec tsc --noEmit`: **passed**.
- `cargo test --manifest-path src-tauri/Cargo.toml --lib --quiet`: **182 passed, 0 failed, 32 intentionally ignored** (214 total; one Rust library test was added by a concurrent lane after the earlier 181-pass checkpoint).
- Focused hierarchy/PID UIA/coassignment test batch: **28 passed, zero failed**.
- The actual native/UIA/native three-snapshot comparison passed **both native evidence validators and the UIA hierarchy validator**. A few UIA parents remained unavailable in the full screen, recorded as incomplete, rather than quietly counted as top-level processes.
- Existing Task and Microsoft Task Manager windows remained untouched by process mutations. Microsoft's original selected tab and minimized state were verified restored after the capture.

The largest split cases are diagnostic examples, not proof that a particular executable deserves hardcoded app-specific handling. A general-purpose grouping engine must derive its policy from Windows-owned window/process identity evidence and independently measured UI behavior.
