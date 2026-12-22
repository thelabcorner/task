# Task Workbench v2 — Processes, Performance, Hardware

Status: **design spec, governing the 2026-12-12 overhaul.** Design lead: Claude (Opus). Implementation: per-surface agents.
Reference: `opencode/docs/architecture/v2-ui-style-guide.md` (the "V2 guide"). This document adapts it to Task.
Where this spec and `STYLE_GUIDE.md` disagree on *presentation*, this spec wins. Task's safety rules
(exact PID + creation-time identity, confirmations, honest data, no invented measurements) always win.

> "COHESIVE. PREMIUM. FORTUNE 500. NEW YORK DENSE. LESS IS MORE, RICH UX. POWER USER UX."
> "shadCN-zinc IDE esque, windows 11 esque, new york dense."

---

## 1. Principles

1. **One product, one grammar.** Processes, Performance and Hardware use the *same* pane header, group
   header, property row, stat strip, segmented control, icon button, search field, chip, footer and list
   row. If two surfaces show the same kind of thing, they show it the same way. Shared primitives live in
   `src/workbench.css` + `src/components/ui/workbench.tsx`. Never fork a primitive's look locally.
2. **Less is more.** Remove anything that restates what the chrome already says (duplicate titles,
   taglines, "Hardware sensors — temperature, utilization…" subtitles, redundant section labels, notes
   that repeat a tooltip). One title per pane. No hero numbers larger than 20px. No card-per-metric.
3. **Dense by default.** 26px rows, 22px group headers, 24px controls, 32px pane headers, 24px footers.
   Utility states collapse to one 28px row.
4. **Rich on demand.** Depth comes from disclosure, hover/focus affordances, tooltips, context menus,
   keyboard, and secondary panes — not from always-visible clutter.
5. **Neutral chrome, meaningful colour.** Surfaces and text are zinc. Colour only carries meaning:
   the single accent (`--task-accent`) for selection/focus/active-tab; resource identity inks
   (CPU/Memory/Disk/Network/GPU) for series and swatches; state (ok/warn/danger). No decorative
   gradients, glass, coloured shadows or tinted cards.
6. **Premium means precise.** Hairlines, alpha overlays for hover, one elevation for floating surfaces,
   a fixed radius scale, tabular numerals everywhere a number can change, paths in mono.
7. **Power user first.** Every frequent action reachable by keyboard; shortcuts shown in tooltips;
   copy affordances on every identifier; state is persisted; nothing reflows under the pointer.
8. **Honest.** Unavailable is "Unavailable"/"—", never 0. Sources and timestamps remain inspectable.

## 2. Tokens (src/workbench.css)

All derived from theme tokens, so all built-in and custom themes inherit them. **Components use
`--wb-*` tokens or existing theme tokens only. No raw hex in components or surface CSS.**

| Token | Meaning |
| --- | --- |
| `--wb-surface` | pane background (`--card`) |
| `--wb-layer` | footers, table heads, strips (3% fg over card) |
| `--wb-inset` | inputs, segmented track |
| `--wb-hover` / `--wb-pressed` | alpha overlays for hover / pressed |
| `--wb-selected` / `--wb-selected-hover` | accent 14% / 19% — selected row, active nav |
| `--wb-line` / `--wb-line-soft` | hairline / softer row divider |
| `--wb-fg` / `--wb-fg-muted` | text base / secondary (both AA) |
| `--wb-fg-faint` | **decoration only** (separators, chevrons). Never informational text. |
| `--wb-accent`, `--wb-focus` | the single accent |
| `--wb-ok/-warn/-danger` | state |
| `--wb-tone-{cpu,memory,disk,network,gpu}` | resource identity ink (also exported as `--perf-*`) |
| `--wb-shadow-float` | the only shadow; floating surfaces only |

Geometry: `--wb-row 26`, `--wb-row-data 24`, `--wb-group 22`, `--wb-strip 28`, `--wb-header 32`,
`--wb-footer 24`, `--wb-control 24`, `--wb-control-sm 20`, `--wb-pad 10`.
Radius scale: pane 8 · row 6 · control 5 · chip 4. Docked panes and continuous tables stay flush (0).

## 3. Typography

Inter Variable, body 12px. Mono (`--wb-mono`) **only** for paths, hashes, command lines, addresses,
module base addresses and filter-syntax tokens.

| Role | Size / line | Weight | Ink |
| --- | --- | --- | --- |
| Pane title | 12.5 / 16 | 600 | fg |
| Section heading (detail title, e.g. "CPU") | 15 / 20 | 600 | fg |
| Display reading (one per pane, max) | 20 / 24 | 600, tabular | fg |
| Row label / value | 12 / 16 | 400 / 450 | muted / fg |
| Group header | 11 / 14 | 560 | fg label, muted count |
| Meta, footer, table head | 11 / 14 | 400–560 | muted |
| Stat value | 13 / 18 | 600, tabular | fg |
| Path | 11 mono | 400; basename 500 | dir muted, base fg |

No letter-spacing except existing chart axis code. Sentence case everywhere ("Private memory", not
"Private Memory"). Numbers: `tabular-nums`. Units are binary (KiB/MiB/GiB) via existing formatters.

## 4. Primitives (src/components/ui/workbench.tsx)

`PaneHeader`, `PaneFooter`, `DotList`, `ToolbarSeparator`, `GroupHeader` (static or disclosure with
`aria-expanded`), `PropertyRow` (label | value | hover copy lane; `stacked` for long values), `PathValue`,
`StatStrip`, `Chip` (neutral/ok/warn/danger/info), `Kbd`, `Meter` (decorative 4px bar; the number stays
authoritative), `IconButton` (24/20px), `WbButton` (ghost/outline/primary/danger, 24/20px), `SearchField`
(24px, Esc clears, kbd hint), `Segmented`, `EmptyRow` (28px), `EmptyState` (compact, key legend).
Class equivalents exist for markup that cannot use the component (`.wb-list-row`, `.wb-table`, …).
`.gpu-layout-segment` is aliased to the segmented look so every segmented control is identical.

If a surface needs something the primitives lack, build it locally in the surface's CSS **using `--wb-*`
tokens**, mark it `/* wb-candidate: <name> */`, and report it; the design lead promotes it.

## 5. Interaction & accessibility

- Selection = `--wb-selected` fill **plus** a 3×16px accent pill at the row's left edge (Windows 11 nav).
  Active tab = 2px accent underline. Focus = 2px `--wb-focus` outline (inset `-2px` inside scrollers).
- Hover = `--wb-hover` overlay. Never move layout on hover. Copy buttons appear on row hover/focus-within.
- Motion: none beyond the existing chart sample-arrival animation. No fades/slides. Respect reduced motion.
- Every icon-only control has `aria-label` and a `title` that includes its shortcut when one exists.
- Colour is never the only signal (pair state colour with an icon, text or chip label).
- Containers decide layout via `@container` on the pane, not viewport media queries.
- No horizontal page overflow. Long values wrap (paths after separators) or ellipsize with a `title`.

## 6. Surface specs

### 6.1 Process inspector — the right sidebar (extreme overhaul)

**User intents, in priority order:** (1) *What is this?* identity, path, parent, publisher;
(2) *Is it hurting the machine?* live CPU / memory / I/O with trend; (3) *Act on it* end, trace, open
location, priority/tree via menu; (4) *Where does it sit?* parent/children navigation;
(5) *Deep diagnostics* threads, modules, ports, token, scheduling, wait chain, GPU, dump;
(6) *Several selected?* aggregate + bulk actions.

```
┌──────────────────────────────────────────────┐
│ [ico] task.exe                       [⋯] [×] │  identity header, 2 lines, ~50px
│       PID 83852 · Parent pwsh.exe ↗ · 2m 19s │  11px muted, parent is a link (selects + reveals)
│ [Session 1] [Above normal]                   │  chips only when meaningful (optional line)
├──────────────────────────────────────────────┤
│ [⧉ Copy PID] [📂 Location] [⏱ Trace]   [■ End task] │  28px action strip; labels collapse to icons by width
├──────────────────────────────────────────────┤
│ Overview  Threads 55  DLLs 112  Ports 2  Image  VirusTotal │  30px tabs, counts muted
├──────────────────────────────────────────────┤
│ ┌ CPU ──────────┬ Memory ────────┐           │  vitals: ONE bordered surface, hairline cells
│ │ 0.1%          │ 36.5 MiB       │           │  value 15/600 tabular, meta 11 muted
│ │ ╱╲__╱ (cpu)   │ ──── (memory)  │           │  24px canvas sparkline (selected-process ring)
│ ├ Disk I/O ─────┼ CPU time ──────┤           │
│ │ 944 KiB/s     │ 0:01:12        │           │
│ │ R 441 · W 503 │ 55 thr · 584 h │           │
│ └───────────────┴────────────────┘           │
│ ▾ Process                                    │  22px disclosure group headers (persisted)
│   PID            83852                    ⧉  │  26px PropertyRows, copy on hover
│   Parent         pwsh.exe (21972) ↗       ⧉  │
│   Started        11/12/2026 13:18:44         │
│   Priority       Normal                      │
│   Threads · Handles  55 · 584                │
│ ▾ Memory                                     │
│   Private        36.5 MiB  ▬▬──── 0.0% RAM   │
│   Working set    66.3 MiB · peak 80.1 MiB    │
│   Virtual        52.3 GiB                    │
│ ▾ I/O            read/write rate + totals    │
│ ▾ Image                                      │
│   C:\Users\…\release\ task.exe       ⧉ 📂    │  PathValue (mono, dir muted, base fg)
│ ▸ Local websites 2                           │
│ ▸ Security                                   │  advanced groups collapsed by default
│ ▸ Scheduling       EcoQoS · Efficiency · Affinity · CPU sets
│ ▸ Diagnostics      Wait chain · GPU · Minidump
├──────────────────────────────────────────────┤
│ Sampled 13:21:03 · NT · 907 ms       Ctrl B │  24px footer
└──────────────────────────────────────────────┘
```

- Merge the old "Process details" top bar into the identity header (one title per pane). `⋯` opens the
  **shared process context menu** at the button (`onMoreActions(x,y)`), giving priority, tree, copy and
  bulk commands without duplicating logic. `×` closes (Ctrl B).
- **Parent / children:** the parent is the row with `pid === parentPid` whose `startedAt` is ≤ the
  child's (a later-started holder of that PID is a reused PID, not the parent: show "PID n · exited"
  without a link). Children are rows with `parentPid === pid` and `startedAt ≥` this row's. The Process
  group shows `Children  3 · chrome.exe, chrome.exe, +1` with each name a link (`onSelectProcess`).
- The End-process button leaves the scroll body; End task lives in the action strip (danger ink, not a
  filled red block) and routes through `onTerminate` (existing confirmation). Disabled with a tooltip
  reason when `!canTerminate` (preview, targeting, protected PID ≤ 4).
- **Vitals ring buffer**: `src/lib/process-vitals.ts` (pure, unit-tested) keeps ≤ 90 samples of
  `{at,cpu,memory,io}` for the current `processKey`, appended once per new `snapshot.capturedAt`, reset
  when the key changes. `cpuReady === false` → NaN (not measured, not zero). Show "Collecting…" muted
  until 2 samples exist. Use `PerformanceSparkline` (tone cpu/memory/disk).
- Groups are `GroupHeader` disclosures; collapsed ids persist in the `inspectorCollapsed` workspace
  preference (default `["security","scheduling","diagnostics"]`). Ids: `process`, `memory`, `io`,
  `image`, `websites`, `security`, `scheduling`, `diagnostics`.
- Sub-panels (`ProcessSecurityFields`, `ProcessEcoQosFields`, `ProcessEfficiencyModeFields`,
  `ProcessAffinityFields`, `ProcessCpuSetsFields`, `ProcessWaitChainFields`,
  `ProcessGpuAttributionFields`, `ProcessDumpControls`) keep their logic and identity checks. Restyle
  their internal headings as 22px sub-headers and their "Inspect …" buttons as compact 24px
  `outline`-style buttons inset by `--wb-pad`. Notices use `.wb-note`, errors `.wb-alert`.
- **Threads / DLLs / Ports tabs:** `wb-table` geometry (24px sticky head, 24px rows). Add a 24px filter
  field above Threads and DLLs (filters by id/name/path), sortable headers (`aria-sort`), counts in the
  tab labels when known. DLL rows: name (fg) + directory (muted mono, ellipsis) on one line, size right;
  full path in `title` and a hover copy action.
- **Multi-selection (`selectedRows.length > 1`):** header becomes "N processes selected" with Σ CPU,
  Σ private memory, Σ I/O as a `StatStrip`; below it a compact list of the selected rows (26px: icon,
  name, PID, CPU, memory); clicking one makes it the single selection (`onSelectProcess`). Action strip:
  `End N tasks` (via `onTerminate`), `⋯` (bulk menu), `Clear selection`. Esc already clears.
- **Empty state:** `EmptyState` — "No process selected" + one line + key legend (`↑ ↓` move,
  `Enter` inspect, `Del` end task, `Ctrl B` hide panel). No 23px illustration.
- Width: container queries on `.inspector-rail`. Keep the existing tab-collapse breakpoints
  (390px/235px). Vitals go single-column under 260px. Action labels collapse to icons under ~320px.

### 6.2 Processes surface (command bar, pane header, table chrome, footer, status bar)

**Intents:** find a process fast (search/filter syntax), sort/scan resource hogs, keep rows stable while
acting, multi-select and act, switch tree/flat, tune columns/density, read sampler health at a glance.

- **Command bar** (`.app-toolbar`, shared by all views): Windows 11 command-bar density — 28px buttons,
  12px labels, 14px icons, 4px gaps, `ToolbarSeparator` between groups. Order for Processes:
  `Run new task · End task · Trace` ┃ `Find window · Process tree · Inspector · Drawer` ┃
  `Refresh · Commands · Appearance`. Every title includes its shortcut. End task shows the selection
  count when > 1. Pressed toggles use `--wb-pressed`, not outlines.
- **Pane header** (`.data-panel-head`, 32px): title "Processes" + count + chips (`Order held`, VT
  status) left; right: `SearchField` (clamp 220–460px (shrink or wrap in compact panes), `Ctrl K` hint, Esc clears) with the syntax-help
  toggle as a 20px icon *inside* the field's end; then Columns, Order, Re-rank, Density at 24px.
- **Filter syntax help**: a 28px strip of mono example chips + one muted line of grammar; not a tall block.
- **Table chrome** (CSS-led; keep every table contract and density pitch): header labels 11/560 muted;
  aggregate CPU/Memory readings 13/600 tabular (not 20px); hover `--wb-hover`; selected
  `--wb-selected` + 2px accent inset; heat fills stay restrained; numeric cells tabular.
- **Footer** (`.data-panel-foot` → `wb-pane-footer` look, 24px): `9 of 590 processes · 3 selected
  Clear` left; `NT · Scan 23 ms · CPU 907 ms · 13:21:03` right (DotList).
- **Status bar** (`.app-statusbar`, app-wide): 24px, 11px, tabular, live dot, `Kbd` hint.

### 6.3 Performance

**Intents:** which resource is busy *now* (rail at a glance), how it trended (chart), what's driving it
(composition), the hard numbers (stats), device facts (model, link speed, capacity).

- **Rail**: 32px header (search + category filter, 24px controls); rows 44px: name 12.5/560, detail
  11 muted tabular, 56px sparkline right; selection = `--wb-selected` + Windows 11 accent pill; footer
  24px for availability notices.
- **Detail heading** (40px, hairline below): title 15/600 left; device/model 12 muted *right of title*
  (ellipsis, `title`); source segmented (Time/Utility, Overall/Volumes) far right.
- **One toolbar row** (28px) above the plot: visualization segmented left (Total/Composition/
  Relative); span segmented + grid + pause icons right. Charts' own heads: label 11 muted, reading
  20/600 tabular (single display reading per pane).
- **History summary**: `StatStrip` (Min/Avg/Max) directly under the chart.
- **Stat sections** ("Processor activity", "Disk details", "Link details", memory taxonomy, CPU
  diagnostics, GPU): `GroupHeader` + a borderless stat grid (`auto-fill minmax(148px,1fr)`), label 11
  muted over value 13/600 tabular. Replace every `.hardware-table-heading` usage in Performance with the
  workbench group header. Volumes: compact 26px rows with a capacity `Meter`.
- Every segmented control and icon button in Performance (including GPU/WDDM dashboards, disk volume
  dashboard, composition surface) uses the workbench look.

### 6.4 Hardware

**Intents:** is anything hot/throttling/fan-maxed *now*; watch a few critical sensors continuously;
drill into one sensor's history; compare a device's sensors; copy readings/ids.

- Remove the "Hardware sensors / Temperature, utilization…" title block (the command bar already says
  Hardware). Detail pane header (32px): `SearchField` + category select + count, right: live chip
  ("Live · 2 providers", warn tone when 0) + refresh icon.
- **Device rail** = the Performance rail's look exactly (44px rows, name + featured reading, sparkline,
  selection pill); 32px header "Devices N"; 24px footer "2 providers · 143 readings".
- **Device heading** (40px): name 15/600; meta `Processor · 18 sensors` muted; provider chip right.
- **Watchlist** (new, power user): pinned sensors across devices (`hardwarePinned` preference, max 12)
  as a compact tile strip (name, value 13/600, sparkline), click = jump to device+sensor, hover unpin.
  Pin/unpin from the sensor row (hover pin icon) and the context menu. Hidden entirely when nothing is
  pinned (less is more); the hover pin affordance is the only hint. Pinned ids that are not currently
  reported render as a muted "Unavailable" tile rather than disappearing.
- Chart + `StatStrip` (Current/Min/Max/Avg/Samples).
- **Sensor table** grouped by kind (`GroupHeader` + count: Temperature, Load, Clock, Power, Fan,
  Voltage, Data). Columns: Sensor | Value | Min | Max | trend `Meter` (Load/Temperature/Control only).
  26px rows, selected = pill. Threshold ink: Temperature ≥ 85 °C warn, ≥ 95 °C danger; Load ≥ 95% warn;
  always paired with an icon/`title`. ↑/↓ moves the selected sensor; Enter/Space selects; context menu
  keeps Copy reading/details and gains Pin/Unpin.
- Remove inline styles (the GPU key strip). Provenance becomes a collapsed "Source" group of
  `PropertyRow`s; footer 24px: "Read-only · <providers> · <last update>".

## 7. Engineering rules for implementers

- Keep all identity checks, confirmations, persistence and a11y contracts. Tests in `tests/` encode
  deliberate contracts. Update a structural assertion (class name, CSS value) **only** when this spec
  intentionally changes it, and keep its intent. Never weaken a11y, identity-safety or honest-data tests.
- Typecheck: `node node_modules/typescript/bin/tsc --noEmit -p .` (PowerShell; `node` is not on the bash
  PATH). Tests: `node --test tests/<file>.test.mjs`, then the full `node --test tests/*.test.mjs`.
- **Do not** run `pnpm build`, Vite, Playwright, `scripts/ui-*.mjs`, or any local browser (standing
  user preference: no local browser testing). Do not commit.
- Stay inside your file ownership. Shared files (`workbench.css`, `ui/workbench.tsx`,
  `workspace-preferences.ts`, `main.tsx`, `styles.css`, `theme-system.ts`) belong to the design lead.
- Lazy chunks: Performance/Hardware are lazy-loaded; keep heavy imports out of `app.tsx`.

## 8. Design QA checklist (every surface)

1. One title per pane; no taglines; no duplicate labels.
2. Geometry: rows 26 (data 24), group 22, header 32, footer 24, controls 24/20.
3. All numbers tabular; units binary; unavailable ≠ 0.
4. Only `--wb-*`/theme tokens; no raw hex; light and dark both read correctly by construction.
5. Selection pill + fill; focus ring visible; hover overlay; no layout shift on hover.
6. Keyboard reachable; titles carry shortcuts; context menus keep working.
7. Container queries for narrow panes; no horizontal overflow.
8. Segmented controls, icon buttons, search fields look identical across the three tabs.

## 9. Loading & motion

Loading is information, not decoration. Every wait answers three questions:
*is something happening, what is it, and is it stuck?* Quietly, in the place
where the result will appear, and never by flashing UI for work that finishes
before the user can perceive it.

### 9.1 Pick the primitive by what the user already sees

| Situation | Primitive | Example |
|---|---|---|
| Work started by a click, < ~2 s, result lands in the same control | **Spinner** swapped into the control's icon slot, verb in the label, `aria-busy` + `disabled` | "Look up" → `<Spinner/> Looking up…` · "End process" → `<Spinner/> Ending…` |
| Short async detail inside a pane (row cell, inspector field, note) | **BusyLabel** (12px spinner + verb phrase, `role=status`) | "Checking signature", "Reading token", "Capturing wait chain" |
| First load of content whose **shape is known** (table, rail, property list, card grid) | **SkeletonRows / Skeleton** mirroring the final layout | Services list on first scan, startup inventory, sensor table |
| A surface **already showing data** re-fetches in the background | **ProgressLine** (2px hairline, `overlay` at the pane header's bottom edge). Never blank existing data | Services re-scan, Refresh, startup re-scan |
| Lazy chunk / whole surface not ready (Suspense, first native snapshot) | **SurfaceLoading** (spinner + title + one detail line, top-aligned, reveals after 150 ms) | "Opening Flight Recorder", "Connecting to hardware sensors" |
| Sampler **warming** (needs a 2nd sample for a rate) | **WarmingLabel** (breathing accent dot + "Measuring …", `live` when no ancestor is a status region), or an empty chart well with its grid and a muted label. Never a spinner, never 0 | CPU %, I/O rates, inspector vitals |
| Known duration/progress | ProgressLine with `value` (determinate) | Dump writing with byte count, batch end-task N of M |

### 9.2 Rules

1. **One spinner.** `Spinner` from `ui/workbench.tsx` only. No `LoaderCircle`, no
   `animate-spin`, no `.spin-icon`, no spinning `RefreshCw`. Never rotate a
   semantic icon: swap it for the spinner and swap back on completion.
2. **No flash.** Loading surfaces use `.wb-reveal` (opacity 0 for
   `--wb-reveal-delay` = 150 ms, then 180 ms fade). Fast work shows nothing.
3. **Copy is a verb phrase naming the object**: "Loading Windows services",
   "Reading process token". Never a bare "Loading…". Ellipsis only on
   in-flight button labels ("Ending…"), not on titles. Sentence case.
4. **Skeletons mirror the final layout**: same row height, same column template,
   numbers right-aligned, label column varied width. Rows fade toward the bottom
   (built in). No skeleton for content that arrives in < 1 sampling interval.
5. **Never blank data to reload it.** Keep the last good data, show a
   ProgressLine, and replace in place. Errors replace the loader with a
   `wb-alert` and a retry action; a loader must never spin forever. Anything
   that can stall past ~10 s states what it is waiting on ("Waiting for WMI").
6. **No layout shift.** A busy button keeps its width (spinner occupies the
   icon slot); placeholders reserve the final height.
7. **A11y.** The *text* carries `role="status"` (polite), the spinner is
   `aria-hidden`. Containers that are loading set `aria-busy="true"`. Progress
   bars are `role="progressbar"` with a label (and `aria-valuenow` when determinate).
   Don't re-announce on every sample.
8. **Reduced motion.** Every animation has a `prefers-reduced-motion: reduce`
   fallback: spinner rotates slowly with a static arc, skeleton sheen stops,
   progress bar becomes a static 45% hairline, reveals become instant.
9. **Tempo.** `--wb-ease-out` for arrivals, `--wb-ease-standard` for loops,
   120/180 ms durations. Spinner 1 s turn / 1.5 s arc, sheen 2.2 s, progress 1.6 s,
   breathe 1.4 s. Nothing else animates on load: no bounces, no slide-ins,
   no staggered row entrances.
10. **Colour.** Spinners inherit `currentColor` (muted in labels, the button's
    ink in buttons). Progress uses `--wb-accent`. Skeletons are foreground at
    6.5% / 12%, so they work in all themes.

## 10. Dash — the ambient overview

The page a power user leaves open on a second monitor. It answers, in reading
order: **is the machine OK right now → what is using it → how has it trended →
what changed → is anything running out.** Nothing on the Dash is new data: it
is one calm composition of telemetry Task already collects.

### 10.1 Layout (12-column grid on `--background`, 8px gaps, cards on `--wb-surface`)

| Row | Cards |
|---|---|
| Header (32px) | "Dash" · system identity (CPU · logical processors · RAM · uptime) · window segmented **1m · 5m · 15m** (scopes every chart and sparkline) |
| KPI strip | One card, six stat tiles divided by hairlines: **CPU · Memory · Disk · Network · GPU · Thermals**. Label row (resource icon + name + meta), value (20px, proportional figures), one detail line, sparkline of the window. Click opens the resource in Performance (Thermals → Hardware). |
| A | **Processor** (8 cols): total CPU over the window + per-logical-CPU heatmap (rows = logical CPUs, columns = time, single-hue opacity ramp, scale legend). **Thermals** (4 cols): key temperatures (CPU, GPU, hottest drive; ≤ 4 series, one °C/°F axis, legend with current values). |
| B | **Top processes** (8 cols): three ranked meter lists side by side, **CPU · Memory · I/O**, 8 rows each, *Processes / Apps* grouping. **Activity** (4 cols): process starts/exits and threshold crossings, newest first. |
| C | **Memory** (4): in-use trend + in use / committed / cached meters. **Storage** (4): volumes, used meter + free space. **Network** (4): active adapters, ↓/↑ rates. |
| Footer (24px) | processes · threads · handles · sampled time · `Ctrl 0` |

Container queries: ≥ 1180px as above; 760–1180px KPI 3×2 and rows reflow to two
columns; < 760px one column, KPI 2×3.

### 10.2 Rules

1. **Ambient.** No animation beyond sample arrival and the §9 warming dot. No
   colour unless it means something: resource identity ink on marks only,
   status ink only on a crossed threshold, always with a label (chip/title).
2. **One axis per chart, one unit per axis.** Temperatures share °C (or °F);
   CPU charts are 0–100 %; memory is bytes against physical RAM.
3. **Honest data.** Missing readings are gaps; a metric that is unavailable shows
   "—" and says why; a warming metric shows WarmingLabel. Process CPU counts only
   measured rows (`cpuReady !== false`). "I/O" is process read + write I/O
   (file, network and device), never labelled "Disk".
4. **Every mark is a way in.** Tiles open the Performance/Hardware detail; process
   rows select and reveal the exact identity (PID + creation time) in Processes;
   app groups open Processes filtered by name; activity rows reveal the process
   if it is still running.
5. **Charts:** 2px lines (1.5px for ≥ 3 series), ~10% wash for single-series
   areas, three recessive hairline gridlines, crosshair + tooltip (values lead,
   names follow, line keys), arrow keys move the crosshair when focused,
   `role="img"` with a text summary. Heatmap cells tooltip per cell.
6. **History** lives in `lib/dash-history.ts`, a bounded 15-minute store fed from
   App on every system sample and from the telemetry stores, so the Dash has a
   trend and an activity log the moment it opens. Device and sensor collectors
   run at foreground cadence only while the Dash is visible.
7. **Density.** Card header 28px, list rows 24px, tile 92px. Lists show 8 rows;
   the full answer is one click away in the owning tab.
