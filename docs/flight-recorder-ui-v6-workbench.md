# Flight Recorder — workbench UX contract (V6)

Status: implemented frontend refactor, October 14, 2026. Core sampling/archive semantics remain unchanged.

## Product intent

The primary job is **investigate what happened**, not admire telemetry. A user should be able to identify a signal, select a historical moment, compare it with a reference, inspect genuine process/device measurements, and export the evidence without losing the current time selection.

Design sources: Task's established STYLE_GUIDE.md, Windows Task Manager, JetBrains tool-window model, Chrome DevTools profiling, macOS system utility restraint, and compact shadcn/zinc New York conventions. Do not import unrelated visual systems, glass effects, dashboards, gradients, oversized chart cards or an extra independent app-sidebar.

## Workbench information architecture

Three docked surfaces, instead of stacked full-page panels:

| Panel | Primary intent | Ordinary visible features | Disclosure / contextual depth |
| --- | --- | --- | --- |
| Signal Explorer (left) | Find something worth investigating | Inline search, All / CPU / Memory / I/O, 1-line incidents and source-aware times | Other 7 categories in filter menu; complete event description on hover; keyboard Up/Down/Home/End, Ctrl+F search |
| Historical Timeline (middle) | Select when and compare nearby measurements | Dense 1min/3min/full range buttons, two selectable trace groups, persistent selected timestamp, measured CPU/memory/I/O strip, Pin reference | Indexed multi-day overview only if stored chunks exist; focused process trajectory only when a process has been traced |
| Context Inspector (right) | Understand the selected moment | Summary: 6 concise key-value rows and 6 secondary metrics | Processes: independent CPU/memory/I/O leader sort; Devices: native recorded source identity and time offset; Compare: pinned reference and exact-source deltas |

Application-level actions live in the 45px command row (Live, Go to time, Refresh, Export incident, overflow actions). A 29px status ribbon shows factual mode/time/frame/signal/coverage/store statistics **without six dashboard cards**. A 26px footer gives recording/drop status and entry to deeper diagnostics/storage.

The app's existing Windows titlebar and outer Task navigation remain authoritative; do not replicate them. Dock boundaries are one-pixel hairlines. Layout uses shared CSS token variables and inherits Task's font, theme, and spacing.

## Progressive disclosure

- Archive navigation is hidden until **Go to time**. Historical viewport remains fixed after user selection; Live deliberately returns to the head.
- Recording options are available from overflow or Storage footer, not a permanent privacy-warning card. Enabling local persistence is opt-in. Disabling future disk recording does not implicitly delete saved history.
- Detailed sampling integrity, clock drift explanation, and provenance notes are available from **Diagnostics** footer. Critical collector/writer errors remain immediately visible.
- Only the active inspector tab mounts its contents, so three process tables and four device groups are not all rendered at once.
- The multi-day overview is hidden when no compressed history exists, and can be toggled even when data exists. The actual measured 3-trace timeline is the main canvas.
- Focused process trajectory appears only when the user explicitly traces a process.
- Native sensor absence remains unavailable; cross-domain correlation is proximity, not causality.

## Controls and keyboard model

- Ctrl+F / Cmd+F within the recorder focuses signal search, opens the explorer if hidden.
- Timeline SVG: Left/Right move one recorded frame, Shift+Left/Right jump ten, Home/End go to first/last in view.
- Inspector tabs: Left/Right change tab, Home/End choose first/last.
- Both desktop dock splitters: drag to resize without rerendering the live
  graph on each pointer move, or focus the separator and use Left/Right
  (Shift: 32px steps). Bounded widths persist in a versioned local preference;
  compact layouts stop displaying splitters.
- Signal rows: Up/Down/Home/End move focus between matching signals, Enter selects a recorded frame.
- Escape closes the topmost recorder disclosure (overflow/filter/time/storage/diagnostics), never stops sampling or silently discards the pinned reference.
- Live and historical inspection are distinct states; scrubbing never stops native collection.
- A removed historical selection is explicitly unavailable, never silently replaced by a newer frame.
- Focus-visible outlines use the existing zinc ring in both themes. Hover alone cannot convey meaning. Tab selected state uses ARIA semantics.

## Responsive design

The recorder is contained in Task's existing main workspace, which may be narrower than the physical window due to the application sidebar/inspector.

- Large work area (greater than 1060px): three columns, default 212px Signals /
  flexible Timeline / default 320px Inspector, both resizable.
- Medium (891–1060px): default 185px Signals / flexible Timeline / default 285px Inspector.
- Compact (661–890px): optional Signals overlay, closed automatically when crossing compact threshold; Timeline and 275px Inspector remain visible.
- Narrow (660px or less): vertically stacked Timeline/Inspector with short, independently scrollable panes; Signals opens as a bounded panel.
- All panes use min-width:0; the explorer and inspector scroll **independently**, and the overall workspace never requires horizontal scrolling. No font-size breakpoint can make the 45px header 2 rows tall.

Do not style this as Figma's canvas UI: borrow Figma's **contextual actions and clear selection**, not a drawing-app tool rail.

## Performance invariants

- No new native CPU/GPU/sensor sampling thread.
- No additional device IPC caused merely by opening an inspector tab.
- Native history remains bounded and sequence-aware; the archive continues only if explicitly enabled.
- Collapsed panels do not mount their expensive child lists or trajectories.
- Chart design is still a single lightweight SVG built from observed frames, not one Canvas per metric.
- Do not animate live row positions while investigating an incident.
- Preserve no-local-browser-testing preference: verify with `pnpm build`, `pnpm test`, and native checks; update the hosted UI scenario for later CI, but do not run a local browser suite or claim a screenshot was visually validated.

## Future UX iterations (not implemented here)

- Command-palette actions for Jump to time, Find process, Pin frame, Export incident, and Toggle evidence.
- Sub-100ms indexed archive seeking and timeline overview buckets across 7–30 days, measured on real production traces.
- Durable user-named cases and annotations, searchable across application restarts.
- Virtualized >1000-signal event explorer, if archive event index later grows beyond the existing 150-signal cap.
- Source-specific timeline rows and multi-metric comparison overlays backed by real native observations.

## Source locations

- `src/components/flight-recorder-workspace.tsx`: workbench composition, live/history selection, menus, keyboard routing.
- `src/flight-recorder-workbench.css`: density, continuous dock geometry and responsive layout.
- `src/flight-recorder.css`: base graphs/instrument colors and existing inner pane metrics.
- `src/components/flight-archive-overview.tsx`: measured indexed min/max archive trace.
- `src/components/flight-recorder-comparison.tsx`: source-exact before/after semantics.
- `scripts/ui-flight-recorder.mjs`: browser E2E (hosted CI only under user preference).

## V9 — unified historical views and persistent timeline (2026-10-14)

The historical inspector is **not** a separate UI design system. Processes reuse `ProcessTable`,
the shared header/row, column resize, grid semantics, virtualization and nested `ScrollView`;
device observations reuse `PerformanceResourceItem`. Both are explicitly historical, and
the recorder is the authoritative source of the historical data.

**Crucial invariant:** Choosing the **Processes** inspector tab never replaces the recording
timeline. The center workbench is a vertical split: six synchronized CPU/memory/I/O/disk/
network/GPU traces and the real measured-frame navigator above; the sortable historical
Processes grid below. An independently scrolling, keyboard-operable horizontal divider
is dragged without a React rerender on each pointer movement. The split ratio is persisted
under `task.recorder.stack-ratio.v1`. The upper timeline is re-scrolled to its top when
entering Processes mode; on captured-frame change the table updates in place. Process
tracing must not dismiss the Processes view.

**Data fidelity:** One frame contains only top-eight leaders per recorded ranking—not the
complete process roster. Merge the observed sets using PID + actual NT creationTicks
(or legacy startedAt when exact ticks are not recorded). Never borrow currently live
process metrics or invent a read/write split: only name, PID, CPU, recorded working set and
aggregate process I/O are shown. Missing memory remains `—`. The historical process
grid uses its own `task.recorder.columns.v1` widths, not the live Processes preferences.
A verified exact-identity match is mandatory to navigate to a current running process.
Independent device samples keep their native source, timestamp, source generation and
bounded nearest-observation offset. Moving to a current resource does not rewrite history.

**Validated:** TypeScript no-emit, production frontend build, Rust `cargo check`,
and Node tests (258 passing including six recorder-presenter/layout regression tests).
A native-window visual inspection is still needed; automated source tests do not establish
pixel-perfect usability across every WebView2 resolution and DPI.
