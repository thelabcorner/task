# Flight Recorder V10 — embedded graph seeking and coherent historical workbench

Implementation: 2026-10-14. Scope: frontend-only recorder UX; **no changes to the native collection, archive format, process identity, storage policy, or sampler cadence**.

## User intent and default work surface

The Flight Recorder opens in a **two-level, synchronized workspace**. Six observed series share the upper timeline (CPU time, physical memory, combined process I/O, physical disk active time, network, GPU); the familiar virtualized Processes grid occupies the lower pane. The lower pane is **default-on**, toggled directly in the recorder timeline header. No Processes tab appears in the inspector. Summary, Devices and Compare remain inspector tabs. The vertically stacked geometry is drag-resizable, keyboard-resizable and persisted.

The left Signals explorer is **default-hidden** to maximize graph and table width; the toolbar's persistent sidebar toggle opens it, and Ctrl+F opens it and focuses its search input. Its rows now follow Processes conventions: fixed 30px density, one-line names, compact time column, hairline separators, single-frame selection and clear focus. Signal timestamps can be sorted newest/oldest, category-filtered, searched, and clicked for an exact recorded frame. The Summary inspector shows the selected signal's captured measurement, classification and full observed explanation; no signal text must be guessed from a graph.

CPU, physical memory and process I/O current-frame values are in the **timeline header**, not a repeated value strip under the graphs. Pin reference is also in the header. CPU/memory/IO plot labels remain visible for measurement provenance but do not repeat their header values.

## Direct graph seeking

There is **no separate frame slider or mini-navigator**. The one Canvas graph surface is the seek and scrub surface:

- Hover: preview the nearest genuine recorded frame by snapped cursor and time label. Hover has no React state update and no native data request.
- Click or primary-pointer drag: select actual recorded process-frame identity. Native pointer capture permits continuous seeks beyond the plot boundary; the latest pointer position is committed at most once per animation frame.
- Keyboard: ArrowLeft/Right one frame, Shift+arrows ten, PageUp/PageDown thirty, Home/End first/last displayed frame. Native focus ring and slider ARIA maintain accessibility.
- Zoom: 1/3/full window controls preserve the selected frame. Click-to-seek freezes the visible window until the explicit **Live** action resumes following the native head.
- Shared ScrollView: center timeline, Signals when expanded, Inspector, nested Processes table, and comparison evidence all use the project's actual overlay-scroll implementation. Each relevant pane scrolls independently.

No SVG DOM nodes are created per measurement; there is **one** canvas and two lightweight DOM cursors. Trace data is rebuilt only on sampled frame changes, and Canvas repainted for new samples, resize or theme changes. Cursor motion uses rAF-coalesced compositor transforms. No read-layout-on-every-pointer-event. DPR capped at 2 to bound canvas backing-store memory. A ResizeObserver redraws for splitter/window changes; custom theme variable updates are observed on the root `style` attribute. Theme inks match `--chart-cpu`, `--chart-memory`, `--theme-perf-disk`, `--theme-perf-network`, `--theme-perf-gpu`; process I/O gets a separate, restrained warm tone so it cannot be mistaken for disk utilization. No gradients, blur, per-track cards, or invented animations.

## Measurement and provenance guarantees

- Plot model is O(6N), N bounded by captured frames; percent domains stay absolute 0–100 while throughput domains follow the measured maxima. Missing, negative, nonfinite, duplicate device generations, and data outside the actual time window **do not fabricate line segments**.
- Device evidence uses its own timestamp/source generation rather than inheriting each process frame's capture time. Different adapter/device/source identities cannot connect into one line. A source gap over six seconds breaks a path; isolated points have a tiny visible mark.
- Historical process figures are only the union of recorded top-eight leader sets; this is **not** a complete process roster. Unavailable fields are not filled from the live machine. PID+creationTicks identity remains authoritative.
- Monotonic plotting only applies if all frames share a recording session and ordered valid monotonic timestamps. A different session Instant epoch cannot be compared. Legacy unsorted wall-clock sources use actual timestamps and a bounded O(N) fallback seek scan, rather than an incorrect binary search.
- The source clock can differ from Windows wall time. The timeline uses observed source times; the inspector identifies provenance and time disagreement.

## Validation

- Scope-specific deterministic regression tests: `tests/flight-recorder-plot.test.mjs`, `flight-recorder-navigation.test.mjs`, `flight-recorder-unified-processes.test.mjs`.
- Shared all-project unit suite, TypeScript check, Vite production bundle and native `cargo check` are required for release. The Playwright scenario `scripts/ui-flight-recorder.mjs` was updated but is **not executed locally** under project testing policy; it requires hosted Windows GitHub Actions / installed WebView2 confirmation.
- Example bounded Node plot-construction microbenchmark for 360 synthetic frames × six tracks: p50 roughly 0.14–0.22ms and p95 roughly 0.47–0.55ms in two invocations on the current dev environment. This does **not** prove 60fps native WebView2 p95/p99 frame delivery, compositing, latency under saturation or power usage. Measure those independently before making a public performance claim.

## Follow-up performance experiments (not claimed shipped)

Profile Chromium Performance observer `longtask` intervals, RAF deltas and React Profiler commits with native ETW/Windows performance under a 20k-process workload. Compare screenshot diff for light, dark and custom themes; test 100%, 150%, 200% Windows display scaling, 300px and 1200px center widths, expired RAM samples, and archived multi-session traces. Instrument Canvas redraw and ResizeObserver call counts to verify no pointer-move state dispatch. Validate closest-device evidence and any gpu/WDDM proxy annotations against native counters.

## Signal explorer virtualization follow-up

The optional Signals explorer now mounts `RecordedSignalList` only when opened.
It uses `@tanstack/react-virtual` with 30px row height, eight overscan rows,
the same exact event IDs and `ScrollView` viewport that powers other Task
lists. Its virtualizer is inside the leaf component, not the recorder workbench,
so wheel movement does **not** force graph/Inspector rerenders. ArrowUp/Down
and Home/End first scroll the target into view and then focus the actual
mounted row. The separate column header switches newest-first/oldest-first
chronology without mutating the capture stream. Source explanations, crossing
values and timestamps remain available in the shared Summary inspector.

The dark/light and user-defined theme system changes inherited root variables
directly; Canvas observes both `data-theme` and root `style` mutations and
coalesces those into one repaint per RAF. `--theme-perf-*` shared palette
values are scoped to the recorder, rather than accidentally depending on
being nested inside the Performance workspace.
