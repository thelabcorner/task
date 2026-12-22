# Lane A — minimized Task + WebView2 release measurement: stopped probe and exact side effects

**Date:** 2026-11-01 (America/Chicago). **Owner:** TASK-A-EFFICIENCY.
**Status:** measurement **STOPPED** by the user's isolation directive. No further Task launch occurred after the single preflight probe. A passive, user-started read-only sampler then ran for 20 minutes and found no Task window; **no minimized/restored CPU or memory samples were collected.**

## 1. Why the measurement stopped

The first launch was intended only to verify whether `WEBVIEW2_USER_DATA_FOLDER` + `LOCALAPPDATA`/`APPDATA` overrides would isolate the native release app. WebView2 **was** isolated, but Tauri's `app_local_data_dir()` still resolved to the real profile:

- Real app data: `C:\Users\slooshied\AppData\Local\dev.thelabcorner.task`.
- WebView2 child `--user-data-dir`: temp path under `%TEMP%\openfork\task-measure-isolation\EBWebView\EBWebView`.
- The real `flight-recorder.sqlite-wal` and `-shm` disappeared after the probe, proving the real recorder SQLite path was opened.

Per the directive, the measurement did not proceed. The unused lane-owned orchestration script was removed (it was never executed). No app-data file was restored or rewritten; in particular, the empty WAL was not recreated based on a guess.

## 2. Exact probe facts

Release executable:

- Path: `C:\Users\slooshied\WebstormProjects\task\src-tauri\target\x86_64-pc-windows-msvc\release\task.exe`
- SHA-256: `3AA9E31B90090F79D80703C4096B017EABAAD19DBD57F2D8D8BA4A9A0F01475E`
- Size: 10,639,872 bytes
- Last write: 2026-10-31 22:03 local (approx; see file metadata)
- File version: `0.1.0`

**This binary predates the current source integration.** It does not contain today's composite Efficiency Mode commands/UI. It was used only for the isolation preflight, not for a parity claim.

Probe window: approximately 14:42:00–14:42:40 local on 2026-11-01. Root PID 128648, window title `Task - System Monitor`, HWND 96016556. Observed process tree at launch (7 processes):

| PID | Image | Role |
| ---: | --- | --- |
| 128648 | task.exe | native Tauri host |
| 106672 | msedgewebview2.exe | WebView2 browser parent |
| 128092 | msedgewebview2.exe | crashpad handler |
| 125180 | msedgewebview2.exe | network utility |
| 96008 | msedgewebview2.exe | GPU process |
| 116552 | msedgewebview2.exe | storage utility |
| 126432 | msedgewebview2.exe | renderer |

No private-memory or CPU values were captured for these PIDs; the probe output did not include them. Do not treat the count as a footprint result.

## 3. Exact app-data changes (observed, not repaired)

Real app data directory: `C:\Users\slooshied\AppData\Local\dev.thelabcorner.task`.

Before the probe (observed at ~14:40 local):

| Entry | Size | Last write |
| --- | ---: | --- |
| `EBWebView/` | directory | 2026-11-01 04:08:57 |
| `process-icons-v1/` | directory | 2026-10-31 23:44:14 |
| `flight-recorder.sqlite` | 53,215,232 | 2026-10-15 10:09:01 |
| `flight-recorder.sqlite-shm` | 32,768 | 2026-11-01 04:08:52 |
| `flight-recorder.sqlite-wal` | 0 | 2026-11-01 04:08:52 |

After the probe (observed at 14:47 local):

| Entry | Size | Last write |
| --- | ---: | --- |
| `EBWebView/` | directory | 2026-11-01 04:08:57 (unchanged) |
| `process-icons-v1/` | directory | 2026-11-01 14:42:31 |
| `flight-recorder.sqlite` | 53,215,232 | 2026-10-15 10:09:01 (unchanged) |
| `flight-recorder.sqlite-shm` | absent | — |
| `flight-recorder.sqlite-wal` | absent | — |

Updated icon-cache files at 14:42:31:

- `56db738ce3ea6ce3b734a26c3d47ad81fa6ca7a26fa80f040d72dfcd7a768069.json` — 1,452 bytes
- `f3e0504b3ed9267106e8f856d4a92245494359f9c831bc66ab57709c49b54834.json` — 3,409 bytes

`flight-recorder.sqlite` after-probe SHA-256: `BB1B0006649DE36E05CC0AD788CA6460D0576E35F09DD9A2F5DA2F0DEC7D787E`. **No before-hash was captured**, so byte identity is not proven. The WAL was zero bytes; its removal is consistent with a normal SQLite open/close or checkpoint and is not by itself evidence of data loss. It was not restored.

`%APPDATA%\dev.thelabcorner.task` was and remains absent. The real `EBWebView/` directory mtime did not change because the WebView2 child used the temp path; this does not prove zero reads, only that no WebView2 child used the real profile path.

No Task process remains. The temporary WebView2 probe directory under `%TEMP%\openfork\task-measure-isolation` was removed by lane A. No registry, IFEO, service, startup, user process, Taskmgr, or source/shared integration file was changed.

## 4. What was not measured

- No minimized, restored, or re-minimized CPU sample.
- No private-memory or working-set sample for Task host or WebView2.
- No process-count churn or restore-latency measurement.
- No whole-app footprint claim from `task.exe` alone.
- No Taskmgr comparison.

The decision is deliberate: a real-profile launch is not an acceptable measurement environment.

## 5. Prior evidence (not this lane's measurement)

These are retained only as prior context and must not be presented as a current release-parity result:

- A separate storage-optimization lane reported a read-only live Task+WebView2 tree of **7 processes / 322.7 MiB private**; WebView2 accounted for **286.8 MiB (~89%)**, making WebView2/UI the larger footprint lever. That report did not establish a minimized/restored condition or a current build.
- Canonical 2026-10-31 native footprint docs report 7 Task-family processes and **private p50 416.95 MiB / working-set p50 568.40 MiB** in a debug session, visible, with per-process renderer 175.88 MiB, GPU 133.04 MiB, Task host 42.23 MiB, browser 39.36 MiB. A role-corrected 24-observation window reported family private 372.24 -> 348.13 MiB, with GPU 125.42 MiB, renderer 116.22 MiB, browser 42.08 MiB, host 37.18 MiB.
- Those numbers are prior instrumentation evidence, not a release-build, minimized/restored, or matched-workload certificate.

## 6. Safe ways to continue (require approval)

### 6.1 Passive user-started attempt (executed, timed out)

A new lane-owned script `scripts/sample-task-minimized-passive.ps1` waited 20 minutes for exactly one user-started `task.exe` with a main window. It never launches, closes, minimizes, restores, foregrounds, or writes app data.

Result at 2026-11-01T21:10:42Z: **no single Task window appeared; 0 samples.** Artifact: `artifacts/lane-A-task-minimized-passive-20261101.json` (236 bytes, `completed=false`). Real app-data mtimes were unchanged by this attempt (the last app-data change remains the 14:42:31 preflight icon-cache write). No Task process exists now.

The sampler remains available for a future user-started Task run; it records visible vs minimized samples only if the user toggles the window.

### 6.2 Isolation inventory

- Windows Sandbox: `WindowsSandbox.exe` absent; `Containers-DisposableClientVM` is **Disabled**.
- Hyper-V: `Get-VM` returned no VMs.
- VMware/VirtualBox: `vmrun`/`VBoxManage` absent.
- QEMU binary exists at `W:\ToolchainBin\qemu-system-x86_64.cmd`, but there is no approved Windows guest image, automation, or WebView2 runtime for it here. It was not launched.
- No native app-data-root injection exists in the source; adding one is a source change requiring F/user approval and was not attempted.

### 6.3 Remaining routes

1. **Provably isolated Windows user or VM** with its own profile, WebView2 runtime and app-data root. Copy the release binary into it; never launch against the real profile.
2. **Native app-data-root injection** (test-only environment variable or command-line root) in Tauri's `app_local_data_dir()` path. This is a source change and requires F/user approval; it was not attempted.
3. **User-started Task, read-only measurement**: exact PID + full FILETIME, no launch, no window mutation; the user sets visible/minimized/restored states. The passive sampler above is ready for this route; it found no Task window in the 20-minute attempt.

Recommended protocol when approved: warm at least 120 s; 8–12 samples at 1 s per state; record p50/p95 CPU and private/working-set separately for `task.exe` and all `msedgewebview2.exe` descendants; record process count and churn; repeat restored and re-minimized; state exact binary hash/OS/WebView2 runtime; never equate `task.exe` alone with whole-app footprint.

## 7. Test-invariant finding (obsolete test file)

At 14:45 local, `tests/process-efficiency-mode-ui.test.mjs` **does not exist**. The only efficiency-mode test is `tests/process-efficiency-mode-lane-a.test.mjs` (3 pass, 0 fail). The current integration mounts `ProcessEfficiencyModeFields` exactly once at `src/components/process-inspector-tabs.tsx:191`; `src/components/process-eco-qos-fields.tsx` has zero mounts.

The obsolete test's expectation (a mount inside `ProcessEcoQosFields`) was the wrong invariant, not a rename target. The correct invariant is:

- exactly one composite section in the app;
- the mount lives in the shared Overview inspector, owned by F;
- the EcoQoS-only component never mounts it;
- the component targets `get_process_efficiency_mode` / `set_process_efficiency_mode_exact` (snapshot API), not the rejected receipt API.

F owns integration and removed the obsolete test. Lane A did not edit or restore it. If F wants a regression test, lane A can add one under its own lane ownership only with F's approval.

## 8. Ownership and handoff

Lane A owns only `src-tauri/src/process_efficiency_mode.rs`, its lane test harnesses, `src/components/process-efficiency-mode-fields.tsx`, and lane-specific tests/docs. It did not edit `lib.rs`, `process-inspector-tabs.tsx`, `process-eco-qos-fields.tsx`, `process_eco_qos.rs`, or `task_launch.rs`.

Handoff to F: preserve the existing integration; do not launch the release binary against the real profile for measurement; record the app-data side effects above; and decide whether to authorize a test-only app-data-root or an isolated Windows user/VM for the footprint gate.
