# Task Processes — native-feeling multi-selection and bulk actions

Implemented: October 14, 2026  
Scope: the existing **Processes** table, not a second Details route.

## Background

The separate Details navigation page was intentionally removed October 10
(`docs/processes-unification-2026-10-10.md`). It duplicated the same virtualized
table with ancestry disabled. Keep one process view. **Show details** in the
single-process context menu now opens the existing inspector (Overview, Threads,
DLLs, Ports, Image, VirusTotal). **Show diagnostic columns** reveals missing
diagnostic columns *without discarding the user's custom columns or order*.

## Selection semantics

| Input | Result |
| --- | --- |
| Click | Replace selection with exactly clicked process |
| Ctrl+Click | Add/remove clicked process |
| Shift+Click | Replace with contiguous inclusive range from selection anchor to clicked process |
| Ctrl+Shift+Click | Union range into the current selected set |
| Right-click a selected row | Keep entire selected set and open context menu for the set |
| Right-click an unselected row | Replace selected set with just that row and open the single menu |
| Ctrl+A when process grid focused | Select all currently displayed/flattened rows (not the 20k underlying native processes unless displayed) |
| Escape after dismissing menus/modals | Clear a multi-selection |
| Delete | Request a guarded end-process action over current selection |
| Enter / double click | Inspect exactly one process |

The range is based on the *current visible order*, including current sorting
and expanded/collapsed ancestry state. Collapsed descendants are **not** silently
selected. Filter or collapse changes prune now-hidden selection. Native samples
prune exited identities; reused PIDs are never promoted into a stale selection.

The selected set uses `processKey` (PID plus full native creation ticks when
available; fallback startedAt in browser preview). It is separate from the
focused `selectedKey` used by the existing inspector, trace action, and
accessibility active descendant. Virtual row painting only updates mounted
rows; no checkbox column, duplicate process table, native sampler or
per-row listener is added.

## Context menus

- **Single**: Show details, Show diagnostic columns, Open file location,
  applicable local HTML/ports, Set priority, Copy, End process.
- **Multi**: Show details for clicked process, Set priority for selection,
  Copy selection (PIDs, names, executable paths, resource snapshots in TSV),
  End N processes.
- Bulk copy includes the live snapshot fields already available; there are
  no extra reads, privilege escalation or background sampling.
- Destructive and priority operations require confirmation. A single immutable
  target list is captured when the confirmation is opened. The user can stop
  after the in-flight native call; no already-completed operation is undone.
- Bulk mutations are limited to 256 selected actionable processes. The menu
  disables mutations outside that limit, but copy remains available.
- Protected Windows process IDs <=4 are skipped. Windows native access rights
  and existing self-process restrictions remain authoritative. No Realtime
  priority option, process-tree recursive kill, Suspend/Resume or fake
  Efficiency mode is introduced.
- Per-process failures do not abort unrelated processes. Results distinguish
  success, already-in-desired-state/skipped, failure and user cancellation.

## Identity correctness / isolation

Bulk logic is in `src/lib/process-bulk-actions.ts`, called on confirmation
from the UI. It invokes existing commands, rather than adding a new native
mutation endpoint:

1. End: `get_process_identity(pid, startedAt, creationTicks)` returns the
   full-resolution decimal Windows FILETIME token, then
   `terminate_process_exact(pid, token)` checks it again on the native process
   handle just before termination.
2. Priority: `get_process_priority(pid, startedAt, creationTicks)` reads the
   exact process and current class; `set_process_priority_exact(pid, token,
   expectedClass, nextClass)` checks both identity and original priority on
   the handle. Realtime remains read-only.
3. Sequential, bounded dispatch minimizes simultaneous process HANDLE rights
   checks and is cancelable between targets. Failure messages capped at 16 to
   avoid massive UI payloads (true failed count is preserved).

The historical Flight Recorder reuses ProcessTable via a small adapter to
retain its preexisting single-selection behavior. It must not gain native
bulk actions for historical process observations.

## Validation

- `npm test` — pure selection, 20k selection set, PID reuse, native command
  fanout mock, protected PIDs, bounded dispatch, cancellation and prior suites.
- `npm run build` — production TypeScript, Vite and release runtime guard.
- `npm run test:processes:selection` — isolated headless Chromium browser
  modifier clicks, range union/toggle, right-click preservation/replacement,
  context menu and details, Ctrl+A, Clear, Escape.
- `npm run test:processes` — original process table browser suite (column
  persistence/reordering, tree/grid behavior). Corrected an obsolete initial
  checkbox expectation: the **Essential** default omits optional total working
  set, so it should be unchecked.
- GitHub Windows UI workflow explicitly runs the new browser test.

Native mutations are exercised with **mock invocations**, not destructive tests
against live user processes. Final live native testing should use processes
created expressly as throwaway fixtures, not the user's existing applications.
