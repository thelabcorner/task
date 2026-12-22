# Task · Physical Disk + GPU Aggregate Performance

**Implementation date:** 2026-10-11
**Scope:** Distinguish physical-device utilization from per-volume telemetry, and expose an honest overall GPU graph alongside physical-engine charts.

## Source-of-truth boundaries

| View | Provider | Metric | Limitations |
|---|---|---|---|
| Disk overall | Windows PDH `PhysicalDisk(*)` | % Disk Time, read/write bytes/sec, average response, queue, operations/sec | May include unmounted partitions, metadata and background activity; % Disk Time may exceed 100 on concurrent workloads |
| Disk per-volume | Windows PDH `LogicalDisk(*)` | Each drive letter's % Disk Time, read/write rates, average response | Never apportion or derive from physical disk total; a spanned logical volume may access more than one drive |
| Drive identity | `IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS` + read-only storage inventory | Real physical-drive number → all associated drive letters; model, bus, media, capacity where available | Some providers do not expose a model/bus; non-mapped volumes are unavailable |
| GPU overall (matched NVIDIA) | NVML | Device-wide GPU execution percentage | Not the sum of WDDM engines and not synonymous with NVML encode/decode |
| GPU overall (WDDM only) | Windows GPU Engine counter | Maximum utilization across physical engine nodes, explicitly labeled *busiest engine (proxy)* | Not exact overall silicon utilization; never sum/average engine percentages |
| GPU specialized | Windows WDDM or NVML | Distinct 3D, Copy, Compute, Encode, Decode, Memory | Sources are not numerically interchangeable |

## Implementation

Native physical disk sampler retains one 2-second PDH query. Seven `PhysicalDisk` counters plus four independently sampled `LogicalDisk` counters are collected on its worker thread; the identity and WMI inventory queries live on a separate slow path (up to once per minute). A bounded `Arc` snapshot publishes the physical disk and correctly mapped logical-volume counters together.

**No fabricated volumes or usage:** only verified letters and observed counter instances get graphs. Missing observations produce nonfinite history gaps, not reused last values or zero. On a multi-volume disk, the user can select **Overall** or **Volumes**, with independent volume **Active time** or **Throughput** graphs. Physical read/write and volume read/write histories use distinct keys; volume statistics never alter the physical totals. The existing ScrollView and GPU plot primitives are reused.

WDDM now stores a dedicated busiest-engine time series with independent timestamps. WDDM's layout choice has **Overall / Four graphs / All engines**; unmatched NVML has **Overall / Engines**. Overall takes real NVML device-wide utilization only when there is a matched device and recent observed history; otherwise it presents WDDM busiest-engine proxy and explains the source.

The resource rail now follows the overall metric rather than an arbitrarily selected 3D or Copy engine. All graph modes and disk metric choices use the existing persisted WorkspacePreferences schema.

## Verification

**Native read-only Windows probe:** the machine's `PhysicalDisk` mappings were verified as Disk 0 E:/G:/H: (Samsung 860 EVO), Disk 1 C: (Samsung 970 EVO Plus), Disk 2 D: (WD Elements), and Disk 3 W: (Microsoft Virtual Disk). Direct `LogicalDisk` readings for C:, D:, H:, W: were observed; other letters cannot be assumed available.
The integrated join test confirmed `Disk 0 → E:, G:, H:` is the verified physical relationship, while only H: had an available LogicalDisk performance counter during that run. It also verified `Disk 1 → C:`, `Disk 2 → D:`, and `Disk 3 → W:`. Missing per-volume counters remain unavailable.

**Performance:** opt-in debug benchmark of 64 iterations with 11 PDH counter arrays returned median **0.307 ms**, p95 **0.529 ms**, p99 **0.803 ms**, 512 total disk/volume readings. This measures the collector only, not chart FPS. The prior 7-counter run's median of 0.252 ms is not a controlled A/B comparison.

**Unit coverage:** separate volume association, missing-counter handling, non-additive percentages, GPU busiest-engine selection, persistence enum validation, and live Win32 LogicalDisk read probes. Frontend `pnpm test`: **135 tests passed**; `pnpm build` (TypeScript/Vite): passed. Rust `cargo check`: passed, with unrelated evolving startup-manager warnings.
The physical-disk Rust test subset passed (7 executed, benchmark ignored), and the integrated live join test passed separately. A full native `cargo test --lib` run had one unrelated failure in `system_inventory::tests::bounded_inventory_categories_are_explicit` while the Startup system was concurrently changing; therefore full-suite native success is **not** claimed. `cargo clippy --all-targets -- -D warnings` also encountered other in-progress Startup module diagnostics; this is not a Performance telemetry certification.

Hosted browser UI assertions were added to `scripts/ui-smoke.mjs` to exercise a simulated two-volume physical disk and NVML GPU aggregate/engine switching. This was not run locally, consistent with `STYLE_GUIDE.md`. Actual desktop appearance, WDDM integration and sustained 60fps still require live validation.

## Performance acceptance gates before declaring full Windows parity

- Verify the desktop live page displays the two independent counters on Disk 0 and the proper letter labels for all four disks.
- Verify WDDM and NVML render distinct units/source labels, in both themes, with 60/90s windows and persisted graph modes.
- Device hot-plug/volume reassignment: OS mapping must refresh, prevent stale series contamination, and never change disk ownership by inferred ordering.
- Capture p50/p95/p99 of GPU and disk render work and WebView2 frame pacing under interactive workloads.
- Avoid claims of complete Windows Task Manager parity: disk reset/retention, logical disk aliases without letters, storage health, PCI/firmware capability, storage QoS and WDDM driver details need separate audited providers.
