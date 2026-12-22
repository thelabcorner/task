# Lane A — bounded frontend optimizations from the footprint measurement (rc-2026-11-11)

Status: **COMPLETE, zero frontend changes.** Every measured contributor was evaluated
against current source and against a new measurement; the one contributor that looked
app-controlled (renderer) is quantitatively falsified as a frontend-retention
mechanism. Nothing was edited in `src/**`. Nothing was manufactured to have a diff.

Input: `docs/coordination/task-rc-2026-11-11/lane-C-footprint.md` §4/§5 and
`artifacts/rc-2026-11-11/diagnosis-static-evidence.md`. Artifact under discussion:
`B71C6BC8…` (11,155,968 B, linked 20:17:36Z).

## 1. What the measurement identified, and who owns each item

| # | C's contributor (MiB, median of rep p50s) | C's mechanism claim | Owning lane | Outcome here |
|---|---|---|---|---|
| 1 | WebView2 **GPU** 138.6 idle → 223.9 performance (+85.3) | active compositing of animated charts; platform | B/A (animation gating) | **no A-side gap** — every continuous animation already suspends (see §3) |
| 2 | WebView2 **renderer** 81.3 idle → 128.4 largeload (+47.1, retained +50.5) | "process list retention", ≈0.12 MiB per extra process | A (rows/DOM) | **frontend mechanism falsified** — measured ceiling 797 B/process (§2) |
| 3 | task-host native 39.0 → 49.3 largeload (+10.3, retained +9.6) | NT snapshot buffer ratchet, no shrink path | B (`src-tauri`, forbidden to me) | out of scope; unchanged |
| — | runner-up `webkit-browser` 39.1 → 54.4 | platform | none | — |

C's own static bound for the renderer contradicts its attribution text: §11 predicted
"one snapshot, ~N × 0.3–0.5 KB" (≈0.12–0.2 MiB at +400 rows), while §4 attributes a
+47.1 MiB delta to that same mechanism — a 240× gap. That gap is what this task had to
resolve before touching product code, so it was measured rather than assumed.

## 2. Measurement: the frontend's retained share of the renderer contributor

New re-runnable probe (added by this lane, no product impact):
`scripts/ui-renderer-retention.mjs`. It loads the real app in Chromium with the
built-in `?processes=N` fixture, settles past two sampler generations, forces two V8
collections, and reports the **retained** JS heap and DOM node count per process count.

```
node scripts/ui-renderer-retention.mjs
{
  "probe": "frontend renderer retention vs process count",
  "caveat": "V8 JS heap only (Chrome/Blink), forced GC; not WebView2 private commit and
             not Blink paint/allocator pages",
  "samples": [
    { "count": 300,  "retainedJsMiB": 33.54, "domNodes": 1156, "mountedRows": 31, "bytesPerProcess": 0 },
    { "count": 600,  "retainedJsMiB": 33.75, "domNodes": 1138, "mountedRows": 31, "bytesPerProcess": 741.3 },
    { "count": 1400, "retainedJsMiB": 34.33, "domNodes": 1138, "mountedRows": 31, "bytesPerProcess": 752.5 },
    { "count": 3000, "retainedJsMiB": 35.59, "domNodes": 1138, "mountedRows": 31, "bytesPerProcess": 797.2 }
  ]
}
```

Findings:

- Retained frontend cost of the process roster is **~797 B per process** at 3000 rows
  (2.05 MiB for 2700 extra processes), including the derived `snapshot-index` map and
  view arrays. That is an **upper bound on anything a "slim the rows" change could
  ever recover**.
- At C's +400-process delta that is **~0.30 MiB, i.e. 0.65 %** of the measured
  +47.1 MiB renderer delta — well below the rep-to-rep spread in C's own table (4–11 MiB
  across states).
- **DOM is flat** (1138 nodes, ±18) from 300 to 3000 processes and only 31 rows are
  mounted: virtualization is doing its job, so the renderer's growth is not DOM
  either.
- Therefore the renderer delta is WebView2/Blink platform behaviour (paint records,
  style/layout caches, PartitionAlloc pages that are not returned) plus lifetime/
  ambient effects — not app-controlled retention.

This is a mechanism-isolation measurement in Chrome's Blink/V8, not a re-run of C's
private-commit procedure. It is used only to decide *whether a frontend change can
move C's number*; it is not presented as a replacement for that procedure.

## 3. Proposal 3 (pause animation when unseen) — already implemented in the frontend

C's §5 item 3 assigns A the "visibility wiring". Verified in current source: every
continuous animation is already gated by `isTaskSuspended()` (native minimized state or
Page Visibility) and, where a canvas can scroll out of view, by an
`IntersectionObserver`:

`performance-chart.tsx:183,450-492`, `performance-sparkline.tsx:44,79,106-118`,
`header-metric-trend.tsx:87,136,191,208`, `hardware-trend-chart.tsx:42,147-149`,
`gpu-performance-dashboard.tsx:85,181,217-222`, `gpu-engine-matrix.tsx:114,198,278,294`
(+ `IntersectionObserver` at :284-288), `recorder-timeline.tsx:90,189`,
`history-panel.tsx:53-85`, `shared-snapshot-poller.ts:36-63`, `use-activity-polling.ts:21-33`.

The eight files that call `requestAnimationFrame` without `isTaskSuspended` were audited
individually and every one is a **one-shot** frame, not a loop:
`command-palette`, `compact-select`, `desktop-context-menu`, `run-task-dialog`,
`theme-customizer` (focus restore), `recorded-signal-list` (scroll-to-row),
`scroll-view` (scroll paint), `use-table-column-interactions` (column drag paint).
None of them runs while the workspace is hidden or the window is minimized.

So the A-side half of proposal 3 has no gap. The minimized-state delta C reports
(+84.2 MiB vs idle) is not animation continuing off-screen; C already labels it
order-confounded (fixed label order, lifetime growth).

## 4. Why proposal 2 was not implemented

"Drop duplicated `executable` path strings / keep only visible-row detail" is the only
concrete A-side change C proposes. Its ceiling is the retained per-row cost measured in
§2 (≤797 B/process), and it would have to delete `executable` from rows that search,
tooltips, "Open file location", the inspector and the recorder all read — a
user-visible capability change for a saving of **≤0.3 MiB at +400 processes**, below the
noise floor of the metric it claims to improve. Per the task's own instruction ("do not
manufacture work"), it was refused. It is also not needed: the renderer's retained copy
is already one parsed snapshot, and C's §4 already notes the host interns those strings
as `Arc<str>`.

Per-row string interning was evaluated the same way and rejected on the same arithmetic:
the whole roster's per-row JS cost is 797 B/process *including* everything else.

## 5. What was not done, and why

- Proposal 1 (shrink the NT snapshot buffer): `src-tauri/**` is explicitly out of bounds
  for this lane and this assignment. Unchanged.
- No retention was reduced anywhere, so acceptance criterion 4 is satisfied vacuously:
  **no new bound was introduced, no user-visible capability changed.**

## 6. Verification (observed on the current tree, no `src/**` edits)

| command | result |
|---|---|
| `node --test tests/*.test.mjs` | exit 0 — tests 617 / pass 614 / fail 0 / cancelled 0 / **skipped 3** / todo 0 |
| `node node_modules/typescript/bin/tsc --noEmit` | exit 0 |
| `node scripts/ui-performance-cache.mjs` | exit 0 — `{"result":"PASS","processes":20000,"restoredSamples":50,"cycles":5,"errors":0,"canvasReleased":true,...}` |
| `node scripts/ui-cpu-utility-toggle.mjs` | exit 0 — `{"result":"PASS","utilitySamples":4,"percentCeiling":143,"timeCeiling":100,"errors":0,...}` |
| `node scripts/ui-processes.mjs` | exit 0 |
| `node scripts/ui-smoke.mjs` (private port 1499 + `TASK_PREVIEW_URL`, so it cannot latch onto the 2026-11-01 orphan on :1420) | exit 0 — `{"ok": true, "progressiveStartupSamples": 3, "browserExceptions": []}` |
| `node scripts/ui-renderer-retention.mjs` | see §2 |

No new skips; suite totals identical to the campaign baseline (617 / 614 / 3).

Because no product code changed, **no native rebuild is required**: artifact
`B71C6BC8…` remains source-bound and valid.

## 7. Correction to the footprint report's attribution (for the lead's matrix)

`lane-C-footprint.md` §4 row 2 should read: *renderer private commit scales with the
retained process table (+47.1 MiB at +400 processes) but the mechanism is not the
frontend's retained rows — measured frontend retention is ≤797 B per process (≤0.3 MiB
at that delta); the growth is WebView2/Blink platform cost and does not release.*

Retained exactly as measured: the renderer is contributor #2 and it does scale. What
changes is the mechanism and therefore the owner: it is not fixable in `src/**`, and
the campaign should not spend a build on it. C's §11 static table already predicted
this ("one snapshot, ~N × 0.3–0.5 KB"); §4's prose is the only place that overreaches.
