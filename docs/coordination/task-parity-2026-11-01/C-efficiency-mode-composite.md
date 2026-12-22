# C — Native composite Efficiency Mode: guarded LOW-priority + EcoQoS transaction

**Peer:** TASK-C-IDENTITY-CONTROL · **Date:** 2026-11-01 (America/Chicago)
**Canonical checkout:** `C:\Users\slooshied\WebstormProjects\task` (unborn `main`, nothing committed or staged)
**Swarm:** `swr_k_cae9e9d75c363be3cad358a2e583c575c04e3734`
**Model actually running:** `opencode-go/deepseek-v4.1-flash`, account `zen-e48e89e45d7b`, variant `max` (no fallback, no sub-workers)

**Status: `PARTIAL` at product level / native-API slice `PASS`.**
Native source + live Windows tests are green. There is **no** Tauri registration yet (F owns `lib.rs` and has the exact text), **no** UI component yet (D owns it), **no** installed-WebView2 or live-Taskmgr equivalence evidence. Nothing here certifies beta.

---

## 1. Baseline that was actually inspected

| Fact | Exact source |
| --- | --- |
| EcoQoS read/write exists, masks only, no priority | `src-tauri/src/process_eco_qos.rs:157-203` (pre-change `set`), `:148-154` (`read`) |
| Priority read/write is a separate module with no critical/PPL gate | `src-tauri/src/process_actions.rs:111-160` |
| Affinity refuses multi-processor-group mutation | `src-tauri/src/process_affinity.rs:123-149`, `:157-163` |
| One shared fail-closed safety check | `src-tauri/src/process_mutation_safety.rs:4-42` |
| Commands registered today (EcoQoS + affinity only) | `src-tauri/src/lib.rs:299-317`, `:421-424` |
| Composite Efficiency Mode explicitly open | `docs/task-process-scheduling-parity-2026-11-01.md:51-53` |
| EcoQoS alone must not be called Efficiency Mode | same doc, `:11-13`, `:51` |

External semantics checked this session, not assumed:

- Microsoft Performance & Diagnostics, *Reduce Process Interference with Task Manager Efficiency Mode* (2022-02-16): "When Efficiency mode is enabled on a process, it a) reduces process base priority to low, and b) sets QoS mode to EcoQoS." The same post notes Edge/Chrome self-apply a similar pair, so Task Manager also **displays** Efficiency mode for states Task did not set.
  <https://devblogs.microsoft.com/performance-diagnostics/reduce-process-interference-with-task-manager-efficiency-mode/>
- `PROCESS_POWER_THROTTLING_STATE` / `SetProcessInformation`:
  <https://learn.microsoft.com/windows/win32/api/processthreadsapi/ns-processthreadsapi-process_power_throttling_state>
- `IsProcessCritical`, `PROCESS_PROTECTION_LEVEL_INFORMATION`: already used by `process_mutation_safety.rs`; unchanged here.

**Honest mapping caveat:** Microsoft's post says "low" without naming the constant. This slice uses `IDLE_PRIORITY_CLASS` (`0x40`) and keeps Task's existing vocabulary (`priorityLabel: "idle"`), with the UI instructed to render `Low (0x40) / Idle`. The claim "Task Manager's Details list labels `0x40` as Low" is documentation/observation-based and was **not** re-verified against live Taskmgr UI on this host. That remains an F gate; do not accept it as proven from this document.

## 2. Alternatives considered and why rejected

1. **Relabel the existing EcoQoS toggle as "Efficiency mode."** Rejected: directly contradicts the Microsoft definition and the existing parity report; it would be a false parity claim.
2. **Set priority Low only.** Rejected: loses EcoQoS, the power-efficiency half.
3. **Set EcoQoS first, then priority.** Rejected: a failed second write would leave EcoQoS on a Normal-priority process with no rollback, and Task Manager would show a partial state attributed to Task.
4. **Use `SetPriorityClass` through `process_actions.rs` and `SetProcessInformation` through `process_eco_qos.rs` as two independent calls.** Rejected: two modules, two handle opens, two opportunities for PID reuse or an intervening third-party write, no shared compare-and-set.
5. **New sampler / background watcher that keeps every process in Efficiency Mode.** Rejected: forbidden duplicate sampling, and it would mutate user programs without an explicit per-action confirmation.
6. **CPU Sets / multi-group affinity in the same slice.** Rejected as scope creep with a different risk profile; still open (see §8).

## 3. Implemented design (one file, my exclusive scope)

`src-tauri/src/process_eco_qos.rs` (single writer; swarm claim generation 1).

| Piece | Line |
| --- | --- |
| `EfficiencyModeSnapshot` (priority + masks + composite) | `:24` |
| `EfficiencyModeReceipt` (`prior_*`, `changed`, `restored`) | `:48` |
| `LOW_PRIORITY = 0x40`, label table, `restorable_priority` | `:85-94`, `:96`, `:107` |
| `composite_state` (pure classification) | `:120` |
| `efficiency_masks` (preserve unrelated bits) | `:137` |
| `read_efficiency` | `:467` |
| `apply_efficiency` | `:477` |
| `restore_efficiency` | `:552` |
| `guarded_handle` (query-only check, then write handle re-check) | `:247` |
| `confirm_after_write` (post-write verification + rollback) | `:337` |
| `rollback` (ownership-bounded undo, third-party aware) | `:418` |

**Transaction, in order**

1. Validate the request *before* a writable handle: mask consistency (`state & !control == 0`), restorability of the observed priority class.
2. `guarded_handle`: open **query-only**, verify exact full `FILETIME` identity via `GetProcessTimes`, run the shared critical/PPL refusal, then open a write-capable handle and re-verify identity **and** the shared refusal on that handle. Task never holds a write-capable handle for a protected/critical process, and identity is proven on the exact handle used for the mutation.
3. Compare-and-set on the **triple** `(priority class, control mask, state mask)`. Any mismatch or unreadable half refuses with `"Process priority or power policy changed since inspection; refresh and retry."` — before any write.
4. Write `IDLE_PRIORITY_CLASS` if needed, then EcoQoS execution-speed bit while preserving timer-resolution and future flag bits.
5. `confirm_after_write`: re-check identity, read back the state, require it equals the target. **Every** failure path (identity, unreadable, unexpected value) attempts a rollback and reports `… were restored`, `… rollback incomplete: <reasons>`, or `… a newer change by another writer was left untouched`. There is no bare `?` after a write.
6. Rollback is ownership-bounded: it re-reads current state and undoes only fields that still hold *our* written value; a newer third-party change is left alone and reported as such (it is never described as "restored").

**Restore** takes the caller's `prior_*` triple, validates it (no Realtime, consistent masks), and performs the same CAS + write + verify + rollback. It refuses when either half drifted.

**Crash semantics (explicit, not overclaimed):** if Task exits while a process is in Efficiency Mode, the process stays at Low + EcoQoS. The receipt lives only in memory/UI; there is no OS-persisted or restart-persisted rollback. A user (or the process exiting) must undo it.

**No atomicity claim across the two Win32 setters.** The two writes are sequential; correctness comes from CAS + verification + bounded rollback, not from a kernel transaction.

## 4. RED → GREEN evidence

**RED** (tests written first, before any implementation):

```
cargo test --manifest-path src-tauri/Cargo.toml --lib process_eco_qos --no-run
-> error: could not compile `task` (lib test) due to 35 previous errors
   E0425 ... cannot find function `composite_state` / `efficiency_masks` /
   `restorable_priority` / `priority_label` / `read_efficiency` /
   `apply_efficiency` / `restore_efficiency`
```

**GREEN:**

```
cargo test --manifest-path src-tauri/Cargo.toml --lib process_eco_qos
-> 9 passed; 0 failed; 0 ignored; 236 filtered out
```

**Bounded live measurement** (real Win32 calls on a disposable `powershell.exe` child, dev/debug build, one run, not a p99):

```
bounded composite transaction: apply 35.1µs, restore 27.1µs
```

Assertions bound each transaction to `< 250 ms` so a future polling/bulk regression fails the test.

**Negative and adversarial cases actually exercised**

| Case | Expected and observed |
| --- | --- |
| Stale expected priority with fresh masks | refuse `changed since inspection`, no write |
| Forged `creation_ticks` (`+1`) on apply and restore | refuse `identity changed`, no write |
| Task's own PID | refuse `Task cannot change its own process...`, no write |
| Realtime prior class | refuse before any write (`restorable_priority`) |
| Restore target Realtime | refuse, no write |
| Restore after drift | refuse `changed since inspection`, no write |
| Re-apply when already full | `changed == false`, no redundant write |
| Injected post-write readback failure | error says `readback failed` **and** `previous priority and power policy were restored`; independent read proves the child is back to its prior triple |
| EcoQoS-only state | `composite: "partial"`, `partialReason: "ecoWithoutLowPriority"`, `efficiencyMode: false` — never "Efficiency mode" |
| Unrelated power bits (timer resolution) | preserved across apply and restore |
| Reaped child | RAII `kill()` + `wait()` in every live test; restore verified after mutation |

**Environment:** Windows 11 23H2 22631, 24 logical CPUs, single processor group, Rust/cargo 1.99.0, dev profile. `GetActiveProcessorGroupCount() == 1` here, so multi-group behaviour is **not** exercised by these tests; the existing affinity module refuses mutation when it is `> 1`.

**Independent review history (kept because it is real):** B ran the focused suite as a non-owner while my hardening edit was mid-landing and got `8 passed; 1 failed` at the self-refusal assertion. It was a genuine, test-only regression from the new query-first ordering, not a build race: the test passed Task's own PID with the *child's* FILETIME, so the identity guard now fired before the self guard. Fixed by giving the self case Task's own exact identity. B's reproducer and this fix are recorded here; the corrected run is 9/9.

**Independent execution now corroborated twice.** B re-ran the exact focused command after the fix: 9 passed, exit 0. A then performed a source review of all five invariant checks (all PASS) and independently executed `cargo test --manifest-path src-tauri/Cargo.toml --lib process_eco_qos -- --nocapture` -> 9 passed / 0 failed; `bounded composite transaction: apply 35.8µs, restore 29.3µs`; 255 filtered out. A reported no defects and no reproducer. Cite: independent non-owner source PASS + execution 9/9.

## 5. Full-suite context

Current, re-run after B landed their disk-active-time fix:

```
cargo test --manifest-path src-tauri/Cargo.toml --lib --quiet
-> 220 passed; 0 failed; 32 ignored
```

Earlier in this session the same command was `209 passed; 4 failed; 32 ignored`, with all four failures in `physical_disk::tests::*` — B's exclusive file, which B confirmed was **expected RED** for their in-flight counter-assembly change (`% Disk Time` vs `100 − % Idle`). I sent B the reproducer rather than editing their file; B fixed it in `physical_disk.rs` and the suite is now green. The transient red was never attributable to `process_eco_qos.rs`, which was 9/9 green in every run.

`task_launch` (E's lane, previously blocked by my in-flight RED compile) is `8 passed; 0 failed`. The shared lib test target compiles and runs; the E0425 blocker E reported is cleared.

## 6. Interface contract (unchanged, as accepted by D; integration text held by F)

Commands (not yet registered — F applies the exact text sent in P2P):

- `get_process_efficiency_mode { pid, creationTicks } -> EfficiencyModeSnapshot`
- `apply_process_efficiency_mode { pid, creationTicks, expectedPriorityClass, expectedControlMask, expectedStateMask } -> EfficiencyModeReceipt`
- `restore_process_efficiency_mode { pid, creationTicks, expectedPriorityClass, expectedControlMask, expectedStateMask, priorPriorityClass, priorControlMask, priorStateMask } -> EfficiencyModeReceipt`

`EfficiencyModeSnapshot`: `creationTicks`, `priorityClass`, `priorityLabel` (`idle|belowNormal|normal|aboveNormal|high|realtime|unknown`), `controlMask`, `stateMask`, `ecoMode` (`automatic|eco|high`), `efficiencyMode`, `composite` (`full|off|partial`), `partialReason` (`lowPriorityWithoutEco|ecoWithoutLowPriority|null`), `source`.

`EfficiencyModeReceipt`: `snapshot`, `priorPriorityClass`, `priorControlMask`, `priorStateMask`, `changed`, `restored`.

Rules for consumers: `efficiencyMode === true` only when `priorityClass === 0x40 && (controlMask & 1) !== 0 && (stateMask & 1) !== 0`. `partial` is never rendered as "Efficiency mode". `prior_*` is caller-supplied, CAS-verified state — not a signed or server-authenticated receipt.

## 7. Collaboration record

- Swarm claims generation 1: `process_eco_qos.rs`, `process_affinity.rs`, `process_mutation_safety.rs`, `process_security.rs`, `docs/coordination/task-parity-2026-11-01/C-*`.
- P1 direct requests: **D** (interface; D accepted, one counter: keep `priorityLabel: "idle"`; final enum reduced to two values and re-sent), **F** (lib.rs integration; F chose option (a) "F applies"), **B** (WDDM boundary acknowledged in writing; sent B a physical_disk reproducer; reciprocal review below), **E** (compiler-ready acknowledgement after E reported the in-flight E0425 blocker), coordinator (P0/P1 and P2 GREEN reports).
- **Independent review:** B (non-owner) ran the focused suite during my hardening edit and reported a real 8 passed / 1 failed at the self-refusal assertion. Root cause was a test-only regression from the query-first ordering (Task's own PID paired with the child's FILETIME, so the identity guard now fires before the self guard), not a build race. Fixed with Task's own exact identity; B re-ran 9/9 exit 0. **A (non-owner) then reviewed all five invariants from source (all PASS) and independently executed the focused suite: 9/9, apply 35.8µs / restore 29.3µs, no defects, no reproducer.** D accepted the IPC shape. F holds the exact lib.rs text but has not reported an applied diff, so **no Tauri-level end-to-end proof exists yet**.
- Reciprocal review: I independently reviewed B's disk active-time slice (`physical_disk::tests` 13/0/1; source anchors `:140-144`, `:203-215`, `:248-281`, `:503-527`) and returned PASS with a stated limitation: with no git baseline I can attest one 2 s loop and one PDH query, but cannot prove "no new thread" as a diff.
- Ownership note: D initially attributed `process-cpu-sets-fields.tsx` / `process-inspector-tabs.tsx` edits to me and then corrected it; my write set remained two paths. A separate writer was still modifying the inspector tabs file, which F should arbitrate.
- No shared file was edited by me. `src-tauri/src/lib.rs` and `src/app.tsx` untouched.

## 8. Remaining gaps — honest classification

| Item | Class |
| --- | --- |
| Native composite apply/restore on a disposable child, real Windows APIs | **PASS (bounded, source-attested)** |
| Non-owner independent review | **PASS (source + execution)** — B reproduced a real regression and re-ran 9/9 after the fix; A reviewed all five invariants from source (PASS) and executed 9/9 (apply 35.8µs / restore 29.3µs) |
| Tauri command registration | **BLOCKED on F** (exact text delivered; F owns `lib.rs`) |
| UI component + headless UI acceptance | **BLOCKED on D** (interface accepted; D owns the component) |
| Live Taskmgr "Low (0x40)" label equivalence on this host | **NOT PROVEN** (must not be claimed; F gate) |
| Installed WebView2 package, signed lifecycle | **NOT PROVEN** (release gate stays red) |
| Rollback across a Task crash | **NOT IMPLEMENTED** (documented limitation) |
| >64 CPU / CPU Sets / multi-group affinity parity | **OPEN** — legacy affinity still refuses mutation on multi-group hosts; needs a CPU Sets design, not a cosmetic change |
| Per-thread QoS, wait chain, dumps | **OPEN** (out of this slice) |
| Automatic (ambient) Efficiency Mode for every process | **REJECTED by design** — would mutate user programs without explicit confirmation |

**One-line objective statement:** Task now has the native semantics Task Manager's Efficiency Mode actually uses, with stricter identity and rollback guarantees than a bare two-call sequence, and it still does not add a sampler, a page, or an ambient mutation path.

## 9. Parallel implementation cross-review (read-only; I did not edit it)

A second Task swarm produced `src-tauri/src/process_efficiency_mode.rs` (1,310 lines, mtime 03:17:16) with a competing composite action. I inspected it and stopped duplicate work.

**It is not compiled or registered in this canonical checkout.** `src-tauri/src/lib.rs` has no `mod process_efficiency_mode;` (only `:29 mod process_eco_qos;`), and no efficiency-mode command appears in `generate_handler!`. So its 1,300 lines, including its fault-injection tests, do not run here. The claim that "its F registered the command in lib.rs and the inspector" does not hold for
`C:\Users\slooshied\WebstormProjects\task`; it may refer to a different worktree. The inspector currently mounts `ProcessCpuSetsFields` and `ProcessWaitChainFields` (`src/components/process-inspector-tabs.tsx:17-18,189-190`) and **no** Efficiency section.

**Strengths (genuine, and better than my module in places):** per-leg conditional rollback with readback (`rollback_priority :372`, `rollback_eco :406`), refusal to overwrite a third-party leg, an explicit per-leg outcome report that never claims blanket restoration (`restore_and_report :441`, error text `:523-526`), a Task-side mutation mutex (`MUTATION_LOCK :181`), a Task Manager label mapping with an explicit "label mapping, not exact internal implementation" caveat (`task_manager_label :85`), and seven `cfg(test)` fault-injection modes (`test_hooks :798`) that are compiled out of production.

**Concrete findings offered to its owner (no edits by me):**

1. **Dead source in this checkout** until `mod process_efficiency_mode;` exists and the command is registered — verify which worktree is canonical before claiming integration.
2. **Target triple is caller-supplied and unconstrained** (`validate_transition :145`): an "efficiency" call can set `High + EcoQoS`, and a UI bug can clear unrelated power bits (timer resolution) because preservation is delegated to the caller (`:140-143`). Suggest a native enable guard (`target_control & expected_control == expected_control`, same for state) or a dedicated enable helper that derives `expected | EXECUTION_SPEED`.
3. **Writable handle before the protection check**: `open(pid, true)` at `:553`, `require_unprotected_process` at `:555`. I fixed the same nuance in my module with a query-only check, then a write handle re-check (`guarded_handle`). The check is still before any write, so this is a hardening, not a live defect.
4. **Two incompatible UI contracts now exist**: its snapshot uses string `priority_class`, `priority_class_code`, `task_manager_priority_label`, string `efficiency_mode` (`efficiency|baseline|partial|unknown`); mine uses numeric `priorityClass`, `priorityLabel`, boolean `efficiencyMode`, string `composite` + `partialReason`. D is coding against mine. If both land, the inspector breaks. One must be deleted or quarantined by F, not merged.
5. **No `changed` flag** in its successful return value, so the UI cannot tell a no-op from a write; mine reports `changed`.

**Recommendation:** the parallel module has the better *failure diagnostics*; mine has the safer *target derivation*, a two-phase protection check, and it is the one that is compiled, green, and independently re-run. F must pick exactly one command set and one component tree. I will **not** request registration of my three commands; if the parallel module wins, my `process_eco_qos.rs` composite additions should be quarantined (not merged) by F, and my existing `get/set_process_eco_qos_exact` (EcoQoS-only) remain as the pre-existing feature. If mine wins, the parallel module stays as preserved reference source until F decides.

At the time of this review the full lib suite was **231 passed / 0 failed / 32 ignored**; my focused suite **9 passed / 0 failed**.

### F gate verdict on this lane (recorded 2026-11-01)

`docs/coordination/task-parity-2026-11-01/F-parity-gate.md` records, and I accept:

- **R1 RED — duplicate authority.** `process_eco_qos.rs` is compiled, 9/9 native green, but its commands are not declared in `lib.rs`; `process_efficiency_mode.rs` has no `mod` and never compiles here; two incompatible UI contracts target the inspector. Single integration owner must pick one.
- **R2 RED — unmounted endpoint.** `process-efficiency-mode-fields.tsx` invokes commands that do not exist natively; inert only because it is not reachable from `src/main.tsx`. Mounting it before registration is a runtime failure.
- **Handoff row C:** wrappers + 3 `generate_handler!` lines, `lib.rs`, native GREEN (9/9), unregistered, blocked by the R1 decision. F applies no shared patch; the cross-Swarm single integrator owns `lib.rs`/`app.tsx`/`process-inspector-tabs.tsx`.

**Additional integration fact for the arbitration (verified here):** the two implementations are not merely different shapes — their command **names collide**. The competing component currently calls `get_process_efficiency_mode` and `set_process_efficiency_mode_exact` (verified in `src/components/process-efficiency-mode-fields.tsx:90,109`), while mine exports `get_process_efficiency_mode`, `apply_process_efficiency_mode`, `restore_process_efficiency_mode`. A single `get_process_efficiency_mode` cannot return both the string/enum snapshot and the boolean/composite snapshot, so exactly one namespace can be registered. F's coverage note listing get/apply/restore for that component is stale as of this check; the component uses get + set_exact.
