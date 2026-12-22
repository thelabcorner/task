# F — read-only next-slice audit (2026-11-01)

**Scope:** bounded read-only audit of the current canonical checkout
`C:\Users\slooshied\WebstormProjects\task`. No source file was modified, no
registry/IFEO value was touched, no process was started/stopped except the
already-running Taskmgr, and no git reset/clean/commit was performed. The
canonical `main` still has **no commits**; every source path is untracked.

> **Timestamped correction (2026-11-01 14:41-14:55 local):** the two disk UI
> defects in §3 were fixed after this audit's first read. Current
> `performance-telemetry-keeper.tsx` calls `appendPhysicalDiskActiveHistory`
> from new `src/lib/disk-active-history.ts`, which maps absent active % to NaN;
> `physical-disk-panel.tsx` now says "Active time". The unified patch therefore
> no longer applies as-is: only its keeper hunk fails. See §12 for exact
> verification and revised blockers.

## 1. Final integrated native capability mounts (verified paths)

`src-tauri/src/lib.rs` (SHA-256
`C788F653E573ADCA686CD145CED00A590320408164A17EBD4185F88D7BE842CC`):

| Capability | `mod` | Command wrapper | Handler |
| --- | --- | --- | --- |
| A composite Efficiency Mode | L31 | `get_process_efficiency_mode` L371, `set_process_efficiency_mode_exact` L383 | L546-547 |
| B CPU Sets | L27 | `get_process_cpu_sets` L310, `set_process_cpu_sets_exact` L322 | L542-543 |
| C per-PID GPU | L32 | `get_process_gpu_attribution` L355 | L545 |
| D WCT | L39 | `get_process_wait_chain` L338 | L544 |
| E dumps | L29 | `create_process_dump` L403 | L548 |

`src/components/process-inspector-tabs.tsx` (SHA-256
`56C48A05CA9F9E73508D51EA332BDC9C421FCDBF7860CC2B5F4D72ACE0AA0D23`):
imports L17-L21 and Overview mounts L189-L196 — Security, EcoQoS, Efficiency
Mode, Affinity, Dump, CPU Sets, WCT, GPU. There is **no Details tab and no
second process roster**. Each capability component is button-triggered; no
ambient sampler was added.

Exact verified command results remain in `docs/coordination/task-parity-20261101/`:
full lib 286 passed/0 failed/32 ignored, full Node 525/522/0/3, tsc 0, F
browser integration PASS, fresh test-owned native WebView2 UIA PASS. These are
source/dev-build evidence, not a signed installed beta.

## 2. Exact lane status (both swarms)

**This (earlier) swarm:** all tasks completed — A composite, B CPU Sets, C GPU,
D WCT, E dumps, F integration. `workingTaskCount: 0`.

**Later swarm** (`swr_k_cae9e9d75c363be3cad358a2e583c575c04e3734`):
- A history/CPU Utility — completed.
- B physical disk/GPU/network — completed; `physical_disk.rs` activePercent is
  already `100 − % Idle Time`, with optional `diskTimePercent`.
- C alternative composite — completed; its `process_eco_qos` apply/restore
  remains **unregistered** by arbitration.
- D Processes keyboard/ARIA — completed; no shared integration needed.
- F parity gate — completed; independent 13/13 gate, 61/61 mounted commands.
- **E Run New Task — still `running`** (`swt_b_5b7655b089e8d375359a1de08ef35baac4a67c04`,
  session `ses_swarm_swm_e69b063deffe9lskq4xENDSjeT_1`). Do not assume it is
  complete or safely integrable.

## 3. Known disk percent-vs-bytes defect (confirmed)

- `src/components/performance-telemetry-keeper.tsx` L47-L59:
  `const value = disk.activePercent ?? ((disk.readBytesPerSec ?? 0) + (disk.writeBytesPerSec ?? 0));`
  then writes it into `"disk:" + instance`, a **percent** series. A missing
  active-time observation therefore becomes a bytes/second value in a percent
  graph. This is the exact correctness bug.
- `src/components/physical-disk-panel.tsx` L58 labels the `active` column
  `"Disk time"`, but `activePercent` is Active time (`100 − % Idle`), not
  `% Disk Time` (queue-derived). Mislabel only; native value is correct.
- Native `src-tauri/src/physical_disk.rs` L31/L35/L212 is correct:
  `active_percent` from PDW `% Idle Time`; legacy queue-derived value is
  preserved separately as optional `disk_time_percent`.
- The unified performance patch adds a correct pure helper
  `src/lib/physical-disk-graph-parity.ts` that puts **NaN gaps** in the active
  series and never substitutes read/write bytes. It is **not applied**. It also
  does not touch `physical-disk-panel.tsx`, so the label defect would remain
  even after that patch.
- **Ownership:** the supervisor has explicitly reserved these two UI files for
  its own unit-semantics fix. F must not edit either file.

## 4. E Run New Task — independent review, not integrated

Present but unwired:
- `src/lib/run-task-request.ts` (1,536 B): `RUN_TASK_COMMAND = "run_new_task_ex"`,
  pure request normalization and receipt formatting.
- `src/components/run-task-dialog.tsx` (7,656 B) + CSS: portal dialog, inert
  background, focus trap, explicit working directory, explicit Administrative
  privileges checkbox, UAC cancellation message.
- `src-tauri/src/task_launch.rs` (18,083 B): `LaunchRequest` / `launch_request`
  L265; direct `Command::new(...).raw_arg(...)` (no shell) and elevated
  `ShellExecuteExW` with `runas` L209-L263.
- Tests: `tests/run-new-task.test.mjs` (5 Node cases), `scripts/ui-run-task.mjs`
  (simulated native; explicitly no real UAC/runas), plus 8 native
  `task_launch` tests.

**Not present:** `run_new_task_ex` is absent from `lib.rs` and from the handler
list. `src/app.tsx` still renders the old inline dialog at L1726 and invokes
the legacy `run_new_task` at L960/L965. The new dialog is imported nowhere.
Therefore the new working-directory/elevation flow is **inert**.

Security assessment of the reviewed source (positive): validation rejects empty
or oversized paths/arguments, control/NUL characters, embedded quotes, relative
or missing/non-directory working directories; direct launch uses `raw_arg`
without a shell; elevated launch is explicit-only, never a fallback after
direct denial; UAC cancellation returns an error and starts nothing; invalid
elevated requests are tested to avoid `ShellExecuteExW`/UAC. Remaining review
items before integration: (a) elevated path has no explicit existing-file check
and may rely on ShellExecute association/PATH semantics; (b) only the invalid
case is tested for `runas`, no real UAC prompt should ever be triggered by an
automated test; (c) `formatLaunchNotice` receipt separator should be checked for
UTF-8 correctness; (d) registering `run_new_task_ex` and replacing the inline
dialog changes shared `app.tsx` and needs an explicit ownership handshake.

**Status: blocked on later-swarm E ownership; do not register/mount yet.**

## 5. Unified performance optimization artifact — queued, not merged

- Source: `C:\Users\slooshied\WebstormProjects\task-perf-integration-staging-20261101\docs\task-performance-unified-20261101.patch.gz`
- Gzip 29,418 B SHA-256 `69C5F7E765D03E676F275A40DC0A0CE60820B88F1682A9E3FEF36314C7E752D7`
- Decompressed 111,506 B SHA-256
  `7AD520AC51A6674F69CF0A570C1E40C0A8350C5F8602F3E790D6A4539855E662`
- 14 files, +2,116/−45; read-only `git apply --check` against current canonical
  main **PASSED** on 2026-11-01.
- Touches: `scripts/ui-graph-history-parity.mjs`, `src-tauri/src/flight_archive.rs`,
  `src-tauri/src/lib.rs`, `src-tauri/src/monitor.rs`,
  `src-tauri/src/monitor_history.rs`,
  `src/components/performance-telemetry-keeper.tsx`,
  `src/lib/monitor-graph-hydration.ts`, new `native-evidence-*.ts`,
  new `physical-disk-graph-parity.ts`, and four tests.
- Isolated staging evidence: Rust 239/0/34 ignored; scoped frontend 553/0/3;
  tsc/build green; compact IPC React acceptance; CPU graph fastpath; SQLite
  pending journal. The report itself notes 1 known unrelated frontend failure
  and 44 Clippy errors in other lanes.

**Why not merged now:** the patch touches the two UI files reserved by the
supervisor, and files owned by later A/B; the current directive requires
ownership agreement and no source modifications in this turn. It also touches
our exclusive `lib.rs` (additive `get_device_evidence_since` only), so F must be
the applier once ownership is clear.

## 6. Release / GUI acceptance blockers (verified)

- Only `src-tauri/target/debug/task.exe` exists: 27,465,216 B, built
  2026-11-01 04:08:31 local, SHA-256
  `839CB99355816FAF82D3AAFBAF9419E965F0CAF2F5F0A13138A5565753BCA134`,
  **NotSigned**.
- No `src-tauri/target/release/task.exe` and no `src-tauri/target/release/bundle`.
- `dist` exists but is stale (index/assets 2026-10-31 22:03), not rebuilt after
  the final integration.
- Taskmgr is `C:\Windows\system32\taskmgr.exe` version **10.0.22621.6133**,
  PID 10944, started 2026-10-24; it was not launched, stopped, or inspected by
  F in this audit. No IFEO/registry value was touched.
- Fresh native WebView2 UIA evidence used a test-owned debug binary with a Vite
  dev server (`f-native-uia-final.log`), not a release or installed build.
- No signed installer, installed upgrade/uninstall, or Taskmgr GUI/numerical
  comparison exists. Release gate remains RED.

## 7. Whole-tree CPU / private-bytes budgets (existing evidence, not re-run)

`docs/task-native-footprint-2026-10-31.md` reports, on that build/session:
- Task+WebView2 CPU p50/p95 **0.8861% / 1.2701%**; private p50/p95
  **416.95 / 423.16 MiB**; working set p50/p95 **568.40 / 572.05 MiB**.
- Taskmgr private p50 **361.91 MiB**, working set p50 **695.82 MiB**.
- Native observer collection p50/p95 **34.288 / 41.753 ms**; observer
  normalized CPU 0.1355%.
- Caveats in that document: summed working sets double-count shared pages;
  observer cadence/run length differ; debug session, not release; no Taskmgr
  GUI equality.

The staging report's separate live sample (~322.7 MiB private; ~1.57% host CPU)
is also not a release/idle budget. **A post-integration, foreground/minimized/
release footprint measurement is still required.**

## 8. Verified next disjoint milestones

1. **Ownership handshake** (blocker): obtain explicit relinquish/ownership for
   `monitor_history.rs`, `monitor-graph-hydration.ts`, `flight_archive.rs`,
   `monitor.rs`, and the two disk UI files before applying the unified patch.
   Later-swarm E RunTask is active and disjoint; do not touch its files.
2. **Disk correctness (supervisor-owned):** remove the `activePercent ??
   (read+write)` fallback and fix the `"Disk time"` label to Active time. F must
   not edit these files; after the supervisor lands them, verify the active
   series contains only 0-100 % or gaps, never B/s.
3. **Unified performance patch (F):** after (1), apply in one serialized window,
   re-run full lib/Node/tsc, browser graph-history acceptance, and the React
   compact-IPC fixture; confirm no regression in the 900 ms sampler.
4. **E Run New Task (blocked):** review/accept the dialog + `launch_request`,
   add `run_new_task_ex` wrapper and mount in `app.tsx` only after later E
   finishes and ownership is explicit; keep legacy `run_new_task`; never run a
   real UAC prompt in tests.
5. **Native release acceptance:** build a release bundle, sign/install in an
   isolated disposable environment, run installed WebView2 UIA and Taskmgr
   matched-build comparisons; record hashes/timestamps.
6. **Budgets:** measure whole-tree CPU/private bytes in foreground, minimized,
   and release states with at least 20 readings; compare against the existing
   p50/p95 baseline.

## 9. Peer handoff recommendations

- To later F: keep the 13/13 parity gate and re-run after any merge; treat the
  unified patch as unmerged until ownership is released.
- To later A: confirm monitor_history/monitor-graph are frozen; do not accept a
  patch that relabels PDH Utility as CPU Time.
- To later B: accept the corrected native activePercent; the two UI files are
  supervisor-owned.
- To later E: finish/relinquish RunTask; do not register `run_new_task_ex` until
  the dialog and UAC behavior are reviewed.
- To supervisor: disk UI unit semantics are reserved; F will not edit them.

## 10. Later-swarm F independent confirmation (read-only)

Later F re-ran its gates on this exact tree, not inherited results:
- sparse-delta contract PASS (18 fields v3 vs TS 18, legacy 17);
- command coverage PASS: 55 mounted invokes / 166 reachable modules /
  62 declared / 62 registered (the dump control is now mounted and registered);
- F invariants 13/13; full Node 525/522/0/3; all six lane modules declared.
It independently confirmed D1/D2 and added:
- `diskTimePercent` currently has **zero references in `src/**`**, so the
  additive native field is dropped by the TypeScript layer even though the wire
  payload preserves it.
- D3 CPU Utility parity: `src/lib/a-cpu-history.ts` is unit-tested but has no
  importer in `src/**`; the Performance CPU graph remains Time-only, so on this
  23H2 build it differs from Taskmgr's frequency-weighted Utility. A's separate
  `A-performance-utility-ui.patch` (performance-workspace.tsx only) is the
  proposed UI switch and is **not applied**.
- D1/D2 are user-visible wrong numbers/labels that no current test fails, which
  is why they rank above microbenchmarks.

**Ownership:** the supervisor reserved the two disk UI files for the unit
semantics fix; F must not edit them. D3 is a separate front-end parity slice
(later A artifact), also not applied.

**Explicit blockers:** no source changes this turn; unified patch is queued only
(`git apply --check` passes); E RunTask is running and unregistered; release/
installed GUI and whole-tree budget acceptance remain RED.

## 12. Post-audit correction and current merge state (verified 14:55 local)

The disk unit defects were fixed **after** the initial audit read, so §3 and
§10 are superseded on those two points:

- `src/components/performance-telemetry-keeper.tsx` (mtime **14:41:55**, 7,722 B)
  now calls `appendPhysicalDiskActiveHistory(old["disk:"+instance],
  disk.activePercent, HISTORY)`. The new helper
  `src/lib/disk-active-history.ts` (796 B, 14:41:42) maps an absent percentage
  to NaN. The B/s fallback is gone. Exact current lines L47-L55.
- `src/components/physical-disk-panel.tsx` (mtime **14:41:52**, 5,185 B) now
  labels the column **"Active time"** (L58).
- Therefore D1 and D2 are **fixed in current main**; do not re-patch them.
  Both files were hot at 14:41 and are not relinquished to F.

**Unified patch is now stale on one file, not fully applicable:**

```
git apply --check task-performance-unified-20261101.diff
error: patch failed: src/components/performance-telemetry-keeper.tsx:8
error: ... patch does not apply        (exit 1)

git apply --check --exclude=src/components/performance-telemetry-keeper.tsx ...
(no output, exit 0)
```

So **13 of 14 files still apply**; the keeper hunk must be dropped/reconciled
with the new `disk-active-history.ts` behavior before an actual merge. Any
"apply-check passes" statement older than 14:42 is stale. The patch remains
staged/queued only.

**Still open after this correction:**
- `diskTimePercent` has zero references in `src/**`; B's additive wire field is
  still untyped/unconsumed by the frontend.
- `src/lib/a-cpu-history.ts` still has zero importers; the Performance CPU graph
  remains Time-only. A's separate `A-performance-utility-ui.patch` is still
  deferred.
- `run_new_task_ex` remains absent from `lib.rs`; `RunTaskDialog` is still not
  imported by `app.tsx`; later E RunTask is still officially `running`.
- Release/installed/Taskmgr-GUI and post-integration whole-tree budgets remain
  RED. No source or process mutation was made by F in this correction turn.

**Fresh read-only checks in this correction:**
- `node --test tests/*.test.mjs` -> **529 tests, 526 passed, 0 failed,
  3 skipped**.
- F invariant/protocol gate -> **13/13 passed**.
- `git apply --check` full patch -> exit 1 on keeper; with
  `--exclude=src/components/performance-telemetry-keeper.tsx` -> exit 0.
- File mtimes: keeper 14:41:55, panel 14:41:52, disk-active-history 14:41:42;
  monitor_history 03:37:04, a-cpu-history 03:32:54, monitor-graph 03:20:37
  (quiescent but still claimed by later A/B).

## 13. Later-B relinquish relay and merge decision

Later-swarm F relayed B's 14:47 answer verbatim:

- `src/lib/physical-disk-graph-parity.ts` (new file in the unified patch): B
  **relinquishes / does not claim it**; it is frontend graph/UX, outside B's
  native exclusive scope. F or D may own it.
- `src-tauri/src/physical_disk.rs`: B still owns it, but the staging patch does
  **not touch** the file; no B hunk will land. It is quiescent at 03:24:53 and
  B will not edit during a merge window.
- B makes **no acceptance claim** for the 14:41:55 keeper fix or new
  `src/lib/disk-active-history.ts`; only later F has source-reviewed it
  (NaN gap for absent %, measured 0 preserved, separate read/write series).
  It has **no independent second review**.
- `diskTimePercent`: zero `src/**` references; B accepts the Rust field and is
  **not asking** for a legacy `% Disk Time` UI. Leave it untyped unless a column
  is explicitly owned.
- Later A has **not answered** the relinquish request for
  `monitor_history.rs`, `monitor-graph-hydration.ts`, `a-cpu-history.ts`, or
  `performance-workspace.tsx`. Treat those four as **NOT relinquished**;
  quiescence is not consent.

**Current merge decision:** the unified patch remains **queued only**. Full
apply-check fails on `performance-telemetry-keeper.tsx`; excluding that file
leaves 13/14 applicable, but the patch still touches A's four unrelinquished
paths and the shared `flight_archive.rs`/`monitor.rs`. Do not apply any part
until A explicitly relinquishes (or the coordinator assigns those paths) and
the keeper hunk is rebased onto the 14:41 helper. No source edits were made.

## 14. Later-A consent and the hydration-merge hazard

Later A answered after §13 and relinquished:
- `src-tauri/src/monitor_history.rs` — yes, with the additive MetricFrame fields
  retained and `cargo test --lib monitor_history` rerun after merge.
- `src/lib/monitor-graph-hydration.ts` — yes, but the staged post-image is not
  sufficient; the measured-enrichment merge must be preserved.
- `src/lib/a-cpu-history.ts` — yes; do not delete/rename (deferred Utility data
  layer).
- `src/components/performance-workspace.tsx` — A never owned it; the optional
  Utility UI patch stays deferred.

**Critical reconciliation (independently verified):** current main
`src/lib/monitor-graph-hydration.ts` SHA-256
`916B8A8C2FDC6B992A462FA440BF3CAEAAB52AFF5A1BD315613E48E186A14C24` already
contains A's fixed enrichment branch at L120-L138:
`const logicalCpuUsage = ... ? old.logicalCpuUsage : point.logicalCpuUsage`,
`items.set(..., { ...point, logicalCpuUsage, cpuUtility, capturedMonoMs,
reducedCadence })`, and **no whole-point `continue`** in that branch. The
staging post-image had the old `continue` branch; current main does not.

`docs/coordination/task-parity-2026-11-01/A-graph-merge-enrichment.patch` now
**fails `git apply --check` against current main (exit 1)**, because that fix is
already applied. The unified patch's monitor-graph hunks only add
`appendMonotonic` and its early-return call; they do **not** replace the fixed
L120-L138 branch. Therefore the safe merge into *current main* is:

1. Use the unified patch with
   `--exclude=src/components/performance-telemetry-keeper.tsx` (13/14; the
   keeper is supervisor-owned and its hunk is stale).
2. Leave current main's fixed `monitor-graph-hydration.ts` branch in place; do
   **not** apply the already-applied A enrichment patch again.
3. Grep-verify `const logicalCpuUsage` exists and the per-core branch has no
   whole-point `continue`.
4. Run `node --test tests/a-cpu-history.test.mjs
   tests/monitor-graph-hydration.test.mjs` and
   `cargo test --lib monitor_history` through the OS mutex; A wants the applied
   result for read-only review.
5. Do not apply the optional `A-performance-utility-ui.patch` unless explicitly
   assigned; `a-cpu-history.ts` remains intentionally unimported.

This nuance does not authorize a merge in this read-only turn. The patch is
still queued, not merged; only the keeper hunk is stale, and the A enrichment
fix is already present in current main.

## 15. STOP condition and candidate merge manifest (read-only)

The 14-file unified patch **must not be applied wholesale**. Verified current
state:

- Full `git apply --check` fails on `performance-telemetry-keeper.tsx` (stale;
  supervisor-owned fix already in main at 14:41:55).
- `git apply --check --exclude=src/components/performance-telemetry-keeper.tsx --exclude=src-tauri/src/flight_archive.rs`
  -> **exit 0**. This is the 12-file candidate set.
- `flight_archive.rs` contains the `TASKPZ1` pending-journal/Zstd archive
  lifecycle optimization; the user explicitly reserved it for separate
  validation. It stays excluded. The archive lane now has **v2** (gzip 3,961 B;
  decompressed SHA-256 `DB25091D…0FBDD9`) which supersedes v1, applies only atop
  the unified staging checkout (+245/−22 in `flight_archive.rs`), and reports
  245/0/34 isolated Rust tests. It is queued, not merged; do not apply both
  versions. Canonical `flight_archive.rs` remains
  `39C2BA0D0366E3DC5603F8CD15F4B2067488BD387F9BF3529F8AA4736D1E894E`.
- `src/lib/physical-disk-graph-parity.ts` + its test are B-relinquished but now
  redundant with the supervisor's `src/lib/disk-active-history.ts`; exclude
  them too unless QA explicitly wants the standalone helper (another passing
  `--exclude` check).
- Current main `monitor-graph-hydration.ts` already has A's fixed branch:
  `const logicalCpuUsage` L124-L128, `items.set(point.sequence, {...point,
  logicalCpuUsage, cpuUtility, capturedMonoMs, reducedCadence})` L132-L138, and
  no whole-point `continue` there. `A-graph-merge-enrichment.patch` returns
  `git apply --check` **exit 1** against current main because it is already
  applied. Do not apply it again.
- `node --test tests/a-cpu-history.test.mjs tests/monitor-graph-hydration.test.mjs`
  -> **18 passed, 0 failed**. Current main's hydration enrichment is green.
- Archive lifecycle: not merged; user-owned validation pending.

**Candidate merge (still not executed):** 12 files excluding keeper and
`flight_archive.rs`; apply to a fresh main snapshot, then grep-verify the
hydration branch and run hydration/CPU tests. Alternatively drop the redundant
`physical-disk-graph-parity` helper/test for a 10-file candidate. Regenerate a
new patch artifact only after the supervisor/archive/owner handoffs are explicit;
have later F inspect every changed file before acceptance.

## 16. E Run New Task handoff — frozen but not integrated

Later E delivered a frozen, GREEN handoff (`docs/coordination/task-parity-2026-11-01/E-run-new-task-handoff-to-F.md`):
- `src-tauri/src/task_launch.rs` SHA-256 `F49D2773...D34B53`, 8/8 native tests.
- `src/components/run-task-dialog.tsx` SHA-256 `12F6D913...FF92`;
  `src/lib/run-task-request.ts` SHA-256 `6D2B53D3...A01F`.
- `tests/run-new-task.test.mjs` 5/5; `scripts/ui-run-task-dialog.mjs` mocked
  invoke, no real UAC/runas; tsc clean.
- `src/app.tsx` SHA-256 `0EB69910...2704`, still the legacy inline dialog;
  `run_new_task_ex` absent from `lib.rs` (`C788F653...42CC`).

**Not integrated:** app.tsx is shared with the live Chat host's independent
front-end parity work, and the audit directive remains read-only. Integration
requires the E wrapper, handler entry, and exact app.tsx replacement; keep the
legacy `run_new_task`; never trigger real UAC in tests. No E file was edited.




