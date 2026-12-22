# Services workspace — Processes-parity overhaul (2026-10-11)

## Problem and replacement

The former shared SystemInventoryPanel was used as a generic renderer for both Startup apps and Services. Its markup did not respect the application’s Processes grid/virtualization contract, leading to severe header/row overlap and an inconsistent desktop interaction model. The obsolete component was removed, and the \`services\` route now lazy-loads \`ServicesWorkspace\`.

The Services workspace deliberately reuses the **Processes** styling and layout grammar: 36px headers, 30px fixed-pitch dense rows, hairline column dividers, native virtual scrolling, selected-row state, right-click column selection, draggable/reorderable columns, adjustable widths and durable layout preferences. The service data is not sampled at CPU refresh cadence.

## Services columns

Default: Name (display name + system service key), Status, Startup type, PID, Image path.

Optional: Description and Accepts Stop.

Columns can be toggled from a header context menu, including a right-click in the empty header gutters, or from the toolbar's Columns button. Drag-reordering has a 5px activation threshold and compositor-only transform updates; the rows are re-laid out **once** at drop, avoiding a React update on each pointer event. Keyboard Alt+Shift+left/right works for column order; column widths can be adjusted by resizer pointer motion or arrow keys, and reset by double-click. All settings are schema-validated through the existing WorkspacePreferences layer.

The Name column is **not** allowed to expand to fill all unused horizontal space, which previously produced an absurdly wide, visually empty first cell on large monitors. Extra header space remains a valid right-click target.

## Native data and management

Windows SCM enumeration remains the primary source for service status/PID and startup configuration; WMI is a fallback only. The SCM configuration cache now supplies optional service descriptions to the table while retaining a 90-second bounded cache, so showing Description does not trigger per-row IPC on scrolling. The paused/continue capability is sourced from \`SERVICE_ACCEPT_PAUSE_CONTINUE\`, not inferred from status alone.

A dedicated \`services_control\` module implements explicit state changes:

- Start, Stop, Restart (stop, await stopped, then start)
- Pause, Continue
- Change startup type to Auto, Manual, Disabled

Every action requires the exact service identifier and the previously observed state/start mode. The native SCM re-reads both immediately before attempting the operation and returns a stale-state error if an external tool changed either value. The UI requires an explicit confirmation dialog before invoking control operations. SCM access is subject to the operating system's native ACLs; Task does not bypass policies, elevate silently, or directly write \`HKLM\SYSTEM\CurrentControlSet\Services\` registry keys. Boot/System start types remain protected in the dialog, and disabling a service requires that it be stopped.

Cache invalidation occurs under a shared inventory semaphore so a refresh cannot race with an in-progress service change. Configuration changes also invalidate the native per-service start-mode cache. All service changes run on a bounded async blocking worker separate from live process sampling. A restart timeout is 18 seconds.

Service inspection uses an on-demand SCM detail request, not an expensive all-services IPC fan-out. Service image path, account, process model, PID, and description are available in the compact inspector; the PID can jump to the Processes view.

The manager intentionally does **not** allow arbitrary service creation/deletion: those operations require complete SCM configuration/dependency/service-account/password/permission contracts and could leave a machine in an unbootable state. Native controls and startup types are usable where the current Windows privileges permit.

## Regression evidence

- Production TypeScript/Vite build: **passed**
- Frontend Node tests: **141/141 passed**
- Rust full suite: **77 passed, 3 ignored**, plus passing doctests
- Chromium Services UI with 320 mock services: **passed**
- Chromium stress with 20,000 mock services: **passed**
- Real Windows SCM read-only enumeration regression: **passed**, roughly 0.13 seconds in the test process
- Initial Chrome 1600x900 grid: 36px header, 30px rows, **5 header widths exactly equal to 5 data-cell widths**, all adjacent gaps 0 px, 683px vertical viewport
- 20k simulation: **30 initially mounted rows, 37 after scroll**, bounded virtualized DOM
- Context menu in blank header area, visibility toggle, drag-reorder, persistence after reload, on-demand details, confirmation dialog, mock Stop mutation: **passed**
- Narrow 780px test verified horizontal scrolling and column alignment.

This confirms measured geometry/DOM budgets, **not** an end-to-end guarantee of 60fps on every GPU or Windows device. Browser mutation tests use a simulated Tauri backend, while the real Windows regression exercises only read-only enumeration. No actual installed services were started or stopped during validation.

## Commands

\`\`\`shell
npm run build
npm test
npm run test:services
npm run test:services:stress
cd src-tauri
cargo check
cargo test
\`\`\`
