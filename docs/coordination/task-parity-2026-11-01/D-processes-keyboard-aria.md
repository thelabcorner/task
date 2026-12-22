# D — single Processes grid keyboard/ARIA parity slice

**Date:** November 1, 2026 (America/Chicago). **Checkout:** `C:\Users\slooshied\WebstormProjects\task`.
**Swarm:** `swr_k_cae9e9d75c363be3cad358a2e583c575c04e3734` (later D). **Status:** source + browser-preview GREEN; native installed GUI/release still RED.

## 1. Goal and invariants

Goal: make the existing **one** Processes workspace behave like a native Windows list for keyboard and assistive-technology users, without a second process model.

Invariants preserved:

- No Details route/tab; `src/app.tsx` has no `view === "details"`, `navigate("details")`, `DetailsWorkspace`, or `useDetailsMonitor(`.
- Exactly one `<ProcessTable>` and one `<ProcessInspectorTabs>` render in `src/app.tsx`.
- No new sampler, IPC field, sparse-delta change, route, column id, or preference key.
- Process identity remains PID + exact FILETIME (`processKey`); selection, tree mode, multi-select, and virtualization are unchanged.
- `src/app.tsx` and `src-tauri/src/lib.rs` were not edited by D.
- Other lanes' UI files were not edited. `src/components/process-inspector-tabs.tsx` is externally owned (earlier-swarm F); D stopped touching it after observing live cross-swarm writes.

## 2. Observed baseline (before)

Read at 03:00–03:03 local:

- `src/components/process-table.tsx` already had `role="grid"`/`"treegrid"`, `aria-rowcount`, `aria-colcount`, `aria-activedescendant`, `aria-selected`, `aria-expanded`, Ctrl+A, Enter-to-inspect, Shift+F10/ContextMenu, arrows, and Home/End.
- Missing: **PageUp/PageDown** movement; explicit **`aria-colindex`** for virtualized header cells and data cells; a polite **selection position announcement** that survives a selected row being virtualized out of the DOM.
- `src/components/table-column-header.tsx` already had `aria-sort` and a focusable `role="separator"` resizer with `aria-valuemin/max/now`.
- `src/components/process-column-picker.tsx` opened on click/Enter/Space but not on the standard menu-button **ArrowDown**.
- `src/components/process-inspector-tabs.tsx` already had roving `tabIndex` and Left/Right/Home/End; D added only `aria-orientation="horizontal"` and then stopped editing that externally owned file.

RED proof: `node scripts/ui-processes-a11y.mjs` failed first at
`Column headers must expose explicit aria-colindex values` (actual `[null,null,null,null]`). PageUp/PageDown and the live announcement were also absent by source inspection.

## 3. Alternatives considered

| Option | Verdict |
|---|---|
| Keep arrow-only navigation | Rejected: PageUp/PageDown is standard native list behavior and no existing test covered it. |
| Add focusable rows or a second roving-tabindex row model | Rejected: duplicates the virtualizer's focus state, adds a focusable node per virtual row, and can fight live re-sorting. |
| Extend the existing single grid handler + ARIA metadata | **Chosen:** smallest change; one row model, one selection source, no new sampler/route. |

## 4. Implemented

### Keyboard page movement

`src/components/process-table.tsx:521` adds `PageDown`/`PageUp` to the existing key set. `:536-540` computes page size from the **actual viewport height and row pitch** (`floor(clientHeight / rowPitch) - 1`, minimum 1), moves one page, clamps at both ends, and reuses `virtual.scrollToIndex(next, {align:"auto"})`. No hard-coded row count. Existing Ctrl+A, Enter, Shift+F10/ContextMenu, arrows, Home/End, tree collapse/expand, Ctrl/Shift selection semantics are untouched.

### Explicit column position

- `src/components/process-table.tsx:189` passes `colIndex={columnIndex + 1}` to the shared header.
- `src/components/table-column-header.tsx:11,16,25` accepts optional `colIndex?: number` and sets `aria-colindex={colIndex}` on the existing `role="columnheader"`. Services omits it, so Services DOM/behavior is unchanged (E agreed to the additive prop).
- Every virtualized `role="gridcell"` gets `aria-colindex={columnIndex + 1}` (29 cells, e.g. `process-table.tsx:263-358`).

### Selection announcement

`src/components/process-table.tsx:568-576` derives `selectedOutlineIndex` from `selectedKey` and the same flattened outline, not from the rendered virtual window. The live text is:

`Row N of TOTAL: name, PID n` plus `; N processes selected` when multi-selected.

`:653-654` renders a visually hidden `role="status" aria-live="polite" aria-atomic="true"` element with `data-process-announcement`. It updates once per selection/live roster change, not per sampler tick. It does not claim the selected row is authenticated or still running.

### Column menu keyboard

`src/components/process-column-picker.tsx:89-99` adds ArrowDown on the `aria-haspopup="menu"` trigger: it opens the existing `DesktopContextMenu` at the trigger rect. The shared menu already focuses its first item and restores the invoking trigger on Escape; no menu component change was needed.

### Inspector tab orientation

`src/components/process-inspector-tabs.tsx:130` adds `aria-orientation="horizontal"` to the existing `role="tablist"`. D made **no other edit** to this externally owned file and will not edit it again.

## 5. Verification (observed, exact commands)

| Command | Result |
|---|---|
| `node scripts/ui-processes-a11y.mjs` | **PASS.** 240-row simulated-native preview, 4 columns, pageRows 24. ArrowDown selects row 1 (ARIA rowindex 2); PageDown moves 24 rows; PageUp returns; Ctrl+End selects the last row (241) and PageDown clamps; Ctrl+Home + PageUp clamps; aria-colindex 1..4 on every header/cell; announcement says `Row 2 of 240`; ArrowDown on Columns opens and focuses the first menuitem; Escape restores focus; inspector ArrowRight selects Threads. 0 page errors. |
| `node scripts/ui-processes.mjs` | **PASS.** Existing advanced columns, reset, density, header context menus, resize, drag reorder, keyboard reorder, persistence, 20,000-row virtualized fixture, 12 columns. |
| `node scripts/ui-process-multiselect.mjs` | **PASS.** Ctrl/Shift/Ctrl+Shift, context preservation, Ctrl+A, clear, Escape, filter pruning. |
| `node scripts/ui-process-tree-context.mjs` | **PASS on retry.** First run timed out hovering the Process tree submenu; immediate rerun passed with tree context, collapse/expand, visible selection, copy, native protections. Reported as a flaky browser run, not a code pass. |
| `node --test tests/process-workspace-a11y.test.mjs tests/process-columns.test.mjs tests/process-inspector-layout.test.mjs tests/ux-layout.test.mjs` | **19 passed, 0 failed.** |
| `node --test tests/*.test.mjs` | **518 passed, 0 failed, 3 intentionally skipped (521 total).** Includes updated `tests/process-columns.test.mjs` source assertion for the new map signature. |
| `pnpm exec tsc --noEmit` | **PASS** (clean). |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib task_launch --quiet` | **8 passed, 0 failed** (independent E-lane review only; not my code). |

### Negative / boundary cases covered

- PageDown at the last row and PageUp at the first row clamp; no wrap or selection clear.
- Page movement keeps focus on the grid and keeps the selected row rendered.
- Column-menu Escape restores the trigger (waits for the rAF focus restoration; a fixed-delay check was flaky).
- Selection does not carry between process identities.
- The announcement uses logical process row 1 for the first data row, not the ARIA header row index.
- No Details element/route exists; exactly one Processes table and one inspector instance.

## 6. Honest classification and limits

- **Browser preview only.** `scripts/ui-processes-a11y.mjs` runs the simulated-native Vite preview with Chromium; it is **not** installed WebView2, **not** the native Rust/Tauri runtime, and **not** Microsoft Task Manager GUI parity.
- Native WebView2 UIA was **not** rerun because the running `Task.exe` predates these source edits; a native UIA pass would need a rebuilt and relaunched binary (F-owned). The existing opt-in `tests/native-webview2-uia.test.mjs` was skipped as designed.
- Screen-reader output was not captured with NVDA/Narrator; the proof is DOM/ARIA contract plus keyboard behavior.
- Windows high-contrast, 200% DPI, and multi-monitor were not re-verified in this slice.
- Performance: page calculation is O(1) per keypress; `aria-colindex` adds no nodes; the live region is one hidden element. No benchmark was needed for this UI-only change. The 20,000-row test still renders fewer than 80 DOM rows.
- Release gate remains **RED**: unsigned installer, no installed native WebView2/upgrade/uninstall acceptance, no IFEO recovery, no Taskmgr GUI comparison.

## 7. Cross-swarm collision and handoff

- A second real six-peer swarm owns the **same checkout**. `CROSS-SWARM-ARBITRATION.md` assigns `src/components/process-inspector-tabs.tsx` to earlier-swarm F. D observed live external writes (CpuSets at 03:05, WaitChain at 03:07, inspector tabs changed at 03:15:59 and 03:23:02). D **stopped editing** that file after 03:15 and preserves the external content.
- D briefly mounted a candidate composite Efficiency Mode section from `process-eco-qos-fields.tsx`; earlier F removed the mount because earlier A owns `process-efficiency-mode-fields.tsx` and its three-command authority. D accepted the removal, restored only its leftover fragment wrapper, deleted its now-conflicting alternative lib/test/script, and left earlier A's component untouched. D does **not** claim a second composite Efficiency authority.
- `src/components/process-eco-qos-fields.tsx` is functionally back to the pre-slice shape; no Efficiency mount remains.
- Handoff: earlier F / later F should review the diff to `process-table.tsx`, `table-column-header.tsx`, `process-column-picker.tsx`, `tests/process-columns.test.mjs`, `tests/process-workspace-a11y.test.mjs`, `scripts/ui-processes-a11y.mjs`. The Services consumer of `table-column-header.tsx` omits `colIndex`, so its DOM is unchanged.
- Next highest-value action: rerun `node scripts/ui-processes-a11y.mjs` and the native UIA opt-in test after a rebuilt/relaunched WebView2 binary, then record a real screen-reader/high-contrast pass.

## 8. Files

- `src/components/process-table.tsx` (PageUp/PageDown, aria-colindex, polite selection status)
- `src/components/table-column-header.tsx` (optional `colIndex` -> `aria-colindex`)
- `src/components/process-column-picker.tsx` (ArrowDown menu-button behavior)
- `src/components/process-inspector-tabs.tsx` (only `aria-orientation="horizontal"`; externally owned file)
- `tests/process-columns.test.mjs` (source assertion updated for the indexed map)
- `tests/process-workspace-a11y.test.mjs` (new source/ARIA/keyboard contract tests)
- `scripts/ui-processes-a11y.mjs` (new bounded browser keyboard proof)
