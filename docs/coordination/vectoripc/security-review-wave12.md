# Wave 12 — SRW pipe-handle lifetime gate audit (handle-safe POC, read-only)

Status: **independent source-level review. No builds/tests run by this
lane; no coordinator/POC/Task-vendor files modified; no release claim.**
Owner lane: `security-review` (exclusive write `security-review*` only).

> **SCOPE CORRECTION (architecture §12.22.1 discrepancy, verified by
> this lane):** this audit reviewed the **uncommitted** SRW state in
> the `W:/Dev/vectoripc-w11-handle-safe` worktree (HEAD `ed040a3` +
> dirty `vipc_win_pipe.c`/`readiness_cancel_faults.c`, untracked
> `build-wave11/`). The **committed candidate** at `ed040a3` in
> `vector-ipc-readiness-poc` is clean, winpipe `0ED3FB02…D49727`
> (1644 lines), with **zero** SRW/guard matches — the gate audited
> here is **not present in the frozen candidate**. Until the SRW
> state is committed as a new candidate and re-reviewed at that
> hash, Wave-11 W11-1 (stale-handle revalidation) remains the
> governing obligation for the committed candidate and **no B4 SRW
> closure is claimed**. All findings below apply only to the
> handle-safe worktree state identified by hash.

Identity (hash-verified this session):
- `W:/Dev/vectoripc-w11-handle-safe/src/platform/win/vipc_win_pipe.c`
  SHA-256 `05007D5BA7F4D7BFD5DE6BAF1A962394E1E6DB1057A4CEAA3D5049BFA6889A76`
  (1813 lines; matches coordinator's pre-test-edits hash).
- `tests/readiness_cancel_faults.c` SHA-256
  `F886A22A15625B48E153E0E1E3C5929689316D7A7E44E03FBBC3579D6345846B` (755 lines).
- Pinned Task vendor `D387773A…DEF1EE` unchanged. This worktree is a
  detached experiment; nothing here is adopted into Task.

## Gate design as implemented

Per-channel `SRWLOCK pipe_lifetime_lock` (struct :21-24).
`acquire_channel_pipe` (:138-151) takes SHARED, re-reads
`channel->pipe`, and fails (releasing) if null/invalid, expected-handle
mismatch, or poisoned — returning the handle **with the lease held**.
Three guarded wrappers wrap every channel-pipe syscall for exactly one
call each, releasing immediately after return:
`guarded_get_overlapped_result` (:621-638),
`guarded_cancel_io` (:640-656), `guarded_io_start` Read/Write
(:658-682). `PeekNamedPipe` is likewise leased inline (:1566-1576).
Close/abort take EXCLUSIVE around take+Disconnect/Close
(`close_channel_pipe` :171-178, `abort_channel_pipe` :181-191), so a
close can never interleave a syscall that already passed the gate.
The lock is never held across `WaitForSingleObject` (waits at
:698/:742/:1283-equivalents are outside all leases) — H6 shutdown
latency is preserved by construction.

## W12-1 (LOW, contract-dependent): server listen-pipe syscalls are unguarded

Everything in `vipc_server` has no SRW gate:
`ConnectNamedPipe` (:1045), accept-path `GetOverlappedResult`
(:1060,:1100), accept `CancelIoEx` (:1084,:1147), `CloseHandle(
listen_pipe)` in destroy/reset (:971,:997,:1136).
Serialization today is `accept_busy` CAS (single acceptor) plus the
destroy-not-racing-accept contract. Under that contract this is safe:
only the accept thread touches `listen_pipe`, and reset only runs
inside accept after settlement. The residual hazard is the same
class as Wave-11 W11-1 but on the **server** handle: a contract-
violating concurrent `vipc_server_destroy` closes `listen_pipe`
(:967-972) while the accept thread is between wake and its next
`GetOverlappedResult(server->listen_pipe)` — the field is reloaded
per call, so the worst case is a `NULL`/reused-handle query failing
as a mapped terminal error on an already-poisoned server (destroy
sets `poisoned` first, :965; server storage is quarantined while
busy/pending, :983-986). Memory-safe; classification-only impact;
requires a caller contract violation to reach. Recommendation for
promotion: either document destroy-not-race as load-bearing for the
listen handle (already the header contract) or apply the same
expected-handle revalidation in the accept wake paths. Not a blocker
for research continuation.

Safe unguarded callsites (verified, not defects): construction-path
`GetNamedPipeClient/ServerProcessId/SessionId` (:567-575) and error-path
closes (:535,:557,:592,:603) run on an **unpublished** local handle in
the constructing thread; client `CreateFileW` (:1243) handle is local
until `channel_from_pipe` publishes it; `WaitNamedPipeW` (:1288) is
path-based, no handle.

## Verified sound

- **Initialization:** `InitializeSRWLock` at :543 immediately after
  the zeroed `HeapAlloc`, before `channel->pipe` assignment (:544)
  and long before publication (`*out_channel` at :614). No acquire
  can precede initialization; error paths free the unpublished
  channel without touching the lock.
- **Destruction:** `vipc_channel_destroy` poisons first, then the
  exclusive close path; if busy/pending remain set it returns without
  freeing (quarantine-by-leak, :1201-1210 region) — a leaked struct
  keeps the SRWLOCK and OVERLAPPED storage valid indefinitely, so a
  late kernel completion can never write into freed memory. The same
  pattern guards the server object (:983-986).
- **`read_pending` quarantine interplay:** revoked returns in the
  readiness wait deliberately leave `read_pending` set when the event
  has not signaled (:1446 pre-cancel return; :1422 wake return),
  `read_wait_revoked_result` clears it only on a signaled-event
  zero-wait (:1366-1374), and destroy's unsettled check re-waits-0
  and clears only on signal (:170-175). Kernel-owned OVERLAPPED +
  prefetch destination therefore outlive every early return. One
  tidiness note (not a defect): the pre-cancel revoked return at
  :1446 does not attempt `guarded_cancel_io` first — that call would
  refuse on expected/poison grounds anyway, and handle-close by the
  abort path drives the kernel read to completion; quarantine covers
  the storage meanwhile.
- **Writer starvation:** bounded by construction. Shared leases last
  one syscall each (pending I/O initiation returns immediately;
  `GetOverlappedResult(FALSE)` and `PeekNamedPipe` are non-blocking),
  at most one reader + one writer thread per channel can hold them,
  and every exclusive path poisons **before** contending
  (`poison_channel` :195-196; destroy :965) so post-poison shared
  acquisitions fail fast instead of re-arming — the exclusive close
  acquires after at most one in-flight syscall. No livelock path was
  found; no thread upgrades shared→exclusive (leases are released
  before any poison/abort call on every path inspected).
- **Poison-after-successful-call semantics:** fail-closed everywhere
  checked — peek success is discarded if revocation lands before the
  recheck (:1577-1579); a race-won prefetch byte is discarded (never
  marked valid) if revocation lands after `GetOverlappedResult`
  (:1422-1432, :1475-1485); framed partial completions are discarded
  with the poisoned channel and `received_len` stays 0; a successful
  synchronous start followed by poison makes the next guarded call
  fail `NOT_CONNECTED` with nothing replayed. Revoked results map to
  `VIPC_ERR_NOT_CONNECTED` (never a benign timeout) at every guarded
  boundary.
- **Fault-test design (source-inspected):** `run_close_blocked_by_lease`
  proves a writer poison+close cannot complete while a shared lease
  is held and the numeric handle stays intact until release;
  `run_writer_close_during_kernel_result` intercepts the real
  `GetOverlappedResult` *inside* the lease, asserts the handle is
  still valid there, then asserts the writer proceeds immediately
  after release and readiness surfaces terminal `NOT_CONNECTED`
  (`:637-721`); `run_writer_poison_during_read_wait(0/1)` covers
  wake and timeout legs with no-query-after-revoke counter asserts.
  Coordinator-reported execution (100× repetitions, CTest 10/10,
  package consumers) is **attributed, not rerun by this lane**.

## Verdict

The SRW lifetime gate is correctly implemented for channel pipes:
every post-publication pipe syscall is leased, expected-handle +
poison revalidation closes the Wave-11 W11-1 race on the channel
side, initialization/destruction ordering is sound, and quarantine
semantics are preserved. Residuals: W12-1 server listen-handle
(contract-dependent, LOW) and the standing pre-promotion conditions
(upstream commit/version for the candidate, Stage-B re-pin, Task
parity B6). **This delta may proceed as research; the release gate
may NOT be promoted on this evidence — separate Task parity (real
dispatcher, H6 under load, installer/hosted gates) remains required.**
NO RELEASE / NOT CERTIFIED stands. No coordinator files edited.
