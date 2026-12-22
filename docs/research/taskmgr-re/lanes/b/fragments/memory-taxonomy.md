# Memory taxonomy fragment (Lane B)

Build: $env:SystemRoot\System32\Taskmgr.exe `10.0.22621.6133`. No Taskmgr execution.

## Sources and equations

| Quantity | Source | Equation / unit | Confidence |
|---|---|---|---|
| Total installed memory | `GetPhysicallyInstalledSystemMemory(&kb)` | value in **KB** | confirmed |
| Total physical (usable) | `NtQuerySystemInformation(0xB6, buf, 0x38)` field 0 | bytes | confirmed (field use) |
| Available | class `0xB6` field at +0x08 | bytes | confirmed |
| Memory usage % | same | `100 × (total − available) / total` | confirmed |
| Committed | class `0xB6` at +0x18 | bytes; displayed `× 2^-20` MiB | confirmed arithmetic, inferred layout |
| Commit limit | class `0xB6` at +0x20 | bytes; displayed `× 2^-20` MiB | confirmed arithmetic, inferred layout |
| Paged pool (system) | class `2` (`SYSTEM_PERFORMANCE_INFORMATION`, 0x158 B) at +0x70 | pages × page size | strongly inferred |
| Non-paged pool (system) | class `2` at +0x74 | pages × page size | strongly inferred |
| Memory composition | component vtable / prefetch list | not recovered | unresolved |

Constants: `_DAT_1402B8048 = 100.0`; `DAT_1402B7BA8 = 2^-20` (bytes → MiB).

`WdcMemoryMonitor::Query` (0x140025700) is the headline producer:
class-`0xB6` total/available, `GetPhysicallyInstalledSystemMemory`, and a
Superfetch/`Chuk` query for VM data. `AtmMemoryView::UpdateMemPerfData`
(0x140143CF0) is the memory-page consumer that also reads class `2` for pools.

## Per-process memory (WdcProcessMonitor::UpdateProcessMemUsage, 0x1400308A0)

Values are read from the NT snapshot and shifted `>> 10` to KiB.

| Offset | NT field | UI label |
|---:|---|---|
| `0x08` | `WorkingSetPrivateSize` | Memory (private working set) / Memory (active private working set) |
| `0x80` | `PageFaultCount` | Page faults; delta = PF Delta |
| `0x88` | `PeakWorkingSetSize` | Peak working set (memory) |
| `0x90` | `WorkingSetSize` | Working set (memory) |
| `0xA0` | `QuotaPagedPoolUsage` | Paged pool |
| `0xB0` | `QuotaNonPagedPoolUsage` | NP pool |

## Non-equivalences (do not collapse)

* **Cached ≠ SystemCache / `\Memory\Cache Bytes`.** The MUI tooltip defines Cached as
  “including standby and modified memory”. `SystemCache` is a different accounting scope.
* **Available ≠ Free.** Available = Standby + Free (tooltip).
* **Private working set ≠ working set ≠ commit size.** Private WS is the Processes default;
  full WS includes shared pages and must not be summed; commit size is pagefile charge.
* **In use ≠ sum of process private working sets.** The headline is
  `TotalPhysicalBytes − AvailableBytes`, which includes kernel, cache, pools and shared.
* **Local / non-local GPU memory ≠ dedicated / shared.** Different topology concepts.

## Composition bar

Resource names exist: `BarchartInuse`, `BarchartModified`, `BarchartStandby`,
`BarchartFree`, `BarchartAvailable`, plus `BarchartMemoryHolder`. The arithmetic that
assigns bytes to the four segments was not recovered; do not claim PDH `\Memory\*`
equivalence without that evidence.

## Version scope

`10.0.22621.6133` only.
