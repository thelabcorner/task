# Task soft replacement: disposable-Windows acceptance protocol

**Scope:** Machine-wide installation, opt-in IFEO redirection, OEM Task Manager
access, UAC handoff, upgrades, recovery and uninstall. This document does not
declare these scenarios passed. It is the controlled gate after the host-safe
tests in task-soft-replacement-readiness-2026-11-26.md.

## Hard prerequisites and evidence handling

1. Use a **disposable Windows 11 x64 VM**, not the developer workstation.
   Verify that the VM is actually running, isolated from production profiles,
   and has a restorable checkpoint **before** enabling IFEO. A VM with no
   checkpoint is **not** sufficient. Record VM name, image/build, checkpoint
   identifier, installed WebView2 runtime, and desktop session type.
2. Keep a second, independently available way to recover the guest:
   hypervisor console/PowerShell Direct/WinRE. Do not depend on Ctrl+Shift+Esc
   or Taskmgr.exe for emergency recovery once interception is active.
3. Use the latest exact installer from the final source-frozen build. Record
   its absolute path, byte length, SHA-256 and Authenticode status. Refuse if
   its hash differs from the release certification. Development builds are
   unsigned; do not call them publisher-authenticated or production-signed.
4. Export the original 64-bit IFEO key if present, and separately record every
   value and its registry type. Never clear a preexisting foreign Debugger to
   make Task's tests pass. For foreign-value tests, use disposable snapshots.
5. Record the initial hash of the genuine System32 Taskmgr.exe and its
   Authenticode status. Do not replace, move, patch, rename or delete the OEM
   executable, including during failure injection.
6. Run host-safe smoke tests once **before** enabling IFEO, with no Task
   instance from the test release already open:

       powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-task-bridge-readiness-windows.ps1 -VerifyExistingInstance -CloseNewWindows
       powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-task-bridge-concurrent-windows.ps1 -Rounds 3
       powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-task-bridge-timeout-windows.ps1
       powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-task-bridge-existing-unready-windows.ps1

   Each script refuses a live IFEO debugger, uses its own test-created
   processes, and requests only a graceful window close. Review their JSON
   results: a passing result is not assumed from exit code alone.

## Installation and machine-wide registry preflight

**W-01 — Installed payload and ACL:** Elevate the certified NSIS installer,
install per machine into Program Files with WebView2 available, then record:

- Installed Task.exe, TaskManagerBridge.exe and task-mcp.exe paths, hashes,
  ownership, DACL entries, Authenticode status and bitness.
- ACL of every installed-directory ancestor and both Task EXEs. A normal user
  must have no ability to write/replace/remove files, change ACL/owner, or use
  user-writable reparse points to redirect the installed bridge.
- Installed app boot, visible process list, responsive Tauri/WebView2 window,
  and zero unexpected background samplers when integration is disabled.
- Installer's PREINSTALL and POSTINSTALL did not alter opt-in automatically.

**W-02 — Standalone:** Launch Task with IFEO disabled and validate normal
start, interactive menus, navigation, process inspection, clean close, and
native startup readiness. Record Task/bridge/WebView2 process PIDs, visible
window and errors. A frozen or empty process does not count as success.

**W-03 — Explicit opt-in:** From Task's settings, enable replacement, accept
the administrative prompt only after verifying its publisher/path, and query
the 64-bit Image File Execution Options taskmgr.exe Debugger. It must match
the exact protected TaskManagerBridge.exe path plus the lowercase
--task-ifeo-bridge flag, without a literal %1 argument.

**W-04 — Desktop entry points and reuse:** Invoke Ctrl+Shift+Esc, the Windows
taskbar Task Manager action, Win+X Task Manager and repeated direct Taskmgr.exe
launches. Exactly one live Task instance should be focused/reused. Run a
parallel launch burst. No console flash, recursion, multiple native samplers,
unbounded launch mutex, or unrelated foreground window activation.

**W-05 — Forced startup failure:** With a checkpoint available and Task-owned
IFEO active, exercise deliberate Task startup crash, React/WebView2 no-ACK,
and unresponsive GUI. The bridge must not accept process survival or HWND
responsiveness alone. Within its documented 10-second readiness deadline,
it must attempt genuine OEM recovery, terminate only a child it started, and
avoid unbounded recursion.

**W-05 residual liveness subgate:** A HWND property set after the *first*
successful React paint proves historical readiness, not continuing frontend
health. Simulate failure AFTER the marker was set while the window's native
message loop still responds. Subsequent Taskmgr.exe launches must not
mistake a stale first-paint marker for a usable process-inspection frontend.
Record whether a new bounded on-demand probe or OEM recovery is required;
this case has not been proven on the development host.

**W-06 — OEM escape:** Use Task's Open original Task Manager action while
its IFEO replacement remains active. Confirm a genuine System32 Taskmgr.exe
process with a responsive window and no recursive replacement. Test OEM
launch while Task is healthy and when Task is unready. Do not modify the
actual System32 binary to simulate an error.

**W-06 actual-image and privilege subgates:** An OEM helper must report
success only after QueryFullProcessImageNameW on the process it actually
created agrees with canonical System32 Taskmgr.exe, AND the debug session
has detached. A successful CreateProcessW/DebugActiveProcessStop pair alone
does not prove the OEM image survived IFEO interception. Simulate a foreign
or recursive debugger only within the disposable VM; verify non-OEM child
images never result in a successful OEM recovery status. Separately, launch
Task itself with an elevated token from a deliberately writable custom
installation directory and verify that it refuses to execute a replaceable
sibling TaskManagerBridge.exe elevated. A standard-user developer launch
may retain the non-elevated escape without granting administrative rights.

## Ownership, elevation and lifecycle

**W-07 — Foreign registration:** Within the disposable VM, create a controlled
foreign Debugger value, including different paths, different executables,
different command flags, malformed quoting, case-changed CLI flags, and
missing-bridge aliases. Task must neither adopt nor delete the foreign value.
The installer may refuse a moved/ambiguous Task registration; it must explain
the block and leave the registry unchanged. Compare all other IFEO values.

**W-08 — Standard-user UAC:** Perform enable and disable from an unelevated
desktop account. For each, separately test UAC accept, cancel, denied rights,
missing bridge and intentionally user-writable custom install directory.
Neither Task nor installer may execute a user-replaceable bridge elevated.
Success is permitted only after helper completion and a live registry readback.

**W-09 — Upgrades and cancellation:** Start from enabled Task-owned IFEO.
Attempt an in-place upgrade while Task is running, then cancel at the
app-running prompt. Confirm original opt-in and binaries are preserved.
Repeat and complete the upgrade; confirm version-aligned Task/bridge/MCP files,
the same intentional enabled state, and a functioning hotkey. Attempt upgrade
to a *different* installation directory and verify pre-copy refusal without
silently stranding a pointer to the old bridge.

**W-09 security subgate — Previous uninstaller execution:** The source now
selects a vendored Tauri v2.12.1 NSIS template that blocks the
`PageLeaveReinstall` prior-UninstallString execution path before PREINSTALL;
upgrades default to in-place and the explicit uninstall-before-install route
aborts. The release build inspects the generated `installer.nsi` and rejects
an `ExecWait` of the prior `$R1` string. This is source/generated-script
evidence only. Explicitly test an adversarial previous-uninstaller path and
upgrade cancellation only within a disposable guest, never on the developer
host. Do not mark this subgate passed until that VM evidence exists.

**W-10 — Uninstall:** With Task-owned IFEO enabled, run the genuine NSIS
uninstaller. Check that it re-reads exact current-install ownership, removes
only the Debugger value before removing Task.exe/bridge, never invokes an
installed helper with administrator rights, and preserves unrelated values.
Inject a registry-delete failure and confirm it aborts before file removal.
Test foreign/absent/malformed values separately; do not use the production
registry key of the developer machine.

**W-10 registry-read failure subgate:** The current hook opens and queries
the 64-bit key explicitly: `ERROR_FILE_NOT_FOUND` is classified as absence,
non-string values remain foreign, and other API or subsequent `ReadRegStr`
errors fail closed before file cleanup. The isolated HKCU harness passed an
absent value, owned/foreign values, and an injected invalid-root read failure
that aborts before cleanup. It does not reproduce an ACL-based `ACCESS_DENIED`
on the real HKLM key. In the disposable VM, separately simulate a denied read
and a genuinely missing value, and require distinguishable safe outcomes.

**W-11 — Missing-bridge recovery:** In a disposable snapshot, simulate a
missing installed bridge while the owned IFEO value still exists. A bridge
that no longer exists cannot automatically start OEM Task Manager.
Reinstall/repair the original installation or use the ownership-aware
scripts/repair-taskmgr-ifeo.ps1 script. Its default is read-only; destructive
use requires an explicit expected installation path and an administrator
confirmation. Check exact-owned backup and removal, then genuine OEM startup.
Never delete the whole IFEO key or an unrelated registration.

**W-12 — Degraded-resource/long-run:** Repeat process-launch and responsive
window tests under documented CPU/memory pressure, and gather native/sidecar
CPU time, processor utility (separately), total/private memory, sampler
counts, startup latency, and IPC p50/p95/p99. Compare like-for-like to OEM.
Do not convert ignored Rust benchmarks or absent measurements into passes.

## Exit criteria and rollback

- All W-01 to W-11 essential safety checks and W-12 measurements have
  timestamped evidence or explicitly recorded failures. A code/test/archive
  pass is not proof of installed IFEO, UI/UAC, upgrade or uninstall behavior.
- Pre/post comparison proves the real OEM Taskmgr.exe file is untouched.
- IFEO can be disabled by a normal supported workflow and an independent
  emergency route, with no persistent service or registry residue.
- Restore the snapshot. Verify Taskmgr.exe opens normally with the original
  registry values and that no test-created Task process remains.
- If any launch, ownership, UAC or uninstall safety invariant fails, the
  release is **blocked**. Keep the signed-distribution decision separate from
  these technical checks.