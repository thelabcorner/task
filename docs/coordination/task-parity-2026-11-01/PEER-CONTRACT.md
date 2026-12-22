# TASK-PARITY-2026-11-01 — Six-peer native Windows parity ExecPlan / P2P contract

Status: coordinator-authored live execution charter, **not implementation evidence**.
Root: /webstormprojects/task (canonical: C:\\Users\\slooshied\\WebstormProjects\\task)
Source state: unborn `main`; nearly all project source currently untracked. NEVER assume untracked = disposable.
User objective: genuine, exceptionally performant Windows-native Task Manager replacement, feature parity or better, **no separate Details page**. ALL process detail is in the one rich Processes workspace.
Assigned model for ALL six peers: `opencode-go/deepseek-v4.1-flash`, account `zen-e48e89e45d7b` (OpenCode Go key2), variant `max`, hard pinned. No fallback, no other models or hidden subdelegation.

## Operating rules (code-planning v1.0.0 user-supplied skill)

Plan AND implement. First inspect actual repo `docs/task-manager-parity-audit-2026-10-31.md`, `docs/task-unified-processes-parity-2026-10-31.md`, `docs/task-process-security-parity-2026-11-01.md`, `docs/task-process-scheduling-parity-2026-11-01.md`, current file modifications and other worktrees. Follow local AGENTS.md if present. For every objective: baseline + exact source path/line; alternative vs reuse; design interface; RED and GREEN proof; negative and race tests; bounded benchmarks where performance is claimed; unresolved real-native acceptance flags; tests and handoff. Use `code-planning` supplied skill's evidence-first seven-stage workflow (inspect → problem → alternatives → design → milestones → adversarial review → execute). Keep living plan, no invented work or successful test results.

### P2P peer requirements
- Six **equally empowered** task owners, not six isolated answer generators. Each worker owns an exclusive file family below and may READ any other peer's code/tests.
- BEFORE editing a shared or ambiguous file, post a direct message to other affected owners, acquire a swarm claim for the exact path/scope (where available), and obtain single-writer agreement. No unilateral edits to common `src-tauri/src/lib.rs`, `src/app.tsx`, `src/lib/processes.ts`, Cargo.toml, workspace preferences, tests of other peers, or shared build configs. Ask D/F as integration owners. If an edit collides with live outside work, stop touching that file; instead publish a minimal patch contract / new isolated module.
- Direct peer messages contain `intent | observed evidence | requested interface | exact owned paths | requested review | tests | blocker`. Send at start, every material interface change, blocked dependencies, and completion. Do NOT rely on coordinator forwarding alone. Check peer messages, handoffs, blackboard, and task dependencies while working. Any reviewer discovering an issue sends a reproducer to the writer, not a competing edit.
- Explicit per-peer evidence files under `docs/coordination/task-parity-2026-11-01/` and test outputs in peer-owned directories; label direct Taskmgr GUI equivalence separately from independent Windows PDH/API parity. Test each feature on at least one live Windows representative fixture when safe; disclose when not.
- NO Windows Task Manager process termination/restart. NO IFEO registry interception, elevation, service install, OS takeover, sign/deploy, or test installer on the owner's workstation. NO unapproved external process mutation. Scheduling controls test only disposable owned children with guaranteed restore. No commits, resets, cleans, broad staging or destructive changes to other lanes. Preserve current Task.exe running.
- Stop broad Sisyphean investigative detours. Work towards complete small generalized vertical slices and demonstrable end-user parity. No second monitoring/sampling engine, no platform-private Taskmgr hook. Windows native API semantics, independent differential counters, minimum overhead.
- Integration review: F independently verifies native source, TS/types, Windows compile, browser and UIA where safe, persistent/invalid input, history source, memory/CPU overhead. F MUST NOT certify beta without signed, installed WebView2 lifecycle, guarded IFEO recovery and resource budgets.
- Decision rule: only claim `PASS` after actual code and checked tests; `PARTIAL` for fixture-only, missing actual native GUI, or limited OS versions; `BLOCKED` on tooling/permissions; leave release gate red until all proven.

### Exclusive peer roles

**A — CPU, RAM, history semantics**: Native CPU PDH/NT and memory source definitions, per-core/history hydration and minimized/background-cadence, source provenance, no fake zeros, targeted native tests and controlled Taskmgr/PDH references. Own only `src-tauri/src/monitor_history.rs` and `src/lib/monitor-graph-hydration.ts`, and A-named new modules/tests. `monitor.rs`, `lib.rs`, `use-monitor.ts` are SHARED — request D/F integration. Need per-process CPU Time vs Utility across 23H2 vs later builds, no labelling mismatches as parity. A first checks other ongoing CPU/memory PDH lane before mutations.

**B — GPU, disk, network observability**: Windows WDDM/engine and VidMm memory, physical disk vs per-process I/O, network interface rate/source correctness. Own native `src-tauri/src/windows_gpu.rs`, `src-tauri/src/physical_disk.rs`, `src-tauri/src/system_devices.rs`, and B-named new tests/modules. Avoid A sampling and frontend UX. Establish actual sparse/no-data semantics and adapter join; maintain vendor fallback as labelled, not substitute NVML totals for Taskmgr WDDM.

**C — Safe process control & inspection**: Strict PID+creation identity, protected/PPL and critical-process refusal, process action parity including true composite Efficiency Mode vs EcoQoS-only, CPU Sets >64 support research, affinity rollback, wait-chain/dump feasibility, user SID/elevation. Own `src-tauri/src/process_eco_qos.rs`, `src-tauri/src/process_affinity.rs`, `src-tauri/src/process_mutation_safety.rs`, `src-tauri/src/process_security.rs`, and C tests/new native modules. Coordinate with existing native process-actions owner if any. Don't alter user programs; test disposable children with restore. Do not assert complete Efficiency Mode based on EcoQoS alone.

**D — Unified Processes UI & native accessibility**: ONE Processes page, no Details tab, progressively disclosed columns, snapshot identity and graph UX; header graphs, UIA/keyboard, high DPI, dense shadcn-zinc. Own `src/components/process-table.tsx`, `src/components/process-column-picker.tsx`, `src/components/process-inspector-tabs.tsx`, `src/components/process-eco-qos-fields.tsx`, `src/components/process-affinity-fields.tsx`, `src/components/process-security-fields.tsx` and D-named UI tests. `src/app.tsx` shared: request F integration. Do not overlap ongoing application HWND/AUMID grouping parity owner; no unverified PID descendants as app group.

**E — Startup / Services / Run task and native lifecycle**: Cover existing native StartupApproved & SCM, permissions, delayed/offline state, startup impact measured vs unavailable, Run New Task/UAC semantics, responsiveness and no hot-path poll. Own `src/components/startup-apps-panel.tsx`, `src/components/services-workspace.tsx`, `src-tauri/src/services_control.rs`, `src-tauri/src/task_launch.rs`, E-named new modules/tests. Read-only audit current IFEO release lane; do not touch registry takeover, active packaging or Windows services on live host. Avoid modifying existing other-lane work.

**F — Independent adversarial integration / release QA**: Own only NEW `scripts/task-parity-swarm-20261101-*.mjs|.ps1`, `tests/task-parity-swarm-20261101-*.test.mjs`, `docs/coordination/task-parity-2026-11-01/F-*`. Source-audit A–E, verify baseline coverage, cross-route native protocol/schema, compare actual Windows Task Manager/PDH without starting/restarting Taskmgr, simulated browser vs real WebView2 distinction, build manifest, tests and resource budgets. Maintain owner handoff & final readiness matrix. Shared `src-tauri/src/lib.rs` and `src/app.tsx` integrations by explicit peer agreement only, never overwrite external lane's uncommitted work. Absolutely no sign-off based solely on compilation or fixture screenshots.

### Objective pass matrix
- Full CPU Time/Utility source, graph capture before visiting Performance, reduced-cadence gaps, correct 60/90s and source labels.
- Hardware: WDDM engine max vs NVML, VRAM shared and per-process correctness, disk PhysicalDisk vs process I/O, network interfaces.
- One Processes page with all relevant advanced fields and native controls, no stand-alone Details, no duplicate sampler.
- Strict safety: same-second PID reuse, protected/PPL refusal, no guessing token/user, opt-in actions with explicit receipt/rollback, denied privileges.
- Startup/services/Run task verified, app grouping overlaps with existing owner avoided, non-UI agent controls remain independently permission-bound.
- Native Windows build/tests + TS/browser/UIA; quantitative performance budgets vs baseline, no unauthorised live-machine change.
- Beta remains red until installed code-signed package, genuine upgrade/uninstall, IFEO verified restore, full agent grants/receipts and real-native GUI evidence.

### P2P checkpoints
P0 discovery: each peer publishes observed baseline, exact owned paths, parity gap list, tests and first chosen bounded milestone.
P1 contracts: each peer sends interface changes / dependent integration requests to every affected peer and secures single-writer ownership.
P2 first RED→GREEN: actual source change and reproducible focused tests. Report test count and environment.
P3 independent challenge: F + at least one non-owner peer reproduces, rejects overclaims, asks corrections.
P4 integration & scorecard: F runs suite and real Windows evidence; A–E fix regressions in owned files. Release gate truthful.
