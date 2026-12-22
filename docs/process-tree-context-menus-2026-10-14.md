# Task — Process-tree context menu semantics

Implemented: October 14, 2026 — extends the existing unified Processes tab.

## Why tree commands are explicit

The tree view is a presentation of a single native process roster. Its current
visible rows may exclude a large portion of a process ancestry because of
collapse, search, and virtualization. Reusing a Shift-selection range for
recursive actions would silently change scope, potentially terminating hidden
system/application processes. Task now has two independent scopes:

- **Visible selection:** Ctrl/Shift clicks and Select visible branch operate on
  the preorder rows that are actually displayed. Collapsing a branch prunes
  selected hidden descendants. All regular bulk actions retain this contract.
- **Entire process tree:** Tree commands use one frozen, source-blind snapshot
  captured from the full native roster *only when the user opens the context
  menu*. The snapshot is bound to the exact process creation identity; it never
  gathers new child processes after confirmation or follows PID reuse.

The right-click of a process row **or** its 14px disclosure chevron opens the
same menu. Existing single-process, multi-process, and inspector actions remain.

## Tree submenu

Available only in tree mode, and only if the clicked process has confirmed
descendants in the captured full process roster:

1. **Expand/Collapse branch** toggles the clicked parent.
2. **Expand all descendants** clears collapsed state for its branch.
3. **Collapse all descendants** records only branch-parent keys, not leaf keys.
4. **Select visible branch** explicitly selects the root and *currently
   displayed* descendants, excluding descendants hidden by collapse/filter.
   The action is unavailable when only the parent is visible.
5. **Copy entire tree (TSV)** includes all captured descendants, even collapsed
   ones, with depth, executable name, PID, and image path.
6. **End process tree** includes all full-roster descendants, child-first,
   with one explicit destructive confirmation containing the hidden-descendant
   warning. The root is processed LAST. This is distinct from End process.
7. **Set priority for process tree** offers the same five supported Windows
   classes. High priority is included only through the existing confirmation
   workflow; Realtime remains unavailable.

When multiple rows are selected, the existing Copy selection, End selected
processes and Set priority for selection continue to act only on the selection.
The Process tree command explicitly applies to the **right-clicked process**
regardless of which rows are selected.

The menu disables tree-wide mutation for system-root PIDs <=4, for browser
preview, or if the full-roster tree exceeds the existing 256-target cap. It
still offers safe navigation and copy operations. Access rights and native
self-protection remain authoritative during each Windows API call.

## Implementation and performance

`src/lib/process-tree-context.ts` reuses
`canonicalProcessParentIndices` so Process tree, ancestry rendering and
subtree rollups agree on valid parent edges. An O(n) iterative adjacency walk
handles arbitrarily deep chains (20,000 tested) without recursion. It creates
no per-process React hooks, timers, filesystem work, or process-collector calls.
The tree context object is short-lived and retained only while its menu is
open. Its view-specific visible range comes from the already-computed
flattened `ProcessTable` outline; its mutation members come from the native
unfiltered roster. No duplicate tables or caches are introduced.

On native confirmation, `runBulkProcessAction` sequentially performs the
existing exact-FILETIME process identity check and per-handle mutation check
for each frozen member. Partial failures are surfaced; the operator may stop
the remainder between native requests. Termination is child-first; priority
does not terminate processes. A process started after opening the menu cannot
join the target set.

## Regression matrix

- `npm test`: iterative 20k deep tree, descendant membership/order,
  hidden branches, disconnected roots, reused parent PID and subsecond FILETIME.
- `npm run test:processes:tree`: headless browser right-click of a parent,
  submenu, collapse/expand-all, visible branch selection, multi-selection
  preservation, copy complete TSV including hidden descendants, disclosure
  right-click, and disabled native mutations in preview.
- `npm run test:processes:selection` and `npm run test:processes`: existing
  Ctrl/Shift/range and virtualized table behavior must remain compatible.
- `npm run build`: production TypeScript, bundle and runtime guards.

Tree-wide termination and mutation behavior are verified with exact-identity
mock commands and ordering checks, **not** destructive tests on user processes.
A subsequent native fixture run may use explicitly spawned disposable
processes only, never arbitrary live desktop software.
