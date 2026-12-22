# Task — Independent system-memory parity and collection-window qualification

**Date:** October 31, 2026. **Host:** Windows 11 23H2 (10.0.22631.6199), 12 physical cores, 24 logical processors. **Status:** implemented, executed on Windows, full regression verification passed.

## Ownership and scope

This is a separately owned, opt-in, read-only **acceptance diagnostic**, not an alternative sampler. Production monitoring code, WebView2/GUI, agent MCP and authorization, process control, native footprint/retention, and the isolated IFEO recovery worktree are explicitly **out of scope and unchanged**.

New files owned by this lane:

- `src-tauri/src/bin/task-system-memory-parity.rs` — Rust diagnostic executable.
- `docs/system-memory-pdh-evidence-2026-10-31.jsonl` — **actual saved ten-sample Windows run** including configuration, per-sample measurements, and computed summary (not synthetic).
- `docs/system-memory-pdh-strict-evidence-2026-10-31.jsonl` — actual separate **eight-sample strict qualification run**, with `completeReferencePass: true` and process exit code 0.
- This technical handoff.

The diagnostic includes Task's exact `performance_metadata.rs` Win32 collector source as a private Rust module using `#[path]`. No Rust library visibility/API expansion was made. It compares the same production `GlobalMemoryStatusEx` physical-memory and `GetPerformanceInfo` system-counter semantics to a separately opened Windows PDH query. The query contains six optional counters: available bytes, committed bytes, commit limit, cache bytes, paged pool, and nonpaged pool.

The first five categories *except cache* are scored as like-for-like comparisons. **Cache Bytes is deliberately not scored**: `PERFORMANCE_INFORMATION.SystemCache` and `\\Memory\\Cache Bytes` use distinct cache accounting scopes, and Task Manager's cached RAM has additional standby/modified semantics. Even a large cache difference is not proof of a collector defect.

## Reproduction

From the canonical Task checkout:

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --bin task-system-memory-parity
cargo check --manifest-path src-tauri/Cargo.toml --bin task-system-memory-parity
cargo run --manifest-path src-tauri/Cargo.toml --bin task-system-memory-parity -- --samples 15 --interval 1000
cargo run --manifest-path src-tauri/Cargo.toml --bin task-system-memory-parity -- --samples 8 --interval 1000 --require-complete
```

CLI bounds: 3–120 samples, 250–5,000 ms interval. No elevation, process termination, registry changes, Task GUI interaction, new background agent, or on-disk telemetry is performed by the executable itself. JSONL is printed to stdout; this report's evidence files were **explicitly saved after live runs**. A failed PDH counter is unavailable, not zero. Oversized, negative, nonfinite, or fractional byte values are refused. Reported quantiles use Type-7 interpolation.

**`--require-complete` is a fail-closed coverage/consistency gate**, not an invented global error threshold. It requires all physical-capacity samples, all five like-for-like PDH fields on every sample, no observed physical capacity change, an exact commit-limit match, and maximum native/PDH sampling-midpoint skew no greater than 250 ms. The diagnostic prints `completeReferencePass` in its summary and exits nonzero when strict qualification fails. Dynamic memory samples may legitimately differ across their observation windows; this flag does not assert exact equality or substitute for graphical Task Manager acceptance.

## Pairing methodology

**Initial run:** queried Task's two native memory APIs consecutively, followed by PDH. On this workstation, `GetPerformanceInfo` took approximately 20–60 ms, leaving the very cheap `GlobalMemoryStatusEx` reading unnecessarily far from its available-RAM reference.

**Revised run:** reads physical RAM, immediately collects PDH, then reads performance counters and immediately collects PDH again. It uses the nearest independently collected PDH value for each matching metric. The native/PDH midpoint interval is recorded separately for available memory and performance counters. Thus the physical available-memory measurement is no longer coupled to the latency of the unrelated `GetPerformanceInfo` call.

**Third run:** adds the PDH values immediately *before* and *after* `GetPerformanceInfo` as an observational interval. A native commit/pool value within the observed reference range has an outside-bracket error of zero. This **does not prove** atomic equivalence or assume monotonic values within the window; it provides a more informative discriminator for fluctuating Windows counters.

All runs used debug builds on a workstation with substantial concurrent background load. The measurements are descriptive—not paired randomization, release latency, confidence bounds, or a direct screenshot comparison with Microsoft Task Manager.

## Live observed results

| Metric | Initial asynchronous run (15 samples) p50 absolute error | Closely aligned run (15 samples) p50 absolute error | Final bracketed run (10 samples) p50 absolute error |
|---|---:|---:|---:|
| Available physical RAM | 26,865,664 bytes | **4,096 bytes** | **0 bytes** |
| Committed RAM | 32,022,528 bytes | **720,896 bytes** | **1,296,384 bytes** |
| Commit limit | 0 bytes | 0 bytes | 0 bytes |
| Nonpaged pool | 0 bytes | 0 bytes | 0 bytes |
| Paged pool | 0 bytes | 0 bytes | 0 bytes |
| Cache | excluded, definition mismatch | excluded | excluded |

The apparent available-RAM error fell dramatically when its PDH reference was collected immediately after the native call. That is strong evidence the initial result was influenced by sample timing; because concurrent memory pressure changed, it should not be described as a controlled causal speedup or universally guaranteed equality.

In the **saved final run**, all ten commit-limit, committed-bytes, paged-pool, and nonpaged-pool values were **inside their respective before/after PDH observational ranges** (outside-bracket error 0 bytes, 10/10 per metric). Median available-RAM difference was zero; p95 available-RAM error was ~184,525 bytes. The background workload was not held constant.

Other observations from the final run:

- Physical installed/usable memory reported by the production reader: **137,333,628,928 bytes**; capacity stable during the run.
- Native diagnostic pair duration p95: **42.07 ms**; PDH pair duration p95: **0.235 ms**; maximum source-pair midpoint skew p95: **21.10 ms**.
- The `GetPerformanceInfo` call dominates the native diagnostic duration, not `GlobalMemoryStatusEx`. In **production**, Task samples performance info on an optional ~2.5-second cadence worker rather than on every ~900-ms roster tick, so these standalone values must **not** be misconstrued as production per-frame latency.
- The sample configuration, each raw per-source byte measurement, acquisition duration, timing skew, reference bracket gap and summary are retained in `docs/system-memory-pdh-evidence-2026-10-31.jsonl`.

## Test status

- New binary's Windows/logic suite: **9 passed, zero failed**, including strict-mode failure on missing references, changed capacity, static commit-limit mismatch, or excessive sample skew.
- Existing native library regression suite: **181 passed, zero failed, 32 ignored**.
- Frontend Node suite at last checkout validation: **362 passed, one skipped, zero failed** (other GUI files may be concurrently developed); TypeScript check passed.
- Rust binary `cargo check` passed.
- No writes to `monitor.rs`, `performance_metadata.rs`, agent/IFEO/GUI sources, or Windows registry. No commits or staging were performed in the unborn canonical `main`.

### Strict-mode actual result

The separate **8/8-sample Windows run** passed `--require-complete` with zero failed reference categories and a stable commit limit. Its maximum sampling midpoint skew was **20.88 ms**. Each of commit limit, committed bytes, paged pool and nonpaged pool was within its observational before/after PDH bracket on all eight samples. The available-RAM absolute-error median was **14,336 bytes** and p95 approximately **98,918 bytes**. The complete raw events, independent native/PDH values, and strict verdict are retained in `docs/system-memory-pdh-strict-evidence-2026-10-31.jsonl`.

## What this does and does not close

**Closed for this workstation:** direct native Windows memory-reader parity evidence for available RAM, commit limit, committed bytes, and kernel pools, with independently measured source timing and non-equivalent cache metrics explicitly excluded.

**Still open:** actual Windows Task Manager GUI parity; Task Manager cached/standby/modified memory taxonomy; cross-version testing (24H2/25H2), memory-pressure/hotplug/fault injection, multi-minute and release-build p95/p99, user-visible native WebView2 acceptance, authentic application-group matching, MCP grants/approvals and process actions, IFEO production activation/rollback certification, and packaging.

Related prior independent CPU-time reference: `docs/system-cpu-pdh-parity-2026-10-31.md`. The CPU and memory diagnostic results should remain distinct from Microsoft Task Manager's older per-process CPU Utility calculation.
