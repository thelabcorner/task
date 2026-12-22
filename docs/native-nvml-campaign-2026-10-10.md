# Direct NVIDIA NVML GPU monitoring — implementation and benchmark closeout

**Date:** 2026-10-10  
**Project:** Task / `C:\Users\slooshied\WebstormProjects\task`  
**Scope:** Direct GPU telemetry, independent from OpenHardwareMonitor (OHM), with OHM retained as an optional complementary provider.

## Why this candidate

Before this change, Task's Device → GPU workspace depended on third-party OHM being running and exposing WMI sensors. This made GPU telemetry unavailable by default, on machines where Task should still offer its core capabilities. The existing disk and network collector explicitly does not provide GPU measurements.

Direct NVIDIA NVML is an established, driver-supported monitoring API. In Task it provides an immediate zero-additional-app fallback for compatible NVIDIA GPUs, without requiring OHM's broader sensor refresh. *It is vendor-specific, not a cross-vendor substitute for WDDM/PDH/ETW.*

## Architecture

- `src-tauri/src/nvidia_nvml.rs`: a dedicated, named `task-gpu-nvml` thread. NVML is dynamically loaded on this worker, not on the UI or process sampler. The DLL is not redistributed. A successful provider is initialized once, its driver functions reused at 1.5-second intervals, and cleaned up at thread shutdown. Unavailable/error providers retry after 15 seconds; Task's primary sampling remains functional.
- Maximum 16 GPUs; driver-provided device identity and telemetry; missing counters are `None`/JSON `null`, not zero. Disallowed or inaccessible devices do not produce fabricated numbers.
- `NvidiaMonitor`: immutable `Arc<NvidiaSnapshot>` behind a short-held RW-lock. A generation-aware `get_gpu_snapshot_since(sequence)` Tauri command only serializes *changed* snapshots. The caller never directly invokes the driver.
- `src/hooks/use-nvidia-monitor.ts`: bounded, in-flight guarded IPC polling while the GPU workspace is active (and while the Hardware panel needs its own direct-GPU summary). Visibility-aware throttling; no React render loop polling.
- `src/components/devices-panel.tsx`: separately attributed primary NVIDIA readings and supplementary OHM GPU sensor list. Six compact readouts: GPU utilization, dedicated VRAM **actual used and total** in the user's selected units, temperature in °C/°F/both, board power W, memory-controller busy percentage, fan *duty cycle* percentage. Fan duty is not incorrectly labeled as RPM.
- `src/components/hardware-panel.tsx`: uses direct NVIDIA temperature/fan duty as honest fallback when an OHM reading is missing. CPU/motherboard sensors remain OHM-dependent unless/until separate native provider support is implemented.
- `src/devices.css`: dense IDE-style instrument pane, no dashboard cards, correct responsive columns and inline utilization gauges. GPU screenshot from browser native-IPC mock: `artifacts/task-gpu-mock.png`.

## Benchmark evidence and reliability

Observed on the user's NVIDIA GeForce RTX 2060 GPU, with the installed Windows NVIDIA driver:

| Collection path | Trials | Median | P95 | Work |
|---|---:|---:|---:|---|
| **Task native NVML after corrected ABI** | 60 | **1.327 ms** | **2.940 ms** | Enumerates one GPU and reads name, UUID, utilization, memory, temperature, fan and board power |
| Earlier OHM WMI cache reads | 15 | 9.70 ms | 11.59 ms | Fetches 95 already-observed sensors |
| Earlier OHM SDK refresh | 15 | 76.54 ms | 91.65 ms | Refreshes ~92 sensors from hardware |

**Do not construe these as apples-to-apples whole-machine speeds.** OHM includes CPU/motherboard/storage/fan sensors; NVML reports a subset of GPU counters only. OHM WMI measures already-cached reads, while SDK refresh changes sensor values. A proper parity comparison requires an exact overlapping GPU sensor subset, equivalent backend process topology, time alignment, warmup and controlled workload.

The real NVML integration test reads a 6,442,450,944-byte (6.0 GiB) total framebuffer with ~5.27 GB currently used, temperature ~42 °C, fan duty ~24%, and board power ~36.5 W. The test initially exposed an incorrect Rust FFI memory layout (`free,total,used`); the layout was corrected to NVIDIA's ABI (`total,free,used`) and both memory values are now sanity validated to prohibit used > total. See NVIDIA's NVML `nvmlMemory_t` specification.

## Verified

- Native target real RTX 2060 direct NVML hardware integration **passed** (60 measured reads), including VRAM sanity.
- `cargo test --lib` **passed: 52/52 tests**, including the real Windows/NVIDIA RTX 2060 driver benchmark and validated VRAM-total invariant.
- `cargo clippy --all-targets -- -D warnings`: **passed** after fixing the minor collapsible-if lint. Native project formatted with `cargo fmt --all`.
- `pnpm build`: **passed** after native Devices and Hardware changes; this feature remains in separately code-split React panel chunks.
- `pnpm test`: **62/62 passed** in the shared checkout at verification time.
- `pnpm test:ui`: **passed**, including native-IPC-mocked GPU object, 6 GiB VRAM, temperature and power, no browser exceptions. The same smoke also exercised 20,000-row ScrollView virtualization.
- One native-IPC-mocked GPU screenshot was visually reviewed: tight information hierarchy, good tab spacing, restrained zinc background and legible GPU metrics. The hardware panel also displays direct NVML GPU temperature/fan duty when an OHM reading is absent.

## Safety and honesty

- No native NVML write/control methods, fan setpoints, clock controls, or voltage modification.
- Driver APIs are confined to their own background collector; a driver hang may still stall **that** GPU thread, but should not synchronously stall Task's process sampling. Fully isolated process hosting is a later resilience gate.
- NVIDIA's GeForce product support and counter coverage vary by GPU and driver. AMD/Intel direct API paths are still unimplemented; OHM can supply additional sensors when running.
- No WDDM per-process GPU engine utilization, GPU memory per PID, AMD Radeon API, or physical disk read/write throughput is claimed here. These are separate data sources with independent Windows accounting.
- All displayed bandwidth and temperature values use the existing persisted unit preferences; original NVML values remain byte/Celsius/Watt values at the IPC boundary.

## Recommended next technical frontier

Prioritize real per-physical-disk and per-process GPU attribution through Windows PDH/ETW/WDDM, with *measured* sampling overhead, collection isolation, explicit unavailable states, and consistent process instance identity (PID plus creation time). Continue executable command-line, publisher/Authenticode enrichment on demand rather than serially reading signatures for every process. Keep Startup Apps and Services read-only/inventory-first until verified mutation semantics exist.

Avoid asserting general 60fps performance or native-WebView2 rendering certification based only on Chrome mock screenshots.
