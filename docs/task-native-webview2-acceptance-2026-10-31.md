# Task native WebView2 / UI Automation acceptance — 2026-10-31

## Ownership and isolation

Independent native GUI validation lane. New files:
- scripts/ui-native-webview2.ps1 — process-identity-pinned Windows UIA observer and opt-in navigation.
- tests/native-webview2-uia.test.mjs — deterministic identity tests and opt-in real-client test.
- artifacts/native-webview2-uia-navigation-20261031.json — native measurements.

No production Tauri/Rust sampler, UI, MCP, IFEO, registry, process management, or installer code was modified. Canonical main has no HEAD commit; do not reset, clean, or indiscriminately stage the checkout.

## Why this is a real acceptance improvement

Existing scripts/ui-*.mjs workflows mostly use a Chromium browser with synthetic monitoring data. Those tests cannot establish that real Tauri/WebView2 exposes controls to the Windows accessibility layer or accepts native UI Automation.

The harness obtains the actual Task HWND and pins PID + exact creation FILETIME + HWND. It uses AutomationElement.FromHandle and separate RawView/ControlView tree walks, anchored at Task's RootWebArea document. It detects six essential navigation controls, then optionally invokes an allowlisted set through UIA InvokePattern, verifying the resulting native text nodes and restoring Processes on exit. It never uses coordinate clicks, synthetic keyboard input, or any process/service/startup mutation control.

The default mode is read-only. -Navigate is opt-in and requires the initial Processes workspace. New WebView2 documents get bounded readiness retries. Process restarts, recycled PIDs, changed HWND, missing controls, and budget exhaustion cannot silently produce success.
Native acceptance requires that ControlViewWalker sees at least one Task-owned button; RawView-only discovery is insufficient to certify ordinary UIA accessibility.

## Live Windows evidence

Windows PowerShell 5.1, October 31, 2026, real Task development build:

- The previous Task PID 104904 briefly showed 47 raw-view app buttons but 0 control-view buttons, even when their IsControlElement property was true. After a restart and warmup, ControlViewWalker exposed app controls. This may be a transient startup/provider issue, not a demonstrated permanent accessibility failure.
- Task restarted during the tests. The harness rejected obsolete PIDs rather than mistakenly attaching to another instance.
- Stable Task PID 93688, creation FILETIME 134379752672467088, HWND 69079824:
  - Processes: 608 raw nodes scanned; 428 app nodes; 47 app buttons; 246 raw control elements; 47 app-owned control-view buttons; 0 provider exceptions.
  - Performance: 465 app nodes / 69 buttons; visible native heading verified.
  - Flight Recorder: 551 app nodes / 50 buttons; heading verified.
  - Services: 410 app nodes / 23 buttons; heading verified.
  - Startup apps: 106 app nodes / 22 buttons; heading verified.
  - Settings: 180 app nodes / 28 buttons; heading verified.
  - Processes restored: 428 app nodes / 47 buttons.
  - Five real UIA navigation actions passed, and the initial workspace was restored.
- Deterministic PowerShell self-test: 4/4 identity cases passed, including rejection of recycled PID and changed HWND.
- Dedicated opt-in live Node integration: 2/2 passed, including all five native workspace transitions and restoration.
- Complete frontend regression: 363 tests total, 362 passed, 0 failed, 1 intentionally skipped (the live opt-in test). TypeScript tsc --noEmit passed.

## Commands

Read-only observation when exactly one Task window is running:

    powershell -NoProfile -NonInteractive -File scripts/ui-native-webview2.ps1

Specify PID to disambiguate multiple windows:

    powershell -NoProfile -NonInteractive -File scripts/ui-native-webview2.ps1 -TaskPid 93688

Run safe workspace navigation, only while Processes is selected, and record JSON:

    powershell -NoProfile -NonInteractive -File scripts/ui-native-webview2.ps1 -Navigate -OutputPath artifacts/native-webview2-uia-navigation-20261031.json

Native deterministic unit self-test:

    node --test tests/native-webview2-uia.test.mjs

Opt-in live Node integration:

    $env:TASK_NATIVE_UIA_LIVE = '1'
    node --test tests/native-webview2-uia.test.mjs
    Remove-Item Env:TASK_NATIVE_UIA_LIVE

Evidence includes process identity, observation budget, raw and control view counts, missing control labels, navigation proof and errors. The tool fails closed when assertions fail.

## Remaining gates

1. Investigate transient 0-control-view condition on cold starts, renderer recovery, and screen-reader attachment. It was not reproducible on the warmed new instance.
2. Native keyboard navigation, accessibility focus ordering, screen-reader paths, scaling and high-contrast modes remain unqualified.
3. Screenshot, pixel/layout fidelity, WebView2 frame stability and performance budget remain independent acceptance tasks.
4. Real Windows process/service/startup mutations and installer/IFEO replacement remain untested; never infer them from read-only navigation.
5. Release-build CPU/RAM certification and Windows Task Manager Processor Utility UI parity remain separate gates.
