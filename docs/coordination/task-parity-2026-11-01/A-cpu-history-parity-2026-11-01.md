# A — CPU Time/Utility history, first-visit hydration and minimized-cadence parity

**Date:** 2026-11-01 (America/Chicago). **Canonical checkout:** `C:\Users\slooshied\WebstormProjects\task`.
**Peer:** `TASK-A-CPU-HISTORY`. **Model:** `opencode-go/deepseek-v4.1-flash`, variant `max` (Session runtime; account selector not self-inspectable, no fallback used).
**Scope:** exclusive A paths only. No commit, reset, clean or staging. No Taskmgr interaction, no registry/IFEO/service/user-process mutation, no native rebuild or installed-beta claim.

## 1. Observed baseline and root cause

The first-visit graph architecture was already present:

- `src-tauri/src/monitor_history.rs` `HistoryFrame` records `cpu_utility_percent`, `captured_mono_ms` and `reduced_cadence` on every recorded native generation.
- `src-tauri/src/lib.rs` exposes the compact `get_graph_history_since` → `Monitor::graph_history_since` → `HistoryRing::metric_since`.
- `src/hooks/use-monitor.ts` calls it at startup and on activity restore (no second sampler).
- `src/lib/monitor-graph-hydration.ts` merges replay frames by exact native sequence into a 90-point bounded buffer.
- `src/components/performance-chart.tsx` already plots by wall-clock `timestamps` and marks >6 s intervals as explicitly unmeasured.

The observed gap was in the **compact projection**: `MetricFrame` dropped all three provenance fields, and the hydration buffer had no Utility or reduced-cadence channel. Consequences:

1. CPU **Time** history could hydrate before the first Performance visit, but CPU **Utility** history was structurally empty even though current Utility is displayed (`performance-workspace.tsx` "CPU utility (PDH)").
2. An intentional 8 s minimized/background sample interval was indistinguishable from a missing sample, apart from a generic time gap.
3. A live point with measured per-core data could block a later compact replay that carried newly measured Utility/cadence/clock, because the old merge used `continue` for the whole point.

Source evidence: `HistoryFrame` fields in `monitor_history.rs`; old `MetricFrame` definition; `mergeMonitorGraphHistory` duplicate branch; `performance-workspace.tsx` CPU Utility was a current DataField only.

## 2. Alternatives considered

| Option | Assessment |
|---|---|
| Add a second CPU/PDH sampler for the graph | Rejected: duplicates OS acquisition, increases CPU/IPC, violates the single-sampler invariant. |
| Fabricate/interpolate Utility history from CPU Time | Rejected: different Windows metrics; would be a false parity claim. |
| Keep current-only Utility and document the gap | Rejected for this slice: the native ring already holds the measurements; no new acquisition is needed. |
| **Reuse the existing `HistoryFrame` in the compact projection (chosen)** | Smallest complete vertical slice; additive schema; zero extra OS work; explicit gaps. |

## 3. Implemented

### Native compact projection (`src-tauri/src/monitor_history.rs`)

`MetricFrame` now additively carries:

- `cpuUtilityPercent: Option<f32>` — validated finite and 0..=1000; absent when unmeasured. Never a fabricated 0. A measured 0 is preserved.
- `capturedMonoMs: u64` — process-local monotonic capture clock; omitted when 0 (legacy).
- `reducedCadence: bool` — true only for a frame the native sampler intentionally recorded at the minimized cadence; omitted when false.

Fields are appended only. Existing field order/names are unchanged. No new Tauri command, no IPC signature change, no sparse-delta bit change.

### Hydration (`src/lib/monitor-graph-hydration.ts`)

- `MetricFrame` and `MonitorGraphHistory` gain optional Utility/monotonic/cadence channels.
- Utility is `NaN` when absent or invalid, not 0.
- Duplicate sequence merge now: keeps measured per-core from a live point when the replay has none, **and still merges** measured Utility, nonzero monotonic clock, and true reduced-cadence provenance from the replay. This fixes the independent RED reproducer.
- Bounded to 90 points, ordered by native sequence, no duplicates, capacity validation retained.

### Source selection (`src/lib/a-cpu-history.ts`, new A module)

- `CPU_HISTORY_SOURCES.time`: "CPU time", Windows NT kernel processor time; normalized CPU workload, not frequency-adjusted Utility.
- `CPU_HISTORY_SOURCES.utility`: "CPU utility (PDH)", Windows PDH `% Processor Utility`; independent ~1 s worker; legacy 23H2 Task Manager semantics vs normalized newer builds; explicitly machine-wide, no invented per-CPU Utility; unmeasured points stay gaps.
- `cpuHistorySeries` returns the exact measured values and timestamps, measured count, reduced-cadence count, availability.
- `cpuHistoryProvenance` reports measured counts without implying a zero reading for unavailable Utility.

### UI integration (not applied by A)

`docs/coordination/task-parity-2026-11-01/A-performance-utility-ui.patch` is a validated patch for `src/components/performance-workspace.tsx` (Time/Utility segmented control, graph label/source, overall-only Utility mode, "Utility samples"). D declined ownership; F is the sole shared integrator. `git apply --check` exits 0. The exact edited component was copied temporarily into `src/components` and `pnpm exec tsc --noEmit` passed; the temp file was then deleted.

## 4. RED/GREEN evidence

**RED (before fix)** — independent reproducer supplied by the supervisor and reproduced here:

```
node --test tests/a-cpu-history.test.mjs
✖ measured replay enriches an existing live frame without discarding per-core
  AssertionError: NaN !== 75.5
ℹ pass 10; fail 1
```

**GREEN after fix:**

```
node --test tests/a-cpu-history.test.mjs tests/monitor-graph-hydration.test.mjs
ℹ tests 18; pass 18; fail 0
```

A-only suite alone: **11 passed, 0 failed** (10 original A cases + the new enrichment case, which covers both delivery orders).

`pnpm exec tsc --noEmit`: passed (no output).

## 5. Native tests and payload accounting

```
powershell.exe -NoProfile -File docs/coordination/task-parity-20261101/task-cargo-exclusive.ps1 test --manifest-path src-tauri/Cargo.toml --lib monitor_history --quiet
running 17 tests
test result: ok. 16 passed; 0 failed; 1 ignored
[TaskParity] Cargo exit: 0
```

New Rust tests cover:

- Utility/cadence/monotonic provenance preserved through the compact projection.
- Unavailable, NaN, negative and >1000 Utility omitted; measured 0 preserved.
- Provenance stays aligned after capacity trimming.
- Additive payload accounting.
- A no-provenance frame serializes to the exact legacy JSON shape (fields not reordered or renamed).

Measured payload (24 logical CPUs, 90 frames):

```
old (no provenance) = 23830 B
new (provenance)    = 28470 B
delta               = 4640 B  (51.6 B/frame)
```

A frame with no Utility/cadence/clock serializes byte-identically to the old fields. The compact projection remains far below the forensic `since` payload (asserted in the test).

### Frontend merge CPU cost (dev-host, Node 24)

`node scripts/a-cpu-history-bench.mjs` (500 iterations after warm-up; no OS/browser calls):

| Cores | History bytes | Bytes/frame | First-visit 90-frame replay p50 / p95 | Live 90+1 tick p50 / p95 |
|---:|---:|---:|---:|---:|
| 24 | 11,740 | 130 | 150.4 µs / 290.5 µs | 44.5 µs / 89.8 µs |
| 256 | 72,724 | 808 | 1,235.6 µs / 2,268.4 µs | 322.8 µs / 453.9 µs |

This is a JavaScript-engine measurement on the development host, not native WebView2 or a release p99. At 24 cores the live merge is tens of microseconds; at 256 cores it is bounded but measurable, which is why the separate fastpath lane's append optimization remains relevant and must carry the enrichment fix above.

## 6. Bounded end-to-end browser proof

```
node scripts/a-cpu-history-parity.mjs
{"result":"PASS","previsitCompactReads":1,"forensicReads":0,"framesRetained":54,
 "reducedCadenceFrames":10,"expectedInWindow":8,
 "axis":"60 seconds | Live · 8 measured samples | 0","errors":0}
```

This fixture has 44 one-second native frames followed by 10 intentionally 8 s-spaced frames. It proves:

- compact history is read **before** Performance is visited (Processes active);
- all 54 measured frames are retained in the bounded buffer;
- the 60 s graph shows **8** honest samples, not 54 uniformly spaced/interpolated samples;
- hidden/visible restore rehydrates without duplicating generations or using forensic IPC;
- zero browser errors.

Existing regression also passes unchanged:

```
node scripts/ui-graph-hydration.mjs
{"passed":true,"compactReads":1,"forensicReads":0,"previsitCompactReads":1,
 "axis":"60 seconds\nLive · 54 measured samples\n0","errors":0}
```

## 7. Independent peer review (C)

`TASK-C-IDENTITY-CONTROL` independently reproduced the four commands as a non-owner and reported PASS:

```
node --test tests/a-cpu-history.test.mjs tests/monitor-graph-hydration.test.mjs -> 18/18
node scripts/a-cpu-history-parity.mjs -> PASS 54 retained / 8 in 60s / 10 reduced / 0 forensic
node scripts/ui-graph-hydration.mjs -> PASS 54 pre-visit measured / 0 forensic
cargo test --lib monitor_history --quiet -> 16 passed / 0 failed / 1 ignored
```

Source checks confirmed: additive serialization and no fake zero; the whole-point `continue` is gone and per-core plus measured Utility/cadence/mono merge; reduced cadence is a per-frame measured flag, not interpolation; `monitor_history.rs` creates no thread and `MetricFrame` is a projection; Time and Utility remain separately named. Caveats recorded by the reviewer: this is source + fixture/browser-fixture execution, not a live 23H2-vs-24H2 Taskmgr differential; "no second sampler" is source-attested (no thread creation in this module; the history worker pre-existed), not a runtime thread census.

## 8. Cross-peer reconciliation / contested file

A separate Task swarm's fastpath lane has commit `5e3a9d6` in `task-ui-graph-fastpath-lane-20261101` that rewrites `monitor-graph-hydration.ts`. It contains the same whole-point `continue` bug. Canonical main was verified not overwritten (mtime/source checked) and A stopped editing after the fix.

Non-mutating patch published: `docs/coordination/task-parity-2026-11-01/A-graph-merge-enrichment.patch`. `git -C task-ui-graph-fastpath-lane-20261101 apply --check` on that worktree passes. Cross-swarm notice sent to that swarm's `TASK-F-INTEGRATE` with the exact reproducer. A's own F has the full handoff.

## 9. Honest acceptance classification

| Area | Status | Evidence |
|---|---|---|
| Compact CPU Time history on first visit | **Source + deterministic test + simulated-native browser PASS** | `ui-graph-hydration` 54 samples pre-visit; A fixture 54 retained |
| CPU Utility history in compact payload | **Source + unit/browser-data PASS; UI toggle pending F** | 11 A tests; additive fields; UI patch applies/typechecks |
| Unmeasured Utility / no fake zeros | **PASS (source + tests)** | NaN gap cases; measured 0 preserved |
| 8 s minimized cadence / no interpolation | **PASS (source + tests + browser fixture)** | 10 reduced frames → 8 in 60 s; timeline gap assertions |
| Live+replay enrichment merge | **PASS after RED fix** | exact two-phase reproducer |
| Native rebuilt WebView2 GUI | **UNVERIFIED** | no build/launch performed |
| Real Windows Task Manager 23H2/24H2 matched GUI comparison | **NOT PROVEN** | Taskmgr not launched; no screenshots/columns |
| Installed/signed beta | **RED / out of scope** | no installer or signing |

No claim is made that Task Manager reconstructs full history while fully closed, that CPU Utility equals CPU Time, that per-logical-CPU Utility is measured, or that a passing source/browser fixture is installed-beta parity.

## 10. Files

- `src-tauri/src/monitor_history.rs` (additive `MetricFrame` fields + 4 tests)
- `src/lib/monitor-graph-hydration.ts` (Utility/cadence/monotonic channels + enrichment fix)
- `src/lib/a-cpu-history.ts` (new source-selection module)
- `tests/a-cpu-history.test.mjs` (new, 11 tests)
- `scripts/a-cpu-history-parity.mjs` (new bounded browser proof)
- `scripts/a-cpu-history-bench.mjs` (new dev-host merge/payload measurement)
- `docs/coordination/task-parity-2026-11-01/A-graph-merge-enrichment.patch` (external fastpath reconciliation)
- `docs/coordination/task-parity-2026-11-01/A-performance-utility-ui.patch` (F integration request)
- this document

## 11. F parity-gate addendum

`docs/coordination/task-parity-2026-11-01/F-parity-gate.md` records:

- A's Utility-history data layer is **accepted as additive-only**; F verified no production consumer destructures strictly and that the provenance fields are additive.
- A's UI patch `A-performance-utility-ui.patch` is **deferred to the single shared-file integrator** (`TASK-F-INTEGRATE` of the other Task Swarm), not applied by F. It is reported as pending integration, not as applied parity.
- F's independent gates pass in this checkout: sparse-delta contract, 51 mounted invokes / 58 declared / 58 registered, invariants 13/13, and a bounded native probe showing PDH Utility vs Time median 3.13 pp apart (so they must never be relabelled).
- R4 (hydration) records the same-sequence merge defect as fixed by A with 18/18 focused tests and the payload measurement, while noting F did not re-run the A suite in that slice.
- R6/R7 remain UNVERIFIED/RED: real Task Manager GUI equality, native WebView2/UIA re-run, installed/signed beta, IFEO restore.

A also sent the UI patch and the fastpath enrichment patch to `TASK-F-INTEGRATE` by cross-Swarm notice. No claim of applied UI parity is made.

## 12. Unified performance patch: critical merge constraint

The queued unified performance patch (staging `task-perf-integration-staging-20261101/docs/task-performance-unified-20261101.patch.gz`, decompressed SHA-256 `7AD5…E662`) adds the fastpath `appendMonotonic` to `monitor-graph-hydration.ts`, but **does not contain the measured-enrichment fix**. Its hydration post-image git blob is `3790607`, which is identical to the staging file and to fastpath commit `5e3a9d6`; that file still has:

```ts
if (old.logicalCpuUsage.some(Number.isFinite) &&
  !point.logicalCpuUsage.some(Number.isFinite)) {
  continue;
}
```

Applying the unified patch therefore leaves the same first-visit Utility/cadence/mono loss. Mandatory condition given to the sole integrator: apply `A-graph-merge-enrichment.patch` **after** the unified hunk (`git apply --check` against the staging post-image = exit 0), then run the 18 focused hydration tests and verify `const logicalCpuUsage` exists with no `continue` in that branch.

Canonical hashes at relinquishment: `monitor_history.rs` SHA-256 `11EAA8891835429B81642963B9A4723D69FD418849FBF924BCE3E91DE5934530` (git blob `89b1a00`); `monitor-graph-hydration.ts` SHA-256 `916B8A8C2FDC6B992A462FA440BF3CAEAAB52AFF5A1BD315613E48E186A14C24` (git blob `f7f169b`). Claims were released 09:40Z; A makes no further edits to these files unless a reproducer is accepted.

Unrelated suite failure observed during A verification: `tests/process-shared-integration.test.mjs` reports `get_process_efficiency_mode` / `set_process_efficiency_mode_exact` not registered in `lib.rs`; that is C/F integration work, not an A file and not modified here.

## 13. Isolation directive (2026-11-01, post-settlement)

The supervisor stopped a native release-footprint preflight owned by the **earlier-swarm** `TASK-A-EFFICIENCY` after it proved `WEBVIEW2_USER_DATA_FOLDER` does not isolate Tauri's `app_local_data_dir()`; the real recorder SQLite sidecars/icon cache were changed. This later-swarm A lane (`TASK-A-CPU-HISTORY`) did **not** launch `task.exe`, did not run any native footprint script, and did not read, write, recreate or repair `C:\Users\slooshied\AppData\Local\dev.thelabcorner.task` or its SQLite/WAL/SHM files. Its evidence above is in-process Rust plus Vite/headless-Chrome fixtures only, and its native WebView2 row remains UNVERIFIED. No future native footprint measurement will use the real profile; only a separate user/VM or an explicit verified app-data-root override with authorization.
