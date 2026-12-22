# Task soft replacement: 2026-11-26 source, build and acceptance record

## 2026-12-01 continuation — current candidate (source-frozen and archive-certified; NOT installed)

This continuation closes the reproducible unready-child process-tree cleanup
defect and makes the release script honor isolated Cargo targets. It does not
promote the candidate to an installed or release-ready build.

- **Version / target:** Task 0.1.0, Windows x64, per-machine NSIS.
- **Path:** `artifacts/Task_0.1.0_x64-setup-sourcefrozen-fea34cb1.exe`
- **Size / SHA-256:** 4,727,771 bytes;
  `06c9844a84418d29b6123a0789dfb8b77c54837900f3a0abd1886d35d24def6d`.
- **Authenticode:** NotSigned. Publisher identity/signing and public
  distribution remain unapproved.
- **Source-freeze:** Passed, 322 build inputs, SHA-256
  `fea34cb176bb49819c8f35dd0a78db90c11fbae5976998c6150df8beb38a131c`.
- **Archive certification:** Passed in the release script and in a separate
  invocation of `scripts/verify-windows-mcp-installer.mjs`. The archive contains
  only `Task.exe`, `TaskManagerBridge.exe`, and `task-mcp.exe`; no diagnostic
  executables are present. Embedded Task.exe has only Tauri's verified three-byte
  NSIS bundle-marker change. The freshly built bridge and MCP sidecar match the
  archive byte-for-byte. The generated `installer.nsi` refuses the prior-
  uninstaller branch before `NSIS_HOOK_PREINSTALL` can run.
- **Fresh executable SHA-256:** Task.exe
  `2b73dfe0813d3959c83dbcc19c3cc9df7271a5af7df04a55007391ae976d5352`
  (embedded, after the permitted Tauri marker patch:
  `68757428ca0cee2757ee8c4a41f5fb268a7994b95a8d3a9f8b6ca85a127cafeb`);
  TaskManagerBridge.exe
  `b3962a4e23d11370e31b95b320bdd9543fa43f1cd3a74aa4b869ced6dd21e0aa`;
  task-mcp.exe
  `20b672ee1971d50d065c71dfc6db37e5c6288b350faaa3ad813a0bb448cd284e`.
- **Bridge lifecycle hardening:** Task.exe starts with `CREATE_SUSPENDED`, is
  assigned to a `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` Job Object before its first
  thread resumes, and is released from kill-on-close only after positive UI
  readiness. Timeout/failure terminates the job and waits for an empty process
  tree before launching OEM fallback. Three Windows regression tests passed:
  explicit tree termination, kill-on-close tree cleanup, and preserving a ready
  root/descendant tree after disarm.
- **Isolated build tooling:** `scripts/build-windows-mcp-release.mjs` now uses
  `CARGO_TARGET_DIR` for both MCP and Tauri release outputs while retaining the
  prior default paths when it is unset. This candidate was built under the
  isolated temp target to avoid altering the standard release directory. The
  staged sidecar was explicitly replaced after its fresh hash differed from the
  older staged binary; this final build then verified the identical staged bytes.
- **W-09 source mitigation:** The x64 release overlay now uses a vendored
  Tauri v2.12.1 NSIS template. In-place updates default to keeping the old
  installation, and the `uninstall before install` route aborts with a clear
  message instead of executing the prior `UninstallString` with the elevated
  installer token. `/UPDATE` and passive updates also take the in-place path;
  disallowed downgrades cannot bypass the existing downgrade gate.
  Generated-script and source tests pass. Upgrade, cancellation, repair, and
  the adversarial prior-uninstaller case remain unverified in a disposable VM.
- **W-10 source mitigation:** `TaskIfeoReadLiveDebugger` uses 64-bit
  `RegOpenKeyExW` / `RegQueryValueExW` status to distinguish a genuinely absent
  key/value from non-string foreign data and from read/permission errors. Any
  read error aborts cleanup before Task files are removed. The isolated HKCU
  harness passed absent, owned, foreign, and invalid-root/error cases, and
  deleted its unique test key. The developer host's HKLM IFEO was not changed;
  real HKLM access-denied and concurrent-change cases remain for VM acceptance.
- **Verification:** `npm test` — 686 passed, 0 failed, 3 skipped (689 total);
  renderer readiness smoke — passed with no page errors; TypeScript check of
  `src` — 187 files, 0 errors; Rust library — 356 passed, 0 failed, 32 ignored;
  bridge — 33 passed, 0 failed, 2 ignored child-worker fixtures; focused
  IFEO/NSIS JS tests — 23 passed; isolated HKCU NSIS integration — 7 ownership
  scenarios plus the read-error fail-closed control passed; production frontend
  build (38 chunks), installer build, generated-NSIS gate, archive verifier,
  and source-freeze comparison passed.
- **Superseded local artifact:** the earlier 315-input candidate at
  `artifacts/Task_0.1.0_x64-setup-sourcefrozen-20261201.exe` (SHA-256
  `7384cc35e3f7abd1b27f7e749ec73e4a183852b74f369eccdcacf33ae639d568`)
  predates subsequent release-input edits. The 322-input artifact above is the
  current archive-certified source snapshot.
- **VM gate (read-only, 2026-12-01):** Hyper-V reports one running VM,
  `ArcFit-Win11-UAC-Disposable`, with checkpoint `ArcFit-PreAcceptance-20261130`
  (ProductionOnly VM checkpoint type; Standard snapshot). This confirms a
  checkpoint record exists, not that restoration has been verified. The VM is
  identified for ArcFit, not Task, so it was not started, restored, or used.
  VirtualBox tooling is unavailable and Windows Sandbox is disabled; a
  Task-approved, verified-restorable guest or explicit authorization to use a
  suitable VM is still required.
- **Acceptance status:** The installer was not run. No UAC, installation,
  upgrade, active IFEO, or Taskmgr interception was performed. Disposable-VM
  acceptance, signing, and public release remain blocked on their required
  owner authorization and evidence.

**Scope.** This is a continuation of the immediate November 16 goal
`gol_e1a6c0eecffep2fZi0cppeATzk`, not a declaration that the broader
Windows Task Manager feature-parity programme is complete. It supersedes older
deployment assertions in
`docs/coordination/task-rc-2026-11-11/READINESS.md` **for the
soft-replacement objective only**. Historical benchmarks and claims are not
reused as evidence of current performance.

**Historical artifact notice:** The 4,690,319-byte installer and SHA-256
originally recorded below predate subsequent source hardening: NTFS ACL
verification, protected UAC helper, cross-process launch mutex, native HWND
frontend-ready marker, and case-sensitive IFEO command-flag matching. That
artifact, and the intermediate 4,701,008-byte installer, must NOT be treated
as current. They were superseded by the November 26 archive-certified build,
which is itself superseded by the December 1 candidate above.

## 2026-11-26 source-frozen Windows installer (superseded by the December 1 candidate)

- **Version / target:** Task 0.1.0, Windows x64, per-machine NSIS.
- **Path:** C:/Users/slooshied/WebstormProjects/task/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/Task_0.1.0_x64-setup.exe
- **Size:** 4,698,784 bytes.
- **Installer SHA-256:** A023592FEF9EFDE981AEBC953B43AD0B35BD38A34CF4FA77C88CD89076F1566F.
- **Authenticode:** NotSigned. This is an unsigned development build;
  publisher authenticity and public distribution remain unapproved.
- **Source-freeze certification:** PASSED, 313 build input files, unchanged
  SHA-256 075577B8698B3C724B0E84E19E81CBB152DEC40CBA935A3C511894285AD6E81C.
- **Extracted archive audit:** PASSED with exactly Task.exe,
  TaskManagerBridge.exe and task-mcp.exe, no unexpected diagnostic EXEs.
  The source and archive bridge hashes are exactly
  24FD137568416047D63571B34A0745480C4A09E25707555DC25B9E52C242C0DF.
  The source and archive MCP hashes are exactly
  F5576DDDE06E5C7517576EAC1F106A14B45BE64AF7F0B5080504F410FC991D11.
  The embedded Task.exe hash is
  ACDF67DFD29AF37546C831F8285F064731A824DA01F62ECE8D0A2570AA552C9A;
  the fresh standalone Task.exe hash is
  F35BB08A5B25DBFD5B2E2AB728169B47201DC1A644E0D0E6D28A205BFECC4B65.
  These two files differ ONLY by Tauri's precisely validated three-byte
  NSIS bundle-type marker patch; unrelated changes fail the verifier.
- **Final native Rust library tests:** 339 passed, zero failures,
  32 ignored; repeated at 16-way test parallelism. **Native bridge:**
  25 passed, zero failures. **Final frontend/installer audit tests:**
  653 passed, zero failed, two skipped (655 tests total).
- **Live developer-host safety:** taskmgr.exe IFEO Debugger remained absent;
  no release Task.exe test processes remained running after smoke testing.
  The OEM System32 executable was not modified.
- **Certification evidence:** artifacts/task-final-sourcefrozen-flight-regression-20261126.log
  and artifacts/task-final-flight-fix-frontend-audit-20261126.log.
- **Acceptance status:** ARCHIVE AND SOURCE TESTS PASSED, but installation,
  UAC, active Task Manager interception, upgrade/repair/uninstall and prior
  uninstaller trust remain **UNVERIFIED / RELEASE-BLOCKING** until disposable
  Windows VM checkpoint tests and signing/publisher decisions are complete.

## 2026-11-26 hardening and verification (historical baseline)

- **Scope:** reversible, opt-in Task.exe soft replacement; genuine System32
  Taskmgr.exe remains untouched. Passing an archive audit does NOT certify
  system-wide interception, UAC, upgrades or uninstall behavior.
- **Current source fingerprint after Flight Recorder test repair:** 313 build
  inputs, SHA-256 075577B8698B3C724B0E84E19E81CBB152DEC40CBA935A3C511894285AD6E81C.
  The fresh installer build from this source snapshot **completed** and its
  extracted-binary audit **passed**; see the latest artifact record above.
- **Frontend tests including the final real archive audit:** 653 passed,
  zero failed, two skipped. **Native Rust library:** 339 passed, zero failed,
  32 ignored; both default parallelism and 16-way test execution passed.
  **Native bridge:** 25 Rust tests passed.
- **Flight Recorder test correction:** The previously intermittent test
  incorrectly treated 68 best-effort, nonblocking queue attempts as 68
  accepted frames. The test now retries explicit backpressure within a
  bounded deadline, verifies all 68 accepted frames become durable and
  reconciles the recorded rejection count. Production queue behavior is
  unchanged.
- **Windows bridge integration:** positive native first-paint acknowledgement,
  responsive-window verification and existing-instance reuse passed; a
  same-install bounded mutex eliminated the reproduced simultaneous-launch
  duplicate-Task race (three independent passing rounds). A responsive
  fake existing Task without the native frontend-ready marker was refused
  with OEM fallback. A new responsive fake Task that never acknowledged
  readiness timed out at 10.05 seconds and recovered through genuine OEM
  Task Manager. No live IFEO was written in any of these tests.
- **Windows UI automation:** fresh release Task visited Performance,
  Flight Recorder, Services, Startup apps and Settings, restored Processes,
  with zero UIA provider errors; test-created windows were gracefully closed.
- **NSIS cleanup:** never executes an installed user-replaceable bridge
  elevated during uninstall. Exact-owned 64-bit Debugger removal, foreign
  preservation, case-sensitive lowercase CLI flag and case-insensitive
  Windows path semantics were tested. Seven isolated HKCU registry runtime
  scenarios and nine NSIS macro/toolchain checks passed; the real HKLM IFEO
  was unchanged. The independent recovery script is read-only by default;
  its 11 tests pass but live administrative removal was not exercised.
- **Remaining production gate:** no disposable Windows guest with a restorable
  checkpoint exists on this host (Hyper-V reports zero VMs, Windows Sandbox
  disabled). Installed UAC, active Taskmgr hotkeys, upgrade, foreign IFEO,
  missing bridge, uninstall/repair and rollback must be verified under the
  separate disposable-VM acceptance protocol before public release.
- **W-09 upgrade-security finding (source mitigation recorded above):** the
  generated Tauri NSIS reinstall path could execute a prior UninstallString
  elevated before PREINSTALL hooks. The December 1 custom-template gate blocks
  that execution. Disposable-VM adversarial validation remains outstanding.

## Preservation and authorization

- Git has no commits. Hundreds of pre-existing untracked entries are real
  work, not disposable build residue. No reset/clean/stage/commit.
- The OEM `C:/Windows/System32/Taskmgr.exe` remains byte-for-byte
  untouched. Task uses explicit, reversible, per-machine IFEO integration; no
  permanent interception service.
- The live taskmgr.exe IFEO Debugger registry entry
  was absent when inspected. **No live IFEO mutation, install or uninstall
  has been authorized/performed in this campaign.**
- Source-level checks distinguish implementation from runtime activation and
  deployment. Code passing unit tests does not certify a registry lifecycle.

## Earlier implementation and evidence (superseded by final continuation)

| Surface | Code state | Current evidence | Still needed |
| --- | --- | --- | --- |
| Native process bridge | Positive per-launch randomized named-event ACK, visible responsive matching-PID Task window, bounded 10-second deadline, existing-window activation | 18 bridge Rust tests; Windows release bridge launched responsive Task PID 51508, exit 0; repeated bridge launch reused Task PID 51236 without duplicate spawn; fake-responsive-frontend test timed out at **10.22 s**, killed only fake child and launched OEM Taskmgr, all without IFEO changes | Live IFEO acceptance in disposable Windows |
| OEM fallback | Standalone short-lived helper via Win32 debug detach, nonrecursive depth guard, only child spawned by bridge may be terminated on timeout | **Fresh release bridge** copied into an isolated directory without `Task.exe` launched genuine System32 Taskmgr.exe PID 48840; bridge exit 0 and graceful close requested, no IFEO mutation | Test with actual enabled IFEO on disposable Windows machine |
| Registry ownership | Shared status/mutation module distinguishes absent, owned, foreign, unreadable; case/path variations; strict debugger syntax; protected Program Files enable prerequisite; disable bypasses gate | Six focused registry tests; production Rust library suite green | Verify actual protected installed-directory ACLs, foreign configurations and live ownership concurrency |
| Administrative toggle | Access-denied error `5` detection, bounded `ShellExecuteExW/runas` and exit/status readback, pending UI state | Four focused admin Rust tests; frontend integration tests, clean TS | Standard-user UAC allow/cancel/failure on live installed package |
| UI readiness | Tauri `notify_task_ready` after double `requestAnimationFrame` and native ACK validation | Fresh Windows release WebView2 app started, frontend event acknowledged, matching-PID visible responsive Task window, bridge exit 0 | Installed per-machine use and startup under active IFEO |
| NSIS lifecycle | PREINSTALL read-only, PREUNINSTALL verified owned cleanup and failure abort, POSTINSTALL checks owned pointer's binaries; foreign preserved; no automatic re-enable | NSIS macros compile with real `makensis`; generated script also compiled in separate temp staging; FE installer tests pass | Installed artifact: enable, in-place upgrade, cancel, repair, uninstall and rollback under appropriate administrative conditions |
| Installer integrity | Fail-closed executable allowlist and freshness; main EXE accepts only Tauri's verified three-byte NSIS bundle-type patch, while bridge/MCP require exact SHA-256 | Actual NSIS installer **4,690,319 bytes**; SHA-256 **EC3151416D211EBB3A1570604120744F8883B9E1EC21E87FA3946FB7D22AC11A**; actual archive audit passes with no diagnostics | Installed per-machine lifecycle; signing before public release |
| MCP sidecar | Existing native owner, on-demand sidecar in release pipeline | Fresh Windows x64 release binary embedded in installer with exact SHA-256 match; cargo test compiles but defines zero unit tests | Verify installed resolution/client negotiation; disabled integration has no duplicate sampler |
| Monitoring / power-user parity | Optimized native monitoring, Flight Recorder, Processes-first inspection and native APIs preserved | Native library suite **333 passed, 0 failed, 32 ignored** | New controlled release performance and per-metric OEM parity work; ignored benchmarks are not passes |

## Earlier test and release-artifact baseline (historical)

- Frontend including actual NSIS installer audit: **641 total; 639 passed, 0 failed, 2 skipped** (`TASK_RELEASE_INSTALLER_AUDIT=1`).
- Rust native library: **365 total; 333 passed, 0 failed, 32 ignored**.
- Bridge binary: **18 passed, 0 failed**.
- TypeScript typecheck: clean.
- Production frontend build: passed, 38 JavaScript chunks.
- MCP Windows x64 release build: passed.
- MCP cargo test: compiled and passed, but **zero unit tests are defined**; this is not an MCP protocol integration certification.
- Actual NSIS archive verifier: **passed**. Focused verifier tests: **10 passed, 0 failed**, including tests that reject unauthorized changes to the three-byte bundle marker and other executable bytes.
- Fresh *unregistered* bridge readiness: PASSED, bridge exit 0, new Task PID
  51508, responsive visible Task HWND, no OEM fallback, IFEO unchanged.
  `scripts/test-task-bridge-readiness-windows.ps1 -CloseNewWindows`
  requested graceful closure only of this new test-created window.
- Fresh *unregistered* negative-readiness path: PASSED.
  `scripts/test-task-bridge-timeout-windows.ps1` compiled
  a benign visible responsive fake Task.exe (PID 42076) that never acknowledged
  the random readiness event; after **10.22 s** bridge exit 0, fake child
  terminated, genuine OEM Taskmgr.exe PID 22920 launched, normal close
  requested, and live IFEO unchanged. This proves neither process survival nor
  a responsive-looking HWND alone is counted as startup readiness.
- Fresh *unregistered* existing-instance reuse: PASSED. The second bridge
  invocation exited 0 and reused the same responsive Task PID 51236 rather
  than starting a duplicate Task or OEM process. The test requested a normal
  close for the process it created. Reproduce using the
  scripts/test-task-bridge-readiness-windows.ps1 script with the
  -VerifyExistingInstance and -CloseNewWindows switches.
- Isolated new-bridge missing-Task recovery: passed with log
  `Task.exe not found; attempting non-recursive OEM fallback` followed by
  `OEM fallback launched (pid 48840)`.
- Independent `TaskManagerBridge.exe --open-oem` mode: passed
  on Windows without IFEO, launching genuine System32 Taskmgr.exe PID 46872
  and exiting 0; the test requested a graceful close for that OEM window.
- The first version of the smoke-test *wrapper* redirected child stderr through
  a pipe and waited for EOF, which can be inherited by Task.exe and artificially
  block the test until Task closes. This was corrected by not redirecting
  stderr; the rerun above passed and is the authoritative readiness result.

## Superseded first Windows x64 NSIS artifact (do not distribute)

- **Version:** 0.1.0, per-machine NSIS installer, 4,690,319 bytes.
- **Absolute path:** `C:/Users/slooshied/WebstormProjects/task/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/Task_0.1.0_x64-setup.exe`
- **Installer SHA-256:** `EC3151416D211EBB3A1570604120744F8883B9E1EC21E87FA3946FB7D22AC11A`.
- **Authenticode:** NotSigned (development artifact).
- **Embedded Task.exe SHA-256:** `6721643658748341D4A87A3FED9858DD7E1C61F4D62E9AEB2C6B3E8CBC237FD9`.
- **Standalone Task.exe SHA-256:** `C9D594B861A837385EAA867EFEAA428D2439EB1C47BA328B0D41831620D23366`. The exact-byte comparison proved the only difference is the unique `__TAURI_BUNDLE_TYPE_VAR_UNK` to `__TAURI_BUNDLE_TYPE_VAR_NSS` change at byte offset 10,324,975. No other byte differs; the verifier permits this narrowly for Task.exe only.
- **Embedded bridge SHA-256 (exact):** `03E56F9BF145B9512916BD02571D9E1D979378279587E6C02D56C10E7096A7B0`.
- **Embedded MCP sidecar SHA-256 (exact):** `F5576DDDE06E5C7517576EAC1F106A14B45BE64AF7F0B5080504F410FC991D11`.
- All three expected executables are present, timestamps are fresh, and no diagnostic executable is packaged. The frontend was rebuilt and checked against the latest native source.
- **Archive/build readiness is verified; deployment is not certified.** No installation, UAC toggle or active-IFEO hotkey, repair, upgrade or uninstall lifecycle was executed on this development host. W-01 and W-03 through W-11 remain pending in a disposable Windows environment.

## Required Windows acceptance matrix

Run in a **disposable test Windows installation** with snapshot/registry backup,
preexisting IFEO state recorded, and an independently accessible OEM Task
Manager. Do not test these machine-wide mutations on the developer host.

| ID | Action and falsifier | Acceptance |
| --- | --- | --- |
| W-01 | Install per machine with admin consent; inspect protected Program Files binary ACL and payload | Exact signed/unsigned status disclosed; app, bridge and MCP payload present and version-aligned |
| W-02 | Normal standalone Task launch, initial UI paint, process list, user controls, clean close | Visible, responsive window; no unbounded startup wait or orphan |
| W-03 | Enable interception explicitly, then invoke Ctrl+Shift+Esc, Win+X/taskbar routes where supported | Task activates once; OEM file remains untouched; no console flash; UI reports actual status |
| W-04 | Invoke Taskmgr repeatedly while Task instance exists | Existing responsive same-install window focuses; no duplicate Task sampler |
| W-05 | Kill/fail Task before readiness ACK or hold WebView2 unresponsive beyond 10 seconds | Bridge does **not** mistake process survival for readiness; bounded OEM fallback succeeds |
| W-06 | Launch original Task Manager from Task while interception remains enabled | Genuine System32 Taskmgr starts without recursing through bridge |
| W-07 | Change IFEO to an arbitrary foreign value and attempt enable/disable/uninstall | Task refuses to clobber or delete foreign registration |
| W-08 | Disable explicitly via standard-user UI, accept UAC, then cancel UAC on another trial | Success only after helper exit and live registry readback; cancellation preserves state |
| W-09 | In-place upgrade with Task opt-in, including cancel at app-running prompt | Consent not lost if cancelled; successful upgrade retains opt-in and a working bridge |
| W-10 | Uninstall while owned IFEO is enabled, simulate helper failure, then compare foreign/absent cases | Owned value removed before files; unremovable still-owned value blocks deletion; foreign stays unchanged |
| W-11 | Simulate missing bridge with still-owned IFEO | Recovery instructions usable: reinstall/repair or validated manual ownership-aware IFEO removal. **No automatic fallback is possible when Windows cannot start the debugger executable.** |
| W-12 | Repeat startup, process count stress and resource exhaustion | Task stays practical under pressure; measure app/native/WebView2 CPU, private bytes, startup and IPC p50/p95/p99 |

Before enabling IFEO in the disposable machine, the new
`scripts/test-task-bridge-readiness-windows.ps1` can exercise a
**fresh unregistered bridge** directly against its sibling release
`Task.exe`. It refuses an active IFEO registration, requires a
new visible responsive Task window and positive bridge exit, checks the live
registry value again, and optionally posts `WM_CLOSE` only to
windows created during that test. Passing this probe does not replace W-03
through W-11.

## Non-negotiable release limitations

- **A compilation, installer archive, or test pass is not equivalent to live
  replacement activation or safe upgrade/uninstall.**
- Current native enable-path checks the HKLM Program Files location,
  canonicalized paths, intermediate reparse points and sibling binaries. It
  does **not** yet prove the installed directory's effective ACLs; validate
  on the disposable Windows host.
- When the bridge executable is already missing and Windows IFEO still points
  to it, neither the absent bridge nor the OEM launch helper can run. The
  conservative uninstall hook aborts rather than risk deleting a foreign
  debugger value. A separately validated repair or manual registry recovery is
  necessary in that pathological state.
- The native debug-detach OEM launch has been smoke-tested only without active
  IFEO; it is not certified as a universal bypass under interception.
- The local build has no configured trusted Authenticode signing credentials.
  Public distribution requires an explicit signing decision and publisher
  identity, rather than an invented signer.
- CPU-time and CPU-utility accounting remain separate. Exact per-PID OEM
  utility parity and some advanced Task Manager feature surfaces are still
  separately tracked, not declared finished by this release.