<p align="center">
  <picture>
    <source media="(max-width: 600px) and (prefers-reduced-motion: reduce)" srcset="assets/task-hero-mobile-still.svg">
    <source media="(prefers-reduced-motion: reduce)" srcset="assets/task-hero-still.svg">
    <source media="(max-width: 600px)" srcset="assets/task-hero-mobile.svg">
    <img src="assets/task-hero.svg" width="100%" alt="Task. Task Manager for developers. The Task boot mark — an activity pulse on a rounded tile running its canonical signal-chase — beside its name, above three telemetry traces with packets of light travelling along them and an oscilloscope scan beam sweeping across.">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/thelabcorner/task/actions/workflows/ui.yml"><img src="https://github.com/thelabcorner/task/actions/workflows/ui.yml/badge.svg" alt="Task UX validation" /></a>
  <a href="https://github.com/thelabcorner/task/actions/workflows/native-transport.yml"><img src="https://github.com/thelabcorner/task/actions/workflows/native-transport.yml/badge.svg" alt="Task native transport certification preflight" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-27272a?style=flat-square&amp;labelColor=18181b" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/version-0.1.0-27272a?style=flat-square&amp;labelColor=18181b" alt="Version 0.1.0" />
  <img src="https://img.shields.io/badge/platform-Windows-27272a?style=flat-square&amp;labelColor=18181b&amp;logo=windows11&amp;logoColor=53bbda" alt="Windows" />
  <img src="https://img.shields.io/badge/tauri-2-27272a?style=flat-square&amp;labelColor=18181b&amp;logo=tauri&amp;logoColor=53bbda" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/react-19-27272a?style=flat-square&amp;labelColor=18181b&amp;logo=react&amp;logoColor=53bbda" alt="React 19" />
  <img src="https://img.shields.io/badge/rust-stable-27272a?style=flat-square&amp;labelColor=18181b&amp;logo=rust&amp;logoColor=53bbda" alt="Rust" />
</p>

<p align="center">
  <strong>A task manager with a developer's bias — and an evidence habit.</strong><br/>
  Native Windows sampling, deep process inspection, and a forensic timeline in a dense Tauri + Rust + React shell.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#why-task">Why Task</a> ·
  <a href="#features">Features</a> ·
  <a href="#flight-recorder">Flight Recorder</a> ·
  <a href="#agent-access">Agent MCP</a> ·
  <a href="#validation">Validation</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#documentation">Documentation</a>
</p>

---

> **Status:** pre-1.0 (`0.1.0`), Windows-first, and **source-distributed** —
> no installer release has been published yet. Build from source to run it.
> The hosted Windows workflows run the frontend suite and the native
> transport preflight on GitHub Actions; neither is a release certification.

## Why Task

Windows Task Manager tells you *that* a process is busy. Process Explorer
shows you *who* it belongs to. Neither is built for the questions a
developer actually asks — *what spawned this, what changed while I wasn't
looking, what exactly will be terminated, and can I prove any of it
afterwards?* Task is built around those questions.

Product inspiration: **Windows Task Manager × Sysinternals Process
Explorer × Microsoft PowerToys × JetBrains IDE × macOS polish** — compact
New York density, shadcn-zinc theming, light and dark, no glassmorphism.

| Concern | Task's approach |
|:--|:--|
| Sampling | A dedicated Rust sampler thread (~900 ms cadence) publishes short-lock immutable snapshots (`Arc<[ProcessRow]>`), so cloning a roster is O(1) in the shared storage and the UI never sorts or mutates native state. |
| Transport | Sequence-aware polling skips repeat IPC when no new generation exists, and the frontend structurally shares unchanged rows between samples. |
| Identity | Termination and inspection use full-resolution Windows FILETIME creation tokens verified on the same process handle — PID alone is never sufficient, including in the standalone `task-rescue` CLI. |
| History | Flight Recorder keeps a bounded forensic timeline in RAM and, only on explicit opt-in, in local SQLite history — independent of whether the tab is open. |
| Footprint discipline | Adaptive minimized mode slows essential sampling to an 8 s cadence and suspends optional workers behind a shared wake gate; lazy tabs install no pollers until first visited; the Startup tab launches zero console subprocesses. |
| Safety defaults | The MCP companion is local-only, session-scoped, and read-oriented (no process or service mutation). VirusTotal reputation is opt-in, hash-only, and stores no API key. |
| Evidence | Benchmarks, parity audits, and failed controls are checked into [`docs/`](docs/). Claims are scoped to the operation actually measured — Task does not claim to outperform Task Manager until controlled p99 latency, memory, CPU, and reliability measurements prove it. |

## Features

### Processes & inspection

- TanStack-virtualized process table: searchable by name, path, and PID;
  structured queries (including CPU/memory conditions); sortable columns;
  Standard and Power views; multi-selection; Process Explorer-style
  ancestry tree with collapse/expand and cycle guards.
- Right-side inspector with provenance, reputation, wait chains, dump
  controls, affinity and eco-QoS actions, and exact PID + FILETIME identity
  verification before any destructive action.
- Click-to-arm crosshair window targeting (`Ctrl+Shift+W`): hover desktop
  windows for a native outline preview, click to select a process by its
  window without activating the target or switching tabs.
- Optional VirusTotal reputation column, **off by default**: when the user
  accepts the terms and enables it, Sigcheck runs hash-only queries
  (`-vt -v -h`, never `-vs` — files are not uploaded), one at a time, with
  native-side spacing and budget guards. No API key is stored.

### Performance, hardware & devices

- A navigable CPU/Memory/Disk/Network/GPU performance surface following
  the same dense hierarchy as Hardware: device/type headings, measured
  charts, and observed-window statistics (current/min/max/mean/sample
  count) — missing readings stay missing, never invented zeroes.
- CPU diagnostics that separate CPU time from Windows PDH processor
  utility; per-logical-processor utilization with hottest/coolest/spread;
  one shared Canvas for focus traces. Network detail includes adapter
  inventory (addressing, gateways, DNS, DHCP, MTU, routes) and packet
  counters via IP Helper. Public egress IP is **never** fetched
  automatically — it requires an explicit, warned lookup.
- Hardware telemetry (OpenHardwareMonitor WMI), NVIDIA NVML GPU sensors,
  and WDDM GPU engines with per-device history keepers: leaving a tab
  unmounts its charts but retains bounded, actually-observed readings, and
  every poller suspends while the window is minimized.
- Dedicated Devices, Ports, Services, and Startup workspaces. Startup
  enumerates Run/RunOnce registrations, Startup folders, packaged entries,
  supplemental WMI records, and Task Scheduler logon/boot tasks through
  native COM — **zero console subprocesses** on open or refresh.

### Flight Recorder

[**Flight Recorder**](#flight-recorder) is a separate primary tab
(`Ctrl+9`, command menu, sidebar) with a Signal Explorer, a dominant
timestamped timeline, and contextual inspectors. It captures a bounded
forensic window (360-frame RAM ring, ~60-frame independently readable
blocks) with per-source evidence timestamps, and can persist an opt-in
two-tier history to local SQLite. See the
[Pcodec specification](docs/FLIGHT_RECORDER_PCODEC_SPEC.md).

### Agent access (MCP companion)

An opt-in, local-only, session-scoped MCP companion (`agent-mcp/`) exposes
seven read-oriented tools so coding agents can inspect the live machine
through Task instead of shelling out. See
[Agent access](#agent-access) for the tool list and safety model.

## Quick start

### Prerequisites

On Windows:

- Rust with the MSVC toolchain
- WebView2 Runtime
- Node.js 24
- pnpm

### Run the desktop app

```powershell
pnpm install
pnpm tauri dev
```

`pnpm tauri` uses a small launcher (`scripts/tauri.mjs`) that resolves a
real `cargo.exe` on Windows, including workstations with a redirected Rust
toolchain. It does not alter your system PATH.

### Browser-only preview

```powershell
pnpm dev
```

The browser build uses visibly labeled simulated process data; only the
native build reads the actual machine.

### Rescue CLI (no WebView2)

For a lightweight, independent recovery utility:

```powershell
cd src-tauri
cargo build --bin task-rescue
.\target\debug\task-rescue.exe list 40
.\target\debug\task-rescue.exe inspect PID
```

The CLI prints the exact creation-time token and a confirmed command
(`kill PID CREATION_TICKS --yes`) that terminates only that exact process
instance. PID-only termination is refused. Do not attempt to terminate
system-critical processes, and do not test termination against live
targets.

### Release sidecar

The Tauri release bundle expects the MCP sidecar at
`src-tauri/binaries/task-mcp-<target>.exe`. Stage it (and verify the
source-bound build) with:

```powershell
node scripts/build-windows-mcp-release.mjs
```

## Validation

| Check | Command | Runs |
|:--|:--|:--|
| Frontend unit & regression suite (200+ tests) | `pnpm test` | local + CI |
| TypeScript + production bundle | `pnpm build` | local + CI |
| Browser UX smoke (virtualization, search, themes, inspector, charts) | `pnpm test:ui` | hosted Windows CI |
| Native transport preflight (feature OFF/ON, AgentAccess lifecycle, fault matrix) | `.github/workflows/native-transport.yml` | hosted Windows CI |
| Rust test suite | `cargo test --all-targets` (in `src-tauri/`) | local + CI |
| Rust clippy, warnings denied | `cargo clippy --all-targets -- -D warnings` | local |
| README hero playback (image-mode animation, stillness, budgets) | `node scripts/verify-readme-hero.mjs` | local |
| Boot animation contract (canonical mark, chase timing, reduced motion) | `node --test tests/task-boot-animation.test.mjs` | local + CI |

### Evidence, scoped honestly

Representative measurements from the checked-in campaigns
([`docs/performance-campaign-2026-10-10.md`](docs/performance-campaign-2026-10-10.md)):

| Operation (this workstation, Node 24) | Result | Scope |
|:--|:--|:--|
| 20,000-row sort + filtered sort | ~23 ms | One representative run; not a Task-vs-Task-Manager claim |
| Snapshot reconciliation, string-keyed vs PID-indexed | 15.840 ms vs 1.993 ms median (7.95×) | 55-run A/B of that algorithm only |
| Stable-order view index, string vs numeric | 14.537 ms vs 3.682 ms median (3.95×) | That comparison only |

Headless evidence is not native evidence: a 240-process simulated table at
1440 × 900 mounted 19 rows before and after scrolling, and no browser
microbenchmark here establishes whole-application latency, memory, or CPU
superiority over Task Manager. Native serialization to WebView2 remains
O(process count) by design; the wins above are in reconciliation and
view-index operations, and they do not multiply into an end-to-end claim.

## Architecture

```mermaid
flowchart LR
    subgraph Native["Rust native host (src-tauri)"]
        S["Sampler thread<br/>~900 ms cadence"] --> SNAP["Immutable snapshots<br/>Arc&lt;ProcessRow&gt;"]
        W["GPU · disk · network<br/>OHM · NVML · WDDM workers"] --> SNAP
        REC["Flight Recorder worker<br/>RAM ring · opt-in SQLite"] --> SNAP
    end
    SNAP --> CMD["Tauri commands<br/>sequence-aware, generation-bound"]
    CMD --> UI["React 19 frontend<br/>TanStack Virtual process table"]
    UI --> MCP["agent-mcp companion<br/>local-only, read-oriented"]
    REC -->|"bounded frames"| UI
```

Key properties of the pipeline:

- Process snapshots are shared immutable slices; only metadata caches
  allocate per generation, and they are pruned each sample.
- Optional workers (GPU, disk, hardware, CPU Utility, system counters)
  run on independent cadences behind a shared wake gate. When the main
  window minimizes, essential sampling slows to ~8 s, optional workers
  pause, and the frontend suspends recurring IPC until restore — then
  fetches the newest immutable generation immediately.
- Flight Recorder captures frames on a separate monotonic `Instant` clock
  domain per provider, so cross-domain readings carry their own source
  generation and acquisition tick and can be attributed honestly.
- VectorIPC (`crates/`, vendored from
  [thelabcorner/vector-ipc](https://github.com/thelabcorner/vector-ipc))
  is an opt-in transport behind a feature flag; shipping defaults do not
  require it. The full wire contract lives in
  [`crates/task-ipc-contract/CONTRACT.md`](crates/task-ipc-contract/CONTRACT.md).

### Code map

| Path | Responsibility |
|:--|:--|
| `src-tauri/src/monitor.rs` | Native process sampling and verified Windows termination |
| `src-tauri/src/lib.rs` | Minimal Tauri command surface |
| `src-tauri/src/window_picker.rs` | Bounded crosshair targeting, native hover outline, click interception |
| `src-tauri/src/monitor_history.rs` | Bounded native CPU/I/O leaderboard history |
| `src-tauri/src/flight_recorder.rs` | Forensic recording worker, RAM blocks, SQLite history |
| `src-tauri/src/process_control.rs`, `src-tauri/src/bin/task-rescue.rs` | Exact FILETIME identity; standalone rescue CLI |
| `src-tauri/src/agent_bridge.rs` | Generation-bound AgentAccess bridge for the MCP companion |
| `src/hooks/use-monitor.ts` | Bounded async browser polling and chart history |
| `src/lib/snapshot-index.ts` | O(n) structural sharing of unchanged process rows |
| `src/lib/process-view.ts`, `src/lib/process-query.ts` | Stable ordering and structured filtering |
| `src/lib/process-tree.ts` | Iterative ancestry map and collapsed-subtree suppression |
| `src/lib/window-target.ts` | Exact-process identity resolution for window targeting |
| `src/components/` | Process table, inspectors, performance/hardware/devices workspaces, Flight Recorder UI |
| `src/styles.css`, `src/desktop.css`, `src/components/ui/` | shadcn-zinc tokens, native-workbench layer, shared controls |
| `crates/task-ipc-contract/` | Versioned IPC wire contract and golden fixtures |
| `crates/vectoripc/`, `crates/vectoripc-sys/` | Vendored VectorIPC transport (feature-gated) |
| `agent-mcp/src/main.rs` | Local MCP companion (seven tools, see below) |
| `scripts/` | Benchmarks, probes, audits, packaging, and research tooling |
| `tests/` | Frontend regression suites and native fixture crates |

## Flight Recorder

Flight Recorder is Task's forensic timeline: a lazily loaded primary tab
(`Ctrl+9`) with a searchable Signal Explorer, a dominant timestamped
timeline, and Summary / Processes / Devices / Compare inspectors.

- **Bounded by design.** A 360-frame RAM ring holds ~60-frame
  independently readable blocks; disk recording is opt-in (default 24 h
  retention, shorter choices and a seven-day option, with its own byte
  cap). The former Zstd archive path is test-only; existing archive files
  are left untouched.
- **Evidence-tagged.** Each process frame carries up to a 24-evidence cap
  from preexisting physical-disk PDH, network, OHM WMI, NVML, and WDDM
  snapshots, each with its own source timestamp and generation. Missing
  readings stay unavailable; temporal proximity never asserts causality,
  and process I/O is never called physical-disk throughput.
- **Actionable.** 1m/3m/full-window inspection, detected threshold
  crossings, explicit acquisition gaps (including the deliberate
  minimized-mode cadence), a session-retained pinned-sample comparison,
  and ±30 s incident JSON export with provenance.

Formats, budgets, and open proof boundaries are specified in
[`docs/FLIGHT_RECORDER_PCODEC_SPEC.md`](docs/FLIGHT_RECORDER_PCODEC_SPEC.md);
the V6 workbench contract is in
[`docs/flight-recorder-ui-v6-workbench.md`](docs/flight-recorder-ui-v6-workbench.md).

## Agent access

The opt-in MCP companion (`agent-mcp/`) is local-only and session-scoped.
It performs **no process or service mutation**. Its seven tools are:

| Tool | Purpose |
|:--|:--|
| `task_status` | Sampler generation and bridge health |
| `task_find_processes` | Process lookup with generation-bound, paginated results |
| `task_inspect_process` | Full-resolution exact-identity inspection |
| `task_recent_history` | Recent bounded native history |
| `task_open_view` | Open a Task view in the running UI |
| `task_ui_status` | Renderer/UI state |
| `task_focus_process` | Focus the Processes inspector by exact PID + decimal FILETIME; reports pending/confirmed/not-found/expired receipts |

Large unordered shallow queries avoid a full-roster sort while keeping
exact ordering and generation-bound cursors. Design and security notes:
[`docs/agent-mcp-readonly-prototype-2026-10-14.md`](docs/agent-mcp-readonly-prototype-2026-10-14.md),
[`docs/agent-mcp-process-focus-2026-10-31.md`](docs/agent-mcp-process-focus-2026-10-31.md),
and [`docs/agent-mcp-management-architecture-2026-12-13.md`](docs/agent-mcp-management-architecture-2026-12-13.md).

## Motion identity

This README's hero is not decoration invented for GitHub: it is Task's
**boot mark, widened**. The production boot screen (`index.html`) shows
the Lucide `Activity` pulse on a rounded tile with a bright packet chasing
along it every 1.45 s — text-free and `prefers-reduced-motion` safe, with
the contract pinned by `tests/task-boot-animation.test.mjs`. The hero
extends that signal-chase into telemetry traces and adds the oscilloscope
scan beam from the motion studies, as scriptless SMIL animation (no
playback JavaScript), with static variants for reduced motion and a
stacked mobile composition. Regenerate and verify with
`node scripts/generate-readme-hero.mjs` and
`node scripts/verify-readme-hero.mjs`; provenance is documented in
[`assets/README.md`](assets/README.md).

<p align="center">
  <a href="docs/task-loader-motion-studies/index.html"><img src="docs/task-loader-motion-studies/signal-chase.svg" width="84" alt="Signal chase motion study" /></a>
  <a href="docs/task-loader-motion-studies/index.html"><img src="docs/task-loader-motion-studies/oscilloscope.svg" width="84" alt="Oscilloscope motion study" /></a>
  <a href="docs/task-loader-motion-studies/index.html"><img src="docs/task-loader-motion-studies/heartbeat.svg" width="84" alt="Heartbeat motion study" /></a>
  <a href="docs/task-loader-motion-studies/index.html"><img src="docs/task-loader-motion-studies/convergence.svg" width="84" alt="Convergence motion study" /></a>
</p>

<p align="center"><sub>Motion studies 01–04 · <a href="docs/task-loader-motion-studies/index.html">open the studies</a></sub></p>

## Repository layout

```text
task/
├── src/                 React 19 frontend (views, hooks, lib, components, styles)
├── src-tauri/           Rust native host, Tauri config, icons, installer hooks
│   ├── src/             sampler, commands, window picker, flight recorder, agent bridge
│   └── src/bin/         task-rescue CLI and native diagnostic binaries
├── crates/              task-ipc-contract, vectoripc, vectoripc-sys (vendored)
├── agent-mcp/           Local MCP companion (task-mcp sidecar source)
├── tests/               Frontend regression suites (node --test) + native fixtures
├── scripts/             Validation, benchmark, probe, packaging, and research tooling
├── prototypes/          Isolated experiments (streaming latest-value)
├── docs/                Design contracts, campaigns, parity audits, evidence archive
├── assets/              README hero variants (generated; see assets/README.md)
├── public/              Boot theme script (pre-React, CSP-safe)
└── .github/workflows/   Hosted Windows UX smoke + native transport preflight
```

## Documentation

Start here, then follow the campaign trails:

- **Product & design contracts** — [`STYLE_GUIDE.md`](STYLE_GUIDE.md),
  [`docs/ux-campaign-2026-10-10.md`](docs/ux-campaign-2026-10-10.md),
  [`docs/desktop-shell-campaign-2026-10-10.md`](docs/desktop-shell-campaign-2026-10-10.md),
  [`docs/ui-workbench-v2.md`](docs/ui-workbench-v2.md)
- **Architecture & persistence** —
  [`docs/architecture-campaign-2026-10-10.md`](docs/architecture-campaign-2026-10-10.md),
  [`docs/persistence.md`](docs/persistence.md),
  [`docs/device-management-architecture.md`](docs/device-management-architecture.md)
- **Flight Recorder** —
  [`docs/FLIGHT_RECORDER_PCODEC_SPEC.md`](docs/FLIGHT_RECORDER_PCODEC_SPEC.md),
  [`docs/flight-recorder-v5-history-design.md`](docs/flight-recorder-v5-history-design.md),
  [`docs/flight-recorder-ui-v6-workbench.md`](docs/flight-recorder-ui-v6-workbench.md)
- **Performance & parity evidence** —
  [`docs/performance-campaign-2026-10-10.md`](docs/performance-campaign-2026-10-10.md),
  [`docs/task-manager-parity-audit-2026-10-31.md`](docs/task-manager-parity-audit-2026-10-31.md),
  [`docs/minimum-footprint-audit-2026-10-14.md`](docs/minimum-footprint-audit-2026-10-14.md)
- **Agent MCP** —
  [`docs/agent-mcp-readonly-prototype-2026-10-14.md`](docs/agent-mcp-readonly-prototype-2026-10-14.md),
  [`docs/agent-mcp-process-focus-2026-10-31.md`](docs/agent-mcp-process-focus-2026-10-31.md),
  [`docs/agent-mcp-management-architecture-2026-12-13.md`](docs/agent-mcp-management-architecture-2026-12-13.md)
- **VectorIPC coordination & release evidence** —
  [`docs/coordination/vectoripc/`](docs/coordination/vectoripc/)
- **Windows reverse-engineering research** —
  [`docs/research/taskmgr-re/`](docs/research/taskmgr-re/),
  [`docs/sigcheck-interoperability-bridge-2026-10-11.md`](docs/sigcheck-interoperability-bridge-2026-10-11.md)
- **Motion identity** —
  [`docs/task-loader-motion-studies/index.html`](docs/task-loader-motion-studies/index.html),
  [`assets/README.md`](assets/README.md)

## Known limitations

- **Not yet implemented:** ETW lifecycle sampling, a privilege-separated
  crash-rescue broker (the rescue CLI is a recovery utility, not a
  broker), thread/handle/DLL inspection, native-side sorting/filtering,
  release signing, and certified installer packaging.
- **One release-blocking edge case:** GUI termination verifies the exact
  FILETIME token on the final handle, but the GUI's initial token
  acquisition still associates the selected snapshot row by
  second-resolution creation time; a same-second PID reuse inside that
  window remains possible in theory. No termination was exercised on a
  live target during development.
- **Windows-first.** The native sampler, window targeting, and installer
  flows target Windows; the browser preview is simulated data.
- **Serialization is still O(process count)** to WebView2 — snapshot
  sharing makes cloning cheap, not transporting.
- Research and benchmark scripts under `scripts/` are evidence tooling
  for this workstation class; reproduce their claims by running them, not
  by citing this README.

## Contributing

Contributions are welcome — see [`CONTRIBUTING.md`](CONTRIBUTING.md) for
setup, validation commands, and the safety rules around process
termination. Follow [`STYLE_GUIDE.md`](STYLE_GUIDE.md), keep changes
focused, and say how you verified them.

Security-sensitive reports go through
[`SECURITY.md`](SECURITY.md) (private GitHub vulnerability reporting),
never a public issue.

## License

MIT — see [`LICENSE`](LICENSE). Copyright © 2026 TheDabCorner LLC and
Jackson Cummings.

## Credits

Built with [Tauri](https://tauri.app),
[React](https://react.dev), [TanStack Virtual](https://tanstack.com/virtual),
and [Lucide](https://lucide.dev) (the `Activity` boot mark). The
feature-gated VectorIPC transport is vendored under `crates/` from
[thelabcorner/vector-ipc](https://github.com/thelabcorner/vector-ipc);
its wire contract is pinned locally in
[`crates/task-ipc-contract/CONTRACT.md`](crates/task-ipc-contract/CONTRACT.md).
The README hero follows the scriptless-SMIL approach of the sibling
[Phasor](https://github.com/thelabcorner/Phasor) and
[Decarboxulator](https://github.com/thelabcorner/decarboxulator) headers,
composed from Task's own boot animation.
