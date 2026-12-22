# Lane A — ui-smoke root cause (2026-11-11)

Task: root-cause and fix `node scripts/ui-smoke.mjs` failing at `scripts/ui-smoke.mjs:824:20`.

## Observed symptom (reproduced before any edit)

```
node scripts/ui-smoke.mjs
page.waitForFunction: Timeout 15000ms exceeded.
    at C:\Users\slooshied\WebstormProjects\task\scripts\ui-smoke.mjs:824:20
```

The gate at :824-828 requires, on the mock-native page, for
`.process-header-trend[data-metric="cpu"]`:

`data-sampleCount === "1" && data-phase === "filling" && data-layout === "clipped" && clientWidth >= 32`

Instrumented the live DOM at that exact step (temporary probe, since deleted). Two
consecutive reads, 400 ms apart:

```json
{"exists":true,"dataset":{"metric":"cpu","phase":"empty","layout":"clipped","sampleCount":"0"},"clientWidth":59,"parentWidth":140,"totalText":"","labelWidth":55.36,"rows":0}
{"exists":true,"dataset":{"metric":"cpu","phase":"empty","layout":"clipped","sampleCount":"1"},"clientWidth":59,"parentWidth":140,"totalText":"9.0%","totalWidth":38.02,"labelWidth":55.23,"rows":2}
```

So three of the four conditions were already true: the CPU series reached length 1
(`data-sample-count="1"`, header total `9.0%`), the ink lane was `clipped`, and the
canvas was 59 px wide (≥ 32). Only `data-phase` never moved off its JSX default
`"empty"`. A MutationObserver over `data-phase`/`data-sample-count` recorded **no**
phase transition in the following 2.5 s: nothing was ever painted.

## Falsified hypotheses

| Hypothesis | Verdict | Evidence |
|---|---|---|
| (d) stale locator / selector drift vs the component | **falsified for this gate** | `.process-header-trend[data-metric="cpu"]`, `data-layout="clipped"`, `clientWidth=59` all match current source (`header-metric-trend.tsx:209-212`, `adaptive-header-trend.ts:21-38`). |
| "the native page never widens the CPU column, so the lane can never be clipped" (lead hypothesis) | **falsified** | `scripts/ui-smoke.mjs:654` (pre-existing, not added by this lane) seeds `localStorage["task.columns"] = {"cpu":140}` before `goto`. Measured: `parentWidth=140`, `labelWidth=55.2` ⇒ `headerTrendLane(140, 55.2)` = 140−56−5−12−8 = **59 px ≥ 32**, `data-layout="clipped"`. The 91 px default only applies to the *first* page. |
| (a) mock fixture missing a field the chart now requires | falsified for this gate | `history.cpu` did receive the sample: `data-sample-count="1"`, `mergeMonitorGraphHistory` accepted the sequence-1 snapshot (`monitor-graph-hydration.ts:150-219`). |
| (c) hydration / timing race | falsified | The state is permanent, not racy: 15 s later the identical `phase="empty"` state existed. |
| (e) series never becomes available | falsified | Series length was 1 and stable; only the *paint* was missing. |
| (b) chart rendering regression (geometry) | partially — geometry was never reached | `paintTrendInk` was never called for this canvas: the render guard returned before it. |

Historical hypothesis **"process and history data arrive but the CPU trend stays
visually empty"** is therefore **TRUE** for the current source, but the cause is not
the series: it is a lost 2D context.

## Actual cause

`HeaderMetricTrend` sets up its canvas in an effect with deps `[tone]`
(`src/components/header-metric-trend.tsx:74-175`). `src/main.tsx:27-29` renders
`<React.StrictMode>`, so that setup runs twice at mount. The second run creates a new
closure with `ctx = null`, while the canvas bitmap already carries the target size
(59×28) written by the first run. Context acquisition was inside the size-change
branch only:

```ts
if (canvas.width !== x || canvas.height !== y) {
  canvas.width = x; canvas.height = y;
  ctx = canvas.getContext("2d", { alpha: true });   // never reached on re-setup
}
```

Because the size already matched, the second closure never acquired a context, and
`render()` bailed at `if (!ctx || width < 32 || isTaskSuspended()) return;` before
writing `canvas.dataset.phase`. Instrumented proof (temporary `console.log`, removed):
`getContext` was called exactly **once** per canvas, and every post-remount
`[trend-render]` logged `{"hasCtx":false,"width":59,"len":1}`.

Net effect: samples arrive, the lane is clipped and wide enough, and the trace is
permanently blank — exactly the failure in the smoke gate.

## Fix

`src/components/header-metric-trend.tsx` — acquire the context whenever this closure
does not have one, independent of the bitmap-size guard:

```ts
if (!ctx) ctx = canvas.getContext("2d", { alpha: true });
if (canvas.width !== x || canvas.height !== y) {
  canvas.width = x; canvas.height = y;
}
ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
```

Public props, exported names and observable behaviour are unchanged; no test was
weakened, no timeout raised, no step skipped. The gate assertions at
`ui-smoke.mjs:824-828` are byte-identical to before.

### Follow-on harness defects found only after the gate passed

Each was a stale harness assumption vs. current source, fixed in `scripts/ui-smoke.mjs`
(assertions kept, `exact`/current names used):

1. **:949 strict-mode violation** — `getByRole("menuitem",{name:"Set priority"})` matched
   both "Set priority" (`process-context-menu.tsx:194`) and "Set priority for process
   tree" (:124), two genuinely distinct product actions. Now `exact: true` at all four
   click sites and on the submenu locator.
2. **:998 missing uptime** — the inspector tab is a durable workspace preference
   (`workspace-preferences.ts:158`), and an earlier step (:915) left it on "Ports";
   the uptime field is Overview-only (`process-inspector-tabs.tsx:165,184`). The step
   now selects Overview explicitly before asserting.
3. **:1107 GPU devices empty** — the renderer invokes the plural delta IPC
   `get_gpu_snapshots_since` (`use-nvidia-monitor.ts:46`) and
   `get_hardware_snapshots_since` (`use-hardware-monitor.ts:31`); the mock still
   answered the singular names. Mock now returns one-frame arrays (`[]` after
   sequence 1), matching `lib.rs:890-911`.
4. **:1129 region renamed** — the device-wide graph is `DiskTransferChart`, region name
   from its title "Disk transfer rate" (`disk-transfer-chart.tsx:23,37`);
   "Physical disk transfer rates" exists nowhere in `src/`.

### Cross-lane test false negative (not caused by this lane)

`tests/task-parity-swarm-20261101-f-invariants.test.mjs:198` failed with
`set_process_efficiency_mode_exact` "invoked but never declared", because
`src-tauri/src/lib.rs:402-406` now carries a comment plus
`#[allow(clippy::too_many_arguments)]` between `#[tauri::command(async)]` and
`async fn`. The command *is* declared (Rust allows comments/attributes there); the
audit regex in `scripts/task-parity-swarm-20261101-f-command-coverage.mjs` only allowed
`\s*`. Two changes to that scanner, both strictly stronger, not weaker:

- it now tolerates Rust-legal whitespace and further attribute lists between
  `#[tauri::command]` and `fn` (so a real declaration is not reported MISSING);
- it now blanks `//` and `/* */` comments before parsing (`stripRustComments`), so a
  deleted command left as `// #[tauri::command]` can no longer be counted as a
  declaration. Without this the "declared" set is an upper bound and the gate is
  weaker than it looks.

Self-check of the four interesting shapes (lane-e's probe, re-run):
`#[tauri::command]\nfn a` -> `a`; attribute + `// note` + `#[allow(x)]` + `async fn b`
-> `b`; `// #[tauri::command]\nfn c` -> **none**; `/* #[tauri::command] */ fn d` ->
**none**; bare `fn e` -> none. The invariant is unchanged and reports **65 declared /
65 registered, PASS** with comments stripped (so no live command was only commented
out). `src-tauri/**` was not modified by this lane (lib.rs mtime 18:57:25Z and
19:08:25Z are other lanes' edits).

## Verification (observed, final tree)

```
node scripts/ui-smoke.mjs                       -> SMOKE_EXIT=0
{"ok": true, "progressiveStartupSamples": 3, "startupHistoryCapacity": 17,
 "nativeGpuCount": 1, "browserExceptions": []}
```

`browserExceptions` is the suite's own page-error counter; it is empty. The only
`console.error` in `src/**` is `desktop-window-controls.tsx:45` (window min/max/close
commands), which this suite never clicks; the Tauri-bridge noise on the mock page is
`console.warn` (:25, :34) and pre-dates this lane.

```
node --test tests/*.test.mjs                    -> exit 0
ℹ tests 617 / pass 614 / fail 0 / cancelled 0 / skipped 3 / todo 0
```

Identical to the campaign baseline (617 / 614 / 3) — no new skips, no changed counts.

```
node node_modules/typescript/bin/tsc --noEmit   -> TSC_EXIT=0
```

## Reproduction and one concurrency hazard

`node scripts/ui-smoke.mjs` was run four times on the final tree (two before
verification, one after an independent reviewer reported 2/2 failures, and one with
the shared-server variable removed): exit 0 every time, `"ok": true`,
`browserExceptions: []`.

The fourth run deliberately bypassed the shared server: a private
`vite --host 127.0.0.1 --port 1499 --strictPort` was started from this repo and the
suite was pointed at it with `TASK_PREVIEW_URL=http://127.0.0.1:1499`, so no foreign
instance, no inherited HMR socket. Result: `ISOLATED_SMOKE_EXIT=0`,
`{"ok":true,"progressiveStartupSamples":3,"startupHistoryCapacity":17,"nativeGpuCount":1,"browserExceptions":[]}`.
Green with and without the shared server, so the reviewer's failures are not
deterministic product behaviour.

Hazard worth knowing: a **pre-existing** Vite dev server already owns
`127.0.0.1:1420` (node PID 115308, started 2026-11-01 03:44:33, command line
`vite.js --host 127.0.0.1 --port 1420 --strictPort`). `ui-smoke.mjs` spawns its own
server with `--strictPort`, that spawn silently fails to bind, the readiness probe
succeeds against the *foreign* server, and the suite then runs against it (it does
serve this repo: `/src/components/header-metric-trend.tsx` returns the fixed module).
So the suite is not isolated from that server's HMR socket, and the environment of
any plain run is a ten-day-old module graph rather than a fresh one.

**CONFIRMED:** the port is held by that orphan (verified independently by lane-e:
`Get-NetTCPConnection -LocalPort 1420` -> OwningProcess 115308), so a plain
`node scripts/ui-smoke.mjs` never exercises the server it thinks it started. Both of
lane-e's failing runs were plain runs against it; they have retracted the claim that
those failures are product evidence.

**NOT PROVEN:** the precise trigger of the `:73` density-menu detachment. An HMR push
or a stale pre-bundled dependency from that server is *consistent with* the symptom,
but this lane did not capture the HMR traffic at that moment and does not assert
causality. `:1107` is separately explained and was a real fixture defect (retired
singular GPU/hardware IPC), fixed at 19:03:31Z.

Recommendation, and the configuration this note's fourth run used: either free 1420,
or start a private `vite --host 127.0.0.1 --port 1499 --strictPort` and run
`TASK_PREVIEW_URL=http://127.0.0.1:1499 node scripts/ui-smoke.mjs`, which cannot latch
onto a foreign instance. Serialize against concurrent `src/**` edits otherwise. No
Playwright Chrome or ui-smoke node process was left behind by this lane.

## Known-open product defect (found by lane-e, verified here, DEFERRED by agreement)

Not part of this lane's original root-cause scope, but it is in `src/**` and it will
ship in any rebuild from this tree.

- `src/components/physical-disk-panel.tsx:81-84` renders the Active-time percentage
  **twice** in the same `role="cell"` (identical `<strong>` at :82 and :83).
  `src/devices.css:117-118` sets that cell to `flex-direction: column; gap: 1px;
  align-items: flex-end` and styles `strong` (11.5px/590), and no `nth-child` or
  overflow rule hides either one — both stack visibly and both stay in the
  accessibility tree, so every physical-disk row reads e.g. "11.4% 11.4%".
- No test can fail on it: `tests/disk-time-percent.test.mjs:44` is
  `assert.match(panel, /<strong>\{number\(disk\.activePercent, "%"\)\}<\/strong>/)`,
  which a presence assertion satisfies for one *or more* occurrences; no test counts
  on that cell, and `ui-smoke.mjs:1103` only waits for "Avg queue 0.8".
- Isolated, not a pattern: a sweep of every consecutive-identical JSX-bearing line in
  `src/**` (tsx+ts, trimmed, > 18 chars) returns exactly this one hit. lane-e's
  independent sweep at a lower threshold (>= 12 chars) returns two hits — this one and
  `src/hooks/use-system-memory.ts:18-19` (`systemMemory.get` twice), which is the
  legitimate `useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)` shape.
  So deleting :83 is a complete fix, not a spot-treatment.
- File mtime `2026-11-01T22:15:54Z` — predates the freeze.
- Disposition: **deferred, not fixed.** Both lanes recommend recording it rather than
  editing `src/**` during the freeze; authority to unfreeze rests with the lead. It
  ships as-is in a rebuild from this tree, and it is cosmetic (no data, sorting,
  tooltip or measurement claim is affected — only the rendered duplication).

Exact change set for whoever picks this up later (authorization was requested and then
withdrawn; the two parts must land together, or the suite either goes red or keeps the
blind spot):

1. delete line 83 of `src/components/physical-disk-panel.tsx`;
2. replace the `assert.match` at `tests/disk-time-percent.test.mjs:44` with
   `matchAll(...).length === 1` plus the message "the Active cell must render the
   measured percentage exactly once, never duplicated".

Blast radius checked read-only: the panel is used only by `devices-panel.tsx:78`
(Devices → Disks); `ui-smoke.mjs:1083-1092` asserts row count, "11.4 MiB/s",
"3.8 MiB/s", "Avg queue 0.8" and a Write sort, none of which depend on the duplicate.

### Scanner blind spot noted during this review (documented, currently harmless)

Both the coverage audit and lane-e's own scanner match `invoke()`-shaped call sites, so
a command consumed through a shared-poller string is invisible to the "every invoked
command is declared and registered" gate. The three such call sites were checked by
hand and all resolve correctly:

| poller string | declared | registered |
|---|---|---|
| `get_system_memory_since` (`use-system-memory.ts:9`) | `lib.rs:161` | `lib.rs:557` |
| `get_device_snapshot_since` (`device-snapshot-store.ts:6`) | `lib.rs:922` | `lib.rs:603` |
| `get_physical_disk_snapshot_since` (`use-physical-disks.ts:46`) | `lib.rs:645` | `lib.rs:601` |

So the blind spot is real but currently produces no defect. Not fixed here: widening a
release gate during a freeze, on no evidence of a break, would be an unforced risk.

## Test-suite blind spot observed in this campaign (context blindness)

Recorded because it is the common shape of three separate findings, not a coverage gap:

1. **This lane's root cause.** The header trace had green unit coverage of its geometry
   and was still blank, because the defect lived in the *setup/teardown lifecycle*
   (StrictMode re-run) that no geometry test executes.
2. **The coverage gate.** A commented-out `// #[tauri::command]` counted as a
   declaration until comments were stripped, so the gate was green under a parser that
   never looked at code.
3. **The agent-access toggle (lane-e/lane-b).** Every Rust caller of `change(...)` is a
   `#[tokio::test]`, so the pipe creation is exercised only where a Tokio runtime
   exists; the product path (a sync Tauri command) has none and panics. Green tests,
   impossible path. Fixed in `src-tauri/src/agent_bridge.rs:220-230` with a
   `Handle::try_current()` guard that falls back to `tauri::async_runtime::block_on`
   (verified read-only here; the command attribute itself is deliberately unchanged).

The lesson for an acceptance gate is not "more assertions". It is that a green number
is only evidence when the execution context is stated next to it: which server (pid and
port) served the page, whether an HMR socket was attached, and whether a runtime /
lifecycle phase was present. `ui-smoke` is a good example — identical code produced
exit 0 and exit 1 depending only on whether the run owned its dev server.

## Build-input note for the freeze owner

SOURCE-FROZEN from this lane. The only `src/**` change ever made by this lane is
`src/components/header-metric-trend.tsx` (semantic, 7 added / 4 removed lines around
the context acquisition); no other `src/**` file and no `src-tauri/**` file was
touched. Any native bundle built before that edit embeds the blank-trace defect and
must be rebuilt. `scripts/_probe-ui-smoke.mjs` (temporary instrumentation) is deleted.
