# Task parity — supervised native Run New Task integration and disk graph unit acceptance
**Date:** November 1, 2026 (America/Chicago). **Checkout:** `C:\Users\slooshied\WebstormProjects\task`; canonical `main` remains an unborn branch. This report records completed local Windows work and independent evidence, not a certified installed release.

## Peer coordination and source ownership

Two six-member DeepSeek V4.1 Flash Task swarms were retrieved by OpenFork OXP (not recreated). The earlier integration coordinator, `TASK-F-INTEGRATE`, was resumed and directed to preserve its exclusive ownership of shared `src-tauri/src/lib.rs` and `src/app.tsx`. The second swarm's `TASK-E-STARTUP-SCM-RUN` was resumed and completed its Run New Task component and native launch tests; it produced `docs/coordination/task-parity-2026-11-01/E-run-new-task-handoff-to-F.md`. The independent later F reviewer was resumed to audit native parity gaps and source merge hazards; later B reviewed disk percent/throughput source semantics, without changing files under the supervisor's ownership.

A concurrent peer fixed the original disk Active time % versus bytes/sec substitution and Devices table label at the same time the host prepared that fix. The host's attempted overlapping patch was rejected against the freshly modified files and **was not forced**. An obsolete, host-authored helper was deleted after the existing peer-owned `src/lib/disk-active-history.ts` helper was discovered. The host then worked only on distinct disk visualization and isolated regression files.

The prior 14-file staged Performance patch remains **NOT merged**: it would revert `src/lib/monitor-graph-hydration.ts`'s existing fixed behavior that preserves measured per-core readings while accepting new PDH CPU Utility, monotonic timestamps and reduced-cadence flags. The later QA peer confirmed this against both source versions; an explicit regression test is now part of the canonical checkout.

## Integrated Run New Task

F integrated the frozen E handoff into the shared native/frontend boundaries:
- `src-tauri/src/lib.rs`: registered `run_new_task_ex` with an asynchronous blocking launch worker; the legacy `run_new_task` command remains for old clients. All A–E previously mounted commands remain registered.
- `src/app.tsx`: mounted a single `RunTaskDialog` component and removed the old inline form; native execution has an explicit elevation choice, cancellation and error handling.
- E-owned implementation remains `src-tauri/src/task_launch.rs`, `src/components/run-task-dialog.tsx`, `src/lib/run-task-request.ts`, and E-owned browser/native harnesses.

F's verified acceptance: `cargo test --lib task_launch` **8/8 pass** (test-owned disposable process only); full Rust lib **286 passed, 0 failed, 32 ignored**; app and component RunTask browser fixtures passed; JavaScript source gate **63 declared/63 registered Tauri commands** across 169 reachable modules with 54 mounted frontend invokes. User-profile native GUI acceptance **was NOT run** after integration (see isolation gate).

## Disk Active time display and data fidelity

**Windows meaning:** physical-disk Active time is measured from the complement of Windows PDH % Idle Time, constrained 0..100%; disk read/write bytes/sec and the queue-derived % Disk Time are separate metrics.

- The peer fixed `src/components/performance-telemetry-keeper.tsx` to use `appendPhysicalDiskActiveHistory`, preserving NaN gaps for missing Active time instead of converting B/s to percent. The peer subsequently corrected the all-null generation case to append missing values with the real timestamp, rather than silently retaining a stale last value.
- The peer corrected `src/components/physical-disk-panel.tsx` column name to **Active time**, matching the data.
- The host corrected `src/components/performance-workspace.tsx`: the disk's **historical Active time graph is always percent** even when its current native measurement becomes unavailable; detail text may label real throughput separately but may not redefine the graph units.
- The host corrected `src/components/performance-chart.tsx`: explicit `percent` chart contract now drives the y-scale bound, the graph's 100% upper-axis label, and the hover tooltip. Disk no longer unconditionally displays **B/s** when the series contains Active time percentages.
- New host tests: `tests/performance-chart-units.test.mjs` (three source-level contract assertions) and the actual simulated-native **browser integration** `scripts/ui-disk-active-unit-parity.mjs`.
- Browser fixture starts with physical disk Active time **37%** while read/write total **50,000,000 B/s**. It then supplies a new native generation with **all three measurements null**. The measured graph initially shows `Physical disk active time / 100%` and 37% rather than throughput, then shows `Waiting for measured sample` while retaining the **percentage** unit and 100% bound. No browser errors. **PASSED**. This is a Chromium/Vite simulated-native fixture, **not** rebuilt native WebView2 acceptance.
- Other browser acceptance: `node scripts/ui-performance-smoke.mjs` passed on **1440×900, 1050×760, 680×760** with zero horizontal overflow (Canvas p95 draw roughly **0.4–0.5 ms** in that fixture); `node scripts/ui-shared-telemetry.mjs` passed with 4 device/3 disk reads and **zero** legacy redundant reads.

## CPU history source-preservation regression

New host file: `tests/monitor-graph-enrichment-regression.test.mjs`. Three cases confirm that a delayed/legacy same-sequence recorder frame lacking per-core data:
1. **does not erase** previously measured live logical-CPU usage;
2. **does enrich** independently measured PDH CPU Utility, monotonic native capture timestamp and reduced native cadence;
3. never downgrades real **0%** Utility into a missing NaN, or promotes unavailable Utility to a synthetic zero.

These three and the seven existing `monitor-graph-hydration` tests passed. Do not wholesale-apply stale unified performance staging that overwrites the fixed merge logic.

## Final verification of current checkout

| Gate | Result |
|---|---|
| Full frontend `pnpm test` | **535 tests: 532 passed, 0 failed, 3 intentionally skipped** |
| `pnpm exec tsc --noEmit` | **Passed** |
| Native library via F integration | **286 passed, 0 failed, 32 ignored** |
| F `task_launch` native tests | **8 passed** |
| All mounted invoke / handler coverage | **54 frontend invokes, 169 reachable modules, 63 declared/63 registered; PASS** |
| Delta producer/TypeScript decoder | **18 matching fields, v3; PASS** |
| Host CPU replay targeted regression | **10/10 passed** (7 existing + 3 new) |
| Disk/timeline targeted regression | **14/14 passed** in prior run; chart unit source assertions **3/3 passed** |
| Simulated-native disk visual browser integration | **PASS** with all-null second generation |
| Browser Performance and shared telemetry fixtures | **PASS** |
| Installed/rebuilt WebView2 GUI and Taskmgr exact numeric equivalence | **UNVERIFIED / NOT CERTIFIED** |

A peer's release-binary isolation attempt unexpectedly touched the real `%LOCALAPPDATA%\dev.thelabcorner.task` directory despite an isolated WebView2 user-data folder: the existing Flight Recorder SQLite `-wal`/`-shm` files disappeared and process-icon cache mtimes changed. See `docs/coordination/task-parity-20261101/lane-A-minimized-release-measurement.md`. **No new Task.exe build should be launched against that real profile for testing.** Use a separate Windows user/VM, or a proven test-only app-data-root override, before native UIA/installed beta acceptance. Neither the supervisor nor F attempted any repair of the user's existing archive files.

The separate flight archive v2 staged patch is **not integrated**; it has SQLite/WAL durability caveats. The IFEO rescue/replacement branch remains separately owned and was not activated. No user process, Taskmgr process, user startup/service or Windows registry value was intentionally modified in this continuation; no Git reset/clean/stage/commit.

## Remaining acceptance milestones

1. Create an **OS-verified test-only app-data isolation boundary** for release native WebView2 footprint/GUI tests; fail closed if the production profile is reachable.
2. Compare CPU Utility and Time **against actual matching Windows Task Manager columns/builds**, not as interchangeable percentages. Performance CPU graph source selection is still not fully wired.
3. Independently certify Apps/Background/Windows process sections and app membership without conflating NT parentage, process package identity, window AppIDs or resource summation.
4. Finish signed/installed NSIS upgrade/uninstall, reversible IFEO rollback/recovery and MCP mutation approvals under their existing owners.
5. Keep Flight Recorder v2 performance/durability patch outside main until its merge-order and WAL-read side effects are qualified.
