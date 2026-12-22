# E — Run new task parity slice (Startup / Services / Run lane)

Date: 2026-11-01 (America/Chicago). Checkout: `C:\Users\slooshied\WebstormProjects\task`.
Author: `TASK-E-STARTUP-SCM-RUN`. Status: **E-owned source, native focused tests, Node tests, component-level browser proof, and app-level integration browser proof are GREEN. `run_new_task_ex` is registered by the designated cross-Swarm integrator `TASK-F-INTEGRATE` and `app.tsx` mounts `RunTaskDialog`; legacy `run_new_task` remains registered.** This is a source-level/disposable-child/component-and-app-browser receipt, not an installed-beta or real-Taskmgr GUI certificate. Real UAC/`runas` remains unexecuted.

## 1. Scope, ownership, and claims

PEER-CONTRACT.md assigns E: startup, services, Run New Task, and native lifecycle. Claims acquired (generation 1) for:

- `src-tauri/src/task_launch.rs`
- `src/components/startup-apps-panel.tsx`
- `src/components/services-workspace.tsx`
- `src-tauri/src/services_control.rs`
- `src-tauri/src/startup_management.rs` (read-only pending explicit single-writer agreement; see §6)

New E-owned files in this slice:

- `src/lib/run-task-request.ts`
- `src/components/run-task-dialog.tsx`
- `src/components/run-task-dialog.css`
- `tests/run-new-task.test.mjs`
- `scripts/ui-run-task.mjs` (app-level, pending integration)
- `scripts/ui-run-task-dialog.mjs` (component-level browser proof)
- `scripts/run-task-component-harness.html` and `scripts/run-task-component-harness.tsx`
- `docs/coordination/task-parity-2026-11-01/E-run-new-task-handoff-to-F.md`
- this document

No edits were made to `src-tauri/src/lib.rs` or `src/app.tsx`; both remain F-integrated. No other peer file, test, build config, installer, IFEO path, service, startup registration, or live user process was changed. `Task.exe` and the existing `Taskmgr.exe` were not launched, terminated, or restarted.

## 2. Baseline evidence (read before editing)

| Gap | Exact source | Observed baseline |
|---|---|---|
| Run New Task has no elevation, working directory, or explicit route | `src-tauri/src/lib.rs:679-684` registered `run_new_task(executable, arguments)`; `src-tauri/src/task_launch.rs:3-36` called `std::process::Command::new` + `raw_arg` only | Direct, current-user spawn. `CreateProcess` `ERROR_ELEVATION_REQUIRED` (740) surfaced as a generic OS error. No UAC route, no working directory, no quoted-path normalization. |
| Dialog exposes only Application + Arguments | `src/app.tsx:1147-1151` trigger; `src/app.tsx:1722-1760` inline dialog | No "Administrative privileges" option, no working directory, no Escape/Cancel focus contract beyond Tab wrapping; dialog was not portalled and did not make the background inert. |
| Taskmgr parity classification | `docs/task-manager-parity-audit-2026-10-31.md` row P1 "Run new task (including admin)" | **PARTIAL**: explicit user launch works; UAC-elevated route, working directory, environment expansion and Taskmgr executable handling not certified. |
| Services controls | `src-tauri/src/services_control.rs:113-256`; `src-tauri/src/services_scm.rs:111-119` | Start/Stop/Restart/Pause/Continue/startMode with expected-state compare-and-set. No delayed automatic start, no dependent-service transition facts. |
| Startup apps | `src-tauri/src/startup_management.rs`; `src/components/startup-apps-panel.tsx` | Source-aware registry/folder/scheduled/WMI inventory and StartupApproved state. No startup-impact measurement; the audit explicitly forbids inferring it from current CPU/disk. |

## 3. Alternatives considered

1. **Reuse only `std::process::Command` plus a `runas` wrapper string.** Rejected: concatenating `runas`/`cmd` text creates a shell-injection and quoting hazard, and can silently change the user's argument semantics. The elevated path must be a Win32 API route, not text interpolation.
2. **Use `ShellExecuteExW` for both direct and elevated launch.** Rejected for the direct path: ShellExecute can resolve document associations/verbs, which Task Manager's Run dialog does not. The direct path stays `CreateProcess`-equivalent and therefore cannot open a `.txt` as if it were an executable.
3. **Replace the existing `run_new_task` IPC signature.** Rejected: the branch has no commits and an older WebView2 bundle may still call the legacy command. A new explicit command is added; the legacy command keeps its exact signature and behavior.
4. **Edit the inline dialog in `src/app.tsx`.** Rejected: F owns integration and advertised a serialized integration window. A self-contained E-owned component is integrated by the exact patch contract in §7.
5. **Invent startup impact or derive it from current process CPU/disk.** Rejected by the audit and Microsoft's documented Startup impact definitions. No such value is displayed.

## 4. Implemented native contract (`src-tauri/src/task_launch.rs`)

`LaunchRequest` (`#[serde(rename_all = "camelCase")]`):

```text
executable: string                  required, trimmed, max 4096
arguments: string                   default "", max 8192, NUL rejected
workingDirectory: string | null     optional, blank/absent -> inherit
elevated: boolean                   default false, explicit only
```

`LaunchOutcome` returns `{ pid: number | null, elevated: boolean }`.

Validation before any Win32 launch:

- Empty/oversized/control-character executable rejected.
- A fully quoted path is unwrapped once; a second quote or concatenated arguments are rejected with "Put arguments in the Arguments field…". This prevents turning a single string into an unintended command line.
- Working directory must be absolute, existing, and a directory. Relative paths are rejected because they would be resolved against Task's own working directory, not a predictable user location.
- NUL and >8192-byte argument text rejected.
- Invalid elevated requests fail validation before `ShellExecuteExW`; the test-only `ELEVATED_ATTEMPTS` counter proves the UAC path was not entered.

Direct route: `std::process::Command::new(executable)` with an optional `current_dir`, `raw_arg` for the user's untouched argument text, no shell inserted. Windows error 740 becomes an explicit "Windows requires elevation…" message and **does not silently retry elevated**.

Elevated route: `ShellExecuteExW` with verb `runas`, `SEE_MASK_NOCLOSEPROCESS`, optional `lpDirectory`, and the same executable/argument text. Windows owns UAC consent. `ERROR_CANCELLED` returns "Elevation was cancelled; nothing was started." A successful call may return `pid: null` if Windows supplied no usable process handle; that is not treated as failure or as a process identity.

Legacy `validate()` and `launch(executable, arguments)` remain unchanged for existing IPC callers.

## 5. Implemented UI contract (`src/components/run-task-dialog.tsx`)

- Portalled to `<body>`; `#root` is marked `inert` while open, so the background is not tabbable or exposed to assistive technology without inerting the dialog itself.
- `role="dialog"`, `aria-modal="true"`, `aria-labelledby="run-task-title"`, `aria-describedby="run-task-description"`.
- Initial focus in Application; Tab/Shift+Tab wrap; Escape and Cancel close without launching; focus returns to the previously focused trigger.
- Submit is disabled when empty, non-native, or launching. `role="alert"` displays the native error (including declined UAC).
- "Administrative privileges" is a checkbox with explicit accessible name and description; checked state is passed as a boolean, never inferred from "runas" text. Submit label becomes "Run elevated".
- Success receipt uses `formatLaunchNotice`: `Started: … · PID …` or `Elevated task started: …`; a null/non-positive PID is never printed as an identity.
- The dialog never splits, reorders, or re-quotes argument text; `task_launch.rs` trims the raw command line as the existing launcher already did.

## 6. Startup and services inspection (not changed in this slice)

- **Services** already have exact expected-state/start-mode CAS and refuse stale transitions (`services_control.rs:151-157`). The read model maps `SERVICE_AUTO_START` to `"Auto"` without `SERVICE_CONFIG_DELAYED_AUTO_START_INFO` (`services_scm.rs:111-119`), so a delayed automatic start cannot be displayed or round-tripped. No service was started/stopped/configured on the live host; no delayed-start claim is made.
- **Startup** enumerates multiple mechanisms and preserves unknown/partial state. `docs/startup-management-2026-10-11.md` lists "accurate startup-impact attribution (Windows boot ETW or measured CPU/disk cost)" as a follow-on and explicitly rejects deriving it from current process CPU usage. No impact value was invented here.
- `src-tauri/src/startup_management.rs` was inspected read-only. It is not named as an exclusive file in the peer contract; E holds a claim but will not edit it without explicit peer/F agreement.

## 7. Integration contract and applied state

- New Tauri command `run_new_task_ex(request: task_launch::LaunchRequest)` → `task_launch::launch_request`, registered next to the unchanged legacy `run_new_task`.
- JS call: `invoke("run_new_task_ex", { request: { executable, arguments, workingDirectory, elevated } })`.
- Replace only the inline Run-task dialog JSX in `src/app.tsx` with `<RunTaskDialog .../>`; remove the obsolete `runExecutable/runArguments/runError/launching/runInputRef` state and `runTask` function. `onStarted` sets the notice and refreshes the process snapshot, preserving the old post-launch refresh behavior.
- Exact hunks and before/after text were sent to the first F in handoff `swmsg_e69a51590ffeEpax7gfix5tRAf`.
- Cross-Swarm arbitration then made `TASK-F-INTEGRATE` (Swarm `swr_k_c376660ddc70ca2b8a1af8af0b47f09c65b94328`, `swm_e69b21e6fffer0S9OLqY2p9zwH`) the sole integrator of `lib.rs`/`app.tsx`/`process-inspector-tabs.tsx`; our F is independent QA only. The frozen exact contract is in `E-run-new-task-handoff-to-F.md` and was sent cross-Swarm in handoff `swmsg_e6722ad9affeCrX4KQlbovINjL`. Do not edit E files; send defects back as reproducers.
- **Applied and observed** at 2026-11-01T14:57:36-06:00:
  - `src-tauri/src/lib.rs` = 34,959 bytes, SHA-256 `317AFA3526DD7FF8D677DE645C5E8F4B1C6F51AA9024128ADE01E5063DA3BD61`; `run_new_task_ex` present twice (declaration at line 813, handler registration at line 553), legacy `run_new_task` still present at 552/805.
  - `src/app.tsx` = 101,392 bytes, SHA-256 `60E59B29F98B17B15C29CDCF3ADE8C89471FA2C94F41BE7C397395D5E9867A72`; import at line 21 and `<RunTaskDialog …>` at line 1696; obsolete `runExecutable/runArguments/runError/launching/runInputRef/runTask` are gone.
  - The legacy inline dialog was removed; `onStarted` sets the notice and refreshes the process snapshot.
- Hash caveat: `lib.rs` was rewritten repeatedly by the concurrent integrator (`C788F653…` → `317AFA35…` within roughly two hours). Treat these hashes as timestamped observations, not stable identifiers.

## 8. Executed evidence (this checkout, 2026-11-01)

| Command | Result |
|---|---|
| `cargo test --manifest-path src-tauri/Cargo.toml --lib task_launch -- --nocapture` | **8 passed, 0 failed, 0 ignored** (237 filtered). Includes a real disposable PowerShell child launched into an explicit temporary working directory that reported `Get-Location`, a missing-executable negative, relative/missing/file working-directory negatives, quoted-path normalization, and an assertion that the elevated/UAC path was never entered (`ELEVATED_ATTEMPTS == 0`). |
| `node --test tests/run-new-task.test.mjs` | **5 passed, 0 failed.** Empty input produces no request; argument text is untouched; working directory blank→null/trimmed; elevation is explicit only; receipts never print a fake PID. |
| `pnpm exec tsc --noEmit` | **passed** (after adding the E-owned component/helper). |
| `node scripts/ui-run-task-dialog.mjs` | **passed** on the component harness: exact camelCase payload, initial focus, `#root` inert, Tab wrap, Cancel/Escape zero launches, focus restoration, elevated label/boolean, declined-UAC alert with no success notice; 0 browser errors. It uses a mocked `__TAURI_INTERNALS__` and executes no runas/UAC. |
| `node scripts/ui-run-task.mjs` | **passed after integration** (independently reproduced by E and F): view `Processes > Run new task`, native command `run_new_task_ex`, legacy command calls `0`, one mocked IPC payload, cancel/Escape zero launches, declined-UAC alert, 0 browser errors. Elevation is simulated only; no UAC/runas executed. |

Transient environment note: the first focused native attempt failed to compile because C's in-flight `process_eco_qos.rs` referenced undefined symbols. C was sent the exact reproducer and fixed their file; the 8/8 run above is on the repaired tree. C independently reran the same command and reported 8/8. Unrelated full-suite failures in `physical_disk::tests` belong to B's in-flight slice and were not touched.

Peer review: D independently ran the focused Rust/Node/tsc commands and reviewed the source, reporting **PASS** on no-UAC, no-shell-interpolation, pre-spawn validation, ARIA/focus/inert, and no second roster/sampler/Details (`swmsg_e69897b83ffe9Vec0RE40lDBIL`). D explicitly did not review real UAC, native WebView2, or installed-package acceptance. F independently observed the applied integration and app-level test PASS, and re-ran command coverage (63 declared / 63 registered) and full Node (532 tests, 529 pass, 0 fail, 3 skip). Our F's parity gate accepted the E contract as intact and recorded the cross-Swarm `lib.rs` rewrite collision as blocker R8.

## 9. Honest acceptance classification

- **Direct Run New Task with explicit working directory:** source + disposable-child **PASS** on this Windows 11 23H2 host.
- **Explicit elevated route:** **PARTIAL / UNEXECUTED**. The ShellExecuteEx `runas` path is source-reviewed and its validation/cancellation mapping is implemented, but no UAC prompt was launched on the live workstation, so real consent, token elevation, and installed-WebView2 delivery are not certified.
- **Environment expansion (`%VAR%`):** **SOURCE-GAP**. Deliberately not implemented or claimed; the user must supply a resolved path/name.
- **Real Microsoft Task Manager GUI comparison:** **NOT PERFORMED**. The workstation audit warns that launching/enumerating Taskmgr here previously caused stalls; this slice makes no GUI-equivalence claim.
- **Services delayed start / dependents:** **SOURCE-GAP** (read model absent). No live service mutation performed.
- **Startup impact:** **UNAVAILABLE by design**. Windows boot telemetry or measured startup cost is required; current CPU/disk is not a substitute.
- **Installed beta / signed package / IFEO:** **RED / out of scope**, unchanged.
- **App-level integration:** **APPLIED / PASS for wiring and the mocked contract.** `run_new_task_ex` is registered, `app.tsx` mounts `RunTaskDialog`, legacy command remains, and `node scripts/ui-run-task.mjs` passes. This is not evidence that real UAC/elevation succeeded.

## 10. Next bounded work

1. ~~Apply the integration and run the app-level test~~ — done by `TASK-F-INTEGRATE`; observed hashes and results are in §7–§8.
2. Services: add `SERVICE_CONFIG_DELAYED_AUTO_START_INFO` to the read model and a distinct "Automatic (Delayed Start)" start mode with dependent-service transition facts. Requires agreed claims on `services_scm.rs` / `system_inventory.rs`; no live service mutation without a disposable guest.
3. Startup impact: read Windows boot-performance telemetry (e.g. Diagnostics-Performance events) as measured provenance, or show an explicit unavailable state. Never derive from current counters.
4. Elevated acceptance only on a disposable guest or with explicit human consent; verify token elevation and cancellation, then reclassify.
