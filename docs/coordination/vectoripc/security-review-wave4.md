# Wave 4 security delta — native adapter, health, link, fixture (independent review)

Status: **read-only security review, no production edits, no live
credentials read.** Owner lane: `security-review` (exclusive write path
`security-review*` only). Date basis: 2026-12-13 (Wave 4/5 reseeds).
Upgrades no gate by itself: **NO RELEASE / NOT CERTIFIED** stands
(B1 ratification, B3 vendor pin, B4 production parity/watchdog/UI,
B6 adoption measurement, B8 hosted UI all remain open).

Method: full reads of `coordinator-wave4-reseed-20261213.md`,
`coordinator-h6-native-measurements-20261213.md`,
`coordinator-terminal-linearization-20261213.md`,
`coordinator-native-health-contract-20261213.md`,
`coordinator-wave5-r1-and-reply-wake-20261213.md`, architecture §5/§7.1
and acceptance B1–B8 rows; source reads of
`vectoripc_server_adapter.rs`, `vectoripc_server_adapter/health.rs`,
`agent_bridge.rs` (wiring ranges), `lib.rs` set-agent-connection,
`bin/task_vectoripc_fixture.rs`, `vector_ipc_native_link.rs`,
`vector_ipc_client.rs` (worker/execute ranges), `h6_sla.rs`, the parity
harness token handling, and the readiness-POC `vipc_win_pipe.c`
cancellation paths. Hashes/searches in §6. No builds/tests were run by
this lane in this delta; coordinator/acceptance test counts below are
attributed, not re-claimed.

## 1. Readiness POC cancellation fix (BF5E7D79…) — verdict: FIX VALID for the readiness path

Pinned Task vendor copy is **unchanged**: `task/crates/vectoripc-sys/vendor/src/platform/win/vipc_win_pipe.c`
SHA256 `D387773A…DEF1EE` (identical to canonical `vector-ipc/`), verified
by hash this review. The BF5… source lives only in the detached POC
(`vector-ipc-readiness-poc/`); no Task vendor/default/pin change — correct.

In the new `wait_overlapped_first_byte` (POC lines ~1195-1300):

- An unexpected `CancelIoEx` failure (`winerr != ERROR_NOT_FOUND`) is
  saved to `cancel_error` instead of being dropped, the event is then
  settled with the bounded 25 ms `WaitForSingleObject` **before** any
  return, and only then is `VIPC_ERR_IO / VIPC_PHASE_CANCEL` returned
  with the saved code (diff hunks at POC ~1261-1285). The outer
  `vipc_channel_wait_readable` poisons the channel for any
  non-`OK`/non-`TIMEOUT` status (POC :1393-1395), so a poisoned channel
  can no longer masquerade as a non-destructive readiness `TIMEOUT`
  that a caller might retry on the same stream. **The §12.16 finding is
  fixed for this path.**
- No use-after-free introduced: the prefetch destination is the
  channel-owned `prefetched_byte` slot (stable heap object), not a stack
  buffer; `read_busy` is held for the whole wait so no concurrent
  `io_exact` receive can reuse `read_overlapped`/`read_event`
  (single-reader contract preserved); on settle-timeout the code poisons,
  aborts the pipe, and deliberately leaves `read_pending` set, so
  `vipc_channel_destroy`'s unsettled-I/O check quarantines (leaks) the
  tiny channel object instead of freeing kernel-owned `OVERLAPPED`
  storage (POC :1272-1280, destroy :1145-1157). A byte that wins the
  cancellation race is preserved into `prefetched_valid` (consumed
  exactly once by `io_exact`, diff hunk at POC ~724) — never discarded
  or replayed; on the fatal `cancel_error` branch the channel is
  poisoned regardless, so the preserved byte can never be consumed.
- Residual (canonical, not POC-introduced): `finish_pending_io`
  (POC :621-641, identical in pinned vendor) still returns
  `VIPC_ERR_TIMEOUT` when an unexpected `CancelIoEx` failure is followed
  by a successful settle, after setting `poisoned=1`. For
  receive/send deadlines this is the documented canonical semantics
  (timeout is terminal for the channel: wrappers re-poison and
  `vipc_channel_is_open()` reports false; Task wrappers destroy the
  channel on every receive error and never reuse it) — safe in Task
  usage, but error classification is lossy. **Recommendation (future
  vendor update only):** apply the same save-and-return-`IO/PHASE_CANCEL`
  treatment in `finish_pending_io` when/if the readiness prefetch is
  ever promoted into the pinned vendor; do not adopt the prefetch
  without the wait-path fix. The accept-timeout cancel site (POC
  :953-990) is unchanged canonical behavior: settle-or-`CANCEL_STUCK`
  with listener reset, and the Rust adapter only recovers
  `PeerClosed/Phase::Accept` (see §2).

## 2. Native server adapter — verdict: auth/generation/bounds conform; no new privilege

Source: `src-tauri/src/vectoripc_server_adapter.rs` (737 lines,
`83D002C7E368…`).

- **Single auth authority preserved.** Adapter holds no credential
  (hooks = `generation_live` + `dispatch` closures only, :38-45).
  Production hooks come solely from `AgentAccess`
  (`agent_bridge.rs:630-638`): liveness is the atomic mirror, dispatch
  is `dispatch_payload`, which snapshots the session (token stays
  inside `AgentAccess`) under the state lock, filters by generation,
  then runs the unchanged legacy `execute()` (parse → version →
  constant-time token → method → activity) at `agent_bridge.rs:720-742`.
  Per-request token rechecked every frame; rotation/disable invalidates
  the next request even on an established channel; the adapter cannot
  dispatch without it. Public `AdapterSession::start` pins the
  sanctioned `ENDPOINT_TOKEN`; arbitrary endpoints exist only behind
  private `start_at` / `#[cfg(test)] start_for_fixture` (:56-70).
- **Deadlock (coordinator-flagged) — NOT present in current wiring.**
  `generation_live` is lock-free (`live_generation` SeqCst atomic,
  `agent_bridge.rs:555-557,631`) and never takes `state`. `dispatch_payload`
  holds `state` only for the snapshot clone, released before `execute`
  (:571-578). Joins happen outside locks on every path: stop takes the
  session under the adapter lock then joins after release
  (:649-654, called from `lib.rs:228-230` after `change_with_app_mode`
  has already returned and released `state`); stale-start replacement
  drops the slot guard before `shutdown()` (:606-611); bind holds the
  adapter slot across `Server::bind` only while workers use atomic +
  brief state-lock paths, never the adapter slot (:593-619, comment
  verified against hooks). `current()` snapshots under `state`,
  releases, then reads health lock-free (:301-312). `LiveSession` drop
  is a watch-send only — no join under any lock (:685-690).
  Residual note: hooks capture `Arc<AgentAccess>`, forming a reference
  cycle broken only by explicit stop/next-start; disable sets
  `live_generation=0` (SeqCst, :408) so loops exit regardless, and the
  slot is replaced on next start — process-lifetime object, acceptable;
  do not rely on `Arc` drop for adapter cleanup.
- **Generation before dispatch and UI emit — conforming.** Adapter
  `live()` rechecks at loop top, after `wait_readable`, after op parse,
  and immediately before send (:137-139,339,358,430,471);
  `dispatch_payload` re-filters generation (:573); `execute_authorized`
  rechecks the atomic live predicate before `dispatch_navigation` in
  both UI paths and clears pending on stale (`agent_bridge.rs:768-771,
  795-798`). Accepted residual: a revocation landing in the
  microseconds between the adapter's final `live()` (adapter :471) and
  `channel.send` (:488) can still emit that one read-only response —
  bounded by the request deadline, and duplicate execution is
  impossible (single dispatch already completed). Not a blocker.
- **R1 single deadline — conforming:** one `request_deadline` from
  first-byte readiness covers assembly, dispatch, normal send and the
  oversize `INVALID_FRAME` reply (adapter :375-395,483-491); zero
  remaining ⇒ close without emitting a stale/replayed result.
- **Header/op conformance:** non-REQUEST / error-flagged / corr==0 /
  op<0x100 / empty body ⇒ close, no dispatch (:399-407); known-op vs
  method mismatch ⇒ close, no dispatch (:414-418); unknown op rewrites
  to a sentinel method forwarded through the **existing** dispatcher,
  so token/version are still checked first (`NOT_AUTHORIZED` before
  any method oracle) and authenticated unknown ops return
  `UNKNOWN_METHOD` (:419-426). Response `ok`/flag consistency and
  parseability of the dispatch result are verified before send
  (:441-448); response >131072 ⇒ never emitted, close + telemetry
  (:437-440, normative-final disposition).
- **Dual auth counters — conforming to architecture §5 as amended:**
  strike counter (consecutive `NOT_AUTHORIZED`, reset on successful
  auth → defined as any dispatched outcome other than
  NOT_AUTHORIZED/VERSION_MISMATCH/INVALID_REQUEST, marker :465-470)
  closes after the 3rd failure is flushed parseably (:495-497);
  flood window (sliding 60 s timestamps, success does **not** clear)
  silent-closes on the 5th with no response (:451-464). In-crate tests
  pin both (`third_unauthorized_result_is_parseable_before_close`,
  `sliding_auth_window_is_not_cleared_by_success`). VERSION/INVALID
  outcomes neither increment nor reset the strike counter — consistent
  with "reset on first **successful auth**" (a version-mismatch frame
  proves no auth).
- **Bounds:** `MAX_CHANNELS=4` with no accept beyond bound (capacity
  loop sleeps 20 ms, counts `capacity_saturated_polls` — explicitly not
  distinct refused peers, :229-235); pending 3000 ms absolute from
  accept, assembly 3000 ms from first byte, engaged idle 30000 ms —
  all sliced at 250 ms via `wait_readable` (:339-376). WorkerPool RAII
  joins every worker even on listener unwind (:197-211); listener
  `catch_unwind` → sticky `Failed(ListenerPanic)` (:88-93); only
  `Transport(PeerClosed, Phase::Accept)` recovers (canonical listener
  already reset; adapter :258-265), all other accept errors publish
  `AcceptFailure` with native triplet and break (:266-280).
- **Env/D10:** server selection is computed once from the Task-process
  env at the `lib.rs` call site (`server_transport_from_env` :289-291,
  used :204); invalid non-empty ⇒ `ServerTransport::Invalid` ⇒ enable
  returns Err before token mint/bind (:432-434); feature-off +
  `vectoripc` ⇒ Err, never silent legacy bind (:427-429). Renderer and
  MCP-client envs cannot select the server transport (different
  processes; comment :209-213 verified — start gate uses the same
  computed enum, not a re-read).

## 3. Health publication — verdict: coherent, redacted; no false-Listening

Source: `health.rs` (537 lines, `18506884707F…`).

- Winner-only terminal publication is sound: `claim_terminal` CAS
  (AcqRel) Listening/Stopping → `PUBLISHING_TERMINAL=5` (:192-210);
  only the winner stores reason + native triplet (Relaxed) then the
  final phase with Release (:216-218,231-236); `snapshot()` Acquire-loads
  phase first and reads fields only for final states, masking the
  intermediate reservation as `Stopping` + `None`/zeros (:131-161) —
  never a torn triplet, never a falsely healthy `Listening` during
  finalization, sticky first-terminal thereafter (tests :372-499).
- Exposure surface is minimal: snapshot carries only enum phases/
  reasons, three u32 native codes, `accept_sequence`, capacity polls
  and aggregate counters — no token, payload, endpoint, PID, path or
  command line exists in the struct (:64-84, header comment :1-7).
  Production wiring narrows it further: `AgentConnection` exposes only
  phase string, terminal-reason string and `accept_sequence`
  (`agent_bridge.rs:369-385`); native status/phase/platform codes stay
  inside `pub(crate)` snapshots and never reach the renderer or the
  fixture health file. `vectoripc_active` requires Listening **and**
  two-sample `accept_sequence` progress >250 ms apart
  (`agent_bridge.rs:313-352`) — a single Listening snapshot never
  claims active (test-pinned :1466-1478). Residual inference: sequence
  advancement reveals accept-loop activity timing to the local UI/
  harness that already receives health state by design; same-user
  local surface, accepted. `capacity_saturated_polls` counts loop
  passes, not distinct refused peers (documented :73-74) — consumers
  must not present it as an admission-refusal count (B4/D18 residual).
- No operator watchdog is claimed: D18 provides the progress signal;
  two-sample consumption in `current()` is the only consumer wired,
  and there is no automatic failover/disable on stall — correct
  fail-visible behavior, not a watchdog (gate stays open per acceptance).

## 4. Client link + client module (v3, unwired) — verdict: conforms as amended

- `vector_ipc_native_link.rs` (186 lines, `B0A635523264…`): endpoint
  re-validated via SDK `Endpoint::new` before connect (:26); timeouts
  bounded `1..=TIMEOUT_MAX_MS`, zero refused (:82-91); receive copies
  into the caller-owned fixed product buffer and reports the **copied**
  length, never a header-claimed allocation (:57-74); close drops the
  channel only on the worker between jobs (:76-79). No SQOS/DACL
  claims of its own — canonical SDK connect owns impersonation
  bounding, as documented (:490-493 in client module).
- `vector_ipc_client.rs` current (2071 lines, `2A14D401891E…`; v2
  closure SHA `28742A2E…` superseded by v3 `8E9C107A…` and later
  wave-3/5 edits — re-verify hash at wiring): my G1–G6 v2 confirmations
  were superseded in one respect by `architecture/g1-parse-failure-
  ratification` — poison-on-**any**-parse-failure (flag computed
  pre-parse, poison at :962-976) is stricter and conforms to the frozen
  `FLAG_ERROR ⇔ ok:false` rule (an unparseable payload cannot prove
  equivalence). `INVALID_FRAME` deliver-then-abandon uses the atomic
  `close_requested` flag consumed by the worker before the next job
  (:596-635,797-801) — the depth-1 queue-slot race is structurally
  gone; `BUFFER_TOO_SMALL` destroys the channel (:733-738). Correlation
  allocated after gate acquisition; 30 s library ceiling remains (the
  frozen 6000 ms product pin is an integrator obligation at wiring,
  architecture §7 item 3 — verify `main.rs` wiring uses
  `ClientConfig` timeout = 6 s, not the ceiling).

## 5. Integration fixture credential hygiene — findings (fixture-only, not shipped)

`src/bin/task_vectoripc_fixture.rs` (142 lines, `BBDD72B75B28…`;
Cargo `required-features = ["vectoripc"]`, default-OFF — verified in
`src-tauri/Cargo.toml:69-100`):

- **F1 (LOW residual after deletion fix, fixture-only): token-file
  ACL is inherited, not set.** (Correction, acceptance re-verified:
  the deletion half of the original MEDIUM finding is FIXED.) Token
  write uses `create_new` (fail-closed on stale reuse, :62-70) and
  precedes the ready file (ordering correct), but the fixture sets no
  DACL and documents that the harness MUST use a restricted directory
  (:17-20). The parity harness now deletes the token file at three
  points: pre-arm stale delete (`bench-vectoripc-native-parity.ps1:532`),
  immediately after read-into-memory (:592), and again in
  `Stop-FixtureServer` (:624) — so no post-arm residue persists.
  Residual: during the brief write→read window the file carries only
  the containing directory's inherited ACL, and the harness neither
  creates nor asserts a per-user-restricted working directory (its
  doc at :93 asserts "Fixture owns file ACLs" while the fixture doc
  assigns the duty to the harness — the two docs should agree on the
  owner). Required before shared/CI use: harness creates/asserts a
  per-user-restricted dir for token/ready files, or the fixture sets
  an explicit owner-only ACL at creation. On a single-user dev box
  the inherited `%TEMP%` ACL (owner + SYSTEM/admins) bounds exposure
  to the brief window. This does not affect shipped Task (binary is
  feature-gated, installer allowlist unchanged per fixture header
  :30-32 — packaging gate to re-confirm exclusion, B3).
- **F2 (LOW): ready-file `pipeName` in legacy mode embeds
  `token[..16]`.** Fixture write of `status.pipe_name`
  (:107-108,128-130) puts the 64-bit token prefix in a plaintext JSON
  file under the same inherited ACL. Full token is still required for
  auth and pipe names are enumerable by same-user processes anyway
  (pre-existing legacy design), but the fixture should not widen
  copies: recommend the harness treat ready/legacy-pipe files as
  sensitive with the same deletion/restricted-dir discipline as F1
  residual, or the fixture strip the suffix in the ready JSON.
  VectorIPC mode writes only the
  constant `task.snapshot` — no issue.
- **F3 (LOW): predictable recorder temp path, no cleanup.**
  `fixture_monitor()` creates
  `%TEMP%/task-vectoripc-fixture-recorder-{pid}` (:44-49) with default
  ACLs and no deletion path in the fixture. PID-predictable pre-creation
  by a same-user process could perturb parity measurements (integrity
  of evidence, not a privilege boundary; same-user attacker already
  owns the temp namespace). Harness should use a fresh GUID temp dir
  (as it does for server logs, ps1:545-547 style) and delete it after
  the arm.
- Health file (250 ms rewrite, five fields, no token — :111-126) and
  ready-file-last fail-closed ordering (:25-28,137) are correct.
  Transport selection is argv-only, never env/renderer (:4-6,74-80) —
  exactly the native-owned rule; invalid values error before bind.

## 6. Evidence actually run by this lane

- Hashes (SHA-256 prefixes): agent_bridge `5C4553536EAF`, server
  adapter `83D002C7E368`, health `18506884707F`, fixture bin
  `BBDD72B75B28`, client `2A14D401891E`, native link `B0A635523264`,
  h6_sla `98BA97D90104`, POC BF5… passes `BF5E7D797979…` full-hash
  match to the coordinator claim; pinned vendor + canonical both
  `D387773A…DEF1EE` (unchanged).
- Source diff POC vs pinned vendor inspected (readiness prefetch +
  cancel-error handling are the only deltas in the shown hunks;
  `finish_pending_io` and accept paths unchanged from canonical).
- Searches: token-file creation/deletion in fixture + parity harness;
  `stop/start_vectoripc_adapter` call sites (only `lib.rs` wiring +
  fixture + tests — no other production caller); health exposure
  fields in `AgentConnection`/fixture files.
- NOT RUN by this lane (attributed to coordinator/acceptance runs,
  not re-claimed): native fixture suites (71 PASS at Wave 4 handoff;
  78 PASS after Wave-5 R1 tests per wave5 doc), strict Clippy,
  feature on/off `cargo check`, POC `npm test` CTest 12/12 after the
  BF5 fix, 300 s idle benchmarks. No live Task, no browser, no live
  credentials, no attack tooling.

## 7. Gate verdict

- **Security gate for isolated opt-in: PASS with F1(residual LOW)–F3
  fixture-hygiene findings** (F1 deletion half fixed in harness;
  ACL/dir ownership residual + F2/F3 owed before shared-CI use; not
  blockers for the already-running single-user measurements).
- **No release/default adoption:** B1 coordinator ratification, B3
  Stage-B vendor pin (POC BF5 is explicitly **not** pinned — correct),
  B4 production parity + operator watchdog consumption + resp-oversize
  telemetry surfacing, B6 equal-workload adoption measurement, B8
  hosted UI all remain open. Synthetic-dispatcher H6 evidence (71/78
  native fixture passes) proves adapter mechanics, not B4/B6 closure.
- Next security actions: (1) delta re-check server seam code when it
  lands against §2/§5 of `security-review.md` + this delta; (2) verify
  integrator pins client timeout to 6000 ms and `ENDPOINT_BUSY` mapping
  at `main.rs` wiring; (3) confirm restricted-dir/owner-only ACL for
  token+ready files and recorder cleanup (F1 residual/F3) before CI
  use — post-arm token deletion itself is now verified fixed
  (ps1:592,624); (4) if readiness prefetch is
  ever promoted to vendor, require the BF5 wait-path fix **and**
  review the `finish_pending_io` classification residual (§1).
