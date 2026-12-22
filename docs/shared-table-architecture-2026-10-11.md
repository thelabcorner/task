# Task — shared table interaction and virtualization architecture

## Scope

Processes and Services share **one** fixed-row TanStack Virtual adapter, **one** virtual-row surface, **one** sortable/resizable header cell component, **one** column drag/resize/keyboard controller, the native `ScrollView` overlay, and the same source of truth for drop index geometry.

| Responsibility | Implementation | Processes | Services |
|---|---|---|---|
| Fixed-height window, stable row keys, overscan | `src/hooks/use-table-virtual-rows.ts` | `processKey(row)`, 30/36px | SCM service name, 30px |
| TanStack spacer / native scroll surface | `src/components/table-virtual-rows.tsx` + `ScrollView` | Shared | Shared |
| Sort button, header cell, accessible resize separator | `src/components/table-column-header.tsx` | Shared | Shared |
| Drag, resize, keyboard, cancellation, context delegation | `src/hooks/use-table-column-interactions.ts` | Shared | Shared |
| Insertion math and pure reorder | `src/lib/table-columns.ts` | Shared | Shared |
| Column selection and persistence | Domain-specific adapter | localStorage process columns | versioned workspace preferences |
| Row presentation | Domain-specific memoized React row | Tree, process metrics | Status, startup type, service details |

The shared header cell owns identical role, sort indicators, pointer and resize semantics. Each domain supplies its summary slot (CPU micrograph/throughput history versus SCM counts); domain-specific row renderers remain separate because their content and identities are genuinely different. Moving that domain-specific complexity into the shared primitive would make it heavier without improving its behavior.

## Pointer/keyboard contract

- Read header rects and centers once on pointerdown. No DOM geometry read is made during column drag.
- Use a 5px activation threshold; under-threshold clicks remain sort clicks.
- During drag, draw one compositor-transformed header cell and one CSS drop marker at most once per animation frame. **No React state updates, localStorage writes or TanStack invalidations happen on pointermove.**
- On successful pointerup, commit a single immutable column permutation; suppress the synthetic sort click following the gesture.
- During resize, rAF-batch the grid/CSS preview, clamped to domain-specific width constraints, then persist **once** on pointerup. The native scrollbar and grid remain aligned.
- Pointercancel, window blur, Escape and unmount restore body cursor, user-select, transforms, drop marker, and last committed width while removing all temporary listeners.
- Context menus are delegated over the **full visible header strip**, including gutters at either end. Targeted cells supply contextual column actions; empty header areas open the unscoped checklist.
- Alt+Shift+left/right reorders header columns. Resizers support ArrowLeft/Right, Shift acceleration, Home reset, and double-click reset. Desktop context menus focus only **after visible positioning**, so Escape works on mouse-opened menus.
- The immutable service array never changes when changing columns. Sorting/filtering acts on an isolated array, and both virtualizers use domain identity rather than row index as the React key.

## Performance model

There is exactly one TanStack Virtual instance per mounted table and one native ScrollView for each axis. Rows outside the viewport are not mounted. A table with 20,000 entries retains approximately 30–37 mounted rows at a 1600 × 900px viewport in the Chrome regression fixture. Moving a pointer across an active column drag performs O(1) work per event plus a bounded O(1) rAF mutation; the insertion index is O(number of visible columns), never O(number of rows). During resize, calculating grid tracks is O(number of columns), again independent of row count.

Services passes a stable `onContext` and `onInspect` callback to memoized row components so the parent app's unrelated process-sampler updates do not force all visible SCM rows to render again.

No independent animation loop, polling job, worker or native collector was introduced for the table refactor. Performance-related claims are architectural bounds, not a blanket 60fps guarantee across all hardware.

## Regressions

```sh
npm run build
npm test
npm run test:processes
npm run test:services
npm run test:services:stress
```

The browser suites exercise real Chromium pointer/keyboard interactions and mocked native inventory: row virtualization, aligned header and body tracks, drag and keyboard reordering, width preview/commit, cancelled gestures, persisted layouts after reload, header-gutter right click, and native SCM UI state transitions. No real processes or Windows services are terminated or reconfigured in these tests.

## Upgrade rule

New data-table pages should **reuse the shared header, row surface, column-interaction and virtualization modules** rather than copy Processes/Services pointer and TanStack logic. Variations belong in adapter functions (key, row pitch, clamp, grid layout, row renderer and domain-specific actions). Add a browser geometry/interaction regression before introducing new column controls.
