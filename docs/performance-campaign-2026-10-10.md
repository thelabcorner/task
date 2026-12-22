# Task · Data-plane and responsiveness campaign
Date: 2026-10-10
Project: C:\Users\slooshied\WebstormProjects\task

## Objective

A system monitor is useful precisely when the operating system is struggling. Priority is bounded worst-case control latency, not maximum polling rate or aesthetic frame rate. The UI must retain last-known data, accurately signal staleness, and avoid head-of-line blocking by diagnostic enrichment.

## Current component boundaries

1. **Windows collector thread** — sysinfo bulk snapshots at approximately 900 ms; process rows in an Arc-backed immutable slice; cache immutable name/executable metadata by (PID, start-second) and prune each generation. A short RwLock publishes only the latest Arc snapshot, never a backlog.
2. **Optional diagnostics worker** — fixed-capacity history (360 frames) and top-8 CPU/I/O leaderboards. Nonblocking, capacity-one channel; a full queue drops optional history, not essential samples.
3. **Command bridge** — sequence-aware get_snapshot_since avoids identical resends, while get_history is independent. Tauri serialization still scales linearly with returned rows. Blocking Windows process-control APIs execute through spawn_blocking.
4. **Process safety** — selected PID and coarse timestamp are checked to acquire exact Windows FILETIME ticks as a **decimal string** (never a lossy JS number). Termination uses that exact token against the creation time of the same opened Windows kernel HANDLE. Standalone task-rescue.exe can inspect/terminate using exact tokens without a WebView. **Initial same-second PID reuse before token acquisition is still a release blocker.**
5. **Frontend state** — snapshots reconciled with structural sharing: previous rows indexed by numeric PID, creation time separately verified, directly compared metrics, reuse unchanged object references. No concatenated identity strings on this hot path. Async polling cannot overlap.
6. **Frontend view index** — per-sample PID-keyed map and stable PID/start tokens; O(n) reconciliation while order held, O(n log n) sort only on permitted re-rank. Default order stable; optional 5-second and live re-ranking; pointer/keyboard hold defers automatic jumps. Syntax supports bounded structured predicates.
7. **Tree and virtual view** — parent-child ancestry built with numeric PID lookups, iterative traversal, cycle defense, collapse suppression, and ancestor closure. @tanstack/react-virtual only mounts viewport rows with overscan=8. Creation-time key survives stable moves.
8. **Visual status** — freshness clocks are leaf components; updating status time never re-renders the 20,000-row App view. Main interface follows Task STYLE_GUIDE, dark and light zinc variants.

## Complexity and failure boundaries

| Hot operation | Current complexity | Critical caveat |
|---|---|---|
| Windows process enumerate/metrics | O(P) plus OS query time | Can still block on provider / driver; separate worker not a separate process |
| Metadata cache lookup/prune | Expected O(P), O(P) live memory | Cache keyed by coarse start time; exact identity needs separate token |
| Publish latest native sample | O(1) Arc swap under short lock | Reader still pays O(P) serialization |
| Clone snapshot for command | O(1) Arc clone | No zero-copy WebView transport |
| Native optional history | O(P*K), fixed K=8, separate worker | Overload may intentionally drop history frames |
| Browser deserialize/update | O(P) every new sample | Future incremental protocol and changed-row vectors |
| JS identity reconciliation | Expected O(P), O(P) temporary map | Input data may cause GC pressure at huge P |
| Stable-order view refresh | Expected O(P) | Still performed on JS main thread |
| Explicit sort or live sort | O(P log P) | Unsafe to force constant ranking under overload |
| Build ancestry and flatten tree | Expected O(P), O(P) memory | No recursion-stack overflow; parent PID semantics depend on OS sample |
| Render visible rows | O(V + overscan) DOM nodes | Total model/transport still O(P) |

P means number of system processes. V means visible process rows. All big-O statements cover Task's in-memory work; they do not upper-bound opaque Windows API time or browser GC.

## Measured evidence (Windows x64, Node 24.21.0)

Same-process alternating A/B, 55 iterations per variant after warmup, against the **original composite-string key reconciliation** versus the optimized numeric-PID map and direct metric comparisons. Source: scripts/bench-reconcile.mjs.

| Processes | Original median | Optimized median | Ratio | Original p95 | Optimized p95 |
|---:|---:|---:|---:|---:|---:|
| 2,000 | 1.295 ms | 0.126 ms | 10.28× | 2.476 ms | 0.203 ms |
| 20,000 | 15.840 ms | 1.993 ms | 7.95× | 21.524 ms | 3.303 ms |
| 50,000 | 43.715 ms | 5.161 ms | 8.47× | 58.091 ms | 8.108 ms |

These are **algorithm microbenchmarks**, not whole-app efficiency or GUI user-interaction p99; no confidence intervals, cross-host validation, load stress, or long-duration leak checks yet. There is ordinary JIT/GC/run variance.

Other observed evidence:
- Separate 20,000-row **stable view-index** experiment (`scripts/bench-index.mjs`, 80 timed passes after warmup) compared numeric PID-keyed indexing against a string-composite identity baseline: **3.682 ms versus 14.537 ms median**, approximately **3.95×** better in that operation; p95 **5.624 ms versus 20.205 ms**. The baseline is a simple reference rather than an independent complete application.
- Headless Chrome browser-only preview (synthetic) at 1440×900: 240 processes -> 19 mounted process rows, including after scrolling.
- 20,000-process synthetic preview -> 19 DOM process rows, initial mount approximately 431 ms and single search update approximately 78 ms in one run. These are end-to-end test harness timings, not repeatable p99 SLO certification.
- Five-minute fixed-capacity native history operates out of the critical collection thread via a one-slot nonblocking queue.
- Independent task-rescue.exe built and executed `list 5` and `inspect PID` successfully. No termination was attempted.

## Prioritized next architectural gates

**P0 — Native under-load certification.** Instrument render input-to-paint, process selection, Ctrl K search, right-click context menu, Delete-to-broker-dispatch, cancellation, process sample age and memory (private commit / true working set). Stress CPU 100%, memory faults, process churn, high I/O latency, GPU contention, and ISR/DPC episodes separately. Compare Task, Windows Task Manager, Process Explorer in identical workloads without claiming superiority from a synthetic web test.

**P0 — Close the GUI's initial selection-identity gap.** Stop using second-resolution PID/start for initial exact-token association. Options include bounded asynchronous extraction of precise creation ticks when processes first appear, captured via a separate low-priority metadata provider, and/or supported NT sequence identity where available. Never allow privileged termination based solely on a coarse identity.

**P1 — Priority-separated native control broker.** Independent process with narrow authenticated protocol and no permanent elevation unless expressly invoked. Keep a standalone minimal rescue CLI; avoid blocking the UI/sampler on Windows API calls. A *separate thread* does not protect against the entire Tauri host crashing.

**P1 — Adaptive sampling and fault containment.** Instrument collection duration distributions and drop/skip optional providers, avoid overlapping samples, and isolate long-running native provider calls outside the critical collector. Do not raise to real-time scheduling class.

**P1 — Incremental native-to-WebView transport.** Profile current JSON serialization/parse and memory allocation before introducing shared memory. Candidate protocol: sequence/generation, process create/delete, changed-metric field masks, metadata dictionary ids, typed arrays, latest-snapshot semantics, full snapshot resync after missed generations. Handle producer buffer lifetime and full-resync correctness transactionally.

**P2 — Native view-index protocol.** Migrate large-N sort/filter to Rust/worker only if observed UI p99 demands it. Keep stable ordering, keyboard selection and Tauri API compatibility. Confirm update cost does not exceed current O(P) JS at normal P≈100–500.

**P2 — Sysinternals depth.** ETW process lifecycle, thread/module/handle inspection, job objects, environment, signature verification, services, GPU/network metrics, deeper lineage. Diagnostics should remain opt-in and off the critical sampler lane.

**P2 — Release readiness.** Signed packages, exact-identity safety regression matrix, Tauri command authorization, crash/restart recovery, >24h memory/leak tests and accessibility parity in light/dark.

## Commands

- `pnpm test` — deterministic JavaScript correctness / structural-sharing tests.
- `pnpm build` — TS strict and Vite release assets.
- `pnpm test:ui` — Chrome synthetic 240/20k UI smoke and screenshot capture.
- `node scripts/bench-data.mjs` — algorithm medians/p95.
- `node scripts/bench-reconcile.mjs` — old-vs-new numeric-key A/B.
- `node scripts/bench-index.mjs` — numeric identity-key view index versus string identity-key reference.
- `cargo test --all-targets` — native library and independent CLI tests.
- `cargo clippy --all-targets -- -D warnings` — Rust lint gate.
- `cargo build --bin task-rescue` — independent recovery executable.
