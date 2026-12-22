# Task — native process scheduling parity: EcoQoS and CPU affinity

**Date:** November 1, 2026 (America/Chicago). **Canonical checkout:** C:\Users\slooshied\WebstormProjects\task.

## Product and ownership rules

Task intentionally has **one rich Processes workspace**, not Microsoft's separate Details tab. The Process inspector is the exclusive home for process-specific scheduling controls. Neither EcoQoS nor CPU affinity must add any thread to Task's 900-ms native bulk sampler. The UI must never mutate another application without an explicit, two-stage human action. Windows application group research, native PDH comparisons, IFEO rescue, agent MCP approvals and packaging belong to separate concurrent lanes; they were not changed here.

## 1. Actual Windows EcoQoS

Module `src-tauri/src/process_eco_qos.rs` uses Windows GetProcessInformation and SetProcessInformation with ProcessPowerThrottling and PROCESS_POWER_THROTTLING_STATE. It distinguishes **three modes**: automatic (leave execution-speed QoS to Windows heuristics), eco (explicit power-efficient execution-speed policy), high (explicitly disable process execution-speed throttling). **This is not the process priority class, Task's own minimized sampling mode, a statement of per-thread QoS, or automatic proof of complete Task Manager Efficiency Mode equality.**

The reader opens a query-only process HANDLE, checks exact PID+full FILETIME identity and returns the full Windows ControlMask and StateMask. The mutation opens only a selected, non-system, non-Task process with PROCESS_QUERY_LIMITED_INFORMATION|PROCESS_SET_INFORMATION. It checks exact FILETIME, atomically compares the previously observed entire two policy masks (fail-closed on stale data), edits **only** PROCESS_POWER_THROTTLING_EXECUTION_SPEED while preserving timer-resolution and future unrelated flag bits, then re-reads Windows state through the same process HANDLE. Invalid modes or inconsistent masks are rejected before writable access. Mutation errors are visible. No new OS sampler, SeDebugPrivilege or agent mutation authority.

New Tauri commands `get_process_eco_qos` and `set_process_eco_qos_exact` are async spawn_blocking and registered only in the existing desktop native command list. `src/components/process-eco-qos-fields.tsx` mounts inside Processes > Overview, but does not automatically call native. It only fetches the selected process after a click, requires Review then Apply (Cancel does nothing), uses exact creation identity and stale-response suppression.

Microsoft API / semantics: https://learn.microsoft.com/windows/win32/api/processthreadsapi/ns-processthreadsapi-process_power_throttling_state and https://learn.microsoft.com/windows/win32/api/processthreadsapi/nf-processthreadsapi-setprocessinformation and https://learn.microsoft.com/en-us/windows/win32/procthread/quality-of-service .

## 2. Exact, group-aware Windows process CPU affinity

Module `src-tauri/src/process_affinity.rs` uses GetProcessAffinityMask / SetProcessAffinityMask on a single pinned Windows HANDLE, verifies exact PID+FILETIME, compares the prior mask, restricts requested CPU selection to the system affinity mask, requires at least one CPU, verifies applied result, and refuses system/Task processes. Full-width masks travel to JS as **hex strings**, not Number/32-bit bitwise operators. Module `src/lib/process-affinity-mask.ts` uses BigInt to preserve CPU 0–63 exactly.

**Important safety boundary:** On Windows 11 hosts exposing >1 active processor group, this implementation refuses process-affinity mutation and returns a descriptive unavailable state rather than misrepresenting the process' primary-group mask as its complete affinity. Full multi-group affinity requires Windows CPU Sets or group/thread-aware APIs, and Windows 11 defaults can span several groups. No group-crossing behavior is claimed or modified.

New Tauri commands `get_process_affinity` and `set_process_affinity_exact`; new `src/components/process-affinity-fields.tsx` provides explicit read, group-relative CPU checkboxes, Review/Apply, Cancel, session-only chosen mask and safe warnings. No new page, list, continuous collection, or bulk/agent mutation.

Microsoft affinity and multi-group contracts: https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-getprocessaffinitymask ; https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-setprocessaffinitymask ; https://learn.microsoft.com/en-us/windows/win32/procthread/processor-groups .

## 3. Live bounded validation

Native EcoQoS test suite: three tests passed, including direct Windows GetProcessInformation on the test's own process (no mutation), pure preservation of unrelated flags, and a true compare-and-set on a **fresh disposable PowerShell child** with expected mask, forged creation rejection, stale-mask refusal, readback and restoration of its initial policy. RAII test guard kills/reaps that child.

Native affinity test suite: two tests passed, including 64-bit mask-validation conditions and a true SetProcessAffinityMask on a **fresh disposable child**, narrowing to its lowest available CPU and restoring its original mask, with stale-mask and mismatched-FILETIME rejection. On multi-group systems the test verifies refusal instead. The user's existing processes were not mutated.

`node scripts/ui-process-eco-qos.mjs`: passed with zero background reads, one native policy read, no write on Cancel, exactly one write after explicit confirmation, correct expected masks and exact identity, process-switch state reset, no browser exceptions.

`node scripts/ui-process-affinity.mjs`: passed with zero background reads, exact creation identity, no write on Cancel, exactly one confirmed mutation, and refusal to show mutation controls for a simulated multi-group Windows host. No browser exceptions.

`node --test tests/process-affinity-mask.test.mjs`: 3 tests passed; validates 64th logical CPU bit, exact BigInt string round-trip, rejecting zero/invalid/unavailable CPUs.

**Full integrated regression:** `cargo test --manifest-path src-tauri/Cargo.toml --lib --quiet` = **192 passed, 0 failed, 32 ignored**. `pnpm exec tsc --noEmit` passed. `node --test tests/*.test.mjs` = **464 passed, 0 failed, 3 skipped**. `node scripts/ui-processes.mjs`, `node scripts/ui-process-security.mjs`, and `node scripts/ui-graph-hydration.mjs` all passed; Performance still shows 54 already-observed samples on first visit in the simulated-native fixture.

## 4. Boundaries and next certification work

This is native API and source/browser integration acceptance, **not** a rebuilt, installed WebView2 beta. Source remains in the canonical unborn `main` worktree (no commits or staging). The running Task.exe and Taskmgr.exe were left untouched. No system registry, Windows IFEO, Task Manager replacement or installed package was changed.

Complete Microsoft Task Manager efficiency behavior (including possible priority adjustments and per-thread QoS), >64-CPU CPU Sets, user-mode dumps, wait-chain analysis, per-process WDDM engines/VRAM, app-aware graceful close, Windows startup-impact and identity/Apps grouping parity remain open. These features should be implemented as native capability-backed enhancements to the ONE Processes workspace or other established surfaces, never a new Details page, duplicated OS sampler or unbounded file/token query.

## Additional safety and parity research (November 1)

Microsoft's own Task Manager engineering explanation says that **Task Manager Efficiency Mode combines two actions**: lowering process base priority to Low and setting EcoQoS. Task's new inspector deliberately labels its EcoQoS **execution-speed policy only**, rather than claiming that setting EcoQoS equals the entire composite Efficiency Mode. Source: https://devblogs.microsoft.com/performance-diagnostics/reduce-process-interference-with-task-manager-efficiency-mode/ . A future Task Manager-like composite action must capture/verify both original priority and power policy, apply both against the same full PID+FILETIME identity, define rollback/restore semantics across other writers and crashes, and require a single explicit confirmation; we must not silently force high QoS or overwrite third-party state.

**Critical/PPL safety hardening now implemented:** Added `src-tauri/src/process_mutation_safety.rs` as a common native fail-closed check for both new affinity and EcoQoS mutations. After exact creation identity validation but before any mutation, it uses `IsProcessCritical` and `GetProcessInformation(ProcessProtectionLevelInfo)`. It refuses Windows-critical processes and any non-`PROTECTION_LEVEL_NONE` protected/PPL process. If either query is unavailable, it refuses rather than guessing that PID>4 is safe. Self-process and disposable-child tests exercised this check without altering user applications. Sources: https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-isprocesscritical and https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/ns-processthreadsapi-process_protection_level_information .

The older independent priority and termination actions are separate established owners; they were not modified here. Their full future safe-mutation parity audit should consider these protections without stepping on concurrent work.
