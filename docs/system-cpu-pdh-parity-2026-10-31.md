# Task — independent native system CPU/PDH parity qualification (2026-10-31)

## Scope and non-overlap

The new **read-only, opt-in** diagnostic is `src-tauri/src/bin/task-system-cpu-parity.rs`. It reuses Task's *production* `src-tauri/src/native_cpu.rs` implementation as a private path module within the **separate executable**, without modifying the production sampler, MCP bridge, UI, native footprint lane, IFEO ownership worktree, or OS/registry settings.

The canonical checkout is `/webstormprojects/task` (main has no Git commits); a separate, active `/webstormprojects/task-ifeo-lane-20261031` checkout has its own `task-ifeo-isolated` branch and unfinished tracked changes. This parity lane **does not access or modify** IFEO registry state.

## Problem addressed

The October 13 document correctly distinguished *CPU time* from *frequency-weighted CPU Utility* but had no quantitatively paired system-level comparison of the native NT CPU-time algorithm to the independently provided Windows PDH counter. This prevents confidence in like-for-like Task Manager system CPU measurements.

The diagnostic reads, as separate metrics:

- **Task native system CPU time:** the exact `NativeCpuSampler` path, processor-group-aware, computing busy/capacity from NT kernel/user/idle time
- **Reference system CPU time:** PDH `\\Processor Information(_Total)\\% Processor Time`
- **Non-equivalent companion:** PDH `\\Processor Information(_Total)\\% Processor Utility`, preserved separately, never substituted for Time

Both counters are queried in one bounded CLI process, with **no** new Task production collector or time source. Calls are sequential, not perfectly simultaneous. Each sample records native/PDH midpoint skew and duration, native source logical-processor count, and source timestamps for future frame correlation. Baselines are warmed up before comparisons. Invalid/unavailable data remains null, and results report valid pair count and unpaired observations.

### Commands

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --bin task-system-cpu-parity
cargo run --manifest-path src-tauri/Cargo.toml --bin task-system-cpu-parity -- --samples 10 --interval 1000 --load none
cargo run --manifest-path src-tauri/Cargo.toml --bin task-system-cpu-parity -- --samples 10 --interval 1000 --load single
cargo run --manifest-path src-tauri/Cargo.toml --bin task-system-cpu-parity -- --samples 10 --interval 1000 --load multi --workers 4
```

The optional CPU burners are local threads owned by the CLI, limited to 8, and stop on teardown. No process termination/elevation, registry change, or per-PID monitoring handles are involved. All output is structured JSONL written to stdout; no telemetry files are silently written.

## Real Windows workstation evidence

Windows machine, 24 logical processors, October 31 2026, **debug builds**, 10 approximately 1-second observations per scenario:

| Scenario | Paired | Native-vs-PDH Time absolute error p50 | p95 | Max | Midpoint-skew p95 |
|---|---:|---:|---:|---:|---:|
| No injected workload | 10/10 | 0.0443 percentage points | 0.1756 pp | 0.2361 pp | 0.447 ms |
| One controlled burner | 10/10 | 0.0639 pp | 0.1152 pp | 0.1192 pp | 0.501 ms |
| Four controlled burners | 10/10 | 0.0355 pp | 0.0844 pp | 0.0931 pp | 0.511 ms |

The *no injected workload* phase does **not** imply an idle machine; unrelated processes were consuming substantial CPU. The test is observational, not an isolated lab. With the four-worker phase, PDH Utility differed materially from Time, as expected; it was **not** scored as an error against time.

Reference measurements also established that Task's existing per-process `task-metric-parity` CLI exactly matched independent Win32 CPU time, cycle time, private working set and total working set for the running `task.exe` across 8 paired samples. A single-thread synthetic process produced small source-timing drift and temporary memory differences while allocations were active, demonstrating why **PID, full-precision creation identity, and time-window matching** are essential.

## Independent per-PID Process V2 parity

The existing `src-tauri/src/bin/task-metric-parity.rs` diagnostic now supports the optional `--pdh-v2` flag. It opens one **PID-qualified Process V2 query** per explicitly selected native process, reading `% Processor Time` and `Working Set - Private`. Targets remain pinned by PID and exact native Windows creation FILETIME so a recycled PID cannot silently become a new comparison target.

```powershell
cargo run --manifest-path src-tauri/Cargo.toml --bin task-metric-parity -- --name task --pdh-v2 --samples 10 --interval 900
cargo run --manifest-path src-tauri/Cargo.toml --bin task-metric-parity -- --self-stress --pdh-v2 --samples 10 --interval 900
```

PDH Process V2 CPU Time sums all logical-processor activity; dividing it by the active processor count gives the same machine-normalized definition used by Task. Unavailable Process V2 counters produce nullable readings, not invented zeroes.

| Exact identity target | Paired CPU samples | CPU absolute error p50 | p95 | Maximum private-working-set difference |
|---|---:|---:|---:|---:|
| Running `task.exe` | 10/10 | **0.00044 pp** | **0.00226 pp** | **0 bytes** |
| Self-profiled CPU-loaded `task-metric-parity.exe` | 10/10 | **0.06659 pp** | **0.09925 pp** | **200,704 bytes** |

The self-profiled diagnostic changes its own allocation state between the NT snapshot and subsequent Win32/PDH reads. A constant 200,704-byte private-memory difference was observed, while the later Win32 and PDH references matched each other. This is consistent with observer-induced timing skew, but the exact cause **has not been proven**. No production memory adjustment or global magic offset was introduced. For the stable Task process, all ten private-working-set readings agreed exactly and NT/Win32 CPU Time agreed at 0 pp error.

This closes an independent, same-PID CPU **Time** reference comparison, **not** a Task Manager 23H2 Processor Utility comparison or app-group parity.

## Interpretation and limitations

- This **closes a bounded quantitative comparison** of NT **system CPU time** against PDH **system CPU time** on this one 24-logical-core Windows machine. It does **not** establish live Windows Task Manager **UI equality**, legacy 23H2 per-PID **Processor Utility**, 24H2/25H2 differences, processor hotplug, >64 logical CPUs, or production p99 latency.
- Source timestamps help correlate later screenshot evidence but are not a guarantee of atomic collection. Quantiles use Type-7 linear interpolation, with no fabricated default zero when input is invalid.
- The machine's background workload varied widely. The p95 values are descriptive of these particular 10-sample scenarios; the method is repeatable and should be extended to longer, release-build and cross-Windows-version runs.
- The production hot path, UI, seven-tool MCP contract and IFEO lane remain unchanged.
- Sources: Microsoft Win32 [performance data](https://learn.microsoft.com/en-us/windows/win32/perfctrs/collecting-performance-data), [Process V2 instance guidance](https://learn.microsoft.com/en-us/windows/win32/perfctrs/about-performance-counters), and [GetProcessTimes](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-getprocesstimes).

## Additional audit correctness hardening

The per-PID diagnostic now uses checked cumulative CPU-time and cycle
subtraction, not saturating subtraction. Counter resets/regressions are
reported as **null/unavailable**, rather than a manufactured 0% reading that
could produce an artificially perfect parity score. PID/FILETIME identity
checks remain mandatory. The new Process V2 path builder rejects pseudo
process PIDs and ambiguous counter-instance delimiters. Independent
regression tests cover both constraints. The production sampler and existing
MCP protocol are unaffected.

## Final checkout verification

- `cargo test --manifest-path src-tauri/Cargo.toml --bin task-system-cpu-parity --bin task-metric-parity`: **14 passed, zero failed, one intentionally ignored** (the optional native sampler microbenchmark).
- `cargo check` for both parity binaries: **passed**.
- `cargo test --manifest-path src-tauri/Cargo.toml --lib --quiet`: **181 passed, zero failed, 32 ignored**.
- `pnpm test`: **361 passed, zero failed**; `pnpm exec tsc --noEmit`: **passed**.
- All work is restricted to the two read-only, opt-in diagnostic binary source files and this report. It introduces **no** production sampler changes, WebView2 changes, registry/IFEO changes, MCP protocol changes, process termination, or elevation.

## Remaining acceptance gates

1. Repeat native/PDH comparison at release optimization and under controlled low background activity; collect at least 60 samples per workload and report confidence intervals.
2. Obtain exact matched-PID, matched-interval Task Manager **Details** column screenshots/exports, not application-group aggregates; ensure OS build and CPU column definition are recorded.
3. Verify separate Task Manager Processor Utility comparisons on Windows 11 23H2 versus newer builds without inventing a per-process Utility multiplier.
4. Verify full Task process-group membership and WebView2 GUI acceptance in their separately owned lanes before declaring Task a complete replacement.
