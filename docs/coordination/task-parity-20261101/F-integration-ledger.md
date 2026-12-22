# F — integration and release-readiness ledger (2026-11-01)

**Owner:** TASK-F-INTEGRATE. **Scope:** exclusive writer of `src-tauri/src/lib.rs` and
`src/components/process-inspector-tabs.tsx`; shared command/settings wiring; unified
verification. **Checkout:** `C:\Users\slooshied\WebstormProjects\task` (`main` unborn,
every source path untracked). No git checkout/clean/reset/stage/commit was performed.

## 1. OBSERVED baseline before integration

| Check | Exact command | Observed |
| --- | --- | --- |
| Git | `git status --porcelain=v1` / `git log --oneline -5` | `main` has no commits; 17 untracked top-level entries; no tracked files |
| Rust lib tests | `cargo test --manifest-path src-tauri/Cargo.toml --lib --quiet` | **192 passed; 0 failed; 32 ignored** (`f-baseline-cargo.log`) |
| Frontend suites | `node --test tests/*.test.mjs` | **467 tests: 464 passed; 0 failed; 3 skipped** (`f-baseline-node.log`) |
| TypeScript | `pnpm exec tsc --noEmit` | exit 0 |
| Running Task | read-only `Get-Process Task,Taskmgr` | Task debug PID 113328 (started 02:29:21) and Taskmgr PID 10944 were left running and untouched |
| Lane files at F start | directory listing | no A–E lane module existed yet; A–E tasks were `working` |
| Browser acceptance | `node scripts/ui-processes.mjs`; `ui-process-security.mjs`; `ui-process-eco-qos.mjs`; `ui-process-affinity.mjs`; `ui-graph-hydration.mjs` | all five exit 0 (`f-baseline-ui-*.log`); no browser exceptions |
| F guardrail suite | `node --test tests/process-shared-integration.test.mjs` | 4/4 passed: one Processes workspace, no Details tab, every `invoke` registered once, every `set_process_*` mutation requires exact FILETIME + expected prior state |
| Native UIA (read-only, existing instance) | `powershell -NoProfile -NonInteractive -File scripts/ui-native-webview2.ps1` | passed: PID 113328 / FILETIME 134379953616263532 / HWND 34479294; 428 app nodes, 47 control-view buttons, 0 provider errors (`f-native-uia-readonly-baseline.log`) |
| Native harness unit suite | `node --test tests/native-webview2-uia.test.mjs` | 1 passed, 1 live test skipped by design |
| Existing debug binary | read-only `Get-FileHash` / `Get-AuthenticodeSignature` | SHA-256 `E9009D3B9BA98703906915DA23D8FC81DDECBEB7C5893DB098811F510C868DC1`; **NotSigned**; built 02:29:11 |

These are source/test observations, not a release certificate.

## 2. Existing shared integration surface (source-read)

`lib.rs` already registers, among others:

- `get_process_priority` / `set_process_priority_exact`
- `get_process_eco_qos` / `set_process_eco_qos_exact`
- `get_process_affinity` / `set_process_affinity_exact`
- `get_process_diagnostics`, `get_process_security`, `get_process_metadata`

Every existing process mutation verifies exact PID + creation FILETIME (`creation_ticks`)
before and after the change; `process_mutation_safety::require_unprotected_process`
fails closed on Windows-critical/PPL processes; self-process mutation is refused.
`process-inspector-tabs.tsx` exposes six tabs (Overview, Threads, DLLs, Ports, Image,
VirusTotal) and mounts security/EcoQoS/affinity controls inside **Overview**. There is
no Details tab and no second process roster.

## 3. Integration contract requested from A–E

Each lane must hand over, before F edits shared files:

1. Exact new file paths (lane-owned only).
2. Exact `pub` Rust signatures and serde field names (camelCase IPC contract).
3. Exact Tauri command names and argument names.
4. Exact test command + observed output, including negative cases (stale FILETIME,
   stale expected state, protected/PPL refusal, unavailable provider, bounds).
5. Explicit unverified cases and any safe fail-closed state.
6. React component export name and props (`row: ProcessRow`).

F will only register commands and mount components whose tests exist and pass. F does
not edit lane-owned native modules and does not duplicate their edits.

## 4. Acceptance gates for integration

- AC-01: one Processes workspace; no Details route/tab; exact PID+FILETIME identity
  across all new request/response payloads; no new continuous sampler.
- AC-02: composite Efficiency Mode only if priority + EcoQoS are both verified with
  rollback semantics; otherwise fail closed.
- AC-03: CPU Sets multi-group mutation only with source-backed topology proof;
  otherwise read-only honest limitation.
- AC-04: GPU per-PID metrics only with authoritative provenance; unknown stays unknown.
- AC-05: WCT and dumps strictly on-demand, bounded, protected-safe.
- AC-06: no regression in Rust/TS/Node/browser suites; cross-peer review present.
- AC-07: native WebView2 acceptance attempt in isolation; exact remaining unverified
  gates recorded; no unsigned installer/IFEO claim.

## 5. Read-only review — application grouping lane

`docs/taskmgr-native-app-group-coassignment-2026-10-31.md` was reviewed read-only. It is
a separate measured UIA/native coassignment lane with its own scripts, artifacts and
owner. Its 99.66% / 93.86% pair numbers are explicitly **conditional, partition-relative
coassignment measurements**, not Task Manager category or per-process metric parity. F
did not edit its files, run its UIA capture against the user's Taskmgr, or reuse it as a
new sampler. No production grouping change was made.

## 6. Pending / unverified beta gates (do not overclaim)

- Rebuilt, freshly started native WebView2 executable against the new source.
- Microsoft Task Manager matched-build numerical/UI comparison for new fields.
- Installed package, signing, upgrade/recovery, IFEO routing — **not attempted**.
- Real Windows mutation acceptance for composite Efficiency Mode beyond disposable child.
- Real per-PID WDDM availability on this adapter/driver combination.
- WCT/dump behavior on protected, cross-session and very large targets.

## 7. Progress log

- 2026-11-01 — Claims `lane/F/shared-integration`; baseline tests re-run (see §1);
  `build/cargo-exclusive` acquired for the baseline then released.
- 2026-11-01 — Direct `kind=request, replyExpected=true` handoff requests sent to
  TASK-A-EFFICIENCY, TASK-B-CPUSETS, TASK-C-WDDM, TASK-D-WAITCHAIN, TASK-E-DUMPS.
- 2026-11-01 — Blackboard `lane.F.status` published with baseline evidence.
- 2026-11-01 — External concurrent writes observed in `process_eco_qos.rs` and
  `task_launch.rs` (not F, not an acknowledged lane); preserved read-only. A's
  adversarial review found a false rollback-success message in the external
  composite code (`rollback()` skips a foreign-changed leg without recording a
  failure, while `mutation_error()` claims both legs were restored), no
  in-process serialization, and no protected/PPL preview field. F escalated the
  choice of a single composite authority to the Coordinator and did **not**
  register either composite command.
- 2026-11-01 — Cargo serialization switched to the OS-mutex wrapper
  `docs/coordination/task-parity-20261101/task-cargo-exclusive.ps1`; direct
  Cargo is prohibited for this campaign. External `cargo run` loops and extra
  Task windows are not ours and were not terminated.
- 2026-11-01 — An F-named cross-language sparse-delta verifier and its 6 tests
  appeared from a concurrent worker. F reviewed and executed them: 6/6 pass and
  the live producer/decoder contract is green. They are recorded as verified
  evidence, not as F-authored code.

## 8. Integration decisions

- Composite Efficiency Mode: **integrated as A's single authority** after B's
  ACCEPT and D's ACCEPTED review. The external `process_eco_qos` apply/restore
  functions remain preserved but unregistered.
- Lane B CPU Sets: **integrated**. `mod process_cpu_sets;`, two async wrapper
  commands with a one-permit semaphore, and the Overview mount are live. Native
  evidence: `cargo test --lib process_cpu_sets -- --nocapture` -> **7 passed,
  0 failed**, including live one-group topology and disposable-child set /
  readback / clear / restore (`f-cargo-cpu-sets.log`). Frontend: 8/8 Node,
  tsc 0.
- Lane C GPU: **temporarily unwired**. Its source did not compile inside the lib
  target (Option<*mut c_void> vs *mut c_void, is_null, usize/u32). Preserved
  read-only; re-integrate only after the lane fixes it and its harness passes.
- Lane D WCT: **integrated**. `mod process_wait_chain;`, one async command with
  `try_acquire` (D's request, avoids queuing behind a stuck session close), and
  the Overview mount are live. F independently reran the lane harness:
  **11 passed, 0 failed** (`f-cargo-wait-chain.log`), including real disposable
  mutex-wait and two-mutex deadlock children. The full lib run was **231 passed,
  0 failed, 32 ignored** (`f-cargo-full-integrated-1.log`).
- Lane C GPU: **re-integrated after the compile fix**. Lane harness **23 passed,
  0 failed**; full lib compiles the production `crate::gpu_dxgi` branch; per-PID
  PDH evidence shows real engines/memory, and a disposable child correctly
  returns `no_gpu_activity` with null metrics (never 0). No global adapter value
  is projected.
- Lane A composite Efficiency Mode: **integrated after B's ACCEPT review**.
  `mod process_efficiency_mode;`, two commands, and one Overview mount are live;
  the external `process_eco_qos` apply/restore functions remain unregistered.
  F independently reran A's lane harness: **16 passed, 0 failed**
  (`f-cargo-efficiency-mode.log`), including disposable-child enable/restore,
  stale priority, stale masks, forged FILETIME, forced leg-2 failure with
  verified priority restore, foreign-write rollback refusal, post-write readback
  failures and partial-state reporting. The final full-lib run with A/B/C/D is
  **266 passed, 0 failed, 32 ignored** (`f-cargo-full-integrated-3.log`).
- Lane E dumps: **integrated after the parallel-isolation fix**. `mod
  process_dump;`, `create_process_dump` (no caller path, `consent` required,
  one-permit try_acquire), and one Overview mount are live. Filtered parallel
  lib run 20/20; full parallel lib **286 passed / 0 failed / 32 ignored**; E
  harness 22/22. Real disposable-child evidence: 25,240-byte MiniDumpNormal,
  91 bounded chunks, MDMP header, owner-only file/folder ACL, no `.partial`,
  child reaped. No user/Task/Taskmgr process was dumped.
- F browser integration acceptance: `node scripts/ui-process-integration.mjs`
  -> PASS. One explicit CPU Set read, one confirmed CPU Set mutation, zero
  mutations on Review/Cancel, one explicit Wait Chain read, zero WCT writes,
  exact PID+FILETIME args, selection-state reset, no ambient reads, zero page
  errors (`f-ui-process-integration.log`).
- Full frontend suite after A/B/C/D integration:
  `node --test tests/*.test.mjs` -> **525 tests, 522 passed, 0 failed,
  3 skipped** (`f-node-final.log`).
- Existing browser suites after integration (rerun without cargo contention):
  `ui-processes.mjs`, `ui-process-security.mjs`, `ui-process-eco-qos.mjs`,
  `ui-process-affinity.mjs`, `ui-graph-hydration.mjs` all exit 0.
- Fresh native WebView2 acceptance (test-owned instance, no user Task stopped):
  first attempted launch of `src-tauri/target/debug/task.exe` without a dev
  server failed truthfully (`appDocumentRoots:0`, 0 app controls — the debug
  binary expects the Vite dev URL). With a test-owned Vite server on 1420, the
  same fresh binary passed the read-only UIA harness: PID 120704 / FILETIME
  134379998738417300 / HWND 45554094; 429 app nodes, 47 control-view buttons,
  0 provider errors, all six required navigation controls present
  (`f-native-uia-fresh-dev.log`). Only the two test-owned PIDs were stopped;
  Taskmgr PID 10944 was untouched. This is a source-attested dev build, not an
  installed/signed beta.
- External optimization patches (`docs/task-graph-fastpath-integration.patch.gz`,
  `docs/task-native-memory-storage-integration.patch.gz`, the history/device
  patches) are **not applied**: their files are concurrently edited or not
  owned by this swarm. Recorded as external evidence only, requiring rebase and
  a fresh full test run.
- Known live defect (not fixed by this swarm): `performance-telemetry-keeper.tsx`
  still uses disk B/s as a `disk.activePercent` fallback. This is a correctness
  bug; the history/device patches claim a fix but cannot be merged while their
  files are under another owner's active edits.

## 9. Cross-swarm arbitration (2026-11-01)

A second Task parity swarm (`swr_k_cae9e9d75c363be3cad358a2e583c575c04e3734`)
was created 113 seconds after ours. Per
`docs/coordination/task-parity-2026-11-01/CROSS-SWARM-ARBITRATION.md`, this
earlier swarm F is the authoritative sole writer of `lib.rs` and
`process-inspector-tabs.tsx` (and arbitrates `src/app.tsx`). Later-swarm D owns
`process-eco-qos-fields.tsx`; F removed a premature two-line
`ProcessEfficiencyModeFields` import/mount there because it invoked unregistered
commands and duplicated the composite authority, and sent a cross-swarm
ownership/interface request. Later-swarm C's alternative composite in
`process_eco_qos.rs` is preserved but **not wired**. Later-swarm E's Run Task
work is additive and requires a separate `run_new_task_ex` review before
`app.tsx` integration. No shared file was mass-replaced.

## 10. FINAL integration verification (2026-11-01)

**Files F owns and final SHA-256:**

- `src-tauri/src/lib.rs` — `C788F653E573ADCA686CD145CED00A590320408164A17EBD4185F88D7BE842CC`
- `src/components/process-inspector-tabs.tsx` — `56C48A05CA9F9E73508D51EA332BDC9C421FCDBF7860CC2B5F4D72ACE0AA0D23`
- Mounted A component `src/components/process-efficiency-mode-fields.tsx` — `E56EBDF03397AE332C6427B9FC56F559266E913133124EDCD1D4989D8AE7F89D`
- A native module `src-tauri/src/process_efficiency_mode.rs` — `CDB4CA869F78E765F2C17563E575AC94DA254427297B9FCD1234B3663AA5EADE`

**Exact final results:**

| Check | Command | Result |
| --- | --- | --- |
| Full Rust lib with A/B/C/D/E | wrapper `test --lib -- --quiet` | **286 passed; 0 failed; 32 ignored** (`f-cargo-full-final-e.log`) |
| A composite harness | wrapper `--test process_efficiency_mode_lane_a` | **16 passed; 0 failed** (`f-cargo-efficiency-mode.log`) |
| B CPU Sets lib filter | wrapper `--lib process_cpu_sets` | **7 passed; 0 failed** (`f-cargo-cpu-sets.log`) |
| B harness | wrapper `--test process_cpu_sets_lane_b` | **15 passed; 0 failed; 1 ignored** (B handoff) |
| C GPU harness | wrapper `--test process_gpu_attribution_lane_c` | **23 passed; 0 failed** (`f-cargo-gpu-attribution.log`) |
| D WCT harness | wrapper `--test process_wait_chain_harness` | **11 passed; 0 failed** (`f-cargo-wait-chain.log`) |
| E dump filtered/full | wrapper `--lib process_dump` / E harness | **20/20** filtered parallel; **22/22** harness (`f-cargo-dump-parallel.log`) |
| Full frontend | `node --test tests/*.test.mjs` | **525 tests; 522 passed; 0 failed; 3 skipped** (`f-node-final.log`) |
| TypeScript | `pnpm exec tsc --noEmit` | exit 0 |
| F guardrail | `node --test tests/process-shared-integration.test.mjs` | 4/4 pass |
| F browser integration | `node scripts/ui-process-integration.mjs` | PASS (explicit reads, one confirmed CPU Set mutation, cancel no-op, WCT read-only, one consented dump, dump cancel no-op, selection reset, 0 errors) |
| Existing browser suites | five `ui-*.mjs` scripts | all exit 0 |
| Fresh native WebView2 UIA | test-owned dev instance | PASS: 429 app nodes, 47 control buttons, 0 provider errors (`f-native-uia-fresh-dev.log`) |
| Fresh native UIA navigation | `-Navigate` on the test-owned instance | PASS: all six workspaces visible, Processes restored, 429 app nodes/47 buttons/0 errors after restore (`f-native-uia-final.log`) |

**E lane (dumps):** integrated. After the packed-4 ABI fix and a test-only
serial lock for the one-at-a-time dump path, filtered parallel is 20/20, the
full parallel lib is 286/0/32, and the harness is 22/22. The real
disposable-child dump is 25,240 bytes, 91 bounded chunks, MDMP, owner-only ACL,
no `.partial`, child reaped. The UI requires an explicit review plus an
acknowledgement checkbox and invokes only `create_process_dump` with
`{pid, creationTicks, consent:true}`; no destination is accepted from the
frontend. Residuals documented by E/D: same-user junction TOCTOU, process-local
lock permits two Task instances, signature validation is not a deep stream
parser.

**No-regression invariants:** one Processes workspace; no Details route/tab;
no second process roster; no new continuous sampler; every mounted invoke is
declared and registered once; every `set_process_*` mutation requires exact
creation FILETIME and an expected prior state; only test-owned disposable child
processes were mutated (PowerShell `Start-Sleep` / ping / mutex children), all
reaped; the user's Taskmgr and existing Task were never stopped.

## 11. Independent later-swarm F QA (read-only)

Later-swarm F accepted this swarm's single-writer role and ran its own battery on
the current tree:

- `node scripts/task-parity-swarm-20261101-f-contract.mjs` -> PASS; 18 Rust
  fields / schema v3 agree with the TS decoder; 8 mutation-drift tests pass.
- `node scripts/task-parity-swarm-20261101-f-command-coverage.mjs` -> PASS;
  54 mounted invokes, 165 reachable modules, **61 declared / 61 registered**;
  only INFO is the inert unmounted dump control.
- `node --test tests/task-parity-swarm-20261101-f-invariants.test.mjs
  tests/task-parity-swarm-20261101-f-protocol.test.mjs` -> **13/13 pass**.
- `node --test tests/*.test.mjs` -> **525 tests, 522 pass, 0 fail, 3 skipped**.
- `pnpm exec tsc --noEmit` -> exit 0.
- Native-truth probe -> `ok true`, child reaped, identityLost false, PDH
  warnings 0; kernel vs PDH Time 29.51% vs 28.35% (1.16 pp), process-time 5/5
  matched. Its own single-sample StrictMode defect was disclosed and fixed.

This independent QA does **not** certify Windows Task Manager GUI equality,
installed/signed packaging, or IFEO recovery; those remain RED.

## 12. Release-measurement isolation incident (2026-11-01 ~14:42 local)

Lane A's single isolation preflight launched the **2026-10-31 release binary**
`src-tauri/target/x86_64-pc-windows-msvc/release/task.exe`
(SHA-256 `3AA9E31B90090F79D80703C4096B017EABAAD19DBD57F2D8D8BA4A9A0F01475E`,
10,639,872 B, predates today's source integration). WebView2 was redirected to a
temp `--user-data-dir`, but Tauri `app_local_data_dir()` still used the real
profile `C:\Users\slooshied\AppData\Local\dev.thelabcorner.task`.

Observed side effects (not repaired):
- `flight-recorder.sqlite-wal` (0 B) and `-shm` (32,768 B) disappeared.
- `process-icons-v1` mtime changed 14:42:31; two JSON cache files changed.
- `flight-recorder.sqlite` size/mtime unchanged (53,215,232 B / 2026-10-15
  10:09:01); after SHA-256
  `BB1B0006649DE36E05CC0AD788CA6460D0576E35F09DD9A2F5DA2F0DEC7D787E`; no
  before-hash exists, so byte identity is **not proven**.
- WAL/SHM were not restored or recreated; no Task process remains; the temp
  WebView2 profile was removed by lane A.
- No CPU/private-memory/minimized/restored samples were collected. This is not
  a footprint result and `task.exe` alone is not whole-app footprint.

**Decision:** do not launch the release binary against the real profile again.
For release footprint acceptance, require either (a) a provably isolated
Windows user/VM with its own app-data root, or (b) an approved test-only
app-data-root injection in source (F/owner change, not done), or (c) a
user-started Task read-only measurement with exact PID+FILETIME and no window
mutation. The immediate safe route is (c); installed/signed acceptance still
requires an isolated environment. Full evidence:
`docs/coordination/task-parity-20261101/lane-A-minimized-release-measurement.md`.

The obsolete `tests/process-efficiency-mode-ui.test.mjs` is absent. Correct
invariant: exactly one `ProcessEfficiencyModeFields` mount at
`process-inspector-tabs.tsx:191`, zero in `process-eco-qos-fields.tsx`, and the
snapshot API `get_process_efficiency_mode`/`set_process_efficiency_mode_exact`.
Lane A's `tests/process-efficiency-mode-lane-a.test.mjs` is 3/3.

## 13. Run New Task integration (reserved task swt_e6724b11bffeNJoOGYK38U8toQ)

Integrated exactly the authorized shared mounts, preserving every existing
capability and the legacy command.

**Source changes**
- `src-tauri/src/lib.rs` (SHA-256
  `317AFA3526DD7FF8D677DE645C5E8F4B1C6F51AA9024128ADE01E5063DA3BD61`):
  added `run_new_task_ex(request: task_launch::LaunchRequest)` after the
  unchanged legacy `run_new_task`, and registered `run_new_task_ex` immediately
  after `run_new_task`. No existing A–E command was removed or reordered.
- `src/app.tsx` (SHA-256
  `60E59B29F98B17B15C29CDCF3ADE8C89471FA2C94F41BE7C397395D5E9867A72`):
  imported `RunTaskDialog`; removed the old run-task state/ref/focus/`runTask`
  function; replaced the inline legacy dialog with one `<RunTaskDialog>`; kept
  `runOpen` and the post-launch refresh via `onStarted`; removed the now-unused
  `launching` Escape guard/dependency. Legacy `run_new_task` remains registered
  for older bundles; there is exactly one dialog mount.

**Verification**
- `cargo test --lib task_launch` -> **8 passed, 0 failed**; includes a real
  disposable PowerShell child in an explicit working directory, missing/exited
  negative, and a test-only assertion that invalid/non-elevated paths never
  reach `runas`.
- Full native lib -> **286 passed, 0 failed, 32 ignored**.
- Full Node -> **532 tests, 529 passed, 0 failed, 3 skipped**.
- `pnpm exec tsc --noEmit` -> exit 0.
- `node --test tests/run-new-task.test.mjs` -> 5/5.
- `node scripts/ui-run-task-dialog.mjs` -> PASS (mocked invoke, no UAC/runas,
  Cancel/Escape zero launches, inert/focus/declined-UAC).
- `node scripts/ui-run-task.mjs` -> PASS (app-level dialog, `run_new_task_ex`,
  legacyCommandCalls 0, simulated elevation only).
- F command coverage -> **54 mounted invokes / 169 reachable / 63 declared /
  63 registered**; F guardrail 4/4; one `RunTaskDialog` mount only.

**Safety gate (explicit):** no Task native debug/release exe was launched for
UIA, footprint, or smoke; no real-profile WebView2 was touched; no UAC/runas was
executed; no Taskmgr/user process was mutated; no IFEO/registry change. Native
installed/UIA acceptance remains **RED** until a verified app-data-root override
or separate Windows user/VM is available. The real app-data profile remains
untouched by this integration.

**Deferred:** the unified 14-file performance patch and archive-lifecycle patch
are not applied; keeper/panel remain supervisor-owned; B has an independent
read-only review request for the disk unit fix.

## 14. Archive-lifecycle patch v2 — queued, v1 superseded

The archive lifecycle lane superseded v1. Do **not** apply both.

- Artifact: `task-archive-lifecycle-lane-20261101/docs/task-archive-lifecycle-integration-v2.patch.gz`
- Gzip 3,961 B; decompressed 15,035 B; SHA-256
  `DB25091DD901FDC247058D4D1708815D7C7CFE43CFB38A9C249FF4EF7C0FBDD9`.
- Read-only `git apply --check` passes **only atop the unified staging checkout**
  (`task-perf-integration-staging-20261101`), not canonical main; it changes only
  `src-tauri/src/flight_archive.rs` (+245/−22).
- Reported isolated Rust lib: **245 passed, 0 failed, 34 ignored**. Adds a
  read-only persisted-enabled lookup at startup without eager schema migration/
  write connection, byte-identical disabled legacy file, opt-in legacy file and
  uncheckpointed-WAL compatibility tests.
- Canonical `flight_archive.rs` remains unmodified (SHA-256
  `39C2BA0D0366E3DC5603F8CD15F4B2067488BD387F9BF3529F8AA4736D1E894E`).
- Known limits carried honestly: enable-transition frames before active flag are
  not counted as dropped; disable intent is persisted before the final drain, so
  a crash may lose an in-flight unflushed tail; SQLite busy contention; the
  final-toggle test is not a last-racing-order proof; rare double-fault residue.
  No arbitrary-crash zero-data-loss claim.
- Merge gate: coordinate the archive owner and reconcile unified staging first;
  preserve the already-fixed CPU Utility/per-core enrichment in current main.
  Not applied by F.
- **Additional v2 caveat (read-only QA, SQLite 3.53.4):** a read-only WAL reader
  may create a new `-shm` sidecar in a writable directory; the main DB bytes
  stay unchanged and the WAL is preserved. This is documented in archive-lane
  commit `a3e393c`; the v2 source patch/hash is unchanged. Treat it as an
  operational side effect, not a zero-footprint claim.

**Current main reverified read-only (same revision):**
- `run_new_task_ex` present at `lib.rs` L553/L813; disk keeper imports
  `appendPhysicalDiskActiveHistory` and label is "Active time".
- `appendMonotonic` count **0** and `TASKPZ1` count **0** — the unified
  performance fastpath and archive codec are still **not** in main.
- Hashes: `lib.rs` `317AFA35…3BD61`, `app.tsx` `60E59B29…67A72`,
  keeper `8E1980FC…EAA31`, disk-active-history `1B53A041…2E07`,
  monitor-graph `916B8A8C…14C24`, flight_archive `39C2BA0D…E894E`.
- No Task.exe running; IFEO not touched. Do not replace keeper with the old
  unified code; preserve `disk-active-history` and main’s CPU enrichment.

**Later-F independent archive v2 review and RunTask QA (read-only):**
- v2 identity confirmed: decompressed 15,035 B SHA-256
  `DB25091D…0FBDD9`; base blob matches staging, post-image matches lane, main
  still refuses it. Focused `flight_archive` **14 passed / 0 failed / 3 ignored**;
  full lib **245 passed / 0 failed / 34 ignored**.
- `-shm` probe (Node SQLite 3.53.4, synthetic temp dirs): normal writer case
  creates no new SHM and changes no DB bytes; WAL-present/SHM-missing read
  **creates a transient `-shm`**, DB bytes unchanged, WAL preserved; no-WAL
  creates nothing. No corruption or user-row change. If the profile dir is not
  writable, the read-only open fails closed to disabled.
- Remaining caveats: enable-window drops uncounted; disable-intent persisted
  before drain (no zero-loss claim); busy-timeout contention; final-toggle test
  is not last-racing proof; rare double-fault residue. Items 1/3/4 are follow-up,
  not lifecycle blockers.
- RunTask QA confirmed: `run_new_task_ex` declared+registered, one
  `RunTaskDialog` mount, coverage 54 mounted / 169 reachable / 63 declared /
  63 registered, F gate 13/13, full Node 532/529/0/3, `ui-run-task.mjs` PASS,
  legacy command unused, no UAC/runas.

## 15. Browser-suite correction and disk-unit residuals (read-only)

**Current RED, not a disk regression:** `node scripts/ui-performance-cache.mjs`
fails at line 90 because `src/components/performance-chart.tsx:518` now renders
`<h3>{props.label}</h3>`, while the 2026-10-13 script queries
`.performance-graph h2` at lines 90, 121, 169, 200, 244, 273. Reproduced:
timeout waiting for `.performance-graph h2` / "Network throughput", exit 1.
The chart/workspace were edited at 14:57:25; the script is stale. Owner decision:
update the six locators to `h3` or restore `h2` if the heading hierarchy is
intended to be top-level. Do not change app behavior only to satisfy a stale
locator, and do not claim "all browser suites pass" while this is red.

**Disk unit provenance — PASS with residuals:**
- Keeper appends active % only; absent active % is NaN, measured 0 stays 0;
  read/write remain separate series; panel says "Active time"; the chart is
  always percent with a percent tooltip/axis.
- P2 (owner patch): `performance-workspace.tsx:102` still computes
  `(read ?? 0) + (write ?? 0)` and prints `rate(throughput)` in the
  "Active time unavailable" detail. One missing direction is shown as a
  measured combined total. Require both directions or label it "partial
  throughput (one direction)."
- P3: `diskTimePercent` still has zero `src/**` references and is untyped in
  `use-physical-disks.ts`; if surfaced, label it queue-derived "% Disk Time",
  never Active time.

**Coverage gap:** no browser test selects a disk and asserts unit/label/gap.
After the h3 locator fix, add an assertion that selecting the disk shows
"Physical disk active time", the current value ends in `%`, and a null-active
generation produces a visible NaN gap (not 0 or B/s). No source edit by F;
release/WebView2/Taskmgr parity remains RED.

## 16. Footprint measurement status — no result

The approved passive route (`scripts/sample-task-minimized-passive.ps1`) ran
until 2026-11-01T21:10:42Z and **timed out after 20 minutes without a Task
window**; no sampling occurred. Artifact
`artifacts/lane-A-task-minimized-passive-20261101.json` records
`completed:false`, reason "No single user-started Task window appeared before
timeout", timeoutMinutes 20. No Task process exists now; the real app-data
mtimes are unchanged from the earlier 14:42:31 preflight write; this passive
attempt launched nothing and wrote no app data.

Isolation inventory: Windows Sandbox absent/disabled, no Hyper-V VMs,
vmrun/VBoxManage absent; a QEMU binary exists at `W:\ToolchainBin` but no
approved Windows guest image/WebView2 runtime. No test-only app-data-root
injection exists or was attempted.

**No footprint number is recorded or claimed.** The passive sampler remains
ready for a user-started Task: leave it visible for ~10 s, then minimized for
~10 s. Release/native installed acceptance still requires an isolated Windows
user/VM or an approved app-data-root override; beta remains RED.

## 17. Proposed native-test app-data isolation — gate (not applied)

Peer QA flagged an upcoming A-owned `src-tauri/src/a_native_test_isolation.rs`
plus `src-tauri/src/bin/a-native-isolation-check.rs` and one lib.rs hunk
replacing the archive-path block. F has not applied or approved it; required
conditions:

1. `TASK_NATIVE_TEST_APP_DATA_ROOT` honored only under `cfg!(debug_assertions)`
   or an explicit cargo feature — never a normal release build.
2. Canonicalize both paths before the ancestor/descendant check and compare by
   components, not string prefix; `..`, 8.3 short names and junctions must not
   escape.
3. The resolver must not create anything and must fail closed.
4. Scope is only `flight-recorder.sqlite`. WebView2 user-data remains
   `%LOCALAPPDATA%\<identifier>\EBWebView` plus localStorage/window-state, so an
   "isolated" native launch may only claim "archive DB redirected", never
   "no app-data read/write".
5. Packaging: a new `src-tauri/src/bin/a-native-isolation-check.rs` is built by
   release; the NSIS payload verifier accepts only approved executables. Gate it
   with a cargo feature/`required-features` or name it explicitly for packaging
   approval.

No source change was made. The console remains: `ui-performance-cache.mjs` red
on stale `h2` locators (chart now `h3`); workspace P2 mixed one-direction
throughput residual and P3 untyped `diskTimePercent` remain open; CPU-Utility
hydration reconciliation still blocks the staging merge.

**Update — lib.rs isolation hunk CANCELLED.** A pivoted to a distinct Tauri
identifier build (`dev.thelabcorner.task.isolatedtest`) with its own config and
`CARGO_TARGET_DIR`; no lib.rs edit is coming. This is stronger because Tauri
2.12.3 forces WebView2 `data_directory` to `app_local_data_dir()` when unset, so
the identifier change moves WebView2 profile/localStorage/window-state and the
archive DB together. Claim limits that must still be stated:
- `process_dump.rs:105` writes `%LOCALAPPDATA%\Task\ProcessDumps`;
  `sigcheck_provider.rs:16/55` touch LOCALAPPDATA/USERPROFILE. These are not
  isolated by the identifier; claim only "Tauri-managed paths isolated" with
  those exclusions.
- `tauri.conf.json` runs `pnpm build` and points `frontendDist` at `../dist`;
  an isolated `--no-bundle` build can overwrite the shared `dist/` tree. Require
  a separate `frontendDist` and disabled/redirected beforeBuildCommand (or an
  isolated checkout) before any build.
- No unapproved `src-tauri/src/bin` binary in a release payload.

**Isolated-identifier build proposal (A, not approved):**
`docs/coordination/task-parity-20261101/tauri.isolatedtest.conf.json` proposes
identifier `dev.thelabcorner.task.isolatedtest`, `frontendDist` at
`W:/Dev/Task-IsolatedTest/dist`, `bundle.active=false`, and
`CARGO_TARGET_DIR=W:\Dev\Task-IsolatedTest\target`; no source edit, no new bin.
Technically plausible for Tauri-managed paths (archive, process-icons,
window-state, WebView2), with documented exclusions for `process_dump.rs`
`%LOCALAPPDATA%\Task\ProcessDumps`, `sigcheck_provider.rs`
LOCALAPPDATA/USERPROFILE, and Startup `%APPDATA%` paths that will not be
exercised. F does **not** self-approve a native launch: explicit
supervisor/human approval is required, plus verification that `TAURI_CONFIG`
actually embeds the identifier/absolute frontendDist, that shared `dist` and
`src-tauri/target` are hash-unchanged, and that only the isolated test-owned PID
is launched/stopped. Until then, no build/launch and no native UIA/footprint
claim.












