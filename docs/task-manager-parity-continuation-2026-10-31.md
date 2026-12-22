# Historical parity continuation (superseded: Details route withdrawn)

**PRODUCT DECISION CORRECTION:** Task deliberately has no separate Details tab. The first-class Details workspace described below was removed. Its overlapping native counters live in the original Processes table with an optional advanced-column layout, and cumulative CPU execution time was added to that same table. See [the unified Processes correction](task-unified-processes-parity-2026-10-31.md). The graph-history IPC and Always-on-top changes documented below remain in effect.

## Historical implementation report (NOT current product UX)

# Task — parity continuation: native Details, graph-history IPC and window behavior

Date: October 31, 2026. Canonical checkout: C:\Users\slooshied\WebstormProjects\task.
Branch: unborn main, no HEAD commit. No commits, staging, resets, process termination, IFEO, registry or installed-release changes.

## Ownership / non-overlap

The active app-group coassignment lane owns native Taskmgr UIA and HWND/AppUserModelID comparison. Its documented 187 stable, conditionally comparable PIDs and ~99.66% pair precision / ~93.86% pair recall are NOT universal Apps/Background/Windows group parity; terminal and IDE ancestry can group too broadly. This continuation did not change that lane's examples, evidence, or validators.
The agent MCP and approval lane, IFEO/recovery worktree, installer/signing lane, and native WebView2 acceptance lane were preserved.

## Delivered: first-class Details page

- New dedicated Details navigation, command-palette entry, workspace context menu, and persisted route.
- Flat, exact-identity native process table driven exclusively by App's existing snapshot.rows, not a second sampler or per-row Windows process handle.
- Virtualized dense rows, optional sortable columns, CPU Time and CPU cycles clearly distinguished, filter by PID/name/path, keyboard and context-menu actions, persisted preferences.
- Name and PID cannot be hidden; unknown CPU, session, memory or counters are unavailable rather than fabricated zero. Session ID does not claim username, process I/O does not claim physical disk/network I/O, private working set differs from total resident working set.
- Right-click routes through existing native-identity checked process actions. Double-click goes to the existing Processes inspector, preserving its approvals.
- Processes-only tree/ordering computation now runs only when its own page is active, so the Details page does not pay for a redundant process-tree view index.

New files: src/lib/details-model.ts; src/components/details-workspace.tsx; src/details-workspace.css; tests/details-model.test.mjs; scripts/ui-details.mjs; scripts/ui-details-highload.mjs.
Integrated files: src/app.tsx; src/lib/command-registry.ts; src/lib/workspace-preferences.ts; src/components/workspace-context-menu.tsx; relevant original UI and assertions.

## Delivered: compact native graph-history IPC

The previous native graph hydration unnecessarily requested complete Flight Recorder top-process, source metadata, and forensic evidence frames even when only CPU, memory and per-core numeric samples were needed.
Added native monitor_history::MetricFrame and HistoryRing::metric_since() with exact sequence, observed timestamps, system CPU time, RAM usage/capacity, process I/O rates and per-core readings. Added Monitor::graph_history_since and the Tauri command get_graph_history_since; no additional Windows sampler.
The React monitor hook prefers this compact command and uses the older full-history command only when a running older native binary reports the new command is unsupported. Other IPC failures remain failures rather than silent compatibility fallback.
Rust unit test validates chronological bounded 90-frame read, per-core values, no forensic fields, and >3x smaller serialized JSON in a representative synthetic comparison. This does not establish a release IPC latency or memory speedup.

## Delivered: native Always on top

Added the persisted alwaysOnTop preference, Settings > Workspace switch, and queued Tauri 2 getCurrentWindow().setAlwaysOnTop() calls to prevent rapid-toggle reordering. Granted only core:window:allow-set-always-on-top to the main window capability; the existing window permission test denies unrelated position/size/fullscreen permissions. Browser preview never changes desktop z-order. Real native UI acceptance remains outstanding.

Official API reference: https://v2.tauri.app/reference/javascript/api/namespacewindow/

## Verified actual results

- cargo test --manifest-path src-tauri/Cargo.toml --lib --quiet: 183 passed, 0 failed, 32 ignored (215 total).
- pnpm exec tsc --noEmit: passed.
- node --test tests/*.test.mjs: 434 passed, 0 failed, 3 intentionally skipped (437 total).
- node scripts/ui-processes.mjs: passed, original Processes capabilities preserved.
- node scripts/ui-details.mjs: passed on 1440x900, 1000x750 and 680x750 viewports. Rendered 34, 29 and 29 rows, respectively; no browser errors. Sorting, filtering, persisted columns and inspect double-click passed.
- node scripts/ui-details-highload.mjs: headless Chromium simulated 20,000 processes, 34 DOM rows, ~3705ms first Details ready, ~24ms filter response, no browser exceptions. Single uncontrolled stress observation, not startup or p99 performance guarantee.
- node scripts/ui-persistence-smoke.mjs: passed for tabs, searches, theme and schema persistence after reload. Updated an outdated test that previously clicked a Light theme filter instead of the Task Light theme card.
- Screenshot captured: artifacts/task-details-parity-20261031.png; browser preview fixture, NOT a native WebView2 or Microsoft Task Manager screenshot.

## Explicit parity limits and next acceptance gates

Details is now real but incomplete relative to Microsoft Task Manager Details: verified user SID/name and token elevation, command line, cumulative CPU time, precise CPU Utility per version, per-PID WDDM engine/VRAM, EcoQoS Efficiency Mode, affinity, wait chain, dump actions and UAC virtualization are not complete.
Users and App history remain separate, missing first-class workspaces. App history is not Flight Recorder; Users needs Windows security token/logon SID provenance, not SessionId-to-name guessing.
Apps/Background/Windows process grouping is independently under investigation, do not integrate plain descendant families as Task Manager groups. CPU Time and CPU Utility must remain distinguishable per exact supported Windows build.
A freshly rebuilt native WebView2 app must still pass actual real-window Details and graph-history tests; no release installer rebuilt or installed in this continuation. No native Taskmgr UI comparator re-run; the separate lane already has saved opt-in qualified UIA evidence.
IFEO rescue, signing, real installer upgrade/uninstall, agent mutation authorization, native real UIA/pixel fidelity and production CPU/memory budgets remain distinct release gates.

Recommended next independent parity slice: native generation-verified process user SID/name and cumulative CPU time, with bounded on-demand access and explicit unavailable, then a native Users page aggregated by real security identities. Keep collection source-owned and never add a duplicate process sampler.

## Additional first-visit Performance graph acceptance

New scripts/ui-graph-hydration.mjs provides an isolated browser fixture with a simulated native Tauri bridge and 54 historical metric generations collected before the first Performance navigation. While the initial view was still Processes, it verified the frontend had called get_graph_history_since exactly once (compact = 1, forensic = 0). After clicking Performance, the actual rendered graph footer reported 54 measured samples over 60 seconds, rather than an empty first-visit chart. No frontend exceptions.
Actual result: PASS, compactReads=1, forensicReads=0, previsitCompactReads=1, axis reported Live · 54 measured samples. This directly exercises the original blank-history user scenario and the new compact IPC contract. It is a deterministic simulated-native browser fixture; it does not certify freshly compiled WebView2 or full-process-exit history.

Reproduction: node scripts/ui-graph-hydration.mjs
