---
name: code-planning
description: Plan complex code changes using repository evidence, alternatives, explicit interfaces, ordered milestones, and measurable verification. Use for implementation plans, refactors, migrations, performance work, debugging investigations, architecture design, or planning an extended coding campaign; skip for trivial edits.
license: MIT
compatibility: Works with Agent Skills-compatible coding agents with repository-reading tools. Optional Python 3.9+ for plancheck.py.
metadata:
  domain: software-engineering
  version: "1.0.0"
---

# Code Planning

Turn a software-engineering objective into the **smallest credible, verifiable implementation path**. Prioritize the quality of decisions over the length of a document. Use the actual repository as evidence; a plausible plan grounded only in general experience is not an inspected plan.

## Operating contract

1. Follow user intent and applicable higher-priority instructions. Read relevant `AGENTS.md`, project instructions, established architecture and existing plans; do not override them with this skill. Do not assume permission to change production, deploy, commit, push, install dependencies, delete files, or spawn subagents.
2. Distinguish **planning-only** from **plan-and-implement**. For planning-only, inspect and produce the requested plan without editing product code; exploratory, non-mutating commands are appropriate. For plan-and-implement, carry the plan through bounded changes and tests, updating it when evidence changes. Never manufacture completed work.
3. Preserve the user's working tree and concurrent edits. Identify the active checkout/worktree and existing modifications before proposing operations that could affect them. Avoid destructive Git commands. Never clean, reset, force checkout, or overwrite existing work to simplify planning.
4. Separate **observed** facts, **inferences**, **assumptions**, **unknowns**, and **proposals**. Use `path:line`, symbols, observed tests, relevant logs, or authoritative links for material claims. A file path without inspection is a lead, not proof.
5. Use tools that exist in the current environment; do not invent paths, search results, tool access, test outcomes, benchmarks, or execution permissions. Where repository access is unavailable, explicitly label the plan *provisional* and give the smallest discovery step needed to firm it up.
6. Keep scope bounded. Reuse the existing design and implementation where reasonable, avoid speculative abstractions and unrelated cleanup. User requirements and real correctness/safety constraints beat aesthetic architectural preferences.

## Planning intensity (adaptive, not bureaucratic)

| Mode | Use when | Minimum output |
| --- | --- | --- |
| **Brief** | Localized, low-risk change with well-known code paths | Goal, confirmed touchpoints, steps, quick verification |
| **Standard** | Multi-file feature, meaningful refactor or unfamiliar subsystem | Evidence map, chosen approach/alternative, ordered work, acceptance checks, risks |
| **Deep / ExecPlan** | Migration, novel algorithm, architecture pivot, difficult bug, data/security change, major performance campaign or long-running effort | Self-contained living plan with constraints, decision records, dependency graph, detailed validation, rollback/handoff |

Escalate depth when the *cost of being wrong* or uncertainty increases, not merely because the user writes “comprehensive.” For consequential unknowns, investigate or run a bounded feasibility experiment **before** locking in an architecture. Avoid reading the entire repository, building an enormous design document, or running every test suite when the task does not justify it.

## Workflow

### 1. Recover intent and current state

- Restate the observable outcome, affected users/systems, what remains invariant, and what is out of scope. Capture hard constraints: runtime, API behavior, backwards compatibility, performance budget, deployment environment, developer workflow, licensing, and permissions.
- If the user asks to continue or remember earlier work and an authorized recall mechanism is available, retrieve the relevant prior state; reconcile it against **current** code rather than trusting history over the checked-out tree. If recall is unavailable, read local plans and evidence instead of pretending to remember.
- Inspect the active root, branch/worktree, current changes, applicable instructions, and **targeted** manifests and files. Follow callers/callees, data flows, tests, generated artifacts, and boundary contracts as needed. If a known blocker appears, investigate it rather than rephrasing it as a task.
- Establish the current baseline where it affects decisions: failing behavior, reproducible test, profile, benchmark, logs, or comparison against an existing implementation. Distinguish an unrun test from a failed test.
- For detailed reconnaissance patterns, read [references/repository-discovery.md](references/repository-discovery.md).

### 2. Model the problem and identify the actual leverage point

- Write a concise **problem statement**: observed behavior → cause or competing hypotheses → desired measurable behavior. Distinguish symptoms from root causes and missing evidence from facts.
- Trace the change's real boundaries: entry points, owners, dependencies, public contracts, persistence, error handling, concurrency, state transitions, lifecycle, platform integrations, and compatibility surfaces. Map only affected slices of the system.
- Define **success conditions** before choosing an implementation. Prefer testable outcomes: exact input/output semantics, UI interaction, latency/throughput, resource envelope, failure behavior, correctness invariants, deployment safety. A passing build alone is insufficient.
- Identify non-goals and “do not break” invariants. If exact parity is requested, enumerate all required behaviors and separately list untested areas; a passing fixture subset does not establish broad fidelity.

### 3. Generate alternatives, then eliminate

- Include the existing approach / **no change** when credible. Consider reuse, extending a local abstraction, minimal patch, architectural repair, library integration, or focused experiment as appropriate. Don't demand three alternatives when only one is feasible.
- For each serious candidate assess: correctness and invariant coverage; fit with established architecture; measurable upside; implementation and maintenance cost; regression/blast radius; reversibility; operational complexity; testability; unknowns. Compare on the user's priorities, not a universal numerical score.
- Prefer the simplest approach that **meets all hard constraints** and has an acceptable verification path. Where solutions trade off on multiple objectives, record Pareto differences without inventing a single “best” ranking or claiming quantitative gains without measurement.
- If an unknown can reverse the choice, specify a **decision experiment**: hypothesis, minimal fixture/prototype, controls, metrics, threshold, maximum effort, and follow-on action for each possible result. Never package guesses as certainty.
- Record why the chosen option beats the strongest rejected option; use an ADR for consequential or durable architectural choices.
- See [references/decision-methods.md](references/decision-methods.md) for trade-off discipline, sensitivity analysis, spikes, and stop rules.

### 4. Design the integration, not an isolated patch

For affected components, make ownership, interfaces, data contracts, invariants, and failure behavior concrete. Name real modules/functions if inspected, otherwise write discovery placeholders clearly. Address relevant cross-cutting concerns **only when they apply**:

- API compatibility, validation, serialization, versioning, schema migration, caching/invalidation, transactional boundaries.
- Race conditions, idempotence, retries, cancellation, lock/lifecycle ownership, stale data, startup/shutdown, partial failure.
- Security trust boundaries, authentication/authorization, secrets/PII, untrusted input and supply-chain implications.
- UI state transitions, accessibility, keyboard behavior, focus, empty/loading/error states, density and design-system consistency.
- Complexity, memory, cold/warm performance, hot paths and benchmark methodology.

Consult [references/architecture-and-rollout.md](references/architecture-and-rollout.md) when the change touches these areas. Avoid premature extensibility; name the extension point only if there is a concrete consumer or near-term requirement.

### 5. Compile the plan into independently verifiable work

- Break work into **vertical slices** that leave the system coherent and prove increasing amounts of the desired behavior. Put preconditions, tests and migration foundations before changes that depend on them.
- Give each milestone: stable ID, outcome, relevant files or discovery target, dependencies, implementation tasks, proof/test, completion criterion, and rollback/recovery strategy when needed.
- Use an ordered dependency graph; distinguish parallelizable analysis from edits that might collide. Never assume multi-agent delegation is allowed. Do not manufacture precise dates or effort estimates; use relative complexity or explicit assumptions if useful.
- Tie every acceptance criterion to one or more tests, observations or manually reproducible procedures. Include negative, boundary, parity, and failure cases proportional to risk.
- For deeper plans use [assets/EXECPLAN_TEMPLATE.md](assets/EXECPLAN_TEMPLATE.md); for ordinary work use [assets/BRIEF_PLAN_TEMPLATE.md](assets/BRIEF_PLAN_TEMPLATE.md). Plans should be **self-contained enough for another agent with repository access to resume**.

### 6. Adversarially audit before committing to the approach

Before finalizing, challenge the plan:

- **Evidence:** Which important claims are assumed, stale or derived from uninspected code? What observation would falsify the diagnosis?
- **Scope:** Are we changing the right subsystem? Did we include hidden integrations, legacy behavior, old worktrees, build steps, or API consumers?
- **Counterexample:** Which input, state transition, concurrency schedule, security boundary, or failure mode breaks this design?
- **Architecture:** Could existing code, data types, utilities or dependencies solve it more simply? What happens if the strongest rejected option is right?
- **Verification:** Would the tests fail on the current buggy version? Can the experiment measure the promised outcome? Is the baseline comparable?
- **Delivery:** Is every step independently testable? Are backwards compatibility, rollout, rollback, and recovery considered where needed?

Revise the approach to address **material** findings, not to add ornamental caveats. For a formal review use [assets/PLAN_REVIEW_TEMPLATE.md](assets/PLAN_REVIEW_TEMPLATE.md).

### 7. Execute only when authorized; keep the plan alive

When implementation is requested, establish a baseline, make a bounded vertical change, run the narrowest useful tests, expand verification proportional to risk, and record observed outcomes. Fix introduced failures; differentiate existing failures and unavailable tools. Remeasure performance/fidelity with reproducible comparable runs. Revisit the plan if a dependency, invariant, performance result, or diagnosis is falsified; log the new decision and keep earlier progress intact. Finish with observed results, remaining risk, exact unverified areas, and next highest-value action. Never declare a milestone complete on intention alone.

Use [references/verification-and-evidence.md](references/verification-and-evidence.md) for test design, regression, parity, benchmarking and release proof. For extended work, maintain an explicit handoff in [assets/HANDOFF_TEMPLATE.md](assets/HANDOFF_TEMPLATE.md).

## Output contract

For ordinary requests, present this concise structure, scaled to complexity:

1. **Goal & invariants** — desired behavior, non-goals, constraints.
2. **Repository evidence & baseline** — verified paths/symbols, reproduction, missing evidence.
3. **Decision** — chosen route, important alternatives, trade-offs, why.
4. **Implementation path** — ordered milestones, integration points, dependencies, deliverables.
5. **Verification** — test/benchmark matrix and objective pass criteria; relevant failure and regression cases.
6. **Risk & handoff** — blockers, rollback when needed, outstanding decisions, next action.

Use direct prose for small plans. Use tables/diagrams only if they clarify dependencies, interfaces or comparisons. For a continuing campaign use an ExecPlan on disk if authorized. Do **not** replace a high-quality short plan with a generic long template; do **not** imply that a generated plan is already implemented.

## Skill resources

| Load when needed | Resource |
| --- | --- |
| Locating code, assessing worktrees, tracing behavior | [references/repository-discovery.md](references/repository-discovery.md) |
| Trade-offs, Pareto selection, experiments, counterfactuals | [references/decision-methods.md](references/decision-methods.md) |
| API, database, concurrency, UX, security, rollout | [references/architecture-and-rollout.md](references/architecture-and-rollout.md) |
| Tests, benchmarks, fidelity, confidence, completion proof | [references/verification-and-evidence.md](references/verification-and-evidence.md) |
| Task-specific planning tactics | [references/task-modes.md](references/task-modes.md) |
| Published foundations and source provenance | [references/sources.md](references/sources.md) |
| Templates for plan, ADR, review, handoff | `assets/` directory |
| Deterministic structural checks | `python scripts/plancheck.py path/to/plan.md --profile brief|execplan` |
| Measuring skill efficacy on real coding tasks | [evals/EVALUATION_PROTOCOL.md](evals/EVALUATION_PROTOCOL.md) |

Keep references selective. The main skill is the routing and decision contract, not a demand to read the entire bundle on each invocation.