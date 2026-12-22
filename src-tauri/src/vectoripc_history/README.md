# vectoripc_history — recorder ranged-read chunk transfer (history lane)

Owned module: `task/src-tauri/src/vectoripc_history.rs` (this directory is
its supporting docs only). **Unwired**: integration owns `lib.rs` and would
declare it behind the default-OFF `vectoripc` feature, mirroring
`vectoripc_server_adapter` (`lib.rs:10-11`). No application op is allocated
here — ops `0x100..=0x106` remain the only assigned operations; any
recorder-range op needs a separate admitted allocation. Legacy transport
stays the default; this module changes no recording behavior.

## What it does

Transports **already-projected** graph-range records — the exact output of
`Monitor::graph_range` / `graph_range::Projection` — in bounded chunks.
It never reads the recorder, never acquires a measurement, creates no
second sampler/store, and never sends raw forensic Pcodec blocks across
the boundary (that would bypass the projection allowlist).

With the crate `vectoripc` feature enabled, `serde_conversion` lifts real
projected `GraphRange` JSON values into the typed model:
`transfer_from_graph_range_value` (frames/gaps/coveredFrom/coveredTo/
truncated/recorderAvailable). Conversion is fail-closed (`None` on any
malformed required field — never partial/zero-filled rows), preserves
f64 values as exact bits (finite only), keeps hardware `value: null` as a
present-but-unavailable reading, and keeps absent mono clocks absent.

## Semantics preserved from graph_range / PcodecRecorder

- Identity: composite `(recordingSession/epoch, sequence)`; sequence
  reset across epochs is not a duplicate.
- Clocks: wall `capturedAt` and process-local monotonic `capturedMonoMs`
  per row; evidence/hardware keep their own `at`/`monoAtMs`/
  `sourceSequence`/`source`. Mono is never synthesized from wall.
- Gaps: per-session `missingSamples` computed over returned rows only
  (never across sessions, boundary gaps never invented); receiver
  cross-checks transferred `missingSamples` against locally computed
  gaps at final-claim time; `corruptBlock` passes through as
  server-reported. Missing ≠ zero anywhere.
- Coverage: `coveredFrom/coveredTo/truncated/recorderAvailable` ride the
  final chunk; coverage extends only after a chunk validates; aborted
  transfers discard all partial rows. Covered-empty vs not-loaded vs
  recorder-unavailable remain distinguishable.
- Bounds (fixed memory): chunk cap caller-chosen (64 KiB/256 KiB in
  fixtures, hard ceiling 1 MiB typed `InvalidCap`, ≪16 MiB wire cap and
  distinct from the 128 KiB MCP cap), ≤7200 rows/chunk
  (`RowCountExceeded`), ≤256 sessions/chunk, epochs ≤128 B (pcodec cap),
  strings ≤4096 B, instrument identities non-empty. Decoding works on a
  caller-owned slice and never allocates from a header-advertised size
  beyond bytes present; `BufferTooSmall` aborts the whole transfer and
  is never retried (rust-sdk `receive(buf)` contract).
- Cancellation: sender checks per row while packing and per chunk;
  receiver `Arc<CancelToken>` checked at every accept. Cancelled yields
  no partial output.
- Terminal claims: first-terminal-wins `Completed`/`Cancelled`/`Failed`
  (sticky; late cancel cannot regress Completed; Failed repeats through
  `finish()`). Saturating `progress_snapshot()` (chunks, rows, terminal)
  and `provenance_snapshot()` (sorted rows-per-epoch, gap counts by
  reason) are observation-only.
- Backpressure: `BoundedChunkQueue` is non-blocking with drop counting;
  a dropped chunk breaks the transfer honestly (`ChunkIndex`), never
  silently loses rows.
- Copies honestly: one bounded packed Vec per chunk on encode, one owned
  copy on decode. No zero-copy claim. Per-chunk FNV-1a64 is a corruption
  detector for this fixture, **not** a MAC (production pcodec uses
  SHA-256). Payload version 1 is distinct from wire VIPC/1.0 and C ABI 1.

## Validation (exact, this machine)

Standalone (std-only core; mirrors the engine-lifecycle seam pattern):

```powershell
rustc --edition 2021 --test task/src-tauri/src/vectoripc_history.rs -o vh_test.exe
.\vh_test.exe
# -> 27 passed; 0 failed; 0 ignored (exit 0)

rustc --edition 2021 --cfg history_bench -O task/src-tauri/src/vectoripc_history.rs -o vh_bench.exe
.\vh_bench.exe   # exit 0; round-trip exact asserted at both caps
```

Feature-gated conversion compile+behavior was validated in an isolated
temp harness crate (offline, `serde_json` from the local cache)
`#[path]`-including this module with `--features vectoripc`:
**28 passed** (27 module tests + conversion round-trip
`transfer_to_json -> serde_json::Value -> transfer_from_graph_range_value
== original`). Warnings in that harness are expected for an unwired
module (`history_bench` custom cfg, unused re-exports/dead code until
integration consumes the API). In-crate `cargo check` with the module
declared is integration's wiring step and is **not** claimed here.

Bench fixture (718 rows, 2 sessions, synthetic projected records):
JSON 202,290 B vs packed 77,820 B @256 KiB (0.385×, 2 chunks) /
77,923 B @64 KiB (3 chunks); packed encode+decode median ~1.1–1.7 ms vs
JSON encode-only ~0.85–1.4 ms across runs (200 iterations, jitter under
swarm load; JSON decode unmeasured — **no speedup claim**). Decoded
owned-bytes estimate 172,364 B (estimate, not allocator peak).

## Handoffs / gates

- **integration**: declare the module (feature-gated), feed it
  `graph_range` output via `transfer_from_graph_range_value`, own any
  endpoint/op wiring decision. No rewiring of recorder/GUI paths here.
- **domain-contract**: chunk payload schema (payload v1 above) needs
  typed fixtures before any op allocation.
- **performance/baseline**: representation size/latency above is
  fixture-only; adoption-grade parity is B6's job on the real
  dispatcher. No perf claim.
- **acceptance**: full production acceptance remains NOT CERTIFIED;
  this module is prototype evidence only.
