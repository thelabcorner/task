# ExecPlan: Task Windows Task Manager parity — six-peer integrated engineering campaign

> Status: IN PROGRESS (six native OXP task executions confirmed; no release signoff)
> Last reconciled: 2026-11-01 02:54 CST, `/webstormprojects/task`, unborn `main`, source untracked
> Authority: plan-and-implement via OpenFork OXP, no commits/resets/deployment/IFEO/service mutations/user-process termination

## Purpose and outcomes

Make Task a genuine low-footprint Windows-native substitute for Microsoft's Task Manager with stronger process inspection, accurate and historically warm graphs, and safe process controls. The user **explicitly rejects a separate Details tab/page**: all process-level detail must live inside the unified Processes workspace. Demonstrate parity for individual fields and actions; do not imitate every Microsoft navigation tab if doing so adds duplication.

Before: Task's UI graph buffers could open empty despite existing native HistoryRing; process actions lacked composite Efficiency Mode and >64-CPU support; Run New Task lacked working directory/elevated request; GPU/disk/network source identity still requires rigorous evidence; signed installed release not certified. Previous iterations added a compact native history hydration path, optional advanced 19-column Processes layout, exact FILETIME/SID, EcoQoS and safe single-group affinity.

After target: actual tested Windows API measurements and selected actions with no duplicate sampler; measured low-overhead historical presentation; native accessibility and representative high-DPI view; strict install/IFEO/agent authorization gates marked red until proven.

## Current state and evidence

### Environment / workspace

- Root: `C:\\Users\\slooshied\\WebstormProjects\\task` mapped to `/webstormprojects/task`.
- Git: unborn main, no commits, all project content untracked. **Never clean/reset or treat untracked as disposable.**
- Docs: `docs/task-manager-parity-audit-2026-10-31.md`, `docs/task-unified-processes-parity-2026-10-31.md`, `docs/task-process-security-parity-2026-11-01.md`, `docs/task-process-scheduling-parity-2026-11-01.md`.
- Shared contract: `docs/coordination/task-parity-2026-11-01/PEER-CONTRACT.md`.
- Model: all six actual sessions verified `opencode-go/deepseek-v4.1-flash`, account `zen-e48e89e45d7b` key2, variant `max`; native Swarm is `swr_k_cae9e9d75c363be3cad358a2e583c575c04e3734`. Other Workmark/Silica swarms untouched.
- Platform: Windows 11 23H2 build 22631, 24 logical CPUs, Node 24.21.0, cargo 1.99.0 (independent F observation).
- This plan implements the user's supplied code-planning 1.0.0 evidence-first discipline: inspect source, alternatives, concrete API/data contract, bounded experiments, RED/GREEN, independent review, actual outcome log, truthful handoff.

### Observed paths and behavior

| Claim | Evidence | Classification | Consequence |
| --- | --- | --- | --- |
| Native CPU/history ring and compact hydration exist | `src-tauri/src/monitor_history.rs`, `src/hooks/use-monitor.ts`, `src/lib/monitor-graph-hydration.ts` | OBSERVED from previous live inspection | Improve truth/provenance rather than add another sampler |
| Existing WDDM engine utilization source and physical disk/network providers | `src-tauri/src/windows_gpu.rs`, `physical_disk.rs`, `system_devices.rs` | OBSERVED (implementation presence) | B must verify numeric semantics against Windows references |
| Exact PID+FILETIME inspection and process actions | `process_security.rs`, `process_mutation_safety.rs`, `process_eco_qos.rs`, `process_affinity.rs` | OBSERVED | Add composite Efficiency Mode only with transactional limitations disclosed |
| One unified Processes tab | `src/components/process-table.tsx`, `process-column-picker.tsx` | OBSERVED | Never create a redundant Details destination |
| Run New Task currently simple command + arguments | `src-tauri/src/task_launch.rs`; `src/app.tsx` inline dialog | OBSERVED from peer E | E owns new UI/API; F integration only |
| Source parity evidence not installed-release proof | Nov 1 Rust/Node baselines vs Oct 31 attested NSIS | OBSERVED | F must keep release gate red |
| Potential full efficiency action requires priority+EcoQoS | Microsoft task manager engineering docs / actual native API contract | OBSERVED from prior source documentation; implementation pending | C owner, D consumer, F integrate |
| Additional existing app-grouping work independently owned | `docs/taskmgr-native-app-group-coassignment-2026-10-31.md` | OBSERVED prior lane | No new HWND/AUMID ownership writes by this swarm |

### Baseline

- F observed `cargo test --manifest-path src-tauri/Cargo.toml --lib --quiet`: **192 passed, 0 failed, 32 ignored** before six-peer edits.
- F observed `node --test tests/*.test.mjs`: **464 passed, 0 failed, 3 skipped** before six-peer edits.
- Prior verified browser fixtures: 54 native-style sampled points before first Performance visit, 20,000 synthetic process rows/19 columns, but no new installed WebView2 certification.
- Full side-by-side Taskmgr.exe runtime CPU/graphics numbers **NOT MEASURED** in current campaign. Real Windows Taskmgr already running; previous direct GUI access could stall the machine. Other Windows version behavior **NOT TESTED**.
- Six tasks admitted/running with exact Session IDs and leases, but code outcomes require independent green tests and peer review. No observed code changes are recorded in this plan as complete until evidence arrives.

## Requirements and invariants

### Acceptance contracts

- AC-01: New measured CPU/memory/IO/GPU graphs hydrate with native actual samples on first visit and after restore; no fabricated data, no duplicated points, truthful source and reduced-cadence gaps.
- AC-02: CPU Time ≠ CPU Utility; per-PID identity/account and PPL restrictions exact; wrong PID generation fails without side effects.
- AC-03: Complete process control transformations apply only after explicit review and conditional prior state, no arbitrary live-process test, preserve non-owned native flags; show partial-failure receipts.
- AC-04: Single Processes workspace with advanced columns and accessible interaction at desktop, 100% no standalone Details page, no second process poller.
- AC-05: Services/startup/Run New Task semantics are documented/guarded; no unsupported startup impact invented from current CPU or network counters.
- AC-06: Independent tests reproduce the bug and fail when reverted, negative behavior and real Windows representative sample. Existing suites stay green and memory/CPU overhead is measured with comparably configured builds.
- AC-07: Release readiness only after signed/native installed WebView2/upgrade/uninstall, guarded IFEO restoration, agent permissions; never inferred from JS mocks.

### Non-goals and hard constraints

No hidden Task Manager hooks, kernel hacking, broad reverse engineering, duplicate OS sampler, additional Details tab, unapproved host service/registry changes, excessive always-running hidden worker. No cross-lane overwrite, stage/commit/reset, broad file cleanup, fake benchmark, model fallback or unsanctioned delegation. Workmark and Silica swarms remain separate.

## Design and decision

### Relevant system boundary

Windows NT/PDH/WDDM/SCM/registry/token → existing native Rust sampler and bounded optional providers → immutable snapshots and monotonic generations → Tauri IPC → React Processes/Performance and opt-in native controls. MCP operates through its separately permissioned bridge. Shared `lib.rs`/app.tsx owned by F for integration; file claims and peer messages required for writes.

### Alternatives and decision

| Candidate | Strength | Limitation / risk | Evidence | Verdict |
| --- | --- | --- | --- | --- |
| Clone Taskmgr.exe/process hooks | Superficial source similarity | Private/unstable; process already stalls; not independently trustworthy | Existing project warning and Taskmgr source availability | Reject |
| Second sampling engine for feature parity | Localized development | Duplicate memory/cpu/wakeups, divergent windows | Current native sampler exists | Reject |
| One source-owned Windows-native sampler, additive bounded provider enrichments and virtualized UI | API truth, low overhead, agent/GUI facts stay consistent | Requires evidence and peer contracts | Current Task architecture | Choose |
| Standalone Details/Users/App history without audited product need | Familiar Windows tab count | Duplication and user explicitly rejects Details | User requirement | Reject Details; study Users and App history separately |

Decision: six **shared-write but single-file-family owner** managed workers; F independent integration/QA as the only shared source writer with peer acceptance. Revisit if live ownership or task compatibility proves a different boundary.

### Unknowns and discriminating experiments

- CPU Utility across 23H2/newer: compare same time windows against authoritative PDH and matched GUI; don't treat different units as false parity.
- Group-aware affinity: single legacy processor mask must refuse multi-group machines until CPU Sets or thread group policy independently verified.
- Startup impact: requires historical boot telemetry and windows attribution; not inferred from current process IO.
- Real native UI cost: browser tests cannot substitute for installed WebView2 or shell identity/IFEO lifecycle.
- If any peer claims a source with current external owner: stop modifications, request a scoped contract and let original owner finish.

## Implementation milestones

### M1: Six-member admission, model and peer contract — VERIFIED

- Depends on: none
- Owner: coordinator.
- Changes: `PEER-CONTRACT.md`, six explicit pinned WorkerExecutionProfiles, six reserved tasks with leaseGeneration=1.
- Verification: native OXP swarm `get`, `task.runs`, six `openfork_session.selection`: **6 bound / 6 running / 6 hard-pinned key2 max**.
- Completion: accepted for model/delegation control, NOT product parity.

### M2: Peer baseline, claims, cross-peer interfaces — IN PROGRESS

- Depends on: M1
- Owner: A–F; F single-writer integration.
- Changes: native swarm P2P messages, claims, peer-owned first milestones. Coordinator blackboard priorities v1 and six safe-boundary steers.
- Verification: swarm message.list and claim.list; F's 192 Rust + 464 frontend baseline; peer C/E/D/A initial interface requests and F integration acknowledgements recorded.
- Completion: ALL six peers issue scope/evidence reports and reciprocal requests; no overlapping writers; direct P2P not merely host narration.

### M3: Independently tested vertical source improvements — IN PROGRESS

- Depends on: M2 per owner; disjoint work can parallelize.
- Owners: A history/metric provenance, B WDDM/IO sources, C protected process controls, D Processes UI/ARIA, E Startup/Services/Run, F regression probes.
- Changes: choose existing concrete parity failure in each lane, implement smallest complete scoped fix, negative tests and measured source.
- Verification: targeted Rust/Node tests and safe Windows fixtures (disposable child only for mutations), explicit source/counter semantics.
- Completion: independently verified end-to-end feature rather than code-only or plan-only.

### M4: Serialized cross-surface integration — PENDING

- Depends on: M3 interface handoff.
- Owner: F, after original owner approves exact minimal patch for `src/app.tsx`, `src-tauri/src/lib.rs`, and shared API contracts.
- Verification: full Rust + frontend tests, native compile, focused browser UIA, IPC compatibility, process negative tests and provenance.
- Completion: no lost concurrent edits and all source schema/hot sampler invariants retained.

### M5: Windows-native differential and beta readiness assessment — PENDING

- Depends on: M4 and separate release/IFEO/MCP lanes.
- Owner: F coordinates read-only evidence; other independent existing owners retain authority.
- Verification: aligned windows CPU/RAM/graph/asset measurements, actual native WebView2, controlled guest install/upgrade/uninstall; code signature, IFEO rescue, agent grants/revocation.
- Completion: strict pass matrix; if any release gate lacks real evidence, beta remains BLOCKED, not silently deemed passed.

## Verification and acceptance

| Criterion | Test / measurement | Expected result | Observed result | State |
| --- | --- | --- | --- | --- |
| AC-01 | native compact replay + browser first visit/minimized restoration | >0 measured historical, no fake points, no full forensic IPC | previous fixture 54 samples; new peer validation pending | PARTIAL |
| AC-02 | native PID FILETIME + token/critical/PPL + negative | stale PID denied without mutation | prior 192 Rust tests baseline; C work pending | PARTIAL |
| AC-03 | disposable child controlled rollback + UI confirmation | correct previous mask/priority checks | existing EcoQoS+affinity prior tests; composite pending | PARTIAL |
| AC-04 | no Details route + 20k table / UIA keyboard | one virtualized Processes workspace | prior 20k browser test; native UIA pending | PARTIAL |
| AC-05 | SCM/startup/Run New Task tests | truthful source, explicit privilege | E investigating actual source, pending code | PENDING |
| AC-06 | full suites against M2–M4 code | no regressions; observed resource budget | F prechange baseline 192 Rust and 464 JS | PENDING |
| AC-07 | signed installed WebView2 + IFEO/MCP checks | all hard gates passed | NOT EXECUTED | BLOCKED |

## Risks, rollout and recovery

- Source ownership: shared-write but per-file exclusive claims; never reset another owner's untracked source; F serializes shared patches.
- Windows critical services: never change user processes, system registry/services, or Taskmgr live process during tests; disposable test children only, restore in finally/RAII.
- Model: all six actual session selections are key2/max, not merely desired. No fallback if provider fails; declare blocked.
- UI accessibility: no standalone Details; avoid invented usernames, startup impact or hidden default CPU formulas.
- Release: old attested NSIS predates Nov 1 source; must never claim latest source installer when not rebuilt.
- Recovery: exact file revalidation/peer review and surgical edits only. No commit/rollback assumption for unborn main.

## Progress log

- [x] 2026-11-01 02:52 CST — OXP `list` showed no Task swarm. Existing six Workmark W1, separate Silica and STEMtok swarms identified; not duplicated.
- [x] 2026-11-01 02:52 CST — model_catalog confirmed DeepSeek V4.1 Flash key2 `zen-e48e89e45d7b`, `max`.
- [x] 2026-11-01 02:52 CST — new six-worker Task swarm admitted, six working runs/leases, sessions verified model selection.
- [x] 2026-11-01 02:54 CST — coordinator blackboard posted. All six direct session `steer` messages accepted at safe boundaries.
- [x] 2026-11-01 02:55 CST — P2P direct messages proven: E↔F Run New Task integration agreement, C→D/F Efficiency Mode, A→B/D/F CPU Utility history, D UX request and F baseline.
- [ ] M3 A–F bounded source/test implementation and independent peer challenge (ongoing).
- [ ] M4 actual integrated test rerun and native build; only mark on observed output.
- [ ] M5 installed Windows release and product parity evidence; never presume.

## Decision log

- 2026-11-01 — Reuse canonical unborn main without worktree split because no commit HEAD, and explicit single-writer claims; no destructive git.
- 2026-11-01 — Model account `zen-e48e89e45d7b` verified as Go key2, no model fallback.
- 2026-11-01 — First priority actual source correctness and OS data contracts, not visual tab count; user rejects Details.
- 2026-11-01 — Shared `src/app.tsx`/`src-tauri/src/lib.rs` integration requests to F, peer-owned modules first.
- 2026-11-01 — No live Taskmgr launch/stop for parity since existing Taskmgr host instabilities; use safe read-only references and guest testing.

## Open questions and handoff

- Unknown: whether external non-swarm Task workers own code; the latest Task source timestamps and current session registry did not show Task workers; inspect any new peer claims before editing.
- Unverified: native install build after Nov 1 changes, true 23H2 vs 25H2 CPU UI agreement, full application grouping parity, full Efficiency Mode transition and restart restoration, all practical complex native UIA.
- Next highest-value action: A–F complete P0 source/test; peer F evaluate contracts, run source-level regression and issue precise blocked/verified scorecard; Taskmgr parity release remains blocked.
- Continue safely: use same swarm ID and its six Session IDs. **Never create another six-agent Task swarm on retries; use `creation.lookup` with requestKey `task-parity-20261101-6peer-key2max-v1` and `get`/task.runs when the response is unclear.** Preserve other Workmark/Silica swarms and original untracked files.
