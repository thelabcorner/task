# GPU Performance — provider semantics and remaining parity

## User contract

Performance is a compact professional work surface, not a dashboard of guessed metrics.
The resource rail represents the first selected engine in the detailed graph and uses
the same source series, timestamps and 0–100% scale. Panels remain independent, with
separate borders and real wall-clock sample gaps. The chart viewport uses CSS layout,
device-pixel-ratio-bounded Canvas, rAF-coalesced repaint, ResizeObserver, and
IntersectionObserver (hidden charts do not paint). Graph history is capped to
90 observations per series. The shared ScrollView retains native wheel/keyboard scroll.

## Native sources

| Observation | Provider | Notes |
| --- | --- | --- |
| 3D, Copy, VideoEncode, VideoDecode, other WDDM engine types | Windows PDH `GPU Engine(*)\Utilization Percentage` | Group by exact adapter LUID, physical node, type and engine index, aggregate per-process percentages only within that node, display busiest node of selected type. Provider may omit idle engines. |
| Dedicated, shared, committed GPU memory *usage* | Windows PDH `GPU Adapter Memory(*)` | Windows allocation accounting. Bounded counter arrays; unavailable stays unavailable. |
| Dedicated and shared adapter memory *capacity* | DXGI 1.1 `IDXGIAdapter1::GetDesc1` | Exact LUID join to PDH usage; `SharedSystemMemory` is the adapter-wide limit, **not** the per-process `QueryVideoMemoryInfo` budget. No arbitrary 50%-of-RAM estimation. |
| NVIDIA overall GPU, memory-controller utilization | NVIDIA NVML | Not a substitute for WDDM 3D or Copy. |
| NVIDIA video encoder and decoder, dedicated framebuffer memory, clocks, P-state, fan %, temperature, watts and driver version | NVIDIA NVML optional function pointers | Unsupported/disabled readings stay null; fan percent is NOT fan RPM. |
| Windows adapter identity | WDDM LUID, DirectX registry description | Exact identity within the Windows session, not a stable across-reboot ID. |
| NVIDIA/WDDM enrichment | Unique exact normalized adapter-description match | Never pair by ordinal, memory size or utilization. Ambiguous adapters stay separate. |

Both native samplers run on isolated bounded threads and publish immutable Arc-backed
snapshots with sequence-aware IPC. WDDM PDH buffers have explicit 4 MiB, 16,384-instance
and 32-device caps and query registry descriptions at most every 30 seconds. The
UI does not invent synthetic samples and does not hold expensive GPU queries
on the rendering thread.

## Current UX

- Four independently selectable engine charts and optional other exposed WDDM types.
- CPU-style `All engines` mode (separate from four configurable charts),
  showing **each observed physical GPU engine node** by WDDM engine index and
  type. Distinct Copy/Compute engines are not merged or falsely summed.
  The inventory is the union of current WDDM observations and still-live
  bounded histories, because Windows PDH may temporarily omit idle instances.
  Absent samples generate gaps; never silently invent zero utilization.
- All-engines mode shares the logical-CPU grid geometry:
  `ceil(sqrt(nodeCount))` rows × columns, independently fluid width and height,
  scrolling only when cells would become too short. One device-pixel-ratio-capped
  Canvas paints only rows visible inside the existing virtual/native ScrollView,
  with requestAnimationFrame coalescing and no per-node React chart subtree.
  Hover reveals actual observed values and elapsed wall-clock time, arrow
  keys navigate, Enter focuses the selected node's type in four-graph mode,
  and the context menu exports one or all engine histories as CSV.
- Graph layout is a durable, independently validated GPU preference. A
  missing GPU counter, adapter LUID replacement, or backwards clock cannot
  retain stale/fictional nodes in the displayed history.
- Per-chart native-density context menu: choose engine, show/hide grid,
  60/90 second history, pause/resume, copy reading, export measured CSV,
  restore defaults.
- WDDM dedicated/shared GPU memory histories, DXGI dedicated/shared capacity
  on the same adapter LUID, committed memory, exact per-engine history,
  source-aware details. If DXGI capacity cannot be read, show an explicitly
  labeled observed-value scale rather than inventing an adapter memory limit.
- Individual PDH channel failures do not discard unrelated healthy channels.
  The NVIDIA-only fallback shows an explicit Windows counter status rather
  than a fabricated empty shared-memory graph, and automatically transitions
  to the native chart after WDDM becomes available.
- NVIDIA fallback when Windows performance counters aren't accessible,
  with source-specific NVML charts and dedicated framebuffer history.
- Adapter selection and graph preferences persisted, sanitized, and
  isolated from transient sample/hover/pause state.
- Keyboard/focus and reduced-motion behaviors follow the existing Performance
  architecture; no duplicate context menu system.

## Fidelity gates still open

This change **does not establish complete 1:1 Windows Task Manager parity**:

1. DXGI provides WDDM adapter-wide dedicated/shared memory *capacities*,
   joined by LUID. Hardware-reserved GPU memory and local/nonlocal
   per-process budget/reservation are still separate concepts and require
   further D3DKMT / DXGI querying. Never label DXGI's per-process budget
   as system-wide shared GPU capacity.
2. WDDM driver version/model, DirectX feature level, PCI bus/device/function,
   per-engine hardware frequency, and vendor-neutral thermal/fan-RPM/power
   require dedicated D3DKMT / display-device interrogation; placeholders are
   labelled unavailable rather than inferred.
3. Per-process GPU engine utilization/VRAM attribution should join the
   original Windows process identity, with privilege/access limits explicit.
   Adapter aggregates alone are not per-process proof.
4. Exact adapter matching should ultimately use DXGI LUID + NVML PCI bus identity
   where supported, rather than a guarded exact-name join, particularly for
   linked or virtual adapters and two identical NVIDIA GPUs.
5. Windows WDDM provider must be observed on native Windows across NVIDIA,
   Intel and AMD hardware and hot-plug/driver-reset behavior. Merely
   compiling and parsing test instance names does not prove operational
   parity on every driver.
6. 60 fps frame delivery is **not yet benchmarked**. Static renderer design is
   bounded, but real WebView2 p50/p95/p99 frame times and main-thread/long-task
   counts must be measured under CPU/driver load. Append `?perf-bench=1` to
   enable `window.__taskGpuDrawMs` and `window.__taskGpuMatrixDrawMs` (each
   rolling 600 Canvas draw durations); these report paint duration, not complete
   frame latency. Engine inventory is limited to engine nodes actually exposed
   by WDDM; hardware engines never reported by Windows cannot be inferred.

## Reproducible validation

```bash
pnpm test
pnpm build
node scripts/bench-gpu-all-engines.mjs
cd src-tauri
cargo check
cargo test windows_gpu -- --nocapture
cargo test nvidia_nvml -- --nocapture
```

The local browser UI test suite is intentionally not run because project
`STYLE_GUIDE.md` reserves UI browser smoke for hosted Windows CI. Native NVML
direct-poll benchmark on the RTX 2060 in this campaign: median 4.300 ms, p95
7.701 ms across the sampler's direct probes. Do not generalize that figure to
WDDM PDH collection or the complete renderer. Performance memory histories
and missing-counter behavior have unit tests, not a published WebView2
performance certification.

### October 10 all-engine-grid model benchmark

Measured on the development Windows workstation with a 90-observation window,
600 post-warmup iterations each. Includes history append, per-node inventory,
CPU-style grid geometry and timestamp-aware trace extraction for **all**
engines in each fixture; excludes WebView2 Canvas, DOM, IPC and Windows PDH:

| Engine nodes | p50 | p95 | p99 |
| --- | ---: | ---: | ---: |
| 14 (workstation-scale) | 0.082 ms | 0.208 ms | 0.328 ms |
| 128 (bounded stress) | 0.733 ms | 1.315 ms | 1.641 ms |

These numbers do not establish frame-delivery guarantees. Re-run the
deterministic script and validate the actual Windows WebView2 workload
separately before claiming a stable 60 fps.
