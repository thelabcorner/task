# Lane B — Windows CPU Sets / processor-group parity (2026-11-01)

Status: IMPLEMENTING — native module + tests written; Cargo evidence pending the serialized build lease.
Owner: `TASK-B-CPUSETS` (OpenCode Go `deepseek-v4.1-flash`, account `zen-e48e89e45d7b`, variant `max`, hard-pinned).
Claim: `lane/B/cpu-sets`. Exclusive files:

- `src-tauri/src/process_cpu_sets.rs`
- `src/lib/process-cpu-sets.ts`
- `src/components/process-cpu-sets-fields.tsx`
- `tests/process-cpu-sets.test.mjs`
- this evidence file

Not touched: `src-tauri/src/lib.rs`, `src/components/process-inspector-tabs.tsx`,
`src-tauri/src/process_affinity.rs`, `process_eco_qos.rs`, `task_launch.rs`, any other lane or owner file.

## Purpose

Add a truthful, on-demand Windows CPU Sets surface for the ONE Processes workspace. Task Manager's
"Set affinity" must work on machines with more than one Windows processor group; the existing
`process_affinity.rs` intentionally refuses that case. CPU Sets are the Windows API family designed
for this topology, but they are **not** a drop-in replacement for `SetProcessAffinityMask`.

The deliverable is: exact group-aware CPU Set topology, exact process-default CPU Set list, a guarded
compare-and-set mutation on a **one-group host**, and an explicit fail-closed read-only state where
cross-group semantics are not verified. No invented >64 parity.

## OBSERVED evidence

### Host topology (live probe, disposable child, 2026-11-01)

- `GetActiveProcessorGroupCount()` = **1**
- `Environment.ProcessorCount` = **24**
- `GetSystemCpuSetInformation` returned **24** records, all `Group=0`, IDs **256..279**,
  `LogicalProcessorIndex=0..23`, `AllFlags=0` (none parked / allocated / real-time).
- Child process default CPU Sets: **empty** (`GetProcessDefaultCpuSets` success, `RequiredIdCount=0`).
- `SetProcessDefaultCpuSets([256])` with a handle opened `PROCESS_QUERY_LIMITED_INFORMATION |
  PROCESS_SET_LIMITED_INFORMATION` succeeded; readback returned `[256]`; clear with `(NULL, 0)`
  returned empty.
- `GetProcessAffinityMask` stayed `0xFFFFFF / 0xFFFFFF` before and after the CPU Set assignment.
- After setting a default CPU Set, `AllocatedToTargetProcess` remained clear for every CPU Set.
  Therefore `Allocated` / `AllocatedToTargetProcess` are Core Reservation flags, **not** the selected
  set. The selected set is only what `GetProcessDefaultCpuSets` returns.

Engineering detail: the documented sizing call `GetSystemCpuSetInformation(NULL, 0, &len, process, 0)`
returns `FALSE` with `ERROR_INSUFFICIENT_BUFFER` (122) and the required byte count. That failure is
expected; the module distinguishes it from a real error. Likewise, the first
`GetProcessDefaultCpuSets(handle, NULL, 0, &required)` returns `FALSE/122/required=1` when one set is
assigned, and `TRUE/required=0` when Windows-managed. A failed query is never treated as an empty
successful clear.

### Authoritative API semantics (Microsoft Learn, retrieved 2026-11-01)

- `GetSystemCpuSetInformation`: variable-sized `SYSTEM_CPU_SET_INFORMATION` records; iterate by
  `Size`; pass a process handle with `PROCESS_QUERY_LIMITED_INFORMATION` to populate
  `AllocatedToTargetProcess`.
- `GetProcessDefaultCpuSets`: returns the list set by `SetProcessDefaultCpuSets`; `RequiredIdCount=0`
  with success means no default is set.
- `SetProcessDefaultCpuSets`: requires `PROCESS_SET_LIMITED_INFORMATION`; `NULL/0` clears; it applies
  to threads without a thread-selected CPU Set.
- CPU Sets overview: "If a thread or process has a restrictive affinity mask set, the affinity mask is
  respected above any conflicting CPU Set assignment." On multi-group systems, "CPU assignments are
  ignored if they are in groups that do not match the group in the thread's affinity mask." Assignments
  to CPU Sets reserved for other processes are ignored.

Links: `/windows/win32/procthread/cpu-sets`,
`/windows/win32/procthread/getsystemcpusetinformation`,
`/windows/win32/procthread/getprocessdefaultcpusets`,
`/windows/win32/procthread/setprocessdefaultcpusets`,
`/windows/win32/api/winnt/ns-winnt-system_cpu_set_information`.

## Decision and semantics

| Question | Decision |
| --- | --- |
| Is this additive to `process_affinity.rs`? | Yes. New module only; existing affinity read/set stays untouched. |
| CPU Set representation | Exact `u32` IDs + `u16` group + group-relative logical index. No JS bitmask arithmetic; IDs are < 2^32 and exact in JS numbers. |
| Empty `defaultCpuSetIds` | Windows-managed (no explicit process default). Not "all CPUs"; not "no CPUs". |
| Mutation model | Read exact default list, require it equals caller `expectedCpuSetIds`, write, re-read, require exact equal to `nextCpuSetIds`. This is a sequence of kernel calls, not a transaction. |
| Multi-group hosts | `mutable=false`; topology/IDs/groups read-only; mutation refuses before opening a writable handle with an explicit "deliberately disabled; cross-group semantics not verified" message. |
| Group migration | Never attempted. CPU Set assignment does not migrate a process/thread session to another group; existing thread affinity-mask groups still win. |
| Restrictive affinity mask | Reported as `affinityRestrictsCpuSets`; UI states the mask is honored above CPU Sets. |
| Parked / foreign-reserved sets | Rejected from a requested assignment because Windows can silently ignore them. |
| Allocated flags | Labeled as Core Reservation, not selection. |
| Thread-selected sets | Never read or modified. Process default only governs threads without a thread-selected set. |
| Protected/critical process | `process_mutation_safety::require_unprotected_process` before mutation; `mutable=false` when editability cannot be verified. |
| Identity | Exact PID + creation FILETIME on the same handle before mutation and after the write; PID<=4 and Task's own PID refused. |
| Invalid input | Duplicate/unknown/out-of-range IDs rejected before or before mutation; empty is valid only as "clear". |
| Hosts >64 CPUs | No claim. The multi-group gate is tested as a pure-function simulation only; this host cannot produce >64 topology evidence. |

### Why mutation is fail-closed above one group

`SetProcessDefaultCpuSets` can describe a group-aware default, but documents do not prove, and this
single-group host cannot demonstrate, that a cross-group assignment is effective for an existing
process/thread whose affinity-mask group differs. Microsoft explicitly says such assignments are
ignored. Also, a successful API write/readback is not effective affinity when an affinity mask wins.
Therefore the honest implementation is read-only topology on multi-group hosts, not a guessed
allowed-state.

## Files and native contract

```rust
pub fn read(pid: u32, exact: &str) -> Result<CpuSetsSnapshot, String>
pub fn set(pid: u32, exact: &str, expected_cpu_set_ids: &[u32], next_cpu_set_ids: &[u32])
    -> Result<CpuSetsSnapshot, String>
```

`CpuSetsSnapshot` serde fields (camelCase on the wire): `creationTicks`, `processorGroupCount`,
`cpuSetCount`, `mutable`, `defaultCpuSetIds`, `cpuSets[]` (`id`, `group`, `logicalProcessorIndex`,
`coreIndex`, `lastLevelCacheIndex`, `numaNodeIndex`, `efficiencyClass`, `parked`, `allocated`,
`allocatedToTargetProcess`, `realTime`), `processAffinityMask`, `systemAffinityMask`,
`affinityRestrictsCpuSets`, `note`.

Tauri command names/args for F (wrappers remain F-owned in `lib.rs`, same pattern as
`get_process_affinity`):

```rust
#[tauri::command(async)]
async fn get_process_cpu_sets(pid:u32, creation_ticks:String)
    -> Result<process_cpu_sets::CpuSetsSnapshot,String>;
#[tauri::command(async)]
async fn set_process_cpu_sets_exact(pid:u32, creation_ticks:String,
    expected_cpu_set_ids:Vec<u32>, next_cpu_set_ids:Vec<u32>)
    -> Result<process_cpu_sets::CpuSetsSnapshot,String>;
```

JS: `invoke("get_process_cpu_sets",{pid,creationTicks})` and
`invoke("set_process_cpu_sets_exact",{pid,creationTicks,expectedCpuSetIds,nextCpuSetIds})`.

UI: `export function ProcessCpuSetsFields({row}:{row:ProcessRow})` — on-demand read, explicit
Review then Apply, Cancel is a no-op, reset on selection change, no mount invoke, no polling.

## Tests

Frontend (`node --test tests/process-cpu-sets.test.mjs`): **8 passed, 0 failed** (current source).
Covers exact u32 IDs, duplicate rejection, order-insensitive comparison, toggle/clear, group ordering,
unknown/parked/foreign-reserved refusal, and Windows-managed wording.

TypeScript (`node node_modules/typescript/bin/tsc -p . --noEmit`): **exit 0** (current source).

Rust library target, final current-source run (2026-11-01, named-mutex wrapper):

```
powershell.exe -NoProfile -Command "& '.\docs\coordination\task-parity-20261101\task-cargo-exclusive.ps1' -CargoArguments @('test','--manifest-path','src-tauri/Cargo.toml','--lib','process_cpu_sets','--','--nocapture')"

running 7 tests
test process_cpu_sets::tests::affinity_restriction_is_reported_only_where_it_can_be_measured ... ok
test process_cpu_sets::tests::mutation_gate_is_fail_closed_above_one_processor_group ... ok
test process_cpu_sets::tests::selection_rejects_unknown_duplicate_parked_and_foreign_reserved_sets ... ok
test process_cpu_sets::tests::topology_validation_rejects_inconsistent_windows_data ... ok
test process_cpu_sets::tests::canonical_ids_sorts_and_rejects_duplicates_and_oversize_lists ... ok
test process_cpu_sets::tests::serde_contract_uses_camel_case_and_exact_ids ... ok
LANE_B_HOST processorGroups=1 cpuSets=24 groups={0} ids=256..279 flagsZero=true defaultBefore=[] mutable=true affinity=Some("0xFFFFFF")/Some("0xFFFFFF") restricts=false
LANE_B_SET single=256 defaultAfterSet=[256] cpuSetCount=24
LANE_B_RESTORE defaultAfterRestore=[] identity=134379988150657603
test process_cpu_sets::native::tests::live_cpu_set_topology_and_guarded_process_default_round_trip ... ok

test result: ok. 7 passed; 0 failed; 0 ignored; 0 measured; 257 filtered out
[TaskParity] Cargo exit: 0
```

The live test spawns one test-owned `powershell.exe Start-Sleep` child, reads its exact FILETIME,
sets one CPU Set, verifies readback, exercises stale/unknown/duplicate/identity refusals, clears and
restores the prior default, then RAII-kills/reaps the child. No user process is touched.

Lane-B harness (`src-tauri/tests/process_cpu_sets_lane_b.rs`, which `#[path]`-includes the exact
module plus `process_control`, `process_metadata`, and `process_mutation_safety`), final run:

```
... -CargoArguments @('test','--manifest-path','src-tauri/Cargo.toml','--test','process_cpu_sets_lane_b')
running 16 tests
...
test result: ok. 15 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.85s
[TaskParity] Cargo exit: 0
```

The only harness warning was external (`process_eco_qos.rs` unused imports/dead code), not lane B.

No user process is touched. The only mutated process is a test-owned `powershell.exe Start-Sleep`
child, killed and reaped by RAII.

## External compile blocker (resolved, not lane B)

`lib.rs` briefly registered `mod process_gpu_attribution;` (L30) plus its handler. Lane C's file then
failed compilation and blocked every lib test target:

- `process_gpu_attribution.rs:741` E0599 x3: `Option<*mut c_void>.is_null()`.
- `:746-749` E0308 x4: `*mut c_void` fields receive `Option<*mut c_void>`.
- `:812` E0308: `usize` compared with `u32 MAX_COUNTER_INSTANCES`.

Wrapper result: `could not compile task (lib) due to 8 previous errors`; exit 101. Reported to C and
F. F surgically unwired C's module; the final lane-B lib run above then passed on the current bytes.
C must be re-integrated only after it compiles and its harness passes.

## Blockers / unverified

- No >64-logical-processor / >1-group hardware on this workstation: multi-group mutation remains
  fail-closed and is not claimed as verified. The gate test is a pure-function simulation.
- `SetProcessDefaultCpuSets` readback is not proof of effective scheduling; the UI and evidence state
  this explicitly.
- Native WebView2/release acceptance is F's lane; this document does not claim an installed beta.
