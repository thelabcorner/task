# Task — non-overlapping live footprint audit handoff (2026-10-31)

## Scope and coordination

This lane did **not** touch `src-tauri/src/agent_api.rs`, `agent_bridge.rs`, `lib.rs`, application UI, Windows launch interception, or process-control owners. Another lane had modified `agent_api.rs` at 2026-10-31 16:33:54 local while this audit began; Task was relaunched and then exited during an attempted live comparison. Do not interpret the resulting failed live run as a Task performance result.

Task's current `main` Git checkout has **no HEAD commit**; source was seen as hundreds of untracked files. Do not run Git clean/reset or attempt bulk source normalization during concurrent work. The October 29 clean-tree statement is not a guarantee of the present Git state.

## Implemented, independent files

- `scripts/audit-task-footprint.ps1`: opt-in read-only measurement of Task's process family and Microsoft's Task Manager when one instance of each is already running. Does **not** start, stop, focus, minimize, elevate, or modify either process.
- `tests/footprint-audit.test.mjs`: executes offline deterministic Windows self-tests under the existing `npm test` entry point.

### How to run

```powershell
# Run fast, deterministic offline logic checks; Task does not need to be running.
powershell.exe -NoProfile -NonInteractive -File scripts/audit-task-footprint.ps1 -SelfTest

# When Task has settled and is no longer being rebuilt/restarted:
powershell.exe -NoProfile -NonInteractive -File scripts/audit-task-footprint.ps1 -Samples 20 -IntervalMs 2000

# If multiple task.exe processes exist, identify the intended root and pass -TaskPid.
powershell.exe -NoProfile -NonInteractive -File scripts/audit-task-footprint.ps1 -TaskPid 1234 -Samples 20 -IntervalMs 2000 -OutputPath W:\Temp\task-footprint.json

node --test tests/footprint-audit.test.mjs
```

The output includes both per-interval records and p50/p95 CPU, private bytes, working set, descendant count, missing/changed identities, observed window minimized state when available, and the probe's own CPU and CIM inventory cost. CPU percentages are lifetime CPU-time deltas divided by elapsed observation time and logical CPU count. Descendant identity includes PID and start time. Newly appearing processes are excluded from CPU intervals until a matching previous lifetime sample is observed. A process restart aborts the run without giving an apparently valid replacement PID report.

This is **not** a Task Manager CPU Utility parity proof: `QueryProcessCycleTime`, processor frequency/turbo scaling, Task Manager foreground/window state, native process vs renderer grouping, OS process restarts, and nonmatching workloads require separate matched verification. Summed working sets double-count shared pages. Avoid interpreting a developer-session footprint as a release-build footprint. CIM can be invasive; high observer cost is flagged and must be accounted for.

## Checks actually observed (Oct 31)

- PowerShell self-test: **four deterministic checks passed**.
- Dedicated Node wrapper: **1/1 passed**.
- Existing full Node frontend test suite: **349/349 passed**.
- `pnpm exec tsc --noEmit`: **passed**.
- Windows CIM/Get-Process birth-time difference measured on the running Taskmgr process: **0.0001 ms**.
- Windows inventory: **691 processes, ~628.54 ms** to capture using CIM on the observed machine.
- Full Task-vs-Taskmgr live footprint: **not certified**. Task's root process changed/exited while another lane was working; the measurement correctly terminated on `ROOT_IDENTITY_LOST`.
- Native Cargo tests, release build, and WebView2 GUI visual/interactive capture: **not run by this lane** to avoid colliding with active code/build work.

## Next isolated measurement gate

After active Task edits/restarts settle, capture at least 20 readings for each of (1) normal foreground, (2) minimized with adaptive collection enabled, and (3) release bundle, with matching interval/duration and clearly stated window state. Use observed actual intervals, reject process identity churn, and compare CPU p50/p95 and private memory p50/p95. Add a lower-overhead native process-family measurement source if the PowerShell/CIM observer remains too expensive; do **not** treat this benchmark's observer overhead as part of Task's own footprint. Then complete a separate synchronized process CPU Utility/Task Manager GUI comparison and real WebView2 screenshot/action acceptance.

No external network, system settings, process priority, service control, or registry mutations are performed by this audit.

## Additional isolated Performance browser acceptance (Oct 31)

The October 15 Chromium smoke script had assertions incompatible with the intentional October 27 Performance redesign. Updated **only** `scripts/ui-performance-smoke.mjs`: logical CPU matrix must have no duplicate outer rounded frame/border, inline telemetry attributes are unboxed, the chart heading is `h3` with "Memory utilization", and controls expose "Pause history"/"Resume history" accessible names. These are test-contract updates aligned with current app markup/CSS, not UI behavior modifications.

`node scripts/ui-performance-smoke.mjs`: **passed** at 1440×900, 1050×760 and 680×760; Chromium Canvas draw p95 values were approximately 0.9, 0.8 and 1.0 ms respectively, with 0 px horizontal overflow and no page errors. Real browser interactions covered dark/light styling, graph mode switches, memory selection, history window selection, pause/resume and Canvas trace ink. A screenshot was written locally to `artifacts/task-performance.png`. This is headless Chromium/Vite synthetic test coverage, **not** actual WebView2 acceptance, and should not be described as native runtime CPU/RAM evidence.

## Broader UI acceptance and verified responsive repair

Ran `node scripts/ui-processes.mjs`, `node scripts/ui-services.mjs`, and `node scripts/ui-startup.mjs`: **all passed**. These use browser/Vite with synthetic monitor/service/startup fixtures and assert geometry, virtualization, selection, context actions, column management, and, where applicable, mocked native mutations; they perform no real OS service or startup changes.

`node scripts/ui-flight-recorder.mjs` initially exposed a real responsive pointer interception: with the signal rail open, the rail's absolute overlay started at grid top and covered the center toolbar's "Hide signal explorer" control. Independently repaired only `src/flight-recorder-workbench.css`: at container width <=890px place the rail below the existing 38px workbench strip, and at <=660px likewise offset its height so no extra viewport height is introduced. Added click-open/close checks at both 900x700 and 600x720 to `scripts/ui-flight-recorder.mjs`. Other fixture contract updates: pin control is identified by its stable title at compact sizes, returning to live does not implicitly switch away from Compare tab, and browser-only mock now supplies `__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener` (required by the installed official Tauri event.js for unlisten cleanup). No native event runtime was changed.

Final `node scripts/ui-flight-recorder.mjs` result: **PASS**, 360 frames, six synchronized source lanes, historical navigation, process identity, retention, export, pinned references, exact-source hardware correlation, narrow viewport controls, keyboard seeking, process focus, and **0 page errors**.

The responsive CSS fix is a real product change; other Flight Recorder and Performance edits only update existing GUI test contracts. None of these browser checks establishes actual WebView2 performance, installer packaging, Windows Task Manager launch takeover, or production-ready MCP actions.
