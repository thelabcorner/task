# Lane C — per-process WDDM GPU attribution evidence

Status: SOURCE-COMPILED AND TARGETED-TESTED — 23/23 isolated harness tests pass
and 19/19 lib-target lane tests pass after F integrated the module/command/mount.
Not yet native WebView2/Task Manager numerical parity.

## Scope and ownership

- Owner: `TASK-C-WDDM`, claim `lane/C`.
- New files only:
  - `src-tauri/src/process_gpu_attribution.rs`
  - `src/components/process-gpu-attribution.tsx`
  - `src-tauri/tests/process_gpu_attribution_lane_c.rs`
  - this evidence file.
- Read-only shared files: `src-tauri/src/lib.rs`,
  `src/components/process-inspector-tabs.tsx`. F remains their only writer.
- No edit to `monitor.rs`, `windows_gpu.rs`, `gpu_dxgi.rs`, `nvidia_nvml.rs`, or
  any existing GPU/monitor module. No new background thread, no 900 ms sampler,
  no Details page, no process mutation.

## OBSERVED environment and provider discovery

OS observed: Windows 10.0.22631 build 22631.

Read-only PowerShell discovery (no Taskmgr launched, no process mutation):

```powershell
Get-Counter -ListSet 'GPU*'
Get-Counter '\GPU Engine(*)\Utilization Percentage' -SampleInterval 1 -MaxSamples 2
Get-Counter '\GPU Process Memory(*)\Dedicated Usage' -MaxSamples 1
```

Observed Windows-exposed counter sets on this host:

- `GPU Engine`: `\GPU Engine(*)\Utilization Percentage`,
  `\GPU Engine(*)\Running Time`.
- `GPU Process Memory`: `Shared Usage`, `Dedicated Usage`, `Non Local Usage`,
  `Local Usage`, `Total Committed`.
- `GPU Adapter Memory`: `Shared Usage`, `Dedicated Usage`, `Total Committed`
  (global adapter values; deliberately NOT used for a process row).
- `GPU Local Adapter Memory`, `GPU Non Local Adapter Memory`.

OBSERVED real instance names and readings (one bounded two-sample read):

```text
pid_50536_luid_0x00000000_0x00012ce3_phys_0_eng_2_engtype_videodecode  15.66
pid_50536_luid_0x00000000_0x00012ce3_phys_0_eng_0_engtype_3d            9.49
pid_50536_luid_0x00000000_0x00012ce3_phys_0_eng_4_engtype_copy          0.00
pid_4_luid_0x00000000_0x00012ce3_phys_0_eng_9_engtype_copy             0.32
```

OBSERVED provider volume: 1,145 GPU Engine instances and 81 GPU Process Memory
instances. Two adapter LUIDs were present (`0x00000000_0x00012CE3` and
`0x00000000_0x00013D13`), so multi-adapter handling is real on this host.

OBSERVED dedicated-byte example:

```text
pid_1320_luid_0x00000000_0x00012ce3_phys_0  Dedicated Usage = 180,576,256
```

No privileged GPU ETW session, driver hook, Taskmgr internal access, or
administrator elevation was required for these reads.

## Authoritative semantics (OBSERVED reference, not numerical parity)

Microsoft DirectX Developer Blog, “GPUs in the task manager”, 2017-07-21
(https://devblogs.microsoft.com/directx/gpus-in-the-task-manager/):

- Task Manager's per-process GPU utilization is the **busiest engine across all
  GPUs** for that process; a second column names that GPU/engine. It is not a
  sum of engines and not a global GPU reading.
- Per-process dedicated/shared memory comes from the per-process counters.
  Shared bytes include cross-process shared allocations, so summing process
  rows over-counts; dedicated and shared are distinct.
- A PC can expose multiple GPUs, each with multiple engines; no single
  per-engine column is used as a total.

Counter value semantics used here:

| Counter | Type | Unit | Meaning |
| --- | --- | --- | --- |
| `\GPU Engine(*)\Utilization Percentage` | PDH formatted rate over the bounded collect interval | % | per process + LUID + phys + engine index + `engtype`; busiest row is selected, never summed |
| `\GPU Process Memory(*)\Dedicated Usage` | instantaneous gauge | bytes | VidMm per-process dedicated allocation usage; not residency/working set |
| `\GPU Process Memory(*)\Shared Usage` | instantaneous gauge | bytes | per-process shared allocation accounting; not additive across processes |
| `\GPU Process Memory(*)\Total Committed` | instantaneous gauge | bytes | provider's total committed accounting; distinct from dedicated + shared |
| `\GPU Adapter Memory(*)\*` | global adapter gauge | bytes | deliberately never joined to a process row |

English counter paths are added with `PdhAddEnglishCounterW`, not localized
`PdhAddCounterW`, so the lookup works on non-English Windows. A bounded
two-sample interval is required for the rate counter. PDH status
`PDH_CSTATUS_VALID_DATA`/`PDH_CSTATUS_NEW_DATA` is usable; any other status,
negative rate, NaN, or infinity is retained as an observed instance with an
unknown value and counted in `invalid_readings`; it is never shown as 0%.

## Implementation contract

Files:

- `src-tauri/src/process_gpu_attribution.rs`
- `src/components/process-gpu-attribution.tsx`

Public Rust function:

```rust
pub fn read(pid: u32, expected_creation_ticks: &str)
    -> Result<ProcessGpuAttribution, String>
```

Serde is camelCase. Fields:

```text
pid, creationTicks, status, source, scope, aggregation, counterPaths,
globalAdapterMetricsUsed, identityVerified, capturedAt, sampleIntervalMs,
sampleDurationMs, engineCounterAvailable, memoryCounterAvailable,
gpuUtilizationPercent, busiestEngine, engines[], memory[],
dedicatedBytes, sharedBytes, committedBytes, adapterCount, message
```

Per-engine row: `adapterLuid`, `physicalIndex`, `engineIndex`, `engineType`
(raw provider `engtype` token), `utilizationPercent` (nullable), `adapterName`
(optional exact-LUID DXGI join).

Per-memory row: `adapterLuid`, `physicalIndex`, `dedicatedBytes`,
`sharedBytes`, `committedBytes` (each nullable), `adapterName`.

Status contract:

- `ready`: at least one authoritative per-PID instance was observed. Some
  metric fields may still be null if a specific provider channel/reading failed.
- `no_gpu_activity`: every applicable channel was available and reported no
  instance for this exact PID during the sample. This is sampled absence, not a
  measured 0%.
- `provider_unavailable`: neither GPU Engine nor GPU Process Memory is exposed.
- `sample_unavailable`: a channel failed, or a channel was unavailable while
  another had no instance, so absence cannot be asserted.

Hard identity, access, and process-exit failures return `Err` and no numbers.

## PID generation and PID reuse

- The UI passes the selected row's exact 64-bit creation FILETIME as a decimal
  string. `read` rejects empty/non-digit/zero/overlong tokens.
- One read-only `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` HANDLE is held
  across the entire provider read.
- `GetProcessTimes` on that HANDLE is compared exactly to the supplied token
  before the query. Mismatch refuses before any provider sampling.
- After sampling, `GetExitCodeProcess == STILL_ACTIVE` and a second
  `GetProcessTimes` on the same HANDLE must still equal the token. Exit or
  identity change discards all raw counter values and returns `Err`.
- PDH instance `pid_<n>` is only a filter; it is never accepted as identity.
- `pid_0`, `pid_4`, `_Total`, `luid_...`, malformed names and all other PIDs are
  excluded. Parsing takes the complete numeric PID token, so `pid_12` does not
  match `pid_123`/`pid_120`.

## Multi-adapter / memory semantics

- Adapter identity is the exact LUID (`0x%08X_0x%08X`) plus physical index.
- All per-engine rows are returned. `gpuUtilizationPercent` and
  `busiestEngine` refer to one numeric engine row chosen by maximum utilization
  with deterministic tie-break: utilization desc, LUID, physical index, engine
  index, raw engine type. The label is “Busiest engine”, never “GPU total”.
- Per-adapter memory rows remain authoritative. `dedicatedBytes`,
  `sharedBytes`, and `committedBytes` are sums of those exact observed
  per-adapter process rows, not model estimates. UI states this and that shared
  bytes are not additive across processes.
- Total Committed is read directly and never synthesized as dedicated + shared.
- DXGI is used only to name the exact LUID; no global adapter metric is ever
  substituted for a process value. `globalAdapterMetricsUsed` is always false.

## Bounded acquisition

- One fresh PDH query per user action; no persistent query, no helper thread, no
  periodic sampling, no use of the existing 1500 ms global WDDM reader.
- One baseline collect. Only when the GPU Engine counter is available, one
  bounded 1000 ms wait on the caller's blocking worker, then a second collect;
  read and close on drop. Memory-only path uses one collect with no wait.
- Hard caps before allocation: 4 MiB and 16,384 instances per counter; two
  sizing attempts; DXGI enumeration capped at 32 adapters.
- A process-wide `SAMPLE_PERMIT` rejects a concurrent on-demand read with an
  explicit “already in progress” error, so two rapid clicks cannot run two
  1-second provider reads concurrently.
- The React component is button-triggered (`Inspect GPU attribution`), with no
  interval/polling effect. No ambient query occurs on selection.

## Tests and evidence

Harness: `src-tauri/tests/process_gpu_attribution_lane_c.rs` compiles the module
directly with `#[path = "../src/process_gpu_attribution.rs"]`, allowing targeted
tests before F registers the shared command. It never edits `lib.rs`.

Test coverage:

- Exact parser for real engine/memory fixture strings, including `security_1`.
- Rejection of `_Total`, LUID-only, malformed hex, empty engine type, invalid
  index, unknown suffix, and out-of-range phys.
- Exact PID filtering: `pid_12` vs `pid_123`/`pid_120`; `pid_0`/`pid_4` never
  projected into the selection.
- Busiest-engine max, not sum: fixture 15.66 (video decode) / 9.49 (3D) / 0.00
  (copy) / 2.5 (second adapter) => exactly 15.66, not 27.65; other PID 100%
  excluded.
- Multi-adapter rows preserved by LUID/phys; memory sum only across the selected
  PID's adapter rows; Total Committed remains distinct.
- Measured zero only when an instance is present; absent instance => null plus
  `no_gpu_activity`, not zero.
- Provider unavailable => null metrics + `provider_unavailable`; partial channel
  failure => `sample_unavailable`; no global projection.
- Observed engine with invalid PDH rate => row with null, status ready,
  utilization unknown (never 0%).
- Injected no-provider through the public path; creation-token validation;
  identity mismatch refused before any provider read.
- Live provider probe and live self read with bounded timing.
- Disposable test-owned child: valid identity read, then same PID with a
  different creation FILETIME refused quickly, child reaped. No user process is
  mutated.

Exact test command (OS-mutex wrapper; no other cargo/rustc active at run time):

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "& 'docs/coordination/task-parity-20261101/task-cargo-exclusive.ps1' -CargoArguments @('test','--manifest-path','src-tauri/Cargo.toml','--test','process_gpu_attribution_lane_c','--','--nocapture','--test-threads=1')"
```

Exact observed result (2026-11-01, lane C):

```text
[TaskParity] Cargo mutex acquired: Local\TaskParityCargo_20261101_v1
Compiling task v0.1.0
Finished `test` profile [unoptimized + debuginfo] target(s) in 3.44s
running 23 tests
test result: ok. 23 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 3.30s
[TaskParity] Cargo exit: 0
```

Key captured outputs from that run:

```text
LIVE GPU PROBE: engine_available=true memory_available=true engines=1268 memory=87 malformed=0 interval_ms=1001 elapsed_ms=1010 provider_error=None engine_error=None memory_error=None
DISPOSABLE CHILD GPU: pid=117508 status=no_gpu_activity util=None dedicated=None shared=None adapters=0 duration_ms=1269 elapsed_ms=1269
CHILD IDENTITY REFUSAL: pid=109380 error="Process creation identity mismatch for PID 109380; refusing per-PID GPU attribution because the PID may have been reused" elapsed_ms=0
MISSING PID REFUSAL: pid=4294967294 error="Windows denied the read-only process identity query for PID 4294967294: The parameter is incorrect. (os error 87)" elapsed_ms=0
LIVE SELF ATTRIBUTION: status=no_gpu_activity util=None dedicated=None shared=None duration_ms=1011 total_ms=1011
```

Interpretation: the real provider path read 1,268 GPU Engine instances and 87
GPU Process Memory instances with two collects separated by 1,001 ms and a
1,010 ms total provider read. The disposable child and test runner had no
per-PID GPU instance, so both correctly returned `no_gpu_activity` with all
metrics null — not 0. Identity mismatch and missing PID refused in 0 ms before
the one-second interval. No user process was mutated; the child was test-owned
and reaped.

Earlier compile blockers (reported independently by A/B/F) were fixed in the
lane-owned file: `Query::add` now returns `PDH_HCOUNTER` (null on failure)
instead of `Option<PDH_HCOUNTER>`, the `usize`/`u32` instance-cap comparison was
corrected, and the unused `c_void` import was removed. The isolated harness now
compiles the module without errors; the remaining warnings in the build belong
to external `process_eco_qos.rs`/`task_launch.rs` additions, not this lane.

Frontend typecheck: `node_modules\.bin\tsc.cmd --noEmit -p tsconfig.json` =>
`TSC_EXIT=0` (OBSERVED, 2026-11-01).

## OBSERVED vs HYPOTHESIS

OBSERVED:

- The two PDH counter sets exist and return per-PID instance names on this host.
- Real instance readings, adapter count, provider volume, 1,000 ms rate
  interval, null/absence behavior, identity refusal, missing-PID refusal, and
  the 23/23 harness result above.
- `tsc --noEmit` exit 0 for the component.

HYPOTHESIS / NOT YET ESTABLISHED:

- That the computed per-process number is pixel/numerically identical to this
  build of Windows Task Manager. The aggregation follows Microsoft's documented
  busiest-engine semantics, but no Taskmgr side-by-side capture was performed
  (and Taskmgr was deliberately not launched).
- That all real GPU workloads expose an engine instance for every process with
  memory allocations. The code distinguishes observed rows from absence.
- That dedicated counter values equal physical residency; they do not, by
  definition of the provider.

## Limitations and unverified claims

- Live nonzero per-PID attribution for a controlled GPU workload is not yet
  exercised. Positive math uses real captured provider fixtures and live
  provider enumeration. This is not Task Manager numerical parity.
- Dedicated/shared counters describe VidMm accounting, not page residency or
  working set.
- `adapterName` is optional (DXGI enumeration can fail); exact LUID remains.
- PDH provider latency is local and not independently cancellable; the wait is
  bounded at 1000 ms but a hung driver call would block the command's blocking
  worker. Instance caps prevent unbounded allocation.
- Access-denied/protected processes fail closed with no numbers; this may differ
  from Task Manager's view of some System processes.
- No UI/browser acceptance or native WebView2 run yet; no separate Details tab.

## F integration handoff (exact)

F owns `src-tauri/src/lib.rs` and `src/components/process-inspector-tabs.tsx`.
Suggested minimal registration after F review:

```rust
mod process_gpu_attribution;

#[tauri::command]
async fn get_process_gpu_attribution(
    pid: u32,
    creation_ticks: String,
) -> Result<process_gpu_attribution::ProcessGpuAttribution, String> {
    tauri::async_runtime::spawn_blocking(move || {
        process_gpu_attribution::read(pid, &creation_ticks)
    })
    .await
    .map_err(|error| format!("GPU attribution worker failed: {error}"))?
}
```

Register `get_process_gpu_attribution` in the existing invoke handler and render
`ProcessGpuAttributionFields({row})` in the existing Overview inspector (not a
new tab). The component invokes that exact command with `{ pid, creationTicks }`
and rejects a response whose `pid`/`creationTicks` differ from the selected row.

## D review conditions addressed

D accepted the contract and required: English counters (explicit in source and
this evidence), deterministic busiest tie-break, raw engine tokens, per-instance
PDH status as unknown not 0%, single-flight permit, per-adapter rows
authoritative, PID_4/_Total/luid-only exclusion, and no global projection. All
are implemented and covered by the 23/23 green harness run above.

## Current integration state

F re-added `mod process_gpu_attribution;`, the `get_process_gpu_attribution`
command wrapper/handler, the component import and the Overview mount after the
lane handoff. The production `crate::gpu_dxgi` adapter-name branch now compiles
in the lib target. Exact command:

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "& 'docs/coordination/task-parity-20261101/task-cargo-exclusive.ps1' -CargoArguments @('test','--manifest-path','src-tauri/Cargo.toml','--lib','process_gpu_attribution','--','--nocapture','--test-threads=1')"
```

Observed result:

```text
[TaskParity] Cargo mutex acquired: Local\TaskParityCargo_20261101_v1
Finished `test` profile [unoptimized + debuginfo] target(s) in 0.45s
running 19 tests
LIVE GPU PROBE: engine_available=true memory_available=true engines=1240 memory=85 malformed=0 interval_ms=1002 elapsed_ms=1245 provider_error=None engine_error=None memory_error=None
test result: ok. 19 passed; 0 failed; 0 ignored; 0 measured; 264 filtered out; finished in 2.26s
[TaskParity] Cargo exit: 0
```

`tsc --noEmit` remained exit 0 after F's inspector import/mount. No lane-C edit
touched `lib.rs` or `process-inspector-tabs.tsx`.
