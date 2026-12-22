# Task — Supervisor parity checkpoint, November 1, 2026

## Coordination / source authority

Two DIFFERENT six-agent Task swarms already existed in OXP, both in the same unborn `main` checkout. No additional members were spawned.

- Core parity and independent QA: `swr_k_cae9e9d75c363be3cad358a2e583c575c04e3734` (A history, B disk/IO, C protected controls, D Processes accessibility, E startup/SCM/Run Task, F independent QA).
- Additive native features and authoritative shared-file integration: `swr_k_c376660ddc70ca2b8a1af8af0b47f09c65b94328` (A composite Efficiency, B multi-group CPU Sets, C WDDM per-PID GPU, D wait chain, E user-mode dumps, F integration). **Only second swarm's F is authorized to integrate shared `src-tauri/src/lib.rs` and `src/app.tsx` in these continuations.** Do not conflate the two F members.

**Verified OXP**: second swarm's six original tasks are completed and the actual current `lib.rs` registers WDDM attribution, CPU Sets, Efficiency Mode, wait chain and dumps. First swarm's original A/B/C/D/F settled; E startup/SCM/Run Task still reports running and was blocked by an external-directory permission. The external-directory request was **rejected**, keeping the worker in the approved Task root; the permission queue was empty afterwards. We did not cancel its task or claim E's source. The task remains unverified until a supervised settlement.

At inspection, two actual OXP session model selections had deviated to variant `default` (first-swarm A and second-swarm F), although all were account key2 DeepSeek V4.1 Flash. Both were **explicitly reset** to `max` with hard-pinned key2 route; the subsequent selection poll confirmed 12/12 sessions use `max`, account `zen-e48e89e45d7b`. This check concerns actual selected model, not just advertised profile.

## Independent hands-on fix: PhysicalDisk UI semantics

**Observed defect in canonical tree**:

1. `src/components/physical-disk-panel.tsx` displayed `activePercent` under column label **Disk time**, misleadingly suggesting PDH `% Disk Time`, which is queue-derived and not equal to Task Manager Active time.
2. `src/components/performance-telemetry-keeper.tsx` appended `disk.activePercent ?? (disk.readBytesPerSec + disk.writeBytesPerSec)` to `histories["disk:"+instance]`. This incorrectly put **bytes per second into a percentage history**, potentially producing nonsensical graphs when active percent was unavailable.

**Changes** (source-owned; NOT a second native disk sampler):

- Column renamed **Active time**. Native `physical_disk.rs` continues to calculate `activePercent` from 100 - PDH `% Idle Time` and separately retains queue-derived `diskTimePercent` as distinct evidence. The B-owned Rust producer was **untouched**.
- A small `src/lib/disk-active-history.ts` pure function validates measured 0–100% and creates a NaN history gap for null/invalid, preserving real zeros and bounded 90-generation history.
- The existing renderless `performance-telemetry-keeper.tsx` now appends only actual `disk.activePercent` to the utilization series even when read/write rates happen to be measurable, never throughput as an activity percentage. Read/write remain separately stored in their own B/s series, with native capture timestamps.
- Added `tests/disk-active-history.test.mjs` with four tests, including negative and static source-contract checks.

**Executed validation:** `node --test tests/disk-active-history.test.mjs` 4/4; `pnpm exec tsc --noEmit` exit 0; `node --test tests/*.test.mjs` **529 total, 526 passed, 3 intentional skips, 0 failed**; `node scripts/ui-shared-telemetry.mjs` PASS (4 device reads, 3 physical disk reads, 0 legacy full reads); `node scripts/ui-performance-smoke.mjs` PASS at 1440, 1050 and 680 widths, no overflow, Canvas p95 0.5ms in this browser fixture; `node scripts/task-parity-swarm-20261101-f-contract.mjs` PASS Rust/TS 18-field sparse delta; `node scripts/task-parity-swarm-20261101-f-command-coverage.mjs` PASS (55 mounted invokes, 62 declared, 62 registered). Browser preview and source verification do not mean installed native WebView2 or real Taskmgr equality.

**Open review seam:** `src/components/performance-workspace.tsx` currently selects `percent:active` based on whether the **current** active percent is null, even though historical disk series is always expressed in %. Its fallback detail text may show B/s but the graphic's unit must remain activity %, with missing observations displayed as gaps. This file may overlap A's deferred CPU-Utility chart patch; therefore the supervisor **did not edit it**. Independent B peer was assigned a source/test-only review, including this exact case, to hand off to authoritative F integrator.

## Durable next tasks admitted to existing peers

1. First swarm B `swt_e6724f570ffe42ysXDSRbeTkFw` — independent disk-unit semantic review, disjoint read-only source and QA; OXP confirmed **working**, not completed at last inspection.
2. Second swarm F `swt_e6724b11bffeNJoOGYK38U8toQ` — review and integrate existing E-owned `run_new_task_ex` and React modal into shared `lib.rs`/`app.tsx` only after native contract, safe UAC and browser tests, preserving current registered commands. At last check OXP status was **ready**, not working/completed. A direct session continuation was queued; do not count it as execution until an admitted lease or session event verifies it.
3. First swarm E original task `swt_b_5b7655b089e8d375359a1de08ef35baac4a67c04` remained unresolved; its external-directory permission was rejected and the session told to remain confined to approved root, report evidence and settle. Do not overwrite its `task_launch.rs` or SCM work.

## Further hard acceptance gates

- No separate Details page; all per-PID controls remain inside the ONE rich Processes workspace.
- Actual Microsoft Task Manager CPU time/Utility comparisons at exact OS build, WDDM engine provenance, Windows memory cache vs standby semantics and realistic disk/network/GPU sources; do not silently mix units.
- Real protected-process/user-permission/rollback behavior, installed WebView2/screen-reader/DPI acceptance, code signing, package install/upgrade/uninstall, IFEO rescue and full consent-granted agent permissions/receipts remain unqualified.
- No direct Taskmgr restart/hook, no IFEO registry, no unapproved user process mutations, no Git clean/commit/staging in the unborn checkout.
- If an agent reaches a shared-file collision, **no last-writer-wins overwrite**; publish patch contract and let the second swarm F integrate after tests.

This is a source and OXP-state checkpoint, NOT a beta/release sign-off.

## Verified later follow-ups (November 1, approximately 14:55 local)

- **Original E task settled completed** only after OXP external-directory permission was denied. E's native direct-launch and explicit UAC source component were tested and handed off. E never edited shared app/lib files. E source handoff: `docs/coordination/task-parity-2026-11-01/E-run-new-task-handoff-to-F.md`.
- **Second-swarm authoritative F task settled completed**: `swt_e6724b11bffeNJoOGYK38U8toQ` integrated `run_new_task_ex` into the actual Tauri registered command list and replaced the legacy inline dialog with exactly one `RunTaskDialog` in the existing application. `run_new_task` remains registered for backward compatibility. Supervisor independently verified `node scripts/ui-run-task.mjs` PASS (one mocked payload, zero Cancel/Escape launches, no real UAC/runas), `cargo test --lib task_launch` 8/8, `pnpm exec tsc --noEmit` exit 0, and command coverage 63 declared/63 registered. After integration the complete frontend suite is **532 total, 529 passed, 0 failed, 3 intentionally skipped** and complete native Rust library suite **286 passed, 0 failed, 32 ignored**. F's own full evidence is in `docs/coordination/task-parity-20261101/F-integration-ledger.md` §13. These are test results, **not** an installed/signed native release certificate.
- **B disk-unit independent-review task** `swt_e6724f570ffe42ysXDSRbeTkFw` was still working at the last OXP check. No acceptance result claimed until settlement.
- **Fresh native release isolation incident:** The *other* Task swarm's A (TASK-A-EFFICIENCY, not first-swarm CPU-history A) launched an old release task.exe once to test environment isolation. WebView2 temp user profile DID NOT isolate Task's Tauri `app_local_data_dir()`; the owner's real process-icon cache changed and SQLite 0-byte WAL / SHM sidecars disappeared on a normal-ish open/close. Main SQLite size/mtime unchanged; no before-hash, so byte identity not proven, and WAL removal alone is not data loss evidence. The agent stopped, did not repair from guess and collected no footprint metrics. All relevant active workers were steered that **no further native release EXE may be launched using the owner's real Task application data**. Require a separate Windows user/VM or an explicitly verified test-only app-data-root override before accepting any native release measurement. Incident source: `docs/coordination/task-parity-20261101/lane-A-minimized-release-measurement.md`.
- **Per-session model audit:** Of 12 existing Task swarm sessions, first-swarm A and second-swarm F temporarily reported `variant:default`; supervisor changed both to the hard-pinned OpenCode Go key2 DeepSeek V4.1 Flash `max` model selection. Subsequent read confirmed 12/12 sessions `max` / account `zen-e48e89e45d7b`.
- **Cross-swarm multi-file staging arbitration:** Independent F detected an old 14-file performance patch which applies to only 13 files after the supervisor disk keeper fix. First A insisted the graph fast path must be followed by `A-graph-merge-enrichment.patch` to preserve CPU Utility/per-core measurements. The authoritative integrator was steered not to overwrite the disk fix or apply the patch wholesale. No integrated performance-archive patch claim was made.

## Second disk-history correction and post-correction regression

Source audit identified an additional all-null native generation defect in `src/components/performance-telemetry-keeper.tsx`: the old conditional skipped the disk history and capturedAt entirely if activePercent, readBytesPerSec and writeBytesPerSec were all absent. That could connect data over an unavailable generation. Updated the existing keeper to append exactly one observed generation (active%, read B/s, write B/s all NaN and capturedAt retained) for every live native physical disk in a changed snapshot. No synthetic samples or additional sampling timers. Updated the static negative check in `tests/disk-active-history.test.mjs`. `node --test tests/disk-active-history.test.mjs` **4 pass / 0 fail**, `pnpm exec tsc --noEmit` PASS, and the full current post-fix suite `node --test tests/*.test.mjs` **532 total / 529 pass / 3 intentional skip / 0 fail**. Evidence: `docs/coordination/task-parity-2026-11-01/SUPERVISOR-disk-final-node.log`. The independent B reviewer was steered to reread the latest keeper before settlement; no reviewer outcome was claimed yet.
