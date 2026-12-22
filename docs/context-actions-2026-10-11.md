# Task — Context action UX & native safeguards (2026-10-11)

## Reference sources

- Win32 process priority classes and rights: https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-setpriorityclass
- Read priority: https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-getpriorityclass
- Exact executable path from a process HANDLE: https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-queryfullprocessimagenamew
- Windows Shell file selection API: https://learn.microsoft.com/en-us/windows/win32/api/shlobj_core/nf-shlobj_core-shopenfolderandselectitems
- Microsoft Windows scheduling guidance and Realtime hazards: https://learn.microsoft.com/en-us/windows/win32/procthread/scheduling-priorities
- Sysinternals Process Explorer: https://learn.microsoft.com/en-us/sysinternals/downloads/process-explorer
- Task Manager Efficiency mode requires BOTH lowered scheduling priority and EcoQoS: https://devblogs.microsoft.com/performance-diagnostics/reduce-process-interference-with-task-manager-efficiency-mode/

## Product model

Task should offer frequent actions directly and rare forensic copy operations inside a small submenu. A right click already selects the row; a second Inspect selection command should not duplicate that side effect. Native capabilities are not fabricated when data is unavailable. Menus are real ephemeral desktop menus—not separate menus for every virtualized process or service.

| Surface | Primary | Secondary |
| --- | --- | --- |
| Processes | Properties, Open file location, Show listening ports, Set priority, Copy, End process | PID, executable name, path, resource snapshot inside Copy; duplicate root-level copy actions removed |
| Services | State-appropriate Start/Stop/Restart/Pause/Resume, Startup type, Go to process when PID exists, Copy | Secondary service name/display name/status/start type/PID/image command inside Copy |
| Startup apps | Enable/Disable, Edit, Delete, Copy, Copy all properties | Command/name/source/account inside Copy |
| Listening ports | Open local service, Go to owner, Copy port number, Copy details | Address/PID/URL/path in submenu; PID-reuse joins remain invalid. Process-menu navigation applies an exact owner-PID filter with a visible clear action. |
| Hardware sensors | Copy reading, Copy details; Inspect sensor only when a different sensor is active | Raw reading, source, sensor ID/type/parent in submenu; right-click does not unexpectedly jump the chart or scroll position |
| Devices | Copy reading, Copy details | Properties; unavailable network rates never represented as zero |
| Performance graph | Overall, applicable CPU logical processors, grid, pause, history, export | Permanently unsupported NUMA option removed |
| Workspace | Refresh, Command menu, Navigate, Layout and display, Settings | Process-only tree/density/inspector commands hidden in non-process pages |
| Table headers | Shared full-strip column visibility / reorder / resize | Existing TanStack grid controller maintained |

## Native process action correctness

Implementation: src-tauri/src/process_actions.rs and Tauri commands in src-tauri/src/lib.rs.

1. On opening a process menu, only that selected PID gets a single on-demand GetPriorityClass request (no process-wide fanout).
2. This read checks the process creation second and returns full-resolution Windows FILETIME as a decimal string. JavaScript must never coerce this u64 token to Number.
3. SetProcessPriority opens one HANDLE with PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_INFORMATION. On the SAME HANDLE it verifies exact creation FILETIME, verifies the previously observed priority, and invokes SetPriorityClass. Race/conflict, invalid class, permission denial and PID reuse all fail closed.
4. The five editable priorities are High, Above normal, Normal, Below normal and Low/Idle. Realtime is intentionally not editable. High requires explicit confirmation, not merely submenu selection.
5. Open file location calls get_process_identity to obtain a full token and then reopens/verifies the handle in reveal_process_executable. QueryFullProcessImageNameW retrieves the *current kernel process image*, not an untrusted client path. The handle is closed before COM STA selection through SHParseDisplayName and SHOpenFolderAndSelectItems. No cmd.exe, PowerShell, or arbitrary shell argument evaluation.
6. System PIDs <=4 and Task's own PID are excluded from new actions; Windows ACLs remain authoritative; no UAC bypass or elevation occurs.

## Explicit omissions

- Realtime priority setting: risks blocking Windows input and disk flushing.
- Misnamed Efficiency mode switch: priority reduction alone is NOT EcoQoS.
- CPU affinity editor: needs deliberate support for Windows processor group semantics on machines with >64 logical processors.
- Recursive process tree termination and Suspend/Resume: require independent identity and permission handling, rather than copying single-process terminate semantics.

## Regression

Commands: npm run build; npm test; npm run test:processes; npm run test:services; npm run test:startup; npm run test:ui; cd src-tauri && cargo test.

Chromium mocks verify exact-token propagation to Explorer, checked current priority, non-High mutation, High confirmation/cancellation, stale expected-class rejection and no unintended additional priority writes. Rust tests use only an isolated child process for Get/SetPriorityClass round-trip; no actual unrelated installed process or service is changed.

The desktop menu remains a 23px compact action surface with keyboard focus, collision avoidance, checked semantics, submenus and short action names. This work makes no unmeasured global 60fps guarantee.

### Context open/scroll ordering regression

During the full native-mock Chromium UI suite a Hardware sensor context menu was intermittently invisible. A minimal browser reproduction captured a `Sensor CPU Package` menu portal added at `t=3017.8ms`, immediately followed by an old `scrollIntoView` event from the scrollable Hardware sensor pane at `t=3018.1ms`. The shared menu immediately dismissed it, even though the user had not scrolled after opening the menu. The fix in `src/components/desktop-context-menu.tsx` ignores queued scroll events during the first 100ms after mounting a new menu, then resumes normal dismissal on later user scrolling. Hardware sensor right-click also pins the selected sensor snapshot without forcing chart selection or scroll changes, and offers Inspect only when the target differs from the active sensor. The browser reproduction now shows the portal surviving a physical right-click; the full `npm run test:ui` also passes this real pointer path.
