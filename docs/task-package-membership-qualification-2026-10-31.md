# Task — identity-qualified process-package membership (October 31, 2026)

## Goal and lane ownership

The current product goal remains **real Windows Task Manager parity**, plus stronger Task-native historical observability, without creating a second monitoring engine or regressing runtime footprint. This continuation owns **independent application/package identity and grouping evidence**, not UI navigation, the new Details page, compact graph-history IPC, native WebView2 acceptance, MCP permissions, Windows IFEO replacement, or installer/signing. It did not modify those implementations or the Windows registry.

The prior native/UIA/native three-snapshot measurement found **187 stable comparable processes**, with 152 process pairs grouped together under the nearest visible-window ancestor but split by Microsoft's displayed hierarchy. Windows Terminal, WebStorm, and Task/WebView2 are clear counterexamples to equating Windows process ancestry with application membership. OpenFork Dev is the counterexample to separating every process with a different executable name: dozens of shells and console processes belong together in the observed Microsoft UIA presentation group.

**Neither matching executable names nor matching parent PIDs is a universal application grouping rule.**

## New native Windows package identity evidence

The existing `src-tauri/examples/task-app-window-ownership.rs` has an additional, **opt-in** `--include-process-packages` mode. It adds **no work to Task's continuous sampler** and remains a Cargo example target, not a default bundled consumer executable.

For every *candidate associated process*, the optional collector:

1. Requires an identical full-precision PID + creation FILETIME in two native rosters.
2. Opens only a temporary `PROCESS_QUERY_LIMITED_INFORMATION` handle and re-verifies birth identity using `GetProcessTimes`; PIDs cannot inherit evidence from a recycled process.
3. Queries Windows `GetPackageFamilyName`, `GetPackageFullName`, and optional process-scoped `GetApplicationUserModelId` on that same handle.
4. Reports **packaged** only if both Windows package APIs succeed, **unpackaged** only if both conclusively return `APPMODEL_ERROR_NO_PACKAGE`, and **unavailable** for unsupported/inconsistent/denied/recycled cases. Unavailable has a bounded reason (e.g. changed generation, denied/open failed, process-times failure, inconsistent package APIs).
5. Closes each handle, emits the exact 64-bit creation timestamp as a decimal string, and reports package query duration separately from the complete native scan.

The optional per-PID identity data is *not* an application or taskbar grouping assertion. A package family can expose multiple applications, and an explicit window `System.AppUserModel.ID` can override the process AppUserModelID.

Authoritative references: [Windows GetPackageFullName](https://learn.microsoft.com/en-us/windows/win32/api/appmodel/nf-appmodel-getpackagefullname), [GetPackageFamilyName](https://learn.microsoft.com/en-us/windows/win32/api/appmodel/nf-appmodel-getpackagefamilyname), [Shell AppUserModel.ID](https://learn.microsoft.com/en-us/windows/win32/properties/props-system-appusermodel-id), [Inside MSIX package identity API review (October 6, 2026)](https://devblogs.microsoft.com/insidemsix/find-package-identity-with-apis/).

The independent `scripts/validate-task-package-census.mjs` strictly reconciles every candidate PID+FILETIME, status/unknown reason, fields, full-name/publisher family consistency, counts and observed acquisition time. The qualifier accepts **unavailable as unavailable**, not as a false unpackaged process.

## Actual live Windows results

An initial exploratory scan (different live process roster) found **337 candidates, 19 packaged, 310 unpackaged, 8 unavailable**. It cost about **767 ms** total in an uncontrolled development-build run. This does **not** prove 767 ms of package API overhead; the later timed package acquisition stage was much shorter. Machine load and build cold-start affect total acquisition time.

A later, separately saved strict synchronized native-before → Microsoft Task Manager UIA → native-after experiment produced:

| Observation | Native before | Native after |
|---|---:|---:|
| Candidate associated processes | 307 | 283 |
| Verified packaged | 19 | 19 |
| Verified unpackaged | 283 | 263 |
| Unavailable | 5 | 1 |
| Bounded package acquisition stage | **6.37 ms** | **4.45 ms** |
| Full diagnostic scan | 98.55 ms | 64.25 ms |

The UIA capture between them had **717 candidate process rows**, 15 missing/unavailable hierarchy parents globally, and completed with verified restoration of Microsoft's Task Manager original Processes tab and minimized state. It is a real, intentionally opt-in Windows UIA observation, not a browser mock.

The two Windows package families represented were **OpenAI.Codex** (17 processes) and **Microsoft.WindowsTerminal** (2 processes). The independent comparison retained **all 19 exact-generation-stable packaged processes**; each family's members appeared together under one Microsoft UIA presentation group. Of their **137** same-family process pairs, **137** were coassigned by both signals.

**Interpretation:** observed conditional package/UIA pair coassignment = 137/137 for **two package families only**. This is **not** a general 100% Windows Task Manager Apps parity rate. The majority of Task's candidate processes were verified unpackaged and remain outside the package comparison. Microsoft's UIA hierarchy had incomplete parents outside the qualifying subset. A same-package or taskbar AppUserModelID relationship does not automatically establish Microsoft's Apps/Background/Windows category or CPU/memory resource aggregation policy.

The actual files are:

- `artifacts/task-app-package-census-20261031.json`
- `artifacts/taskmgr-package-before-20261031.json`
- `artifacts/taskmgr-package-uia-20261031.json`
- `artifacts/taskmgr-package-after-20261031.json`
- `artifacts/taskmgr-package-comparison-20261031.json`

## New reusable, UI-neutral membership evidence model

`src/lib/application-membership-evidence.ts` now returns **three independent, source-faithful views** of the same immutable process evidence:

- Canonical **one entry per PID + FILETIME identity**, with its nearest verified visible HWND ancestor and package status. No duplicate CPU/memory attribution is possible through this representation.
- **Visible-owner ancestry partitions**, expressly labeled `certifiedTaskManagerGroup: false`.
- **Windows package-family/session partitions**, also expressly `certifiedTaskManagerGroup: false`. Cross-logon-session package matches do not merge, even if package-family strings match.

Every process preserves an explicit `same`, `different`, `unpackaged`, or `unavailable` package relationship to its owner. A process owning several distinct explicit window IDs is marked ambiguous, and full PID resources are never assigned to multiple window AppIDs. Only the HWND owner itself can receive direct attribution to one window ID, and every inferred Apps/Background/Windows category remains `unverified`.

This is an integration-ready **evidence contract**, not an unproven production Apps tab. It does not poll the OS, mutate the UI, manipulate other processes or synthesize metrics. The existing GUI/Details owner can integrate the contract after application category and resource aggregation laws are independently certified.

## Reproduction and validations

From the Task repository:

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --example task-app-window-ownership
cargo run --manifest-path src-tauri/Cargo.toml --example task-app-window-ownership -- --require-anchors --include-members --include-process-packages
node scripts/validate-task-package-census.mjs artifacts/taskmgr-package-before-20261031.json
node scripts/validate-task-package-census.mjs artifacts/taskmgr-package-after-20261031.json
node scripts/validate-taskmgr-process-hierarchy.mjs artifacts/taskmgr-package-uia-20261031.json
node scripts/compare-taskmgr-package-groups.mjs artifacts/taskmgr-package-before-20261031.json artifacts/taskmgr-package-uia-20261031.json artifacts/taskmgr-package-after-20261031.json
node --test tests/task-package-census-validation.test.mjs tests/application-membership-evidence.test.mjs tests/taskmgr-package-coassignment.test.mjs
pnpm exec tsc --noEmit
```

Unit coverage includes unknown vs absent package status, mismatched full/family identity, omitted or recycled birth tokens, multi-window ambiguity, one-package/multiple-UI-group counterexamples, multiple package families in one UI group, cross-session disjointness, exact uniqueness, and a **20,000-process iterative reconciliation** (under 100 ms on one live Windows test execution; not a production SLA).

## Remaining production and release gates

1. Independently validate a **bounded, low-cadence source-owned application membership service**, with historical epoch/identity rejection and no extra hot-loop per-process handles.
2. Reconcile Windows package, process and HWND identity with an **independently observed Apps/Background/Windows section classification**. UIA presentation TreeItems alone cannot establish these section labels.
3. Account each exact process's CPU, working set and private memory **once** and declare incomplete data as unavailable; never multiply a PID's counters across two AppUserModelIDs.
4. Validate process-app grouping over diverse packaged and unpackaged apps, terminals, IDEs, WebView2, UWP/Desktop Bridge and separate Windows sessions, with synchronized native Taskmgr and Task release-build evidence.
5. Other lanes retain ownership of native Details/Users, first-visit Performance graph, CPU Utility semantics, GUI fidelity/keyboard, agent permission gates, IFEO recovery and installed-release certification.

No Git reset, cleanup, staging or commit was performed in the unborn `main` checkout.

### Final live regression checkpoint

- Full frontend `pnpm test`: **463 tests, 460 passed, 0 failed, 3 intentionally skipped**.
- Native Rust library: **184 passed, 0 failed, 32 ignored** (216 total).
- Native Rust application-identity example: **12 passed, 0 failed**.
- Focused new TypeScript evidence-model, package qualifier, and package/UIA coassignment suite: **29 passed, 0 failed**.
- `pnpm exec tsc --noEmit` and `cargo check --example task-app-window-ownership`: **passed**.
- Two real native package observations and intervening real Microsoft Task Manager UIA hierarchy: independent evidence validators **passed**; one UIA hierarchy was incomplete globally, explicitly reported rather than falsely certified complete.
- Identity-qualified comparison: **19 stable Windows-packaged process candidates**, two package families, 137/137 matching same-package coassignment pairs in these specific observed groups. This does **not** certify broader Task Manager category or CPU/memory parity.
- A 20,000-process synthetic pure model test passed without double assignment, recursion, or per-row operating-system calls.
