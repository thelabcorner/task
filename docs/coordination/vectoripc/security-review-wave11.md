# Wave 11 — event-readiness candidate (0.1.4 / ed040a3) cancellation & lifetime audit

Status: **read-only security review of a detached research candidate.
No canonical upstream modification, no Task vendor re-pin, no release
claim.** Owner lane: `security-review` (exclusive write
`security-review*` only). Task `swt_b_286f607ef01f4ecd9b814cc1a5b40cb7eec13b07`.

## Identity (hash-verified this session)

- POC read-only worktree `vector-ipc-readiness-poc` is **clean** at
  detached HEAD `ed040a3863985b13ce25989210472b4cab96bea7`
  ("Prepare 0.1.4 event-driven Windows readiness candidate", parent
  `daf0d4f…). `git status` clean; commit diff vs parent touches
  `CHANGELOG.md`, `CMakeLists.txt` (test/bench targets),
  `docs/` (D24/contract drafts), `include/vectoripc/vipc.h`
  (version macros 0.1.3→0.1.4 + doc comments only — no symbol/enum/
  layout/wire change, verified in diff), `package.json` (version),
  `src/platform/win/vipc_win_pipe.c`, `tests/` + `benchmarks/`.
- Winpipe SHA-256 `0ED3FB02DCE683BF9F645DAC5CA024A20A8AF57EC7A31D2773F8A17048D49727`
  — byte-identical to the Wave 7 source reviewed in
  `security-review-wave6.md` §9 (the commit packages that reviewed
  source). Pinned Task vendor + canonical remain
  `D387773A…DEF1EE`, hash-verified unchanged. No re-pin performed or
  authorized here.

## Findings

### W11-1 (LOW–MEDIUM, latent): stale pipe HANDLE across concurrent poison in the readiness wait

`wait_overlapped_first_byte` receives the pipe `HANDLE` snapshot by the
outer `vipc_channel_wait_readable` loop (exchange-load at :1389-1392)
and uses that captured value for `ReadFile`/`GetOverlappedResult`
across the whole wait (:1268,1285,1328). Within the public contract a
channel permits one reader + one writer concurrently. If the **writer**
thread's send fails in that window, `vipc_channel_send` poisons via
`poison_channel` → `abort_channel_pipe`, which exchanges
`channel->pipe` to NULL, disconnects and **closes the handle**
(:150-165). The blocked reader wakes when the kernel completes the
read on the closed pipe, then calls `GetOverlappedResult` on its
captured numeric handle (:1285/:1328).

- Memory safety: sound. The `OVERLAPPED` and prefetch destination are
  channel-owned heap storage that destroy quarantines while
  busy/pending, so no UAF path was found.
- Classification safety: degraded in a narrow race. If the numeric
  handle value is reused by another thread between close and the
  reader's `GetOverlappedResult`, the call targets a different object:
  the kernel rejects it (our `OVERLAPPED` was never submitted to that
  object), so the result is a terminal mapped error on an
  already-poisoned channel — fail-closed outcome, potentially wrong
  status/phase provenance. A completion being misread as success
  would require the reused object to own the identical `OVERLAPPED`
  submission, which cannot happen (submission was to the original
  pipe object). Impact is therefore bounded to error classification
  in a rare concurrent-poison race, not data exposure or corruption.
- Note the asymmetry: `finish_pending_io` reloads `channel->pipe` at
  each `GetOverlappedResult` (:600,:637), so the framed legs degrade
  to `NULL`-handle failure → mapped terminal — the safer pattern.
- Recommended fix before any upstream promotion (coordinator-owned
  POC file; not applied here): after each wake in
  `wait_overlapped_first_byte`, re-load `channel->pipe` and compare
  to the captured handle (and check `poisoned`) before calling
  `GetOverlappedResult`; on mismatch return terminal
  `NOT_CONNECTED/WAIT_READABLE` without touching the stale handle.
  Optionally have `abort_channel_pipe` `CancelIoEx` the read slot
  before close so the waiter settles against the original object —
  but that changes cross-thread arbitration and needs its own fault
  tests; the revalidation fix is the minimal change.

### W11-2 (LOW, by-design): no cross-thread wake-on-shutdown for long waits

`wait_overlapped_first_byte` blocks solely on the read event for the
caller's remaining timeout (:1283). There is no shutdown event OR-ed
into the wait, and the public destroy contract forbids destroying a
channel with I/O in flight (destroy quarantines instead,
`vipc_channel_destroy` :1201-1210). A long `wait_readable` (callers
may pass up to the 24 h ceiling) therefore cannot be promptly woken
by a peer thread's shutdown — shutdown latency is bounded only by
the caller's slice length. This is contract-consistent (finite
timeouts are the shutdown boundary, and Task's adapter uses 250 ms
slices at `vectoripc_server_adapter.rs:353`, which is why H6 holds),
but the candidate contract draft should state explicitly that
long-wait callers must slice if they need prompt cross-thread
shutdown. No change required for Task's usage pattern.

### Confirmed sound (no defect found)

- **Reader/writer arbitration:** `read_busy` is CAS-held for the
  entire wait including the overlapped prefetch; a concurrent
  `receive` fails `BUSY` immediately, and `io_exact` consumes the
  cached byte exactly once under the receive call's own `read_busy`
  acquisition. `write_busy` is independent, so one send proceeds
  concurrently as contracted. `ZeroMemory` of `read_overlapped` per
  operation (:1264) is safe precisely because of that serialization.
- **Stale event handle:** channel event handles are closed only in
  destroy after busy/pending clear or quarantine return (:1212-1214),
  so a live waiter's event cannot be closed/reused under it within
  contract; the waiter also re-reads `channel->read_event` per wait.
- **Close-before-reply:** graceful `close_channel_pipe` deliberately
  avoids `DisconnectNamedPipe` so already-buffered bytes remain
  readable by the peer (:135-147 comment + code); abortive poison
  disconnects and discards — both canonical semantics, unchanged.
  Task's adapter additionally suppresses replies after generation
  revocation before send, so no Task reply can be stranded by this
  layer's close choice.
- **Memory lifetime:** quarantine-by-leak on unsettled cancellation
  (channel and server objects; pending flags left set, frees only
  after signaled completion) — bounded to one object per stuck
  operation, preferable to UAF. `accept_sequence`-style counters are
  Task-side, not in this C file.
- **H6 fit (4 channels):** coordinator evidence (attributed, not
  rerun here) — 300 s × 4ch × 250 ms slices 4800/4800 timeouts,
  exact post-idle frames; mean slice 261.7 ms vs 250.2 ms baseline
  (cancel+settle overshoot) is absorbed by Task's elapsed-deadline /
  single-Instant accounting (architecture §12.18), listener ≤300 ms
  is an accept property unaffected by wait slices, and no hard
  275 ms slice bound may be quoted (observed max 306.457 ms).
  The candidate's per-slice cost is one overlapped cancel+settle per
  channel per slice — bounded and proportional, no unbounded queue.

## Evidence actually run by this lane

- Git identity: HEAD `ed040a3863985b13ce25989210472b4cab96bea7`, clean
  status, commit diffstat/name list vs parent, header diff inspected
  (doc/version only).
- Hashes: POC winpipe `0ED3FB02…D49727` (exact match to claim),
  pinned vendor + canonical `D387773A…DEF1EE` (unchanged).
- Source reads: `wait_overlapped_first_byte` + outer wait loop,
  `finish_pending_io`, `io_once/io_exact` prefetch consumption,
  channel/server destroy + `channel_has_unsettled_io`, accept
  timeout/reset/quarantine legs, poison/abort helpers; Task adapter
  slice constants for H6 fit.
- NOT RUN by this lane: no builds, no CTest/fixture execution (POC
  tree is coordinator-owned; coordinator's 13/13 + consumer + 100×
  fault-repetition evidence is attributed in §9 of
  `security-review-wave6.md`, not re-claimed here).

## Verdict

**Candidate source is security-sound for research continuation, with
W11-1 (stale-handle revalidation) and W11-2 (documented slicing
obligation) carried as pre-promotion fixes.** No Task vendor re-pin,
no default change, no release: **NOT CERTIFIED stands** (B1/B3/B4/B6/B8
unchanged by this review).
