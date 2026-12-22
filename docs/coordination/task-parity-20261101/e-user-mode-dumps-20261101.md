# Lane E — bounded user-mode process dumps (2026-11-01)

**Owner:** `TASK-E-DUMPS` · **Claim:** `lane/E/user-mode-dumps` · **Status:** implemented and independently harness-tested, including default-parallel isolation and green filtered/full lib-target runs; F has integrated the command and Overview mount and the integrated full lib run is green.

**Authoritative contract read first:** `docs/coordination/TASK_PARITY_SIX_PEER_CONTRACT_20261101.md`, `docs/coordination/TASK_PARITY_EXECPLAN_20261101.md`, `docs/task-manager-parity-audit-2026-10-31.md`, plus live `src-tauri/src/lib.rs`, `process_mutation_safety.rs`, `process_actions.rs`, `process_inspect.rs`, and `src/components/process-inspector-tabs.tsx` (read-only).

## OBSERVED files (lane-owned only)

| Path | Bytes | SHA-256 |
| --- | ---: | --- |
| `src-tauri/src/process_dump.rs` | 68,363 | `707E33DBFC682A079D2FC177DB916BBE9CB22672C502B94ED2EE3D20C0AF9E75` |
| `src-tauri/tests/process_dump_lane_e.rs` | 920 | `1F8800FA888C0237D61E0864D57818B91D3BBB9755D94FDF04C72F5B1F51A4C8` |
| `src/components/process-dump-controls.tsx` | 7,344 | `045BA16A873C75D68644F8557FDB17AF5831D3E804C7C98D40D9ECA0C762CB26` |
| `tests/process-dump-controls.test.mjs` | 4,530 | `2E96097BA538D74CD022819F05D8BD2C54754BEE71669AED3BB4533F61637BAC` |
| `docs/coordination/task-parity-20261101/e-user-mode-dumps-20261101.md` | this file | — |

No edit was made to `src-tauri/src/lib.rs`, `src/components/process-inspector-tabs.tsx`, `src-tauri/Cargo.toml`, or any other owner's file.

## Implemented safety contract

1. **Read-safe dump type:** `MINIDUMP_TYPE = MiniDumpNormal (0x00000000)` only. No `MiniDumpWithFullMemory`, no handle data, no token stream, no kernel/live dump, no elevation helper, no separate executable or symbol path.
2. **Write-time hard cap (not post-write):** `MiniDumpWriteDump` is called with `hFile = NULL` and a callback. `IoStartCallback` returns `S_FALSE` and `IoWriteAllCallback` owns every byte. Before each write it computes `end = offset + BufferBytes`; if `end > 268,435,456` it sets `SizeCap` and returns `FALSE` **without issuing the write**. `MiniDumpWriteDump` then fails, the temporary file is deleted, and the command returns the cap error. A successful dump is only accepted if `ioStarted`, `writeChunks > 0`, and `maxEnd > 0`; otherwise the temp is deleted and the command fails closed. This replaces the earlier post-write-only plan and satisfies D's condition 3 with a real write-layer cap.
3. **Directory quota + free-space preflight:** max `*.dmp` total in the fixed folder = 1,073,741,824 bytes. Preflight requires free space >= `2 * 256 MiB + 512 MiB = 1 GiB` (`GetDiskFreeSpaceExW`). Existing dumps above quota are never deleted; creation fails with an exact message.
4. **Fixed destination, no frontend path:** production entry point is `create_default`, which resolves `%LOCALAPPDATA%\Task\ProcessDumps` and calls the validated internal path. `create_with_limits` is a `#[doc(hidden)]` acceptance hook used only by the lane harness. No output-directory parameter is exposed to the frontend.
5. **Path confinement:** absolute path required; relative, UNC/network, `.` and `..` components rejected; every existing component checked for `FILE_ATTRIBUTE_REPARSE_POINT`; after creating the temporary file, `GetFinalPathNameByHandleW` must report the file inside the validated canonical folder. Junction directory test passes.
6. **Owner-only ACL:** the fixed folder gets a protected DACL with one inheritable current-user ACE; the temporary/published file gets a protected DACL with one current-user ACE. `SetNamedSecurityInfoW(..., PROTECTED_DACL_SECURITY_INFORMATION, ...)` removes inherited access. This host's ambient `%LOCALAPPDATA%\Task` ACL had an inherited `CodexSandboxUsers` read ACE; the dump folder and file no longer do (OBSERVED below).
7. **Exact identity, one pinned handle:** `OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ)`; exact creation FILETIME from `GetProcessTimes` on that same handle before and after the dump; `GetExitCodeProcess == STILL_ACTIVE` before; `targetExitedDuringDump` recorded after. PID reuse cannot retarget the handle.
8. **Critical/PPL and reserved images:** reject PID <= 4 and Task's own PID; `process_mutation_safety::require_unprotected_process(handle)` on the same pinned handle before any temporary file; explicit exact-image refusal for `Task.exe` and `Taskmgr.exe` (neither is Windows-critical/PPL). The residual race where a target becomes critical/PPL after the check is documented and never retried or suspended.
9. **Bounded complexity:** preflight rejects > 4096 threads or > 8192 modules using one-shot ToolHelp snapshots (no persistent sampler, no extra thread). This bounds DbgHelp's metadata work; DbgHelp-internal allocation is not claimed to have a hard memory cap.
10. **Atomic output + cleanup:** unique `CREATE_NEW` `task-dump-*.partial`; `MDMP` signature and >= 32-byte length validated; `MoveFileExW` with `MOVEFILE_WRITE_THROUGH` and **no** `MOVEFILE_REPLACE_EXISTING`; any post-create failure removes the temporary file; owned stale partials older than one hour are removed with a prefix-scoped cleanup that never touches unrelated files or final `.dmp` files.
11. **Explicit consent + one at a time:** native command requires `consent: true`; React confirmation is two-step with a separate acknowledgment checkbox. Process-wide `try_lock` rejects concurrent dumps; no monitoring thread and no new UI tab.

## ABI finding and fail-closed history (important)

First harness run with natural-alignment callback structs: **16 passed, 2 failed**. Exact failure:

```
dbghelp did not use the bounded alternate-I/O callback; refusing output whose size cap cannot be proven. Temporary dump file removed; no dump was published.
```

Investigating the actual public `minidumpapiset.h` showed the whole header is wrapped in `#include <pshpack4.h>` / `#include <poppack.h>`. Therefore `MINIDUMP_CALLBACK_INPUT` is 4-byte packed: `CallbackType` is at offset **12**, the union/`Io` is at offset **16**, and `MINIDUMP_IO_CALLBACK` is 28 bytes with `Offset` at 8, `Buffer` at 16, `BufferBytes` at 24. The earlier natural-alignment guess (`CallbackType` 16, `Io` 24) silently read the wrong type and never armed alternate I/O. The module now uses `#[repr(C, packed(4))]` with compile-time `size_of`/`offset_of!` assertions, and passes `hFile = NULL` so DbgHelp must route every write through the callback. Final harness run is green and the real disposable-child dump proves the callback path.

## Exact commands and results

**Rust lane harness, default parallel** (campaign OS-mutex wrapper; no direct cargo; this is the isolation-fixed run):

```
powershell.exe -NoProfile -File docs/coordination/task-parity-20261101/task-cargo-exclusive.ps1 `
  test --manifest-path src-tauri/Cargo.toml --test process_dump_lane_e -- --nocapture
```

Result: `running 22 tests`, `test result: ok. 22 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.60s`; wrapper `Cargo exit: 0`. A sequential run (`--test-threads=1`) was also green earlier; the default-parallel run is the relevant evidence for the F isolation finding below.

**Parallel isolation finding and fix (F review):** F temporarily added `mod process_dump;` and ran the full lib suite: 279 passed, 7 failed, 32 ignored. The seven failures were the dump-path tests contending on the production `DUMP_LOCK.try_lock` (one dump at a time) while the success test held it; the module's temp dirs were already unique. The test module now has a `TEST_LOCK` that serializes only the dump-path tests and calls `DUMP_LOCK.clear_poison()`; the child-cleanup assertion now checks `GetExitCodeProcess != STILL_ACTIVE` (Windows can keep a terminated process object briefly openable by PID).

**Filtered lib-target run** (F re-added only `mod process_dump;`; wrapper; default parallel):

```
powershell.exe -NoProfile -File docs/coordination/task-parity-20261101/task-cargo-exclusive.ps1 `
  test --manifest-path src-tauri/Cargo.toml --lib process_dump -- --nocapture
```

Result: `running 20 tests`, `test result: ok. 20 passed; 0 failed; 0 ignored; 0 measured; 298 filtered out; finished in 0.57s`; wrapper `Cargo exit: 0`.

**Full lib-target run** (wrapper; default parallel; must be 0 failed; repeated after F integration):

```
powershell.exe -NoProfile -File docs/coordination/task-parity-20261101/task-cargo-exclusive.ps1 `
  test --manifest-path src-tauri/Cargo.toml --lib -- --quiet
```

Result: `running 318 tests`, `test result: ok. 286 passed; 0 failed; 32 ignored; 0 measured; 0 filtered out; finished in 19.56s`; wrapper `Cargo exit: 0`.

**F integration observed (F-owned edits, read-only by E):** `src-tauri/src/lib.rs:29` `mod process_dump;`; `DUMP_PERMIT` semaphore at line 121; `create_process_dump` command at lines 403-413 with `spawn_blocking(process_dump::create_default(...))` and no output-directory argument; registered in `generate_handler!` at line 548. `src/components/process-inspector-tabs.tsx:21` imports `ProcessDumpControls` and line 193 mounts `<ProcessDumpControls row={row}/>` in Overview after affinity; no new inspector tab. Re-run: 286 passed, 0 failed, 32 ignored, `Cargo exit: 0`; node 4/4; `tsc` exit 0.

Key OBSERVED output:

```
OBSERVED disposable-child dump bytes=25240 chunks=91 largest_write=3144
path=C:\Users\slooshied\AppData\Local\Temp\task-dump-e-111300-0\task-dump-ping-121380-134380005569346297-1793526957056-0.dmp
OBSERVED published dump ACL: JACKSON-PC\slooshied:(F)
OBSERVED dump folder ACL: JACKSON-PC\slooshied:(OI)(CI)(F)
```

The successful file was checked for the `MDMP` signature; no `.partial` survived; the disposable `ping.exe -n 30` child was killed and waited; the isolated test folder was removed. No `%LOCALAPPDATA%\Task\ProcessDumps` folder was created by tests (confirmed absent). No `ping.exe` remained.

**Node source/policy test:**

```
node --test tests/process-dump-controls.test.mjs
```

Result: `tests 4`, `pass 4`, `fail 0`, `NODE_EXIT=0`.

**TypeScript:**

```
pnpm exec tsc --noEmit
```

Result: `TSC_EXIT=0`.

## Positive and negative tests (22 Rust + 4 Node)

Positive:
- Real bounded `MiniDumpNormal` of a disposable `ping.exe` child: 25,240 bytes, 91 callback chunks, largest write 3,144 bytes, `MDMP`, published under the fixed test folder, ACL owner-only, no partial.
- Production entry point resolves the fixed per-user folder and rejects a system PID before writing.
- Outcome serializes all 16 camelCase F-handoff fields.

Negative/fail-closed:
- missing consent → error, no file
- stale/wrong exact FILETIME → error, no file
- PID 4 / Task's own PID → error, no file
- 1 KiB cap → write-time `SizeCap` error contains "aborted before writing the excess", no temp/final file
- impossible free-space reserve → error before writing
- directory quota exceeded → error, pre-existing dump untouched
- relative / UNC / `..` path → errors, no file
- junction (`mklink /J`) dump folder → `reparse` refusal
- thread complexity cap exceeded → error before writing
- garbage/truncated file fails `MDMP` validation
- no-replace publish collision → error, both temp and existing file preserved
- forced post-temp cleanup helper removes only the named temporary file
- stale partial cleanup removes only owned `task-dump-*.partial`, preserves unrelated partials and final `.dmp`
- Task.exe/Taskmgr.exe image-name refusal (pure policy)
- `MiniDumpNormal` is `0x0` (no full-memory flag)

## Race/residual notes (D final review, non-blocking)

- **Same-user junction TOCTOU:** `validate_directory` checks components, then `create_dir_all`/`canonicalize`, then checks the canonical target and sets the ACL. A same-user racer can replace the final directory with a junction between the component loop and canonicalize; the canonical target is not itself a reparse point, and the later `same_path(actual_path.parent(), &directory)` compares against that canonical target. Impact is limited to the same user because the final DACL is current-user-only and the race is not a cross-user redirect. The code/docs therefore do not claim a race-free redirect guarantee; a future hardening could compare the canonical target to the fixed root or use a directory handle with `FILE_FLAG_OPEN_REPARSE_POINT`. D explicitly did not block on this.
- **Cross-instance concurrency:** `DUMP_LOCK` is process-local; two Task instances could dump concurrently. Each output is still individually capped at 256 MiB, and the 1 GiB directory quota is checked before each write, but two instances can race the quota. A named mutex would serialize instances; this is documented as a residual, not claimed as solved.
- **Validation depth:** `validate_minidump_file` validates the `MDMP` prefix and minimum length, not every minidump stream. DbgHelp success + mandatory alternate-I/O accounting are the primary completeness evidence; deep structural validation is not claimed.

## Direct peer review disposition

**D (TASK-D-WAITCHAIN)** accepted with five conditions; all addressed:
1. `targetExitedDuringDump` exposed and checked after the dump on the pinned handle.
2. Success requires `MiniDumpWriteDump != 0`, alternate I/O used, `MDMP`, >= 32 bytes; forced post-temp cap failure removes the temp.
3. Cap is now enforced at the `IoWriteAllCallback` write layer, not post-write; largest observed write 3,144 bytes and final 25,240 bytes. Actual transient over-cap write is impossible because the excess write is rejected before issuing.
4. Same-handle `require_unprotected_process` + explicit Task.exe/Taskmgr.exe refusal before temp creation; residual post-check race documented.
5. Fixed app-owned root, reparse checks on every component, `GetFinalPathNameByHandleW` parent revalidation, and protected owner-only DACL on folder and file. OBSERVED ACLs above show no inherited `(I)` ACEs and no `CodexSandboxUsers`.

**F (TASK-F-INTEGRATE)** review points addressed:
- No `mod process_dump;` was added to `lib.rs`; the harness uses `#[path = "../src/process_dump.rs"]` + `#[path = "../src/process_mutation_safety.rs"]`.
- No frontend output directory; production uses the fixed path.
- `MiniDumpNormal` enforced in code; cap checked before each callback write and temp removed on any post-create failure.
- Same-handle guard, PID<=4/self, non-STILL_ACTIVE, exact FILETIME re-check after dump, Task/Taskmgr refusal.
- Public `create_with_limits` is `#[doc(hidden)]`; the only production entry point is `create_default`. Path traversal/UNC/reparse rejected and final path checked.
- Honest residual: DbgHelp internal metadata is bounded by thread/module preflight but not by a hard internal-memory API; a hard process kill can leave an owned `.partial` (prefix/age cleanup exists for the next run).
- Tests use only the disposable child; no Task/Taskmgr/user process was dumped.

## F-only integration handoff (no shared edits by E)

1. In `src-tauri/src/lib.rs`, add `mod process_dump;` next to `process_inspect`.
2. Register exactly this command (no output path; fixed per-user folder; blocking worker):

```rust
#[tauri::command(async)]
fn create_process_dump(
    pid: u32,
    creation_ticks: String,
    consent: bool,
) -> Result<process_dump::DumpOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        process_dump::create_default(pid, &creation_ticks, consent)
    })
    .await
    .map_err(|error| format!("Minidump worker unavailable: {error}"))?
}
```

Add `create_process_dump` to `tauri::generate_handler![...]`.

3. `DumpOutcome` serialized fields (camelCase): `pid`, `creationTicks`, `imageName`, `path`, `bytes`, `dumpType`, `createdAtUnixMs`, `cleanup`, `targetExitedDuringDump`, `writeChunks`, `largestWriteBytes`, `hardCapEnforced`, `limitBytes`, `directoryQuotaBytes`, `targetThreads`, `targetModules`.
4. In `src/components/process-inspector-tabs.tsx` Overview, after `<ProcessAffinityFields row={row}/>`, import and render `<ProcessDumpControls row={row}/>` from `./process-dump-controls`. Do not add an inspector tab.
5. Component contract: `export function ProcessDumpControls({row}:{row:ProcessRow})`. It invokes exactly `invoke<DumpOutcome>("create_process_dump", { pid: row.pid, creationTicks: row.creationTicks, consent: true })` after the review checkbox; it has no polling, no file picker, and no path input. It displays path, bytes/cap, bounded write counts, `targetExitedDuringDump`, cleanup, and quota.
6. No Cargo.toml change is required: `MiniDumpWriteDump` is resolved from the system `System32\dbghelp.dll` dynamically via the existing `libloading` dependency, avoiding an app-directory DLL-planting path.

## Unverified / remaining gates (no invented success)

- No dump was attempted against a real protected/PPL or critical process. Denial is enforced by source + the shared guard and tested only for PID<=4/self; a dynamic protected-target test would require touching a live protected process and is deliberately not performed.
- The target-exits-mid-dump branch is exposed but was not induced in the disposable-child test; the field is `targetExitedDuringDump` and the dump is presented as point-in-time data.
- The Tauri command and React control have not been compiled/integrated by E (F-only shared files). The lane harness compiles the module outside the shared crate; the Node test checks the component source and `tsc` passes.
- No native WebView2/browser acceptance, signed installer, or Taskmgr UI comparison was performed by E.
- The module's default-parallel harness, filtered lib-target run, and full lib-target run are all green. F's command registration and Overview mount are integrated and the full lib rerun is green; E did not edit `lib.rs` or the inspector.
- DbgHelp-internal memory is not hard-capped by an API; thread/module preflight bounds the inputs we can observe, and the write layer is hard-capped at 256 MiB.
- Durable cross-instance quota serialization (named mutex) and race-free junction revalidation are documented residuals per D's final review; neither is claimed as solved.
