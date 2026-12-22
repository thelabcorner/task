# Task

**Task Manager for developers.** Tauri 2 + Rust + WebView2 + React 19 + TanStack Virtual.

Product inspiration: Windows Task Manager × Sysinternals Process Explorer × Microsoft PowerToys × JetBrains IDE × macOS polish. New York dense, shadcn zinc, light and dark, no glassmorphism.

## Latest agent integration (2026-10-31)

The opt-in, local-only, session-scoped MCP companion now exposes seven tools:
`task_status`, `task_find_processes`, `task_inspect_process`,
`task_recent_history`, `task_open_view`, `task_ui_status`, and
`task_focus_process`. The new focus operation opens the existing Processes
inspector by *exact PID and decimal Windows creationTicks*, verifies the
native sampler generation, and reports pending/confirmed/not-found/expired
receipts. It performs **no process or service mutation**. Native, protocol,
and pure renderer-resolution tests are present; live WebView2 focus acceptance
and release packaging remain outstanding.

Agent process pagination also avoids a full roster sort for large, unordered
shallow queries while keeping exact ordering and generation-bound cursors.
See [October 31 implementation and verification](docs/agent-mcp-process-focus-2026-10-31.md)
and the [original MCP security prototype](docs/agent-mcp-readonly-prototype-2026-10-14.md).

## Implemented

- **Startup apps native backend (Dec 2026):** Enumerates Windows Run/RunOnce
  registrations, Startup folders, packaged startup entries, and supplemental
  WMI records without executing their registered commands. Task Scheduler
  logon/boot tasks are now enumerated and toggled through **native Task
  Scheduler COM**, not `powershell.exe`, `schtasks.exe`, or `cmd.exe`.
  Opening and refreshing this tab launches **zero console subprocesses**.
  Mutations revalidate registered task path, trigger type, action command and
  enabled state; bulk operations reuse one COM connection. Frontend and native
  refresh requests coalesce in-flight work without creating new samplers.
  Source completeness and read-only handling of protected Windows tasks are
  preserved. The native integration census covers registry, folders, 63
  scheduled tasks and 9 supplemental WMI entries on the tested machine.
- Independent Rust sampler thread, approximately 900 ms cadence, with short-lock immutable snapshot publication.
- Adaptive minimized mode: when the main Task HWND is minimized, process
  snapshots slow to an 8-second cadence; optional GPU, disk, hardware, CPU
  Utility, and system-counter workers also reduce their sampling rates.
  Native workers share an event-driven wake gate and resume immediately when
  the window is restored; no global timer-resolution or process-priority tweaks,
  no forced memory trimming, and no foreground polling slowdown. The frontend
  fully suspends recurring snapshot/history IPC and rendering-state updates
  while minimized, then fetches the latest immutable native generation on
  restore. Essential process sampling wakes immediately while optional GPU,
  disk, hardware and device samplers use a bounded 110–400 ms restore stagger
  to avoid competing with the first WebView paint. Canvas/RAF work also uses
  native activity state, not just browser visibility. VirusTotal auto-lookup
  pauses new work while minimized.
  **Settings → Monitoring → Reduce work while minimized** is enabled by
  default. Disable it to preserve foreground-rate native collection and finer
  history while minimized; React/UI polling still pauses until restore.
- Process rows published as shared immutable slices (Arc<[ProcessRow]>); cloning a snapshot is O(1) rather than cloning all names/paths. PID-and-start-time metadata cache avoids unnecessary repeat string allocation and is pruned each sampling generation.
- Sequence-aware native polling skips repeat transport when no new snapshot is available; frontend structurally shares unchanged row objects between samples.
- Stable process ordering, optional 5-second and live re-ranking, plus pointer-aware hold so CPU spikes do not constantly move a selected row.
- Process Explorer-style optional ancestry tree (iterative, guarded against cycles and invalid parents), with collapse/expand and bounded search syntax including CPU/memory conditions.
- Fixed-capacity native forensic history of leading CPU and I/O processes, without on-disk writes.
- **Flight Recorder V4** is a separate, lazily loaded primary navigation tab
  (sidebar, command menu, context navigation, Ctrl+9). It uses the existing
  nonblocking single-slot native recording worker and 360-frame RAM ring,
  transferring only strictly newer generations while the tab is open.
  Session-cached history, dual three-lane timestamped SVG timeline views
  (CPU/memory/process-I/O or physical disk/network/GPU), accessible keyboard
  scrubber, 1m/3m/full-window inspection, detected threshold crossings
  and real acquisition gaps, detailed native metric breakdown, three historical
  top-eight CPU/private-memory/I/O leaderboards, full-precision PID+FILETIME verification before
  opening a running process, and per-process recorded-appearance trajectory.
  A session-retained **Pin selected sample** reference enables before/after
  inspection across time or tab switches, with percentage-point differences
  for CPU/memory and signed rate/count/sampler deltas. Only an explicit pinned
  frame is retained independently of the rolling buffer (no extra telemetry
  sampling or permanent process archive).
  The Process toolbar's Trace action carries the selected **exact** process
  identity into Flight Recorder. Explicit local JSON export supports an
  incident (±30s) or the visible window, including provenance and process
  names, without requiring disk recording to be enabled. No automatic ETW,
  network traffic, persisted recording or extra CPU sampler is introduced by
  merely opening the tab. Persistent history is strictly opt-in.
  The same optional native history worker captures a fixed **24-evidence cap**
  per process frame from preexisting immutable physical disk PDH, network,
  OpenHardwareMonitor WMI, NVIDIA NVML and Windows WDDM snapshots. This
  preserves independent source timestamps and measurements across tab
  navigation even when their short frontend graph histories disappear.
  A fair per-source budget reserves slots for up to 3 busiest physical disks
  (active time and bytes/s), 4 busiest network interfaces, 6 CPU sensors,
  2 NVIDIA GPUs (load + temperature), and 4 WDDM GPU engine readings.
  All readings are bounded to ±3.5 seconds of their process frame and annotated
  with their actual timestamp/source; missing values stay unavailable.
  Temporary chart histories can supplement absent native sources but never
  override authoritative recorded ones. Disk/GPU/CPU thermal thresholds are
  signals, not automatic fault diagnoses. Deliberate 8-second minimized
  cadence is distinguished from unexplained collection gaps.
  Expired pinned selection is never silently replaced by a newer frame.
  Temporal proximity never asserts causality, and process I/O is never
  called physical disk throughput.
  V4 adds a process-local **monotonic `Instant` clock domain** to the
  primary sampler and each native disk, network, OHM, NVML and WDDM provider.
  Every native cross-domain reading includes its own source generation and
  monotonic acquisition tick, preserving source identity when multiple
  process frames reuse one slower device sample. The timeline, 1/3/full-window
  filter, ±30s incident export, source comparisons and source alignment
  prefer monotonic time when both observations support it; old V3 records
  remain readable using wall-time fallback. A detectable wall/monotonic
  offset discrepancy is shown rather than inventing temporal proximity
  from a manually adjusted system clock. Untrusted browser-only history
  fallback is suppressed during such discrepancies.
  Native recorder integrity now exposes exact nonblocking one-slot
  backpressure drops, total successful captures, ring-buffer overwrite count,
  worker disconnect state and oldest/newest retained generations. These
  counters distinguish lost optional forensic frames from expected rollover
  without blocking the primary Windows process sampler. The historical
  memory leaderboard additionally retains top-eight private resident
  working-set leaders and makes them traceable by exact process identity.
  It also detects measured increases of at least 256 MiB in the same
  process's private working set across top-eight memory appearances up to
  60 seconds apart. These are evidence-based growth signals—not a claim
  that the process leaked memory.
- **Historical Flight Recorder V5 Zstd archive prototype (test-only baseline):**
   This pre-Pcodec writer is no longer part of the app runtime; it remains in Rust
   test builds for same-trace comparison. Existing archive files are left untouched,
   with no migration or compatibility work in this sprint. The original prototype
   behavior was:
   The native archive is **disabled by default**. Once enabled through Flight
  Recorder, an independent worker batches native frames into short FULL-sync
  SQLite WAL recovery transactions and seals independently readable 60-frame
  Zstd-1 chunks with SHA-256 checksums. Indexed, bounded time-range queries
  let users open historical timestamps across application restarts without
  pushing days of raw data into React. Live recording is independent of
   inspecting the archive. The prototype pruned exact blocks older than
   seven days or above a 512 MiB compressed-payload budget; that was not a
   guaranteed duration or a full database-file hard cap.
  The archive is hardened for minimal idle overhead: no archive writer thread
  or channel before initial opt-in; after activation a bounded **8-frame**
  queue and 8-frame retry buffer, one reused SQLite writer handle instead
  of opening/reinitializing the database each batch, SQLite cache caps (512
  KiB writer, 256 KiB reader), 512 KiB thread stack reservation, and explicit
  connection release when disk history is disabled. Chunk sealing concatenates
  already-serialized native JSON rather than parsing 60 nested frames into
  large temporary trees and serializing them again. The worker does not own
  the object that owns its channel, eliminating a reference cycle; the final
  archive handle joins and closes the worker and its Windows file handles.
  The archive failure modes and limits are documented in
  `docs/flight-recorder-v5-history-design.md`. Saved durable cases,
  seven-day min/max overview rollups, cross-workspace historical deep links
  and full-recording codec selection are **not yet implemented**.
  **Compression research:** `scripts/research/gorilla-hybrid.cpp`
  prototypes bit-exact Gorilla XOR, plus eight independently seeded lanes
  inspired by the upstream middle-out design; upstream middle-out is kept
  only in `scripts/research/` and is not linked into the production binary.
  Synthetic same-column benchmarks compare original middle-out, Gorilla,
  middle-out-shaped Gorilla, Zstd/Brotli, and cascaded variants. Initial
  wins vary by metric; no single codec is yet a universal choice.
  `node scripts/benchmark-flight-recorder-codecs.mjs 1200` runs a deterministic
  synthetic whole-frame and seekable-chunk baseline. All numerical codec tests
  require bit-exact roundtrips and are not production throughput guarantees.
  A pinned before/after reference now includes an exact-identity cross-domain
  comparison for CPU hardware sensors, physical disks, network interfaces
  and GPU counters. Each row uses the same source, ID, metric and units at
  both independent source timestamps, with observed values and signed
  difference. Missing sides remain unavailable rather than becoming zero;
  selecting a different provider with the same friendly name is never
  considered the same measurement.
  See `docs/flight-recorder-v2-2026-10-13.md` for the provenance matrix,
  failure modes, research seeds, and future ETW integration boundary.
- **Flight Recorder Pcodec two-tier history:** one unified timeline reads a
  bounded ready-frame tail, lossless Pcodec-compressed RAM blocks, and optional
  local SQLite history. Independently readable blocks usually contain about 60
  frames and preserve exact sample timestamps/sequences, process generations
  and ranks, source evidence, and missing-versus-zero semantics. Background
  spill keeps the RAM block available until disk commit; range queries combine
  the tiers and show actual retained bounds and gaps without an archive picker.
  Disk recording is opt-in, defaults to a requested 24-hour retention (with
  shorter choices and a seven-day option), and has its own byte cap; RAM has
  a separate hard budget. The caps can shorten actual coverage. The former
  Zstd path is test-only; existing archive files are left untouched. See
  docs/FLIGHT_RECORDER_PCODEC_SPEC.md for format, measurements and open proof
  boundaries.
- **Flight Recorder V6 power-user workbench UI:** replaces the original
  scroll-heavy dashboard layout with a Hardware/JetBrains-style docked shell:
  a searchable Signal Explorer, dominant timestamped Timeline, and contextual
  Summary / Processes / Devices / Compare inspector tabs. Compact New York
  zinc toolbar, status ribbon and bottom statusbar reuse the existing app's
  light/dark variables and typography; no card wall, gradients, glass or
  duplicate application navigation. Main-window controls expose Live, a
  disclosed historical jump, Refresh, incident export and overflow actions.
  Archive settings, diagnostic counters and privacy details are on-demand
  rather than permanent full-width rows. Source-specific metrics, leader
  tables, exact-identity comparisons, case export and the optional historical
  overview are retained behind intent-based controls. Ctrl+F searches signals,
  keyboard arrows traverse signal rows and inspector tabs, and the timeline
  retains its sample scrub shortcuts. Compact layouts automatically collapse
  Signal Explorer into an on-demand overlay, then vertically dock the
  Inspector at narrower widths. See
  `docs/flight-recorder-ui-v6-workbench.md` for the product and UX contract.
  Native collector and compressed archive behavior remain unchanged.
- Performance charts and Flight Recorder's inspector are independently
  lazy-loaded, reducing the Processes screen's initial JavaScript payload.
- Performance history continuity: after the first Performance visit, one
  lazily mounted renderless telemetry keeper retains bounded (90 actual
  observations per metric) disk, Ethernet/network, NVIDIA, and Windows WDDM
  histories for the current desktop session. Leaving Performance fully releases
  its Canvas charts, virtualized resource rail, tooltip/animation observers and
  DOM without clearing history. Re-entry uses the retained samples and current
  native snapshots immediately. Frontend reads slow to roughly 4.5s while
  another tab is selected, return to their normal 1.5–2s cadence on re-entry,
  and stop while Task itself is minimized. The main process table never
  subscribes to this telemetry cache. Performance rail/detail scroll positions
  are preserved for the session, without localStorage writes per scroll.
  Charts label only actual finite readings within their visible timestamp
  window—not a fabricated number based on sample buffer length.
- Hardware history continuity: the first Hardware visit (or first Devices →
  GPU visit) lazily installs a renderless OpenHardwareMonitor WMI history keeper. It retains at
  most 128 **actually observed** timestamped readings per physical sensor
  identity, including explicit null gaps and bounded device-removal eviction.
  Selecting another Task tab unmounts every Hardware chart, rail Canvas, UI
  observer and tooltip but does **not** reset readings or selected device,
  sensor, filter, graph span, grid layout, or session-only rail/detail scroll.
  WMI frontend reads are normally 3 seconds on Hardware and about 6 seconds
  in other views. Native minimized state suspends these reads completely.
- One shared, lazily mounted NVIDIA NVML frontend poller now supplies the
  Performance, Hardware, and Devices views instead of independent duplicated
  NVML requests. It uses a 1.5-second active / 4.5-second off-view cadence
  and suspends with the minimized window. GPU UUID-derived sensor identities
  survive NVML index changes; different physical devices never share history.
- Performance detail inspection follows Hardware's dense, native-oriented
  hierarchy: device/type heading, measured chart and five observed-window
  statistics (current, min, max, mean, actual sample count), followed by
  CPU/memory/disk properties. Network interfaces also have an independent
  measured receive/send SVG graph (no extra Canvas or polling thread) and a
  structured property table of locally observed IPv4/IPv6 CIDR addresses,
  default gateways, DNS resolvers/suffix, DHCPv4 server, physical address,
  interface ID/index, operational state, link rates, MTU and route metrics.
  The Windows IP Helper inventory refreshes only every 30 seconds in the
  existing native device collector; throughput still refreshes at its normal
  interval. Adapters match their exact OS alias/ID or a **unique** matching
  physical MAC address, never a fuzzy name match or ambiguous MAC between
  VPN/virtual adapters. Disconnected/unbound NDIS interfaces are included
  when Windows enumerates them. Missing OS data is shown as unavailable.
- CPU Performance overhaul: a native-metric-aware diagnostics inspector now
  separates CPU time from Windows PDH processor utility, and groups topology
  (sockets, physical cores, logical CPUs, NUMA, cache, virtualization) from
  live OS activity counters. The logical CPU inspector includes independently
  sampled per-processor utilization, hottest/coolest logical CPU, average,
  measured spread and count at/above 80%. Missing/nonfinite readings remain
  missing; no false CPU=0. A compact indexed grid allows focus on an individual
  logical processor's full-size existing 60/90-second Canvas trace, either by
  keyboard-accessible button or direct click on the logical Canvas matrix.
  Focus persists across tab unmount/remount as a validated workspace preference,
  and all panes reuse **one Canvas**, not N canvases for N cores.
  The top-five measured processes are selected with an O(processes·5) pass,
  without sorting/mutating the large process snapshot; first-observation CPU
  deltas are excluded. Each row navigates to an explicit PID search in Processes.
  The UI does not attribute a process to a specific logical core.
- Optional CPU hardware sensor overlay: disabled by default, and while disabled
  does not subscribe to Hardware telemetry or increase its polling cadence.
  Opting in activates the existing Hardware keeper only when CPU is selected,
  reusing OpenHardwareMonitor WMI readouts for identified CPU temperatures,
  clocks, power, fan speeds, and voltages. GPU/mainboard sensors are filtered
  out, invalid sensor values are rejected, and a 15-second one-shot timer
  prevents stalled CPU temperatures appearing live indefinitely.
  Native CPU collection and the main performance graph never depend on OHM.
  Performance disk/network/WDDM/NVML frontend polling uses fast 1.5–2-second
  cadence only for the selected resource family; unrelated rail mini-graphs
  refresh at roughly 4.5-second cadence with no new background workers.
  Browser stress suite `pnpm test:cpu:stress` covers 24, 64, 128 and 256
  logical CPUs with 20,000 simulated processes and verifies single-Canvas
  fidelity, layout overflow, focus persistence and per-draw timing.
  Network detail has a compact sticky section navigator (traffic, IP & DNS,
  adapter, packets, public egress). Local IPv4 CIDR prefixes are accompanied
  by their correctly derived dotted-decimal subnet masks. The **Refresh local** action sets a one-shot flag
  consumed by the existing background sampler, not a second polling thread;
  the last configuration acquisition time is surfaced in the UI.
  A separate on-demand GetIfEntry2 snapshot reports Windows NDIS
  unicast/non-unicast packet totals, errors, discards, unknown protocols and
  egress queue length. It polls at most once per five seconds **only while
  a network inspector is mounted**, via the bounded native worker pool, and
  is suspended when Task is minimized. The core device sampler never performs
  NDIS inspection. The native API verifies interface index **and** GUID to
  protect against interface reuse; a bounded 32-interface session cache
  restores readings on tab changes. All 64-bit packet totals cross the
  JS boundary as strings without precision loss.
  Disk and network dual-direction SVG graphs now separate actual consecutive
  readings from clock gaps using faint dashed spans. Missing counter values
  are never bridged or treated as zero; combined traffic requires BOTH
  direction counters to be available. A temporarily removed adapter falls
  back visually to CPU without destroying the remembered selection, which
  is restored if the same adapter reappears.
- Public internet egress IP is **never** retrieved automatically. Its
  deliberately separate Look up control performs two concurrent timeout-limited
  HTTPS requests to api.ipify.org (IPv4) and api6.ipify.org (IPv6) on explicit
  click, validates each protocol family, handles systems without public IPv6,
  and caches successful results for at most five minutes in renderer memory.
  The UI explicitly warns that public egress may identify a NAT/VPN/proxy,
  not the local selected interface. No new telemetry or tracking service
  is contacted by simply opening Performance.
- The Tauri command surface accepts sequence-aware snapshots and history only; unused unconditional full-roster/whole-history endpoints are deliberately not registered.
- Standalone native `task-rescue` executable works without WebView2: enumerate processes, inspect a full-resolution creation token, and request termination using that exact token.
- GUI termination also uses string-encoded 64-bit Windows FILETIME tokens verified twice: when presenting the confirmation and on the same process handle used for termination.
- CPU, memory, virtual memory, all-process I/O counters and stable process IDs.
- TanStack-virtualized process table, searchable by name, path, PID, sortable columns, standard/Power view and right-side inspector.
- Click-to-arm Windows crosshair targeting (`Ctrl Shift W`). Hover desktop windows for an outlined native preview and live process-grid reveal; click to select without activating the target, or press Esc/right-click to cancel. The mode never switches tabs or steals foreground focus. When Task is minimized, expensive live scrolling is skipped; a committed selection is revealed on restore. The 120-second bounded worker uses a temporary, immediately removed mouse hook only for non-activating selection clicks, while sampling and window hit-testing happen outside its O(1) callback. Only HWND transitions cross the native/WebView boundary; identity lookups are O(1) against an index built only while targeting. The normal sampler is unchanged.
- GUI termination first obtains a Windows FILETIME creation token as a decimal string (avoiding JavaScript's 53-bit integer limit). Termination then checks that exact token on the same Windows process HANDLE used to request termination.
- Standalone `task-rescue.exe` CLI: lightweight list, inspect full Windows FILETIME identity, and explicitly confirmed exact-token process termination without any WebView.
- Responsive light/dark layout, compact density, CPU/memory history, shortcuts, persisted preferences and explicit sample freshness.
- Desktop-first visual shell: bundled local Inter Variable, Windows-style command bar, Task Manager-inspired process header totals and activity heat, lightweight tool-pane sidebar, full-height process grid, dedicated Details view and a navigable CPU/Memory performance surface (not metric dashboard cards).
- Browser-only preview uses visibly labeled simulated process data; native execution reads the actual machine.

## Run

### VirusTotal column · opt-in automatic checks

The VirusTotal process column can automatically query Microsoft Sysinternals
Sigcheck for reputation results **only after explicit opt-in** in Settings →
VirusTotal · Automatic reputation. Both the service-terms acceptance and the
automatic-check toggle must be enabled; the column must also be visible on
Processes. All defaults are **off**. A separate settings action exposes the
column. No API key is stored. Turning off automatic checks, hiding the column,
or leaving Processes immediately stops **new** queries; a request already
running in the native worker may finish.

- The UI maintains batches of 8 process identities, but **only one Sigcheck
  process executes at a time**. Active virtualized rows take priority over
  the remaining roster. The ordinary sampler is never blocked by lookups.
- The frontend schedules requests at least 22 seconds apart. The Rust
  automatic lookup entry point independently enforces a 22-second spacing and
  a 400-attempt safety budget per running application instance/UTC day.
  Native cache hits do not consume that budget. API/license restrictions can
  be tighter or differ by account/provider; these guards are conservative.
- Sigcheck uses `-vt -v -h` (hash-only query), **not `-vs`**: unknown files
  are **not uploaded**. Executable SHA-256 values are transmitted to
  VirusTotal. Task verifies Microsoft Authenticode on Sigcheck and compares
  its reported SHA-256 against a pinned, locally hashed executable.
- Every automatic request includes the full Windows creation FILETIME token;
  PID recycling, including within a single second, fails closed. Unsupported
  or inaccessible images are not assigned made-up verdicts.
- Visible cells distinguish queued, checking (spinner), unknown, completed
  detection counts, and failures. Provider throttling/failure pauses the
  batch until explicitly retried. Results are ephemeral, bounded and shared
  with manual inspector results.
- VirusTotal's Public API is restricted to noncommercial workflows; observe
  the service terms and use appropriate licensing for commercial deployments.
  Integration tests do **not** send real file hashes or executable contents.

On Windows with Rust/MSVC, WebView2 Runtime, Node 24 and pnpm installed:

    pnpm install
    pnpm tauri dev

`pnpm tauri` uses a small launcher that resolves a real `cargo.exe` on Windows, including this workstation's redirected W: Rust toolchain. It avoids Tauri CLI startup failures caused by environments exposing only `cargo.cmd`. It does not alter system-wide PATH.

Browser-only HTML development, with simulated data:

    pnpm dev

Independent rescue binary (Windows, useful when WebView2 is unresponsive):

    cd src-tauri
    cargo build --bin task-rescue
    .\target\debug\task-rescue.exe list 40
    .\target\debug\task-rescue.exe inspect PID

The CLI prints the exact creation-time token and a command to terminate that exact process using `--yes`. It refuses PID-only termination. Do not attempt to terminate system-critical processes.

## Validate

To verify tab-switch continuity and resource cleanup with a headless
20,000-process browser fixture, run `pnpm test:performance:cache`. The fixture
injects real-shaped timestamped disk/Ethernet snapshots without touching
Windows drivers or external services, then performs repeated tab navigation.
It verifies history growth across unmounts, Canvas cleanup while off-tab,
resource selection and virtualized resource-rail scroll restoration. The
measurements are headless browser navigation timings, **not** native WebView2
window-restoration latency.

To check minimized WebView behavior without touching the native desktop, run
`node scripts/ui-minimized.mjs`. This uses a headless, simulated 20,000-process
view. It verifies that the process grid remains unchanged for 2.3 seconds of
simulated page inactivity, resumes updating after restoration, and survives six
alternating compact/maximized viewport resizes while keeping the process table
virtualized. It emits per-resize latency measurements. This is a frontend
regression test—not a native HWND restore-latency or CPU-usage benchmark.

    pnpm test
    pnpm build
    cd src-tauri
    cargo test --all-targets
    cargo clippy --all-targets -- -D warnings

For a standalone rescue CLI, from `src-tauri`:

    cargo run --bin task-rescue -- list 40
    cargo run --bin task-rescue -- inspect <PID>

The deliberately explicit `kill PID CREATION_TICKS --yes` operation requires a current full-resolution identity token; PID alone is insufficient. Never try a destructive command simply to test the tool.

To compare 20,000-process order reconciliation approaches on your workstation:

    node scripts/bench-index.mjs 20000 80

The browser smoke command (`pnpm test:ui`) is configured in `.github/workflows/ui.yml` to run on hosted Windows GitHub Actions, **not on this workstation**. It exercises virtualization, search, themes, custom controls, Power view, inspector, charts and scroll; screenshots are retained as workflow artifacts.

## Code map

- src-tauri/src/monitor.rs: native process sampling and verified Windows termination.
- src-tauri/src/lib.rs: minimal Tauri commands.
- src-tauri/src/window_picker.rs: bounded crosshair targeting, native hover outline and click interception.
- src/lib/window-target.ts: exact-process identity resolution and temporary PID lookup index.
- src-tauri/src/monitor_history.rs: bounded native CPU/I/O leaderboard history.
- src-tauri/src/process_control.rs and src/bin/task-rescue.rs: full-resolution Windows process identity / independent rescue.
- src/hooks/use-monitor.ts: bounded async browser polling and chart history.
- src/lib/snapshot-index.ts: O(n) structural sharing of unchanged process rows.
- src/lib/process-view.ts and process-query.ts: stable order and structured process filtering.
- docs/performance-campaign-2026-10-10.md: benchmark evidence, algorithmic complexity map, known failure boundaries and next certification gates.
- src/lib/process-tree.ts: iterative ancestry map and collapsed-subtree suppression.
- src/lib/layout-preferences.ts: validated resizable-pane preferences with persistence bounds.
- src/components/compact-select.tsx, compact-switch.tsx, process-context-menu.tsx, inspector-resize-handle.tsx: IDE-style keyboard-accessible controls.
- docs/ux-campaign-2026-10-10.md: design rationale, anti-patterns, interaction contracts, evidence and remaining browser gates.
- src/components/process-table.tsx: TanStack Virtual table and keyboard navigation.
- src/components/metric-strip.tsx and performance-chart.tsx: lightweight trend primitives and on-demand large Canvas resource charts.
- src/styles.css, src/desktop.css and src/components/ui/: shadcn-zinc tokens, native-workbench visual layer and shared controls.
- docs/desktop-shell-campaign-2026-10-10.md: Task Manager / JetBrains desktop redesign, UI contracts, implementation evidence and visual-validation limitations.
- STYLE_GUIDE.md: product decisions, UX and performance contract.

## Evidence and limitations

One headless Chrome test at 1440 × 900 with 240 simulated processes mounted 19 process rows; after scrolling it still mounted 19. UI smoke reported no exceptions or horizontal document overflow at 1050px.
One representative 20,000-row sort plus filtered sort completed in approximately 23 ms in Node 24 on this workstation. Neither number establishes real Windows Task Manager performance superiority.
In a corrected 80-pass warmed and alternating-snapshot comparison, the numeric PID + creation-time ordering index had ~2.99 ms median versus ~12.08 ms for the string-key baseline (~4.03× on this specific reconciliation operation, not end-to-end performance).
The Rust unit suite validates bounded native telemetry history and incremental cursor retrieval. The no-bundle Windows Tauri debug build also succeeded; browser-only smoke tests are not native WebView2 stress tests.

An interleaved 55-run A/B benchmark of the original string-keyed snapshot reconciliation and the optimized PID-indexed reconciliation recorded **15.840 ms vs 1.993 ms median** for 20,000 processes (**7.95× improvement in that specific algorithm**). Full results, methodology and limitations: `docs/performance-campaign-2026-10-10.md`. Reproduce with `pnpm bench:reconcile` and inspect other data-plane operations using `pnpm bench:data`.

A separate 20,000-process stable-order view-index comparison measured **14.537 ms string-keyed versus 3.682 ms numeric-keyed** median (**3.95×** for that operation). Reproduce with `node scripts/bench-index.mjs`. These independent algorithmic wins cannot be multiplied into a whole-app speedup claim.

Not yet implemented: ETW lifecycle sampling, independent crash-rescue broker, thread/handle/DLL inspection, native-side sorting/filtering, dedicated network/GPU providers, adaptive sampling, native WebView2 stress certification, and release signing.

The rescue CLI is an independent recovery utility, **not yet a persistent privilege-separated broker**. GUI and CLI termination compare exact FILETIME identities on the final kernel object, but the GUI's initial acquisition of that token still associates the selected snapshot process by second-resolution creation time. A same-second PID reuse before token acquisition remains a release-blocking edge case. No termination was exercised on a live target during development.

Performance caveat: native snapshot cloning has O(1) shared-storage cost, but serialization to WebView2 is still O(process count). The metadata cache reduces allocation churn but still consumes memory for live-process metadata. The in-memory history is fixed-capacity, not a durable recording service. Browser microbenchmarks are not evidence of worst-case native UI latency.

Sampling freshness is relative to the configured frontend refresh rate (1/2/5 seconds); intentionally choosing a slower refresh must not produce a false "Sample delayed" warning.

**Do not claim Task outperforms Task Manager until controlled p99 latency, memory, CPU and reliability measurements prove it.**