# Lane D — bounded native Wait Chain Traversal (WCT)

Status: **implemented and tested** for a selected process; native + UI + integrated lib target green on Windows 11 build 22631 (this host), not Taskmgr pixel/numerical parity.
Owner: TASK-D-WAITCHAIN. Date: 2026-11-01.

## Scope and ownership

New lane-D files only:

- `src-tauri/src/process_wait_chain.rs`
- `src/components/process-wait-chain.tsx`
- `src-tauri/tests/process_wait_chain_harness.rs` (test-only include of the exact module)
- `tests/process-wait-chain.test.mjs`
- this evidence file

No lane-D edit to `src-tauri/src/lib.rs`, `src/components/process-inspector-tabs.tsx`, `Cargo.toml`, any existing Rust/TS source, registry/IFEO, or any user process. F integrated `mod process_wait_chain;`, the command, and the Overview section (read-only for this lane).

## OBSERVED implementation

### API and data

- Windows WCT: `OpenThreadWaitChainSession(WCT_ASYNC_OPEN_FLAG, callback)`, `GetThreadWaitChain(..., WCTP_GETINFO_ALL_FLAGS = 0x7, ...)`, `CloseThreadWaitChainSession`.
- `WCTP_GETINFO_ALL_FLAGS` matches the Microsoft `Using WCT` sample: out-of-process, out-of-process COM, out-of-process critical section. `WCT_MAX_NODE_COUNT` is 16; nodes beyond 16 are reported as truncated, not silently dropped.
- COM helper registration: loads `ole32.dll`, resolves `CoGetCallState`/`CoGetActivationState`, calls `RegisterWaitChainCOMCallback`; the module stays loaded until the session is closed. The official sample treats this as optional COM enrichment; failure is reported (`comCallbackRegistered=false`), not invented.
- No `SuspendThread`, `ResumeThread`, `NtSuspendThread`, `TerminateThread`, or process mutation exists in the lane.
- No global process scan: one on-demand `CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0)` filtered to the exact selected PID. There is no interval, worker thread, or background sampler.

### Identity and reuse guards

- One selected-process handle (`PROCESS_QUERY_LIMITED_INFORMATION`) is pinned across the entire read.
- `GetProcessTimes` creation FILETIME must equal the caller's exact decimal 64-bit `creation_ticks` before enumeration and again after every WCT call. Mismatch -> `Err("Process identity changed ...")`; no snapshot is returned.
- Every enumerated TID is opened with `THREAD_QUERY_LIMITED_INFORMATION` and kept open across its WCT call. This pins the thread object so the TID cannot be recycled to a different thread while WCT resolves it.
- `GetProcessIdOfThread` must equal the selected PID before WCT; failure -> `identityMismatch`, nodes discarded.
- WCT node 0 must be `WctThreadType` with `ThreadObject.ProcessId == pid` and `ThreadObject.ThreadId == tid`; otherwise nodes are discarded as `identityMismatch`.
- `GetExitCodeProcess` is checked after the read; a process that exits during inspection yields `processExited=true` and `partial=true`, never nodes attributed to a new process generation.
- Residual (documented): a same-process thread object replaced with the same TID between enumeration and WCT cannot be distinguished by PID/TID alone. The pinned thread handle makes this a very narrow window; no invented creation time exists for threads in WCT.

### Bounds and stop conditions

- `MAX_THREADS = 64`; a 65th+ matching thread sets `threadsTruncated=true` and `totalThreads` records the real count.
- Per-thread callback wait: `timeout_ms` is server-clamped to `50..=2000` ms, default 250; `Some(0)` is rejected, negative/overflow values never reach the native call.
- `TOTAL_BUDGET_MS = 3000` is checked before every thread and caps the per-thread wait to the remaining budget. Once exhausted, remaining threads are `unavailable` with a truthful "aggregate budget" detail and `partial=true`.
- One process-wide single-flight guard rejects concurrent snapshots with "already in progress" instead of accumulating blocked work. F's command wrapper also uses a one-permit semaphore; a handoff request asks F to switch it to `try_acquire` so a stuck close cannot queue later requests.
- `partial=true` whenever any enumerated thread is not `complete`, enumeration is unavailable, the thread cap truncated the list, or the process exited. `threadsTruncated` is true only when threads were actually omitted.

### WCT cancellation truth

Windows WCT has **no hard cancellation primitive**. The async callback wait is bounded; on timeout the thread is reported `timeout` (no nodes), `CloseThreadWaitChainSession` is called (documented to cancel outstanding async operations after callbacks return), and the snapshot stops. The close can itself wait for the WCT provider; this is documented and not claimed as hard cancellation. The UI renders "Timed out" explicitly.

### Denied / partial / deadlock semantics

- Callback `ERROR_ACCESS_DENIED` -> `denied`, empty node list, detail says access was denied and no wait information is invented; it never becomes "running"/"no wait".
- `ERROR_OBJECT_NOT_FOUND` -> `exited`; `ERROR_NOT_SUPPORTED` -> `unavailable`; `ERROR_MORE_DATA`/`ERROR_TOO_MANY_THREADS` -> `partial` with retained valid nodes and truncation count.
- Node `noAccess`/`pidOnly`/`pidOnlyRpcss`/`unknown`/`error` -> thread `partial` with an explicit detail.
- `IsCycle` is surfaced per thread (`cycle`) and snapshot-wide (`anyDeadlock`). Ordinary blocked waits are `cycle=false`; a real two-mutex cycle is `anyDeadlock=true`. UI labels a cycle "Deadlock cycle" and does not call ordinary blocking a deadlock.

### WaitTime observation (important)

Microsoft documents `WAITCHAIN_NODE_INFO.ThreadObject.WaitTime` only as "The wait time" with no unit. On this Windows 11 host a freshly created blocked child thread reported `WaitTime = 56,851,624`, and two distinct threads in the same snapshot reported the same value. That is not a per-thread elapsed duration. The module therefore exposes **`waitTimeRaw`** (raw DWORD) and the UI does **not** render it as time. Do not relabel it `waitTimeMs`.

## Test evidence (exact commands/outputs)

### 1) Integrated cargo target (OS-mutex wrapper), exit 0

```powershell
powershell.exe -NoProfile -Command "& '.\docs\coordination\task-parity-20261101\task-cargo-exclusive.ps1' -CargoArguments @('test','--manifest-path','src-tauri/Cargo.toml','--test','process_wait_chain_harness','--','--test-threads=1','--nocapture')"
```

Observed: the whole `task` lib compiled with F's `mod process_wait_chain;`, then the final run after the last source change:

```
running 11 tests
test process_wait_chain::native::tests::blocked_child_helper ... ok
... 11 passed ...
test result: ok. 11 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 4.58s
[TaskParity] Cargo exit: 0
```

Earlier in the campaign the same command failed before lane-D tests ran because `src-tauri/src/process_gpu_attribution.rs` (lane C) had E0599/E0308 compile errors; C's module was subsequently unwired by F. That failure was not lane D.

### 2) Real disposable blocked child (positive, ordinary wait)

`lane-D blocked child pid=9988 totalThreads=6 ... (111756,"complete","mutex",false) ...`

```text
mutexChain=Some([
  thread blocked 9988:111756,
  mutex owned "\Sessions\1\BaseNamedObjects\TaskWctLaneD_9988_blocked_100",
  thread blocked 9988:95552
])
```

The chain is a real Windows kernel mutex wait; `cycle=false`. The thread-owner guard was exercised on a real child thread: `GetProcessIdOfThread` matched the child PID and rejected this test process's PID.

### 3) Real disposable two-mutex deadlock child (cycle vs ordinary wait)

`lane-D deadlock child pid=115124 anyDeadlock=true`

Two threads (`105676`, `108712`) each own one named mutex and wait for the other; WCT returned a five-node chain returning to its start for both. This is a detected cycle, distinct from the blocked case above.

### 4) Self read, identity and cleanup

- 6 repeated self snapshots; every call returned the same exact FILETIME; handle count delta bounded at <= 8.
- `inspect(pid, ticks+1)` rejected with "identity changed" before WCT.
- `Some(0)` timeout rejected; `50`/`2000` clamps asserted; node cap/truncation, denied->empty, timed condvar wait, single-flight guard, and root PID/TID mismatch unit-tested.
- Sessions/thread/process handles are RAII-closed on success, denied, timeout, and error paths.

Standalone exact-module harness (also run before F integration):

```powershell
rustc --edition 2024 --test "src-tauri\src\process_wait_chain.rs" -o "src-tauri\target\wct-tests.exe" -L "dependency=src-tauri\target\debug\deps" --extern "serde=<resolved target/debug/deps/libserde-*.rlib>"
.\src-tauri\target\wct-tests.exe --test-threads=1
```

Observed: `11 passed; 0 failed`.

### 5) Lane structural test

```powershell
node --test --test-reporter=spec tests/process-wait-chain.test.mjs
```

Observed: 6 passed, 0 failed. It asserts the WCT lifecycle/Close, bounds and constants, no suspend/global scan, identity guards, denied/partial/timeout/deadlock states, self-contained linkage, and on-demand-only UI with no timer/new tab.

### 6) TypeScript

```powershell
npx tsc --noEmit
```

Observed: exit 0 with F's integrated inspector import/render.

## Limitations and unverified cases

- Real per-thread `ERROR_ACCESS_DENIED` was not inducible on this non-elevated host using same-user disposable children. The denied mapping/empty-node invariant is unit-tested; process-open denial returns an explicit `Err`. No protected/cross-user process was opened.
- A real WCT callback timeout was not forced. The bounded condvar timeout path is unit-tested; the close-cancellation behavior follows the documented contract and may wait for the provider.
- A process exiting mid-inspection was not induced; `processExited` is computed from the pinned handle and covered structurally.
- No SeDebugPrivilege is enabled (deliberate: no privilege escalation). Cross-user/protected results are truthful denial/failure states.
- No Taskmgr pixel or numerical parity comparison was performed. WCT data is dynamic and may be stale; this is stated to the user.
- No user process, Task.exe, or Taskmgr.exe was suspended, terminated, dumped, or inspected in testing; only test-owned disposable child processes were used.

## Handoff contract

- Component: `ProcessWaitChainFields({row}:{row:ProcessRow})`; on-demand button only, no mount invoke, no interval, no new tab.
- Command: `get_process_wait_chain(pid, creation_ticks, timeout_ms?)`; returns `WaitChainSnapshot` (camelCase fields listed in the handoff message). Field is `waitTimeRaw`, not a duration.
- F owns `lib.rs` and `process-inspector-tabs.tsx`. Current integration is correct; one requested one-line hardening is to replace the permit `acquire().await` with `try_acquire()` so a stuck WCT close fails closed rather than queueing.
- No Cargo feature/dependency change is needed: WCT FFI is declared locally against `advapi32`/`kernel32`, with layouts verified against the local `windows-sys` 0.61 WCT bindings.

## Peer review

- E↔D resource-death/protected review: D accepted E's pinned-handle design with conditions (post-write cap is not a hard cap; require MDMP magic and cleanup; reject Task/Taskmgr by image name; directory reparse check; re-check exit after dump).
- C↔D attribution review: D accepted C's PDH attribution contract with conditions (`PdhAddEnglishCounterW`, deterministic busiest-engine tie-break, raw engtype tokens, per-instance status, single-flight 1 s read, no pid_0 projection, no synthesized Total Committed).
