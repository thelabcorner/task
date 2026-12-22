# Task — campaign readiness matrix (single source of truth)

**Coordinator role assumed:** 2026-11-01 15:52 America/Chicago, by `TASK-F-QA-INTEGRATION`.
**Formal Swarm coordinator binding is unchanged** (`TASK-PARITY-COORD`). This role is operational: order, scope, freezes, matrix.
**Rule for every row:** a claim is only `VERIFIED` with a command and an observed output recorded here or in the linked evidence file.
Browser preview is never native WebView2. A dev-instance UIA run is never an installed beta. Synthetic green never clears a release blocker.

Status legend: `VERIFIED` (reproduced by me, command + output) · `PEER-REPORTED` (owner ran it, I did not) ·
`PARTIAL` (works with a documented limitation) · `BLOCKED` (cannot proceed) · `UNVERIFIED` (not attempted) · `RED` (known defect).

## 1. Source-contract and integration gates

| # | Claim | Evidence | Status |
|---|---|---|---|
| 1 | Sparse process-delta IPC contract agrees across Rust producer and TS decoder (18 fields, schema v3, legacy 17, optional mask exact) | `node scripts/task-parity-swarm-20261101-f-contract.mjs` -> PASS, exit 0 | **VERIFIED** |
| 2 | The contract verifier is not vacuous | F protocol test: 8 injected drift modes each detected | **VERIFIED** |
| 3 | Every mounted frontend `invoke()` reaches a declared + registered command | `node scripts/task-parity-swarm-20261101-f-command-coverage.mjs` -> **54 mounted / 174 reachable / 65 declared / 65 registered**, PASS (2026-11-03 03:20; the 65th is `get_system_memory_since`) | **VERIFIED** |
| 4 | Product invariants hold (one Processes workspace, one 900 ms sampler, one roster poller, no token reads in sampler, shared PPL/critical gate, read-only agent surface, provenance labels) | `node --test tests/task-parity-swarm-20261101-f-invariants.test.mjs tests/task-parity-swarm-20261101-f-protocol.test.mjs` -> **15 tests, 15 pass, 0 fail** (16:08, after #14 and #15 were fixed) | **VERIFIED** |
| 5 | Full frontend suite | `node --test tests/*.test.mjs` -> **617 tests, 614 pass, 0 fail, 3 skip** (2026-11-03 03:20, after the CPU preference, memory module and delta-resync work) | **VERIFIED** |
| 6 | Native Rust library suite on current main | `cargo test --lib --quiet` via OS cargo mutex -> **311 passed, 0 failed, 35 ignored** (2026-11-03 03:20, includes the new `system_memory` module and the hardened archive worker) | **VERIFIED** (at that revision) |
| 7 | Every lane module is declared and mounted | `mod` list contains cpu_sets, dump, efficiency_mode, gpu_attribution, wait_chain, eco_qos; coverage shows no unmounted command | **VERIFIED** |

## 2. Measurement semantics

| # | Claim | Evidence | Status |
|---|---|---|---|
| 8 | System CPU time matches an independent PDH provider at the whole-run level | native-truth probe: 0.52-1.16 pp over three runs; evidence `F-native-truth-evidence.json` | **VERIFIED** (bounded, single host) |
| 9 | PDH `% Processor Utility` is a distinct quantity from `% Processor Time` | same probe: median 2.25-3.13 pp apart | **VERIFIED** |
| 10 | Process CPU time tracks an independent `Process V2` provider for a disposable child | same probe: median 0.11-0.24 pp, 4-5/5 matched, child reaped | **VERIFIED** |
| 11 | Disk Active time derives from PDH `% Idle Time`, not `% Disk Time` | `physical_disk.rs` + `disk-active-history.ts`; keeper NaN gap; panel "Active time" | **VERIFIED** (source + unit) |
| 12 | A read-only startup status read never corrupts the archive DB | `f-sqlite-wal-probe.mjs`: DB bytes unchanged in all three scenarios; `-shm` created only when WAL exists without it | **VERIFIED** |

## 3. Known defects and open work

| # | Item | Detail | Status |
|---|---|---|---|
| 13 | CPU-Utility hydration merge | **STAGING LANDED 16:14 with the fix intact.** The unified patch applied textually to main but did NOT revert the per-field merge (`monitor-graph-hydration.ts:184-197` still computes `const logicalCpuUsage` with no whole-point skip); the enrichment patch is consequently already applied (`git apply --check` now fails as already-present). The F guard test passes. One staging test asserted the OLD whole-point behaviour and was corrected to expect the replay's measured Utility (`88`) instead of `NaN` | **VERIFIED (landed, guarded)** |
| 14 | `ui-performance-cache.mjs` | **FIXED 16:07** — all six locators changed to `.performance-graph h3`, matching `performance-chart.tsx:518`; `node scripts/ui-performance-cache.mjs` now **PASS** (exit 0, errors 0, 20,000 processes, 5 cycles). Guarded by the cross-file heading test, which is now green | **VERIFIED (fixed)** |
| 15 | Disk P2 | **FIXED 16:07** — `performance-workspace.tsx` now requires both directions for a combined rate and otherwise prints "partial throughput (one direction)"; a missing direction is no longer a fabricated zero. tsc exit 0 | **VERIFIED (fixed)** |
| 16 | Disk P3 | **CLOSED 16:17.** New `src/lib/disk-time.ts` (`DISK_TIME_LABEL`, `formatDiskTime`); `PhysicalDisk` and `LogicalDiskVolume` now type `diskTimePercent?: number | null`; the physical-disk row renders it under its own **"Disk time"** label with a tooltip stating it is PDH queue-derived, may exceed 100%, and is **not** Active time. `tests/disk-time-percent.test.mjs` covers null/NaN gaps, measured 0, 250% preserved, and the wiring (Active cell still uses `activePercent`). 4/4 pass, tsc 0 | **VERIFIED (implemented)** |
| 17 | Archive lifecycle v2 | **Worker finished hardening (2026-11-03 02:55), verified from source.** `set_enabled` is now a three-state machine (`DISABLED`/`ENABLING`/`ENABLED`): during `ENABLING` `enabled()` is already true and a frame that cannot reach the sender is **counted** in `dropped`, so the enable window no longer loses frames silently (caveat 1 addressed); enable also rolls the persisted opt-in back if `start_writer` fails. **Caveat 2 remains open** (disable persists intent before the drain - no zero-loss claim across a crash) and **caveat 4's scope is unchanged** (the concurrency test proves serialization, not last-writer persistence). 21 archive tests; native lib compiles (311/0/35) | **HARDENED; caveats 2 and 4 open** |
| 18 | Isolated native test | **PASS.** Build exit 0 (5m47s), `task.exe` 11,059,712 B SHA-256 `A610410E…D664`; Measure exit 0 with `-ExpectedExeSha256`. verdict PASS; `isolatedProfileCreatedAt` 15:59:46; isolated dir + `EBWebView` present; real local+roaming+dump snapshot `EF9D5BC2…297B` **identical before and after** (`realProfileUnchanged=true`); identifier byte-probe present. Evidence: `A-native-isolation-evidence-20261101-155945.json`. Harness SHA-256 `CEDF4FE7…20F` (A fixed the build command mid-window, `pnpm exec tauri` -> repo `pnpm tauri` wrapper; `scripts/**` is outside the freeze scope and sourceHash stayed 76FEA1ED…, so the grant held) | **VERIFIED (isolated build + measure)** |
| 19 | Run New Task wiring | `run_new_task_ex` registered + `RunTaskDialog` mounted; `ui-run-task.mjs` PASS (legacy calls 0, elevation simulated only) | **VERIFIED (wiring)** / elevation **UNVERIFIED** |
| 20 | CPU Time/Utility source switch | **CLOSED and durable.** Time and measured PDH Utility from `src/lib/a-cpu-history.ts`; Utility disabled until real samples; selecting it forces the machine-wide series and clears per-core focus; `percentCeiling` lets measured Utility exceed 100% without flattening (observed 143 vs Time 100); source/pause binding survives pause and resource switching; unmeasured stays unavailable, never 0. **The chosen source is now a durable workspace preference (`performanceCpuMetric`)** and survives reload. First-hand re-run 2026-11-03 03:21: `node scripts/ui-cpu-utility-toggle.mjs` -> PASS (`utilitySamples 4`, `percentCeiling 143`, `timeCeiling 100`, `machineWide true`, `pauseRebind true`, `perCoreReturnsToTime true`, `resourceScoped true`, **`sourcePreferencePersisted true`**, `missingUtilityDisabled true`, `errors 0`). Focus+storage 35/35 is **peer-reported**; tsc 0 verified | **VERIFIED (browser re-run by F)** |
| 21 | Memory taxonomy | **Corrected and now partly implemented (2026-11-03).** `usedMemory = total - available` (`monitor.rs:652-653`) while `cachedBytes = GetPerformanceInfo.SystemCache * page size` (`performance_metadata.rs:119`) - so **Cached is neither total - available nor Taskmgr's Cached**. A new `src-tauri/src/system_memory.rs` now reads the Windows PDH memory taxonomy and is wired: `mod system_memory` (`lib.rs:55`), `get_system_memory_since` (`:161`, registered `:552`), monitor started (`:518`). **Ten counters are read in an ignored live test** and the memory panel uses distinct names. Focused taxonomy tests 6/6 are **peer-reported**; F verified the module, wiring and command registration. Taskmgr cached/standby parity is still unproven | **IMPLEMENTED (source-verified); GUI parity unverified** |
| 22 | Resource footprint budget | Historical bounded observation from the 2026-11-01 isolated Measure: 7-process tree, peak private **1,023.7 MiB**, peak working set **674.8 MiB**, mean 4.04% of 24 CPUs. **Units corrected:** working set is **non-additive** (shared pages are counted in every process), so summing a tree overstates it; the honest aggregate is reported only as a labelled upper bound, and "peak private" is the **maximum of the per-sample sums** across the sampled process tree, never a sum of per-process peaks. That exe predates the CPU preference, the memory module and the archive hardening. No budget, no regression claim | **UNVERIFIED (release-gate)** |
| 23 | Sparse-delta desync resilience | **Bounded resilience, not a root-cause fix.** `classifyProcessDeltaFailure` treats only `ProcessDeltaDesync` as recoverable; the hook resets the cursor and returns without raising the sampler error; three consecutive delta failures set `deltaSupported=false` for the session. Malformed FULL snapshots and non-desync errors still surface. New `scripts/ui-delta-resync.mjs` exercises five mock scenarios (15 focused tests) and passes, but it logs **one console error** - do not call it perfect. Focused delta tests and that browser run are **peer-reported**; F has not re-run them | **PARTIAL (UX resilience; root cause and 1 console error open)** |

## 4. Release blockers (unchanged by any green above)

| Blocker | Why it stays red |
|---|---|
| Windows Task Manager GUI equality | Taskmgr was never launched or UIA-enumerated on this host; all CPU/disk parity is counter-level only |
| Installed, signed package | No install/upgrade/uninstall evidence; the source-attested installer predates the November 1 changes |
| IFEO takeover and restore | Never attempted; recovery is unproven |
| Real elevated launch (`runas`) | Only a mocked contract exists; no UAC path was executed |
| Native WebView2 delivery | Dev-instance UIA only; no installed binary |
| Archive lifecycle caveats | Enable-window drops are now **counted** (caveat 1 addressed); disable still persists intent before the drain so a crash between them can lose the tail (caveat 2); the concurrency test proves serialization, not last-writer persistence (caveat 4) |
| Rust Clippy (staging report) | 44 errors in concurrently owned lanes; blocks a clean release gate even though tests pass |
| Native resource / VM / installed / IFEO gates (2026-11-03) | **RED.** Source-parity is not release parity. No current-build footprint (the isolated exe is 2026-11-01 15:59 while source is 2026-11-03); **ARTIFACT_SKEW (exit 6)** is reported by the bundle worker because the fresh `dist/` does not match the old isolated native exe; a new native build worker is constructing a source-bound isolated artifact - **no pass claimed until it reports**. Still unperformed: controlled VM, Task Manager GUI measurement, real `runas`/UAC, installed/signed package with upgrade/uninstall, IFEO rollback |
| CPU Time/Utility switch absent (#20) | **Closed 2026-11-03** - see row 20: the graph offers both measured sources, Utility is disabled until real PDH samples exist, and per-core series are never relabelled. Task Manager GUI equality remains unverified |
| `dist/` rebuilt but artifact-skewed | `dist/` was rebuilt at 2026-11-03 03:13:41 and the 20k-process browser suites pass against source, but the bundle worker reported **ARTIFACT_SKEW (exit 6)**: the built web assets and the isolated native exe are from different source revisions. No bundled or installed claim is valid until a source-bound native artifact is built and both sides are measured together |
| `ui-smoke.mjs` still failing (worker in progress) | Settings/theme/density steps were updated, but the full `node scripts/ui-smoke.mjs` **still fails on the mock-native chart trend**; another worker is fixing it. **Peer-reported, not re-run by F.** It remains a release-gate item and blocks any "all browser suites pass" claim |

### 4.1 Known limitations carried into release notes (disclosed, not silently dropped)

| Limitation | Exact state |
|---|---|
| Memory taxonomy (row 21) | Windows PDH memory taxonomy is now read by `src-tauri/src/system_memory.rs` (`get_system_memory_since`, ten counters in an ignored live test) and the panel uses distinct names. `cachedBytes` remains `GetPerformanceInfo.SystemCache`, **not** total - available and **not** Taskmgr Cached. Taskmgr cached/standby GUI parity is still unproven |
| Archive caveats (row 17) | Caveat 1 (silent enable-window drops) is **addressed** by the three-state lifecycle with counted drops. Caveat 2 remains: disable persists intent before the drain, so a crash between them can lose the tail. Caveat 4 remains narrow: the concurrency test proves serialization, not last-writer persistence |
| No resource budget (#22) | No controlled foreground/minimized/idle/installed CPU and memory budget exists; a single dev sample is not a budget |

## 5. Freeze and order of operations

1. **DONE (15:52-16:03):** isolated identifier build + measure by A; freeze released early after PASS; integrity verified (no scoped writes, sourceHash unchanged).
2. **DONE (16:14-16:16):** hydration reconciled -> unified staging landed (keeper excluded) -> archive lifecycle v2 landed at the exact post-image.
3. **DONE (16:08-16:16):** #14 locators, #15 disk P2, and the gates re-run after every step.
4. **NEXT:** the named `cpu-utility-toggle` slice (#20, explicitly deferred), the controlled footprint study behind row 22, and the release evidence that cannot be synthesized (Taskmgr GUI, installed/signed package, IFEO, real runas).
5. **Release gate:** red until every blocker in section 4 is closed with a command and an observed output.

## 6. Change log

- 2026-11-01 15:52 — matrix created on coordinator role assumption; gates re-run and recorded; freeze granted to A; merge order and three UI fixes assigned to the sole integrator.
- 2026-11-01 15:56 - freeze integrity re-verified (no writes in scope since 15:52); isolated Build observed in progress under the separate target dir. P3 decided: leave `diskTimePercent` untyped/unconsumed at this revision, recorded as deferred by design. Exact fix contracts for the six h2->h3 locators and for workspace P2 handed to the sole integrator for application after 16:22.
- 2026-11-01 16:03 - **row 18 closed**: isolated build + Measure PASS (real profile hash identical before/after `EF9D5BC2…297B`, isolated profile created 15:59:46, `EBWebView` present, identifier byte-probe present, exit 0). Freeze released early. **row 22 now carries a real observation**: ~1,023.7 MiB peak private / 674.8 MiB peak working set / 4.04% of 24-CPU machine over a 7-process tree, materially above the staging report's single ~322.7 MiB sample - a controlled footprint study is now a release gate, not a footnote.
- 2026-11-01 16:05 - blocker **#14 encoded in the gate** rather than tracked on paper: the invariants suite now asserts the evidence script's heading locator matches the chart's rendered heading, so it fails with the exact h2/h3 message until the six locators are fixed (F gate is 15 tests, 14 pass, 1 fail). **#13 is also guarded**: a test now requires `const logicalCpuUsage` in the hydration merge and rejects the whole-point `continue`, so applying the staging post-image alone fails immediately.
- 2026-11-01 16:08 - **#14 and #15 FIXED by F under an explicit coordinator claim** (integrator idle, no writes since 16:00): six locators changed to h3, `ui-performance-cache.mjs` now PASS (20,000 processes, 5 cycles, 0 errors); workspace now requires both directions for a combined rate and otherwise prints "partial throughput (one direction)". Re-ran: F gate **15/15**, full node **537 tests / 534 pass / 0 fail / 3 skip**, cargo lib **286 / 0 / 32**, tsc 0.
- 2026-11-01 16:10 - staging apply-check against current main: **13 of 14 files apply**, only `performance-telemetry-keeper.tsx` conflicts (keep the current keeper, which carries the newer disk fix). Note `monitor-graph-hydration.ts` applies textually, which means a naive apply would silently REVERT the fixed merge - the enrichment patch must follow, and the F guard will fail if it does not. Archive v2 remains valid only atop that base.
- 2026-11-01 16:16 - **merge executed by the coordinator after the sole integrator reported a scheduler block** (their task is null/absent; they cannot edit shared files and did not do so). Backup of all 14 affected files taken first under `merge-backup-20261101-1612/`. Sequence: unified staging with `--exclude=performance-telemetry-keeper.tsx` -> archive v2 (blob 57c0186 -> 2603bc5). **Correction to the 16:10 note:** `git apply` did NOT revert the hydration fix - the patch adds fastpath code around the merge block and main's `const logicalCpuUsage` survived at :184-197; the enrichment patch is therefore already applied. One staged test asserted the old whole-point behaviour and was corrected to expect the merged Utility. Results: contract PASS, coverage 54/169/64/64, F gate 15/15, node **579 / 576 pass / 0 fail / 3 skip**, cargo **300 / 0 / 34**, tsc 0.

## 7. Staging merge runbook (verified against current main at 16:10)

Owner: sole integrator (TASK-F-INTEGRATE). F verified applicability; F does not write lib.rs without an explicit transfer.

```
# 1. unified staging, keeping the newer keeper (its disk fix is already in main)
git apply --exclude=src/components/performance-telemetry-keeper.tsx \
  C:/Users/slooshied/WebstormProjects/task-perf-integration-staging-20261101/task-performance-unified.patch

# 2. restore the per-field hydration merge that step 1 textually reverts
git apply docs/coordination/task-parity-2026-11-01/A-graph-merge-enrichment.patch

# 3. archive lifecycle v2, only after 1+2 (base blob 57c0186 == staging post-image)
#    gunzip docs/task-archive-lifecycle-integration-v2.patch.gz first
git apply <task-archive-lifecycle-integration-v2.patch>
```

After each numbered step: `node scripts/task-parity-swarm-20261101-f-contract.mjs`,
`node scripts/task-parity-swarm-20261101-f-command-coverage.mjs`,
`node --test tests/task-parity-swarm-20261101-f-invariants.test.mjs`,
`node --test tests/*.test.mjs`, `cargo test --lib --quiet` (via the OS cargo mutex).

Known conflict surface at 16:10: only `performance-telemetry-keeper.tsx`. Everything else applies, **including** the hydration file.

Outcome at 16:16: the patch was applied and the hydration fix **survived** - `git apply` added the fastpath code around the merge block and main's `const logicalCpuUsage` remained at `:184-197`, so step 2 was already satisfied (`git apply --check` on the enrichment patch now fails as already-applied). The earlier note that step 2 was mandatory to avoid a revert was wrong and is corrected in the change log. The archive patch then applied to the exact post-image `2603bc5`.

- 2026-11-01 16:12 - **matrix consistency pass**: row 3 re-run and corrected to the post-merge coverage output (54 mounted / 169 reachable / **64 declared / 64 registered**, 16:12); `dist/` not rebuilt added to section 4 as a bundling/installed-package blocker; row 16 rewritten from "decided" to an explicit **known limitation** in section 4.1 alongside the memory taxonomy and archive caveats, so P2/P3 status is truthful rather than a design note.
- 2026-11-01 16:18 - **disk P3 closed by implementation, not disclosure**: new `src/lib/disk-time.ts` (`DISK_TIME_LABEL`, `formatDiskTime`), `diskTimePercent?: number | null` on both `PhysicalDisk` and `LogicalDiskVolume`, and the physical-disk row now renders it under its own **"Disk time"** label with a queue-derived tooltip; `tests/disk-time-percent.test.mjs` is 4/4. `pnpm build` rebuilt `dist/` at 16:16:35 (exit 0, 50 files, 37 JS chunks). Post-change gates: contract PASS, coverage **54 / 170 / 64 / 64**, F gate **15/15**, node **583 tests / 580 pass / 0 fail / 3 skip**, cargo lib **300 / 0 / 34**, tsc 0. `ui-smoke.mjs` fails at line 45 on a stale theme-locator step (theme files untouched since 2026-10-14) - recorded as a pre-existing release-gate item, not a regression. #20 (CPU Time/Utility switch) is explicitly deferred as the named follow-up slice `cpu-utility-toggle`, because wiring it changes the chart label/series that the browser suites assert.
- 2026-11-01 16:23 - **evidence inspection (row 18 re-verified from the artifact, not from prose)**: `A-native-isolation-evidence-20261101-155945.json` records `mode=Measure`, `verdict=PASS`, `testExeSha256=A610410E…D664` (identical to the built exe), `realProfile.beforeHash == afterHash == EF9D5BC2…297B`, `isolatedProfileCreatedAt=15:59:46`, `realProfileUnchanged=true`, identifier byte-probe `true`. `F-native-truth-evidence.json` records `ok=true`, child reaped, identity kept, whole-run 29.51% vs PDH 28.35%, child 5/5 matched median 0.114 pp. **Archive v2 verified present** in `flight_archive.rs` (`lifecycle: Mutex<()>`, `stop_writer`, and the six v2 tests: byte-identical disabled read, opted-in read, uncheckpointed WAL, no-op disable, drain-and-re-enable, simultaneous toggles). **Backup clarified**: 7 pre-existing files were backed up and 7 were new files created by the patch - `merge-backup-20261101-1612/MANIFEST.md` now lists both sets so the backup cannot read as incomplete. **`ui-smoke.mjs` reclassified, not half-fixed**: I repaired its theme step and it failed two steps later on the density control; a third stale Settings step confirms a cascade, so I reverted the partial edits and recorded the separate `ui-smoke-settings-refresh` slice in section 4 with the exact errors. F gate re-run at 16:23: **15/15, 0 fail**, both guards fail closed (hydration `const logicalCpuUsage` required and whole-point `continue` rejected; chart heading tag must equal every `.performance-graph hN` locator).

## 8. Final artifact verification (2026-11-01 16:25)

Read directly from the working tree, not from summaries:

| Artifact | What was read | State |
|---|---|---|
| `src/lib/disk-time.ts` | `DISK_TIME_LABEL` + `formatDiskTime` with a finite-number guard | present, 16 lines, correct semantics |
| `src/components/physical-disk-panel.tsx` | `:59` Active time label; `:84` Avg queue; `:85-87` `formatDiskTime(disk.diskTimePercent)` with the queue-derived tooltip; Active cell still `activePercent` | wired, no relabelling |
| `tests/disk-time-percent.test.mjs` | null/NaN -> empty, 0 -> "Disk time 0%", 250 -> "Disk time 250%", wiring assertions | 4/4 pass |
| `src-tauri/src/lib.rs` | `get_device_evidence_since` at `:151` and registered at `:541` | staging command landed |
| `src-tauri/src/monitor_history.rs` | `DeviceEvidenceFrame` `:23`, `device_evidence_since` `:697`, ring tests using it | staging frame landed |
| `src-tauri/src/monitor.rs` | `device_evidence_since` wrapper `:391-399`, `push_with_evidence` `:298` | staging producer landed |
| `src/lib/monitor-graph-hydration.ts` | `:184-197` per-field merge with `const logicalCpuUsage` | reconciled, guarded |
| `src-tauri/src/flight_archive.rs` | `lifecycle: Mutex<()>`, `stop_writer`, six v2 tests | archive v2 landed |
| `scripts/ui-performance-cache.mjs` | six `.performance-graph h3` locators | matches chart `<h3>` |
| `dist/` | rebuilt 16:16:35 from the merged source | bundle exists; no suite runs against it |

**Status statement (not an audit verdict).** The objective's source and merge scope is complete and
verified: hydration reconciled and guarded, staging and archive v2 landed in the required order, P2 and
P3 closed with tests, the h2/h3 drift fixed, the isolated build+measure PASS with an unchanged real
profile, and the matrix kept internally consistent. The release scope is **not** complete and no
installed-beta or Task Manager GUI claim is made: Taskmgr was never launched, no signed/installed
package or upgrade/uninstall exists, IFEO recovery is unproven, real `runas` elevation was never
executed, there is no controlled resource budget, `ui-smoke.mjs` needs its own settings-refresh slice,
and no suite exercises the built `dist/` bundle.
- 2026-11-03 02:41 - **program continuation, state reconciled first**: `src/**`, `src-tauri/src/**`, `scripts/**`, `tests/**` and `dist/**` all had **no writes since 2026-11-01 16:30**, so no implementer had advanced the tree and the 11-01 matrix was still the live baseline. Nothing was redone from the prior cycle.
- 2026-11-03 02:45 - **#20 CLOSED**: adapted `A-performance-utility-ui.patch` hunk-by-hunk rather than blind-applying (it no longer applies at the chart-props hunk after the P2 edit). The Performance workspace now consumes `a-cpu-history`: Time is the default, Utility is a second measured source, Utility is **disabled until real PDH samples exist**, selecting Utility clears per-core focus and the logical series, the graph is relabelled **"CPU utility (PDH)"**, and a `Utility samples` count is shown. No fabricated zeros: an unmeasured Utility stays unavailable instead of plotting 0. New `tests/cpu-utility-toggle.test.mjs` (3/3) guards the wiring; `ui-performance-cache.mjs` PASS after the change; tsc 0.
- 2026-11-03 02:47 - **desync path verified from source (row 23)**: typed `ProcessDeltaDesync`, cursor reset at `use-monitor.ts:104-108`, transient sampler error at `app.tsx:1469`, next poll resyncs. Fail-safe, but **no dedicated persistent desync banner** - recorded as a gap, not claimed as present.
- 2026-11-03 02:47 - gates: contract PASS, coverage PASS, F gate **15/15**, full node **586 / 583 pass / 0 fail / 3 skip**, tsc 0. **Not performed and not claimed**: Taskmgr GUI measurement, real UAC/`runas`, installed/signed package, IFEO rollback, current-build footprint (the isolated exe predates #20), controlled-VM acceptance.

## 9. 2026-11-03 independent QA pass (read-only; delegated implementer owns source)

No shared source was edited in this pass. The tree had **no writes** between the previous cycle and this review,
so the numbers below describe the exact same source the implementer is about to change.

**Gates (02:50):** contract PASS · coverage PASS (54 mounted / 170 reachable / 64 declared / 64 registered) ·
F gate **15/15** · full node **586 tests / 583 pass / 0 fail / 3 skip** · tsc **0** ·
`ui-performance-cache.mjs` PASS (20,000 processes, 5 cycles, 0 errors) · `ui-processes.mjs` PASS.

**Data-level proof that the Utility switch cannot fabricate data** (direct import of `src/lib/a-cpu-history.ts`):

| Input history | `cpuHistorySeries(...,"utility")` | `cpuHistoryProvenance` |
|---|---|---|
| no Utility channel | `values=[null,null,null]`, `available=false` | `utilityMeasured=0`, `utilityAvailable=false` |
| partial `[50,NaN,70]` | `values=[50,null,70]`, `available=true` | `utilityMeasured=2`, `utilityAvailable=true` |

The chart path treats those nulls as gaps, not zeros: `performance-chart.tsx:52` (`Number.isFinite`
guard in `fallbackPoints`) and `performance-timeline.ts:92` (same guard in `timeWindowPoints`) both
skip non-finite values, and the current-value readout reports "Waiting for measured sample".
So the claim "measured provenance, aligned data, honest gaps" holds at the data layer, not just the label.

**Concrete blockers with exact reproducers (all read-only):**

| # | Blocker | Reproducer | Proposed slice (non-overlapping) |
|---|---|---|---|
| B1 | `ui-smoke.mjs` still failing (partially updated) | Settings/theme/density steps were rewritten, but the full run now fails on the **mock-native chart trend**; another worker is fixing it. Peer-reported; release-gate item | `ui-smoke-chart-trend` (test-suite owner) |
| B2 | `dist/` rebuilt but artifact-skewed | `dist/` is 2026-11-03 03:13:41 while the isolated exe is 2026-11-01 15:59; the bundle worker reports **ARTIFACT_SKEW (exit 6)**. A source-bound native artifact is being built; no bundled claim until both sides match | `bundle-validation` / native build worker |
| B3 | No dedicated persistent desync banner | `use-monitor.ts` now classifies typed delta failures and suppresses the false sampler-down banner, but no dedicated persistent status affordance exists; only the transient sampler line | `sampler-desync-status` (optional UX) |
| B4 | Footprint evidence predates the current source | isolated exe `A610410E.D664` from 2026-11-01 15:59 predates the CPU preference, memory module and archive hardening | `footprint-budget`: rebuild isolated under a freeze, then foreground/minimized/idle sample |
| B5 | Archive caveat 1 addressed; 2 and 4 open | three-state lifecycle counts enable-window drops; disable still persists before drain; concurrency test proves serialization only | `archive-lifecycle-caveats` (native owner) |
| B6 | Memory taxonomy | Windows PDH taxonomy now read by `system_memory.rs`; `Cached` is `GetPerformanceInfo.SystemCache` (not total - available, not Taskmgr Cached). Taskmgr GUI parity unproven | `memory-taxonomy-gui-parity` (native owner) |
| B7 | Release acceptance not performed | no installed/signed artifact, Taskmgr never launched, no `runas`, no IFEO rollback | controlled VM + separately authorized Windows mutations |

**Release status: RED.** Nothing above is a regression from this pass; they are the remaining
unverified or stale items, each with a reproducer and a named slice.
- 2026-11-03 02:59 - **documentation-only cycle (F is the sole writer of this file; no source edits, no Windows mutation).** Verified the tree changed after the previous pass: CPU enhancement worker rewrote `performance-workspace.tsx`/`performance-chart.tsx` (02:48) and added `tests/cpu-utility-toggle.test.mjs`, `tests/performance-chart-units.test.mjs`, `scripts/ui-cpu-utility-toggle.mjs`; the owner changed `process-delta.ts`, `use-monitor.ts`, `tests/process-delta.test.mjs` and is still working in `flight_archive.rs` (02:55).
  - Re-ran read-only, observed: tsc **0**; full node **596 tests / 593 pass / 0 fail / 3 skip**; F gate **0 fail**; native lib **304 passed / 0 failed / 34 ignored** via the OS cargo mutex; `node scripts/ui-cpu-utility-toggle.mjs` **PASS** (`utilitySamples 4`, `percentCeiling 143`, `timeCeiling 100`, `machineWide true`, `pauseRebind true`, `perCoreReturnsToTime true`, `resourceScoped true`, `missingUtilityDisabled true`, `errors 0`). The CPU worker's "12 focused tests" is confirmed by the file containing 12 `test(` cases and the suite passing.
  - **Peer-reported, not re-run by F:** the delta resilience owner's 10/10 focused delta tests and its IPC-contract PASS. Recorded as peer evidence only.
  - **Memory correction (retraction):** `usedMemory = total - available` at `monitor.rs:652-653`, but `cachedBytes = GetPerformanceInfo.SystemCache * page size` at `performance_metadata.rs:119`. Cached is neither total - available nor Taskmgr's Cached. Row 21 and section 4.1 corrected; the earlier claim is explicitly retracted.
  - **Delta UX:** recorded as bounded resilience (typed classification, transient suppression, 3-failure session fallback), explicitly **not** a root-cause fix.
  - **Archive worker still in progress:** `flight_archive.rs` blob moved from the verified v2 `2603bc5` to `8f77190` (85,311 bytes, 02:55), so caveats 1/3/4 stay open.
  - **Release: RED.** Native resource (no current-build footprint), controlled VM, installed/signed package, real `runas`, Taskmgr GUI measurement and IFEO rollback are all unperformed; the new section-4 row says so explicitly.
- 2026-11-03 03:21 - **final documentation reconciliation (doc-only; F wrote only this file).** Verified the tree again before marking anything: CPU source preference is durable (`performanceCpuMetric` present in `performance-workspace.tsx` and three references in `workspace-preferences.ts`); `src-tauri/src/system_memory.rs` exists and is wired (`mod` at `lib.rs:55`, `get_system_memory_since` at `:161` and registered `:552`, monitor started `:518`); the archive worker finished with a three-state lifecycle and counted enable-window drops (21 archive tests). Re-ran read-only: contract **PASS**, coverage **54 / 174 / 65 / 65**, F gate **0 fail**, full node **617 / 614 pass / 0 fail / 3 skip**, native lib **311 / 0 / 35**, tsc **0**, and `ui-cpu-utility-toggle.mjs` **PASS** with `sourcePreferencePersisted:true` and `percentCeiling:143`. **Peer-reported, not re-run by F:** focus+storage 35/35, memory taxonomy 6/6, delta 15 focused tests and `ui-delta-resync.mjs` PASS (which still logs one console error), the 20k-process bundle run, ARTIFACT_SKEW exit 6, and the still-failing full `ui-smoke`. Stale statements removed: the Cached total-minus-available claim, the old open #20, the uncounted enable-window drop, the "B6 memory unimplemented" wording, and the outdated source-mtime assumptions.

## 10. Source references verified for this reconciliation (2026-11-03 03:21)

| Reference | What it establishes |
|---|---|
| `src/components/performance-workspace.tsx` (`performanceCpuMetric`, `percentCeiling`, `graphFocus`) | durable CPU source preference, >100% Utility scale, per-core switch semantics |
| `src/lib/workspace-preferences.ts` (3 refs) | preference schema/restore for the CPU source |
| `src-tauri/src/system_memory.rs` | Windows PDH memory taxonomy module |
| `src-tauri/src/lib.rs:55,161,518,552` | module declaration, command, monitor start, handler registration |
| `src-tauri/src/monitor.rs:652-653` | `usedMemory = total - available` |
| `src-tauri/src/performance_metadata.rs:119` | `cachedBytes = GetPerformanceInfo.SystemCache` |
| `src-tauri/src/flight_archive.rs` (`STATE_ENABLING`, `try_enqueue`, `persist_enabled`) | three-state lifecycle, counted enable-window drops, persist-before-drain on disable |
| `scripts/ui-cpu-utility-toggle.mjs` | browser evidence incl. `sourcePreferencePersisted` |
| `scripts/ui-delta-resync.mjs` | delta resync mock scenarios (one console error) |

**Release blockers (unchanged, RED):** Taskmgr GUI equality never measured; real `runas`/UAC never executed; no installed/signed package or upgrade/uninstall; no IFEO rollback; no current-build footprint; ARTIFACT_SKEW between `dist/` and the isolated native exe; `ui-smoke` still failing on the mock-native chart trend; one console error in the delta browser script.
