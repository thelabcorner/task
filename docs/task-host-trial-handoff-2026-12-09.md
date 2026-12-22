# Task host trial handoff — 2026-12-09 (no VM, no System32 edit)

Goal: `gol_da26fc6a2ffeXxP7qw5M4QNiW5` — staged, reversible IFEO soft-replacement trial on this dev host.
Candidate (unchanged, **NotSigned, no signed/release-ready claim**):
`artifacts/Task_0.1.0_x64-setup-sourcefrozen-fea34cb1.exe`, 4,727,771 bytes,
SHA-256 `06c9844a84418d29b6123a0789dfb8b77c54837900f3a0abd1886d35d24def6d`
(`docs/task-soft-replacement-readiness-2026-11-26.md:9-14`). Operator explicitly waived the
disposable-VM route in favour of this staged host trial; the VM protocol
(`docs/task-soft-replacement-disposable-vm-acceptance-2026-11-26.md`) was **not** executed.

## Outcome

| Stage | Result | Evidence |
|---|---|---|
| 0 safeguards | PASS — IFEO key absent (export/query exit 1, nothing to export); repair Inspect `classification=absent, action=none` | `artifacts/host-trial-20261209-stage0/` (`system32-taskmgr-baseline-20261209-193437.json`, `repair-inspect-20261209-193437.json`, `ifeo-taskmgr-query-20261209-193437.txt`) |
| 1 unregistered smokes | PASS 4/4 (below) | `artifacts/host-trial-20261209-stage1/*.log` |
| 2 restore point | PASS — Seq 686, `Task host trial 2026-12-09 Stage2 pre-IFEO` | `artifacts/host-trial-20261209-stage2/restore-point.log` |
| 2 enable | PASS — Debugger readback exact | `artifacts/host-trial-20261209-stage2/stage2-enable-readback.log` |
| 2 operator tests | PASS — hotkey ×2 + OEM UI escape (below) | operator answers in session transcript |
| 2 disable + cleanup | PASS — Debugger absent, empty trial-created key removed, final state = pre-trial (key absent) | `stage2-disable-verify.log`, `stage2-emptykey-delete.log` |
| 2b preflight | PASS — repair `classification=absent`, installed payload hashes match Dec 1, System32 = baseline, restore Seq 686 present | `stage2b-preflight.log` |
| 2b taskbar test | PASS — second brief trial; operator taskbar right-click → Task Manager: “Task focused, no duplicate” | `stage2b-enable-readback.log`, `stage2b-taskbar-test.log` |
| 2b disable + cleanup | PASS — Debugger absent, empty trial-created key removed again, final key absent + System32 identical | `stage2b-disable-final-verify.log` |
| System32 invariant | PASS — SHA-256 `4043A48F5A326AD7811255F8ACE0F1B90D6AEE38B98D41BE92B181F8A4F1FD46` and Authenticode `Valid` (Microsoft Windows, thumbprint `3B77DB29AC72AA6B5880ECB2ED5EC1EC6601D847`) identical at baseline, after enable, and after cleanup | Stage 0 baseline JSON; enable/disable logs |

## Stage 0 baseline

- 64-bit PowerShell only. Live `HKLM\...\Image File Execution Options\taskmgr.exe` key:
  **absent** (`reg export`/`reg query` exit 1) — so no pre-existing/foreign Debugger to preserve.
- `C:\Windows\System32\Taskmgr.exe`: 5,451,576 bytes, SHA-256
  `4043A48F5A326AD7811255F8ACE0F1B90D6AEE38B98D41BE92B181F8A4F1FD46`, Authenticode Valid.
  This file was never written to at any stage; the hash was re-checked after enable and after cleanup.
- `scripts/repair-taskmgr-ifeo.ps1 -Inspect`: `ok=true, classification=absent, action=none, removed=false, errors=[]`.

## Pre-existing install discovered (install step skipped)

`C:\Program Files\Task\` already contained the Dec 1 payload, installed ~2026-12-02
(after the Dec 1 “not installed” record): `task.exe` `68757428…CAFEB`,
`TaskManagerBridge.exe` `b3962a4e…21E0AA`, `task-mcp.exe` `20b672ee…84E` — all match the
Dec 1 embedded hashes, all NotSigned. A user Task instance from that path was running
throughout. Stage 2 therefore did **not** reinstall/upgrade; Stage 1 used an isolated
extracted copy (`artifacts/host-trial-20261209-stage1/bin/`, embedded hashes re-verified)
so smokes could not focus/close the user's running instance.

## Stage 1 smokes (unregistered, Dec 1 extracted binaries, patched scripts)

- Readiness `-VerifyExistingInstance -CloseNewWindows`: `passed=true`, bridge exit 0,
  new PID responsive, existing-instance reused, no new OEM, `liveIfeoUnchanged=true`.
- Concurrent `-Rounds 3`: `passed=true` 3/3, single Task PID per round, `registryUnchanged=true`.
- Timeout (responsive fake, no ACK): `passed=true`, 10.47s bounded, fake terminated,
  genuine OEM launched + close requested, `registryUnchanged=true`.
- Existing-unready: `passed=true`, 10.03s, fake untouched then closed by script, OEM launched/closed,
  `registryUnchanged=true`.
- Post-smoke: no bridge/OEM leftovers; only the pre-existing Program Files Task remained.

## Stage 2 — brief live IFEO trial (operator-confirmed CLI fallback)

1. Preflight re-verify (installer + installed payload hashes, IFEO absent, System32 = baseline,
   restore Seq 686 present): `stage2-preflight-reverify.log`.
2. Enable (operator explicitly confirmed CLI fallback in chat; shell elevated):
   `C:\Program Files\Task\TaskManagerBridge.exe --set-ifeo-enabled=1` at 2026-12-09T19:40:32-06:00.
   Readback: `Debugger = "C:\Program Files\Task\TaskManagerBridge.exe" --task-ifeo-bridge`
   (exact, case-sensitive match; no `%1`). System32 hash unchanged after enable.
3. Operator tests while enabled (verbatim selections):
   - Ctrl+Shift+Esc #1: “Task focused, no duplicate”.
   - Ctrl+Shift+Esc #2: “Same Task reused”.
   - OEM escape via Settings → “Open Windows Task Manager (OEM)” (`src/app.tsx:1615`):
     “Genuine OEM opened”.
4. Disable: `--set-ifeo-enabled=0` at 19:42:36-06:00 → Debugger value absent
   (repair `classification=absent`). The disable left an **empty trial-created IFEO key**
   (0 values, 0 subkeys — verified via Registry64 API); it was deleted `reg delete /f`
   at 19:43:02, restoring the exact pre-trial state: key absent, repair
   `keyExists=false, classification=absent`, System32 SHA-256/Authenticode identical,
   bridge/OEM process counts 0, no orphan processes.
   **Finding (unpatched):** Dec 1 disable deletes only the Debugger value, leaving an empty key.
   Proposed minimal fix: in the disable path, delete the key only if it has zero values/subkeys afterwards.
5. Stage 2b (second brief trial closing the taskbar gap): fresh preflight at 19:44:41-06:00
   (repair absent, payload hashes match, System32 = baseline, Seq 686 present:
   `stage2b-preflight.log`); fresh operator CLI confirmation; enable at 19:54:47 with exact
   readback (System32 unchanged); while enabled the operator right-clicked the taskbar and
   chose Task Manager — verbatim selection “Task focused, no duplicate”, recorded 19:55:07 in
   `stage2b-taskbar-test.log`. Disable at 19:55:07, empty key (0 values/0 subkeys) deleted again,
   final repair `keyExists=false, classification=absent`, System32 SHA-256/Authenticode identical,
   bridge/OEM counts 0 (`stage2b-disable-final-verify.log`). The empty-key finding reproduced.

## Source/script patches made during this goal (post-date the Dec 1 binary)

Repo has no commits (~951 untracked files), so before/after is by SHA-256 (parent snapshots
pre-patch; patched-file mtimes in the worker windows):

| File | Before | After | Change |
|---|---|---|---|
| `scripts/test-task-bridge-readiness-windows.ps1` | `53DFF010…5A79` | `CF6A62E8…0CEE` | WOW64 fail-closed 64-bit-process guard |
| `scripts/test-task-bridge-concurrent-windows.ps1` | `8BEB372D…AC4` | `18BF5498…8D1` | same guard |
| `scripts/test-task-bridge-timeout-windows.ps1` | `2AA232B5…61B3` | `2037F271…C03` | same guard |
| `scripts/test-task-bridge-existing-unready-windows.ps1` | `9F37AE57…E5A9` | `8009A363…AB1` | same guard |
| `scripts/repair-taskmgr-ifeo.ps1` | `72A9B7D8…0CBD` | unchanged | audited clean (read-only by default, gated removal) |
| `src-tauri/src/task_ifeo_admin.rs` | `121AE5A7…492` | `91287F3F…646` | D1: elevated/unknown-elevation OEM-helper spawn requires protected-install gate |
| `src-tauri/installer-template.nsi` | `E26A2059…9F4F2B1` | `D70428EE…93E7` | D2: disallowed downgrade cannot bypass via `/UPDATE`/passive |

Parent re-runs: PowerShell parse OK ×5; `node --test tests/task-ifeo-recovery.test.mjs` 11/11;
32-bit WOW64 probe throws pre-launch (readiness/timeout, exit 1); `node --test` NSIS gate+hooks 17/17;
`cargo test --lib task_ifeo_admin` 7/7. **None of D1/D2/A2-guard is in the Dec 1 installed binary** —
a rebuild + new source-freeze is required before they can be claimed in an artifact. The WOW64 guard
is in the Stage 1 scripts actually run above.

## Not tested / not claimed

- Win+X route. (Taskbar right-click route **was** exercised in Stage 2b above.)
- Upgrade/cancel/repair/uninstall lifecycle (install skipped as already-present; uninstall would remove the user's app).
- Live foreign-Debugger preservation (pre-state was absent; foreign cases remain unit/HKCU-harness evidence only).
- W-05 post-first-paint stale-heartbeat gap (A3: heartbeat proves timer/IPC liveness, not data freshness).
- Real HKLM ACCESS_DENIED vs absent distinction under live conditions; concurrent-change race.
- Signing/publisher approval and public release: **NotSigned; outstanding.** No release-ready claim.
- Disposable-VM W-01–W-12 acceptance: **not performed** (operator chose host trial instead).

## Forbidden-actions attestation

No VM was started/restored/connected. `C:\Windows\System32\Taskmgr.exe` was never edited/moved/patched
(hash-identical throughout). No installer was run (payload-wide install pre-existed byte-identical).
Registry mutations were limited to: owned IFEO Debugger set by the bridge CLI, its disable,
and deletion of the resulting empty trial-created key — all read back and logged.
No commit/stage/clean was performed.
