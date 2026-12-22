# Engine lifecycle seam — bounded ownership prototype (Task lane)

Status: **prototype only, not wired into the application.** Owner lane:
`engine-lifecycle`. Exclusive write paths for this deliverable:
`task/src-tauri/src/vectoripc_engine_lifecycle.rs`,
`task/src-tauri/src/vectoripc_engine_lifecycle/**` (unused),
`task/docs/coordination/vectoripc/engine-lifecycle*` (this file).
Task authority: swarm task `swt_b_fc416962…` (lease generation 1).
Consumes as governing inputs: `architecture.md` (freeze contract,
esp. §5 H5/H6 normative, §7.6 gated follow-on, §8 ownership),
`task-audit.md` (collector/recorder/activity ownership), canonical
VectorIPC `docs/ARCHITECTURE.md` §6 + `vipc.h` lifecycle notes.
No production file outside the exclusive paths was edited; `lib.rs`
deliberately does **not** declare this module.

## 1. Current Task behavior this seam must not disturb (source-backed)

- Setup constructs optional collectors first, then the primary monitor:
  hardware/Nvidia/WDDM/disk/network monitors started at
  `src-tauri/src/lib.rs:781-797`, `Monitor::start_with_recorder(...)`
  at `lib.rs:801`, `SystemMemoryMonitor` at `:804`. Agent access is
  `AgentAccess::default()` at `:806` — disabled by default, no listener
  at startup.
- One authoritative sampler exists today: `task-process-sampler`
  thread publishes immutable `Arc<Snapshot>`s; `task-optional-history`
  consumes the *same* snapshots over a bounded single-slot nonblocking
  channel (`sync_channel(1)`, drop-counted) — no second enumeration
  (`src-tauri/src/monitor.rs:600-654`). Recorder is
  `PcodecRecorder` (separate DB path; legacy sqlite intentionally not
  opened, `lib.rs:798-800` comment).
- Cadence is governed by `runtime_activity` (`runtime_activity.rs`):
  minimized alone does **not** reduce sampling; reduced cadence
  (900 ms → 8 s) requires minimized **and** efficiency mode; restore
  wakes immediately; optional subsystems get bounded restore lag only
  after a dormant minimized interval. Frames carry `reducedCadence`.
- Three generations exist and must never be conflated: engine
  incarnation, `Snapshot.sequence` poll cursors (`v1:{sequence}:…`,
  stale ⇒ `STALE_CURSOR`), and the per-process recorder epoch string.

## 2. Seam design (`vectoripc_engine_lifecycle.rs`)

Transport-agnostic ownership state machine (std-only, no Tauri, no
VectorIPC link, no OS resources). A future adapter injects hooks; the
machine decides when they may run.

**Lifecycle axis** — `Idle → Starting → Ready → Draining → Stopping →
Stopped`, plus poisoned `Failed`:

- `start()`: legal from `Idle|Stopped` only; finite timeouts
  (1 ms..24 h) validated **before any hook runs**; generation
  increments only after `spawn`+`listen` succeed. No auto-start, no
  daemon: nothing exists until an owner calls `start()`.
- `begin_operation()` returns an RAII `OperationGuard` (droppable from
  any thread); `begin_accept/end_accept` model the single-acceptor
  slot. `end_accept` is the finite-poll shutdown boundary (H6: 250 ms).
- `request_stop()`: closes the listener immediately, defers the
  destroy hook until accepts + operations + collector lease drain.
  Idempotent in `Draining`. Destroy-hook failure propagates as
  `HookFailed` (state `Failed`), never overwritten by `Ok`.
- `destroy()`: refused with `BusyInflight` (state unchanged, hook
  never runs) while anything is in flight — destroying under
  in-flight work is the race `vipc.h` forbids. Legal from
  `Idle/Stopped` (no-op), drained `Ready/Draining/Failed`.
- `fail()`: poisons the incarnation; restart requires stop/destroy
  reset. Drain relies on host finite deadlines (documented H6
  obligation); stop latency = accept poll + host operation deadlines.
- Generation-tagged `Handle{instance_id, generation}`: stale handles
  are rejected (`StaleGeneration`). `check_current_for_dispatch()`
  is the architecture §5 recheck primitive: the adapter must recheck
  immediately before dispatch and again before any UI emit.
  A generation is an incarnation tag, **not** a credential; the
  per-request payload token remains the only product authority and
  stays in the application layer (never in an endpoint or handle).

**UI-presence axis (orthogonal)** — `Visible | Minimized | Closed`
never changes lifecycle state. Closed UI ≠ intentional shutdown
(engine stays `Ready` until explicit stop). Cadence mirrors
`runtime_activity`: reduced only when `Minimized && efficiency`;
restore returns to foreground immediately. `Closed` is sticky against
ordinary setters; explicit `reopen_ui()` models genuine window
recreation in the same incarnation.

**Recorder** — `recorder_opt_in` defaults `false`;
`recorder_permitted()` = opt-in ∧ (`Ready|Draining`) (frames already
produced may finish during drain; permission ends at `Stopped`).
Visibility changes cadence, never opt-in. No daemon persistence:
stopping the engine stops recording regardless of UI presence.

**Single collector lease** — `acquire_collector/release_collector`:
exactly one holder per incarnation; second acquire ⇒ `BusyInflight`;
the lease counts as in-flight work for destroy/drain. This encodes
the existing single-sampler + single-slot history shape as a
transport-neutral rule; optional subsystems consume the authoritative
collector's output and may not spawn parallel samplers.

**Threading contract** — public methods serialize on an internal
mutex (control thread may stop while workers hold guards; the
concurrent test proves drain completion). Hooks run under the lock:
they must be cheap, non-blocking, and must not call engine mutators.
`next_instance_id` (atomic counter) is prototype-only identity.

## 3. Normative adapter obligations (not implemented here)

Per architecture §5 (H5/H6 normative final) + security-review: a
production adapter above this seam must additionally provide —
none of which this prototype implies or replaces:

- Channel bounding: max 4 engaged, no accept beyond bound, zero
  queue; pending first-frame 3000 ms; frame assembly 3000 ms from
  first byte; engaged idle 30000 ms in 250 ms slices; workers ≤ 4,
  one in-flight REQUEST per channel.
- Auth counters (corrected per `architecture/flood-counter-amendment`,
  governing over the normative-final flood parenthetical): two
  independent counters per channel — (a) **strike**: consecutive
  `NOT_AUTHORIZED`, resets on first successful auth, 3rd failure is
  flushed parseably (`NOT_AUTHORIZED`+`FLAG_ERROR`) then the channel
  closes; (b) **flood**: independent sliding-60 s timestamp count of
  `NOT_AUTHORIZED` outcomes, success does **not** clear timestamps
  (entries expire individually after 60 s), the ≥5th outcome within
  the window ⇒ silent close on that failure (no RESPONSE). All other
  normative-final numbers unchanged.
- Oversize: request close-at-first after `INVALID_FRAME`+`FLAG_ERROR`
  (when correlation parsed); response oversize never emitted
  (>131072 ⇒ close + telemetry). Product caps 12288/131072 kept;
  never allocate from an untrusted header.
- Deadlines: accept poll 250 ms, operation 3000 ms, client total
  6000 ms; listener gone ≤300 ms after disable; idle disable
  ≤600 ms; busy worst ≤3500 ms; destroy only after accept returns
  and in-flight work drained/deadline-expired.
- Recorder pairing: bounded recorder shutdown at exit (Task
  PcodecRecorder path); recorder consumption never past drain.
- Generation recheck before dispatch **and** before UI emit; stale
  suppresses both. The engine `Handle` generation is a **second**
  incarnation tag, distinct from the AgentAccess session generation:
  an adapter must check the engine generation before dispatch and
  the session generation inside dispatch, with the pre-emit recheck
  remaining seam-internal (`execute_authorized` live check) — the
  engine check cannot be invoked from inside the dispatcher, and
  the generations must never be conflated. Agent UI ack (`openView`/`focusProcess`) still
  needs a live renderer — the data engine stays a read-only
  projection and this seam never confirms UI actions.

## 4. Validation (exact outcome)

Isolated focused check (no cargo build, no `lib.rs` wiring, orphan
module compiled as its own test crate):

```powershell
rustc --edition 2021 --test task\src-tauri\src\vectoripc_engine_lifecycle.rs -o $env:TEMP\vectoripc_engine_lifecycle_test.exe
# run the produced exe
```

Result 2026-12-13 (this host, rustc 1.100.0): **13 passed; 0 failed**
— happy-path drain, destroy-refused-inflight, finite-accept boundary,
stale-generation rejection + dispatch recheck, invalid-timeout refusal
(no hook ran), Failed-requires-reset, spawn/listen hook failure,
destroy-hook failure propagation, minimized-alone cadence (900 ms) vs
minimized+efficiency (8000 ms) with restore, UI-closed ≠ shutdown +
explicit reopen, recorder opt-in gating, single-collector lease,
concurrent stop-vs-worker drain.

**Not run / not claimed:** cargo/pnpm test suites, Tauri build,
live Task, browser, benchmarks. Wiring this module into `lib.rs`
would be a separate integration decision (integration lane owns
`lib.rs`); the file currently compiles only as the standalone test
crate above. A `-D warnings` production build must additionally
resolve the documented hook-under-lock contract.

## 5. Relation to the earlier C++ reference prototype

A header-only C++17 prototype of the same semantics exists at
`vector-ipc/prototypes/engine-lifecycle/**` (15/15 standalone tests,
security/architecture reviewed). It was produced before this task's
admission, under the earlier shared claim. This task's exclusive
paths are in the Task tree, so the Rust module above is the owned
deliverable; the C++ prototype is retained read-only as reference
semantics and was not edited by this task. No file in either
location is wired into any production build.

## 6. Rollback / promotion gates

Rollback is trivial by construction: the module is unwired, so
removing the file restores the exact current behavior (no config,
data, or default-lifecycle change exists to migrate). Promotion
beyond prototype requires, at minimum: coordinator ratification of
the architecture freeze, an admitted integration assignment owning
`lib.rs` wiring, server-adapter landing against frozen ops
0x100–0x106, parity-fixture evidence before any default switch, and
the security conditions already recorded (explicit production
deadlines, H5 channel policy, bounded recorder shutdown pairing).
Until then: no second sampler, no daemon, no lifecycle change.

## 7. Reseed review (2026-12-13) vs native listener disable/reenable

Seed ingestion confirmed this session: coordinator reseed doc read in
full; Phase-2 `architecture.md` (465 lines) re-read; `acceptance.md`
sixth amendment (B1–B8, N1–N6 in §4; verdict **NOT CERTIFIED**);
`security-review.md` §§5–6 (A4 generation binding, regression gates);
Task `STYLE_GUIDE.md`; `vector-ipc/AGENTS.md`; exact current source
`agent_bridge.rs` (enable/disable `:267-328`, mirror `:398-404`,
dispatch seam `:417-427`, adapter slot bind/stop `:438-501`, pre-emit
rechecks `:611-614`/`:638-641`), `vectoripc_server_adapter.rs`
(start `:66-93`, listener/channel loops `:104-313`), `lib.rs:180-205`
feature-gated opt-in bind. Current source treated as authoritative
over stale status text. This review ran with **no active task run**
(reseed steering is not execution); edits are confined to this
lane's owned prototype paths.

Findings against the prototype model:

1. **Revoke-before-teardown (aligned).** Disable stores
   `live_generation = 0` (`SeqCst`, `agent_bridge.rs:272`) *before*
   dropping the session (`:273`), so lock-free probes fail closed
   before joins. The new `GenerationMirror::revoke()` models exactly
   this ordering; dispatch snapshots are generation-filtered under
   the state lock (`:420`).
2. **Enable publication (aligned, no window found).** Generation is
   allocated (`:309`) and the mirror published (`:319`) before the
   session is inserted (`:320`), all under the state lock, so neither
   `dispatch_payload` nor `current_generation()` (both lock-taking)
   can observe mirror-live without a session. Adapter bind re-probes
   liveness at start (`vectoripc_server_adapter.rs:67`), rejecting a
   stale captured generation.
3. **Wrap sentinel (divergence, flagged).** Production allocation is
   `fetch_add(1).wrapping_add(1)` (`agent_bridge.rs:309`): after
   `u64::MAX` allocations it would yield the reserved sentinel 0,
   which `is_generation_live` then rejects forever (practically
   unreachable; ~2^64 enables). The prototype `GenerationMirror`
   allocates with a zero-skip loop instead. Disposition belongs to
   integration/security (B2-adjacent); production file is not this
   lane's to change. Counterexample test seeds the counter at
   `u64::MAX - 1` and proves allocation never returns 0.
4. **Pre-emit recheck (present in production).** Both UI paths create
   the pending entry under the UI lock, then check the atomic mirror
   and clear pending *before* `dispatch_navigation`
   (`agent_bridge.rs:610-614`, `:637-641`): stale ⇒ no emit, no
   confirm. Observed ordering (pending transiently created, cleared
   under the same lock hold) is acceptable; not modified here.
5. **Joins outside locks (production pattern; prototype divergence
   documented, not copied).** Adapter stop takes the slot, drops the
   lock, then joins (`agent_bridge.rs:496-500`; stale-replace same
   at `:454-458`); `AdapterSession::shutdown` sets stop (`Release`)
   and joins the listener (`vectoripc_server_adapter.rs:85-93`);
   listener joins workers after accept returns (`:140-143`). This
   prototype instead invokes hooks under its mutex (documented
   contract). Promotion must keep production joins outside locks —
   the seam's drain accounting complements thread joins, it does
   not replace them.
6. **Capacity/counters in production adapter (verified).** No accept
   beyond `MAX_CHANNELS = 4`, zero queue
   (`vectoripc_server_adapter.rs:117-120`); dual auth counters
   implemented as amended — strike flushes the 3rd parseably then
   closes after send (`:309-311`), flood silently breaks before
   send at window ≥5 (`:284-286`); generation rechecked before
   dispatch (`:257`) and before response send (`:293`).

Counterexamples added to the prototype test suite (now **19 tests**):
mirror wrap-never-zero; mirror disable-revoke + zero-never-live;
disable/reenable with old handle rejected by *every* operation and
restart refused mid-drain; two-factor drain (accept **and** operation
must both finish); generation-0 handle never current; collector
lease cannot survive restart (double-release refused).

Ownership: the seam still spawns no thread, worker, or listener —
production remains the single in-process sampler, and no background
engine worker exists or is proposed until separately ratified.
These tests close no B-gate: B1 ratification, B2 measured H5/H6
disable latency, and N1–N6 corrections remain with their owners.
Full production acceptance remains **NOT CERTIFIED**.

Concrete next action for this lane: none until a separately ratified
admission; the wrap-sentinel disposition (finding 3) is handed to
integration/security via shared `engine-lifecycle/reseed-review`.

## 8. Wave-2 reseed review: listener-health terminal state (2026-12-13)

Ingestion confirmed this session: wave-2 reseed + wave-1 reseed read
in full; Phase-3 `architecture.md` §12 (686 lines) read; acceptance
eighth amendment (fixture 47+1, verdict **NO-RELEASE / NOT
CERTIFIED**, B1–B8 open); `security-review.md` §§5–6; `STYLE_GUIDE.md`;
`vector-ipc/AGENTS.md`; current adapter source (narrow
`PeerClosed`/`Phase::Accept` recovery at
`vectoripc_server_adapter.rs:137-148`, silent breaks at `:133`/`:148`
still present). No active task run on this Session (steering ≠
execution). At review time `vectoripc_listener_health.rs` does not
yet exist (grep: 0 matches under `src-tauri/src`) — this is a design
review of the coordinator's intended contract (wave-2 reseed §27),
not of landed code. Coordinator-owned files were not edited.

Review of the proposed terminal-health contract against the three
generations:

- **Health is a subordinate projection, not an incarnation.** A
  listener-health snapshot describes one *listener* lifetime bound to
  an AgentAccess session generation. It must never be conflated with
  `Snapshot.sequence` (sampler poll cursors), the recorder epoch
  (`PcodecRecorder`, separate `recorder_health()` at `lib.rs:344`),
  or this prototype's engine `Handle` generation. If a health
  snapshot carries a generation field, it should name the
  AgentAccess session generation it serves — never snapshot sequence
  or recorder epoch (aliasing either would fabricate continuity).
- **Terminal ≠ stopped silently.** Current adapter breaks the accept
  loop on worker-spawn failure (`:133`) and any non-timeout,
  non-recoverable accept error (`:148`) with no app-visible state —
  the C4/N4 silent-death defect. The health contract must surface
  these as a typed, immutable terminal cause (closed enum, canonical
  codes/phases only; no credentials, payloads, or command lines).
  Only `Transport(PeerClosed, Phase::Accept)` is recoverable
  (canonical listener already reset; narrow retry at `:137-147`);
  everything else is terminal, including `BUSY` (6).
- **Terminal ≠ auto-restart.** Health going terminal must not bump
  any generation or revive a worker; recovery is explicit
  disable→enable under a new session generation (endpoint fence
  applies). A health snapshot for generation *N* must remain
  distinguishable after *N+1* binds — generation-tagged, never
  silently overwritten without the tag changing.
- **Snapshot consistency (lock-free).** Finite saturating counters
  (accepted/recovered/failed/errors) with documented coherence:
  per-field atomic reads may skew across fields unless the design
  publishes an immutable snapshot (e.g. atomic swap on transitions,
  allocation only off the hot path) or documents acceptable skew.
  No allocations, locks, or joins in the native hot path; readers
  (integration `AgentConnection` visibility, N3) are read-only.
- **Ownership.** Health is owned by the listener thread's lifecycle,
  not by the sampler or recorder. The engine seam spawns no worker
  and proposes no production health implementation; this prototype
  models only the *incarna­tion-side* obligation — terminal failure
  is a visible `Failed` state, never a silent `Stopped`.

Edge tests added under owned paths (suite now **24 tests**):
terminal failure is visible `Failed` (not `Stopped`, generation
unchanged, restart refused, drain in `Failed` does not auto-stop);
terminal survives UI close/reopen (presence orthogonal); accept
poll timeouts/recoverable cycles never fail the engine; double
terminal refused and collector lease blocks destroy even in
`Failed`; terminal→`request_stop` drains via operations. Validation:
`rustc 1.100 --edition 2021 --test` standalone → **24 passed, 0
failed, exit 0**. This closes no B-gate (B4/health surfacing remains
coordinator/integration-owned; fixture applies a synthetic
dispatcher). Re-review recommended once
`vectoripc_listener_health.rs` lands.

Addendum (post-§8 above, `architecture.md` §12.6 D16 published after
this review began): D16 ratifies the shape reviewed here — snapshot
states `NotStarted/Binding/Listening/Stopping/Stopped/FailedTerminal`,
typed terminal reasons, finite counters (accepted / recovered /
failed_accepts / spawn_failures / admission_refusals /
protocol_closes), no new op, no auth granted, display-only via
`AgentConnection`. Two D16 specifics this lane endorses explicitly:
(1) `accept_sequence` as the liveness proof (bound endpoint ≠ loop
progress; saturation = exactly 1 kernel-pending instance) — a
listener-local monotonic counter, kept distinct from
`Snapshot.sequence` by name and by owner; (2) `FailedTerminal` as a
state distinct from `Stopped`, matching the prototype rule that
terminal failure is visible `Failed`, never silent `Stopped`.
No change to the edge tests above results from D16.

## 9. Post-landing re-review of listener health (2026-12-13, continued)

Scope: coordinator's landed `src-tauri/src/vectoripc_server_adapter/health.rs`
(330 lines) + call sites in `vectoripc_server_adapter.rs`, reviewed
read-only against §8 above and architecture §12.6–§12.9 (D16–D19).
No coordinator/integration files edited; no active task run claimed.

Verified conforming:

- **Three generations intact.** `ListenerHealthSnapshot` carries no
  snapshot-sequence or recorder-epoch field; incarnation identity is
  carried by the `AdapterSession`/`ListenerHealth` object itself
  (one per bound session), while `accept_sequence` is a
  listener-local progress counter — saturating (never wraps, unlike
  a generation which must never be reused). Distinct by type, name,
  and owner, as §8 required.
- **Sticky first-terminal-wins, single-publisher by construction.**
  `fail()` (`health.rs:174-190`) publishes reason/status fields
  (Relaxed) before the phase (Release); `snapshot()` loads phase
  first (Acquire, `:125-128`), so terminal fields are visible with
  the terminal phase. `begin_stop()` CASes only `Listening→Stopping`
  and can never overwrite `Failed` (`:151-160`); `stopped()` refuses
  after `Failed`/`Stopped` (`:162-172`). Publisher audit: listener
  thread (spawn `:252`, accept `:277`, worker-panic reap
  `:188/:202`, panic catch `:92`), plus shutdown-thread
  `fail(ListenerPanic)` (`:117`) which runs only after `join`
  returns `Err` — i.e. after the listener thread has exited — so no
  concurrent publisher race exists in current call sites. `fail()`'s
  check-then-store remains safe only under that single-publisher
  invariant; any future second publisher must re-prove it.
- **`RequestedStop` ≠ `GenerationRevoked`** (`health.rs:34-35`),
  and invalid/future phase bytes decode as `Failed` (fail-closed,
  `:25`). Requested shutdown publishes a distinct non-failure
  terminal state (tested in-module `:280-292`).
- **`accept_sequence` progress proof implemented** (`acceptor_pass`
  per loop pass `:224`, saturating `try_update` `:195-201`;
  snapshot field `:66`). D18's "Listening = bound-and-not-known-dead"
  limitation is thereby closed *in the contract*; the remaining
  architecture question is B4/ratification bookkeeping, not code.
  Note: a wedged loop that stops calling `acceptor_pass` is now
  distinguishable from idle by two-sample comparison, exactly as
  the field doc states (`health.rs:64-65`).
- **Redaction/finiteness.** Snapshot contains only phase, typed
  reason, native status/phase/platform codes, and counters; the
  in-module test asserts no token/payload/secret in `Debug`
  (`:311-329`). Diagnostic counters other than `accept_sequence`/
  `capacity_saturated_polls` use wrapping `fetch_add` — acceptable
  for diagnostics (documented non-transactional sampling,
  `:4-7`), never fed back into auth or admission decisions.

Residuals (owning lanes, not this prototype):

- Frontend consumption still absent (0 `vectoripcActive`/health
  matches under `task/src` at check time): backend `current()` is
  redacted/correct, but the operator UI cannot yet display listener
  death (integration/UI wiring, task-audit §15.3).
- `capacity_saturated_polls` counts loop iterations, not distinct
  refused clients (documented `:67`) — consumers must not present
  it as a refusal census.

Prototype suite unchanged and re-verified this session:
`rustc --edition 2021 --test` standalone → **24 passed, 0 failed**.
Re-review verdict: landed health semantics conform to the §8 model;
no engine-lifecycle changes required. Engine lane remains gated —
no worker, daemon, or promotion implied or requested.

## 10. Wave-3 review: terminal publication race, liveness, stop/join

Ingestion confirmed this session: wave-3 reseed + wave-2 reseed +
wave-1 master reseed read in full; `architecture.md` §12.10 (D18
closure at native-observer level); acceptance post-tenth D18
amendment (fixture 62/0/1, still **NO-RELEASE / NOT CERTIFIED**);
security-review §§5–6; current `health.rs` (330 lines, pre-CAS) and
adapter `shutdown`/listener call sites. No active task run
(steering ≠ execution). Coordinator-owned health/adapter/fixture
files were **not edited**; this section is review only, plus tests
in this lane's owned prototype.

Terminal-publication race (current code, verified): `fail()`
(`health.rs:174-190`) and `stopped()` (`:162-172`) each load the
phase, write reason/native fields (Relaxed), then store the terminal
phase (Release) — no compare-and-swap claim. `begin_stop()` (`:151-160`)
*is* a CAS (`Listening→Stopping`) and cannot overwrite `Failed`.
Publisher audit against current call sites: the listener thread
publishes loop failures (`vectoripc_server_adapter.rs:252`/`:277`),
reaps worker panics in-loop (`:188`/`:202`), catches its own panic
(`:92`), and publishes normal terminal state after `join_all`
(`:291-294`); the shutdown thread publishes only `begin_stop()`
(concurrent, CAS-safe) and `fail(ListenerPanic)`/`stopped()` *after*
join returns (`:117`/`:127`) — join establishes happens-before, so
today the race is **latent, not live**: it needs a second concurrent
publisher (e.g. a future worker-side `fail()` or a pre-join
`stopped()`) to interleave reason stores and potentially regress
`Failed→Stopped`, misreporting a dead listener as a clean stop.
Wave-3 §4's coordinator CAS-claim lane is therefore the right
hardening. Invariants that claim must preserve (review position):

1. Exactly one winner claims the terminal transition (CAS on
   phase); losers publish no reason/status fields.
2. Phase must fail-closed while the claim is in flight — never
   regress to `Listening`; the existing invalid-byte→`Failed`
   decoding (`health.rs:25`) can serve as a claiming sentinel, or a
   dedicated claiming phase mapping fail-closed equivalent.
3. Winner publishes reason/native fields *before* the Release
   terminal-phase store, preserving Acquire-first snapshot
   coherence (`health.rs:125-128`); `begin_stop()` CAS must lose to
   a claim exactly as it loses to `Failed` today.
4. No generation/sequence semantics change: health remains a
   per-session object; `accept_sequence` stays listener-local
   progress (two-sample comparison), never `Snapshot.sequence`
   (sampler) or recorder epoch. Terminal publication must not bump
   engine/snapshot/recorder generations — only an explicit
   re-enable does, under a new session generation.

Stop/join semantics (unchanged from §9, re-verified): production
joins workers before terminal publication (`join_all` then
`stopped()`, adapter `:291-294`) and joins the listener outside
AgentAccess/adapter locks (`agent_bridge.rs:496-500`); the
prototype's mutex-serialized guard drain complements but never
replaces those joins. D18 native-observer closure (§12.10) stands:
`accept_sequence` implemented and saturating; consumption
(sequence/progressing in operator-visible state, or recorded
limitation supersession) remains integration/coordinator-owned —
a single `Listening` sample is still not progress proof.

Prototype counterexamples added (suite now **26 tests**):
`concurrent_double_fail_exactly_one_wins` (barrier-released dual
`fail()`: exactly one `Ok`, loser `InvalidTransition`, generation
unchanged, destroy hook still deferred) and
`concurrent_stop_vs_fail_single_terminal_destroy` (barrier-released
`request_stop` vs `fail`: either serialization ends `Stopped` with
exactly one destroy-hook run). Validation: full suite **26 passed,
0 failed**; concurrent subset repeated 5× → **3/3 pass each run,
exit 0**. This lane spawns no production worker and closes no
B-gate; B4 terminal-publication hardening remains coordinator-owned.

## 11. Wave-4 H6 reconciliation: revocation / idle / busy budgets

Ingestion confirmed this session: wave-4 reseed read in full (prior
wave-3/wave-2/master already ingested §10); coordinator
`h6_sla.rs` (222 lines) read; current CAS terminal claim in
`health.rs:189-237` and `WorkerPool` (`vectoripc_server_adapter.rs:163-211`)
read; acceptance D18/H6 lines. No active task run (steering ≠
execution); coordinator-owned files untouched; prototype code
unchanged except one added test.

**CAS terminal claim (landed since §10).** `claim_terminal()`
(`health.rs:192-210`) CAS-claims `Listening|Stopping →
PUBLISHING_TERMINAL` (weak CAS loop, AcqRel/Acquire); only the
winner stores reason/native fields (Relaxed) then Release-stores
the final phase (Stopped/Failed, `:212-237`); losers publish
nothing. Snapshots during the claim window map the sentinel to
`Stopping` with terminal metadata masked to `None`/0
(`:131-161` in current numbering) — fail-closed (never presents
`Listening`), coherent (no torn triplet), exactly the §10
invariants. `begin_stop()` remains a single CAS
`Listening→Stopping` that loses to a claim. The §10 latent-race
finding is closed in code by this lane; residual risk is only if
a future publisher bypasses `claim_terminal()`.

**WorkerPool stop/join (no handle-destruction race).** `join_all()`
sets stop first (wakes engaged idle workers out of their 30 s
budget via `live()` rechecks in 250 ms read slices), then joins
every handle; `Drop` calls `join_all()` so panics/unwind cannot
detach native workers (`:197-211`). Channels are owned by their
worker threads (`tracked_channel`, `ActiveChannel` exit accounting)
and destroyed only after those threads return; the listener
`Server` is owned by the listener thread and dropped after
`WorkerPool` joins complete. Reap-time worker panic publishes
`WorkerPanic` through the same CAS claim (`:187-189`, `:201-203`).

**Prototype ↔ production state reconciliation:**

| Prototype `Engine` | Production composite |
|---|---|
| `Idle` | No AgentAccess session (mirror 0, no listener) |
| `Starting` | Enable path: synchronous bind (health constructed `Listening` only post-bind) |
| `Ready` | Health `Listening` + generation live |
| `Draining` | Health `Stopping` (begin_stop CAS) and/or listener exited loop joining workers |
| `Stopping` (internal) | `join_all` in progress — no direct health phase |
| `Stopped` | Health `Stopped` (`RequestedStop` ≠ `GenerationRevoked`) |
| `Failed` | Health `Failed` (typed reason, first-terminal-wins via CAS claim) |

Prototype-only distinctions retained: collector lease (none in
production — single sampler is structural), UI-presence axis,
recorder opt-in gate; production-only pieces have no prototype
counterpart: `accept_sequence` watchdog consumption, per-channel
H5 deadlines/counters, WorkerPool thread ownership.

**H6 budget reconciliation (fixture-measured, synthetic dispatcher):**
revocation ≤300 ms decomposes as O(1) atomic generation revoke
(immediate, mirror store 0 in production / `generation_live` false
in fixture) + ≤250 ms accept-poll remainder + worker exit on
`live()` recheck — measured max 262.55 ms (n=8, 4 engaged).
Idle full disable ≤600 ms = poll remainder + join of idle workers
(250 ms slices) — measured max 260.69 ms (n=8, 4 engaged) and
0.14 ms (n=10, no clients). Busy ≤3500 ms = bounded in-flight
dispatch (fixture-controlled 2700 ms; production bound is the
3000 ms operation deadline) + poll/join remainder — measured
2700.69 ms with stale reply suppressed by the pre-send generation
recheck. These are coordinator-attributed local measurements
(wave-4 reseed §13–19; fixture 70/0/1), **not** production p99:
CPU-saturation, real-dispatcher timing, and 300 s idle remain B4/B6
evidence owed elsewhere. New prototype counterexample
`generation_revocation_is_immediate_while_engine_drains` proves the
prototype-side split: mirror revocation is effective while an
in-flight operation is still counted and destroy remains deferred
until drain — revocation latency is independent of join latency,
which is what lets the ≤300 ms revocation budget hold while full
teardown legitimately takes longer. Suite now **27 tests**,
`rustc --test` standalone → **27 passed, 0 failed, exit 0**.

Frontend health consumption note: minimal consumption has since
landed (`agent-access-panel.tsx` carries
`vectoripcHealth`/`vectoripcTerminalReason`), superseding §9's
"absent" at that check time; sequence/progressing exposure remains
the §12.10 integration item. No B-gate is claimed closed by this
lane; acceptance remains **NOT CERTIFIED**, isolated opt-in only.

## 12. Consumption refresh (post-§11, verified in current source)

§11's statement that sequence/progressing exposure "remains the
§12.10 integration item" is superseded by landed code, verified
read-only this session (`agent_bridge.rs:300-374`): `current()`
snapshots connection fields under the state lock, **releases it**,
then reads health; `vectoripc_active = listening && progressing`
where progressing is a generation-scoped two-sample proof —
`accept_sequence` strictly increasing across samples separated by
>250 ms (`:328-352`), rebased only on progress or generation
change so sub-250 ms polling cannot perpetually reset the window.
Phase/reason strings and `accept_sequence` are exposed redacted on
`AgentConnection` (`:322-324`), and the panel consumes them
(`agent-access-panel.tsx`, minimal landed consumption). The §16.1
join-window case is closed by construction: once the acceptor
exits, `accept_sequence` freezes, the next comparison cannot
advance, and `vectoripc_active` drops even though the phase may
still read `Listening` until terminal republication. No realtime
watchdog timer is implied — two-sample comparison on read only.
Prototype suite re-verified unchanged this session (27 passed).
No code change in this lane; no gate claimed.

## 13. CAS snapshot-masking verification (continuation, read-only)

Verified in current `health.rs` (537 lines): the terminal claim
sentinel `PUBLISHING_TERMINAL = 5` is internal-only; observers map
it to `Stopping` with terminal metadata masked to `None`/0
(`health.rs:14,30,131-161`), so the claim window never presents a
torn reason/native triplet and never regresses to `Listening`.
Terminal fields are loaded only when the raw phase is final
`Stopped|Failed`, after the Acquire phase load that synchronizes
with the winner's Release store; invalid/future phase bytes decode
as `Failed` (fail-closed, `:31`). This satisfies §10 invariants
1–3 as landed; `begin_stop`'s CAS (`:178-187`) loses to a claim
exactly as required (invariant 4). No generation, snapshot-sequence,
or recorder-epoch field exists in the snapshot or is mutated by
publication (invariant 5). Prototype unchanged; suite re-verified
27/27 in §12. No coordinator files edited.
