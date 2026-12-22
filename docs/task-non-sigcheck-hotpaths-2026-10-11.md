# Task non-Sigcheck hot-path optimization — 2026-10-11

## Scope and measured priority

This campaign explicitly **does not change the Sigcheck or VirusTotal implementation**. It investigates the Windows process sampler, supporting system-wide counters, per-process metadata, and the frontend number-formatting data path. All edits are in the actual local Task repository. Benchmarks on this machine are comparative evidence, not universal throughput guarantees.

The baseline sampler called `sysinfo::System::refresh_processes_specifics(ProcessesToUpdate::All, true, ...)` each 900 ms, then separately called `NtQuerySystemInformation(SystemProcessInformation)` and `GetPerformanceInfo`. Under a high-process-count Windows workload it repeatedly exceeded the sample budget.

### Measured starting costs (16 warmed observations, ~911 processes)

| Stage | Median | P90 | Max |
| --- | ---: | ---: | ---: |
| `sysinfo` full process refresh | 2475.351 ms | 6034.618 ms | 7257.787 ms |
| Single native process enumeration | 114.483 ms | 161.934 ms | 257.394 ms |
| `GetPerformanceInfo` counters | 176.401 ms | 307.372 ms | 508.361 ms |
| Memory refresh | 138.285 ms | 326.813 ms | 396.864 ms |
| CPU refresh | 2.579 ms | 54.215 ms | 758.021 ms |

The measurements were recorded by the ignored `monitor::tests::benchmark_process_sampler_components` test and are **not a paired end-to-end before/after comparison**. The machine's substantial process count and competing workload add tail variance.

## Optimization 1 — replace the Windows sampler's dominant enumeration path

- `src-tauri/src/native_process_list.rs`: extended the existing bounded, validated, single-call native process record with exact FILETIME creation identity, combined CPU time in 100 ns units, cumulative read/write transfer bytes, and virtual memory. Verified x64 ABI field offsets, record size, and live parity against Win32 `GetProcessTimes` / `GetProcessIoCounters`; original rescue enumerator still uses the same record.
- `src-tauri/src/monitor.rs`: the Windows sampler now consumes the existing native all-process snapshot as its primary source. CPU is calculated from cumulative CPU-time deltas normalized to wall elapsed time and logical CPUs, with saturating I/O deltas. Snapshots preserve the existing camelCase IPC schema, immutable `Arc<[ProcessRow]>`, bounded optional history channel, and approximate 900 ms cadence.
- Cache history keyed by **(PID, exact Windows creation ticks)**, not PID alone. A recycled PID never inherits prior CPU/I/O. Exiting PIDs are reclaimed each tick.
- Retain original `sysinfo` sampler for other platforms and as an automatic Windows fallback after three consecutive native snapshot failures, because Windows native record layouts are version-sensitive.
- `src-tauri/src/process_metadata.rs`: fast metadata lookup accepts exact creation ticks when used by the native sampler, closing the within-one-second PID reuse window in path enrichment. Existing public second-resolution path lookup remains unchanged for unrelated callers.
- The native path lookup scan resolved **854 of 861 images in 33.125 ms total**, 38.486 µs per process in that one local test. Inaccessible paths remain absent rather than guessed and are retried at a bounded cadence.

### End-to-end native sampling evidence

| Trial | Scope | Median full sample | Highest observed |
| --- | --- | ---: | ---: |
| First native sampler trial | 10 ticks, ~891 processes | 207 ms | 1035 ms |
| Second trial after decoupling optional system counters | 10 ticks, ~902 processes | **166 ms** | **275 ms** |

These two trials are small and **not controlled paired trials**. The median change between them was 19.8%; the maximum is particularly sensitive to scheduler load. Compared with the *earlier process-refresh stage alone*, the final native full-tick median is approximately 14.9× smaller (2475/166), but the two measurements represent different scopes and loads. Do not describe this as a proven end-to-end 14.9× speedup.

### Optimization 2 — decouple optional system diagnostics

- `src-tauri/src/performance_metadata.rs`: introduced `GlobalMemoryStatusEx` via a fixed-size native struct, with a validation test. Current physical RAM totals/availability still update at **every process tick**.
- `src-tauri/src/monitor.rs`: `GetPerformanceInfo` now runs in an independent optional worker approximately every 2.5 seconds. The sampler reads only the last available small counter structure. Global handles, threads, commit and pool fields can therefore be up to several seconds old; their absence is represented as `None` initially or if unavailable.
- If the optional worker cannot spawn, the sampler falls back to synchronous counter refresh. If `GlobalMemoryStatusEx` fails, RAM falls back to `GetPerformanceInfo`, then to `sysinfo`.

This separates the high-fidelity roster/CPU/RAM path from lower-frequency process-wide diagnostic totals instead of allowing one slower API to delay every sampling tick.

## Optimization 3 — reuse frontend locale number formatters

- `src/lib/unit-preferences.ts`: replace per-call `Number.toLocaleString("en-US", { ... })` with three immutable `Intl.NumberFormat` objects corresponding to all original precision combinations. Memory, throughput, disk and graph values retain byte-for-byte identical formatting.
- `scripts/bench-number-format.mjs`: deterministic A/B (5000 inputs; 10 measured trials) with built-in exact output comparison:

| Formatter | Median, 5000 values | P90 |
| --- | ---: | ---: |
| Original `toLocaleString` per value | 252.785 ms | 289.301 ms |
| Reused `Intl.NumberFormat` instances | **6.303 ms** | 31.066 ms |

**40.11× median component speedup**. This is a Node/V8 microbenchmark; it is **not a 40× application framerate improvement**. An independent `tests/unit-format.test.mjs` verifies parity across 2,000+ additional seeded/boundary values for every supported size and rate mode.

## Other measured paths deliberately left intact

- Process reconciliation is already structurally shared: `node scripts/bench-reconcile.mjs` reports 2000-row median 0.254 ms, 20,000-row median 4.651 ms, 50,000-row median 11.632 ms for the optimized implementation.
- `node scripts/bench-data.mjs` (20,000-row synthetic workload) reports median sort 10.076 ms, structured stable update 8.122 ms, ancestry traversal 17.591 ms, and snapshot structural sharing 2.859 ms.
- These are synthetic JS benchmarks, not UI frame times; they do not justify unmeasured large UI rewrites. The current process table already uses virtualization, memoized derived data, and bounded reconciliation.
- Port discovery is lazy, asynchronous, and throttled; independent GPU and other system panels already have specialized sampling paths. Those systems were not changed without more specific profiling evidence.

## Reproduction and verification

From `task/src-tauri`:

```powershell
cargo test --lib --quiet
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test --lib benchmark_process_sampler_components -- --ignored --nocapture
cargo test --lib benchmark_native_process_image_resolution -- --ignored --nocapture
cargo test --lib benchmark_native_sampler_publish_latency -- --ignored --nocapture
```

From `task`:

```powershell
node scripts/bench-number-format.mjs
node scripts/bench-reconcile.mjs
node scripts/bench-data.mjs
pnpm test
pnpm run build
node scripts/ui-processes.mjs
```

At this stage the focused native identity/time/I/O/parity and live sampler tests, complete Rust library suite, Clippy, formatting, TypeScript/Vite production build, Node unit tests, and processes UI smoke have passed. The frontend build retains its existing >500 kB main-chunk warning.

## Next measurements worth funding

If a process-count-agnostic utilization source is required for tens of thousands of processes, measure native query allocation/Unicode materialization separately from kernel query cost. Evaluate frontend WebView main-thread scripting and IPC transfer with realistic 1000–5000 process snapshots in Playwright before altering process list state or introducing payload deltas. GPU, disk and port backends need their own precise trace evidence before changing sampling frequencies. Preserve exact-process identity and do not sacrifice observability for a synthetic benchmark win.
