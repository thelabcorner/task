# Lane A — isolated native test build proposal (distinct identifier, no source edit)

**Date:** 2026-11-01. **Owner:** TASK-A-EFFICIENCY.
**Status:** proposal only. No `lib.rs`/`Cargo.toml`/`tauri.conf.json` edit, no build, no launch. The previous `TASK_NATIVE_TEST_APP_DATA_ROOT` hunk is cancelled; F released that slot.

## 1. Route

Build the normal `task` binary with an isolated Tauri identifier and an isolated frontend/target tree:

- Identifier: `dev.thelabcorner.task.isolatedtest`.
- Config merge: `docs/coordination/task-parity-20261101/tauri.isolatedtest.conf.json`.
- Cargo target: `W:\Dev\Task-IsolatedTest\target`.
- Frontend assets: `W:\Dev\Task-IsolatedTest\dist` (absolute `frontendDist`).
- No bundle, no NSIS, no new `src-tauri/src/bin` executable, no change to shared `dist` or `src-tauri/target`.

`TAURI_CONFIG` is an inline JSON merge consumed by `tauri-build` and `tauri-codegen`; this avoids any `lib.rs` edit and does not run `beforeBuildCommand` because the build is a direct `cargo build`, not `tauri build`.

## 2. Exact config content

`docs/coordination/task-parity-20261101/tauri.isolatedtest.conf.json`:

```json
{
  "identifier": "dev.thelabcorner.task.isolatedtest",
  "build": {
    "beforeBuildCommand": null,
    "frontendDist": "W:/Dev/Task-IsolatedTest/dist"
  },
  "bundle": {
    "active": false,
    "targets": []
  }
}
```

Notes:

- `frontendDist` is an absolute path; `tauri-utils::config::FrontendDist::Directory(PathBuf)` accepts it.
- `beforeBuildCommand` is null; direct `cargo build` does not execute Tauri CLI hooks anyway.
- `bundle.active=false` and no targets prevent accidental packaging if the config is ever used by a Tauri CLI command.
- The normal release `tauri.conf.json`, `tauri.release.conf.json`, shared `dist`, and shared `src-tauri/target` are untouched.
- The config file is a proposal/review artifact. If F approves, it can be copied to `src-tauri/tauri.isolatedtest.conf.json`; the build command reads it into `TAURI_CONFIG` regardless of location.

## 3. Frontend assets without touching shared dist

Do **not** run `pnpm build` (its `build.mjs` writes `dist` and asserts release runtime there). Build current frontend assets directly into the isolated path:

```powershell
$env:NODE_ENV='production'
$env:BABEL_ENV='production'
node node_modules/vite/bin/vite.js build --mode production --outDir W:/Dev/Task-IsolatedTest/dist --emptyOutDir
```

This writes only `W:\Dev\Task-IsolatedTest\dist`. It does not run `scripts/build.mjs`, does not overwrite `C:\Users\slooshied\WebstormProjects\task\dist`, and does not run the release-runtime assertion. Run `pnpm exec tsc --noEmit` separately for type checking (read-only).

## 4. Build command (approved only)

Use the campaign OS cargo mutex; no direct Cargo:

```powershell
$env:CARGO_TARGET_DIR='W:\Dev\Task-IsolatedTest\target'
$env:TAURI_CONFIG=(Get-Content 'docs\coordination\task-parity-20261101\tauri.isolatedtest.conf.json' -Raw)
powershell.exe -NoProfile -Command "& '.\docs\coordination\task-parity-20261101\task-cargo-exclusive.ps1' -CargoArguments @('build','--manifest-path','src-tauri/Cargo.toml','--release')"
```

Expected binary: `W:\Dev\Task-IsolatedTest\target\release\task.exe`. Verify `Get-FileHash` and record size/timestamp. The shared `src-tauri\target\release\task.exe` and `dist` must remain unchanged.

## 5. Isolation scope and explicit exclusions

The identifier isolates Tauri-managed app-data paths only. Expected under `%LOCALAPPDATA%\dev.thelabcorner.task.isolatedtest`:

- `flight-recorder.sqlite` and WAL/SHM (Tauri `app_local_data_dir`).
- `process-icons-v1` cache.
- Window-state/plugin state keyed by the isolated identifier.
- WebView2 browser data (`EBWebView`) under the isolated app local data root; verify the child `--user-data-dir` after launch.

**Not isolated / excluded from the claim:**

- `src-tauri/src/process_dump.rs:105-107` writes a fixed `%LOCALAPPDATA%\Task\ProcessDumps` folder, not identifier-based. The isolated measurement will not invoke process dump.
- `src-tauri/src/sigcheck_provider.rs:16,55` uses `LOCALAPPDATA`/`USERPROFILE` for the Sigcheck provider. The isolated measurement will not invoke provider installation/status.
- `src-tauri/src/startup_management.rs:458-460` reads `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`. The isolated measurement will not open the Startup workspace.
- No claim of "no real-profile read/write" for those subsystems. The accepted claim is: **Tauri-managed app data is isolated by identifier; archive/WebView2 are included; dump/Sigcheck/Startup fixed paths are excluded and not exercised.**

Before launch, hash/size/mtime the real `%LOCALAPPDATA%\dev.thelabcorner.task` and `%LOCALAPPDATA%\Task\ProcessDumps` (if present); after close, compare and report. If any real-path change appears, stop and do not restore by guessing.

## 6. Measurement plan after build

1. Confirm no normal/user Task process is running; only the isolated binary may run.
2. Launch `W:\Dev\Task-IsolatedTest\target\release\task.exe` **only after explicit approval**, with no `WEBVIEW2_USER_DATA_FOLDER`/`LOCALAPPDATA` overrides (the identifier should do the Tauri/Wry isolation).
3. Verify the isolated app-data directory and WebView2 `--user-data-dir`; verify the real `dev.thelabcorner.task` is untouched.
4. Start `scripts/sample-task-minimized-passive.ps1` (read-only; it waits for one `task.exe`), or sample directly with exact PID + FILETIME.
5. Operator leaves the isolated window visible for at least 8–10 samples, then minimized for at least 8–10 samples; optionally restored and re-minimized.
6. Report Task host and all WebView2 descendants separately: private/working set, normalized CPU, process count/churn, `IsIconic` state. Never claim `task.exe` alone is whole-app footprint, and never claim Task Manager Processor Utility parity.
7. Close the isolated instance; remove the isolated `dev.thelabcorner.task.isolatedtest` app data and `W:\Dev\Task-IsolatedTest` after evidence if desired. Never delete the real `dev.thelabcorner.task`.

## 7. Packaging guard

- No new executable/bin; no `src-tauri/src/bin/a-native-isolation-check.rs`.
- The isolated build uses `CARGO_TARGET_DIR=W:\Dev\Task-IsolatedTest\target`; the normal `src-tauri\target` and NSIS payload are untouched.
- `bundle.active=false`, no targets; no installer is produced.
- Normal release packaging must build from `tauri.conf.json`/`tauri.release.conf.json` without `TAURI_CONFIG`; the isolated binary must never be copied into the release payload.
- The isolated identifier is embedded only in the `W:` target build.

## 8. Approval state

No build and no launch has occurred for this route. The earlier one-off release preflight side effects remain documented in `lane-A-minimized-release-measurement.md` and were not repaired by guessing. This proposal needs explicit human/F approval before any build or launch.

**F does not self-approve a native launch.** The supervisor/human must explicitly approve this third route (or require an isolated Windows user/VM). If approved, F's conditions are:

1. Verify the `TAURI_CONFIG` merge actually embeds `dev.thelabcorner.task.isolatedtest` and the absolute `frontendDist`; `beforeBuildCommand: null` and empty `bundle.targets` must parse.
2. Create only `W:\Dev\Task-IsolatedTest\{target,dist}`; snapshot shared `dist`, `src-tauri/target`, real `%LOCALAPPDATA%\dev.thelabcorner.task`, and `%LOCALAPPDATA%\Task\ProcessDumps` before/after.
3. Build with `CARGO_TARGET_DIR=W:\Dev\Task-IsolatedTest\target` via the OS cargo mutex; no bundle, no `src-tauri/src/bin`.
4. Launch only `W:\Dev\Task-IsolatedTest\target\release\task.exe`; verify the isolated app-data and WebView2 `--user-data-dir`; do not touch dump/Sigcheck/Startup.
5. Terminate only the isolated test-owned PID; no Taskmgr or user process.
6. Claim only: “Tauri-managed paths isolated, archive/WebView2 included, dump/Sigcheck/Startup exclusions documented.”

No build or launch is approved by F. Lane A is waiting for supervisor/human approval.

## 9. Test invariant (unchanged)

- `tests/process-efficiency-mode-ui.test.mjs` remains absent (F removed the obsolete test).
- One `ProcessEfficiencyModeFields` mount at `src/components/process-inspector-tabs.tsx:191`; zero in `src/components/process-eco-qos-fields.tsx`.
- Component targets `get_process_efficiency_mode` / `set_process_efficiency_mode_exact`, not the receipt API.
- Lane-A test: 3 pass, 0 fail.
