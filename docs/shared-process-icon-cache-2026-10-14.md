# Task · Shared executable icon cache and Flight Recorder

Date: 2026-10-14

## Data path

Live Processes, inspector, command palette, services, startup and ports already
use the same `ProcessIcon` / `useProcessIcon` renderer. Flight Recorder's
historical ProcessTable and selected-process inspector now use it too.

`ProcessIcon → priority-aware frontend queue (384 keys and 3 MiB,
32/request, 256 visible + 48 speculative queued requests)
→ get_process_icons → Rust memory cache (512 keys, 2 MiB)
→ disposable per-user app cache → Windows Shell extractor`

All I/O and native Shell extraction happen in the existing bounded blocking
icon worker. No icon extraction, filesystem read or disk cache write happens
on the sampling thread. Static Lucide UI glyphs are already bundled locally
and require no network fetch.

## October 14 performance hardening

- **Heap budgets, not just item counts.** Rust limits its icon entries to
  approximately 2 MiB of payload/bookkeeping; the renderer enforces a
  conservative 3 MiB budget (two bytes per data-URL character, plus key and
  entry overhead). These are cache estimates, **not whole-process RSS limits**;
  WebView image decoding, IPC serialization and runtime overhead are separate.
- **Zero-copy native cache reads.** The native hot path holds PNG strings in
  `Arc<str>`; repeated lookups share the same string allocation, while serde
  writes the data directly into the necessary IPC response.
- **Zero-copy recorder metadata.** The Windows sampler already interns process
  names, executable paths and creation identities into `Arc<str>`. Historical
  top-CPU, top-I/O and top-memory rows now retain those same references across
  lists and across the 360-frame RAM ring, rather than allocating fresh owned
  strings per sampled process per frame. Archive JSON and IPC output retain
  identical field names and string values; immutable frame sharing continues
  to prevent additional archive-worker copies.
- **Viewport precedence.** Requests from mounted ProcessIcon components
  always run ahead of speculative archive prewarms. Already-queued historical
  icons are promoted when the row becomes visible; no duplicate native call.
- **Bounded background warming.** Only the newest two relevant Flight Recorder
  frames are scanned, newest first, with a 48-key speculative queue. Unlike the
  prior eight-frame warmup, this avoids unnecessary Shell work and eviction of
  visible process icons during a high-churn recording.
- **Cheaper flush matching.** Responses are validated against a Set instead of
  scanning the whole requested batch for each result.
- **Less filesystem work.** Disk hits use bounded reads of at most 64 KiB plus
  one sentinel byte (no additional metadata query); directory creation is
  amortized across writes and automatically retried if the disposable folder
  disappears during a running session.
- **Single native extractor.** The permit still limits the native worker to
  one concurrent batch, avoiding competing Shell calls, duplicate writes and
  CPU bursts. The sampler never waits for icon extraction.

The byte budgets are intentionally conservative. One native cache can hold far
more than the number of typically visible executable icons; genuine archive
playback requests reload evicted icons through the same persistent disk cache.

## Disk cache

- Directory: Tauri `app_cache_dir()/process-icons-v1` (OS-managed app cache,
  not the durable recording archive and not a source-controlled asset folder).
- One versioned JSON file per SHA-256 hash of normalized executable path.
- Value: genuine 32×32 PNG data URI plus file size and last-modified timestamp;
  no external URL requests.
- Positive entries survive Task restarts and can still supply old process
  icons after the original executable disappears.
- Existing changed executables invalidate old entries by source metadata.
  Missing or inaccessible icons are negatively cached only in bounded RAM.
- Max individual entry 64 KiB. Cleanup target: 32 MiB / 3,072 entries;
  oldest-written entries removed on the first write and in batches of 32
  further writes. The quota can briefly overshoot by one batch.
- Failed reads/writes, missing cache directories and corrupted entries
  degrade to normal icon extraction or the neutral UI placeholder.

## Flight Recorder

Each top-eight process leader now carries optional `executable` alongside
native PID and creation-token identity. The RAM ring and optional
SQLite/Zstandard archive share these serialized references. PNGs are **not**
duplicated into the compressed frame payload.

Both the live recorder reader and historical range reader pass the last eight
relevant frames to the frontend, but it only prewarms the newest two.
Inspecting an older frame reuses the same cache rather than inventing an
icon or querying a process by recycled PID. Old archived frames lacking
`executable` still render a neutral icon.

**Limitations:** The icon cache is disposable; an icon never warmed before
its executable was removed cannot be reconstructed. A cache hit reflects
the stored path's most recently extracted icon, not an immutable icon
snapshot at every historical capture time. Stronger time-travel fidelity
would require capturing a versioned icon hash/reference when recording,
without adding Shell I/O to the sampler.

## Verification

- `node --test tests/process-icon-cache.test.mjs` exercises foreground
  scheduling, prefetch limits and byte-pressure eviction using the real
  compiled TypeScript module with a deterministic in-memory Tauri adapter.
- Native regression tests cover byte-pressure eviction and shared Arc storage
  along with cache invalidation and genuine Windows icon extraction. The
  recorder additionally tests pointer identity across rankings/frames and
  unchanged archive serialization.
- Use `pnpm exec tsc --noEmit`, `node --test tests/*.test.mjs`,
  `pnpm run build`, `cargo test --lib process_icons`,
  `cargo clippy --lib -- -D warnings` and `cargo fmt --all -- --check`
  as the relevant release gates.

Validation on Windows (2026-10-14): all TypeScript diagnostics and production
frontend build passed. The complete Rust suite reported 150 passed, 28
intentionally ignored, zero failed; strict Clippy and Rust formatting passed.
The new frontend icon-cache tests passed 3/3.

An explicitly requested synthetic `monitor_history` benchmark (20,000
processes per sample, 360 retained frames, 24 evidence entries per frame)
reported p50 967 µs, p95 1,621 µs, max 3,255 µs for the recorder selection
and publication path, and 2,264,653 serialized JSON bytes total. This is
**not** a before/after speedup measurement or WebView2 whole-app RSS test.
The memory limits above bound retained icon cache allocations, not the
entire recorder or its browser image decoder.

The existing headless Flight Recorder UI smoke script still needs repair or
fixture reconciliation: it failed at `scripts/ui-flight-recorder.mjs:198`
while asserting four historical Devices rows (actual zero). That pane is
outside these icon and metadata changes; no unrelated UI files were changed.

## Validation

- Frontend `pnpm test`, `pnpm build`
- Native `cargo test --lib process_icons::tests`: Win32 extraction,
  cross-instance persistence, modified-executable invalidation, missing
  icon cache and malformed-path rejection.
- `cargo fmt --all -- --check`
- New historical-process adapter and archive-serialization regression tests.

Do not claim native WebView visual validation solely from the frontend build.