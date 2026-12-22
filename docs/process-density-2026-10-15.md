# Processes row density: Compact / Medium / Wide

Implementation date: 2026-10-15. This is one ProcessTable component, one TanStack virtualizer, and one settings value; there are **not three implementations of the Processes tab**.

| Mode | Pitch | Origin | Purpose |
| --- | ---: | --- | --- |
| Compact | **18 px** | New | High-information desktop use; 14px boxed disclosure, 14px bitmap icons, ~10.75px process text |
| Medium | **30 px** | Former dense mode | Familiar everyday task inspection; default |
| Wide | **36 px** | Former comfortable mode | Readability and breathing space |

The Processes header exposes a shared `CompactSelect` three-way menu containing labels, exact pixel pitches and usage descriptions. Settings → General → Process row density uses the same control and state. The command palette's density action cycles Compact → Medium → Wide → Compact. Selection, sorting, context menus, tree collapse/expand, PID identity, columns, and filtering remain unchanged.

All absolute row geometry, including the TanStack virtualizer, `ProcessItem`, and `ProcessTreeIndent` SVG, uses `processRowHeight()`. Changing modes scales the existing scrollbar's top-index offset proportionally to preserve context rather than resetting the table or causing 30px/36px spacing gaps. The optional historical `ProcessTable` consumer uses the same existing boolean prop and therefore remains at its established 30px Medium equivalent.

Persistent workspace key: `processDensity: "compact" | "medium" | "wide"`, stored in the existing `task.workspace.v1` envelope; no schema bump or new separate storage location. Old `dense:true` is migrated to Medium and `dense:false` to Wide. Unknown values fail closed to the old medium preference. The legacy boolean remains in the envelope as a compatibility alias and is derived from the selected density. No process data or security state is persisted.

Only Compact changes row-specific typography and icon dimensions, via `process-density.css` scoped to `[data-process-density="compact"]`. The larger two modes preserve existing rendering. The boxed 14px disclosure remains consistent with Task's tree design contract. A physical mouse target under 24px is a compact expert mode tradeoff; grid arrow-key and Enter actions remain accessible alternatives. Do not claim touch-friendly row size.

Validation:
- `tests/process-density.test.mjs`: mapping, migration, validation, shared geometry, tree rails, selector/accessibility source checks.
- `pnpm test`, `pnpm build`, `cargo check --manifest-path src-tauri/Cargo.toml`.
- `scripts/ui-processes.mjs`: hosted UI regression checks for each height.
- `scripts/capture-process-density.mjs`: explicit screenshot capture from headless Windows Chrome. The fixture is marked **Browser preview · simulated data**, not the real host process roster. Output in `artifacts/task-processes-density-18px.jpg`.

Remaining native acceptance: manual native Windows WebView2 fidelity with real process icons and data; 125%/150% display scaling, 1366px and narrow windows, 20k process lists, long process names, tree horizontal guides, and direct performance tracing. A static browser screenshot is not evidence of 60fps/p99 scrolling under native load.
