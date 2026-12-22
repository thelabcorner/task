# Lane D — native WebView2 runtime + IPC round-trip — 2026-11-11

**Status: COMPLETE for the categories below, with two explicitly stated limitations** (window-close
path, and `task_focus_process` acknowledgement). Evidence artifact:
`artifacts/rc-2026-11-11/native-runtime-accept.json` (artifact tag `native-runtime-accept`).

Subject: `src-tauri/target/rc-20261111-final/release/task.exe`
- SHA-256 **`B71C6BC8066DE77B0E4300B6CB84F1FE44205A5A1C5C9DF31AD623D2EA5B44C7`**
- bytes **11,155,968**, mtime **2026-11-11T20:17:36.646Z**
- provenance gate record for this exact hash: `artifacts/rc-2026-11-11/build-verification.json`
  (generated 20:19:39Z, `gate.passed: true`, `allStable: true` over source `41c7951b…`, dist `7eab1cfe…`,
  native `ebf67adf…`, config `6872b020…`, binding `a76c3ea1…`), independently re-verified by the
  campaign lead and published by the build owner.
- embedded assets: exactly `/assets/index-hTZiPB56.js` + `/assets/index-RpQ6iDlY.css`;
  `dist/index.html` entry is `index-hTZiPB56.js` → **entry match confirmed by me, not taken on report**.
- this is the post-fix relink; the condemned `4DF41A3B…` image was never used as acceptance evidence.

Constraints honoured: no elevation requested, no installer, no registry write, no IFEO/Taskmgr change,
no `src/**` or `src-tauri/src/**` edit, no build in a build owner's target directory.

---

## 1. Launch (AC1)

| Field | Observed |
|---|---|
| launched (UTC) | `2026-11-11T20:21:55Z` |
| PID / creation filetime | `50848` / `134389021151873722` |
| window acquired | **13 ms** after start |
| window title | `Task - System Monitor` |
| visibility | `PrintWindow` capture 1375x859, 99.14 % non-black pixels → the window actually rendered |
| token integrity | `0x3000` = **High**, `elevationRequested: false`, `sameIntegrityAsExplorer: true` |
| UAC state | `EnableLUA=0`, `ConsentPromptBehaviorAdmin=0`, `PromptOnSecureDesktop=0`, `FilterAdministratorToken=1` |
| survival | alive and **responding** in every heartbeat from 0.1 s to **159.9 s** (13 samples, 12 responding) |
| stderr / stdout | **empty** |
| crash events | **0** Application Error / WER / Hang events mentioning task.exe or msedgewebview2 |

The window became interactive: the project's own UIA acceptance harness passed on this instance
(`passed: true`, exit 0) - 591 raw nodes scanned, 411 app nodes, **40** named app buttons, 260
control-view nodes with **40** control-view buttons, `missingRequiredNavigation: []`,
**0** provider errors, 7.17 s. Navigation actions were driven with `InvokePattern`, not coordinate
clicks.

## 2. Isolated profile, proven from the child command line (AC3 support)

- `WEBVIEW2_USER_DATA_FOLDER` = `%TEMP%\openfork\task-rc-lane-d\20261111T202004Z\webview2`
- every launched WebView2 child reports `--webview-exe-name=task.exe` and
  `--user-data-dir=C:\Users\SLOOSH~1\AppData\Local\Temp\openfork\task-rc-lane-d\20261111T202004Z\webview2\EBWebView`
- that is **not** the real profile `C:\Users\slooshied\AppData\Local\dev.thelabcorner.task\EBWebView`;
  `requestedDirUsedByChildren: true`
- isolated profile content after the run: **207 files / 10,987,282 B**
- app-local data went to the isolated identifier dir `dev.thelabcorner.task.isolated.rc20261111`
  (41 files / 86,098 B), which is also not the real profile
- hard gate: the harness aborts with `ISOLATION FAILURE` if any child's data dir resolves under the
  real profile; it did not trigger.

Mechanism, measured rather than assumed: `WEBVIEW2_USER_DATA_FOLDER` **is** honoured for this
configuration (Tauri passes no `data_directory`), and the temp profile directory is created *inside*
it as `EBWebView`.

## 3. Live IPC, two samples, values that change (AC2)

The app's own authenticated local named pipe was enabled **through the app's own UI**
(`Settings → Integrations → "Allow local MCP agents to connect"`, `Toggle`), then the session
credential was taken from the app's own **"Copy configuration"** payload. The 64-hex bearer token was
used as an environment variable only and is **not** present in any artifact.

- toggle result: `enabled: true`, `error: null`
- pipe name: `\\.\pipe\task-agent-50848-0c991ce53b6cc79a`
  - **source-level fingerprint, not just "it survived a click":** `agent_bridge.rs:218` builds exactly
    `\\.\pipe\task-agent-{pid}-{&token[..16]}`. The observed name is our launched PID `50848` plus a
    16-hex-character prefix of the 64-character bearer token - the contract matched character for
    character. That proves the running binary created the pipe through the fixed code path with a
    session credential of the expected shape, and the two authenticated samples below then prove the
    sampler is actually serving that pipe (which a naive "toggle did not crash" check would miss).
- token: `clipboardTokenAccepted: true`, length 64
- sidecar: `src-tauri/binaries/task-mcp-x86_64-pc-windows-msvc.exe`,
  SHA-256 `B49ABA96F241DEF2458E99E412D8F8189FF0542FF27270951EAAAC2337940C51`
- MCP handshake: `server-discover` (stateless 2026-07-28), 7 tools listed
- MCP client exit code: **0**, no stderr

| Quantity | Sample A `20:24:12.133Z` | Sample B `20:24:27.507Z` (15 s later) |
|---|---|---|
| sampler `sequence` | **151** | **168** |
| `processCount` | **603** | **612** |
| system `cpuPercent` | **40.81 %** | **32.02 %** |
| `usedMemoryBytes` | 78,115,622,912 | 78,633,897,984 |
| `totalMemoryBytes` | 137,333,628,928 | (same) |
| recorder frames returned | sequences 149→151 | sequences 166→168 |
| `snapshotAgeMs` | 695 | fresh |

Per-process values from the same two calls (real rows, real `creationTicks`, not fabricated):
`<system>` pid 0 CPU **59.18 % → 67.69 %**; `bun.exe` pid 109904 CPU 6.03 %, private WS 102,268,928 B;
`OpenFork Dev.exe` pid 108788 CPU 5.53 %, private WS 2,152,833,024 B, read 230,271 B/s.
`cpuSampleSource: "nt-kernel"`, `agentMutationsAvailable: false`, `version: "0.1.0"`.

Renderer round trips (request → Rust → WebView2 renderer → acknowledgement):
- `task_open_view {performance}` requestId `195282694402729` → `task_ui_status` **confirmed**
- `task_open_view {processes}` requestId `195282694402730` → `task_ui_status` **confirmed**
- `task_focus_process` requestId `195282694402731` → stayed **`pending`**, `confirmed: false`, across
  repeated polls for ~6 s → **limitation, recorded as an MCP UI-control gap**. Precise claim: the
  bridge's own state machine expires unacknowledged requests at **10 s** (`agent_bridge.rs:150-158`),
  so the renderer did not acknowledge the focus request within its lifetime and the request expired
  unacknowledged. My harness stopped polling at ~6 s, before it could read the `expired` state. Since
  `task_open_view` confirmed in under a second on the same pipe, the acknowledgement path works and the
  gap is specific to the renderer's focus handler.

Independent cross-check of the rendered values (same window, own process enumeration / CIM counters):
process count 608 @20:22:32Z and 599 @20:24:46Z against the app's 603 @20:24:12Z and 612 @20:24:27Z;
system CPU 52 % and 30 % against the app's 40.81 % and 32.02 %. Same order of magnitude at different
sampling instants - consistent with a live sampler over a busy host, **not** a byte-identical
comparison, and it is not claimed as one.

Second rendered-value sample pair (UIA, same workspace, reconstructed by geometry): header metric
`Native sampler | 50.3 % | 61.9 % | 14:22:13` → `Native sampler | 28.9 % | 57.1 % | 14:24:41`.
Only one numeric row paired across those two snapshots, because the second snapshot was taken after
UI navigation and contained far fewer rendered rows (47 text nodes vs 148) - the IPC pair above is the
authoritative two-sample evidence; the UIA pair is corroboration only.

## 4. The defect this lane found, and its re-verification

On the earlier artifact `4DF41A3B…`, toggling the agent-access switch **aborted the process**:

```
thread 'main' (12880) panicked at tokio-1.53.2/src/net/windows/named_pipe.rs:132:17:
there is no reactor running, must be called from the context of a Tokio 1.x runtime
```

exit code **`0xC0000409`** (`STATUS_STACK_BUFFER_OVERRUN`, i.e. `panic = "abort"` fail-fast). The last
recorded action before death was `Settings [Invoke] -> Integrations [Invoke] -> Allow local MCP agents
to connect [Toggle]`. Root cause was independently established by peers at source level: `set_agent_connection`
is a sync `#[tauri::command]`, so `new_pipe` constructed a Tokio `NamedPipeServer` with no reactor
current. No unit test could see it because every in-crate caller runs under
`#[tokio::test(flavor="current_thread")]`, which supplies the runtime the product path lacks.

On `B71C6BC8…` (this run) the same toggle **succeeds**, returns a pipe name, and the pipe serves
authenticated requests for the remainder of the window (the app stayed alive and responsive ~100 s
after the toggle). **The fix executes, not merely compiles.**

## 5. Shutdown, orphans, and the real profile

- `alreadyExitedBeforeCloseRequest: false` - the app was alive when the close was requested.
- `CloseMainWindow()` was called (its boolean return was **not** captured - disclosed harness gap),
  then a **12 s** wait: the process was **still running**.
- therefore `forcedTerminationUsed: true` - `taskkill /PID 50848 /F /T`.
- `exitCode: 1` / `0x00000001` is the post-forced-termination status, **not** the app's own exit code.
  It is not a crash (`crashLike: false`) and must not be read as "exited cleanly with 1".
- after teardown: `survivorsAfterTeardown: []`, `noLeakedTaskProcess: true`,
  `webviewWithOurProfileDir: 0`, `anyTaskWebviewRemaining: 0`, `survivingTaskProcesses: 0`.

**Finding (open, mechanism narrowed):** the close request did not terminate the process within 12 s in
**2 of 2** observed instances (the lead's manual force-kill at 20:16Z and this run). **No reading that
the application refuses to close is supported:** `src-tauri` contains no `prevent_close()`, and its only
`on_window_event` handler (`lib.rs:472-492`) returns for anything other than `Resized`/`Focused`, so
`CloseRequested` falls through to Tauri's default semantics. The window is borderless
(`decorations: false`) and the product's designed shutdown path is its own drawn control
(`desktop-window-controls.tsx` → `loadWindow().close()`), not a system caption button.

Remaining explanations are therefore **mechanical, not intentional**: (a) `CloseMainWindow()` returned
`false` so nothing was posted (its boolean was not captured - disclosed gap); (b) WM_CLOSE was posted to
a different top-level HWND than the borderless window; (c) the main thread was blocked. The decisive
instrumentation - capture the boolean, then post WM_CLOSE to the `Task - System Monitor` top-level
window owned by the PID, and separately invoke the app's own UIA-reachable close control - was **not
run**, because the host was released to the build owner's footprint sweep. Until it is run, the honest
claim is: *an exit that did not go through the app's own close path was observed; the reason is
unestablished.*

Consequence for the archive-drain question: this establishes only the **precondition** that makes an
unreachable drain path silent. It does **not** prove recorded-frame loss - frame counts across the
exit boundary were not measured (lane-b's source finding predicts up to ~3 frames, up to 16 if a write
is stalled, and `dropped` is not incremented for it).

Real user profile (AC3), full-content digest, `clean: true` on both sides:

| | before | after |
|---|---|---|
| treeSha256 | `0E29BF1B81056E13F08C118B35F4B60F96EDFCE2B0558920729FA59A7B9E0C08` | **identical** |
| files | 10,285 | 10,285 |
| bytes | 671,724,316 | 671,724,316 |
| unreadable | 0 | 0 |

The baseline was additionally shown quiescent across a 106 s metadata window before the launch
(`214232BA…` unchanged, 0 task.exe).

## 6. Acceptance criteria

| # | Criterion | Result |
|---|---|---|
| 1 | Native exe launched without elevation, observed ≥60 s | **PASS** - 159.9 s alive and responding; no elevation mechanism invoked (see §7 for the integrity caveat) |
| 2 | Concrete live IPC values across ≥2 samples | **PASS** - authenticated pipe, 2 calls 15 s apart, sequence 151→168, processCount 603→612, CPU 40.81→32.02 %, plus 2 renderer-confirmed navigation round trips |
| 3 | Real user WebView2 profile identical before/after | **PASS** - `0E29BF1B…` both sides, `clean: true`, 0 unreadable |
| 4 | No orphaned webview processes after exit | **PASS** - 0 by profile dir, 0 by `--webview-exe-name=task.exe`, 0 task.exe |
| 5 | Untestable release surfaces listed explicitly | **PASS** - §8 |

## 7. Session integrity caveat (must not be glossed)

UAC is **disabled** on this host (`EnableLUA=0`), so the interactive session - including `explorer.exe` -
is already `High` integrity. The launched app inherited `0x3000` exactly as every other desktop process
here does; **this lane performed no elevation**: no `runas` verb, no `ShellExecute` elevate, no consent
prompt. But it **cannot** be claimed that the app was observed under a standard-user `Medium` token,
because no such token exists on this host. Protected-process access, service control and several
process operations behave differently at `Medium`, so a successful launch here does **not** demonstrate
that Task works as a standard user. Process enumeration is reported as **enumeration only**, never as
evidence about privileged operations.

## 8. What this does not prove / untestable without authorisation

| Surface | Why |
|---|---|
| Standard-user runtime behaviour | no `Medium` token exists (`EnableLUA=0`) |
| Real UAC consent/elevation path | **unobservable on this host**; needs UAC enabled + an admin account. The product's mocked elevation contract remains contract-tested only |
| Installer install / upgrade / uninstall | mutates the host; no disposable VM |
| Code signing / SmartScreen | no certificate; see `lane-D-packaging.md` |
| IFEO / Task Manager takeover | privileged registry mutation, out of bounds |
| Taskmgr GUI parity | separate lead-owned probe |
| Clean self-exit on the product's own close path | **not achieved**; the observed close request did not terminate the process and the reason is unestablished (§5). Forced termination was required |
| Frame loss at exit | not measured; only the precondition (non-clean close) is observed |
| GPU/WDDM, DPI scaling, screen readers, long-run stability | not measured by this lane |

## 9. Run ledger (every attempt, including the voids)

| Run | Artifact | Outcome |
|---|---|---|
| 1 | `4DF41A3B…` | **VOID** - harness crashed (array-arg expansion + DataReceived handler with no Runspace). App had launched and rendered; no clean exit, no after-digest. Not cited. |
| 2 | `4DF41A3B…` | **Defect discovery.** Toggle → tokio panic → `0xC0000409`. Profile identical, 0 orphans, alive >70 s. Its `t1` file was stale from run 1 and its diff is **invalid**; not cited. |
| 3 | `4DF41A3B…` | **VOID / incomplete** - leaked instance ignored WM_CLOSE and held the exe image lock, blocking the rebuild; terminated by the campaign lead at 20:16Z. Not cited. |
| 4 | `B71C6BC8…` | **This evidence.** Complete: launch, UIA, toggle, authenticated IPC ×2, navigation acks, forced teardown, profile identical. |

Harness defects found and fixed during the campaign (all in `scripts/lane-d-*`, no product code):
array arguments across a native `pwsh -File` boundary; `DataReceived` scriptblock handlers requiring a
Runspace; stale per-run artifacts reused by a later run (now a unique tag per run); unbounded waits on
child output; no guaranteed forced teardown. Each child tool now runs under a wall-clock ceiling and
the teardown asserts zero surviving `task.exe`.

## 10. Files

- `scripts/lane-d-native-runtime.ps1` - orchestrator (preflight, isolated launch, bounded sampling, teardown, digests)
- `scripts/lane-d-uia-sample.ps1` - process-identity-pinned UIA snapshot with geometry; allowlisted Invoke/Toggle/Select
- `scripts/lane-d-uia-diff.mjs` - row reconstruction from geometry and two-sample comparison
- `scripts/lane-d-mcp-sample.mjs` - authenticated MCP client over Task's named pipe (token never persisted)
- `scripts/lane-d-profile-digest.ps1` - whole-tree digest with per-file manifest, share-safe reads
- `artifacts/rc-2026-11-11/native-runtime-accept*.json|png` - this run
- `artifacts/rc-2026-11-11/native-runtime.json` - run 2 (defect discovery)
- `artifacts/rc-2026-11-11/native-runtime-profile-before.json` + `.manifest.txt` - baseline
