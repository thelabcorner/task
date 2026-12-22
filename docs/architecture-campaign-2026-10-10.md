# Task — Architecture, responsiveness, and capability campaign

Date: 2026-10-10 | Status: implemented baseline with bounded-history, stable ordering, rescue CLI and measured view-index optimization. **Not production-certified.**

## Nonnegotiable invariants

1. **Observation cannot gate control:** process sampling never occurs on the renderer thread. Destructive actions open a Windows process HANDLE and validate a high-precision kernel creation token on that *same* handle. UI confirmation obtains a full u64 FILETIME as a string to avoid JS 53-bit precision loss.
2. **Statistics never dictate visual position by default:** stable identity order (PID plus creation timestamp) is independent of latest CPU/memory/I/O values. Auto-sort is explicitly opt-in. Interacting with the table holds re-ranking, not resource updates.
3. **Backpressure is explicit:** one Rust sampling loop with no overlapping cycles; latest immutable snapshot replaces stale state. Optional history uses a bounded nonblocking channel; dropped diagnostic frames never delay monitoring.
4. **Resource budgets must be enforceable:** capped process views, 8-row virtualizer overscan, 360 history frames, 8 CPU + 8 I/O leaders per frame, at most one in-flight poll, slower hidden-window refresh.
5. **Presentation truth:** browser preview is labeled synthetic, no browser-only fake history. Clarify that process I/O is NOT necessarily physical disk I/O; working set doesn't reconcile to total RAM.
6. **No kernel driver prerequisite:** normal collection is user-mode Windows API/sysinfo. A future ETW/driver attribution mode should be optional and prove attribution quality.

## Current subsystem map

| Subsystem | Owner | Access / isolation | Cost |
|---|---|---|---|
| Sampling | Rust sampler thread | Win32/sysinfo | O(P) roster read at ~900 ms cadence |
| Metadata | Rust sampler-local cache | Arc<str> interned by PID+creation time, pruned per generation | O(P) live strings, no stale entries |
| Published snapshot | Rust, Arc<[ProcessRow]> | Arc<RwLock<Arc<Snapshot>>>; clone only Arc under read lock | O(1) clone; O(P) serialization |
| IPC | Tauri commands | get_snapshot_since; None when no new generation | O(1) empty response or O(P) full response |
| Process view index | TypeScript | Map<numeric PID, latest ProcessRow>, stable array of {pid,startedAt} | O(P) reconcile; O(P log P) rerank |
| Search | TypeScript query compiler | bounded terms/characters, fail-closed unsupported fields | O(P*T) predicate evaluation |
| Tree | TypeScript process-tree | iterative, collapsed-subtree suppression and ancestry closure | O(P), no recursion stack overflow |
| Render | TanStack Virtual + React | viewport + 8-row overscan, stable identity keys | O(visible rows) DOM |
| History recorder | independent Rust worker | bounded sync channel, VecDeque 360, top8 per category | O(P*8) when frame accepted; bounded ring |
| History IPC | Tauri cursor | get_history_since(sequence, limit) | O(new frames), no full re-download |
| Advanced UI | React lazy imports | separate performance charts/history bundles | defer nonessential startup code |
| Recovery | task-rescue CLI | independent native executable | no WebView2 dependency |

## Controlled architecture experiment (not an end-to-end benchmark)

Command: `node scripts/bench-index.mjs 20000 80` on Node 24 in workstation Windows development environment.
Warm comparison against string-key Map rebuild, alternating *distinct* snapshots each pass to avoid erroneous identical-snapshot caching:

| Metric | Numeric PID+creation-key | String-key baseline |
|---|---:|---:|
| Median (20k rows) | 2.995 ms | 12.077 ms |
| p95 | 4.654 ms | 16.946 ms |
| p99 | 7.196 ms | 18.212 ms |
| Median ratio | **~4.03x improvement** | reference |

This compares reconciliation algorithms only. It does not represent process collection, serialization, WebView2, input-to-paint p99, cold startup or a speedup versus Microsoft Task Manager. Run multiple sessions with cold/warm separation and environmental instrumentation before treating as stable.

## Correctness results as of this report

- 21 frontend unit tests (query, stable ordering, PID reuse, tree corruption, 20k process reconciliation, snapshot structural sharing).
- 12 Rust library tests after exact Windows creation-time comparisons and bounded history incremental retrieval.
- Headless Chrome UI smoke test: 20k synthetic processes, typically 19 DOM rows, search, process-tree collapse, Power view, light/dark, history unavailable in browser preview, zero page exceptions.
- Standalone rescue `list` and `inspect` confirmed against live Windows process info. No kill test executed.
- Full Tauri no-bundle debug application compiled successfully previously; rebuild after latest changes still needs final verification.

## Root-cause capabilities and constraints

### Memory accounting

**Do not reconcile by summing process working sets.** Shared pages, memory compression, kernel pools, standby lists, page tables, commit and physical-page states need separate operating-system counters. A future Accounting view must label buckets by **physical presence vs commit** and avoid double-counting. Investigate NtQuerySystemInformation, GetPerformanceInfo, Windows memory-list counters, RAMMap-like accounting and ETW only where justified. Build a conservation/accounting explanation, not a superficially satisfying total.

### Interrupt / DPC / ISR diagnostics

System Interrupts time is not an ordinary user process. Add an opt-in short ETW collection with a bounded circular buffer, latency caps, dropped-event accounting, and driver attribution confidence. WPR/WPA are ground truth for reproducibility. No promise to deterministically identify a guilty driver if traces lack call stacks or symbols.

### Thread, handle, file, socket and module detail

Inspector requests should be lazy, bounded, cancellable when possible and isolated from the high-priority process roster/termination path. Avoid globally enumerating handles/DLLs each sampling tick. Respect privilege boundaries and timeout blocking providers at independent process granularity when necessary.

## Priority-ordered next certification gates

**Gate 1 — Native responsiveness evidence.** Run native WebView2 perf harness measuring cold-start ready state, input-to-paint p50/p95/p99, sampler latency, total private commit and process tree working set. CPU/memory/IO saturation plus rapidly starting/stopping 100s of processes. Record baseline Task Manager and Process Explorer on the exact same hardware for apples-to-apples comparison.

**Gate 2 — OS monitoring separation.** Move the critical sampler and control plane into independent process(es); watchdog, bounded queues, stale sample indication, fault injection. Ensure a slow native API cannot block Terminate. Evaluate a separate minimal native rescue window as complement to CLI.

**Gate 3 — Data transport.** Profile end-to-end snapshot serialization, IPC bytes and JS allocation pressure. Prototype columnar numeric deltas + metadata-once registry vs full snapshots, or WebView2 shared buffers. Ship only when real p99/memory/CPU justify complexity and schema evolution semantics handle dropped generations.

**Gate 4 — Diagnostics fidelity.** Expand process identity into full precision metadata at enumeration time, timestamp/epoch monotonicity, include error/denied flags and process hierarchy. Implement memory reconciliation and ETW history without claiming unsupported attribution.

**Gate 5 — Release.** Signed Windows packaging, updater opt-in, startup/recovery, accessibility (tree-grid ARIA and keyboard), high-DPI/resizable testing, per-monitor scaling, multi-session leak checks, low memory fallbacks.

## Known limitations and honesty gates

- Process list identities currently use PID + sysinfo **second-resolution** creation timestamps. This is adequate for typical presentation but can alias two distinct PID occupants started within the same second. The **termination command** itself uses an exact full-resolution token obtained during confirmation and rechecked on the actual termination HANDLE; it does not prove an initial UI selection from an older snapshot has full-precision provenance. Fix by sampling exact creation token or verified sequence number with tolerable overhead.
- The GUI is inside Tauri/WebView2 and a Rust sampler thread, not yet a crash-isolated native monitor. Rescue CLI independence is real but cannot overcome Windows kernel scheduler lockups or DPC starvation.
- The UI remains a rich React app with ~165 kB gz initial JS and WebView2 memory overhead. Framework-free HTML is not automatically faster under load.
- Continuous rolling history only retains top-eight contributors per sample, not all past processes or exact disk/network per-flow traces. History is lost when the application exits.
- End-to-end p99 latency, long-run stability, native resource budgets and DPC root-cause fidelity remain **unverified**. An aspiration is not evidence.

## Commands

Run development desktop: `pnpm tauri dev` from task (ensure actual Rust cargo.exe is discoverable).
Run browser-only preview: `pnpm dev`; never confuse simulated values with live native data.
Validate: `pnpm test`, `pnpm build`, `pnpm test:ui`; in `src-tauri`, `cargo test --lib`, `cargo check --bin task-rescue`.
Inspect rescue: `cargo run --bin task-rescue -- list 30`, `cargo run --bin task-rescue -- inspect PID`; terminate only with exact valid token and explicit `--yes` when actually intended.