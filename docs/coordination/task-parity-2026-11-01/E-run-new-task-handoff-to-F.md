# E → TASK-F-INTEGRATE — frozen Run New Task handoff

Date: 2026-11-01. Author: `TASK-E-STARTUP-SCM-RUN` (Swarm `swr_k_cae9e9d75c363be3cad358a2e583c575c04e3734`).
Integration owner: `TASK-F-INTEGRATE` (Swarm `swr_k_c376660ddc70ca2b8a1af8af0b47f09c65b94328`, `swm_e69b21e6fffer0S9OLqY2p9zwH`), per cross-Swarm arbitration.

## Status

- **E-owned implementation and focused proof are GREEN.**
- **NOT integrated.** `lib.rs` has no `run_new_task_ex`; `app.tsx` still renders the legacy inline dialog and invokes legacy `run_new_task`.
- No E edit was made to `src-tauri/src/lib.rs` or `src/app.tsx`.
- The E files below are frozen for this handoff; send any defect back to E as a reproducer.

## Frozen E files (SHA-256, measured 2026-11-01)

| File | SHA-256 |
|---|---|
| `src-tauri/src/task_launch.rs` | `F49D2773108C5E6BA470B589D6CF15B29ABCD8EA3567073CE70471E993D34B53` |
| `src/components/run-task-dialog.tsx` | `12F6D91393620EAA4A4705A6B340218F9D0E324EC447663232F732609247FF92` |
| `src/lib/run-task-request.ts` | pure request/receipt contract |
| `src/components/run-task-dialog.css` | dialog-only styles |
| `tests/run-new-task.test.mjs` | 5 Node tests |
| `scripts/ui-run-task-dialog.mjs` + `scripts/run-task-component-harness.html` + `.tsx` | component browser proof |
| `scripts/ui-run-task.mjs` | app-level browser proof, pending this integration |
| `docs/coordination/task-parity-2026-11-01/E-run-new-task-parity.md` | full evidence |

Shared-file hashes at handoff time (re-read immediately before applying; the concurrent integrator has rewritten `lib.rs` repeatedly):

- `src-tauri/src/lib.rs` = `C788F653E573ADCA686CD145CED00A590320408164A17EBD4185F88D7BE842CC`
- `src/app.tsx` = `0EB6991083A4D984A39822286A1DB3D75F2ACEB1281454E57D38BD75F6742704`

**Patch by exact text, not line numbers.** Search anchors are given.

## Native wrapper (exact)

Add after the existing `run_new_task` function body (anchor: the closing `}` of
`async fn run_new_task(executable: String, arguments: String) -> Result<u32, String>`; do not alter that function):

```rust
#[tauri::command(async)]
async fn run_new_task_ex(
    request: task_launch::LaunchRequest,
) -> Result<task_launch::LaunchOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || task_launch::launch_request(request))
        .await
        .map_err(|error| format!("Process launch worker unavailable: {error}"))?
}
```

In `tauri::generate_handler![...]`, keep the existing `run_new_task,` line and add immediately after it:

```rust
            run_new_task_ex,
```

The legacy command stays registered with its exact signature. `task_launch::launch` behavior is unchanged.

IPC contract: `LaunchRequest` is `#[serde(rename_all = "camelCase")]`:

```ts
invoke("run_new_task_ex", {
  request: {
    executable: string,          // trimmed; fully quoted path accepted once
    arguments: string,           // raw Windows command line; task trims edges
    workingDirectory: string | null, // absolute existing folder or null
    elevated: boolean,           // explicit only; never inferred
  },
});
// => { pid: number | null, elevated: boolean }
```

## app.tsx integration (exact)

1. Add near the component imports (anchor: after the `DiagnosticDrawer` import):

```tsx
import { RunTaskDialog } from "./components/run-task-dialog";
```

2. Replace the five run-task state entries. Anchor:
`const [runOpen, setRunOpen] = useState(false);` through
`const runInputRef = useRef<HTMLInputElement>(null);`
Keep `runOpen`; delete `runExecutable`, `runArguments`, `runError`, `launching`, `runInputRef`.

3. Delete the focus effect + `runTask` function. Anchor:
`if (runOpen) runInputRef.current?.focus();` through the end of
`const runTask = async () => { ... };`
immediately before the `const keys = (event: KeyboardEvent)` effect. Do not delete the keys effect; it still uses `runOpen`.

4. Toolbar trigger: replace
`onClick={() => { setRunError(null); setRunOpen(true); }}`
with
`onClick={() => setRunOpen(true)}`

5. Replace the whole inline `{runOpen && ( ... )}` dialog block (anchor: starts with
`{runOpen && (` and contains `<h2 id="run-task-title">Run new task</h2>` and the legacy
`invoke<number>("run_new_task"` handler is already outside it) with:

```tsx
      <RunTaskDialog
        open={runOpen}
        nativeRuntime={nativeRuntime}
        onClose={() => setRunOpen(false)}
        onStarted={(message) => {
          setNotice(message);
          void refresh().catch(() => { /* Launch succeeded even if sampler refresh failed. */ });
        }}
      />
```

The `onStarted` callback preserves the old post-launch `refresh()` behavior. No second process roster, sampler, route, column, or Details page is introduced.

## Verified commands and observed results (E-authored, before integration)

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --lib task_launch -- --nocapture
# 8 passed; 0 failed; 0 ignored (244 filtered at that moment)
node --test tests/run-new-task.test.mjs
# 5 passed; 0 failed
node scripts/ui-run-task-dialog.mjs
# passed: true; simulatedInvocations=1; cancelLaunches=0; escapeLaunches=0;
# backgroundInert=true; focusRestored=true; declinedUacReported=true; browserErrors=0
pnpm exec tsc --noEmit
# exit 0
```

Native test evidence includes a real disposable PowerShell child launched into an explicit
working directory containing spaces, a missing-executable negative, relative/missing/file
working-directory negatives, quoted-path normalization, and a test-only
`ELEVATED_ATTEMPTS == 0` assertion for every non-elevated/negative case. **No UAC/runas was
executed.** The component browser proof uses a mocked `__TAURI_INTERNALS__` invoke and asserts
Cancel/Escape launch nothing, background inert, focus restoration, exact camelCase payload,
and a declined-UAC alert with no success notice.

## After integration: required F checks

```powershell
pnpm exec tsc --noEmit
node --test tests/run-new-task.test.mjs
node scripts/ui-run-task-dialog.mjs
node scripts/ui-run-task.mjs
cargo test --manifest-path src-tauri/Cargo.toml --lib task_launch
```

`scripts/ui-run-task.mjs` expects the toolbar button accessible name to remain "Run new task"
and asserts the app-level dialog/IPC path.

## Honest limits

- Real UAC consent, token elevation, and installed WebView2 delivery are **unverified**; no UAC prompt was launched.
- Real Microsoft Task Manager GUI comparison was **not performed**.
- Environment expansion (`%VAR%`) is **not implemented**; the user supplies a resolved path/name.
- `app.tsx` integration is **pending**; this handoff is not an integration claim.
