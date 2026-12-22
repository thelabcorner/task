# Task — Flight Recorder V4: unified forensic inspection

Updated: October 14, 2026. Status: V4 native source-generation/monotonic-clock, drop accounting and memory attribution implemented; packaged WebView2 hands-on validation remains.

## Product contract

Flight Recorder is now a **first-class workspace**, not a card hidden below the CPU graph. Its primary job is to answer, “What happened, when did it happen, which processes were recorded near that time, and which independent hardware/device measurements are available?”

It must not act like a dashboard, claim root causality from coincident metrics, or encourage continuous heavyweight tracing. Design inherits the existing Processes/Hardware/Performance language: compact New York-style zinc, Inter, neutral continuous workspace surfaces, 24–29 px tool controls, clear hairline hierarchy, accurate measured-value labels, stable process identity, light/dark parity, keyboard navigation, and no gratuitous gradients.

Primary navigation: sidebar **Flight Recorder**, command menu, workspace context menu, **Ctrl+9**. Performance CPU no longer owns or mounts the old `HistoryPanel`. A selected live process has a **Trace** action to open its exact identity inside Recorder.

## Information architecture

1. **Session and source status.** Frames retained vs 360, time covered, signal count, current selection, explicit refresh, return to latest. Native history automatically collects while Task runs; opening the tab does not start a second process sampler.
2. **Temporal overview.** Two interchangeable lightweight three-lane SVG modes: whole-system CPU time / physical memory / process I/O; and independently sampled busiest physical disk activity / busiest network interface throughput / busiest GPU utilization. Device traces use each source's timestamp, deduplicate replayed source generations and break >6-second gaps. No interpolation or per-device Canvas. Arrow keys, Home/End and Shift+Arrows scrub actual retained frames.
3. **Inspection controls.** Last 1 minute, 3 minutes, or all available frames; timestamp scrubber with semantic range input; manual jump to latest. Select signals to snap the trace to the exact native generation.
4. **Historical sample.** CPU time, independent PDH CPU utility, physical/available/committed memory, process count, threads, handles, directional process I/O and native sampler cost.
5. **Process attribution.** Three independent top-eight lists: system-normalized CPU, **resident private working-set bytes from native NT process data** (explicitly labeled **total resident working set** on sysinfo fallback), and combined process I/O. Historic PID and **FILETIME-based creation identity** must match live instances before link to Processes. Exited and recycled PIDs stay historical-only; no dangerous process actions are exposed on stale identities. Memory leaders are captured even when they never enter the top CPU/I/O lists.
6. **Process trajectory.** User may Trace a historic leader or select a live process in Processes and click Trace. The time-indexed occurrence listing uses the *same creation identity* across the bounded ring. A missing record means the process was not retained in any CPU, memory or I/O top-eight list; it **does not** imply zero load, exit, or idleness.
7. **Cross-domain evidence.** The same optional native recorder worker joins immutable disk/adapter/OHM/NVML/WDDM published snapshots onto each frame within **strict ±3.5-second monotonic distance** (legacy V3 without native clock uses wall time). Each reading retains its own independent wall and process-local monotonic timestamps, source generation, device ID and provider. Evidence survives Performance/Hardware tab eviction or never opening those tabs. Renderer wall-time histories fill absent provider families only when no wall-clock discontinuity has been detected. All unavailable values remain absent; a GPU busy counter does not become CPU time or application-level blame. Signed offsets are displayed.
8. **Signals.** Deterministic threshold transitions: 85% whole-machine CPU, 90% physical memory used, 100 MiB/s aggregate process I/O, 250 ms process-sampler delay, >6-second native acquisition gap measured **monotonically**. Additional native-source transitions: physical disk active ≥95%, GPU engine/load ≥95%, identified CPU temperature sensor ≥90°C. Exact-PID-and-creation-identity process observations in the top-eight private-memory table can also produce **256 MiB growth across observed readings within 60 seconds**; the baseline resets after a signal, and missing/recycled identity or stale observations do not justify a growth claim. Growth is not proof of a leak. Device thresholds are **observed threshold crossings, not fault/thermal-throttle diagnoses**. Repeated process frames pointing at one physical GPU/sensor sample do not generate duplicate events. Event order follows native generations even across wall-clock changes. The optional reduced-cadence flag differentiates intentional low-power 8-second ticks from unexplained gaps.
9. **Explicit export.** Export incident saves only native frames within ±30 seconds of the selected sample, together with aligned evidence and event metadata, in a versioned local JSON file. Export window captures the full currently visible time window. Both require direct user action. UI copy warns that process names are included. Neither command records executable paths nor contacts external services.
10. **Before/after reference.** Pin the selected native frame as a single session reference, then scrub or follow latest to see signed CPU time, independent PDH utility, physical memory occupancy (in percentage points), process I/O rates, process count and native sampler duration deltas. A second dense four-column evidence table compares **the same source, stable resource ID, metric name and unit** at two independent timestamps (shown on hover); values missing from either side have null deltas. Provider name coincidences never establish identity. Reference stays in session memory across tab unmount and native 360-frame rollover, until Clear/Replace or app shutdown. It is not a durable case file.

## Source-of-truth matrix

| Source | Collection | Sample identity | Retention | Interpretation |
| --- | --- | --- | --- | --- |
| Native process sampler / `HistoryRing` | Existing sampling thread → single-slot optional recorder worker | Process sequence, wall `capturedAt`, monotonic `capturedMonoMs`, PID + creation FILETIME | Last **360** frames, RAM-only; nonblocking | Authoritative historical aggregate, top-eight CPU/private memory/I/O leaders |
| Native recorded evidence (V4) | Recorder worker reads the immutable snapshots already published by device collectors | Native source ID, provider-specific `sourceSequence`, wall `at`, monotonic `monoAtMs`, provider | Up to **24** evidence records per frame within the same **360-frame** ring | Historical disk, network, CPU sensors, GPU NVML/WDDM; present even if graph tabs were never opened |
| Performance disk provider | Existing PDH physical disk worker and session keeper | Disk instance + timestamp | Last **90** independent frontend points per series | Graphs and optional fallback; **not** per-process I/O |
| Performance network provider | Existing Windows interface worker and session keeper | Adapter name, with IP Helper identity where available, timestamp | Last **90** frontend points | Graphs and fallback; no payload capture or socket ownership |
| Hardware OHM/NVML provider | Existing native publisher + session histories | Sensor/UUID identity and timestamp | Up to **128** frontend points per live sensor | Graphs and fallback; optional, may be absent |
| Windows WDDM publisher | Existing independent native GPU engine collector | Session GPU LUID / engine ID and native timestamp | Native per-frame capture when available | Physical GPU engine counter provenance; never infer an application that caused it |
| Renderer Flight Recorder store | `get_history_since(sequence, 360)` and tiny `get_recorder_health` | Native sequence and drop/overwrite counters | Last **360** frames in a module singleton | Zero rehydration after tab switching; no DOM/Canvas kept alive |

A new historical CPU sample does *not* imply a new Hardware or Network sample. Native frame evidence is a sampled association with explicit provider timestamps; repeated provider generations remain repeated facts at their **original** time, not newly inferred measurements. Native source absence is not patched with current values. Existing frontend keepers remain shorter-lived (90/128), but no longer determine whether recorder frames retain cross-domain evidence.

### Native frame evolution

`monitor_history.rs` includes `cpuUtilityPercent`, available and committed memory, commit limit, thread and handle totals, read/write I/O, and exact process creation strings in historical leaders. Native ring never copies the 20k-process roster into each frame; it performs three **O(P·8)** top-eight selections in the optional recorder worker (CPU, private resident memory, process I/O). New processes with uninitialized CPU deltas are excluded from CPU attribution, but may already have valid private memory measurements. The sample publication path still uses a single-slot nonblocking channel; exact backpressure drops increment the diagnostic counter without blocking the Windows process collector.

### Lifecycle / performance

- Rust recorder starts with Task, retains a bounded ring and no persistent disk writes.
- The V2 frontend reader is lazy and only active on the Recorder tab. It consumes sequence deltas rather than retransmitting the full buffer; local module storage preserves frames on unmount. A 1.8s read timeout is scheduled *after* the previous read, without overlapping IPC. Minimized-window activity suspends retrieval and renderer notification.
- Recorder's timeline uses **SVG**, not a hidden Canvas, an animation loop, or one chart per native resource.
- The native history worker (already bounded by a single-slot channel) reads cached Arc snapshots from independent PDH, network, WMI, NVML and WDDM providers. No extra API reads, disk writes, network requests, ETW session, or sampler thread are introduced by correlation. These native publishers already existed before V3.
- Source caps: 360 native frames × 3 × ≤8 process leaders, **24 native evidence records/frame** with explicit fairness budgets (3 disks × 2 counters, 4 adapters, 6 identified CPU sensors, 2 NVML GPUs × 2 counters, 4 WDDM engines). Event cap 150, rendered correlation cap 6 per group (24 max).
- A pinned frame may survive rolling eviction independently for reference comparison. Any *selected* frame that expires is explicitly reported as unavailable; it is never silently replaced by the newest frame while remaining labeled historical. CPU native reduced-cadence provenance is captured at the sampler timestamp rather than when the optional recorder worker receives the frame. The native worker exposes exact cumulative `droppedForBackpressure` (channel full), `overwrittenFrames` (normal 360-frame ring rollover), `totalRecorded`, oldest/newest retained sequence and `workerDisconnected`; these are not guessed from wall-clock gaps.
- All percentages, percentiles and causes must retain metric provenance. A rate inferred by adding process I/O is never represented as physical disk throughput.

## Supported verification

- `pnpm build` — TypeScript/Vite production build.
- `pnpm test` — history ingestion, absolute-threshold event detection, exact-process private-memory growth, PID-reuse prevention, wall-clock jump vs monotonic source generation, timestamp-join honesty, preferences.
- `pnpm test:recorder:ui` — native IPC mock, live/historic selection, signals, session cache, cross-domain matching, strict PID+FILETIME navigation, process trajectory, compact-layout overflow.
- `pnpm test:performance:cache` / `pnpm test:hardware:cache` / `pnpm test:minimized` — cache and resource regressions.
- `cargo clippy --all-targets -- -D warnings && cargo test --all-targets` — native tests.
- `cargo test benchmark_history_topk_20k_and_evidence_payload -- --ignored --nocapture` — optional 20,000-process/24-native-evidence/360-frame synthetic recorder benchmark.

These are browser simulations with mocked native frames; they do not establish actual OS root-cause causality, exact binary size overhead, packaged WebView2 smoothness, native ETW coverage, or live CPU attribution accuracy.

### Native recorder benchmark (October 14, 2026)

Executed with Windows Rust debug test build, **20,000 synthetic process rows**
per frame, 24 synthetic retained evidence readings per frame, and a fully
occupied 360-frame ring. The optional native history worker's three top-eight
leaderboard selections plus frame construction took **862 µs median, 1,478 µs p95,
2,625 µs maximum** over the 360 frames. JSON serialization of all 360 frames
occupied **2,264,653 bytes** (**6,290 bytes per frame** on average). This
payload is transmitted only for an initial 360-frame sync or equivalent missed
window; ongoing reads transfer new generations. The JSON figure is NOT the
resident heap footprint, nor a compressed payload measurement. This test
does NOT include Windows PDH/NVML/WMI sampling, monitor-to-recorder channel
latency, or native Tauri/WebView2 IPC and rendering timings. It therefore
does not establish a whole-app end-to-end latency or overhead budget.

## Research seeds and measured follow-ups

**P1: evolve native evidence fidelity.** The bounded read-only multi-source capture, process-local monotonic source timestamps, source generation IDs and explicit one-slot drop/rollover counters are implemented. The remaining frontier is provider-unavailability transition tracking, detectability of entirely missed generations in a hardware provider, collection lag histograms and more efficient deduplication of repeated provider identity strings across adjacent frames. Benchmark idle CPU%, resident footprint, IPC bytes/second, and oldest-to-newest retained duration before increasing retention. Native per-frame evidence currently stores small repeated records; future coalesced/delta-encoded evidence must preserve exact source acquisition generations/timestamps, not synthesize process-frame timestamps.

**P2: trustworthy advanced incident attribution.** ETW CPU scheduling, DPC/ISR, context switching, disk I/O queue latency, hard page faults, per-process I/O rates are fundamentally different from the current aggregate process collector. Review Windows Performance Recorder (WPR), Windows Performance Analyzer (WPA), ETW providers and counter collection. A user-initiated bounded capture through `scripts/capture-taskmanager-etw.ps1` may be a future opt-in tool, never a default privileged service. Imported ETL files require trusted decoding, source provenance and explicit alignment of ETW relative clocks with the system history. No package/kernel event IDs or causal links may be invented.

**P3: incident workflow.** The versioned local-only export, session reference pin that survives ring rollover and before/after comparison are functional. Remaining: explicit user-reviewed redaction of process names, annotations, case file import, source-specific context windows and optional user-triggered ETW captures. Avoid claiming “recording paused” if only UI playback is held; Rust recording never stops while Task is running.

**P4: visualization QA.** Evaluate live 128+ logical CPU and multi-socket systems, 20k/50k process populations, mixed DPI, narrow windows, Windows high-contrast and both color schemes. Test no CLS during new native frames, no unnecessary rerenders of Processes, keyboard reachability, scroll/focus preservation, and stale-timeout reporting.

Microsoft primary references:
- Performance counter-based system diagnosis: https://learn.microsoft.com/en-us/troubleshoot/windows-server/performance/troubleshoot-performance-problems-in-windows
- ETW design and source types: https://learn.microsoft.com/en-us/windows-hardware/test/weg/instrumenting-your-code-with-etw
- Windows Performance Recorder and Analyzer: https://learn.microsoft.com/en-us/troubleshoot/windows-server/support-tools/support-tools-xperf-wpa-wpr

## Non-goals / hard boundaries

No automatically initiated third-party requests, passive collection of user communications/content, automatic ETW admin session, persistent process name/path log by default, attribution of CPU temperatures without an actual CPU sensor identity, PID-only process actions, or overlay of current hardware readings onto unobserved historical instants.
