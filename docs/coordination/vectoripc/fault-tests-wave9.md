# VectorIPC fault-tests — Wave 9 dual-variant cancel/settle reconciliation

Status: **isolated fault-evidence lane only.** No candidate or vendor source was
modified, no version/pin decision is made here, and this is not a release or
certification claim. Legacy transport remains the default and the `vectoripc`
feature remains default-OFF.

Owner lane: `fault-tests`. Exclusive writes used for this wave:

- `task/tests/vectoripc-fault-tests/cancel_matrix.c`
- `task/tests/vectoripc-fault-tests/run-fault-matrix.ps1`
- `task/docs/coordination/vectoripc/fault-tests-wave9.md` (this file)

## Purpose

Wave 8 pinned the *canonical* (vendored 0.1.3) transport's held-handle
`CANCEL_STUCK` and late-settlement behaviour (45 injected rounds). Wave 9
reconciles that evidence against the **0.1.4 candidate**, which replaces the
polling readiness wait with a real one-byte overlapped prefetch and therefore
has cancellation paths the pinned transport does not have, and adds the
"truly pending" coverage that only the candidate's wait path can exercise.

## Source identity (verified before compiling)

| Artifact | Identity |
|---|---|
| Candidate worktree | `vector-ipc-readiness-poc`, commit `ed040a3863985b13ce25989210472b4cab96bea7` (`v0.1.3-4-ged040a3`) |
| Candidate `src/platform/win/vipc_win_pipe.c` | `0ED3FB02DCE683BF9F645DAC5CA024A20A8AF57EC7A31D2773F8A17048D49727` |
| Canonical repo | `vector-ipc`, HEAD `daf0d4f955b30fa6786181642caa036e3dc81b7d` |
| Canonical `src/platform/win/vipc_win_pipe.c` | `D387773A6FF510A866D5D4C3C1C768DE4E7B19B359C67A8D161664AEB4DEF1EE` |
| `src/core/vipc_protocol.c` | identical in both: `3760865A5BE6D271ACA2933D7F78432F9EA01A7B4F0950446D9D12EEBF1A98E0` |
| `src/core/vipc_status.c` | identical in both: `7EE81717B8A000E7380A876D06D5E936D44ED1E00CAE7A9AB7FCF8170EEDDC72` |
| `include/vectoripc/vipc_protocol.h` | identical in both: `6830DD55D32EC6F458317286BCCF81FB150088C2D06C28A06756CFD248E8AE04` |
| `include/vectoripc/vipc.hpp` | identical in both: `7647B48E702B7CB0DD52548887F2963E7D353E437D12454C9C9CBC071E9E0582` |
| `include/vectoripc/vipc.h` | code identical except `VIPC_VERSION_PATCH`/`VIPC_VERSION_STRING` `0.1.3`→`0.1.4` (all other lines are comment-only); ABI unchanged |

The runner enforces this: a hash mismatch or any unexpected code change in
`vipc.h` (after normalising the two version macros and dropping full-line
comments) aborts before staging.

## Method

`run-fault-matrix.ps1` copies both transports plus the shared core/headers and
`cancel_matrix.c` into `%TEMP%\vectoripc-fault-wave9`, generates a CMake
project with two targets (`matrix_canonical`, `matrix_candidate`,
`/W4 /WX /sdl /guard:cf`), builds with VS2022 x64, and runs both.

`cancel_matrix.c` compiles the transport under test directly into the test
translation unit with TU-local replacements for `CancelIoEx` and
`GetOverlappedResult` only — no production hooks, no ABI change, no edits to
either source tree. Four injected outcomes:

1. **withheld** — cancellation never issued and reports `ERROR_ACCESS_DENIED`,
   so the 25 ms settle window expires with the request still kernel-owned.
2. **late broken** — cancellation settles the real request, completion reports
   `ERROR_BROKEN_PIPE`.
3. **late access** — cancellation settles the real request, completion reports
   `ERROR_ACCESS_DENIED`.
4. **settled not-found** — the request is really cancelled but the API claims
   `ERROR_NOT_FOUND`.

Held-handle discipline (both variants): the peer channel and its pipe handle
stay open through every assertion; the faulted channel is destroyed only after
all operations on it returned (documented no-concurrent-destroy contract).
Net process-handle delta is measured from before pair creation.

## Observed classification (asserted exactly)

| Injection | canonical receive | candidate receive | candidate wait |
|---|---|---|---|
| withheld | `CANCEL_STUCK` / `PHASE_CANCEL`, closed | `CANCEL_STUCK` / `PHASE_CANCEL`, closed | `CANCEL_STUCK` / `PHASE_CANCEL`, closed (truly pending) |
| late `BROKEN_PIPE` | `TIMEOUT` / `READ_HEADER`, poisoned | `PEER_CLOSED` / `READ_HEADER`, poisoned | `PEER_CLOSED` / `WAIT_READABLE`, poisoned |
| late `ACCESS_DENIED` | `TIMEOUT` / `READ_HEADER`, poisoned | `ACCESS_DENIED` / `READ_HEADER`, poisoned | `ACCESS_DENIED` / `WAIT_READABLE`, poisoned |
| settled `NOT_FOUND` | `TIMEOUT` / `READ_HEADER`, poisoned | `TIMEOUT` / `READ_HEADER`, poisoned | `TIMEOUT` / `WAIT_READABLE`, **channel open** |
| idle wait, no injection | `TIMEOUT`, open (no cancel call at all) | `TIMEOUT`, open | `TIMEOUT`, open |

Candidate-only checks:

- **Truly pending** (3 rounds): with cancellation withheld the wait returns
  `CANCEL_STUCK`/`PHASE_CANCEL` from the quarantine branch that deliberately
  leaves `read_pending` set; destruction is bounded and the process survives.
- **Reusable after settled cancellation** (5 rounds): the reusable `TIMEOUT`
  is only produced after a settle completed with `OPERATION_ABORTED`; the same
  channel then receives an exact frame (`operation 0x150`, correlation
  `0x5151`, payload `reuse!`) byte-for-byte, proving the prefetched/cancelled
  byte is neither lost nor duplicated.
- **Reconnect** (both variants): after a `CANCEL_STUCK` fault destroys a
  channel, the same listener accepts a fresh client and echoes an exact frame.

## Actual results (2026-12-14)

Command:

```
powershell -NoProfile -ExecutionPolicy Bypass -File task\tests\vectoripc-fault-tests\run-fault-matrix.ps1
```

Output (abridged to the run section):

```
variant: canonical-pinned
  receive/withheld: 5 rounds, handle delta 0
  receive/late-broken: 10 rounds, handle delta 0
  receive/late-access: 5 rounds, handle delta 0
  receive/settled-not-found: 5 rounds, handle delta 0
fault matrix [canonical-pinned]: PASS (26 injections)
variant: candidate-0.1.4
  receive/withheld: 5 rounds, handle delta 0
  receive/late-broken: 10 rounds, handle delta 0
  receive/late-access: 5 rounds, handle delta 0
  receive/settled-not-found: 5 rounds, handle delta 0
  wait/late-broken: 10 rounds, handle delta 0
  wait/late-access: 5 rounds, handle delta 0
  wait/withheld-pending: 3 rounds, handle delta 0
  wait/settled-not-found-reusable: 5 rounds, handle delta 0
fault matrix [candidate-0.1.4]: PASS (49 injections)

=== summary ===
matrix_canonical   exit 0
matrix_candidate   exit 0
```

Runner exit code: 0. Total injected rounds: canonical 26, candidate 49
(75 together, exceeding the Wave 8 45-case set and covering both code paths).

Note on handle deltas: the quarantine branch leaves `read_pending` set, but
the channel abort closes the pipe, which lets the kernel settle the pending
read before destruction runs, so the observed net delta is 0. The bound
assertions allow the quarantine leak (≤2 event handles per stuck round) if the
race lands the other way; they are not vacuous zero-check assertions.

## Reconciliation with Wave 8

- Handles/cleanup: canonical results match Wave 8 exactly (same classifications,
  same zero net delta); this wave re-verifies them inside the dual-variant
  harness so both variants run the identical assertion code.
- Newly covered: candidate receive-leg terminal propagation, candidate
  wait-leg terminal propagation, candidate truly-pending quarantine branch, and
  reusable-after-settle frame integrity.
- Divergence recorded for reviewers: the pinned transport reports a bare
  `TIMEOUT` after any settled late completion (safe but classification-lossy);
  the candidate propagates `PEER_CLOSED`/`ACCESS_DENIED` and keeps the
  wait-path `TIMEOUT` reusable. Both are fail-closed for framed assembly.

## Blockers / non-claims

- No upstream canonical commit/version/pin decision is made here; Task vendor
  re-pin remains forbidden until architecture and coordinator ratify.
- The candidate's header change is version-macro + comment only (verified);
  this document does not assert release readiness.
- Not run here: Task fixture suite, pnpm builds, benchmarks, hosted UI CI.
- No third-party targets, no live Task restart, no browser, no privilege
  changes; source trees untouched (read-only copies staged to `%TEMP%`).
