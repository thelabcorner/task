# F — independent parity gate: RED/GREEN scorecard and cross-boundary handoff

**Date:** 2026-11-01 (America/Chicago) · **Lane:** F (independent adversarial integration / release QA)
**Canonical checkout:** `C:\Users\slooshied\WebstormProjects\task` · **Swarm:** `Task Native Task Manager Parity — SIX DeepSeek V4.1 Flash MAX key2 P2P 20261101`
**Status:** source-contract and structural gates **GREEN**; every installed/native-GUI/release claim remains **UNVERIFIED**.

> This file is evidence, not a release certificate. Nothing here authorizes an installed beta,
> an IFEO takeover, a signing operation, or a claim of Windows Task Manager GUI equality.
> `Taskmgr.exe` was never launched, focused, UIA-enumerated or terminated by this lane.

## 0. What changed in this slice, and what did not

This lane delivered **executable verification**, deliberately not product code:

| New F-owned artifact | Purpose |
|---|---|
| `scripts/task-parity-swarm-20261101-f-contract.mjs` | Parses the Rust producer (`changed!(bit, field)`, `schema_version`, `ProcessRow` optionality) and the TypeScript decoder (`METRIC_FIELDS`, `OPTIONAL_METRICS`, accepted versions) and fails on any drift. |
| `tests/task-parity-swarm-20261101-f-protocol.test.mjs` | 6 tests: live contract agreement, mutation-based RED proof of the verifier, decoder round-trip driven by the Rust-declared bit order, v2 compatibility, and negative packets the producer cannot emit. |
| `scripts/task-parity-swarm-20261101-f-command-coverage.mjs` | Resolves the app entry graph from `src/main.tsx` and asserts every mounted `invoke()` name is declared **and** registered in `generate_handler![]`; unmounted lane components are reported as inert, not as failures. |
| `tests/task-parity-swarm-20261101-f-invariants.test.mjs` | 7 tests guarding the product invariants: no second Details presentation, one 900 ms sampler, one frontend roster poller, no token reads in the sampler, shared fail-closed PPL/critical gate on both mutation paths, no mutation in the agent surface, provenance labels, command coverage. |
| `scripts/task-parity-swarm-20261101-f-native-truth.ps1` | Bounded read-only Windows differential probe: `GetSystemTimes` vs PDH `% Processor Time`, PDH `% Processor Utility` kept separate, and a disposable child's `GetProcessTimes` vs PDH `Process V2 % Processor Time`, with identity checks and guaranteed reap. |
| `docs/coordination/task-parity-2026-11-01/F-native-truth-evidence.json` | Captured JSON evidence from one run of the probe. |

**Not changed by F:** `src/app.tsx`, `src-tauri/src/lib.rs`, `src/components/process-inspector-tabs.tsx`,
any A–E owned source, any installer/IFEO/MCP lane, any test owned by another peer.
A concurrent Swarm (`swr_k_c376660ddc70ca2b8a1af8af0b47f09c65b94328`, member `TASK-F-INTEGRATE`)
holds sole shared-file integration authority after cross-Swarm arbitration; F became
independent QA only and applies no shared patch.

## 1. GREEN — reproducible source-contract evidence

Environment: Windows 11 Pro 23H2 build 22631, 24 logical CPUs, Node v24.21.0, cargo 1.99.0, PowerShell 7.6.9.

```
node scripts/task-parity-swarm-20261101-f-contract.mjs
  F sparse-delta contract: rust 18 fields v3 (optional: base_priority,cpu_time_ms,creation_ticks,
    cycle_cpu,executable,handle_count,page_faults,parent_pid,peak_virtual_memory,peak_working_set,
    session_id,thread_count,working_set)
                           ts   18 fields, legacy 17, optional mask (1 << 2) | (1 << 4) | (0x7f << 10) | (1 << 17), accepts v2/v3
  PASS: producer and decoder agree on order, optionality and schema.          [exit 0]

node scripts/task-parity-swarm-20261101-f-command-coverage.mjs
  51 mounted invokes, 163 reachable modules, 58 declared, 58 registered   [09:33Z]
  INFO unmounted module references unregistered get/apply/restore_process_efficiency_mode
       <- src/components/process-efficiency-mode-fields.tsx (inert until mounted)
  INFO unmounted module references unregistered get_process_gpu_attribution
       <- src/components/process-gpu-attribution.tsx (inert until mounted)
  PASS: every mounted frontend invoke reaches a registered command.           [exit 0]

# re-scan 09:43Z, after the integrator landed Efficiency Mode + CPU Sets + wait chain
  54 mounted invokes, 165 reachable modules, 61 declared, 61 registered
  INFO unmounted module references unregistered create_process_dump
       <- src/components/process-dump-controls.tsx (inert until mounted)
  PASS                                                                       [exit 0]

node --test tests/task-parity-swarm-20261101-f-invariants.test.mjs tests/task-parity-swarm-20261101-f-protocol.test.mjs
  tests 13 · pass 13 · fail 0 · skipped 0                                      [exit 0]

node --test tests/*.test.mjs
  tests 525 · pass 522 · fail 0 · skipped 3 (intentional live/opt-in)           [exit 0]

powershell -File docs/coordination/task-parity-20261101/task-cargo-exclusive.ps1 \
  test --manifest-path src-tauri/Cargo.toml --lib --quiet
  [TaskParity] Cargo mutex acquired: Local\TaskParityCargo_20261101_v1
  running 298 tests · test result: ok. 266 passed; 0 failed; 32 ignored         [exit 0]

### Re-run after A/B/C/D integration (2026-11-01T09:46Z)

Requested by the single integrator after the composite authority decision. Same six commands:

```
contract verifier      PASS, 18/18 v3, legacy 17, 8 mutation cases still detected   [exit 0]
command coverage       PASS, 54 mounted / 165 reachable / 61 declared / 61 registered
                       INFO only: unmounted process-dump-controls.tsx -> create_process_dump
F gate                 tests 13 · pass 13 · fail 0 · skipped 0                      [exit 0]
node --test tests/*    tests 525 · pass 522 · fail 0 · skipped 3                    [exit 0]
pnpm exec tsc --noEmit no output                                                     [exit 0]
native-truth probe     ok, child reaped, identity preserved
                       whole-run kernel time 29.51% vs PDH 28.35% (Δ1.16 pp)
                       PDH Utility vs Time median 2.25 pp
                       child GetProcessTimes vs PDH Process V2 median 0.11 pp, p95 0.34 pp
```

The probe itself had a defect that this re-run exposed: with only one matched comparison
sample, `Sort-Object` returns a scalar and StrictMode rejected `.Count`, aborting the run.
Fixed by wrapping the sort in `@()`; the probe now tolerates a single matched sample and
returns **BLOCKED** (never a fabricated PASS) when fewer than three samples land.
```

Why the contract verifier matters: the existing Rust test asserts masks numerically and the
existing TypeScript test hardcodes its own field list. Neither compares the two declarations, so a
reordered or renamed metric would keep both suites green while the UI silently relabeled a real
measurement. The verifier mutation-tests itself against eight realistic drift modes (reordered
metric, renamed decoder field, removed metric, dropped `Option`, duplicated bit, unknown field,
producer schema bump, decoder dropping the emitted schema) and each must be detected.

## 2. GREEN — bounded live Windows counter semantics (independent of Task and Taskmgr)

```
pwsh -NoProfile -File scripts/task-parity-swarm-20261101-f-native-truth.ps1 -Samples 5
  ok: true · child reaped: true · identity lost: false · PDH warnings: 0
  whole-run native time 41.66% vs PDH mean time 41.14%        (Δ 0.52 pp, one run)
  per-sample native vs PDH time: median 0.56 pp, p95 1.24 pp  (windows are unsynchronised)
  PDH Utility vs PDH Time: median 3.13 pp                     (they are different quantities)
  child GetProcessTimes vs PDH Process V2: median 0.18 pp, p95 0.32 pp at ~5.5% load
```

Two consecutive runs (including the captured JSON) landed at whole-run Δ 0.52 pp and 1.11 pp,
child median 0.18–0.24 pp; the probe deliberately reports ranges rather than a single flattering
number. Interpretation:

* Task's system CPU derivation (`1 − idle/total`, with kernel time including idle) agrees with an
  independent PDH provider at the whole-run level on this host.
* `% Processor Utility` differs measurably from `% Processor Time`, which is why labelling a
  frequency-weighted number as Time (or vice versa) is a parity defect, not a cosmetic choice.
* Process CPU from `GetProcessTimes` tracks the independent `Process V2 % Processor Time` provider
  for a disposable child. This validates the *semantics* Task relies on; it does not validate the
  native scanner's own arithmetic end to end.

**Not measured by this probe:** Task Manager GUI values (never launched), WebView2 rendering,
UIA, installed-package behaviour, per-process CPU Utility (Task does not claim one).

## 3. RED / UNVERIFIED — what must not be claimed

| # | Status | Evidence | Owner / next action |
|---|---|---|---|
| R1 | **RESOLVED 09:36Z** | The integrator chose `src-tauri/src/process_efficiency_mode.rs` as the single Efficiency Mode authority: `mod process_efficiency_mode;` is declared and `get_process_efficiency_mode` / `set_process_efficiency_mode_exact` are registered behind a 1-permit semaphore. C's `process_eco_qos.rs` composite helpers (`read/apply/restore_efficiency`) remain compiled but unregistered reference code. The competing component was removed rather than mounted. | Closed by the single integrator. F re-verified with command coverage: 61/61 registered, PASS. C's composite must never be registered on top of the chosen one — their shared command name `get_process_efficiency_mode` carries incompatible payloads. |
| R2 | **RESOLVED 09:43Z (moved twice)** | At 09:33Z the efficiency-mode and GPU-attribution components were unmounted and referenced unregistered commands. At 09:43Z only `src/components/process-dump-controls.tsx` → `create_process_dump` remains unmounted/unregistered. Nothing reachable invokes a missing command. | Any lane that mounts a component must register its command first; the F gate fails the moment such a module becomes reachable while unregistered. |
| R3 | **WATCH (concurrent shared-file churn)** | `src-tauri/src/lib.rs` was rewritten at 09:18, 09:23, 09:36 and later by the concurrent Swarm's integrator: declared-command count moved 58 → 59 → 58 → 61 as CPU Sets, wait chain, GPU attribution and Efficiency Mode came and went; `mod process_efficiency_mode;` appeared at 09:36Z. Line-number patch contracts against this file are stale on arrival. | Cross-Swarm single writer only; patch by exact text, verify before/after hash, never by line number. |
| R4 | **PARTIAL (hydration)** | A same-sequence merge defect in `src/lib/monitor-graph-hydration.ts` discarded newly arrived `cpuUtilityPercent`/`reducedCadence`/`capturedMonoMs` when a compact replay had no per-core array. Owner A reports it fixed with a focused regression (18/18) plus a payload measurement (90 frames/24 cores: 23,830 B → 28,470 B, +51.6 B/frame). F did not re-run A's suite in this slice. | A owns the fix; A's UI toggle patch (`A-performance-utility-ui.patch`) is **deferred** to the single integrator, not applied by F. |
| R5 | **RED (UI wiring)** | `src/components/physical-disk-panel.tsx` labeled `activePercent` "Disk time"; B's semantic correction makes it Task Manager **Active time** (`clamp(100 − % Idle Time, 0, 100)`), with legacy `% Disk Time` preserved separately as optional `diskTimePercent` (may exceed 100). `src/components/performance-telemetry-keeper.tsx` builds `disk:<instance>` as `activePercent ?? (read+write)`, mixing a percentage and a byte rate in one "%"-labeled series. | UI owner + integrator. Do not relabel; either gap the series or plot two explicitly labelled series. |
| R6 | **UNVERIFIED** | Windows Task Manager GUI equality (CPU Time vs Utility per OS build, disk Active time, app grouping). Taskmgr was not launched or interacted with; the workstation previously stalled on such diagnostics. | Requires a disposable guest with matched OS build and paired screenshots. F cannot certify from source. |
| R7 | **UNVERIFIED** | Installed / code-signed beta, WebView2 lifecycle, upgrade-uninstall, IFEO restore. The source-attested installer predates the November 1 scheduling changes; the running `Task.exe` is a development process. | Release lane + operator. No F sign-off without installed guest evidence. |
| R8 | **BLOCKED (cross-Swarm)** | Two active Swarms share this checkout and both nominate an "F" integrator for `lib.rs`. This lane cannot enforce a merge fence across Swarms. | Operator/coordinator must keep exactly one shared-file writer. Recorded here as a process blocker, not a code defect. |

## 4. Invariants the F gate now enforces (so they cannot silently regress)

1. No `details-workspace.tsx` / `details-model.ts`, and no `"details"` route id in `src/app.tsx` — one Processes workspace only. (Prose such as "Toggle process details" is allowed.)
2. Exactly one `INTERVAL = 900 ms`, one `MINIMIZED_INTERVAL = 8 s`, one `Monitor::start_with_archive`, and one frontend roster poller (`use-monitor.ts`); the process table never polls.
3. The bulk sampler contains no `OpenProcessToken` / `TokenUser` / `LookupAccountSid` / `ConvertSidToStringSid`; `get_process_security` stays an on-demand `spawn_blocking` command.
4. `process_mutation_safety.rs` keeps `IsProcessCritical`, `ProcessProtectionLevelInfo`, `PROTECTION_LEVEL_NONE` and at least three fail-closed `Err` paths; EcoQoS keeps the query-first `guarded_handle` with the gate on **both** handles; affinity refuses before `SetProcessAffinityMask`.
5. The agent/MCP surface exposes no terminate/priority/affinity/EcoQoS/efficiency/run-task command.
6. `cpu_sample_source: "nt-kernel"`, WDDM-first GPU with labelled NVML fallback, and disk Active time derived from `% Idle Time` with `disk_time_percent` kept separate.
7. Every mounted `invoke()` name is declared **and** registered.

## 5. Handoff matrix (what the single integrator still has to land)

| From | Artifact | Shared file | State |
|---|---|---|---|
| C | `read/apply/restore_efficiency` wrappers + 3 `generate_handler!` lines | `lib.rs` | **SUPERSEDED** by R1 resolution: keep as reference, do not register; native 9/9 still green in `process_eco_qos` |
| E | `run_new_task_ex` wrapper + `run_new_task_ex,` and `<RunTaskDialog>` replacement | `lib.rs`, `app.tsx` | native GREEN (8/8), Node 5/5, tsc clean; **not applied** |
| A | `MetricFrame` additive fields (done) + `A-performance-utility-ui.patch` | `performance-workspace.tsx` | data layer GREEN; UI patch `git apply --check` 0, **deferred to integrator** |
| B | `activePercent` semantic correction + optional `diskTimePercent` | `physical_disk.rs` (own) | GREEN, F **accepts** the additive optional field; UI relabel still open (R5) |
| D | PageUp/PageDown, `aria-colindex`, polite row announcement | `process-table.tsx`, header, picker (own) | GREEN browser preview; F reviewed, classified as browser-only evidence |
| F | contract + invariants + coverage + native-truth probe | F-owned only | GREEN as above |

## 6. Exact commands

```powershell
cd C:\Users\slooshied\WebstormProjects\task
node scripts/task-parity-swarm-20261101-f-contract.mjs
node scripts/task-parity-swarm-20261101-f-contract.mjs --json
node scripts/task-parity-swarm-20261101-f-command-coverage.mjs
node --test tests/task-parity-swarm-20261101-f-invariants.test.mjs tests/task-parity-swarm-20261101-f-protocol.test.mjs
pwsh -NoProfile -File scripts/task-parity-swarm-20261101-f-native-truth.ps1 -Samples 5
```

## 7. Honest acceptance classification

* **Source-contract parity (sparse IPC):** PASS — producer and decoder agree on 18 fields, optionality, schema v3 / legacy v2, proven with mutation-based negative tests.
* **Structural product invariants:** PASS at this source revision (single Processes workspace, single sampler, gated mutations, no agent mutation, provenance labels, mounted-command coverage).
* **Independent Windows counter semantics:** PASS for the bounded measurements above; **NOT** Task Manager GUI equality.
* **Native GUI / browser parity:** browser preview only; native WebView2 and UIA **not** re-run by F in this slice.
* **Installed beta / IFEO / signing:** **UNVERIFIED** — release gate stays red.
* **Duplicate Efficiency Mode authority:** RESOLVED by the single integrator at 09:36Z in favour of `process_efficiency_mode.rs` (declared + registered, 1-permit semaphore). C's composite stays as unregistered green reference. Do not register both: the shared command name `get_process_efficiency_mode` carries incompatible payloads.
