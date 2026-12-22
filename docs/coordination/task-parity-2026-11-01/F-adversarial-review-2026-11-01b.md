# F — adversarial read-only review: disk units, CPU Utility vs Time, latest A–E integration

**Date:** 2026-11-01 (America/Chicago) · **Lane:** F (independent QA) · **Mode:** READ-ONLY
**Checkout:** `C:\Users\slooshied\WebstormProjects\task` · **No source edit, no IFEO, no process action, no install, no agent mutation.**
**Peer ledger reviewed:** `docs/coordination/task-parity-20261101/F-integration-ledger.md` (268 lines, incl. §8 decisions, §10 final verification, §11 later-swarm QA).

## 0. Gate status at this revision (re-run, not inherited)

```
node scripts/task-parity-swarm-20261101-f-contract.mjs            PASS  18 fields v3 == TS 18, legacy 17
node scripts/task-parity-swarm-20261101-f-command-coverage.mjs    PASS  55 mounted / 166 reachable / 62 declared / 62 registered
node --test tests/task-parity-swarm-20261101-f-*.test.mjs         13 pass / 0 fail
node --test tests/*.test.mjs                                      525 tests, 522 pass, 0 fail, 3 skip
```

`mod` declarations confirm every lane module is wired: `process_cpu_sets`, `process_dump`,
`process_efficiency_mode`, `process_gpu_attribution`, `process_wait_chain`, `process_eco_qos`.
No unmounted command remains: the dump control that earlier reported `create_process_dump`
as inert is now mounted and registered. **No regression from A–E integration was detected.**

## 1. CONFIRMED DEFECT — disk history conflates percent with bytes/second

`src/components/performance-telemetry-keeper.tsx:47`

```ts
const value = disk.activePercent ?? ((disk.readBytesPerSec ?? 0) + (disk.writeBytesPerSec ?? 0));
```

* `disk.activePercent` is a percentage; `read + write` is bytes/second. The keeper writes the sum into
  `disk:<instance>`, which is the series `performance-workspace.tsx:268` titles
  **"Physical disk active time"** and plots on a percent axis.
* So when PDH Active time is unavailable but throughput is measured, the chart displays a byte rate
  as a percentage.
* `?? 0` additionally fabricates a measured zero read/write where the counter is actually missing.
* The same block already writes correct separate series at `:50-59` (`disk:read:`, `disk:write:`, `time:disk:`),
  so the fix is local and does not change data shape.

The corrected pattern already exists in the optimization staging snapshot:
`task-perf-integration-staging-20261101/src/lib/physical-disk-graph-parity.ts`
(per-unit series, `Number.NaN` gaps, monotonic `capturedAt` rejection of reused clocks).

**Low-regression fix (proposal, not applied by F)**

```ts
// :47
const value = disk.activePercent === null ? Number.NaN : disk.activePercent;
// :48 keep appending when the disk is known so an outage becomes a gap, not a dropped point
if (disk.activePercent !== null || disk.readBytesPerSec !== null || disk.writeBytesPerSec !== null) { … }
```

**Tests that must accompany it**

1. `activePercent = null`, `read = 5e7`, `write = 0` → `disk:<instance>` is `NaN`, `disk:read:` is `5e7`.
2. `activePercent = 0` stays a measured `0` (not null, not dropped).
3. All three null after a prior valid sample → a `NaN` gap is appended, not a skipped point.
4. Graph label stays "Physical disk active time" and the percent axis receives only percentages.

**Ownership:** `performance-telemetry-keeper.tsx` is claimed by no A–E lane; the peer ledger (§7, last
bullet) records this exact defect as known and unfixed.

**B answered the relinquish request in writing (14:47):** `src/lib/physical-disk-graph-parity.ts` is
**relinquished / not claimed** — frontend graph code is outside B's native scope, so the integrator or D
may own it. `src-tauri/src/physical_disk.rs` remains B's, but the staging patch does not touch it and
**no B hunk will land** during the serialized merge. B makes **no acceptance claim** about the 14:41
keeper fix or `disk-active-history.ts` (not independently inspected). B confirms `diskTimePercent` is
preserved in Rust but untyped in the frontend, and is not asking for a surfaced legacy `% Disk Time` UI.

## 2. CONFIRMED DEFECT — "Disk time" label on a value that is now Active time

`src/components/physical-disk-panel.tsx:58` labels the column **"Disk time"**, and `:81-82` renders
`activePercent` with `%` above "Avg queue".

After B's correction, `activePercent = clamp(100 − PDH % Idle Time)` = Task Manager **Active time**.
PDH `% Disk Time` is a different, queue-derived quantity that can exceed 100 %.
`performance-workspace.tsx:344` already calls the same field **"Active time"** — the app contradicts itself.

Additional finding: `diskTimePercent` has **zero references** in `src/**` (grep, this revision), so B's
additive wire field is dropped by the TypeScript layer. The legacy quantity survives in Rust but is
not exposed, which makes the "no measured data destroyed" claim true only at the wire.

**Proposed fix:** label the column "Active time" (and keep "Avg queue" beside it as its own quantity),
plus add `diskTimePercent?: number | null` to the disk type and hook mapping and, if desired, a separate
"Disk time (% Disk Time)" column. **Tests:** DOM header assertion for "Active time"; a decode test that
`diskTimePercent` survives IPC; a sorting test proving `% Disk Time` is never sorted as Active time.

**Ownership:** same as §1 — unclaimed UI; the integrator decides.

## 3. CPU Utility vs Time — labels are honest; the parity gap is the missing graph switch

* `src/components/performance-workspace.tsx:304-306` exposes **"CPU time"** and **"CPU utility (PDH)"** as
  separate, explicit fields; `:301` states "utility is a distinct Windows PDH metric".
* `src/lib/a-cpu-history.ts:20,36-50` defines `time` = kernel process CPU-time and `utility` = PDH
  `% Processor Utility`, machine-wide only, with "Task does not invent per-logical-CPU Utility".
* `src/components/process-table.tsx:197` states the Processes CPU column is the kernel CPU-time delta
  divided by elapsed time and all logical processors — "same CPU-time metric as Task Manager Details,
  and modern Windows 11 Processes"; `:203,:324` label the cycle metric as an approximation and say
  exact legacy GUI parity awaits synchronized validation.

So no label currently misrepresents Utility as Time (the earlier `% Disk Time` case is different: §2).

**However:** `a-cpu-history.ts` has **no importer** in `src/**`. `cpuHistorySeries()` is exported and
unit-tested but never called, so the Performance CPU **graph** is Time-only and Utility appears only as
a current value. On this Windows 11 23H2 host (build 22631) legacy Task Manager's Performance/Processes
CPU is frequency-weighted Utility per the project audit, so Task's graph differs from Taskmgr with no
in-app way to view Utility history. That is a real, disclosed-by-tooltip parity gap and dead code.

**Proposed fix (needs the integrator):** apply A's deferred `A-performance-utility-ui.patch` to
`performance-workspace.tsx` — a Time/Utility control that selects `cpuHistorySeries(history, metric)`,
forces machine-wide mode and clears per-core focus when Utility is selected (PDH Utility is machine-wide;
plotting it per core would invent data). **Tests:** existing `tests/a-cpu-history.test.mjs` plus an
assertion that selecting Utility clears `focusedCore` and that a Utility gap renders `NaN`, never `0`.

## 4. Latest A–E integration — no regression found, but do not read it as release readiness

Verified read-only: all six lane modules declared, every mounted invoke declared and registered once,
F invariants 13/13, frontend 525/522/0, contract unchanged. The peer ledger's own numbers
(286 native, 16/7/15/23/11/22/20 lane harnesses, 525 frontend, tsc 0, fresh dev-instance UIA 429 nodes)
are consistent with what this lane can reproduce; the native counts are **peer-reported**, not re-run by F
in this review.

## 5. Release blockers, kept separate from passing synthetic tests

| Blocker | Why synthetic green does not clear it |
|---|---|
| Disk percent/bytes conflation (§1) and "Disk time" label (§2) | User-visible wrong numbers/labels in the Performance and Devices surfaces; no test currently fails. |
| CPU Utility history absent from the graph (§3) | On 23H2 the graph differs from legacy Taskmgr; only a tooltip explains it. |
| Windows Task Manager GUI equality | Taskmgr was never launched or UIA-enumerated on this host. |
| Installed / signed package, upgrade-uninstall, IFEO restore | Not attempted; dev-instance UIA is not an installed build. |
| Rust Clippy (staging report: 44 errors outside this integration) | Separate lane debt; blocks a clean release gate even though tests pass. |

**Verdict:** A–E integration is source-consistent and regression-free at this revision; the performance
slice is **PARTIAL** because §1–§3 are unfixed user-visible correctness/parity defects. Release gate stays RED.

## 6. CORRECTION — §1 and §2 were fixed while this review was being written (14:41–14:42)

Honesty over consistency: the two defects above were real at read time (~14:35) and are **no longer
present** in current main. `performance-telemetry-keeper.tsx` mtime moved to `2026-11-01 14:41:55`, and
`physical-disk-panel.tsx` changed in the same window.

* **§1 fixed.** `performance-telemetry-keeper.tsx:52` now calls
  `appendPhysicalDiskActiveHistory(old["disk:<instance>"], disk.activePercent, HISTORY)` from the new
  `src/lib/disk-active-history.ts`, whose `observedDiskActivePercent()` maps an absent percentage to
  `NaN`. The `?? ((read??0)+(write??0))` byte-rate fallback is gone; the comment at `:49` states the
  intent ("if active % is unavailable, append a NaN gap"). `disk:read:` / `disk:write:` remain separate.
* **§2 label fixed.** `physical-disk-panel.tsx:58` now reads `["active", "Active time"]`, matching
  `performance-workspace.tsx:344`.
* **§2 residual still open.** `diskTimePercent` still has **zero references** in `src/**`, so B's
  additive wire field remains untyped/unconsumed in the frontend.
* **§3 unchanged.** `a-cpu-history.ts` still has no importer; the Utility graph switch remains deferred.

**Post-fix gate re-run (14:44–14:46):** contract PASS (18 v3), coverage PASS
(55 mounted / 167 reachable / 62 declared / 62 registered), F gate **13/13**, full node
**529 tests, 526 pass, 0 fail, 3 skip** (the new disk-active helper added its own tests).
No regression from the fix.

**Unified performance patch is now stale on exactly one file.** Read-only check against current main:

```
git apply --check task-performance-unified.patch
  error: patch failed: src/components/performance-telemetry-keeper.tsx:8
  error: src/components/performance-telemetry-keeper.tsx: patch does not apply      [exit 1]

git apply --check --exclude=src/components/performance-telemetry-keeper.tsx <same patch>
  (no output)                                                                        [exit 0]
```

So 13 of the 14 patched files still apply cleanly; only the keeper hunk needs a rebase onto the
14:41 fix. Any "apply-check passes" statement made before 14:42 is stale and must be re-run.


## 7. A's relinquish answer + a verified merge hazard in the staged hydration hunk

A answered per path (message 14:5xZ) and supplied hashes, which I re-computed exactly:
`monitor_history.rs = 11EAA8891835429B81642963B9A4723D69FD418849FBF924BCE3E91DE5934530`,
`monitor-graph-hydration.ts = 916B8A8C2FDC6B992A462FA440BF3CAEAAB52AFF5A1BD315613E48E186A14C24`.

| Path | A's answer | Condition |
|---|---|---|
| `src-tauri/src/monitor_history.rs` | relinquished | keep additive MetricFrame fields + tests; run `cargo test --lib monitor_history` via the OS mutex; A reviews the result |
| `src/lib/monitor-graph-hydration.ts` | relinquished | **staged hunk is insufficient**; apply `A-graph-merge-enrichment.patch` after it |
| `src/lib/a-cpu-history.ts` | relinquished, never a patch target | do not delete or rename; intentionally unimported |
| `src/components/performance-workspace.tsx` | never A's | deferred UI patch optional |

**Verified hazard.** The staged post-image
`task-perf-integration-staging-20261101/src/lib/monitor-graph-hydration.ts:183-188` still contains:

```ts
if (old.logicalCpuUsage.some(Number.isFinite) &&
  !point.logicalCpuUsage.some(Number.isFinite)) {
  continue;                     // discards measured Utility / cadence / monotonic clock
}
```

Current main has the fixed shape at `:120-126` (`const logicalCpuUsage = … ? old.logicalCpuUsage : point.logicalCpuUsage`,
merged with `cpuUtility`, `capturedMonoMs`, `reducedCadence`). Therefore applying the unified 14-file patch
wholesale to current main would **revert a fixed defect** - a silent regression that no green synthetic
suite detects. Required order: staged hunk, then `A-graph-merge-enrichment.patch`, then
`node --test tests/a-cpu-history.test.mjs tests/monitor-graph-hydration.test.mjs` (expect 18/18), then a
grep check that the branch uses `const logicalCpuUsage` and has no `continue`, then
`cargo test --lib monitor_history` through the mutex. Relayed to the sole integrator as urgent.
