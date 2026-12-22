# CPU accounting fragment (Lane B)

Build: Taskmgr `10.0.22621.6133`, SHA-256 `4043A48F5A326AD7811255F8ACE0F1B90D6AEE38B98D41BE92B181F8A4F1FD46`.
All addresses are VA into the installed image; image base `0x140000000`.

## Two divisions in WdcProcessMonitor::UpdateProcess (0x140029C50)

```c
/* time basis */
if (param_3 != 0 && N != 0 && prev_cpu < (UserTime + KernelTime)) {
    dVar31 = (((double)((UserTime + KernelTime) - prev_cpu) / (double)param_3)
              / (double)N) * 100.0;
}
dVar32 = min(dVar31, 99.0);          /* DAT_1402DE650 */
field_0x29 = dVar32;

/* cycle basis */
if (param_4 != 0 && N != 0 && prev_cycle < CycleTime) {
    dVar29 = (((double)(CycleTime - prev_cycle) / (double)param_4)
              / (double)N) * dVar30; /* dVar30 = _DAT_1402B8048 = 100.0 */
}
field_0x31 = dVar29;
```

* `param_3` = `ΔKUSER_SHARED_DATA.SystemTime` (100 ns), computed in `WdcProcessMonitor::Update` (0x140029810) from the previous update start to this update start.
* `param_4` = reference-cycle delta, computed in `Update` as
  `post_query_ref − previous_pre_query_ref`, where each reference is read by
  `WdcGetTimeStampCounter` (0x140025640):
  `NtQueryInformationThread(GetCurrentThread(), 0x17, buf16)` → returns `buf16[1]`.
* `N` = `DAT_1404EEC10`, a 16-bit logical-processor count set by
  `WdcCpuMonitor::Query` (0x140051470) from `monitor+0x212`; if zero, the division
  uses 1.
* Scale constant `_DAT_1402B8048` at RVA `0x2B8048` is exactly `100.0`
  (bytes `00 00 00 00 00 00 59 40`).
* Clamp `DAT_1402DE650` at RVA `0x2DE650` is exactly `99.0`.

## Field map

| `SYSTEM_PROCESS_INFORMATION` offset | Meaning | Cached monitor slot |
|---:|---|---|
| `0x18` | `CycleTime` (cumulative cycles) | `[0xDA]` previous |
| `0x20` | `CreateTime` | `[0xD7]` identity |
| `0x28` | `UserTime` (100 ns) | summed into `[0x2D]` |
| `0x30` | `KernelTime` (100 ns) | summed into `[0x2D]` |
| `0x50` | `UniqueProcessId` | `[0x15]` (stored as double) |
| `0x64` | `SessionId` | `[0x21]` |

Derived slots: `[0x29]` CPU time %, `[0x31]` cycle %, `[0xD5]` running integral of CPU %,
`[0xDC]` previous CPU % for the integral.

## Cumulative CPU seconds

`cpu_seconds = (UserTime + KernelTime) / 10,000,000`.

`TmFormatCPUTimeForDisplay` (0x1400A759C) passes the 100 ns value to
`RtlTimeToElapsedTimeFields` and formats elapsed time. The MUI tooltip for the
`CPU time` column is “Total processor time, in seconds, used by a process since it started”.

## Guards and reset behavior

| Condition | Time path | Cycle path |
|---|---|---|
| previous baseline absent | `0.0` (no measured value is distinguished) | `0.0` |
| counter regression / PID reuse | `0.0` | `0.0` |
| denominator zero | `0.0` (guarded) | `0.0` (guarded) |
| result above 100 | clamped to `99.0` | not clamped |

Taskmgr therefore **fabricates zero** on reset/regression for both values; it does not
publish a null/unavailable. This differs from the Task app's nullable cycle semantics.

## DPC/ISR

`WdcGetDpcIsrCycleTime` (0x14002B8FC) calls `GetProcessorSystemCycleTime` for each
active processor group, sums the per-processor `CycleTime` values, and stores the total
in `DAT_1404F12E8`. It is never added to `UserTime + KernelTime`.

## Version scope

All of the above is specific to `10.0.22621.6133`. The Windows 11 24H2 accounting change
is external documentation and was not verified in this image.
