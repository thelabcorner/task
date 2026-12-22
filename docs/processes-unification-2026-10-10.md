# Task — unified Processes work surface

Date: 2026-10-10

## Decision

**Remove Details as a separate route.** It was the identical virtualized
`ProcessTable` with Power View forced on and ancestry disabled. That introduced
navigation overhead without a distinct workflow or data source. One Processes
surface now supports immediate resource triage and deep diagnostics.

## UX contract

- **Essential** (initial): Name, PID, CPU, Memory. Clear numbers, responsive
  heat and system-summary microtrends; process tree available.
- **Diagnostics**: all eight supported columns, including virtual memory,
  read/write I/O throughput and uptime. Tree remains available.
- **I/O**: six columns optimized for investigating resource-intensive processes.
- **Custom**: individual checkboxes, Name mandatory, canonical and predictable
  column ordering. Preset choice is immediate, never behind an Apply dialog.
- **Persistent**: `task.visibleColumns` contains a validated array; existing
  `task.power` is migrated on first use without touching unrelated preferences.
- **Keyboard**: Ctrl+1 Processes, Ctrl+2 Performance, Ctrl+3 Ports,
  Ctrl+4 Hardware, Ctrl+5 Devices, Ctrl+6 Startup, Ctrl+7 Services,
  Ctrl+8 Settings. Ctrl+B opens process inspection, and Ctrl+K searches.
- **Command palette**: Sort by Disk Write reveals the column when hidden,
  preserving a custom arrangement rather than silently replacing it.

## Performance design

One sampler subscription, one identity-indexed view model, one
`@tanstack/react-virtual` process grid; no redundant table, samples or
additional per-process native calls. Column visibility is an immutable small
array, changed only by the user. Columns are described once in
`lib/process-columns.ts`. A single CSS grid track variable, inherited from
the table ancestor, updates headers and virtual rows together. Drag-resizing
still changes a column CSS variable directly and saves only on commit.

The selection and termination model still keys processes by PID plus creation
time and native termination independently checks full-precision identity.
Virtual window rows remain bounded for 20,000-process snapshots.

## Validation

- `npm run build` — TypeScript + production Vite bundle.
- `npm test` — Node model/UX tests including column preference migration,
  malformed storage, toggles, presets, grid tracks and absence of duplicate
  Details routes.
- `npm run test:processes` — Chrome browser regression for live
  header/row alignment, changes to a sorted column, persistent layouts,
  navigation, inspector, 20,000-row scrolling and no page exceptions.
- The older broad `npm run test:ui` also covers unrelated Performance and
  desktop-menu campaigns; keep its status separate from this focused suite.

## Deliberate boundary

This consolidation does **not** claim additional native process columns that
the sampler does not currently expose. Expanding to threads, command-line,
publisher and GPU per process requires separately measured native providers
and explicit cost/permission budgets, not speculative or fabricated values.