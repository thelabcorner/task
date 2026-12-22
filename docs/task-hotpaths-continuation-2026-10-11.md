# Task performance continuation — 2026-10-11

## Scope and provenance

Task's non-Sigcheck hot-path campaign continues from [task-non-sigcheck-hotpaths-2026-10-11.md](task-non-sigcheck-hotpaths-2026-10-11.md). The OpenFork OXP remember/session search returned no additional matching indexed sessions; the live checked-out source and prior local performance report were reconciled directly. **Sigcheck and VirusTotal were deliberately left unchanged.**

Baseline had already replaced a multi-second `sysinfo` all-process refresh with a native Windows snapshot (prior median 166 ms end-to-end sampler in one short run) and pooled `Intl.NumberFormat` instances. This round focused on remaining high-leverage runtime and renderer costs, with a strong preference for measured changes over speculative feature rewrites.

## Win32 process enumeration: retain the native kernel-query buffer

### Finding

`native_process_list::snapshot()` allocated a new 256 KiB buffer for every call. On a system with ~900 processes and many threads, `NtQuerySystemInformation(SystemProcessInformation)` frequently returned `STATUS_INFO_LENGTH_MISMATCH`, causing multiple kernel round trips and growing allocations **every sampler tick**. The parsed buffer can exceed 2 MiB on this workload.

### Change

Added `native_process_list::NativeScanner`, a sampler-owned, mutable, bounded `Vec<u64>` backing buffer. The native sampler in `monitor.rs` retains this scanner across its approximately 900 ms ticks. On growth the scanner retries within the existing 32 MiB maximum, retaining the old NT error and malformed-pointer safeguards. `snapshot()` remains a stateless, externally compatible one-shot helper for rescue and diagnostics. No global scanner mutex, additional thread, or cross-caller lock contention.

The exact process creation identity and CPU/I/O kernel-counter parity checks remain in force. Tests cover a second scan of the same process and pointer reuse when the allocation does not grow. Under concurrent process surges a larger backing allocation is legal and expected.

### Live A/B evidence

`cargo test --lib benchmark_reusable_native_scanner_vs_fresh_buffer -- --ignored --nocapture`

Fourteen alternating **fresh vs reused** native enumerations on this Windows 11 machine, ~923 processes:

| Metric | Fresh query buffer | Reused scanner |
| --- | ---: | ---: |
| Median enumeration | 100.671 ms | **58.555 ms** |
| Largest observed | 113.406 ms | **73.123 ms** |

Median reduction **41.83%**, approximately **1.72×** in this bounded experiment; cached backing allocation **2,201,280 bytes**. This is native process enumeration only, not a paired application-level throughput result.

Ten full live sampling ticks after the change: approximately **924 processes**, **75 ms median**, **614 ms maximum**. The maximum includes cold startup effects and system contention, not an established p99. The earlier 166 ms run used a different workload; do not treat their ratio as a controlled end-to-end speedup.

## Production React was accidentally shipping in development mode

### Root cause

The build host's environment had `NODE_ENV=development` even when invoking `pnpm run build`. Although Vite reported `mode=production`, its generated JavaScript bundled React `jsxDEV` and development-only prop/DOM diagnostics. Chrome CPU profiles of the 20,000-process stress fixture found much of the main-thread cost in the development React runtime. The previous minified main bundle weighed **639.17 kB** (gzip **184.18 kB**) and contained hundreds of `jsxDEV` references across chunks.

### Changes

- `scripts/build.mjs`: cross-platform Node build driver invokes the project's exact installed `tsc` and Vite entrypoints with **`NODE_ENV=production` and `BABEL_ENV=production`**, removing inherited `VITE_USER_NODE_ENV`. No `cmd.exe`/`export` platform dependence.
- `package.json`: `build` now uses that driver. `src-tauri/tauri.conf.json` already runs `pnpm build` for Tauri's release packaging, so the fix reaches the actual desktop release path.
- `scripts/assert-release-runtime.mjs`: fail-closed build check scans every emitted JS chunk and rejects `jsxDEV`. `tests/release-runtime.test.mjs` covers missing artifacts, valid production JS, and injected dev-only chunks.
- `scripts/bench-webview-processes.mjs`, `scripts/profile-webview-cpu.mjs`: headless Chromium workload/profile harnesses support `TASK_BENCH_PRODUCTION=1` against the exact built `dist` output. The performance harness records frame gaps, long tasks, mounted row count, heap use and CDP script/task duration deltas.
- `scripts/ui-processes.mjs`: supports `TASK_TEST_PRODUCTION=1` to run the existing navigation/column/virtualization stress test against release assets.

The corrected main bundle is **404.99 kB** (gzip **123.15 kB**); reductions of **36.64% raw** and **33.14% gzip**. Verified **zero `jsxDEV` matches among 17 emitted JS chunks**. The >500 kB main-chunk build warning also disappeared.

### Browser measurements

Chromium was run headless on the same Windows machine at 1440 × 900 with `?processes=20000`. The preview creates synthetic snapshots, and the table virtualizer maintains approximately 31 DOM rows. **This is a browser-only stress proxy, not an actual WebView2 IPC serialization measurement.**

| 20,000-process workload | Misconfigured release build | Corrected production build (first trial) | Corrected production build (repeat) |
| --- | ---: | ---: | ---: |
| JS heap observed | 79.4 MB | **35.3 MB** | **35.3 MB** |
| 95th-percentile frame gap | 33.2 ms | **16.8 ms** | **17.0 ms** |
| Long tasks in ~5.5 s | 10 | **0** | **2** |
| Slowest long task | 294 ms | none | 79 ms |
| Virtualized DOM rows | 31 | 31 | 31 |

JS heap reduction approximately **55.5%** in the measured runs; frame p95 near normal 60 Hz cadence. Long-task counts vary between short repeated trials, so do not claim the release can never stall. Performance is sensitive to antivirus, power state, GC and the workload. The repaired production build remains substantially leaner by both structural evidence and repeated browser measurements.

A separate development-server CPU profile is useful for finding source-level callbacks but is not evidence of the actual shipped runtime. The release-profiled build exposed a small amount of application/data-plane and garbage-collection cost, without React's development validation burden.

## Data correctness: immutable row reconciliation now includes native counters

`snapshot-index.ts` previously skipped seven native optional fields during equality checks. As a result, a row with unchanged CPU, memory and transfer bytes could retain stale thread count, handle count, priority, session, page faults and peak memory. The equality predicate now compares every field defined in `ProcessRow`, including cumulative I/O totals; new regression coverage checks each field and transitions from measured values to null/undefined. This is a fidelity fix, not a demonstrated speedup.

## Other monitor inspection

Windows WDDM was examined without changing it: real PDH counter probe resolved two adapters, and the complete read/decorate call took **19.765 ms** in one trial. It already operates on an independent ~1500 ms worker rather than the process sampler; no basis to alter its cadence or architecture yet. The ports monitor is lazy and independently paced; no changes were made without measurement.

## IPC JSON serialization cost: bounded experiment and rejected optimization

Added ignored `monitor::tests::benchmark_snapshot_json_payload` to serialize complete, synthetic process rows through the same `serde_json::to_vec` serializer family used at the Tauri boundary. This intentionally includes full optional process counters rather than assuming that only CPU/memory are transmitted. These timings are **Rust debug/test builds**, not a release-mode or WebView2 IPC benchmark.

| Process rows | JSON bytes | Unoptimized dependency median | Optimized `serde_json` dependency median |
| --- | ---: | ---: | ---: |
| 1,000 | 424,594 | 18.625 ms | 17.302 ms |
| 5,000 | 2,128,495 | 96.104 ms | 83.154 ms |
| 20,000 | 8,630,292 | 490.797 ms | 386.671 ms |

The selective `[profile.dev.package.serde_json]` setting increased dependency rebuild costs substantially and improved the typical 1,000-row case by only about **1.3 ms**. Release builds already optimize dependencies. **This experimental Cargo change was reverted** rather than burdening normal developer build latency for modest component gains. Actual webview transfer cost and post-parse JS work remain unmeasured; the payload sizes are the main useful signal for a future compact protocol.

## Reproduce

From the Task repository root:

```powershell
pnpm test
pnpm run build
# Must succeed even if the caller exported NODE_ENV=development:
$env:NODE_ENV = 'development'; pnpm run build
$env:TASK_BENCH_PRODUCTION = '1'; node scripts/bench-webview-processes.mjs 1000,5000,20000
$env:TASK_BENCH_PRODUCTION = '1'; node scripts/profile-webview-cpu.mjs
$env:TASK_TEST_PRODUCTION = '1'; node scripts/ui-processes.mjs
```

From `task/src-tauri`:

```powershell
cargo test --lib --quiet
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test --lib benchmark_reusable_native_scanner_vs_fresh_buffer -- --ignored --nocapture
cargo test --lib benchmark_native_sampler_publish_latency -- --ignored --nocapture
cargo test --lib benchmark_snapshot_json_payload -- --ignored --nocapture
```

Local validation: Rust **105 passed, 21 ignored**, frontend **168 tests passed**, Clippy and formatting passed, build generated correct React production runtime and passed built-output verification, and production-mode Processes UI smoke passed. The optional real WDDM test passed.

## Next highest-impact hypothesis, not yet implemented

Instrument the **actual desktop WebView2 IPC** boundary under realistic ~1000–5000 process snapshots. Separately measure Rust snapshot serialization, IPC transfer, webview parsing, reconciliation and React commit cost. A compact per-process delta protocol might reduce bytes, but must first be justified by these measurements and must preserve full-field availability semantics, immutable row identities, PID creation-time checks, resynchronization after skipped updates, and startup/teardown behavior. No delta transport is claimed or deployed in this campaign.
