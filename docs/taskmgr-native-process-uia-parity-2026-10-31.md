# Task — real Microsoft Task Manager Processes UIA parity audit (October 31, 2026)

## Reason and isolated ownership

The October 31 Windows application-ownership work certifies actual HWND and AppUserModelID evidence but deliberately does **not** certify exact Microsoft Task Manager Processes view grouping. The release, IFEO, MCP permission and native WebView2 acceptance lanes have different owners and were left untouched.

This lane adds a **separate read-only Microsoft Task Manager** diagnostic, not a code path in Task's production Rust sampler or frontend:

- `scripts/audit-taskmgr-process-uia.ps1` — identity-verified native Microsoft Task Manager UI Automation process coverage, with optional bounded navigation and automatic desktop-state rollback
- `scripts/validate-taskmgr-process-uia.mjs` — independent strict JSON evidence qualification
- `tests/taskmgr-process-uia-validation.test.mjs` — deterministic adversarial tests
- `tests/taskmgr-process-uia-live.test.mjs` — *opt-in only* native Windows integration test
- `artifacts/taskmgr-process-uia-20261031.json` — inspectable native UIA snapshot from the real Windows workstation

No Task code, Microsoft Task Manager process/service/startup state, registry entry, installer payload or worker was changed. No Git commit/reset/stage/clean was performed in the canonical unborn `main` checkout.

## What blocked previous attempts

Microsoft Task Manager (Windows 11, PID 10944) was **minimized**. Attempting to inspect its main HWND with the standard UIA ControlView/RawView exposed only 25–34 navigation nodes, apparently missing its entire content. A native Win32 window-state check established `IsIconic=true`, and the original window's 126 descendant HWNDs demonstrated that the content was hosted separately and not visible to ordinary UIA while minimized.

Explicit temporary restoration exposed roughly 7,800 UIA elements and hundreds of Processes-tree items; the original Performance tab and minimized state were restored afterward. The lack of content was therefore a **window-state acquisition limitation**, not evidence that Microsoft Task Manager lacked those controls.

## Strict acquisition and desktop restoration

1. Require exactly one Taskmgr.exe. Pin its PID, birth FILETIME and main HWND before touching UIA.
2. If Task Manager is minimized, refuse to inspect Processes unless the caller explicitly supplies `-TemporarilyRestore`. Recheck HWND and process identity before and after navigation.
3. Read selected UIA navigation item; require **exactly one** selected original tab. Navigate to Processes solely through `SelectionItemPattern.Select()`, not coordinate clicks, keyboard actions or process management controls.
4. Sample the Win32 process roster with exact available process StartTime FILETIME before and after the UIA read. Keep only PIDs present with the **same creation timestamp** in both samples. The OS UIA provider's TreeItem AutomationId suffix is treated as an **undocumented candidate PID**, not a signed, birth-pinned identity.
5. Record all UIA `Process:` tree items exposing a candidate decimal PID, bounded by `-MaxProcessRows`. Unparseable pseudo-roots are tracked separately; their existence is not hidden.
6. In a `finally` block, restore the original selected tab, **read it again to confirm completion**, and restore the exact original minimized state. When another user has visibly changed the selected tab during the probe, do not override their new view; invalidate the certificate instead.
7. Only save a qualification artifact when the original tab and minimized state were both verified restored. The independent JavaScript checker recomputes stable-PID intersection and all PID-set differences from the actual row-level evidence.

Neither window text nor document titles are captured. The saved JSON includes PID, whether a row was offscreen, and independently read process creation FILETIMEs; no executable paths or command lines.

## Real Windows results (two repeated observations)

| Observable | First qualified run | Latest qualified run |
|---|---:|---:|
| UIA TreeItem nodes | 861 | 883 |
| TreeItems with candidate numeric PID | 684 | 703 |
| Stable Win32 PIDs eligible for comparison (PID >4) | 681 | 695 |
| Stable eligible PIDs represented in UIA | 680 | 694 |
| Missing stable eligible PID | 1 | 1 |
| UIA-only PIDs not stable across reference scans | 4 | 9 |
| Process rows with unparseable identities | 45 | 48 |
| Original Performance tab restored | Yes | Yes |
| Original minimized state restored | Yes | Yes |

The one missing stable PID in both observations was **PID 3820, Memory Compression**. That is a Windows-specific system process and not proof that either product miscounted a user application. The four and nine UIA-only PIDs had all exited by separate follow-up checks, consistent with process churn. **PID reuse during the UIA interval cannot be excluded solely from an undocumented AutomationId**, so those candidate rows remain unconfirmed rather than being forced into a perfect score.

The latest direct matched coverage is **694/695 = 99.856%** for the eligible stable Get-Process reference, not a claim of exact Task Manager grouping parity or universal Windows process coverage. Process totals fluctuate with the live machine's workload. Distinguish this from the October 31 **Task-native** NT process roster and application-ownership diagnostic: those are separate sources, captured at different times.

The latest saved evidence `artifacts/taskmgr-process-uia-20261031.json` passed its independent validator with no errors. Process UIA acquisition took approximately 6–9 seconds including temporary native GUI restoration, page navigation, two reference snapshots and rollback. It is **not** a hot-path sampler and is never enabled by default.

## Reproduction

Default does not change the desktop. To make a real qualification, opt in to temporary Microsoft Task Manager restoration:

```powershell
powershell -NoProfile -NonInteractive -File scripts/audit-taskmgr-process-uia.ps1 -InspectProcesses -TemporarilyRestore -OutputPath artifacts/taskmgr-process-uia-20261031.json
node scripts/validate-taskmgr-process-uia.mjs artifacts/taskmgr-process-uia-20261031.json
node --test tests/taskmgr-process-uia-validation.test.mjs
```

Opt-in live Node integration:

```powershell
$env:TASK_TASKMGR_UIA_LIVE = "1"
node --test tests/taskmgr-process-uia-live.test.mjs
Remove-Item Env:TASK_TASKMGR_UIA_LIVE
```

By default `pnpm test` will **skip** that native test: it cannot manipulate Microsoft's Task Manager when not explicitly authorized. The live integration writes to an ephemeral OS temp directory and removes the evidence afterward. It rejects failed or incomplete desktop restoration.

## Limits and consequential next steps

- **Not a certified Apps / Background / Windows-process grouping comparison.** Microsoft Task Manager exposes process rows through UIA `TreeItem` controls, while its group headings do not appear as conventional named `ControlType.Group` elements in the observed view. An undocumented TreeItem AutomationId suffix appears to contain a PID, but is not a Microsoft-supported identity contract.
- Next safe reference milestone is analyzing UIA process-tree **parent/child relationships** and pseudo-root group nodes separately, without reusing them as production rules until cross-checked with actual AppUserModelID and package identities.
- The remaining native Windows release concerns stay in their separately owned lanes: exact CPU Utility Processes-page parity, app-group resource summation, WebView2 usability/visual comparison, persistent approved agent actions, installer executable allowlisting and reversible IFEO ownership.

## Final regression and opt-in integration qualification

- Full frontend test suite, `pnpm test`: **408 total; 405 passed, zero failed, three intentionally skipped** (including this new native opt-in test).
- Deterministic PID/UIA evidence-validator suite: **12 passed**, zero failed.
- Native opt-in test, with `TASK_TASKMGR_UIA_LIVE=1`: **1 passed**, zero failed. It executed the *actual* Microsoft Task Manager UIA navigation and wrote/removes a temporary evidence JSON automatically.
- Existing Rust library: **181 passed**, zero failed, 32 ignored.
- `pnpm exec tsc --noEmit`: passed.
- Explicit safety refusal was exercised on a minimized Task Manager without `-TemporarilyRestore`: exit code 1 and no navigation.
- The latest recorded screenshot-independent live evidence passed the strict JS qualification and recorded `originalTabRestored=true` and `minimizationRestored=true`.
- This lane did **not** activate IFEO, change Windows registry settings, create installer binaries, modify Task's sampler/UI/MCP, terminate processes, or commit Git source.
