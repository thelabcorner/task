# Window-to-process crosshair

Task's Processes toolbar has a Sysinternals-style target reticle.

- **Mouse:** hold the crosshair and drag it over any visible desktop window.
  A temporary blue outline tracks the owning top-level window. Release to
  select that process in Task.
- **Keyboard:** focus the crosshair and press Enter/Space, or press
  **Ctrl+Shift+W** (also in the command palette). Then click the target window.
- **Cancel:** press Escape, right-click during targeting, or let the
  30-second native targeting deadline expire.
- **After targeting:** Task identifies the owning process using the window
  handle and Windows PID query, validates its full creation FILETIME against
  the native process snapshot when available, clears hiding search filters,
  expands only necessary ancestors, selects the process and centers its row
  in the virtualized table. A canceled pick leaves existing selection intact.

## Architecture and performance

On-demand `pick_window_process` / `cancel_window_process_pick` Tauri
commands are implemented in `src-tauri/src/window_picker.rs`. Only an
explicit targeting gesture creates a temporary worker and a click-through
Win32 layered outline window. The worker polls the physical primary mouse
button and cursor position at 16 ms intervals, respecting Windows' swapped
mouse-button setting. The outline is repositioned only when the window
rectangle changes; no React state is updated per pointer movement.

The main sampler is unchanged. There are **no persistent global hooks,
overlay windows, event subscriptions, or polling loops** outside a pick.
The native outline, GDI region and brush are released on completion,
cancellation, and timeout. Concurrent picks are rejected.

Snapshot resolution is read-only; Task's existing mutation commands still
require independent process identity verification before acting. Elevated
or protected desktop surfaces, secure desktops, and windows which exit
before the next snapshot may be unavailable.

## Verification

- `pnpm exec tsc --noEmit`
- `pnpm test` (includes PID reuse and selective ancestor expansion cases)
- `pnpm build`
- `cd src-tauri && cargo check && cargo test --lib && cargo fmt --check`
- Manual native drag on two different DPI monitors, canceled drag, browser
  window, child-control window, collapsed process tree, and filtered table.