# Disk, network, GPU fragment (Lane B)

Build: Taskmgr `10.0.22621.6133`. Static/read-only evidence only.

## Disk

Producer location: `CRUMHelper::CalcSysDiskMetrics` inside
`WdcApplicationsMonitor::Update` (`0x140070660`, source file string
`base\diagnosis\pdui\atm\main\rumhelper.cpp`).

```c
interval_s = (SystemTime_now - SystemTime_prev + 5,000,000) / 10,000,000;  /* 100 ns → s */
if (interval_s < 1) interval_s = 1;                                        /* floor */
rate = accumulated_counter_delta / interval_s;
```

* Rounding is half-up to whole seconds; the minimum denominator is one second.
* Rate is cached and later clamped at 100 in the summary-series arithmetic
  (`0x4059000000000000` = 100.0).
* **Unresolved:** which cumulative counter is differenced (system-wide transfer counts,
  device IOCTL counters, or a PCW counter). `DeviceIoControl` is imported by the image,
  but no `IOCTL_DISK_PERFORMANCE` literal is present and no `PhysicalDisk` counter path
  string exists.
* Per-process `Read (B/sec)` / `Write (B/sec)` columns exist in the Details column set.
  Their exact source was not decompiled; `SYSTEM_PROCESS_INFORMATION` carries
  `ReadTransferCount`/`WriteTransferCount` at `0xE8`/`0xF0`, but use of those offsets by
  Taskmgr was not observed in the recovered functions. **Tentative.**

MUI format strings confirm the display units: `%I64d B/sec`, `KB/sec`, `MB/sec`, `GB/sec`.

## Network

Producer location: `CRUMHelper::CalcSysNetMetrics` in the same function.

* The body calls a monitor vtable slot (`index 6`) with a `double*` out-parameter, then a
  helper. The provider is behind the vtable and is **not** visible in the decompiled body.
* `Taskmgr.exe` imports `GetIfEntry2` and `GetAdaptersAddresses` (`IPHLPAPI.DLL`), which is
  the plausible interface-statistics source (`InOctets`/`OutOctets`, link speed).
* MUI: “Network utilization”, “Send (B/sec)”, “Receive (B/sec)”, “Downloads”, “Uploads”,
  “Network utilization on the current primary network”.
* **Unresolved:** the utilization denominator (link speed vs observed maximum) and whether
  the graph is rate-based or percentage-based for every adapter type.

## GPU

GPU uses classic PDH with literal counter paths (UTF-16 strings in `Taskmgr.exe`):

```
\GPU Engine(*)\Utilization Percentage
\GPU Engine(*)\Running Time
\GPU Adapter Memory(*)\Dedicated Usage
\GPU Adapter Memory(*)\Shared Usage
\GPU Adapter Memory(*)\Total Committed
\GPU Local Adapter Memory(*)\Local Usage
\GPU Non Local Adapter Memory(*)\Non Local Usage
\GPU Process Memory(*)\Dedicated Usage
\GPU Process Memory(*)\Shared Usage
\GPU Process Memory(*)\Total Committed
\GPU Process Memory(*)\Local Usage
\GPU Process Memory(*)\Non Local Usage
```

`PdhAddCounterW` is called once per path in the graphics module. Implications:

* `Utilization Percentage` is a **provider-computed** percentage; Taskmgr does not
  divide raw deltas for it.
* `Running Time` is a cumulative counter suitable for per-engine busy-time attribution.
* `GPU Process Memory` is per-process; `GPU Adapter Memory` is adapter-wide. They are
  different populations and must not be summed together.
* `Local` / `Non Local` describe memory locality/topology, not dedicated/shared.
* `Total Committed` is a commitment quantity, not resident usage.

The evidence does **not** establish which provider (WDDM vs vendor) the counters resolve
to on a given driver, nor per-engine frequency. Those remain open gates already recorded in
`docs/gpu-performance-parity.md`.

## Version scope

`10.0.22621.6133` only.
