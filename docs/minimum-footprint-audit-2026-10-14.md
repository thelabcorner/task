# Task — minimum-footprint investigation and first implementation pass
**2026-10-14 · Existing Task checkout, no branch change**

## Scope and boundary

This pass inspected the real native samplers, mounted/retained React collectors, Flight Recorder history, icon cache, GPU and sensor history, Windows UI process measurements and existing performance evidence. The objective is to minimize CPU, resident memory, allocation churn, IPC serialization, native polling overhead, idle wake-ups and disk operations **without fabricating measurements or silently reducing recorder fidelity**.

The checkout is currently predominantly Git-untracked; no unrelated source was reset, staged or committed. Other work may be running concurrently. The measured native application process was not verified to contain this exact latest source revision.

## Implemented: shared generation-aware device polling

Previously:
- Devices mounted its own `useDeviceMonitor()` 1.5s timer and complete `get_device_snapshot` IPC.
- Performance's persistent telemetry keeper mounted a second `useDeviceMonitor()` cursor (1.5s foreground, 4.5s off-tab).
- Devices' physical-disk panel also mounted a second `usePhysicalDisks()` while Performance retained another disk collector.
- Two frontend consumers could independently transfer, retain, and react to the same native snapshots, with no reason to duplicate them.

Now:
- `src/lib/shared-snapshot-poller.ts` implements a generic provider-local external store with **one immutable snapshot, one native cursor, one outstanding call and one timer** across any number of consumers. The fastest active consumer controls the cadence. Acquiring a second consumer does not generate an extra immediate IPC burst.
- `src/lib/device-snapshot-store.ts`, `src/hooks/use-device-monitor.ts` and `src/hooks/use-physical-disks.ts` share the provider stores while preserving hook return shapes and explicitly requested refresh actions. The native system-device sampler remains independent of WebView2.
- `system_devices::DeviceMonitor::since` and Tauri command `get_device_snapshot_since` deliver `None` if the generation is unchanged, avoiding repeated JSON serialization of the device inventory. The original `get_device_snapshot` remains registered for compatibility.
- Polling unsubscribes and timers stop when no consumers remain, and pause upon minimized/hidden state. Late completions cannot publish while suspended. Errors retain the last valid snapshot rather than blanking panels.
- GPU/NVML and Hardware already have centralized keepers; no redundant second subsystem was introduced. Port monitoring is lazy and remains untouched.

Tests cover two owners sharing one request/timer, priority given to the faster foreground cadence, unchanged generation suppressing re-render, error recovery, and zero timers while suspended. A Rust test verifies `since` returns the same underlying `Arc` only for newer generations.

**Expected improvement**: removes unnecessary independent frontend timers, redundant JSON transfers of unchanged device generations, extra frontend snapshot ownership and associated React updates. No controlled whole-app before/after CPU or RAM delta has yet been recorded.

## Implemented: linear history cleanup

`src/components/performance-telemetry-keeper.tsx` previously searched *all disks and their volume letters again for every historical key*. This can become O(history keys × disks × volumes) during device churn; it also dropped legitimate volume series when native `volumes` contained the identity but `volumeLetters` did not.

The new `src/lib/performance-history-pruning.ts` constructs sets of live disk and volume identities once, then removes absent history keys in O(history keys + devices + volumes). It preserves other providers, and accepts both native volume identity sources. Three tests cover departed devices, incomplete `volumeLetters`, and a 64-disk stress fixture with 768 retained metric keys. This is a worst-case CPU and correctness fix; not a claimed mainstream benchmark speedup.

## Measured evidence

### Production renderer (browser-only synthetic workload)

`TASK_BENCH_PRODUCTION=1 node scripts/bench-webview-processes.mjs 1000,5000,20000`, Chrome, 1440×900, approximately 5.5 seconds per case:

| Processes | JS heap used | p95 frame gap | Long tasks | Mounted rows | Script execution over observation |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 7.5 MiB | 16.8 ms | 0 | 31 | 0.0548 s |
| 5,000 | 13.8 MiB | 16.8 ms | 0 | 31 | 0.0921 s |
| 20,000 | 31.9 MiB | 16.8 ms | 0 | 31 | 0.2012 s |

All three reported no page errors. **Not** an actual native IPC/WebView2 result, no before/after causal speedup inferred.

Earlier source-backed Task benchmarks (`docs/task-hotpaths-continuation-2026-10-11.md`) measured whole process snapshot JSON at ~424,594 bytes for 1,000, ~2,128,495 for 5,000 and ~8,630,292 for 20,000 rows. Those values are debug serializer experiments, not today's precise native transport timings. Nevertheless their scaling and the observed browser heap show that full-process snapshot transport is the highest-potential remaining *architectural* memory/CPU reduction, not DOM-row count.

### Actual Windows native/runtime footprint — exploratory only

One local `Get-Process` observation of the running Task executable showed ~40.7 MiB **private bytes** and 71.2 MiB working set; one associated direct child `msedgewebview2.exe` showed ~40.6 MiB private bytes and 119.3 MiB working set. These are unsynchronized Windows process counters, not private committed totals for the entire WebView2 tree. Shared resident pages cannot simply be summed to obtain physical unique RAM. Task processes were observed restarting during concurrent project activity; this is **not** a clean, repeatable before/after experiment or verified deployed build measurement.

The existing native collector reuses a ~2.2 MiB kernel query backing allocation rather than allocating a new 256 KiB buffer and retrying each 900ms sample. The prior controlled collector experiment found 100.671ms median fresh vs 58.555ms reused enumeration (~924 processes); do **not** undo that retention merely to report a smaller allocator footprint.

## Audited and deliberately left unchanged

- **Native sampler**: main process collector runs ~900ms, Arc-shared process rows, exact creation tokens, native buffer reuse, optional history via bounded nonblocking queue; no new Shell/icon work in collector.
- **Flight Recorder**: bounded 360-frame in-memory ring; optional archive shares Arc frames, serializes compact histories, Zstd groups and SQLite quota; icons remain external references, not PNG blobs per frame.
- **Hardware/OHM**: up to 600 sensors, 128-point history per sensor, three-miss hotplug eviction. Can retain many JavaScript point objects at the declared cap; but reducing cap would remove user-visible history. Benchmark and consider compact storage separately before altering the schema.
- **WDDM GPU**: caps adapter count and per-engine history, prunes absent adapters. A potentially CPU-heavy `appendWddmHistory` scans historic node arrays at each generation; quantify its cost with a realistic many-engine fixture before changing.
- **NVML and WDDM collectors**: single native workers; frontend Nvidia already has one shared keeper. Minimized native cadence is slower, with native wake support.
- **Icons**: disk cache, bounded native + renderer heaps, viewport-first queues and shared recorder process metadata are already implemented in `docs/shared-process-icon-cache-2026-10-14.md`.
- **Process table**: viewport virtualization, structural-sharing reconciliation and stable sort behavior already exist. Do not replace this with an unprofiled full DOM, worker transfer or eager icon fetch.
- **Reputation**: bounded 1,024-entry session maps with identity listener cleanup; no automatic network scans from sampler.
- **UI**: two usages of `useVisibleClock` currently create two 1s timers when both mounted; a shared timer could eliminate one wake source, but the impact is minor compared with full roster IPC and Windows collectors. Graph rAFs observed are event-driven/limited animation, not blanket infinite redraw loops.

## Ranked next architecture work

**October 14 continuation:** the previously proposed generation-safe compact
process transport has now been implemented and wired to the React monitor.
Live Windows native enumeration of 848–862 processes produced five sequential
deltas with **77.2–88.6% less serialized JSON** than equivalent full snapshots.
The previous full process roster is retained only during active frontend delta
readership, and released when minimized/idle. See
`process-delta-footprint-2026-10-14.md` for protocol invariants, implementation
files, full tests and careful scope/limitations. This closes the code
implementation of the P0 delta candidate but **does not** replace the P0 need
for actual WebView2 transport/working-set measurement.

| Priority | Item | Why | Required evidence / safety conditions |
| --- | --- | --- | --- |
| P0 | **Real WebView2 snapshot transfer instrumentation** | Establish actual serializing/transferring/parsing/committing cost and private commit before changing protocol | Rust serialize timing, bytes per generation, WebView parse/reconcile/React commit, missed frame events, Task + WebView2 child tree, baseline vs candidate under 500–5k processes |
| P0 | **Generation-safe compact process delta transport** | Could replace complete ~O(P) JSON payload with changed-field masks and create/delete events | Strict full snapshot resync; exact (PID, FILETIME) generation identity; no silent zero for missing data; no out-of-order and no stale termination target; measure memory vs CPU and full-row fallback |
| P1 | **Cold/Warm UI telemetry tiering** | Previously visited Performance and Hardware keep collecting JS history off-tab; may unnecessarily retain caches/wake renderers on constrained machines | User-visible graph continuity vs resource budgets, native Flight Recorder independence; measure on/off tab and after restore |
| P1 | **Sensor history representation** | 600×128 object points worst-case, plus temporary arrays and GC | Compare typed arrays/rings and lazy chart adapters, preserve null gap semantics, timestamps, source identity and React snapshots |
| P1 | **Native optional-provider CPU attribution** | PDH/WMI/NDIS/GPU consumers can be expensive regardless of visible tab, but recorder uses independent evidence | Per-provider CPU time and allocations; only reduce low-value cadence with explicit fidelity tradeoffs, keep recorder evidence honest |
| P1 | **WebView decoded-icon footprint** | DataURL byte budgets do not constrain decoded image cache or GPU textures | Native WebView2 process metrics before/after icon-heavy scrolling; avoid invalidating visible imagery just to save string cache |
| P2 | **Consolidate visible-clock timers** | Two component-level 1s clocks when inspector mounted | Confirm timer/wakeup savings; retain minimized and restore behavior |
| P2 | **Disk cache cleanup bursts** | Prunes read directory metadata and sort thousands of entries every write batch | Instrument actual stall p95; optional background incremental LRU/index only if clear benefit |
| P2 | **Recorder archive scrub memory** | Historical range state up to 360 frames plus active ring; separate by product design | Profile multi-hour scrub+resume; release stale archive buffers if warranted without losing selected recording context |

## Validation and limitations

- Rust native suite after `get_device_snapshot_since`: **151 passed, 28 ignored, 0 failed**; Clippy strict and rustfmt check passed.
- New shared snapshot and disk-pruning unit tests: 6/6 passed, with no browser/native APIs required.
- Dedicated end-to-end headless Chrome test `pnpm test:telemetry:ui` passed
  with both Performance and Devices mounted: only **4 device snapshot reads**,
  **3 physical-disk reads**, and **0 legacy full-inventory device calls**
  across a 5.3-second observation window. Both generations remained shared
  and there were no page errors. This is a single controlled harness run,
  not a measured improvement against the former two-poller implementation.
- TypeScript diagnostics passed; **280 JavaScript tests passed, zero failed**.
  The production frontend build passed and verified production React across
  **28 JavaScript chunks** after the final runtime/source changes.
- The main `test:ui` script failed waiting for an existing `Sort by CPU usage` button at `scripts/ui-smoke.mjs:181`; it did not validate these changes. The separate Flight Recorder smoke test had previously failed on a historical Devices fixture count. These remain test-workbench reconciliation issues, not proven feature failures or passes.
- No claim of whole-app RSS reduction or native deployment is made without a paired verified build-and-run experiment.
