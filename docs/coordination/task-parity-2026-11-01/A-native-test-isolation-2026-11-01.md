# A — isolated native test build / measurement harness

**Date:** 2026-11-01. **Owner:** `TASK-A-CPU-HISTORY` (later swarm). **Status:** source + harness implemented; **Preflight executed**; Build/Measure **not executed** (no native launch).

## 1. Why the previous approach was unsafe

The earlier-swarm `TASK-A-EFFICIENCY` preflight proved that `WEBVIEW2_USER_DATA_FOLDER` + `LOCALAPPDATA`/`APPDATA` overrides did **not** redirect Tauri's `app_local_data_dir()`. The real `flight-recorder.sqlite-wal`/`-shm` disappeared and the real icon cache changed. No repair was attempted.

An archive-only environment override is also insufficient: `app_cache_dir` (process icons), `app_config_dir` (window-state) and the WebView2 profile are separate paths. A resolver covering only `flight-recorder.sqlite` would create a false sense of isolation, and honouring an environment variable in a release binary would add a production redirect surface.

## 2. Chosen mechanism: distinct identifier test build

`src-tauri/tauri.isolated-test.conf.json` (A-owned, merged only via `--config`):

```json
{
  "$schema": "https://schema.tauri.app/config/2",
  "identifier": "dev.thelabcorner.task.isolatedtest",
  "bundle": { "active": false },
  "build": { "beforeBuildCommand": "" }
}
```

On Windows, Tauri forces the WebView2 data directory to `app_local_data_dir()` when the builder does not set one (verified by F in `tauri-2.12.3`, `src/manager/webview.rs:559-568` and the directory creation at `:572-575`). The window is declared in `tauri.conf.json`, so no builder data directory exists. `app_local_data_dir()`, `app_cache_dir()`, `app_config_dir()` and the WebView2 profile are identifier-derived; a different identifier isolates all of them together.

Production `tauri.conf.json` still uses `dev.thelabcorner.task`; nothing in the release path changes. No `lib.rs` edit, no runtime override, no extra binary.

Build uses a separate target dir and **does not run `pnpm build`** (`beforeBuildCommand` is empty), so it cannot overwrite the shared `dist/` tree. The frozen `dist` is hashed as part of the source freeze.

## 3. Harness safety contract

`scripts/a-native-isolated-harness.ps1`:

- **Preflight (default):** validates the config, derives the isolated and real paths, hashes the frozen source + `dist`, lists the real app-data tree, writes nothing, launches nothing.
- **Build:** requires `-AuthorizeBuild` and a matching `-ExpectedSourceHash`; acquires the campaign Cargo mutex; sets `CARGO_TARGET_DIR=src-tauri\target\a-isolated-test`; runs `pnpm exec tauri build --no-bundle --config ...`; records the exe SHA-256. It never runs the app.
- **Measure:** requires `-AuthorizeLaunch` and the same source freeze; refuses if a real `task.exe` is running; snapshots the real app-data tree, `%LOCALAPPDATA%\Task` (fixed dump folder) and `*.WebView2` fallback directories before/after; launches only the test exe; kills only that owned process tree; fails on any real-profile change or new fallback dir, with no repair.

Real-profile snapshot is an aggregate manifest (`fileCount`, `totalLength`, newest write, manifest SHA-256) plus exact SHA-256 for every `.sqlite`/`-wal`/`-shm`, so evidence stays bounded while any addition/removal/size/mtime/content change is detectable.

## 4. Residual paths the identifier does not cover

These are stated, not hidden:

- `src-tauri/src/process_dump.rs:105-106` uses fixed `%LOCALAPPDATA%\Task\ProcessDumps`, not identifier-derived. The harness snapshots `%LOCALAPPDATA%\Task` and never exercises dumps.
- `src-tauri/src/sigcheck_provider.rs:16` (`%LOCALAPPDATA%`) and `:55` (`USERPROFILE`) are on-demand VirusTotal/sigcheck helper paths. The harness never exercises them.
- `src-tauri/src/startup_management.rs:458-487` enumerates the Startup folder read-only. The harness does not mutate startup.
- `agent_bridge` uses a per-process pipe name with PID + token (`\\.\pipe\task-agent-<pid>-<token>`); there is no single-instance plugin, so the isolated instance cannot hand off to or collide with the running Task.

If a WebView2 fallback occurs because `app_local_data_dir()` fails, Tauri uses the default WebView2 data directory. The harness treats that as **FAIL**: the isolated profile is missing, or a new `*.WebView2` directory appears, and the run exits non-zero.

## 5. Executed evidence (Preflight only)

```
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass `
  -File scripts\a-native-isolated-harness.ps1 -Mode Preflight
```

Observed:

- identifier read from config: `dev.thelabcorner.task.isolatedtest`
- config SHA-256: `2AC1E16174B311513F6C393E3F83981D3FA139A0ACA4D09B8ED399EE43817FEA`
- source freeze hash: `76FEA1ED8A991EB3AA7C7D2E7B9FCA17EE8F4C1BB8D1964F69EAEF68828F0D25`
- real local profile entries: 10,578; fixed dump entries: 1; existing `*.WebView2` dirs: none
- real profile snapshot hash: `EF9D5BC2C57FC93219FB66EF804A79E4E776C1B0019C7A66753A75154382297B`
- `frontendDistPresent: true`; Preflight wrote nothing.

No build, no launch, no Task exe, no app-data mutation, no Taskmgr interaction.

## 6. Commands for the authorized next step

```powershell
# 1. Freeze source + dist, record ExpectedSourceHash from Preflight.
powershell.exe -NoProfile -File scripts\a-native-isolated-harness.ps1 -Mode Preflight

# 2. Build a release-optimized isolated test exe (no installer, no dist write).
powershell.exe -NoProfile -File scripts\a-native-isolated-harness.ps1 -Mode Build `
  -AuthorizeBuild -ExpectedSourceHash <hash>

# 3. Measure with the real profile snapshotted before/after.
powershell.exe -NoProfile -File scripts\a-native-isolated-harness.ps1 -Mode Measure `
  -AuthorizeLaunch -ExpectedSourceHash <hash> -ExpectedExeSha256 <build hash> -WarmupSeconds 120 -Samples 10
```

Build/Measure are deliberately blocked until a source freeze and explicit authorization. The user's running Task.exe is never stopped; a running real `task.exe` makes Measure refuse.

## 7. Honest limits

- The isolated test build has a different identifier from production. Behavior is the same code, but app identity and profile paths differ; this is a measurement environment, not an installed-beta certificate.
- Preflight is not proof of runtime isolation. Only a completed Measure with `realProfileUnchanged=true`, a created isolated profile, and `EBWebView` present is evidence.
- This does not establish Taskmgr GUI equality, UIA/accessibility parity, installed/signed package, IFEO recovery, or sustained performance. Those remain separate gates.
- The harness does not exercise dumps, VirusTotal/sigcheck, or startup mutation; their fixed/on-demand paths are documented above.

## 8. Files

- `src-tauri/tauri.isolated-test.conf.json` (new, test-only)
- `scripts/a-native-isolated-harness.ps1` (new)
- this document

## 9. Freeze scope and window

`ExpectedSourceHash` covers exactly:

- `src/**` (frontend source)
- `src-tauri/src/**` (native source)
- `dist/**` (read-only frozen frontend; the isolated build never runs `pnpm build`)
- `package.json`, `pnpm-lock.yaml`
- `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src-tauri/tauri.isolated-test.conf.json`

Any frontend edit or `pnpm build` changes the hash and Build/Measure will refuse. The blackboard key is currently **status=requested, not frozen**; it becomes a freeze only when the coordinator grants it and publishes `windowStart`/`windowEnd`. The OS cargo mutex (`Local\TaskParityCargo_20261101_v1`) is held only for the Build. Proposed window: 30 minutes, no writes to the paths above, then Build + Measure with the same hash. If a lane must edit, the run is abandoned and a new freeze hash is taken; no stale measurement is reported.

## 10. Config-vs-binary assertion

Preflight reads the identifier from the config, not the binary. Build reports `binaryIdentifierProbe` via a UTF-8 byte scan of the produced `task.exe` for the exact isolated identifier; `-RequireBinaryIdentifier` makes a miss fatal.

Three separate facts, deliberately not conflated:

- `binaryIdentifierProbe` — a sanity scan of build output; a miss is reported and only fatal with the switch.
- `isolatedAppDataPathSanityCheck` — merely confirms the harness-constructed path ends with the configured identifier. It is **not proof** the binary used it.
- Runtime proof — the isolated directory appears only after launching the isolated exe, `EBWebView` exists under it, and the full real local+roaming+dump trees and `*.WebView2` set are unchanged. Measure's verdict uses these, not the sanity flag.

`-ExpectedExeSha256` binds Build to Measure: Build records `testExeSha256`; Measure refuses if the exe at the path no longer matches, so a stale or replaced binary cannot be measured under the authorized hash. Build prints a copy-paste-safe `measureCommand` containing the actual exe hash; the Preflight output keeps the placeholder. Measure records `isolatedProfileCreatedAt` (first observed creation time) and `isolatedProfilePresentAfterRun`, in addition to the pre-sample hard gate that aborts if the isolated directory never appears within 30 s.

## 11. F independent confirmation

`TASK-F-QA-INTEGRATION` re-ran Preflight read-only and reproduced: exit 0, identifier read from config, config SHA-256 `2AC1E161…7FEA`, sourceHash `76FEA1ED…0D25`, 10,578 real local entries (independently counted), 1 dump entry, zero `*.WebView2` dirs, snapshot hash `EF9D5BC2…297B`; a second run produced byte-identical hashes and created neither isolated profile. It verified the Build/Measure gates and the empty `beforeBuildCommand`. It also requested the freeze-scope publication and binary/runtime identifier assertion now added above. In a second review it confirmed the manifest is content-based, the Measure order/kill path is correct, and asked for `-ExpectedExeSha256`; that binding and the sanity-vs-proof labelling are now implemented. No build or native launch was performed by either peer.

No Task exe was launched; Build and Measure remain blocked until the coordinator freezes the source and authorizes them.
## 12. Isolated Build evidence (freeze window 15:52-16:22 local)

Build PASS after one tooling-only retry. Evidence: `A-native-isolated-build-evidence-2026-11-01.json`.

- First attempt failed before compilation: `pnpm exec tauri build` could not find `cargo` (`cargo metadata ... program not found`). Fix was harness-only: use the repository `pnpm tauri` wrapper (`scripts/tauri.mjs` adds the cargo executable to PATH). No config/source/dist change; sourceHash stayed `76FEA1ED…0D25`.
- Successful Build: exit 0, duration 5m47s, target `src-tauri\target\a-isolated-test\release\task.exe`, size 11,059,712 bytes, SHA-256 `A610410EDAA08B82E310F8226C7E3F7AABECF56BE9911A3197A490E3B848D664`.
- `binaryIdentifierProbe.isolatedIdentifierPresent=true` (UTF-8 byte scan for the exact identifier).
- Post-Build Preflight unchanged: sourceHash `76FEA1ED…0D25`, real profile 10,578 entries, snapshot `EF9D5BC2…297B`; isolated local/roaming profiles still absent.
- Measure was **not** run by A; it is reserved for independent F execution with the exact exe hash above.
- Build log: `C:\Users\slooshied\.local\share\openfork\tool-output\job-output\job_a-iso-build2.log` (pre-fix failure: `job_a-iso-build.log`).
## 13. Independent Measure PASS (F) and freeze release

F ran Measure read-only with the exact exe hash and reported exit 0:

- verdict PASS; `realProfileUnchanged=true`
- before/after snapshot `EF9D5BC2C57FC93219FB66EF804A79E4E776C1B0019C7A66753A75154382297B` (identical)
- `isolatedProfileCreatedAt` 2026-11-01 15:59:46 local; isolated dir present after run; `EBWebView` present; identifier byte-probe true
- evidence: `docs/coordination/task-parity-2026-11-01/A-native-isolation-evidence-20261101-155945.json`
- test exe SHA-256 `A610410E…D664`; sourceHash `76FEA1ED…0D25`
- freeze released 12 minutes early; `coordinator.freeze.grant` v2 status=completed; A mirrored the completed/released state.

**Footprint observation (row 22, not a budget):** 7-process tree, peak private 1,023.7 MiB, peak working set 674.8 MiB, mean 4.04% of a 24-logical-CPU machine over 10 samples, one WebView2 child ~441 MiB private. This is far above the staging report's single ~322.7 MiB sample; builds and conditions differ, so neither is called a regression. It makes a controlled foreground/minimized/idle study a release gate.

A did not run Measure and performed no native launch. Claim limit remains Tauri-managed path isolation with documented residual per-user paths; not Taskmgr GUI parity, not installed-beta. The deferred CPU Utility UI switch stays with the integrator pending a new assignment.