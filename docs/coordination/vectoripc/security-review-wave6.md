# Wave 6 delta — readiness POC A47 cancellation classification (independent security review)

Status: **read-only review of a detached research experiment. No vendor
change, no Task adoption, no release claim.** Owner lane:
`security-review` (exclusive write `security-review*` only).
Task authority at review time: `task=null` (steering admission is not
execution; no settlement claimed from this turn).

## Scope and evidence actually inspected

- POC source `vector-ipc-readiness-poc/src/platform/win/vipc_win_pipe.c`
  SHA-256 verified this session:
  `A47B7BF1992FD75A4ED134E741A0D876D7E3FF16A4DF08650A1713400BD4C13F`
  (matches coordinator claim exactly; supersedes BF5E7D79…).
- Pinned Task vendor +
  canonical both `D387773A6FF510A866D5D4C3C1C768DE4E7B19B359C67A8D161664AEB4DEF1EE`
  — hash-verified unchanged this session.
- `git diff --stat HEAD` in the POC worktree: production change is
  confined to `src/platform/win/vipc_win_pipe.c` (+142/−14 vs pinned);
  remaining diffs are `CMakeLists.txt` (test registration),
  `benchmarks/readiness_idle_bench.c`, `tests/readiness_stress.c`, plus
  untracked bench/test/doc files. **No header, core-codec, ABI, wire,
  DACL, endpoint or auth changes.**
- Docs read: `READINESS_SLICE_AND_CANCEL_EVIDENCE_2026-12-13.md`,
  `READINESS_EVENT_CONTRACT_DRAFT.md`, coordinator readiness doc;
  test source `tests/readiness_cancel_faults.c` (221 lines, read fully).
- NOT RUN by this lane: CTest/npm suite, the fault-injection binary,
  briefs/benches. Coordinator-reported results (13/13 CTest incl.
  package consumers; 5 fault modes + 100× repeat; 960/960 slice waits;
  raw-cycle ABBA) are **attributed**, not re-claimed. This review is
  source- and test-design-based, which is the correct evidence type for
  classification logic that cannot be triggered by ordinary timing.

## Timeout-vs-peer-close classification at A47 — verdict: CORRECT

`wait_overlapped_first_byte` (A47 lines 1204-1309), deadline-expired leg:

1. `CancelIoEx` failure with `winerr != ERROR_NOT_FOUND` is saved to
   `cancel_error` (1261-1269) — never dropped.
2. The event is settled first (25 ms bounded wait, 1271-1272); only
   after settlement is `GetOverlappedResult` consulted (1282).
3. Precedence is correct and total:
   - settle timeout ⇒ `VIPC_ERR_CANCEL_STUCK / PHASE_CANCEL`, poisoned,
     `read_pending` deliberately left set (quarantine path, 1273-1280);
   - saved `cancel_error` ⇒ `VIPC_ERR_IO / PHASE_CANCEL` with the saved
     native code (1288-1291) — **wins over** any settled classification,
     so a fatal cancel failure can never masquerade as a reusable
     `TIMEOUT` (outer `wait_readable` additionally poisons on any
     non-`OK`/non-`TIMEOUT` status);
   - settled success with `done==0` ⇒ `ERROR_BROKEN_PIPE` mapped under
     `WAIT_READABLE` (1294-1296) — terminal peer-close, not timeout;
   - settled failure with `io_error != ERROR_OPERATION_ABORTED` ⇒
     `map_io_error(io_error, WAIT_READABLE)` (1302-1303): `BROKEN_PIPE`/
     `PIPE_NOT_CONNECTED`/`NO_DATA` → `PEER_CLOSED`,
     `ERROR_ACCESS_DENIED` → `ACCESS_DENIED`, anything else → `IO`,
     all with phase `WAIT_READABLE` and the native platform code
     preserved by `set_error/map_io_error`;
   - only a genuine `ERROR_OPERATION_ABORTED` (or a race-won 1-byte
     completion, preserved into `prefetched_valid` at 1285-1286) yields
     the reusable `VIPC_ERR_TIMEOUT / WAIT_READABLE` (1305-1306).
4. `ERROR_NOT_FOUND` from `CancelIoEx` (already-completed read) leaves
   `cancel_error==0` and is classified by the settled
   `GetOverlappedResult` — exactly the contract-draft matrix row.
5. Non-timeout wait failures (`did_timeout==0`, e.g. `WAIT_FAILED`)
   fall through to `VIPC_ERR_IO/WAIT_READABLE` with the captured
   `wait_error` (1308) unless a settled terminal error intervenes —
   never a benign timeout.

This closes the pre-A47 flaw the evidence doc describes (late
`BROKEN_PIPE`/`ACCESS_DENIED` settlements being returned as reusable
`TIMEOUT`): at A47 the definitive kernel result wins over the nominal
deadline in every branch, and phases match the draft matrix
(`CANCEL` only for cancel-mechanism failures, `WAIT_READABLE` for
settled I/O outcomes).

## Injected-fault test design — verdict: sound, no production hooks

`tests/readiness_cancel_faults.c` macro-redefines `CancelIoEx` /
`GetOverlappedResult` **only inside the test translation unit** before
including the production C file (:67-71), then `#undef`s them. No hook,
env switch or ABI surface exists in the compiled production transport
(verified: shims are `static` test-TU functions; production diff is
confined to `vipc_win_pipe.c`).

- Modes 1/2 settle the **real** kernel request and lie only about the
  API result (`ACCESS_DENIED` / `NOT_FOUND`) — proving the saved-error
  and recoverable-timeout classifications against genuine completions.
- Modes 4/5 consume the real cancellation and override only the
  completion classification (`BROKEN_PIPE` / `ACCESS_DENIED`) — proving
  late-settlement terminal mapping with phase + platform code asserted.
- Mode 3 withholds cancellation entirely (no real `CancelIoEx` call),
  forcing the stuck/quarantine leg against the real kernel read.
- Every mode asserts exactly one interception on a genuinely pending
  1 ms-timeout read, the expected status, `is_open` termination or
  reuse, and (mode 2) an exact post-timeout frame by memcmp — the
  injection cannot pass vacuously. Fatal modes assert the next wait
  returns `NOT_CONNECTED`, proving no benign-timeout resurrection.
- Limitation (accepted): API-boundary lies cannot prove genuine
  kernel-side `CancelIoEx` failure modes (no known trigger for
  `ERROR_ACCESS_DENIED` on an owned pipe handle outside caller bugs
  already forbidden by the destroy-not-racing contract). The design
  correctly targets the classification logic, which is the part the
  POC owns. The deliberate small-object quarantine in mode 3 is safe
  behavior (leak-over-UAF), bounded to one channel object.

## Perf-evidence hygiene — no claim upgraded

Coordinator numbers are reported with the right caveats and this
review does not upgrade them: raw process CPU cycles are explicitly
not converted to time; the ~11.5 ms mean overshoot on 250 ms slices
(261.7 ms vs 250.2 ms) is disclosed as a cancel+settle tradeoff that
any future Task integration must budget inside H6; the 300 s idle
evidence predates A47 (fastpath unchanged by the classification patch,
but four-channel 300 s cadence on final source remains unmeasured);
no Task-level speedup, B6 parity or release claim is made or endorsed
here. Research-only status is correct.

## Residual note for any future vendor promotion (unchanged from Wave 4)

`finish_pending_io` (receive/send deadline leg, A47 :621-641 region —
byte-identical to pinned `D387773A…`) still returns nominal `TIMEOUT`
after an unexpected `CancelIoEx` failure once settled, albeit on a
poisoned channel that safe wrappers never reuse. If the readiness
prefetch is ever promoted into a pinned vendor, adopt this A47
wait-path classification **and** consider the same saved-error
treatment there for classification accuracy. Until then the pinned
vendor is untouched and Task's current wrappers (destroy-on-any-receive-
error, never-reuse) keep the residual inert.

## Gate verdict

**A47 delta: security PASS as a research experiment.** Cancellation
settlement ordering, saved-error precedence, late-terminal
classification, phase accuracy and quarantine behavior are all
source-correct; fault-injection coverage is real-kernel-backed and
non-vacuous. This pass certifies nothing about Task integration:
vendor adoption still requires the canonical commit/version decision,
contract-draft ratification, Stage-B re-pin with hash verification,
and the B4/B6/B8 evidence chain. **NO RELEASE / NOT CERTIFIED stands.**

## 8. Addendum — `finish_pending_io` residual fix (source review, tests deferred)

Current POC source at addendum time:
`A43F311A4B57A11AAF79B515F6BEC075C1858041A7EEE8E9C19A6EFAE196DE6D`
(supersedes A47B7BF1…; pinned Task vendor still
`D387773A…DEF1EE`, hash-verified unchanged). Coordinator states full
compile/regression is deliberately deferred until the running 300 s
four-channel idle timing finishes — **no test pass is claimed here**;
this section is source inspection only.

`finish_pending_io` deadline leg (A43F lines 622-663) now mirrors the
readiness-path discipline for framed send/receive:

- Non-`ERROR_NOT_FOUND` `CancelIoEx` failure is saved to
  `cancel_error` (622-630); settlement (25 ms) always happens before
  classification; `pending` is cleared only after the event signals.
- On settle, the channel is **always poisoned** (644) regardless of
  final classification — framed timeout is terminal (partial
  header/payload may have crossed the peer boundary), unlike the
  logically non-destructive readiness timeout. No replay/resync path
  exists: wrappers destroy the channel on any such error.
- Precedence: saved `cancel_error` ⇒ `VIPC_ERR_IO/PHASE_CANCEL`
  (645-648) wins; then completed-zero ⇒ `PEER_CLOSED` (read) /
  `IO+ERROR_WRITE_FAULT` (write), exactly matching `io_exact`'s
  normal zero-byte semantics (:771-776) with caller phase preserved;
  then settled non-abort errors via `map_io_error(phase)` (658-659);
  only genuine `ERROR_OPERATION_ABORTED` or a race-won partial
  completion yields `VIPC_ERR_TIMEOUT` — now on an already-poisoned
  channel, so the status can never be mistaken for reusability.
  Partial bytes land in an ignored local count; callers receive no
  payload length on error paths.
- Unsettled ⇒ `VIPC_ERR_CANCEL_STUCK/PHASE_CANCEL` with `read_pending`
  left set for destroy-time quarantine (665-677) — unchanged, no UAF.

Framed-receive fault modes (`tests/readiness_cancel_faults.c:211-274`)
reuse the same TU-local shims against a real pending overlapped
**header** read (1 ms deadline, silent peer): mode 1 (API lies
`ACCESS_DENIED` after real cancel) ⇒ `IO/CANCEL`; mode 2
(`NOT_FOUND` lie) ⇒ `TIMEOUT/READ_HEADER` **with channel poisoned**
— the key framed-vs-readiness distinction; mode 3 (cancel withheld)
⇒ `CANCEL_STUCK/CANCEL`; modes 4/5 (completion overridden) ⇒
`PEER_CLOSED`/`ACCESS_DENIED` under `READ_HEADER`. Each asserts
exactly-one interception, `received_len==0`, `is_open==0` after, and
`NOT_CONNECTED` on the next wait — non-vacuous by construction.
Coverage gap (minor): no framed-**send** fault modes — the
`ERROR_WRITE_FAULT` zero-write branch and send-side cancel precedence
rest on code inspection of the shared `finish_pending_io` only;
recommend send-leg modes before any vendor promotion.

Verdict on the residual fix: **source-correct and complete as a
design**; test execution remains owed (coordinator-deferred). It does
not change the pinned vendor, Task defaults, or any gate: research
only, NO RELEASE / NOT CERTIFIED stands.

## 9. Addendum — Wave 7 listener-accept + framed-send audit (source only)

Current POC source at addendum time:
`0ED3FB02DCE683BF9F645DAC5CA024A20A8AF57EC7A31D2773F8A17048D49727`
(supersedes A43F311A…; pinned Task vendor still `D387773A…DEF1EE`,
hash-verified unchanged). Production diff vs pinned remains confined
to `vipc_win_pipe.c` (+198/−24). **No compilation or test execution by
this lane** (coordinator's 300 s idle measurement in progress; the
three zero-byte cases below are present in source but explicitly not
yet compiled — no pass is claimed for them).

### Listener accept timeout leg (`vipc_server_accept`, :974-1036)

- Non-`ERROR_NOT_FOUND` `CancelIoEx` failure is saved to `cancel_error`
  (:975-985); the accept event is settled (25 ms) before any reset or
  return (:987-996).
- Ownership is sound on every leg: `accept_pending` is cleared only
  after the event signals and `GetOverlappedResult` has been consumed
  (:999), and only then does `reset_listener_instance` close the old
  listen handle and create the fresh instance (:885-893,1003). A
  client that connected exactly at the timeout edge is discarded with
  the old instance (never emitted as a channel; `accepted==NULL`
  asserted by the fault modes) — availability-only, client attach
  retry covers it, and the server adapter's accept loop treats the
  resulting `TIMEOUT` as a plain loop iteration.
- Precedence mirrors the channel legs: reset failure ⇒ poison +
  reset's own error (:1005-1008); saved `cancel_error` ⇒ poison +
  `IO/PHASE_CANCEL` (:1009-1013); settled non-abort error ⇒
  `map_io_error(phase=ACCEPT)` (:1015-1017); genuine abort ⇒ reusable
  `TIMEOUT/ACCEPT` (:1019-1023). Benign and terminal outcomes both
  leave a fresh listener (`listen_pipe != NULL`, not poisoned) except
  the cancel-failure/stuck legs, which poison — fault-mode assertions
  (:412-416) match this exactly.
- Unsettled leg: poison, close listen handle, `CANCEL_STUCK/CANCEL`,
  `accept_busy` cleared but `accept_pending` deliberately left set
  (:1026-1036). `vipc_server_destroy` (:850-883) re-cancels, closes the
  handle, then frees the server only if a zero-wait shows the event
  signaled (kernel finished with the `OVERLAPPED`); otherwise it
  returns without freeing — quarantine-by-leak, no UAF. Destroy racing
  an in-flight accept remains a caller contract violation, safely
  absorbed by the same quarantine.
- The `WAIT_FAILED` leg (:1037-1044) and signaled-but-failed
  `GetOverlappedResult` leg (:950-970) are unchanged canonical paths:
  poison or reset-and-map respectively, `accept_pending` cleared only
  post-signal. No new hazard found.

### Framed-send leg (fault modes in `tests/readiness_cancel_faults.c:303-369`)

- A full 16 MiB payload against a never-reading peer leaves the
  payload `WriteFile` genuinely pending; the wait shim forces the
  deadline only after the exact write event is waited on
  (`g_deadline_hits`, :37-45), so injection is deterministic and
  non-vacuous (exactly-one interception asserted).
- Expected mapping under `WRITE_PAYLOAD`: cancel-lie ⇒ `IO/CANCEL`;
  `NOT_FOUND`-lie ⇒ `TIMEOUT/WRITE_PAYLOAD` with the channel poisoned
  (framed semantics — never reusable); withheld cancel ⇒
  `CANCEL_STUCK/CANCEL`; settled `BROKEN_PIPE` ⇒ `PEER_CLOSED`;
  settled `ACCESS_DENIED` ⇒ `ACCESS_DENIED`; zero-byte completion
  (mode 6) ⇒ `IO` + `ERROR_WRITE_FAULT`, explicitly never
  peer-closed (asserted :353-355). Second send ⇒ `NOT_CONNECTED`:
  ambiguous delivery is never replayed. Payload allocation is freed
  only after settlement (leaked only in the deliberate mode-3
  quarantine leg, where freeing would violate async pointer rules).
- Zero-byte cases (mode 6 across readiness/framed-receive/framed-send)
  are source-present and correctly classified by inspection against
  `finish_pending_io` :649-657 and `io_exact` :771-776, but are
  **not yet compiled** per coordinator — treat as unexecuted design,
  not evidence, until the deferred compile/regression run lands.

### Verdict

Accept/reset/quarantine ownership and error-phase correctness are
source-sound; no overlooked security hazard found in the new legs
(no new endpoint/DACL/auth surface — canonical C internal paths only;
Task's current pinned behaviour is unchanged because the vendor pin
was not touched). This closes the inspection-only gap noted in §8 for
the send leg **as design**, pending the deferred compile + execution.
Research only, NO vendor adoption/release, NOT CERTIFIED stands.

## 10. Execution-status correction — zero-byte cases now executed (attributed)

Correction to §9's "not yet compiled" status: the three
successful-zero-byte completion cases (readiness mode 6, framed-receive
mode 6, framed-send mode 6) have since been **executed** by the
coordinator on the unchanged POC source
(`0ED3FB02…D49727`, hash re-verified by this lane; pinned vendor still
`D387773A…DEF1EE`, also re-verified). Coordinator-reported evidence
(attributed, not rerun by security-review): 23 deterministic injected
cases (readiness 6, framed receive 6, blocked send 6, accept 5) PASS,
100 full repetitions (2300 outcomes) PASS, final `npm test` exit 0
with CTest 13/13 and installed C/C++ package consumers PASS; matched
300 s four-channel cadence 4800/4800 timeouts with 4 exact post-idle
frames (312.547 s wall, 0.04999% one-core CPU, max wait 306.457 ms);
native wake 121/121 (p50 0.021 ms, p95 0.033 ms). Test file hash
`F886A22A…5846B` re-verified by this lane.

This upgrades the zero-byte branches from inspection-only to
executed-as-designed; it does not change the source verdict, widen
scope, or certify anything beyond the native primitive. Research
only — no vendor adoption, no Task B6 parity, no release claim.
**NOT CERTIFIED stands.**
