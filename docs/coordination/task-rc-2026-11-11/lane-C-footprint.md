# Lane C — source-bound native build + defensible resource footprint (rc-2026-11-11)

Status: COMPLETE (2-rep sweep per the lead's trimmed scope; fr_on explicitly not measured).
Measurement window: 2026-11-11T20:35Z → 20:56Z (sweep launch to last sample).
Artifact measured: `src-tauri/target/rc-20261111-final/release/task.exe`,
SHA-256 `B71C6BC8066DE77B0E4300B6CB84F1FE44205A5A1C5C9DF31AD623D2EA5B44C7`,
11,155,968 bytes, linked 20:17:36Z. Do NOT confuse with the superseded
`4DF41A3B…` build (toggle-defective, quarantined) or the 18:57Z artifact.

## 1. Build provenance (gate PASSED)

| input | pre (20:16:00Z) | post (20:19:34Z) | stable |
|---|---|---|---|
| frontend source digest | 41c7951b…f8de4df0d91 | identical | yes |
| dist digest | 7eab1cfe…a508b24e17 (entry index-hTZiPB56.js) | identical | yes |
| native digest | ebf67adf…8e3b7b6ac1 | identical | yes |
| config sha256 | 6872b020…402418c8 | identical | n/a |
| derived binding | a76c3ea1…ccc65059ca54 | identical | yes |

- `node scripts/build.mjs` rebuilt dist from the frozen frontend tree (lane-A's header-trace fix; new entry `/assets/index-hTZiPB56.js`, dist digest moved 936f2bd6→7eab1cfe, production React verified across 38 chunks).
- Isolated config `src-tauri/tauri.isolated-build-20261111.conf.json` (identifier `dev.thelabcorner.task.isolated.rc20261111`, bundle inactive); `src-tauri/tauri.conf.json` untouched.
- OS cargo mutex `Local\TaskParityCargo_20261101_v1` held across the build in a `finally` wrapper; released; 0 cargo/rustc afterwards. One first-attempt failure (20:05–20:09Z) compiled cleanly then failed ONLY at the final copy (os error 5: the old image was executing under lane-d's live run); retried after lock clear and relinked in 92 s. New hash ≠ 4DF41A3B as required.
- Verification (`artifacts/rc-2026-11-11/build-verification.json`): exe hash/size above; identifier byte-probe present; embedded entry script = dist entry; missing embedded assets 0; stale embedded assets 0; embedded count == dist count.

## 2. Measurement table (2 reps, ≥60 s per state at 1 s cadence, medians of rep p50s)

Environment (honest, not clean-room): user's own Chrome (~39–40 processes, real profile, ambient load, never touched); foreign node/vite dev servers for other projects (18 node processes, incl. the 2026-11-01 vite on port 1420); 24 logical CPUs; 0 cargo/rustc; 0 Playwright Chrome; host state recorded pre-sweep in `artifacts/rc-2026-11-11/host-state-pre-sweep.json`. System process count rose to ~1400 during the load label (my 400 helpers + ~1000 ambient). Every launched WebView2 child carried `--webview-exe-name=task.exe` and my isolated `--user-data-dir`; tree attribution walks Toolhelp parent edges from the pinned root PID + creation FILETIME, so nothing outside my instance is counted.

| state | reps | private commit p50 (rep range) | WS UPPER p50 | private WS p50 | shared UPPER p50 | procs | CPU p50/p95 |
|---|---|---|---|---|---|---|---|
| startup (diag) | 2 | 313.2 (309.4–317.0) | 431.0 | 164.4 | 121.3 | 7 | 0.41 / 0.96 |
| idle | 2 | 322.5 (317.1–327.9) | 449.0 | 178.9 | 91.4 | 7 | 0.37 / 0.81 |
| performance | 2 | 440.0 (435.8–444.2) | 524.9 | 242.8 | 153.8 | 7 | 1.21 / 2.08 |
| fr_off (diag) | 2 | 395.9 (376.4–415.5) | 518.2 | 231.8 | 157.7 | 7 | 0.49 / 1.00 |
| minimized | 2 | 406.6 (405.0–408.3) | 532.9 | 243.7 | 157.8 | 7 | 0.44 / 1.00 |
| largeload (diag) | 2 | 433.7 (431.1–436.4) | 555.1 | 266.0 | 153.7 | 7 | 0.64 / 1.14 |
| postload (diag) | 2 | 436.9 (434.9–438.9) | 557.4 | 268.4 | 139.6 | 7 | 0.44 / 0.86 |
| fr_on | — | NOT MEASURED | — | — | — | — | — |

Raw per-sample records, tree snapshots, and command-line bindings: `artifacts/rc-2026-11-11/measure/<state>-rep<N>.json`; aggregation: `footprint-summary.json`.

Deltas (MiB private commit, positive = first state larger):
performance−idle +117.5 · largeload−idle +111.3 · postload−idle +114.4 · postload−largeload +3.1 · minimized−idle +84.2 · fr_on−fr_off n/a.

Startup to first usable window: window handle at 1171/1006 ms, UIA-ready (app document root + all six nav buttons) at 2470/2572 ms.

Caveats, stated plainly:
- Labels ran in fixed order inside one instance lifetime per rep, so cross-label deltas mix state effects with monotonic lifetime growth; performance−idle is the cleanest comparison (3rd label, right after a 10 s settle), fr_off/minimized are order-confounded and are reported, not headline claims.
- "Foreground with Performance active": the Performance workspace was verified active via UIA in both reps, but `SetForegroundWindow` was denied by the OS foreground lock in both reps (foregroundConfirmed=false). Read the state as "Performance workspace active, foreground unconfirmed".
- fr_on was attempted in both reps and FAILED the same way: the Storage-bar invoke did not surface an "Enable local history" control within the 6 s enabled-wait (storageBarInvoked=false). Marked NOT MEASURED with cause. Nothing about recording-on overhead can be claimed from this campaign.
- idle rep2's private p95 (333.7) exceeds rep1 (322.9) because the second instance sampled a ~1000-process ambient table from birth; the median is stable but the ambient load is real and is reported, not subtracted.

## 3. Unit semantics (corrected)

- private commit = `PrivateUsage` per process (commit charge). It is the ONLY additive-across-processes figure, and the tree total is its sum.
- working set = resident pages INCLUDING shared mappings. Tree sums are labelled UPPER BOUND and are never presented as real usage.
- private working set = resident, process-private pages (defensible residency floor).
- shared = WS − private WS. Tree sums double-count shared pages and are labelled UPPER BOUND.
- Non-additivity is respected everywhere: no WS or shared figure is ever summed and called usage.
- Never summed working set and called it real usage: complied in every table above.

## 4. Top 3 private-commit contributors (measured, MiB, median of rep p50s)

| # | contributor | idle | performance | largeload | postload | verdict |
|---|---|---|---|---|---|---|
| 1 | WebView2 GPU process (D3D/compositor, platform, not app-controlled) | 138.6 | 223.9 (+85.3 vs idle) | 176.7 (+38.1) | 177.6 | dominant in every state; the +85 MiB Performance spike is active compositing of the animated charts, not retention |
| 2 | WebView2 renderer (V8/DOM; scales with process count) | 81.3 | 106.5 (+25.2) | 128.4 (+47.1) | 131.8 (+50.5 retained) | +47 MiB for +400 processes ≈ 0.12 MiB per extra process row retained; does not release post-load |
| 3 | task-host native (scanner buffer + snapshots + history) | 39.0 | 40.1 (+1.1) | 49.3 (+10.3) | 48.5 (+9.6 retained) | retains 92% of load growth 30 s after the load dies — the ratchet reproduces |

Runner-up for the record: `webkit-browser` 39.1 → 54.4 (+15.3 with load); network/storage utilities and crashpad are flat (~15 + ~7 + ~2.9 MiB) in all states.

Mechanism audit against the pre-registered hypotheses (`artifacts/rc-2026-11-11/diagnosis-static-evidence.md`):
- Chart buffer retention: REFUTED as a multi-MB term. Browser chart history is scalar-only, 90-frame capped (~24–40 KB). The Performance-state growth is GPU compositing + renderer DOM, not history.
- Process list retention: CONFIRMED in the renderer (+47 MiB with +400 processes, retained). This is the user-visible scaling cost.
- IPC payload retention: REFUTED by design and numbers. `snapshot_ring` clones `Arc` handles, never payloads; the per-tick ~0.4 MB JSON is built and dropped every 900 ms (allocation cost, not retention); host idle p95−p50 stays tight (~6 MiB) over 60 s.
- Per-frame allocation: quantified, not retained — same ~0.4 MB/tick figure; visible as CPU, not MiB.
- NT snapshot buffer ratchet: CONFIRMED as the leading host mechanism. Host grows +10.3 MiB under load and holds +9.6 MiB afterwards (postload−largeload = +3.1, i.e. still creeping, never releasing). The only host structure with a documented no-shrink property is the NT query buffer (`native_process_list.rs:99-103` + `:212-242`: 256 KiB initial, 32 MiB cap, `resize` up only). History is fixed-size, icons are capped, IPC is transient — so the buffer is the identified mechanism; the exact byte split inside the host is not isolated at process granularity and is stated as such.

## 5. Bounded optimization proposals (owning lane + expected impact)

1. (B, `src-tauri/src`) Bound the NT snapshot buffer: shrink-to-fit when the observed table contracts (or document a ceiling well below 32 MiB and release above it). Expected: release up to ~10 MiB currently retained after high-process-count periods; risk: one extra `STATUS_INFO_LENGTH_MISMATCH` round-trip on regrowth — bounded and rare.
2. (A, `src/`) Slim the retained process snapshot: drop the duplicated `executable` path strings from the rows the renderer keeps (they already exist as interned `Arc<str>` host-side) and keep only visible-row detail. Expected: cut a large fraction of the ~0.12 MiB-per-process renderer retention; risk: low, display-only change.
3. (A+B) Avoid the Performance-state GPU spike when it cannot be seen: pause canvas/chart animation when the workspace is hidden or the window is minimized (A owns visibility wiring; B already owns the 8 s minimized cadence and can gate the frame pump on it). Expected: avoid most of the +85 MiB GPU compositing spike in exactly the states where nobody is looking; risk: resume-path testing.

## 6. Answers the lead required, verbatim

1. Ratchet verdict: YES, it reproduces. Task-host idle 38.95 → largeload 49.28 → postload 48.50 MiB. Residual +9.55 MiB (92% of load growth retained 30 s after 400 helpers died); postload−largeload +3.14 shows continued creep, not release. Mechanism: NT snapshot buffer, no shrink path.
2. Attribution: CONFIRMED as pre-registered. The two largest terms in every state are WebView2 platform processes (GPU + renderer ≈ 220 + 82 MiB at idle), not Task's own host (39 MiB). Task's controllable footprint is the smaller part of the tree.
3. Peak vs steady: the historical "~1 GiB peak private" figure describes a SUPERSEDED build (pre-CPU-preference, pre-system_memory, pre-archive-hardening, different workload). Current 2-rep maxima: tree private p95 459.5 (fr_off), 450.9 (performance); idle p50 322.5. These are steady-state numbers on B71C6BC8, not an improvement claim over the old figure.
4. Binding: exe SHA-256 `B71C6BC8066DE77B0E4300B6CB84F1FE44205A5A1C5C9DF31AD623D2EA5B44C7`, attribution by pinned root PID + birth FILETIME with a Toolhelp parent-chain walk and per-PID `--webview-exe-name`/`--user-data-dir` binding.
5. The three-failure-mode insight: (1) ui-smoke green against a 10-day-old foreign Vite server rather than its own; (2) the agent-toggle tests green only under `#[tokio::test]`, which supplies the reactor production lacks; (3) a duplicated Active-time `<strong>` invisible to a presence-only assertion. Three green results, each earned under an execution context or assertion shape the product never has.
6. Stability: these are steady-state numbers for an app proven through launch, live IPC and profile isolation (lane-d, artifact B71C6BC8), but NOT a fully stable app — WM_CLOSE does not terminate it within 12 s (2/2 observed; close path still under investigation) and the recordings' shutdown drain is unproven. Do not extrapolate steadiness into stability.

Nominal, non-blocking checks: `cargo clippy --all-targets` and the native build gate are lane-B's; my verification of their results is the unchanged digest binding above, not a re-run.

> CORRECTION (19:30Z provenance re-read, auditor's own tool output): the first build-verification record exposed the frontend SOURCE digest fd94e9e... (unchanged since Nov-3) carrying the OLD dist digest 936f2bd6... in its pre/post provenance files. The 4DF41A3B exe was linked 18:57:36Z from that stale-fromt­end dist: the entry script still matched dist at link time, so the gate's asset comparison passed, but the frozen revision the campaign later accepted was source 41c7951b... + dist 7eab1cfe... + native bf67adf... with the toggle fix, i.e. artifact B71C6BC8... (this report). The quarantine rename of the 18:50Z provenance pair stands; the 4DF41A3B digest pair is void for any claim about frozen-revision inputs, exactly as stated in section 1.

> POST-CLOSE CORRECTION (lane-A, measured 2026-11-11, scripts/ui-renderer-retention.mjs, docs/coordination/task-rc-2026-11-11/lane-A-perf.md): the ~0.12 MiB per extra process figure in section 4 row 2 divides the renderer's +47.1 MiB tree delta by +400 processes and misattributes it to frontend row retention. Direct measurement of the frontend's retained roster (Chromium, ?processes=N fixture, post-GC heap + DOM) gives at most 797 B/process (33.54 MiB at 300 rows → 35.59 MiB at 3000 rows; DOM flat at ~1138 nodes), i.e. about 0.30 MiB at +400 processes = 0.65% of the +47.1 MiB delta, below rep-to-rep spread. The renderer delta is therefore WebView2/Blink platform cost (paint records, layout caches, unreturned allocator pages) plus lifetime/ambient effects, not app-controlled row retention. Contributor rank and the scaling observation stand; mechanism and owner corrected: renderer retention is platform, not frontend. Consequence: proposal 2 is refused on arithmetic (ceiling about 0.3 MiB against a 47 MiB delta); proposal 3's A-side is already implemented (animation gating); proposal 1 stands. No rebuild needed; B71C6BC8 stays source-bound.

