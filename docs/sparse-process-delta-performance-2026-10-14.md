# Task — sparse process telemetry transport and client-side zero-hash reconstruction
Date: October 14, 2026
Scope: existing `C:\Users\slooshied\WebstormProjects\task` checkout. No new branch, no unrelated resets or commits.

## Objective
Reduce Task's native process-sampling overhead, IPC payload bytes, JavaScript allocations, and React reconciliation without compromising measurement fidelity, precise process-creation identities, Flight Recorder persistence, or process controls.

## Architecture changes

### Rust backend
- `src-tauri/src/process_delta.rs`: versioned schema 2 with one flat sparse metric array per modified process. Each record serializes as `[pid, 17-bit mask, ...changed scalar values]`. Field bit positions cover all 17 metrics, including nullable counters. Changing from nested values arrays to direct seq serialization avoids allocating one extra array on the JavaScript side.
- The native value type uses zero-allocation `#[serde(untagged)]` scalar serialization; a process with no metrics changed has **zero per-process Vec allocations** (lazy value-array allocation).
- Unchanged process metadata—full name, executable path, creation FILETIME and parent PID—is not retransmitted in metric-only changes. Process identity replacements send complete rows. The authoritative process ordering is preserved when kernels reorder enumeration.
- `src-tauri/src/monitor.rs`: previous native sampler snapshot was replaced by a client-observed delta baseline. It is not overwritten every ~900ms sample, so frontend preferences with **2s or 5s refresh** can still consume compact deltas across multiple skipped native generations. Only one baseline Arc roster is retained; it is freed when no delta requests arrive for 6s or Task is minimized.
- The baseline is swapped under short, consistently ordered native locks and delta construction happens **after dropping both locks**; UI diff work cannot block sampler publication. Existing bounded Flight Recorder history/archive workers remain independent.
- The fallback to full snapshot remains correct when client sequence is missing, stale, or otherwise mismatched. The existing `get_snapshot_since` command remains registered.

### React / TypeScript
- `src/lib/process-delta.ts`: the hot path for unchanged native process ordering now performs one linear scan with no temporary PID/index hash maps. Unchanged process rows retain their exact references for memoized React rendering.
- Full/exiting/reordered process scenarios still use strict identity-safe reconstruction. Exact process creation FILETIME tokens never alias a recycled PID; missing/nullable metrics are not silently converted to zero.
- `schemaVersion:2` explicitly advertises the current sparse format. The previous 18-position native delta tuples remain decodable when development frontend assets hot-reload before the native executable is rebuilt.
- JS validates masks, value counts, types, boolean flags, nullable fields, and sequence/cursor identity. Corrupt or unexpected generations fail closed into full resync.
- `src/hooks/use-monitor.ts` uses the same public snapshot data model, preserving its consumers and independent Flight Recorder sample provider.

## Synthetic native JSON bytes

Ignored test: `cargo test --lib benchmark_delta_wire_size -- --ignored --nocapture`. Test data changes CPU, private memory and cumulative read bytes across stable executable identities. Latest measurement after flat-array encoding (Rust test/debug; not an IPC benchmark):

| Process rows | Full JSON bytes | Sparse JSON bytes | Reduction |
| ---: | ---: | ---: | ---: |
| 1,000 | 507,073 | 26,375 | 94.80% |
| 5,000 | 2,544,674 | 131,976 | 94.81% |
| 20,000 | 10,229,774 | 552,076 | 94.60% |

Earlier fixed 18-metric delta payloads were 79,362 / 396,963 / 1,612,063 bytes for the same synthetic workloads. Flat sparse encoding therefore eliminates another ~66% of the *remaining previous delta* bytes. No whole-application CPU or RAM speedup is implied.

## Real Windows sampler payload sizes

Ignored test: `cargo test --lib benchmark_live_process_delta_transfer -- --ignored --nocapture`. In one five-tick native run after these changes, a cold/bootstrap full snapshot appeared first (~446 KB). Four subsequent native generations yielded:

| Native sample | Observed processes | Delta bytes | Full bytes | Reduction |
| --- | ---: | ---: | ---: | ---: |
| 3 | 823 | 19,459 | 445,340 | 95.6% |
| 4 | 823 | 12,972 | 444,983 | 97.1% |
| 5 | 823 | 20,708 | 445,494 | 95.4% |
| 6 | 825 | 19,953 | 446,047 | 95.5% |

The first transmission is **necessarily full** to give the frontend its exact baseline. An older measured run with the old 18-field codec on ~850 processes saved 87–89% on warm generations; that run was at a different moment under a different process workload, so treat it as context rather than controlled same-workload A/B.

## 2s/5s frontend refresh correctness

Ignored test: `cargo test --lib benchmark_multi_generation_process_delta_transfer -- --ignored --nocapture`:
- 2,500ms between frontend calls: native generations 1→3, **30,255 vs 444,941 bytes**, saved **93.2%**.
- 5,100ms between calls: native generations 3→9, **24,623 vs 446,279 bytes**, saved **94.5%**.

Actual Windows sampler generations, not fabricated sequence numbers. This demonstrates functionality under slow foreground polling, but not desktop WebView2 parsing/painting time.

## JavaScript reconstruction A/B

`node scripts/bench-process-delta-apply.mjs` alternates the current ordered-linear decoder with an equivalent map-based reference in the same Node process. Synthetic workload: 20% of rows change three numeric metrics; 60 trials, warmed before timing. Measurements are JavaScript-only, not WebView2 UI FPS.

| Rows | Linear median | Map-based median | Median ratio |
| ---: | ---: | ---: | ---: |
| 1,000 | 0.043ms | 0.166ms | 3.84× |
| 5,000 | 0.275ms | 0.907ms | 3.30× |
| 20,000 | 2.126ms | 7.023ms | 3.30× |

The reference reconstructs the same output, but does not duplicate every production validation branch. This benchmark measures benefits of avoiding temporary hash maps rather than entire application end-to-end performance.

## Safety and validation

- Unit coverage for all 17 bit positions, explicit nullable counters, unchanged row sharing, exited processes, native order changes, Windows PID reuse with exact creation identity, stale/malformed packets, 2s/5s missed generations, old native codec compatibility, and minimized/idle baseline release.
- Production build, JS suite, native suite, strict Clippy for the library, targeted Rust formatting, Processes/telemetry UI smokes are the relevant gates.

Final scoped validation:
- Rust library suite: **159 passed, 31 intentionally ignored, 0 failed**.
- Node/TypeScript test suite: **298 passed, 0 failed**.
- Production Vite build and TypeScript no-emit check: **passed**; 28 production JS chunks verified.
- `cargo clippy --lib -- -D warnings`: **passed**.
- `rustfmt --edition 2024 --check src/monitor.rs src/process_delta.rs`: **passed**.
- `pnpm run test:processes`: **passed** (virtualized navigation, columns, persistence).
- `pnpm run test:telemetry:ui`: **passed** (four device reads, three physical disk reads, zero legacy full device IPC calls over 5.3s).
- Global `cargo fmt --all -- --check` is **not** a passing gate at present because concurrently edited `startup_management.rs` is not yet formatted; no changes to the startup lane were made here.
- The general/Flight Recorder UI test fixtures documented in the earlier
  audit remain outstanding independent smoke-test failures; the real rebuilt
  native desktop GUI has **not** been visually validated in this pass.
- **Do not claim a 95% reduction in total Task RSS or CPU**. JSON bytes are only one component. Decoded WebView2 image memory, Rust working set, current telemetry history, IPC parse cost and renderer commits remain separate measurements.
- Current Task is likely running an older native executable. A native release rebuild/relaunch and paired Windows process-tree private-commit/CPU test are necessary before claiming released-app improvements.
- A concurrent Startup-apps implementation owns `src-tauri/src/startup_management.rs`; its unrelated formatting changes can make global `cargo fmt --all -- --check` fail. Do not overwrite or autoformat another lane's file. Use targeted format checks for this campaign.

## Next optimization candidates
1. Benchmark the rebuilt native desktop's real Tauri IPC latency, JS parsing, React commits, WorkingSet64/PrivateUsage, and time-on-CPU against the previous transport.
2. Evaluate differential header transport only if header field parsing is proven expensive; full global hardware/CPU counters must remain precise.
3. Profile native optional PDH/NDIS/NVML/WMI background samplers independently. Never silently reduce Flight Recorder measurement cadence or evidence accuracy.
4. Consider compact sensor history storage with preservation of null measurement gaps, source timestamp and bounded eviction.
