# Task Taskmgr parity — cross-swarm arbitration, 2026-11-01

> **Live coordination decision, not release acceptance.** This is a new coordinator-owned note; do not overwrite either original swarm's contract.

## Actual chronology and problem

The OXP registry has **two real active six-peer Task swarms** under the same unborn-main `/webstormprojects/task` checkout. Earlier swarm: `swr_k_c376660ddc70ca2b8a1af8af0b47f09c65b94328`, created at epoch milliseconds **1793523048779**. Later swarm: `swr_k_cae9e9d75c363be3cad358a2e583c575c04e3734`, created at **1793523162048**, 113.26 seconds later. Initial lookup before the first swarm's creation returned no Task swarm; second lookup occurred during a discovery/launch race. Neither swarm is fictional, and neither may override the other's live edits. Both use OpenCode Go DeepSeek V4.1 Flash key2 max, with OXP lease-bound member sessions. **Swarm-local claims do NOT establish cross-swarm single-writer ownership.**

Evidence: OXP `openfork_swarm list/get`, `openfork_session list`, both swarms' contracts, live `process-inspector-tabs.tsx` revisions and direct D↔C/F peer messages. Shared inspector had CpuSets and WaitChain mounts added by *earlier* swarm F while later swarm D was working; an initially incorrect attribution to later swarm C was explicitly corrected.

## Authoritative source ownership and immediate stop rules

- **Earlier swarm F (sole shared integration writer):** `ses_swarm_swm_e69b21e6fffer0S9OLqY2p9zwH_1`. Owns `src-tauri/src/lib.rs`, `src/components/process-inspector-tabs.tsx` and must arbitrate `src/app.tsx` with existing owners before editing. Later swarm F and D have been steered **not to edit these paths**. No competing wrapper registration, mount, mass format or unknown-commit retry.
- **Earlier A (composite Efficiency Mode):** `src-tauri/src/process_efficiency_mode.rs` and `src/components/process-efficiency-mode-fields.tsx`. Already has installed source wiring through earlier F. Later C independently implemented composite `src-tauri/src/process_eco_qos.rs` with 9 focused passing native tests on disposable child, robust rollback and a documented but client-supplied prior-state receipt. Later C is **non-owner adversarial reviewer**, not a second command/provider. Decide on ONE authoritative composite surface; preserve alternative source until reviewed, do not remove existing user data or pretend two implementations are parity.
- **Earlier B:** multi-group CPU Sets in `process_cpu_sets.rs` and selected Processes inspector component.
- **Earlier C:** per-PID WDDM engine and memory provenance in `process_gpu_attribution.rs`.
- **Earlier D:** on-demand Wait Chain Traversal `process_wait_chain.rs`.
- **Earlier E:** bounded process dump `process_dump.rs`; no user process dumping.
- **Later A:** history/CPU Utility/cadence `monitor_history.rs`, `monitor-graph-hydration.ts`, `a-cpu-history.ts`. Existing graph-fastpath work may touch `monitor-graph-hydration.ts`; halt on concurrent edit. **Independent reproducible open bug**: same-sequence new history replay with missing per-core + new Utility/cadence/mono was entirely skipped when previous live per-core was measured. Exact Node24 reproduction output was `{originalUtility:NaN, resultUtility:NaN, resultReducedCadence:false, resultMono:0, retainedCore:42}` instead of Utility=75.5, cadence=true, mono=123456, retainedCore=42. Later A must add this *enrichment* regression, not only the existing test where later missing Utility must not erase prior Utility. Later A's initial 10 tests passed but DID NOT cover this counterexample.
- **Later B:** `physical_disk.rs` correctness fix. **Verified from peer C's independent native reproduction:** 13 passed, 0 failed, 1 ignored in physical_disk suite. `activePercent` must derive from 100-% Idle Time (nullable on absent/invalid), not queue-derived `% Disk Time`; preserve the latter in optional `diskTimePercent`. No second sampler or UI rename. An earlier full Rust suite had 4 deliberate RED tests; later C/B report 220 full Rust passed/0 failed/32 ignored after fix. Verify again after final integration.
- **Later D:** `process-table.tsx`, `process-column-picker.tsx`, `table-column-header.tsx`, D-owned keyboard/ARIA tests. Do not edit `process-inspector-tabs.tsx` or add duplicate Efficiency Mode mount.
- **Later E:** `task_launch.rs`, new `run-task-request.ts`, `run-task-dialog.tsx/.css`, `tests/run-new-task.test.mjs`, `scripts/ui-run-task.mjs`. Peer E reported 8 Rust task_launch passed, 5 Node passed, tsc clean. Earlier swarm F must review/integrate additive `run_new_task_ex` with legacy `run_new_task` unchanged; in `src/app.tsx` replace old inline dialog by reviewed component only under explicit single writer. No UAC prompts in tests.
- **Later F:** **read-only integration adversary**, may own F-named tests/probes and independently verify shared runtime/IPC. Already added `scripts/task-parity-swarm-20261101-f-contract.mjs`; coordinator independently executed it: 18 Rust sparse fields agree with TS schema v3, v2 17-field legacy. No shared source edits while earlier F is active.

## Verified test checkpoints (do not conflate layers)

- Pre-swarm baseline F: Rust 192 passed, 32 ignored, 0 failed; frontend 464 passed, 3 skipped, 0 failed.
- Coordinator live `pnpm exec tsc --noEmit` returned 0 during campaign. Coordinator `node --test tests/process-workspace-a11y.test.mjs tests/run-new-task.test.mjs tests/a-cpu-history.test.mjs` returned **19/19 passed**. This is *not* native installed WebView2.
- Coordinator `node scripts/task-parity-swarm-20261101-f-contract.mjs --json` returned `ok:true` with 18 ordered fields, schema v3, TS accepted v2+v3.
- Earlier independent native Rust full suite from peer C was 220/0/32 after disk fix; additional sources have changed afterward, so freshness requires final rerun.
- **Release gate RED:** unsigned installer, no installed-source native WebView2/upgrade/uninstall acceptance, no test-guest IFEO recovery, no confirmed complete agent MCP write authority/receipts, no full Taskmgr aligned hardware/GUI parity. Source-tested is not product-shipped.

## OXP liveness incident and recovery

Later A and F were marked `working` for >12 minutes with no new session messages. `openfork_request.list` revealed **external_directory** permission requests. Both requests were **rejected** (external access forbidden; approved roots only), after which both sessions resumed activity. This demonstrates why swarm `working` is not liveness. Do not grant access to arbitrary temp directories for scripts; use approved Task workspace.

## Integration handshake / next gates

1. Both F agents acknowledge in their actual OXP sessions that **earlier F is sole writer of shared files**. If any other owner touches them, stop and publish a patch contract, not competing edits.
2. Earlier F reconciles existing native command registrations and inspector mounts *before* adding later E Run New Task. Avoid duplicate Efficiency Mode APIs and duplicate UI. Run zero mutation tests against user processes; only disposable child with restoration.
3. Later A repairs exact enrichment RED, proves test fails pre-fix and passes after; keeps per-core data intact, exposes history on Performance first visit with real samples.
4. B disk fix cross-reviewed, then independent full Rust/Node/browser/native safety, startup/service, accessibility and counter probes; use the shared Cargo OS mutex wrapper, not swarm-local advisory claims.
5. Collect explicit cross-swarm acknowledgments/deliverables. If a peer is blocked, inspect **openfork_request.list** for hidden permissions/questions and refuse external directories.
6. Keep all original untracked files and running Task.exe/Taskmgr.exe intact; NO git reset/clean/commit, no IFEO/registry/service installs, no invasive live user process mutation.

The above is coordinator arbitration and reported proof, **not** an assertion that all six+six agents have finished or cross-swarm integration has passed.
