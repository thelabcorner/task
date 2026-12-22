# Lane A — composite Efficiency Mode: final evidence and handoff

**Date:** 2026-11-01 (local). **Owner:** TASK-A-EFFICIENCY. **Claim:** `lane/A/efficiency-mode`.
**Repository:** `C:\Users\slooshied\WebstormProjects\task` (unborn `main`, all source untracked).
**Shared files:** `src-tauri/src/lib.rs` and `src/components/process-inspector-tabs.tsx` were read only and never edited by lane A.

## 1. Scope and owned files

| Path | Purpose |
| --- | --- |
| `src-tauri/src/process_efficiency_mode.rs` | Sole composite Low-priority + EcoQoS module: explicit expected/target triples, exact PID+FILETIME, protection check, in-process mutation mutex, two verified legs, per-leg guarded restore, truthful partial-state reporting, cfg(test)-only fault injection. |
| `src-tauri/tests/process_efficiency_mode_lane_a.rs` | `#[path]` harness compiling the new module + existing `process_mutation_safety.rs` without editing `lib.rs`. |
| `src-tauri/tests/process_eco_qos_lane_a_review.rs` | Read-only targeted negative harness for the existing composite API; no edits to `process_eco_qos.rs`. |
| `src/components/process-efficiency-mode-fields.tsx` | Lane-A inspector section (snapshot API, click-to-inspect, one Review→Apply confirmation). |
| `tests/process-efficiency-mode-lane-a.test.mjs` | Static/contract Node test (3 tests). |
| `tests/fixtures/process-efficiency-mode.html` + `.tsx` | Isolated browser fixture; not an app route, roster or sampler. |
| `scripts/ui-process-efficiency-mode.mjs` | Playwright fixture test. |
| `docs/coordination/task-parity-20261101/lane-A-efficiency-mode.md` | This evidence file. |

No separate Details page, no additional OS sampler, no edits to `process_actions.rs`, `process_eco_qos.rs`, `task_launch.rs`, `lib.rs`, or the inspector tabs.

## 2. OBSERVED: concurrent duplicate and its current state

The existing `src-tauri/src/process_eco_qos.rs` was changed by a separate concurrent owner and contains a parallel composite implementation (`EfficiencyModeSnapshot`, `EfficiencyModeReceipt`, `read_efficiency`, `apply_efficiency`, `restore_efficiency`). It remains **unregistered and unexposed**; it is preserved read-only. The integrator chose lane A's module as the single exposed composite authority.

The external owner subsequently fixed lane A's F1 finding: `process_eco_qos.rs` now has a `Rollback { left_to_third_party, failures }` and `mutation_error` no longer claims restoration after a foreign write. That is credit to the owner. The external composite path still has **no in-process mutation mutex** and no protection/mutability preview, so it must not be exposed as-is. Do not register its composite commands.

## 3. Lane A contract

```rust
pub fn read(pid: u32, creation_ticks: &str) -> Result<EfficiencyModeSnapshot, String>;

pub fn set(
    pid: u32,
    creation_ticks: &str,
    expected_priority_class: &str,
    expected_control_mask: u32,
    expected_state_mask: u32,
    target_priority_class: &str,
    target_control_mask: u32,
    target_state_mask: u32,
) -> Result<EfficiencyModeSnapshot, String>;
```

Snapshot serde fields (`camelCase`): `creationTicks`, `priorityClass`, `priorityClassCode`, `taskManagerPriorityLabel`, `controlMask`, `ecoStateMask`, `ecoMode`, `efficiencyMode` (`efficiency|baseline|partial|unknown`), `mutable`, `mutationBlockReason` (nullable), `source`.

Behavior:

- One `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_INFORMATION)` handle; exact full FILETIME verified after open, after each leg, and at final verification.
- `process_mutation_safety::require_unprotected_process` (critical/PPL) called before any write; PID 0–4 and Task's own PID refused; Realtime refused in either direction.
- Expected triple (priority class label + full ControlMask + StateMask) is compare-then-set. Windows has no atomic CAS for priority or power throttling; the residual third-party race cannot be closed.
- Two sequential legs: `SetPriorityClass` to the target class (Taskmgr "Low" = `IDLE_PRIORITY_CLASS` 0x40 for enable), then `SetProcessInformation(ProcessPowerThrottling)` to the explicit target masks. Each leg is read back before the next.
- Any post-write failure routes through `restore_and_report`: it re-verifies identity/protection, restores a leg only when it still holds Task's value, and reports per leg whether the restore was readback-verified, refused because a third party now owns it, unverified, or persisted. It never claims blanket restoration.
- `MUTATION_LOCK: std::sync::Mutex<()>` serializes Task's own composite mutations. It does not constrain external writers.
- Target triple is authoritative. The enable UI constructs `(idle, controlMask|1, ecoStateMask|1)` preserving all unrelated bits; restore uses the exact captured pre-enable triple. Native does not silently clear or fabricate target bits.
- Production contains no failure switch. Seven `#[cfg(test)]` hooks drive pre-write second-leg failure, foreign priority/eco writes, priority/eco readback failures, and unavailable reporting reads; an RAII guard resets them.

## 4. Verification evidence (exact)

### 4.1 Native GREEN — lane-A module

Working wrapper form (the documented `-File` form fails to bind multiple remaining arguments in this PowerShell; this is the exact equivalent that uses the same OS mutex):

```
powershell.exe -NoProfile -Command "& '.\docs\coordination\task-parity-20261101\task-cargo-exclusive.ps1' -CargoArguments @('test','--manifest-path','src-tauri/Cargo.toml','--test','process_efficiency_mode_lane_a','--','--nocapture')"
```

Observed (zero `cargo`/`rustc` checked first; wrapper acquired `Local\TaskParityCargo_20261101_v1`):

```
running 16 tests
test lane_a_module_compiles_with_shared_safety_dependency ... ok
test process_efficiency_mode::native::tests::already_prior_priority_is_reported_as_already_prior_not_foreign ... ok
test process_efficiency_mode::native::tests::composite_conversion_and_labels_are_explicit_and_fail_closed ... ok
test process_efficiency_mode::native::tests::enable_verify_and_restore_only_disposable_child_with_exact_identity ... ok
test process_efficiency_mode::native::tests::forced_second_leg_failure_refuses_rollback_after_foreign_priority_write ... ok
test process_efficiency_mode::native::tests::forced_second_leg_failure_rolls_back_the_priority_leg ... ok
test process_efficiency_mode::native::tests::foreign_eco_write_is_not_overwritten_but_the_priority_leg_is_restored ... ok
test process_efficiency_mode::native::tests::foreign_priority_write_after_both_legs_reports_partial_state ... ok
test process_efficiency_mode::native::tests::post_eco_write_readback_failure_restores_both_legs ... ok
test process_efficiency_mode::native::tests::post_write_priority_readback_failure_is_reported_and_restored ... ok
test process_efficiency_mode::native::tests::priority_only_failure_with_unavailable_eco_report_is_not_may_persist ... ok
test process_efficiency_mode::native::tests::read_self_reports_exact_identity_and_rejects_forged_generation ... ok
test process_efficiency_mode::native::tests::system_and_inaccessible_targets_are_refused_before_mutation ... ok
test process_efficiency_mode::native::tests::unavailable_eco_reporting_is_explicitly_unverified ... ok
test process_efficiency_mode::pure_tests::nonwindows_fallback_never_fabricates_success ... ok
test process_mutation_safety::tests::current_unprotected_test_process_can_be_classified_without_mutation ... ok
test result: ok. 16 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out
[TaskParity] Cargo exit: 0
```

### 4.2 Existing-API targeted review harness (read-only)

```
--test process_eco_qos_lane_a_review -- --nocapture
running 20 tests
test result: ok. 19 passed; 0 failed; 1 ignored (manual benchmark); Cargo exit 0
```

Adds stale-mask-only refusal with correct priority, stale-priority-with-correct-masks refusal, and inconsistent-policy rejection before a writable handle. It also compiles/runs the existing module's own tests without editing the owner's file.

### 4.3 Browser fixture (lane-A component)

```
node scripts/ui-process-efficiency-mode.mjs
{
  "passed": true,
  "view": "isolated lane-A fixture",
  "explicitReads": 4,
  "confirmedMutations": 3,
  "cancelledMutation": false,
  "cancelWrites": 0,
  "preservedUnrelatedMaskBit": true,
  "protectedRefusal": true,
  "alreadyEfficientNoInventedRestore": true,
  "stateReset": true,
  "errors": 0
}
```

### 4.4 Node contract test and TypeScript

```
node --test tests/process-efficiency-mode-lane-a.test.mjs
3 pass, 0 fail
```

```
pnpm exec tsc --noEmit
exit 0, no output
```

### 4.5 Cross-peer verdict (gate 3)

TASK-B-CPUSETS re-read the revised source and replied **VERDICT: ACCEPT — no remaining blockers** on B1–B4:

- B1 verified: every post-write path routes through `restore_and_report`; no raw post-mutation readback `?` remains.
- B2 verified: final mismatch reports the observed priority/control/state and uses the same partial-state helper.
- B3 verified: leg-1 mismatch reports the observed class and attempts the guarded priority restore.
- B4 verified: cfg(test)-only hooks + RAII reset cover EcoQoS restore success, third-value refusal, unavailable readback, priority readback failure, and foreign priority after both legs.
- Target-authoritative preservation accepted as documented: restore legitimately clears the EXECUTION_SPEED bit; the enable UI preserves unrelated bits and the test asserts it.

B noted three non-blocking follow-ups only: mirror identity/protection checks in `rollback_eco`; add a test for the narrow "EcoQoS target leg persists but restore write failed" branch; mark the reserved-bit foreign-eco simulation as test-only. Lane A implemented the `rollback_eco` identity/protection symmetry. The remaining two are low-priority follow-ups; the integrator may request them later.

### 4.6 Independent D review (adversarial second pass)

TASK-D-WAITCHAIN reviewed the same file and initially returned NOT YET ACCEPTED with four truthful-state blockers. All four were fixed and retested (16/16):

1. The `Observed` masks were captured before the guarded restore and could contradict a verified restoration. `restore_and_report` now re-reads final priority/EcoQoS after both restore attempts; tests assert the reported masks equal the restored prior masks.
2. `rollback_eco` skipped the identity/protection re-check that `rollback_priority` performed. It now takes the exact creation ticks and re-verifies identity plus `require_unprotected_process` before its write.
3. "Already at prior" was misreported as a foreign/refused leg. Restores now return an explicit `AlreadyPrior` outcome, and the foreign-write tests use a class distinct from both prior and target; a dedicated already-prior test asserts no false refusal.
4. A priority-only failure with an unavailable EcoQoS reporting read falsely said the EcoQoS leg "may persist". The wording is now gated on `eco_was_applied`, and a combined-hook test asserts "no EcoQoS write was attempted" instead of "may persist".

D re-reviewed the fixed source and replied **ACCEPTED**. D independently ran the wrapper command with `--test-threads=1`: `running 16 tests ... test result: ok. 16 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out`, `[TaskParity] Cargo exit: 0`. D confirmed the final re-read, the EcoQoS restore identity/protection checks, the AlreadyPrior outcome and distinct foreign classes, the eco-write-gated wording, and the component's verbatim error + Refresh posture.

### 4.7 Post-integration verification (F registered and mounted)

F added `mod process_efficiency_mode;` and the two `spawn_blocking` commands in `lib.rs`, added both names to `generate_handler!`, and mounted `<ProcessEfficiencyModeFields row={row}/>` once in the Overview inspector. Post-integration evidence:

```
pnpm exec tsc --noEmit
exit 0, no output

powershell.exe -NoProfile -Command "& '.\docs\coordination\task-parity-20261101\task-cargo-exclusive.ps1' -CargoArguments @('test','--manifest-path','src-tauri/Cargo.toml','--lib','process_efficiency_mode','--','--nocapture')"
running 14 tests
test result: ok. 14 passed; 0 failed; 0 ignored; 0 measured; 284 filtered out
[TaskParity] Cargo exit: 0
```

The 14 module tests inside the registered lib plus the harness/`process_mutation_safety` tests (16 total in the lane target) are green. F removed the external receipt-API Node test that could not pass against the authorized snapshot API; the lane-A Node contract test and isolated browser fixture remain green.

## 5. RED/GREEN disclosure

The first native run (before the final test assertion correction) was **8 passed, 1 failed**. The failure was a wrong test assertion: `validate_transition("normal", 0, 0, "idle", 1, 0)` is a valid HighQoS target, not an invalid one. The assertion was corrected to `1, 4` (state bit outside control), and the full 16-test run is green. No product-code failure was hidden; the RED test was a test-contract error, not a claimed defect.

## 6. Component and integration contract

Export: `ProcessEfficiencyModeFields({row}:{row:ProcessRow})`.

Commands invoked (only these two): `get_process_efficiency_mode(pid, creationTicks)` and `set_process_efficiency_mode_exact(pid, creationTicks, expectedPriorityClass, expectedControlMask, expectedStateMask, targetPriorityClass, targetControlMask, targetStateMask)`.

Behavior: no ambient read on mount/selection; one explicit Inspect; one Review→Apply confirmation; Cancel is a no-op; state resets on selection change; protected/PPL, realtime, and already-efficient-without-captured-prior are read-only/refuse rather than invent a target; unrelated power bits preserved by the enable target; copy states non-atomic two-leg behavior and no Taskmgr-internal equivalence.

**Ownership incident:** this component file was overwritten at 03:14:22 by another lane with a receipt-API component, the lane-A Playwright script was overwritten at 03:24:57 and later deleted entirely. The exact external component was preserved at `docs/coordination/task-parity-20261101/lane-A-overwritten-external-component.tsx.txt`; the lane-A component and script were restored, and the final fixture run (03:35:42 script) passed. They must be fenced to lane A; they keep being rewritten/deleted by the external duplicator.

**Unrelated Node test conflict:** `tests/process-efficiency-mode-ui.test.mjs` and `src/lib/process-efficiency-mode.ts` were not lane-A files (created 03:13 by another lane). They targeted the rejected `apply_process_efficiency_mode`/`restore_process_efficiency_mode` receipt API and asserted a mount inside `process-eco-qos-fields.tsx`. Lane A did not edit them; F removed the test during integration. Lane A's `tests/process-efficiency-mode-lane-a.test.mjs` is the corrected 3-pass UI contract test.

## 7. Unverified and honest limits

- PPL/critical end-to-end with a live protected target: no disposable protected process exists. The shared `process_mutation_safety::require_unprotected_process` is reused unchanged; ordinary-process/self/PID-4 paths and the protection-preview field are tested.
- Crash/kill between legs: no crash-safe rollback claim. Process exit ends the state.
- External writer between check and write: Win32 exposes no atomic CAS; Task refuses to overwrite but cannot eliminate the race window.
- Readback verifies the stored Windows policy value, not effective execution: thread priorities, affinity/CPU Set restrictions, foreground heuristics, and OS power management still matter (B's counterexample).
- No live Taskmgr UIA/process mutation comparison (prohibited by the campaign); Microsoft's documented Low+EcoQoS semantics are referenced, not reproduced via UI automation.
- The component is browser-fixture tested, not rebuilt-native-WebView2 tested. No separate Details page or sampler was added.

## 8. Handoff recommendation

Lane A's `process_efficiency_mode` is now the registered single composite authority: `mod process_efficiency_mode;`, the two `spawn_blocking` command wrappers, and one `<ProcessEfficiencyModeFields row={row}/>` mount in the existing Overview inspector. The external `process_eco_qos` composite commands were not registered; its read/EcoQoS-only legacy surface remains. The external receipt-API UI test was removed by F. B's gate-3 verdict is **ACCEPT**; F re-ran the integrated lib filter: 14 passed, 284 filtered out, exit 0. D's four blockers were fixed and retested 16/16; D's final re-review is requested but does not block the already-registered source path. Remaining release gates are outside lane A: full Rust/Node/browser regression, native WebView2, and signed install.
