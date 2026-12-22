# Task Flight Recorder V5 — Durable History and Cold Storage RFC

Date: 2026-10-14. Status: **V5 exact-history prototype implemented and tested** (explicit opt-in native SQLite/WAL recovery journal, Zstd-1 lossless 60-frame chunks, checksum verification, indexed bounded historical queries, fixed historical viewport). The full hierarchical cold overview, durable saved incidents, configurable policy and production middle-out/Gorilla columnar codec are **still proposals**, not shipped.

## V5 implementation and measured engineering decisions

Production native module: `src-tauri/src/flight_archive.rs`; integration: `src-tauri/src/monitor.rs`, Tauri commands in `src-tauri/src/lib.rs`, and the Flight Recorder's `flight-recorder-archive-store.ts`/workspace.

- Opt-in only. On a fresh install, no SQLite history file, archive worker, channel or extra writer thread exists. Opening Flight Recorder does not enable retention. Recording is local to the Windows user profile.
- The original nonblocking native process sampler and 360-frame hot ring remain independent. Once opted in, the optional history worker enqueues frames to a **capacity-eight** channel, with a maximum eight-frame writer retry buffer. Drops are counted; the primary process sampler is never delayed by disk I/O.
- An optional writer thread with a requested 512 KiB stack reuses **one** SQLite WAL connection (FULL durability) across batches; status/detail use separate read-only connections with no CREATE TABLE / WAL-mode changes. SQLite page caches are capped to **512 KiB writer** and **256 KiB reader**, with database mmap disabled. An idle opt-out worker drops its SQLite connection.
- Every ~3 frames (or up to ~2 seconds of idle wait after receiving data), a committed recovery transaction holds exact serialized frame bytes. A 60-frame background seal compresses an independently decodable Zstd level-one block and records its SHA-256 checksum, followed by an atomic deletion of the sealed recovery rows. Sealing concatenates the already-valid per-frame JSON bytes directly into a JSON array, **without** constructing and serializing another large nested 60-frame `serde_json::Value` tree.
- The final archive handle closes its bounded channel, drains/flushes the writer and joins that thread, releasing SQLite file handles; the worker does **not** retain an Arc to the object owning its own sender (no cyclic Arc ownership). This is tested against Windows file locking, including reopen and delete.
- Queries are bounded by 360 frames, 8 MiB decompressed budget, 4 MiB individual raw chunk and explicit time ranges. Newest-first indexed chunk scans stop decoding older chunks once enough candidate frames are obtained. All observed source generations, exact PID/creation identity and wall/monotonic timestamps survive.
- A native ignored benchmark is available: `cargo test benchmark_archive_seal_and_indexed_window -- --ignored --nocapture`. On a 1,200-frame/20-block **synthetic** Windows debug run with three top-eight process leaderboards and 24 source observations, representative block-seal median was ~5.3 ms and p95 ~6–8 ms; an indexed six-minute exact-history seek had ~165 ms median in the initial nested-Value parser. A `RawValue` plus separately parsed per-frame timestamp trial was slower (~286–324 ms median), so it was **reverted** rather than retained as an unsupported optimization. These are **debug-build**, fixture and host dependent; no production WebView2 end-to-end, release-build p95 or process RSS reduction claims follow from them.
- **Current retention caveat:** exact compressed chunks are retired after seven days or a 512 MiB **compressed-payload** budget, and pending recovery rows older than the date cutoff are pruned; this is not a strict SQLite file-size quota. Normal FIFO removal does not preserve immutable incident cases yet. The native app cannot collect measurements while closed.

### Reproducible real upstream and hybrid numerical-codec R&D

`scripts/research/bench-middleout.cpp` compiles against a pinned checkout of `schizofreny/middle-out`. Its scalar algorithm passed bit-exact `-O0` and `-O2 -fno-strict-aliasing` numerical round trips; it raised a Windows access violation under `-O3` in the tested environment. **Never link upstream C++ into production without an explicit portability/sanitizer audit.** `scripts/research/gorilla-hybrid.cpp` provides independently round-tripped bit-exact Gorilla XOR and an experimental eight-contiguous-segment Gorilla design inspired by middle-out's multi-seed layout, compiled with `-O3` on Windows. The outputs are compared against gzip, Brotli and Zstd on **the exact same original 64-bit numeric buffers**, and each wrapped Zstd stage is checked for roundtrip.

| Synthetic numeric metric, 2,400 × 64-bit samples | Raw Zstd | Upstream middle-out → Zstd | Gorilla → Zstd | Eight-lane Gorilla → Zstd |
| --- | ---: | ---: | ---: | ---: |
| Memory counter | 2,176 B | 1,457 B | **412 B** | 503 B |
| Thermal plateau | 1,378 B | 1,042 B | **756 B** | 1,591 B |
| CPU time | **1,560 B** | 3,114 B | 4,656 B | 4,948 B |
| Network counter | **877 B** | 1,281 B | 1,092 B | 1,156 B |
| Uniform random floating data | 18,046 B | 18,244 B | 17,406 B | **17,304 B** |

These measurements are deterministic **synthetic numeric series only**, not end-to-end historical Task archives. They show that blindly cascading codecs or using eight lanes everywhere is **not** a safe strategy for minimum bytes, and not evidence of fastest production encoding. The proposed winning architecture is a **versioned per-numeric-column adaptive codec**, selected by full bytes and p95 decode/encode cost, **only after** the archive's heterogeneous records are losslessly dictionary/column encoded. That production columnar architecture is **not implemented yet**. The V5 shipped prototype uses straightforward reliable Zstd-1 over exact frame JSON.

## Executive decision

The 360-frame V4 in-memory ring (~5 minutes at 900-ms native sampling) is an ingestion and hot inspection buffer, not a useful historical product. Longer history requires three things: **durable evidence, historical navigation that stops following live automatically, and indexed search**. Compression is the enabling infrastructure, not the end-user feature. Do not build a custom or novel compression format until performance measurements justify it.

An actual user question: "My computer froze at 2:14 AM. What was changing before it, what was using resources at the time, and has it happened before?" Task must let the user answer this retrospectively without having opened Recorder before the problem occurred.

## Five primary user journeys

| Problem | Expected action | Expected answer | Mandatory caveat |
| --- | --- | --- | --- |
| Lag or lockup yesterday | Select Yesterday, choose event and scrub preceding minutes | CPU, memory, device activity, recorded process leaders, timestamp provenance | If Task wasn't running, explicit Not recorded interval |
| Sudden fan noise | Filter Hardware/Temperature/GPU | Actual OHM/NVML observations with source timestamps and nearby CPU/GPU workload | No CPU temperature without real identified CPU sensor |
| Memory gradually increases | Search by process name and inspect process memory track | Exact historical process identity and observed working-set changes | Top-eight data are incomplete for arbitrary processes |
| Investigate an ongoing spike | Select sample, Save incident | Preserve at least two minutes before and after incident and create a durable case | Post-event frames must actually be captured; future data is never fabricated |
| Compare last night's event to this morning | Pin a case, select another timestamp | Before/after metric comparison with same source, identity, unit and coverage | Coincidence is not proof of causation |

## UX — product structure

Task / Flight Recorder is already a first-class navigation destination and should remain one. Use Task's Inter, shadcn-zinc/New York compact, 24–29px controls, hairline dividers, numeric alignment, no gradients, light/dark parity, keyboard shortcuts, and restrained information hierarchy.

### Header

Flight Recorder  |  [Live] [Last 1h] [24h] [7d] [Custom] [Save incident] [Settings]

Status row: Local history enabled · 5d 14h of actual coverage · 188MB of 512MB · writer healthy

Live means the viewport follows the head. Any historical click, drag, pan or zoom switches to Inspecting date/time, without stopping recording. An explicit Live action returns to the head. Preserve browsing position on tab navigation and application restart. Do not silently change selected time when new frames arrive.

### Two-level timeline

Overview strip across the visible day/week, with peak envelopes, event-density ticks, day/hour grid, true gaps, data-fidelity shading and draggable selected interval. Detail graph below with synchronized CPU, memory, process-I/O, physical disk, network and GPU; toggles should work like the Hardware and Performance graph family selectors.

At historical scale, **never plot average alone**. Represent min/max, first/last, sum/count, peak time and source-coverage percentage, preserving spikes. Show an explicit summary-versus-exact legend. A bucket maximum does not mean that maximum occupied the whole interval. Do not create estimated samples between missing observations.

### Investigation region

Compact left incident list with category, start, duration, peak and confidence/provenance; center selected-sample measurements and source-specific timestamps; right process leaders, cross-workspace trace links, notes and saved-case actions. The exact column arrangement may collapse at narrow width, but do not introduce duplicate dashboards or excess decorative panels.

Search by timestamp, process identity/name, source/device, incident type, duration or peak. A historical click in Processes, Hardware or Performance opens **the recorded historical evidence** with a typed {sessionId, timeRange, resourceId, processCreationIdentity} context. It must not substitute the current live value for a historic one.

### Cases

Save incident creates a persistent, user-named investigation with optional note/tags, a before/after interval and versioned export. A case survives app restarts, compaction and the default rolling retention window. It cannot be merely an in-memory reference to a frame destined for eviction. Saved cases have their own explicit quota; when full, warn/offer management rather than silently deleting cases.

## Initial retention policy — targets to validate, not promises

| Tier | Proposed coverage | Exactness | Lifetime |
| --- | --- | --- | --- |
| Hot RAM | Existing ~5-minute 360-frame ring | Every captured V4 frame | Volatile FIFO |
| Warm compressed | Aim for up to 7 days exact when the user's real disk budget permits; prioritize keeping at least the most recent 24 hours | Lossless V4 samples, 3 top-eight process lists, 24-source evidence maximum per frame | Compacts under age and/or measured byte pressure, never at a fictitious guaranteed threshold |
| Cold compressed overview | 7–30 days, depending on measured budgets | Aggregates with min/max/sum/count/first/last/peak timestamps and preserved noteworthy process leaders; not an arbitrary-PID raw history | Age and byte budget |
| Saved cases | Until user deletes, subject to visible quota | Full selected pre/post evidence; exact original source generations | Never silently evicted |

Initial product hypothesis: 512 MiB rolling history budget plus separate 256 MiB saved-case budget. These values are not proven and should not be presented as guarantees. Retention should be expressed as **actual coverage and fidelity**, not simply nominal days. If disk pressure shortens it, explain when and why.

A week of uncompressed verbose V4 JSON at 900-ms cadence and last measured 6.29 KiB per frame is on the order of 4.2 GB before indexing and duplication. Real production compression ratios, disk costs and process churn have not been measured.

**Fidelity-first compaction:** Do not aggressively discard exact frames after a fixed 24-hour age if an actual machine has abundant disk space. Retain exact source/provenance as long as the configured time **and** byte budgets permit, compacting older ordinary intervals as needed. Preserve triggered incidents, high-watermark/source-peaks, representative real sample timestamps, and historical top process identities in separate searchable metadata during compaction. A summary is still not a substitute for exact arbitrary-process history: show the actual fidelity boundary when zooming into older time ranges.

## Storage pipeline — native and nonblocking

Native process sampler
  -> existing nonblocking single-slot channel
  -> existing optional recorder worker
  -> existing 360-frame RAM ring
  -> NEW bounded byte- and frame-limited archive queue
  -> NEW separate low-priority chunk writer
  -> NEW short crash-recovery journal / SQLite WAL commit every ~2–5s target
  -> 30–60-second independently decodable compressed chunks (background finalization)
  -> SQLite indexed storage and rollup tables
  -> native query API (overview, detail, saved case)
  -> frontend virtualized time-travel UI.

The main process collector must never wait for the codec, SQLite, filesystem, a background compactor or the renderer. Archive queue saturation counts lost archival frames separately from the existing history-worker drop count. Writer errors and true coverage gaps are user-visible. No third-party requests, ETW sessions, admin privilege or payload inspection are required for normal recording.

**Critical crash-window requirement:** If Task writes only once per 60-second compressed block, the last minute is lost on precisely the machine/app crash the user may want to investigate. Use a lightweight short-interval append/recovery journal, flush/commit off the sampler thread at a measured ~2–5-second target, and asynchronously seal/compact 30–60-second codec blocks. On restart replay only verified committed records, deduplicate by (sessionId, sequence), and report any uncommitted or missing last interval. SQLite WAL synchronous=NORMAL cannot guarantee the most recent commit across power loss, so benchmark FULL or an explicit durability trade-off for this journal. **No promise to capture the instant of a power failure or anything that happened while Task was not running.**

Native first-prototype actions now available: `get_archive_status`, `set_archive_enabled` and `get_archive_frames(start_at,end_at,limit)`; the following richer APIs remain **proposed, not implemented**:

- recorder_get_coverage(range) -> recorded intervals, gaps, resolutions and store health
- recorder_get_overview(range, metrics, pixel_width) -> a bounded preaggregated bucket series
- recorder_get_detail(session_id, time_range, source_ids, max_bytes) -> independently decoded exact frames only near the cursor
- recorder_search_events(filter, cursor) -> paginated event metadata and signal provenance
- recorder_save_case(session_id, interval, title, annotation) -> atomic retained evidence, not UI-only reference
- recorder_list_cases / recorder_delete_case / recorder_export_case
- recorder_get_settings / recorder_update_settings / recorder_clear_history

Pagination and max-decoded-byte limits prevent multi-day payloads from entering React as a giant JSON array. The UI should request no more points than display pixels for overview and decode one or a few exact chunks at a time for detail.

## Chunk format and compression candidates

The first working archive uses full-fidelity per-frame JSON inside independently compressed Zstd-1 blocks; this choice intentionally prioritizes exact recovery and cross-version provenance. Future versioned, self-describing, lossless *binary columnar* records should use source/process identity dictionaries, monotonic timestamp deltas/delta-of-delta, integer varint/ZigZag, sparse null masks, and bit-preserving float XOR encodings. Preserve independent source generations, wall-clock anchors, units, raw device IDs and exact PID+FILETIME process identity.

**Correction / concrete prior art:** `schizofreny/middle-out` is an actual 2017–2018 open-source, lossless time-series codec (C++), not merely a fictional idea from *Silicon Valley*. Its published implementation divides an array of 64-bit floats or integers into eight contiguous sub-series, retains a seed for each, and computes successive **bitwise XORs within each segment**. Each SIMD-step encodes a same-value bitmask, trailing-zero **byte** offsets and a shared significant-byte length; scalar and AVX-512 implementations exist. It is therefore a serious candidate for dense, repeatedly sampled numerical metric columns. The fictional television origin is not evidence against this implemented codec.

**Integration boundary:** It accepts arrays of 64-bit numerical values, **not** the full heterogeneous Flight Recorder frame. An archive must first dictionary-code stable process/device/source IDs, store exact PID+creation identity and metadata, represent sensor absence with an explicit bitmap, and group measurements into ordered individual numeric series. A numeric codec can then be applied to those series (or an interleaved numeric plane only when the ordering preserves temporal locality), inside independently addressable archive chunks. Comparisons must include a **complete** encoded chunk (numeric values + identity dictionary + missingness + timestamps + source generations + indexes), not only the series codec's output.

**Hardware and portability:** The GitHub repository's advertised AVX-512 throughput comes from Skylake-X, not Task's target workstation; AMD Ryzen 9 5900X supports AVX2 but not AVX-512. Its pre-AVX-512 scalar implementation is the initial faithful baseline. An AVX2 port or safe Rust port is an optimization project that must earn its complexity with measurements; do not assume published AVX-512 throughput applies. The code uses GCC-specific inline assembly, pointer reinterpretation, raw unaligned reads and read-ahead padding. It was developed for x86 little-endian and GCC/Unix, so **do not ship it through a Windows Rust FFI without a defensive bounded-decoder/portability audit and fuzz/roundtrip testing**.

**Random seek and series length:** The algorithm uses eight seeds and an uncompressed remainder per independently encoded series. For a 30–60-second chunk at ~900-ms process cadence there are only ~33–67 process frames; optional hardware providers may contribute substantially fewer *distinct source generations*. Short series can make seed and block-header costs material. Benchmark 60s, 5m and 15m column groups independently and add intra-chunk checkpoints where larger blocks would otherwise degrade seek latency. This codec does not itself implement indexed archives, crash durability, or hierarchical retention.

**Unresolved, experimentally testable question:** Compare **unaltered source scalar middle-out** (and only later an AVX2/Rust port) against Gorilla-like XOR, bit-exact delta/varint for integers, and Zstd/Brotli/LZ4 both **alone and in combination**, using exactly the same physical input columns and same lossless metadata envelope. Collect per-column bytes; full archived bytes; warm encode throughput/CPU and p95 stalls; random-seek p50/p95; decoder throughput; peak resident memory; cross-chunk dictionary overhead; and per-frame codec/version checks. Test smooth CPU/memory series, bursty disks/networks, sparse OHM/NVML/WDDM series, long source plateaus, and high process churn. If middle-out wins any **realistic** Pareto workload, use it for that specific typed column; it need not replace the whole archive's compression codec. This is performance engineering, **not novelty research**.

### Synthetic compression experiment already in repository

Run: node scripts/benchmark-flight-recorder-codecs.mjs 1200

Dataset: 1,200 deterministic synthetic frames, three top-eight process leaderboards and 24 independently sourced readings. NOT production telemetry. All codec roundtrips are byte-exact for each representation.

| Method | Original size | Result | Encode time |
| --- | ---: | ---: | ---: |
| JSON + gzip-1 | 9.08 MiB | 0.813 MiB | 26 ms |
| JSON + gzip-6 | 9.08 MiB | 0.532 MiB | 64 ms |
| JSON + Brotli-4 | 9.08 MiB | 0.556 MiB | 69 ms |
| Dictionary arrays + gzip-1 | 1.38 MiB | 0.464 MiB | 14 ms |
| Dictionary arrays + Brotli-4 | 1.38 MiB | 0.381 MiB | 37 ms |
| 20 independent seekable ~54s dictionary chunks + Brotli-4 | 1.63 MiB with repeated chunk dictionaries | 0.416 MiB | 25 ms |

Largest compressed dictionary chunk ~21.5 KiB in this run. Zstd was unavailable as a separate CLI in that original Node test, but subsequent native Rust and Node numerical-codec benchmarks did use Zstd. Seven-day real-trace entropy, database write amplification, full-process resident memory, end-to-end WebView2 seek latency and hardware correlation fidelity remain unmeasured; do **not** extrapolate synthetic ratios to product guarantees.

## Index and integrity invariants

Recommended relational schema design (not yet implemented):

sessions(session_id, boot_id, process_start, wall_start, wall_end, mono_epoch, schema_version)
resources(session_id, resource_key, provider, raw_id, unit, generation_epoch)
processes(session_id, process_key, pid, creation_filetime, display_name)
blocks(session_id, tier, first_mono, last_mono, wall_range, schema, codec_version, checksum, payload)
block_index(block_id, track_key, sample_count, min, max, min_at, max_at, first, last, sum, valid_count)
events(session_id, event_id, mono_at, observed_wall_at, source_id, process_key, kind, severity, confidence)
cases(case_id, session_id, title, note, time_range, pinned_block_references, created_at)
policy(retention_days, rolling_quota, case_quota, name_policy, enable_persistence)

SQLite WAL can batch small transactional writes and index chunks. SQLite WAL synchronous=NORMAL retains consistency but can lose the most recent transactions after power loss; FULL strengthens durability at extra synchronization cost. Benchmark both. Save-case references require retained immutable blocks or verified copied blocks. Recovery must distinguish incomplete chunks, checksum mismatch, interrupted compaction, clock corrections, normal app restart and provider outage. Store monotonic timestamps in a session-specific clock domain; they must never be subtracted across Task restarts.

Database deletes do not automatically reclaim SQLite file space; budget for checkpoint and incremental vacuum or chunk-file reclamation. Bound decompressed sizes to defend against corrupt archives. Schema and codec upgrades must be readable and fail safely.

## Fidelity and privacy rules

- Exact means **recorded frame payload**, not all 20,000 processes at every sample: V4 only preserves the top eight CPU, memory and process-I/O leaders.
- Recorded source telemetry can be absent, slow, disconnected or reused across multiple process frames. Never count one source generation as repeated independent evidence.
- Distinguish missing recording because Task was closed from Windows minimized 8-second cadence and native backpressure drops.
- The system clock can jump: V4 monotonic source timestamps work only within one Task process session. Separate by restart/boot and label gaps.
- Event thresholds must use observed values and hysteresis; avoid alert spam. No automatic blame or memory leak/thermal throttle claims from correlation alone.
- Data retention is sensitive: historic process names and execution times reveal user activity. Require clear user activation of local disk persistence, distinguish process names from anonymous aggregates, keep files under the local Windows profile and never auto-upload.
- Windows ACLs are a baseline. Consider Windows DPAPI-protected key plus authenticated per-chunk encryption if users need at-rest security; do not claim deletion is forensic secure erase.
- After Task exits, the current native sampler is NOT running. Optional at-login or separate always-on collector is a different explicit product choice and must not be implied by "7 days of retention."

## Test / ship gates

P0: production exact-tier field-level roundtrip incl missing/nonfinite values; stable identity and source-generation provenance.
P0: rolling retention and saved incident survive restart, SIGKILL/process crash and interrupted compaction without silent changes.
P0: simulated writer crash 1 second before a 60-second block boundary demonstrates that the short crash-recovery journal preserves all previously committed native frames, not just the last completed compressed chunk. Measure and label the real maximum uncommitted interval.
P0: full disk, read-only AppData, worker crash, codec failure, invalid chunk or corrupt DB never blocks the main sampler or crashes Task.
P0: 90-second wall-clock jump, DST, reboot, reduced native cadence, cross-provider clock drift, PID recycling, and disconnected hardware providers.
P0: user can navigate to yesterday and remains there while new frames arrive; gaps and lossy summaries are visually distinct; saved cases survive normal FIFO eviction.
P1: compare actual 1h/24h/7d recordings on multiple machines, **scalar middle-out** (and potentially measured AVX2 adaptation), Gorilla-style XOR, bit-exact integer codecs, Zstd, Brotli, LZ4 and baseline JSON. Include 15/30/60/120s archive chunks **and** 5–15-minute numerical column windows, with cold-storage seek checkpoints.
P1 target (not achieved): indexed random seek <100ms p95 on local NVMe, 7-day overview <300ms p95 at 1,000 display pixels, bounded archive-worker CPU, memory and disk write spikes.
P1: no frontend work proportional to number of raw frames when displaying an overview; cache only visible chunks.

## Phased delivery

A — **first working end-to-end persistence prototype (partially completed):** explicit local-recording toggle, bounded native queue, short WAL recovery transactions, lossless Zstd 60-frame chunks, indexed time-range seek, historical UI and restart/recovery tests **implemented**. Durable saved incident/cases, true multi-day aggregated overview and full-disk/kill-process soak testing remain open.
B — full time-travel UX: stable Live/Inspecting state, event search, historical context across Processes/Performance/Hardware, compact provenance inspectors.
C — verified tiered compaction: min/max/first/last/time/count rollups, age + quota pruning, incident-exact retention, coverage/fidelity map, corruption recovery.
D — broader on-machine benchmark and performance tuning; only then consider a novel codec or optional persistent background service.

## Sources

Meta Beringei, timestamp delta-of-delta and XOR: https://engineering.fb.com/2017/02/03/core-infra/beringei-a-high-performance-time-series-storage-engine/
Zstd independently seekable blocks: https://github.com/facebook/zstd/blob/dev/contrib/seekable_format/zstd_seekable_compression_format.md
SQLite WAL/durability: https://www.sqlite.org/pragma.html ; https://www.sqlite.org/wal.html
Prometheus retention/compaction: https://prometheus.io/docs/prometheus/latest/storage/
Real middle-out source/README (Schizofreny s.r.o., 2017): https://github.com/schizofreny/middle-out ; algorithm implementation: https://github.com/schizofreny/middle-out/blob/master/scalar.cpp ; 64-bit values, AVX-512 and scalar versions: https://github.com/schizofreny/middle-out/blob/master/README.md

**Implementation honesty:** The first exact-history persistent archive and local opt-in historical navigator are implemented. The proposed Gorilla/middle-out adaptive numeric column codec is benchmarked only in isolated research binaries; the production archive still uses Zstd-1 JSON, not an unverified upstream C++ codec. Saved cases, long-range rollups, adjustable retention, continuous background collection after Task closes, full forensic ETW process attribution and real-world end-to-end memory/CPU/seek benchmarks remain unimplemented or unverified.
