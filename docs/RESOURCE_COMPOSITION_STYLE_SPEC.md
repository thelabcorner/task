# TASK Resource Composition — Style and Interaction Specification

> Status: **Proposed, normative for Resource Composition when implemented** · 2026-12-01  
> Companion: [Resource Composition Implementation Plan](RESOURCE_COMPOSITION_PLAN.md)  
> **Precedence:** repository [STYLE_GUIDE.md](../STYLE_GUIDE.md), then existing TASK Performance component patterns, then this feature specification. This document does not replace TASK's visual identity.  
> Target: native Windows/Tauri WebView2; React 19; existing Canvas 2D Performance chart and shared shadcn-zinc/Lucide controls.

## 1. Product and experience

**Promise:** "See what's using your system, follow it through time, and identify what changed."

An expert-only capability within a familiar Task Manager surface. Most users start in Total mode; Composition makes the breakdown discoverable with a single compact control. The user never needs to learn a new analytics application, open a modal wizard, understand PID identity, or manually launch a tracing tool to perform CPU/memory investigations.

### Design principles (ordered)

1. **Truth before beauty.** The graph communicates measurement semantics, coverage and uncertainty. No imaginary interpolation, inflated peaks, misleading percentages or hidden residuals.
2. **Familiar before advanced.** Preserve the current Performance resource rail, measured chart, header, KPI strip and resource-specific detail panels.
3. **Direct manipulation.** Hover to inspect, click to select, drag to select time, zoom around a meaningful anchor, recover to Live in one action.
4. **Stable identities.** Colors, labels, process identity and selected layers do not jump under the pointer during sampling.
5. **Dense and quiet.** Windows Task Manager familiarity + Process Explorer depth + JetBrains workspace density + restrained New York/zinc.
6. **Fast enough to disappear.** No React rerender of whole Performance tree for pointer motion, no perpetual visual animation, no compositing embellishments.
7. **Forgiving navigation.** Escape cancels transient gestures; hidden history is not discarded; no irreversible actions from the graph.
8. **Consistent across resources.** CPU, Memory, Disk and Ethernet share common presentation/navigation grammar, but each retains its honest metric units and capabilities.

## 2. Canonical TASK visuals (do not transplant PresGen tokens)

Existing authority:

- `STYLE_GUIDE.md`: 4px rhythm; 28/30/36px control and row vocabulary; Inter Variable/Segoe fallback; light/dark support; 8/6/4px radii hierarchy; no glass, gradients or hero cards.
- `src/styles.css`: shared `--background`, `--foreground`, `--card`, `--popover`, `--inset`, `--border`, `--radius`, `--ring`, `--muted-foreground`.
- `src/desktop.css`: final desktop theme overrides and `--task-accent`, `--row-hover`, `--row-selected`, `--chart-cpu`, `--chart-memory`, `--chart-cpu-fill`, `--chart-memory-fill`. Two theme definitions exist; always inspect effective cascading values.
- `src/performance.css`: plot `--performance-plot-height: clamp(176px, 37vh, 396px)`; resource heading 22px/600; current reading ~29px/590 tabular; graph label 11px; KPI labels 11px; 28px icon buttons; chart Canvas and plot border.
- `src/components/performance-chrome.tsx`: `PerformanceHeading` and `PerformanceGraphActions`; existing 60s/90s segments, grid and pause controls.
- `src/components/performance-chart.tsx`: context menu, data tooltip, measured-axis source labeling and keyboard focus.
- `src/components/compact-select.tsx` and `src/components/context-menu.tsx`: shared select/menu conventions.

The supplied Premium UI / Premium UX / User Research guidance informs precision, restraint, predictable states and evidence-first decisions. It does **not** supersede TASK's existing control heights, colors, or CSS variables. Specifically, do not introduce 24px PresGen inspector controls into a 28px TASK Performance toolbar merely for cross-product aesthetic conformity.

### Visual prohibitions

No glassmorphism, translucent chrome, backdrop blur, glowing ribbons, gradients, decorative shadows, neon palettes, oversized rounded cards, chart-in-chart nesting, giant pills, marketing headers, ornamental icons, emoji, forced rainbow process icons, material-style splash effects, or heavy SVG DOM trees.

Chart-area fills are permitted because they encode data. They must not be treated as decorative gradients. Do not add new card shells around KPI strip, legend, or contributor table.

## 3. Information hierarchy and layout

### 3.1 Existing shell remains

- 46px left app sidebar, 47px top command bar, 27px bottom status bar and existing Performance resource rail.
- Keep search/category controls, resource title/subtitle, existing chart region, KPI strip, taxonomy/device details and normal vertical page scrolling.
- Composition expands the existing chart's **information below and immediately around it**, not the whole app shell.
- Do not introduce a new top-level nav item or duplicate hardware toolbar.
- No new resource rail redesign as a prerequisite.

### 3.2 Canonical composition anatomy

```text
Performance · Physical memory                       Sampling  [Refresh]
Search resources        [All resources]                     N resources
-------------------------------------------------------------------------
Memory                                               46.0%
Physical memory utilization · Windows native sampler

[Total | Composition | Relative] [Group: Applications v]  [60s 90s] [Grid] [More]
Measured physical memory              Coverage: 60 measured samples  [Live]

  100% |       [stacked process area, axes, baseline, selection]
       |
    0% +---------------------------------------------------------
          -60s                                            Now

[Contributors] [Search] [Sort: Average v] [Pin controls]
[swatch] Application / Process        Current       Peak      Change
  > Arc                             18.4 GiB   19.1 GiB    +0.4 GiB
  v OpenFork                         17.2 GiB   18.1 GiB    +9.1 GiB
       runtime / sidecars            11.8 GiB   12.4 GiB    +7.8 GiB
  > WSL                               8.9 GiB    9.3 GiB    -0.4 GiB
  Other processes ...
  System/shared/unattributed ...

Current   Minimum    Maximum    Average    Samples
[Existing taxonomy and platform details continue below]
```

This is structural guidance; the precise group row names and numbers above are **illustrative**, not real system evidence.

### 3.3 Region rules

| Region | Required visual treatment |
| --- | --- |
| Resource title | Existing `PerformanceHeading`, measured source and current statistic |
| Mode control | One compact 3-option segmented group, not tabs consuming a new full row |
| Metric/source | Existing CPU Time/Utility and Disk/Network controls remain distinct; no mixed-measurement enum |
| Group-by | Existing CompactSelect / TASK menu patterns; only shown for supported Composition |
| Time controls | Existing 60s/90s control, plus compact range/zoom controls only when history actually exists |
| Graph | Existing plot dimensions unless fit genuinely requires more; no new nested card |
| Mini overview | Only when nontrivial history beyond selected window exists; 28-40px strip, collapsible/optional |
| Contributor explorer | Flat dense table/list below plot, aligned columns, sticky header only if measured need |
| KPI strip | Retain existing component; do not insert duplicate statistic cards |
| Process drill-down | Existing process inspector / Flight Recorder with linked timestamp |

At narrow widths: let mode controls wrap within existing toolbar, prioritize current metric + visualization + Return to Live, move advanced sorting/pinning/range into shared menu. Never horizontally overflow the Performance detail pane. The title, current reading, axis and graph must remain visible. Do not hide primary actions exclusively behind hover.

## 4. Visual dimensions, rhythm and typography

| Element | Contract |
| --- | --- |
| Main workspace spacing | Existing 4px base rhythm; use 4/8/12/16 multiples only as appropriate |
| Resource heading | Existing 22px / 600 (not a second heading hierarchy) |
| Current reading | Existing ~29px / 590 tabular; no decorative numeric animation |
| Chart subtitle / labels | Existing 10-11px muted, normal sentence case |
| Segmented / icon controls | Match existing Performance ~28px control geometry; radius `--performance-radius-control` |
| Outer plot boundary | `--radius` (8px) and existing 1px border |
| Compact control radius | `calc(var(--radius) - 4px)` (4px) where current component expects it |
| Row / segmented shell radius | `calc(var(--radius) - 2px)` (6px) |
| Legend row | Compact table rhythm aligned to existing TASK density; no giant cards |
| Process name | Inter Variable 11-12px; one line with ellipsis + full tooltip |
| Numeric columns | Tabular numbers; right aligned; units consistently formatted |
| Graph tooltip | Match `.performance-plot-tooltip`: solid `--popover`, 1px border, compact padding, not glass |
| Chart icon | Lucide 12-14px with matching current stroke/size |
| Focus ring | Visible `--ring` outline; no ambiguous color-only focus |

All labels are sentence case. Use plain descriptions ("Other processes", "Unattributed", "No measured samples") rather than internal jargon ("unresolved attributable source set"). Avoid all-caps wide-tracking micro-labels. Min/max/current and values must never jitter sideways with each new sample.

## 5. Color and layer semantics

### 5.1 Token strategy

- **Do not hardcode per-process hex colors in JSX.** Introduce a scoped semantic palette via CSS variables in both desktop light/dark themes, e.g. `--composition-series-1` through `--composition-series-12`; name tokens after meaning, not arbitrary style fashions.
- Use restrained, perceptually distinguishable process-layer colors. Unlike ordinary UI icons, chart layer color conveys category identity.
- Existing `--chart-cpu` and `--chart-memory` remain canonical aggregate/reference colors. Do not override existing Total graph styling.
- Reserve neutral tones for Other processes, System/shared and Unattributed; do not assign them ordinary rotating process colors.
- Selected process: brightened border or crisp outline + independently accessible contributor row state. Other layers may recede, but retain enough silhouette for context.
- Pinned process: visible persistent icon/state in table; does not need a second accent color.
- Unavailable/partial data: quality-specific pattern or text, not just a red/green color.
- Light and dark palettes may use different perceptual lightness, but their ordered perceptual hue slots must match the identity allocator in both themes.
- No random color assignment at each sampling tick. Generate deterministic series color from stable process/application identity and palette assignment; collision handling/neighbor contrast matter. For newly visible layers, prefer a free slot with strong hue separation from adjacent layers while preserving colors for identities that remain visible.
- Keep perceptual lightness and chroma consistent within each theme; use a brighter light palette without relying on transparency to make fills appear pastel. Retain neutral tokens for non-process series.
- Paint adjacent areas opaquely and cover shared Canvas antialias edges with up to one backing-store pixel of overlap from the upper neighboring band. This raster-only seam cover must not change measured boundaries, hit-testing, tooltips or exports. If selection dims other contributors, do so in a second pass toward the plot surface while preserving the opaque base stack.
- Draw thin, restrained boundaries only where they improve neighboring-layer legibility; line contrast must not multiply perceived quantities.

### 5.2 Color assignment and stability

Color mapping is scoped to stable contributor identity and retained while that contributor is in a history window, even if its rank changes. On automatic promotion/demotion, preserve colors of still-visible layers. Group color should remain consistent between CPU, memory and disk/network views when grouping identity is comparable. Process and application group shades may be related, but cannot be indistinguishable.

### 5.3 Areas and accounting residuals

The top edge of a reconciled absolute stack matches a compatible measured total. If process sums are not reconcilable, present a contributor-only stack and a separately labeled total reference; do not invent a "system" layer to force agreement.

- **Other processes**: known but individually unshown processes, quiet neutral.
- **System/shared**: only when measured and semantically compatible, separate neutral.
- **Unattributed**: compatible measured usage not assigned, distinct gray/hatched treatment or key.
- **Mismatch/partial**: explicit annotation and source explanation; no negative area.
- **Free/available memory** is **not consumption**. If shown against installed capacity, it is a neutral capacity background rather than an attributed process layer.

## 6. Graph modes and scales

### 6.1 Total (default)

Unchanged existing measured line/filled graph and native source notes. Current axis, 60s/90s, grid, pause and native contextual actions must continue to work. Not all resource types get Composition until their native attribution capability is verified.

### 6.2 Composition (absolute)

Process layers stacked against a stable zero baseline; Y-axis has native units:

- CPU Time: percentage of whole-system logical capacity, with compatible source semantics. Do not use machine PDH Utility as a per-process denominator.
- Memory: GiB used or % of installed physical memory, clearly indicated. Show process private resident contribution plus honest coverage; do not sum total working sets as unique RAM.
- Disk: read/write MiB/s on the **selected physical device** when verified. Disk busy-time % stays aggregate until valid allocation exists.
- Network: receive/send MiB/s on selected adapter only if event correlation is verified; if source is system-wide, say **System-wide process traffic**, never "Ethernet N".
- Directional metrics can use separate controls or an optional mirrored layout. A mirrored network plot has a visible zero centerline and different up/down labels; never place unsigned traffic below zero without explanatory axis.

Default Y-scale should minimize distracting autoscale shifts; optional auto-fit is appropriate for throughput. Do not force memory private-resident sums to occupy 100% of measured used RAM.

### 6.3 Relative Composition

Every time bucket is normalized to an explicitly stated denominator. Preferred default: **share of attributed contributor usage** for CPU/IO and **share of displayed private-resident process usage** for memory, unless a fully reconciled system denominator is available. Surface the denominator next to the mode label or via adjacent precision tooltip. At zero usage, show an empty/undefined composition, not 0/0 percentages.

This mode describes ownership composition, *not* overall system saturation. Keep the original total as a quiet companion reference when helpful, but never imply a 100%-high composition means the CPU or RAM is fully used.

### 6.4 Change / compare (follow-on)

Reference timestamp A and selected timestamp B; for memory show endpoint Δ GiB. CPU, disk and network use measured time-weighted/cumulative consumption where relevant, not just two rate snapshots. Distinguish **largest current consumer** from **largest grower**. Comparison can be a mode or an interval inspector, but it must not displace Total/Composition discoverability.

### 6.5 Visual fidelity rules

- Prefer polyline/step semantics based on actual sampled metric; no decorative spline smoothing.
- Actual timestamps determine X positions, including irregular sampling after minimize/resume.
- Missing measurement breaks/annotates plot; reduced-cadence interval visually marked as unmeasured or partially observed.
- Independent per-process maxima must never be added as one peak.
- Canvas may batch consecutive measured samples into **one closed path per gap-free run and per layer**, provided all series share the same original timestamps and process stack order. The path follows each measured upper boundary forward and lower boundary backward; do not resample, spline, average over a gap or bridge missing provenance merely to reduce draw calls. Break every layer on nonmonotonic/invalid timestamps and sampling discontinuities. **A single unready process CPU baseline must break only that process's polygon, not conceal otherwise measured CPU from the rest of the roster**; show the affected unmeasured wedge and genuinely partial unassigned residual with a restrained neutral hatch and explain partial coverage in the tooltip. Never hatch a known peer's measured band. Missing native generations remain true background gaps: no hatch or fill may bridge them. Relative view excludes unassigned system residual from the 100% denominator and leaves zero-attribution intervals undefined.
- The separately measured system-wide CPU total, the sum of ready process CPU, and unassigned CPU must all be compared at the **same native observation timestamp**. An independently polled CPU tile at a different timestamp is not automatically a contradiction. The contributor table must distinguish **Current** from **Peak (history)**, with the peak timestamp when available. Label the residual **Unassigned CPU (not System process)**; it includes unmeasured baselines, source/timing limitations and resource consumption not attributable to a ready process, and must never be presented as the Windows System process (PID 4).
- **Never paint System Idle (PID 0) as busy CPU or private resident process usage.** Its NT process kernel counter represents idle time, which may be numerically high precisely when total busy CPU is low. Native projection must exclude PID 0; the IPC merge must defensively suppress it in older native packets (where its creation token may be the special value `"0"`). Do NOT suppress the actual System PID 4. Any 73%-idle / 20%-busy observation must remain 20% total with idle excluded and the residual based on correctly measured non-idle processes.
- A native sequence discontinuity breaks both the stacked area and the total reference even when its wall-clock interval is shorter than the normal gap threshold. This includes omitted incompatible CPU-source frames and recorder backpressure losses. A missing selected-layer CPU observation exports as an empty field, not numerical zero, and a zero-height/unmeasured layer is not a selectable chart area.
- The shared Processes roster, parent-tree totals, CPU composition, and Flight Recorder busy-process leaders must consistently exclude PID 0. Preserve the raw native enumeration for diagnostics. For older native hosts, decode the complete sparse-delta wire roster before filtering the visible copy; never remove PID 0 from the protocol baseline or rewrite historical archive evidence. A legacy filtered top-K view explicitly indicates incomplete leader coverage.
- At low zoom, use aligned LOD from a common bucket; preserve meaningful spikes without inventing simultaneous peaks.
- At high zoom, discrete native measurements remain visually discrete; zooming does not increase sampling resolution.
- Tooltip shows observed time, source, unit, coverage and whether time is sampled/gapped.

## 7. Contributor explorer

### 7.1 Table anatomy

Dense source-list / table directly below graph:

`[swatch] [disclosure] [icon] Name ... [Current] [Average/Peak] [Change] [Pin] [More]`

- Flat rows with subtle hover and selected treatment (`--row-hover`/`--row-selected`). No card per process.
- Right aligned numeric columns; display binary GiB/MiB units for divided-by-1024 metrics per `STYLE_GUIDE.md`.
- Visible process name, and PID/start identity available on hover/inspection; no confusing same-name collapse.
- Grouped applications disclosure shows actual membership only when verified.
- When >100 list rows, use existing TanStack virtual techniques; pin the currently interacting/focused row in the mounted set.
- Sort changes should be explicit or applied on viewport settlement; do not jerk rows away every native tick.

### 7.2 Selection vocabulary

| State | Graph | Contributor row |
| --- | --- | --- |
| Rest | All layers legible | Standard text/swatch |
| Hover | Hairline boundary and nearest-sample crosshair | Subtle matching hover state |
| Selected | Stronger outline; other layers subdued but visible | Persistent selected tint + text priority |
| Multi-selected | Separate outlines and total selection aggregate | Persistent selected marks |
| Pinned | Normal until selected; guaranteed individual layer visibility | Visible pinned icon, including no-hover |
| Isolated | Selected layer vs neutral rest-of-system context | Isolation indicator + one-action clear |
| Hidden | Known contribution retained in Other/rest context; graph label explains | Eye-off or muted visibility icon |
| Exited | Historical trace remains; no pretend live presence | "Exited" metadata in inspector |
| Missing/partial | Gap/quality indication, no false zero | Source status / dash, not 0 |
| Unattributed | Neutral distinct treatment | Non-process row, no Process action |

Selection, pinning, visibility and analysis exclusion are **different state dimensions**. Do not overload an eye icon to mean "remove from accounting." Hiding the category never makes total measured usage disappear.

### 7.3 Contributor grouping and ranking

Group by **Process** (a verified exact native generation ID when creation FILETIME is known; otherwise a clearly labeled *single-observation unverified* identity), **Reported name** (native first-observed name, case-insensitive matching only), or **Parent trees** (only parent PID joins whose *two* exact native process generations are present in that snapshot and whose creation FILETIMEs prove strict age ordering). A process with missing/malformed creation time **must not** share the same history ID across samples on PID alone: show `identity unverified`, do not imply an observed lifetime or enable exact-process actions. Name and Parent trees are separate capabilities: neither proves one executable-file identity, Windows Application, window ownership, package or actual creator. The Windows Application choice remains visibly disabled until the recorder attaches capture-time exact membership evidence. Never promote §application-membership-evidence.ts§ candidate partitions into certified Apps totals. Rank by Average, Peak, Current, Growth and Cumulative only where meaningful for the metric.

Default to time-weighted average over visible interval, with transient peak preservation. Apply stable ordering and promotion hysteresis. Grouping changes should preserve timestamp and compatible selection. Unavailable grouping options must explain why instead of silently falling back to guessed associations.

For Reported name, use a compact group selector in the existing contributor toolbar. Sum native process values **within each observed frame first**, rather than adding independent per-process peaks; keep source timestamps, the system total, Other and the unassigned residual unchanged. Preserve partial CPU readiness (missing baselines are neither a zero nor a fabricated complete group). Unknown/unavailable names remain separate by native history identity. A group disclosure enumerates only identities present at the latest visible measured frame (no guessed historical survivors); exact process inspect requires a creation FILETIME. Groups can be selected/pinned without ever offering a direct destructive or single-process action. The CSV must explicitly name the grouping scope. Do not exceed the existing compact table height; bound disclosure rows and keep extended membership reachable through Process mode.

For Parent trees, each frame is its own source-of-truth roster. A reported parent PID is matched to a unique process in the SAME frame and accepted only with separately validated exact creation FILETIME earlier than the child; missing/invalid/ambiguous/recycled parents split the child into a different group. Never extend historical lineage when an ancestor disappears or treat reported parent as proven creator (Windows explicitly permits parent designation during CreateProcess). Expose the last visible roster's matched and unmatched parent-link counts in the existing provenance line. An aggregate root has a string group ID, never a real process PID; only exact individual members may be opened in Flight Recorder, and missing/invalid birth tokens disable Inspect. Preserve sampled CPU readiness, system-total reference and Other/residual unchanged. Cache identical-roster topology only with exact source ID order, unchanged process metadata, monotonic capture-clock validity and all exact birth boundaries already satisfied. A cold invalidated history query must recompute, never show stale ancestry.

## 8. Time navigation and gestures

### 8.1 Scroll/gesture grammar

| Input | Behavior |
| --- | --- |
| Pointer hover | Crosshair, nearest actual sample, accurate tooltip; no full chart rerender |
| Click colored layer | Select contributor identity |
| Ctrl+click contributor | Toggle additive selection |
| Double click | Open current/historical process inspection; exact identity check |
| Ordinary left drag on plot | Select a time interval (not pan by default) |
| Space + left drag or middle drag | Pan visible history |
| Ctrl + wheel on plot | Temporal zoom anchored at cursor; only when chart can handle it |
| Wheel without modifier | Normal Performance page vertical scroll |
| Shift + wheel | Horizontal movement through time where available; never trap parent scroll at bounds |
| Keyboard + / - | Zoom in/out around keyboard focus/current selection |
| Left / Right arrows | Step nearest actual observation, not imaginary tick |
| Home | Fit available bounded history |
| End | Return to Live |
| Escape | Cancel active gesture/selection/popover, respecting topmost-layer hierarchy |
| Context menu / Shift+F10 | TASK shared menu at plot/selected contributor |

If ZoomPort is adopted, map its horizontal world axis to time and keep chart Y scaling independent. No uniform zoom of raster/canvas content that enlarges vertical quantities. Gesture disambiguation: dragging threshold 5 CSS px as initial candidate; apply correct high-DPI coordinate transforms and pointer capture release. Test nested Performance `ScrollView` and browser wheel defaults.

### 8.2 History state

- **Live:** viewport follows new samples; measured sampling status visible.
- **Historical:** viewport detached; native collection continues. Show **Return to live** near graph rather than only inside menu.
- **Interval selected:** selected range and summary visible; not a separate modal.
- **Following with pause preference:** existing "Pause history" must be behaviorally reconciled; no second ambiguous pause button.
- **Recording unavailable/stale:** preserve last valid view with explicit age and coverage; do not imply stale means live.
- **Expired selection:** indicate portion no longer retained, offer nearest retained range and/or Flight Recorder archive when present.

On resource switch: keep selected time/range when compatible; restore per-resource metric preference and valid view. On window resize: preserve temporal center or live edge. On tab leave: dispose the render surface/RAF while native history continues within policy. Return from Flight Recorder must be context-preserving.

### 8.3 Tooltip specification

Compact solid popover near cursor, clamped to visible plot and dismissible on scroll:

`11:41:23.000 · Measured
OpenFork                         11.8 GiB
Other processes                  14.2 GiB
System used                      58.8 GiB
Source: Windows native sampler · 900 ms interval`

Example values illustrative. If crosshair lands inside an unmeasured interval, show **No observation between HH:MM:SS and HH:MM:SS** and avoid projecting the nearest sample value to that timestamp. For partial ETW attribution, label measured system total and attributable subset separately.

Tooltips must not capture pointer events or cause viewport jump. Keyboard focus must have an accessible equivalent via contributor table and timestamp readout.

## 9. Empty, loading, unavailable and error states

Every state requires explicit copy and a safe next action.

| Condition | Inline copy / behavior |
| --- | --- |
| First capture pending | "Waiting for measured process data" (retain Total view) |
| No process contributors in interval | "No attributable process readings in this period" |
| Insufficient CPU baseline | "Collecting a second CPU-time observation" |
| No history before app start | "History starts at [time]" |
| Viewport outside retained data | "This interval is no longer retained" + Fit available / Return to live |
| Source lost, app minimized | "Reduced sampling cadence" + source clock / coverage |
| Disk ETW disabled | "Per-process physical disk attribution isn't enabled" + capability/help (no fake values) |
| Permission denied | "Additional tracing permission required" with no auto-UAC; Total remains available |
| Adapter correlation unknown | "Per-interface process attribution unavailable"; offer clearly labeled system-wide scope if supported |
| ETW event loss / partial sample | "Partial attribution · [N] events lost" where measured |
| Incompatible CPU Utility mode | Composition unavailable with source reason; do not silently relabel Utility as Time |
| Process exited | "Historical process · Exited"; disable live actions |
| PID reused | New process shown separately by creation identity |
| Query pending / out of order | Keep previous valid chart with subtle loading status; drop stale response |
| Backend restart | Reconnect and show sequence continuity / gap, not an artificial 0 |
| Synthetic browser preview | Clearly mark "Synthetic preview" consistently with existing TASK contract |

Avoid toast-only status. The source/quality state remains visible near the chart and can be inspected without a tooltip. Do not silently drop valuable historical context on errors.

## 10. Accessibility, density and reduced motion

- All toolbar controls have accessible names, pressed/expanded/disabled states, keyboard activation and visible focus.
- Interactive Canvas is a supplementary visualization, **not the only way** to access values. Expose keyboard-operable contributor table, timestamp readout and selected interval statistics with semantic structure.
- Avoid misleading `role="img"` for an interactive region unless an adjacent operable control model and instructions are provided. Consider focusable region plus descriptive label and accessible table/summary.
- Graph selection remains perceivable without color (outline, legend selection, programmatic state); distinguishable palettes for common color-vision deficiencies.
- Report numeric timestamps/units rather than color-coded only. Use tabular numbers; accessible time strings with local timezone where relevant.
- Escape respects TASK's topmost-layer hierarchy; chart must not intercept unrelated shortcuts `Ctrl+K`, `Ctrl+1/2/3/4`, `Ctrl+B`, `F5`.
- Reduced motion: no inertial travel or animated interpolation when requested; instantaneous camera position updates, never lost data.
- Keyboard and pointer focus do not disappear when virtualizing or re-ranking list entries.
- Graph hover and selection update local render state without expensive React full-tree changes.

## 11. Responsiveness and performance as UX

| Condition | Required behavior |
| --- | --- |
| Normal desktop width | Full plot + contributor table visible below |
| Compact detail pane | Mode/group controls wrap or move advanced controls into menu; no horizontal overflow |
| 4K / high DPI | Crisp backing store, correct cursor hit testing, bounded DPR pixel allocation |
| >500 processes | At most configured displayed layers; virtualize contributor table |
| Large history | Only visible time-range/LOD fetched and painted |
| Tab inactive | Visual RAF/canvas disposed; bounded cache and history remain per collector policy |
| Minimized | No rendering; respect existing 8s native sampler cadence and power behavior |
| Source gap | One clear missing-data visual rather than stretched interpolation |
| Theme change | All chart tokens, tooltip, selection, grid and categorical palette refresh without interaction reset |

Target ≤16.7ms p95 input/drag frames on defined reference workload; validate in native WebView2 before claiming. No blanket `will-change`, one GPU compositing layer per contributor, DOM-per-point paths or continuous repaint when idle. Measure before deciding whether multiple canvas layers outperform the existing single Canvas.

## 12. Concrete component responsibilities (proposed)

| Area | Reuse / extend |
| --- | --- |
| `PerformanceWorkspace` | Owns resource selection, metric, composition mode, grouping, interval state and valid transitions |
| `PerformanceChart` | Existing Canvas Total renderer; avoid overloading with data collection or huge history state |
| New `CompositionChart` only if justified | Pure bounded rendering, hit-test, visible-domain projection |
| New `CompositionContributorList` | Source list/table, selection, pinning, grouping; no independent sampler |
| `PerformanceGraphActions` | Shared compact time/grid/live controls, no parallel toolbar |
| `performance-timeline.ts` | Temporal invariants, exact sample selection, measured gaps |
| `flight-recorder-navigation.ts` | Historical context handoff; do not duplicate date/sequence semantics |
| `workspace-preferences.ts` | Typed/migrated presentation and grouping preferences |
| `performance.css` (or small adjacent CSS) | Scoped tokens, layout, both themes, no global raw color overrides |

Favor one concept per module, descriptive names, typed public contracts, concise comments explaining non-obvious accounting constraints. Separate behavior additions from structural refactors. The accompanying plan defines source ownership and implementation phases.

## 13. Visual QA and interaction acceptance

### Screenshot and layout review

- [ ] Compare Total and Composition to the *existing* Performance screenshot, not to a generic analytics dashboard.
- [ ] Both `data-theme="light"` and `data-theme="dark"`; typography, contrast, chart area, popover, menu, density and layer swatches.
- [ ] Resource rail unchanged; chart/control edges aligned; no extra card nesting or duplicate Performance headers.
- [ ] 100%, 150%, 200% Windows DPI; high-density 4K; 1366px and narrow side-sheet widths.
- [ ] 28px icon/control consistency; 8/6/4px corner hierarchy; no clipped tooltips or axis labels.
- [ ] No decorative gradients, glass, neon or per-process icon rainbow.
- [ ] Deliberate states: Total/Composition/Relative; selected/multi/pinned/hidden; live/historical; normal/sparse/missing/expired/partial/denied.
- [ ] Stable palette across CPU and Memory for same process; usable color-vision alternatives.

### Behavioral verification

- [ ] Mouse zoom anchored under cursor; pan and interval selection do not fight parent scroll.
- [ ] Selecting contributor persists across rank refresh and resource tab transitions.
- [ ] New capture while inspecting history does not move viewport unexpectedly.
- [ ] One-action Return to live; switching to Flight Recorder preserves exact time/identity.
- [ ] Tooltip never suggests an unmeasured timestamp was sampled.
- [ ] All essential operations function without color or pointer hover.
- [ ] Unavailable Disk or Ethernet attribution is explained; no dishonest fallback.
- [ ] Every control works; no disabled placebo buttons or fake sorting/zoom presets.
- [ ] No p95/p99 interaction or native sampling regression when composition is enabled.

### Test execution boundary

Respect TASK `STYLE_GUIDE.md`: substantive code changes get Node/TypeScript/Rust checks; existing hosted UI/browser workflow only when authorized and operational; no claim of installed native WebView2 or production parity from synthetic previews. Screenshot tests are evidence only after actual capture. This document alone is not implementation verification.

## 14. Review questions and change control

Before implementation, resolve:

1. Does the user expect relative mode to mean "share of private process RAM" or "share of physical used RAM"? Default to precisely labeled source denominator; test comprehension.
2. Should grouped application layers be auto-default, or should TASK default to individual process rows? Candidate: Application grouping, with one-click expansion.
3. What is the best default visible-layer budget at 533/2,000 processes? Benchmark 8, 10 and 12; minimize constant recoloring.
4. Does the existing pause button freeze a screenshot, a graph window or a data source? Preserve semantics or explicitly migrate them.
5. Can disk ETW and network interface attribution meet the accuracy/permission and native performance gates? If not, capability-specific unsupported state is mandatory.
6. Does ZoomPort improve WebView2 gestures under real nested scrolling, compared with TASK's own simpler navigation?

Document changes only after the underlying product decisions are reviewed. Keep this spec aligned with code and TASK's root style contract; do not allow a standalone feature document to drift into a competing visual system.
