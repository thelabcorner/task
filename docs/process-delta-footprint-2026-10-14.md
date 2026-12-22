# Task · Minimum-footprint campaign — process delta transport
Date: 2026-10-14
Status: Implemented in the existing Task working checkout; native desktop rebuild/relaunch still required.

**Latest continuation:** Sparse version-2 scalar masks, one flat array per
changed process, and last-client-observed baselines replace the former
full-metric 18-position tuple and last-native-generation baseline. See
`sparse-process-delta-performance-2026-10-14.md` for updated Windows
benchmarks, 2s/5s refresh evidence, map-free frontend merge timing, protocol
versioning, and active lock / RSS limitations. The earlier numbers below are
retained as historical comparisons, not the final implementation.

## Goals and strict invariants
Reduce Task's substantial native-to-WebView JSON serialization and JS allocations without sacrificing exact PID+Windows creation identity, nullable metrics, recorded evidence, full snapshot fields, stable native ordering, or safe recovery after a missed generation.

## Implemented changes

1. `src-tauri/src/process_delta.rs`: new generation-checked wire envelopes, `{kind:"full",data:Snapshot}` or `{kind:"delta",data:{baseSequence,snapshot,updated,added,removed,order?}}`. Numeric-only process metric changes are encoded as 18-value positional tuples; metadata fields (PID, parent, creation time/token, name, executable) are not retransmitted on ordinary metric updates. A changed identity creates a complete replacement row. All nullable metrics carry explicit nulls; missing values are not treated as measured zero. Full header snapshot carries all system-level telemetry with an empty rows array for deltas. On a changed native enumeration order, exact PID order is transmitted; unchanged order omits the array.
2. `src-tauri/src/monitor.rs`: one preceding Arc-backed snapshot, held only while delta readers remain active. When not requested for 6s or Task is minimized, drop the predecessor. The sampler and history remain independent; no Shell I/O or archive work enters the process sampler. Source publication swaps current/predecessor under consistent short native lock order. Race/missed base generations fall back to full.
3. `src-tauri/src/lib.rs`: registered `get_process_snapshot_delta` without removing the older `get_snapshot_since` API.
4. `src/lib/process-delta.ts`: strict per-PID reconciliation with validation of native generation, changed-row tuples, exact order, removals and additions. A skipped generation or malformed patch throws a resync signal; the polling hook resets the cursor to zero for full recovery. Unmodified process rows retain React object identity.
5. `src/hooks/use-monitor.ts`: consumes the new protocol and reconstructs the latest full in-memory Snapshot for all existing views. Keeps a one-time compatibility fallback for older native binaries that explicitly reject the new command. Never makes a speculative fallback IPC round-trip for unrelated sampler errors.
6. `src/lib/snapshot-index.ts`: also compare cycle-based CPU measurement; full-resync reconciliation now cannot hide an updated cycleCpu.
7. `src/lib/hardware-history.ts`: replaced temporary filtered/mapped arrays in hardwareStats with one scan over the existing point series; no transient per-sensor arrays while calculating chart statistics.
8. `src/hooks/use-visible-clock.ts`: all mounted freshness clocks share a single timer and activity listener. Use the fastest mounted subscriber period, stop when minimized or last subscriber unmounts, wake with actual time on restore.

## Test coverage

Native process-delta tests exercise skipped generations, creation-token changes, changed order, explicit nulls, and empty update fields. A native monitor test verifies the predecessor is not retained without a reading frontend and drops when readers disappear. Frontend tests exercise exact PID+creation token replacements, reordered/add/remove leaders, mismatch rejection, full resync, null semantics and React identity. A separate clock test checks timer sharing and minimized lifecycle. Existing original tests are retained.

## Comparative synthetic serialization measurement

The explicit ignored native benchmark `cargo test --lib benchmark_delta_wire_size -- --ignored --nocapture` constructs synthetic changed metrics with unchanged process identities and executable paths. Initial native debug measurements before removing the extra temporary live-ID HashSet:

| Processes | Full JSON | Delta JSON | Serialized bytes reduced | Delta build (Rust debug) |
| ---: | ---: | ---: | ---: | ---: |
| 1,000 | 507,073 | 79,362 | 84.35% | 1,221 µs |
| 5,000 | 2,544,674 | 396,963 | 84.40% | 7,791 µs |
| 20,000 | 10,229,774 | 1,612,063 | 84.24% | 32,135 µs |

These numbers are a *specific synthetic workload*, **not** a whole-app 84% memory or CPU reduction; percentages will depend on native cadence versus renderer cadence, process churn, and how often full resyncs are required. Rust debug timings are not release/actual WebView2 transport measurements. A follow-up benchmark after eliminating the HashSet is available through the same ignored test. No changes to process-control authorization or archival format.

Follow-up single-run debug measurement after eliminating the extra O(P) live-ID
HashSet: **993 µs** (1k), **5,187 µs** (5k), **26,245 µs** (20k).
Serialization bytes were unchanged. This is a single diagnostic run, not a
controlled A/B throughput claim.

### Live Windows native sampler measurement

`cargo test --lib benchmark_live_process_delta_transfer -- --ignored --nocapture`
ran actual read-only process enumeration and compared the compact envelope
against full JSON for the **same native snapshot generation**. The source is
the actual Windows native sampler; WebView2/IPC parsing/React were not measured.

| Generation | Observed processes | Delta JSON bytes | Full JSON bytes | Reduction |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 862 | 105,994 | 465,296 | 77.2% |
| 3 | 857 | 52,755 | 462,941 | 88.6% |
| 4 | 848 | 56,224 | 458,180 | 87.7% |
| 5 | 850 | 56,840 | 459,310 | 87.6% |
| 6 | 855 | 59,346 | 462,492 | 87.2% |

The first transition experienced more metadata churn. Four subsequent
consecutive generations saved **87.2–88.6%** of JSON payload, in this
particular 5-generation live observation. This is *real source data* but still
not evidence of a matching whole-process RAM or CPU reduction. The retained
predecessor is released while the native app is idle or minimized.

## Current validation results

- **155 Rust tests passed, 29 intentionally ignored**, zero failures.
- Strict Clippy (`-D warnings`) passed. Rust formatting passed after a
  one-line module-order correction.
- **288 Node tests passed**, zero failures, including new process-delta,
  clock-sharing, exact-creation-token and counter-null regressions.
- Strict TypeScript compilation and the production frontend build passed.
- Processes UI browser smoke passed, including virtualized rows, column
  interactions, selection and persistence (browser preview rather than native
  delta transport).
- Headless Flight Recorder UI smoke still fails its pre-existing historical
  Devices expectation at `scripts/ui-flight-recorder.mjs:198` (0 versus 4
  matched rows). This test is not evidence of a native delta failure.
- The general headless `test:ui` reached its native-fixture sparkline phase
  but timed out at `scripts/ui-smoke.mjs:759`, expecting exactly one startup
  CPU sparkline sample in the filling phase. That particular legacy fixture
  remains unresolved; do not describe the full GUI smoke suite as passing.
- The five-generation live Windows transport benchmark passed, as did strict
  Rust formatting and Clippy after the final instrumented benchmark was added.

## Remaining verification / follow-ups

- Actual rebuilt native Task + WebView2 IPC comparison under steady 1000–5000 processes, with Rust serialization CPU, bytes per sample, WebView JS parse/commit, GC pressure, per-process private commit, sampling p95, and sampler under-load latency. Do not infer from synthetic bytes alone.
- Production/native UI action smoke across restarts and minimize/restore. Browser process UI preview regression is useful but does not exercise the actual native delta command.
- Consider a delta-mode total fallback threshold on very high churn if measured delta preparation plus serialization becomes more expensive than full serialization; use real benchmarks, not hypothetical thresholds.
- Profile hardware sensor chart retention and array allocations before replacing retained object point history with typed arrays; preserve timestamps, null gaps and chart continuity.
- Keep Flight Recorder independent and accurate. The icon cache continues to be shared with live/recorded process rows; no icons are embedded in the compressed archive.

See `docs/minimum-footprint-audit-2026-10-14.md` and `docs/shared-process-icon-cache-2026-10-14.md` for previous implementation phases.
