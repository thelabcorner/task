# ExecPlan: Task Manager feature-plus-performance parity — six independent P2P implementers

> Status: IN PROGRESS — source-led baseline and delegation admission, not release-certified
> Last reconciled: 2026-11-01 local Windows; `C:\Users\slooshied\WebstormProjects\task`; unborn `main`, all source untracked.
> Authority: Plan-AND-IMPLEMENT, user explicitly authorized six OpenFork/OXP DeepSeek V4.1 Flash (OpenCode Go key2/max) peers. Not authorized: live workstation Taskmgr mutation, IFEO takeover, invasive install/uninstall or git commits.

## Purpose and outcomes

Task remains a **single-processes-workspace** replacement for Windows Task Manager. Preserve the existing native fast sampler, history-first Performance charts, advanced table and inspector. The goal is rigorous, native API-backed upgrades: actual composite Efficiency Mode; accurate CPU affinity on processor-group hosts; per-process GPU metrics with provenance; wait-chain and bounded dump inspection; independent integrated Windows desktop and package verification. Never substitute separate Details tab, duplicate collectors or guesses.

## Current state and evidence

### Environment / workspace
- Root: `/webstormprojects/task` (Windows `C:\Users\slooshied\WebstormProjects\task`). Git: `No commits yet on main`, all source untracked. Several prior independent lanes may still write.
- Native Rust `src-tauri/src/process_actions.rs` already offers priority classes; `process_eco_qos.rs` offers read/CAS Windows explicit process power throttling; `process_affinity.rs` supports a single processor group and refuses multi-group; `process_mutation_safety.rs` rejects Windows-critical/PPL. `src/components/process-inspector-tabs.tsx` integrates security, EcoQoS and affinity.
- `src-tauri/src/monitor_history.rs` and `src/hooks/use-monitor.ts` support first-visit graph hydration, with compact history IPC. Native Taskmgr comparison is build-specific; exact system Taskmgr file/OS version must be recorded.
- Existing `docs/taskmgr-native-app-group-coassignment-2026-10-31.md` is a **separate concurrent application-group owner**. Do not duplicate or edit its experiments.
- Source evidence: `docs/task-manager-parity-audit-2026-10-31.md`, `docs/task-unified-processes-parity-2026-10-31.md`, `docs/task-process-security-parity-2026-11-01.md`, `docs/task-process-scheduling-parity-2026-11-01.md`.
- Supplied code-planning v1.0.0 package `SKILL.md` examined by coordinator; use its evidence-first ExecPlan/ADR/verification protocol, preserve working tree and distinguish observed from hypothesized.

### Observed paths and behavior

| Claim | Evidence | Classification | Consequence |
| --- | --- | --- | --- |
| Efficient and native ongoing sampler exists | `monitor.rs`, `monitor_history.rs`, source acceptance logs | OBSERVED source | Do not introduce parallel scanner |
| Process-specific EcoQoS API exists | `process_eco_qos.rs` and actual disposable-child tests | OBSERVED source+test | Composite must reuse semantics, not rename existing control |
| Complete Taskmgr Efficiency Mode requires priority+EcoQoS | Microsoft Performance Diagnostics engineering article (linked in scheduling handoff) | AUTHORITATIVE REFERENCE | Requires coordinated CAS/rollback and native proof |
| >1-group affinity unsupported | `process_affinity.rs` explicitly refuses | OBSERVED | B requires CPU Sets architecture/evidence |
| Per-process WDDM and WCT/dumps incomplete | `task-manager-parity-audit-2026-10-31.md` + source search | OBSERVED current gap | C,D,E independent lanes |
| Native installed WebView2 and beta regression still open | release-attestation handoff | OBSERVED uncertified | F must not equate browser preview with native release |

### Baseline

Prior observed: Rust **192 passed +32 ignored**; frontend **464 passed +3 skipped**, none failed; browser preview Processes 20k/19 advanced columns 31 initial DOM rows, first-visit graph fixture 54 measured samples. **Re-run** after integration. Installed bundle and Taskmgr UI/pixel equality **NOT VERIFIED**.

## Requirements and invariants

### Acceptance contracts
- AC-01: One Processes workspace only; same stable PID+FILETIME identity across all request/response, no new continuous process scanner.
- AC-02: Composite Efficiency Mode with truthful Low priority+EcoQoS implementation, exact state verification, documented reversible failure semantics, protected/PPL refusal and negative tests.
- AC-03: Multi-processor-group CPU Sets either demonstrably correct and tested with source-backed Windows topology, or fail-closed with explicit honest limitation.
- AC-04: Per-process GPU hardware and engine attribution only from authoritative provenance, including multi-adapter/unknown distinction; no global metric invented as process metric.
- AC-05: Wait chain and user-mode dumps are on-demand and resource-bounded, process identity-safe, access-denied safe, never always-on; test-owned process only for mutation/large data.
- AC-06: F integration of verified source with no shared-file writer conflict; no regressions in Rust, TypeScript, Node frontend, browser acceptance, history and UI.
- AC-07: Native WebView2 and real release build verification explicitly states binary hashes/build timestamps, source version and remaining unsigned/installer/IFEO blockers; no false full-beta claim.

### Non-goals and hard constraints

No separate Details tab, no changed app grouping owner's files, no live Taskmgr.exe termination, no installed IFEO changes, no arbitrary real process mutation, no registry or production rollout, no git reset/clean/commit, no unapproved agent fallback, no invented QA evidence. User-visible changes should remain dense shadcn-zinc and progressive within established inspector.

## Design and decision

### Relevant system boundary
Windows NT/Win32/WDDM single sourced native Rust handlers → async Tauri commands → current selection-scoped inspector. OXP managed workers edit unique new lane files; F owns shared command registration/inspector integration. No broad new aggregation architecture until measured need. Authenticated external agent MCP read-only mutations remain unaltered.

### Alternatives and decision

| Candidate | Strength | Limitation / risk | Evidence | Verdict |
| --- | --- | --- | --- | --- |
| Recreate Microsoft Details and redundant worker collectors | Easy imitation of layout | Violates product contract, extra CPU/memory and divergence | Existing user correction | REJECT |
| Reuse native APIs, on-demand bounded inspectors + one F integrator | Genuine Windows semantics, minimal hot-path cost, locally testable | Requires exact identity/rollback and cross-agent coordination | Existing architecture and tested token/EcoQoS/affinity | CHOOSE |
| Copy/attach Taskmgr internal counters/hooks | Might mimic UI | Brittle, privileged, Taskmgr stalls, unsupported version | Taskmgr audit | REJECT |

Decision: six nonoverlapping independent vertical lanes and one unified integration owner. Revisit only if actual Windows API behavior falsifies a lane’s approach.

### Unknowns and discriminating experiments
1. Composite transaction: Windows priority and EcoQoS are separately set; failure after first mutation requires conditional CAS rollback. Experiment on **disposable child**, including forced second-leg failure; never claim atomicity.
2. CPU Sets: Does the Windows-supported process-default CPU Set API correctly cover group-aware affinities without altering thread restrictions? Check exact API, retrieval/generation binding, multi-group fixture; fail closed until proven.
3. WDDM: Taskmgr per-process GPU engine/VRAM on this Windows build may require privileged GPU ETW/PDH provider or WDDM adapters; distinguish actual process metrics from heuristics. If unavailable, do not fabricate.
4. WCT: Thread enumeration and deadlock flags can change during inspection; bounded snapshots and negative tests, no hangs.
5. Dumps: Output size, token security, path permission, sidecar executable/symbol handling; don't create a dump from a real user program.
6. Native WebView2/installer: no disposable VM inventory on Windows; avoid installed-life-cycle assertion and preserve running app.

## Implementation milestones

### M1: P2P admission, ownership, evidenced baseline
- Depends on: none
- Owner: coordinator + six managed workers.
- Changes: durable swarm with exact hard-pinned model/account/variant, peer contract, single-writer claims, task DAG, shared blackboard and reviews.
- Verification: OXP `swarm.get` returns six live-bound members with correct provider/account/variant; `task.runs`, worker `wait/result` show actual activity. Peer-to-peer messages and claims visible.
- Completion: AC-06 preparation. Recovery: never replay delegate blindly; use requestKey lookup.

### M2-A: Taskmgr composite Efficiency Mode
- Depends on: M1; owner A.
- Changes: new native orchestrator and UI, guarded policy prior-state/rollback and tests; F does integration.
- Verification: disposable child + forced failure + stale FILETIME, critical/PPL refusal, source inspect.
- Completion: AC-02. Recovery: rollback only if the observed state remains agent-authored (CAS).

### M2-B: CPU Sets multi-group
- Depends on: M1; owner B.
- Changes: new Windows CPU Sets native module/UX, capability gate, group-safe masks.
- Verification: >64 CPU hypothetical/topology fixture, Windows API invocation, cross-group error cases.
- Completion: AC-03. Recovery: fail-closed instead of partial false parity.

### M2-C: per-PID WDDM
- Depends on: M1; owner C.
- Changes: new authoritative GPU PID attribution reader and optional inspector, provider assessment.
- Verification: observed adapter/process evidence and zero-cost idle behavior, no invented process VRAM.
- Completion: AC-04. Recovery: show unavailable.

### M2-D: WCT
- Depends on: M1; owner D.
- Changes: native WCT inspection and UI; per-PID/created identity, bounded resources.
- Verification: disposable test process or read-only known wait, timeout and privilege tests.
- Completion: AC-05. Recovery: return partial/unavailable, release all handles.

### M2-E: safe dumps
- Depends on: M1; owner E.
- Changes: explicit user-mode dump workflow, size/storage/retention checks, no kernel dump.
- Verification: disposable child only, output format/signature/disk guard and cleanup.
- Completion: AC-05. Recovery: delete incomplete test-owned file, no unrelated files.

### M3: Integration, peer cross-review, independent native acceptance
- Depends on: supported M2 deliveries, owner F.
- Changes: F alone edits shared lib.rs/inspector settings, native and frontend acceptance, revised readiness ledger.
- Verification: AC-01/AC-06/AC-07, real Rust/TS/Node/browser tests and WDDM/native GPU gating where possible.
- Completion: source-safe verified and exact remaining unverified release gates. Recovery: surgical edits only; never mass reset.

## Verification and acceptance

| Criterion | Test / measurement | Expected result | Observed result | State |
| --- | --- | --- | --- | --- |
| AC-01 | grep/routes, React browser navigation, native snapshot read | One Processes route, no extra OS sampler | PREVIOUS PASS; re-run after integration | pending |
| AC-02 | native disposable child priority+EcoQoS, rollback | Strict CAS and restored state | NOT RUN | pending |
| AC-03 | CPU Sets Win32 source + group-aware tests | Accurate or truthful fail-closed | NOT RUN | pending |
| AC-04 | GPU process identity provenance and multi-adapter fixture | No guessed per-PID numbers | NOT RUN | pending |
| AC-05 | WCT bounded waits; disposable child dump | Read-only, storage capped, protected refused | NOT RUN | pending |
| AC-06 | cargo test; pnpm tsc; node --test; browser fixtures | Zero new failures and peer review | NOT RUN after peers | pending |
| AC-07 | source-attested native bundle and real WebView2 | Real binary claims only when tested | NOT RUN | pending |

## Risks, rollout and recovery
- Cross-lane file collision: F sole shared-file owner; explicit claims and directed handoffs.
- Provider routing drift: hard-pinned key2; inspect effective session metadata; cancel incorrect route instead of silently falling back.
- Windows process safety: disposable test targets only; RAII, protected classification, CAS before each mutation, reject inaccessible.
- SQLite/tool contention: 6 managed workers with bounded queries and a single shared Cargo build lease.
- Native acceptance: no intentional machine-wide Taskmgr/IFEO changes or installed package; source/sandbox preview is not an installed beta.
- Storage: dumps opt-in and size bounded; avoid orphaned crash dumps and generated multi-GB cargo target trees.

## Progress log
- [x] 2026-11-01 — Recalled existing Workmark six-peer swarm model route: opencode-go / deepseek-v4.1-flash / account zen-e48e89e45d7b / max hard pin, distinct Task swarm not present.
- [x] 2026-11-01 — Read uploaded code-planning SKILL.md and ExecPlan template; authored Task peer contract and this plan from inspected repo.
- [ ] M1 — create and verify six actual peers / P2P messages.
- [ ] M2-A–E — implement and receive evidence.
- [ ] M3 — integrate, validate and hand off.

## Decision log
- 2026-11-01 — Single Processes workspace supersedes mirror of Microsoft Taskmgr Details.
- 2026-11-01 — Native owner/security/EcoQoS/single-group affinity implemented; additional work chooses existing Windows API domain, not parallel sampler.
- 2026-11-01 — F sole shared integrator because checkout is unborn main, making worktrees/merges unreliable.

## Open questions and handoff
- Native Windows API source implementation and test fixtures differ across versions; owner B/C must prove rather than guess.
- Concurrent separate Taskmgr grouping lane status is not equivalent to validated production group model; do not overlap.
- Verify worker session liveness, effective model and P2P review, not merely Task status.
- Resume from peer contract `docs/coordination/TASK_PARITY_SIX_PEER_CONTRACT_20261101.md`, inspect live swarm state by ID, then accepted changes and tests before claiming release.

## 2026-11-01 supervision correction — build lease not exclusive

Observed two members holding the same OXP `build/cargo-exclusive` scope simultaneously; advisory claim cannot enforce OS-level serialization. Coordinator added and tested `docs/coordination/task-parity-20261101/task-cargo-exclusive.ps1` (`cargo --version` exit 0) using a real Windows named Mutex. All members MUST invoke Cargo through this wrapper, in addition to scoped advisory ownership and peer handoff. Coordinator sent remediation to A/D/F and published blackboard entry `campaign.cargo_serialization`.
