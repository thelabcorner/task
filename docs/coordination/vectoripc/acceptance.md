# Task × VectorIPC — independent acceptance matrix

Status: **independent review, not self-certification. No production edits.**
Owner lane: `acceptance`. Exclusive write path for this document only:
`task/docs/coordination/vectoripc/acceptance.md` (announced in swarm shared
state `acceptance/overlap-check` v3 before writing).
Date basis: swarm session 2026-12-13. Sources cited as `file:line` relative
to `task/` unless the path starts with `vector-ipc/`.
Amendment (same date, post-publication): §0.1/#12/§3 updated for the landed
unwired client module after acceptance spot-verification of security-review
gaps G1–G4. Verdict unchanged.
Second amendment: #18/§0.3/§3/B6 updated for the performance comparative
rerun (synthetic reproducibility reviewed; adoption still DEFERRED).
Verdict unchanged.
Third amendment: §0.2/#9/§3 updated for the published architecture freeze
contract (ratification pending). Verdict unchanged.
Fourth amendment (Phase 2): §0/#4/#9–#16/#19/#20/#23/§3/B1/B3/B4/B7
refreshed against the actual landed tree plus acceptance independent test
reruns. Verdict unchanged: no default promotion.
Fifth amendment (milestone): §0.1/#11/#12/#15/#16/#20/#23/§3/B4 refreshed
for the landed unwired server adapter + native-link factory (acceptance
harness rerun 36/36; claimed external E2E tests are not in this tree).
Verdict unchanged: not production certified, no default migration.
Sixth amendment (feature wiring): §0.1/#11/#12/#15/#16/#20/#23/§3/B4
refreshed for in-crate default-OFF feature wiring (fixture 39+1 rerun,
agent-mcp 27/27, src-tauri check + agent_bridge 19/19; strict clippy
FAILS agent-mcp). Legacy-mode listener-binding concern resolved in
current source; corrections N1–N6 open. Verdict unchanged.
Seventh amendment (reseed+reliability): fixture expanded suite acceptance
rerun 46 pass/1 FAIL (ghost listener death)/1 ignored — NOT GREEN;
abandon-channel race code-verified open (R1), timeout-test determinism
R2; agent-mcp strict clippy now PASS; canonical CTest 10/10 PASS.
Explicit release verdict: **NO-RELEASE / NOT CERTIFIED**.
Eighth amendment (reliability closure): ghost listener-death FIXED
(narrow PeerClosed/Accept recovery) and R1/R2 FIXED (atomic
close_requested; send-entered synchronization) — acceptance fixture rerun
**47 passed/0 failed/1 ignored**, fixture+agent-mcp strict clippy PASS.
F1 exclusive bind + F3 feature-off fail-enable verified in current
source. Release verdict unchanged: **NO-RELEASE / NOT CERTIFIED**
(running-Task parity, ratification, measured H5/H6, packaging/hosted
still owed).
Ninth amendment (Wave2 reseed + health implementation): fixture 59+1 acceptance rerun;
WorkerPool RAII + catch_unwind panic surfacing verified; D18
accept_sequence still owed. Release verdict unchanged: **NO-RELEASE /
NOT CERTIFIED**.
D18 closure update (post-tenth): accept_sequence IMPLEMENTED+verified
(acceptor_pass every loop pass adapter:224 incl. timeouts/capacity;
saturating health.rs:195-201; idle/capacity/freeze tests PASS acceptance
rerun 62/0/1 fixture incl. 3 D18 tests). Release verdict unchanged:
**NO-RELEASE / NOT CERTIFIED** (B4 watchdog/frontend, B6/B8 remain open).
Post-landing update: terminal-publication CAS verified in current
health.rs (claim_terminal CAS Listening|Stopping->PUBLISHING_TERMINAL,
intermediate snapshot Stopping+masked metadata, winner-only Release
publication — §12.11 invariants 1-5 met in code; simultaneous-failure
race test PASS acceptance rerun). Release verdict unchanged:
**NO-RELEASE / NOT CERTIFIED** (B4 watchdog/frontend, B6/B8 remain
open).
**P0 REGRESSION FIXED + re-verified (acceptance-run).** Earlier this
turn `lib.rs:8-13` gated `pub use monitor::Monitor;` (plus
PcodecRecorder/HistorySources) behind the vectoripc feature while 23
unconditional `Monitor` uses remained, breaking the feature-off
(shipping default) build with 18 E0425/E0433. Integration un-gated the
Monitor re-export; current `lib.rs:10` is unconditional. Acceptance
re-ran: feature-OFF `cargo check --locked --offline` **EXIT=0**,
feature-ON **EXIT=0**, default agent_bridge **19/19 PASS**. Regression
closed; matrix rows #20/#23/B7 updated. New `task-vectoripc-fixture`
bin (required-features = vectoripc; real Monitor+AgentAccess both arms,
ready/token/health file contract) is B6 groundwork, not parity
evidence.
Wave4 amendment (H6 SLA lane): 5 H6 native tests independently rerun
PASS at current source (full fixture **71 passed / 0 failed / 1
ignored**; coordinator's earlier 70/1 snapshot predates the 5th
test). Acceptance-measured hard bounds: revoked 4-engaged listener
max **257.79 ms** ≤300; 4-engaged idle max **257.48 ms** ≤600;
no-client max **0.16 ms** ≤600; busy 2700 ms dispatch **2696.12 ms**
≤3500 with no stale reply; partial native frame **2959.84 ms** ≤3500.
Synthetic dispatcher, single host, no CPU saturation — H6 *mechanical*
evidence only. Feature-on/off `cargo check` re-verified EXIT=0 (P0
stays fixed). B4 (H5 flood/backpressure, saturation, frontend health),
B6 parity, B8 hosted UI remain NOT CERTIFIED.
Wave4 corroboration (coordinator report `coordinator-h6-native-
measurements-20261213.md`, corrected reseed): coordinator now records
5/5 H6 tests and **71 PASS/0 FAIL/1 ignored**, matching acceptance's
independent count (earlier 70/4 was a pre-5th-test snapshot; resolved).
Coordinator samples (262.55/260.69/0.14/2700.69/2957.40 ms) and
acceptance rerun samples (257.79/257.48/0.16/2696.12/2959.84 ms) agree
in order and all sit inside the 300/600/3500 ms hard bounds.
`h6_sla.rs` sha256 `98BA97D90104FF308224DD3A37D872FE446097164031A405
B83F84B59ADA7CD6`; fixture strict Clippy `-D warnings` EXIT=0
re-verified by acceptance at the 71-test state. Both parties classify
this as Task-adapter lifecycle mechanics with a synthetic app
dispatcher — not B4 closure, not B6, not B8.
Third corroboration: architecture §12.13 independently reran the
fixture at **71 passed/0 failed/1 ignored** (incl. the 5th raw
partial-header shutdown test) and classified the lane identically
(synthetic dispatcher on real native adapter; NOT production H5/H6
certification, NOT live-Monitor parity, NOT adoption performance; ~37 ms
headroom on the 300 ms ceiling, finite samples; production dispatch
latency under load, CPU p99, 300 s idle, flood rates and UI timing
NOT established). §12.11's "NOT YET LANDED" CAS status line is
historical pre-landing text; governing verdicts are §12.12/§12.13,
and acceptance code-verified the landed CAS directly.
R1 amendment (one-Instant request budget): source-verified single
`request_deadline` spanning assembly + BufferTooSmall INVALID_FRAME +
dispatch + response send (adapter:375,382-395,483-491; zero remaining
closes without a late frame); acceptance rerun r1_deadline **3/3 PASS**
(3200ms dispatch suppressed + responses_sent 0 + fresh channel viable;
1650ms in-window success; 1700ms staged raw frame + 1650ms dispatch
share one 3s deadline) and full fixture **83 passed/0 failed/1 ignored**
(84 total; count grew beyond 71+3 via concurrent health/resilience test
additions); strict Clippy EXIT=0; feature-OFF and feature-ON
`cargo check` PASS. Classification: Task native R1 budget mechanics on a
synthetic read-only dispatcher — NOT B6 parity, NOT production p99.
Client reply-wake probe (`reply_wake_probe.rs`): 48 alternating samples,
mpsc `try_recv`+1 ms sleep vs `tokio::oneshot`; asserts only sample
counts and prints CLIENT_REPLY_WAKE_ONLY distributions (coordinator
reported p50 14.7685 ms polling vs 0.1799 ms oneshot). It is client
scheduling evidence for the client lane's event-driven wake direction
— NOT native transport, NOT throughput, NOT B6 adoption, and no
acceptance gate is derived from it (no threshold asserted). Count
reconciles coordinator's "76 before one new wake probe" with
acceptance's 77 (= 76 + probe).
Wave5 EXPERIMENT record (event-driven native readiness POC — NOT a gate,
NOT B6, NOT release): isolated detached worktree
`vector-ipc-readiness-poc` at HEAD `daf0d4f` with only 3 modified files
(`src/platform/win/vipc_win_pipe.c` +149/−16, `tests/readiness_stress.c`
+131, `benchmarks/readiness_idle_bench.c` 1 line); headers/core/wire
untouched (acceptance diff-verified); sibling baseline worktree hashes
canonical `D387773A…` and Task's pinned vendor is unchanged (sys-build
7/7). Quoted coordinator numbers (NOT rerun by acceptance): matched
121-frame readiness p50 7.992→0.023 ms, p95 14.616→0.032 ms (121/121
each); 300 s idle 5×60 s TIMEOUT PASS, max deadline deviation 13.895 ms,
CPU budget PASS, then 121/121 with p50 0.025/p95 0.048 ms; 192-frame
adversarial (64 pre-send + 38 delayed cancellation, 154 immediate)
exact-order PASS; `npm test` EXIT 0 with CTest 12/12. Acceptance's own
isolated VS2022 build (tests+benchmarks+CPP API, ExternalObject OFF)
registered 10 tests → **10/10 PASS in 19.16 s**. 12-vs-10 RECONCILED:
the two extra CTest entries are `vectoripc_externalobject_smoke` and
`vectoripc_externalobject_sessions`, guarded by
`VIPC_BUILD_EXTERNALOBJECT` — disabled in the acceptance build because
ExternalObject pulls the ESABI FetchContent network dependency and is
explicitly out of Task scope; the Task-relevant non-ExternalObject set is
10/10 green. **PROVENANCE: RESOLVED** — the original anchor
`D8BB0327…9948FE0` was superseded by the post-review cancel-error fix;
both the coordinator handoff and the POC notebook now carry the final
anchor **`BF5E7D797979C266D79D586CEA9F2AB3F39773E16B215F9A72348569B84C1B94`**,
which matches the acceptance-hashed working tree. Fix verified in source:
unexpected `CancelIoEx` error is saved (`:1261-1269`), the native
OVERLAPPED is settled for the 25 ms rule (`:1271-1272`), settle failure
poisons + `CANCEL_STUCK` (`:1273-1281`), and the saved cancel error
returns terminal `VIPC_ERR_IO`/`PHASE_CANCEL` **before** the timeout
branch (`:1288-1291` vs `:1293-1299`) — a poisoned channel can no longer
masquerade as a non-destructive TIMEOUT. Contract delta (architecture
§12.16): timeout non-destructive via prefetch+cancel-settle;
`CANCEL_STUCK` newly reachable from a wait timeout; consumers must check
`is_open`/next status; adoption PIN-INCOMPATIBLE (new canonical
commit+version, PROTOCOL/header revision, Stage B re-pin,
byte-preservation/partial-header/BUSY/destroy-quarantine/idle-CPU
tests). Classification: native wake primitive experiment only — NOT Task
throughput, NOT B6, ≥30% p95 still unevaluable, no speedup claim.
Wave6 RESEARCH record (supersedes the Wave5 BF5 anchor; still NOT a gate):
current POC native source SHA-256
**`A47B7BF1992FD75A4ED134E741A0D876D7E3FF16A4DF08650A1713400BD4C13F`**
(acceptance-hashed; Task pinned vendor `D387773A…DEF1EE` unchanged);
POC diff is 4 files incl. `CMakeLists.txt` (+39) registering the new
`vectoripc_readiness_cancel_faults` suite. Acceptance-run at A47:
non-ExternalObject CTest set **11/11 PASS (18.99 s)** — coordinator's
13/13 adds the two `VIPC_BUILD_EXTERNALOBJECT`-gated tests (ESABI, out of
Task scope), same reconciliation as Wave5. Acceptance independently ran
`ctest -R readiness_cancel_faults --repeat until-fail:100` →
**100/100 PASS (11.22 s)**, covering the five deterministic kernel-result
cases (incl. late `BROKEN_PIPE`/`ACCESS_DENIED` terminal classification,
not reusable TIMEOUT). Attributed, not rerun: 192-frame adversarial (64
pre-send + 38 delayed cancellations); four-channel × 250 ms × 240
slices = **960/960** frames exact per variant; 60 s cadence 960/960 both
variants with mean wait 250.226 ms (baseline) vs **261.697 ms** (variant,
~11.5 ms nominal slice overshoot) and wall 60,047 vs 62,813 ms;
short A/B/B/A raw **CPU cycles** A1 214,433,562 / B1 26,604,102 /
B2 26,400,696 / A2 205,210,614 (medians→means: baseline 209.8 M vs
variant 26.5 M, ratio 7.92) — **raw cycles only, never converted to CPU
time/percent**, both phases within the 2 % budget and coarse counters
quantized. Interpretation: the variant wins decisively on wake latency
and raw cycles but is slightly *slower* on cadence accuracy (mean wait +
11.5 ms, wall +2.8 s over 60 s) — record both directions; no Task
speedup, no B6, no adoption. Per-phase evidence required before any
integration: source SHA per phase, timer-resolution state, cadence
overshoot and wall time, CPU-cycle method, and independent review of the
official review A47 cancellation/peer-terminal semantics. Classification:
native POC RESEARCH ONLY — not Task B6, not B8, no vendor adoption or
release. Security-review Wave6 delta (accepted, separately
hash-verified POC A47 and untouched vendor; `security-review-wave6.md`
sha `5EF4EF360C8A…`) concurs with this classification and adds one
promotion condition: `finish_pending_io` (A47 :621-641 region) still
returns TIMEOUT-after-poison on an unexpected cancel error
(classification-lossy but inert under never-reuse wrappers) — **apply
the A47 cancel treatment there too if the prefetch ever promotes into a
pinned vendor**.
Wave7 RESEARCH record (supersedes A47; NOT a gate): current POC native
SHA-256 **`0ED3FB02DCE683BF9F645DAC5CA024A20A8AF57EC7A31D2773F8A17048D49727`**
(acceptance-hashed); Task pinned vendor `D387773A…DEF1EE` unchanged;
fault suite `tests/readiness_cancel_faults.c` sha
`F886A22A…6345846B` (verified). Acceptance-run at 0ED3: non-EO CTest
**11/11 PASS (18.97 s)** (13/13 adds the 2 ExternalObject-gated tests),
and `ctest -R readiness_cancel_faults --repeat until-fail:100` →
**100/100 runs PASS (16.86 s)** — 23 deterministic genuine-pending Win32
cases (6 readiness + 6 framed receive + 6 blocked send + 5 accept) × 100
repetitions ≈ 2,300 injected outcomes, independently reproduced.
Attributed, not rerun by acceptance: 300 s 4-channel × 1200 × 250 ms =
**4800/4800 timeouts + 4 exact post-idle frames**, wall 312,547 ms,
process CPU 156.25 ms (**0.04999 % of one core**), worst wait
306.457 ms; readiness 121/121 with p50 0.021 / p95 0.033 ms. Security
and vipc-audit independently **source-reviewed** the 0ED3 delta (read-only,
no substantive defects) — review is not test execution. Architecture
§12.19 classifies cadence within H6 (elapsed deadlines + single-Instant
consumption; variant mean 261.697 vs 250.226 ms not a breach) and
ratifies the typed terminal matrix as a **draft** (reusable TIMEOUT only
for ABORTED/race-won byte; framed always-poison; accept reset
precedence). Version chain for any adoption: upstream canonical
commit + PROTOCOL/header revision + version/tag decision (architecture
assigns none) → Stage B re-pin/re-hash/one-links → Task reruns + B6
parity; no silent re-pin. Classification: native POC RESEARCH ONLY —
not Task B6, not B8, no vendor/default/release change.
Wave8 GATE RECONCILIATION (task swt_b_01f553ba…; evidence-only, no
repin): CANDIDATE VERSION — POC `vector-ipc-readiness-poc` declares
**`0.1.4` “Unreleased candidate”** (package.json + CHANGELOG entry with
D24 deadline/cancel-settle contract note); POC native SHA is still
**`0ED3FB02…D49727`** as in Wave7. Task-local pinned crates remain
**0.1.3** (`task/crates/vectoripc`, `task/crates/vectoripc-sys`) and
vendor stays canonical `D387773A…DEF1EE` — **no repin, no leaked POC
source**. Gate status at this snapshot (all evidence paths in this
doc): **B1 OPEN** — no ratification document exists in
`docs/coordination/vectoripc` (architecture assigns no version);
coordinator ratification + final security sign-off outstanding.
**B3 VERIFIER PASS** — acceptance re-ran
`node task/scripts/verify-vectoripc-packaging.mjs` → **30 PASS / 0 FAIL /
0 SKIP, exit 0** (vendor 7/7 digests + 7/7 byte-match canonical,
`links="vectoripc"` unique, OFF tree excludes native stack, ON = exactly
one wrapper + one sys, fixture bin feature-gated, no absolute paths,
release inventory unchanged); open: `/guard:cf` waiver decision and the
fact that no POC source is (correctly) pinned. **B4 PARTIAL** — H6 5/5
(≤300/600/3500 ms), R1 one-Instant 3/3, terminal CAS I1–I5, F1/D10/D18/R3
fixed, frontend health consumption landed; open: H5 accept/backpressure +
auth-flood under real load, measured production-dispatcher parity under
contention, F1-ACL residual. **B6 OPEN** — no production-equivalent
parity artifact exists; the client-wake A/B is mechanics-only;
≥30 % p95 still unevaluable. **B7 PARTIAL** — `pnpm test` 1065/1062/0/3
EXIT 0, `pnpm build` 41 chunks EXIT 0, both `cargo check` modes EXIT 0,
fixture 78/0/1, CTest 10/10; remaining hosted UI, full src-tauri Rust
suite, canonical `npm test`. **B8 OPEN** — `git remote` count 0
(`ui.yml` never executed) and `test:html-ports` is not a workflow step.
Separation held: (a) completed **native research** (POC 0.1.4 unreleased
candidate, 0ED3, security/vipc-audit read-only review); (b) **isolated
product tests** (fixture/agent-mcp/agent_bridge/cargo/CTest/pnpm);
(c) **unexecuted release gates** (B1 ratification, B6 parity, B7
remainder, B8 hosted). Still **NO-RELEASE / NOT CERTIFIED**.
Architecture §12.20 concurs on the candidate: diff vs frozen `daf0d4f`
touches only `win_pipe.c` + docs/version/test-bench targets; header change
is **doc-only ABI-stable** (version macros + wait/accept/destroy comments —
no symbol/enum/layout/wire/DACL change), D24/CHANGELOG/package versions are
coherent **candidate-only** (ABI 1 / VIPC 1.0 / same-minor compat
unchanged), and promotion is approved to **upstream-review only** — no Task
re-pin, default, or release. Acceptance carries the same caveat: the
observed worst slice 306.457 ms on a 250 ms nominal exceeds the
250+25+tick model by ~16 ms scheduling variance, so **no hard 275 ms bound
may be quoted**; H6 holds only via elapsed/single-Instant accounting.
Wave8 binding-delta closure (acceptance-verified): **Delta B** — POC
worktree HEAD is commit **`ed040a3863985b13ce25989210472b4cab96bea7`** on
branch `candidate/vectoripc-0.1.4-event-readiness` (subject “Prepare 0.1.4
event-driven Windows readiness candidate”, `git status --porcelain`
clean); the committed blob for `src/platform/win/vipc_win_pipe.c` at that
commit was extracted byte-safely (`git cat-file blob` → `Get-FileHash`) and
hashes **`0ED3FB02…D49727`**, identical to the worktree file — so
`ed040a38` is a **commit identity**, `0ED3FB02` is the **file identity**,
and both are now explicit in this record (vendor remains
`D387773A…DEF1EE`). **Delta A** — generic-`vectoripc` count is method-
dependent: integration’s Latin1-lowercase non-overlapping advance-by-9 scan
yields **8**, acceptance’s ASCII+regex scan yields **7**, on the same
`task.exe` (`BD1FFB70E806B01A`); acceptance reproduced the 8-count exactly
under the stated method. Classification identical: serde field-name and
D10 fail-closed text only, **zero** `task.snapshot`/`vipc_`/
`vectoripc-sys`/fixture-name strings. NO-RELEASE / NOT CERTIFIED stands.
health.rs (fail/stopped load-check→stores, no CAS claim — §12.11
interleavings concurred); CAS lane not yet landed. accept_sequence
exposed via current() (progressing derived) — frontend consumption
LANDED (panel:18-28,116,148,164-165; supersedes earlier "absent").
Release verdict unchanged: **NO-RELEASE / NOT CERTIFIED**.

## 0. Verdict

**NOT CERTIFIED — feature-gated isolated opt-in landed; release/default blocked (B1–B8).**
The legacy Task baseline (current Tokio named-pipe agent transport, in-process
sampler/recorder, Tauri command surface) is **source-verified PASS** against
its own invariants. The VectorIPC integration itself cannot be certified
because, as of this review:

1. **No integrated VectorIPC path is live in the Task tree (re-verified).**
   Feature wiring has landed behind default-OFF Cargo features (`lib.rs`
   mod gated, env-exact server opt-in; `main.rs` gated mods/client), but
   acceptance confirms no default change: feature-off builds exclude the
   code, legacy mode never binds the endpoint, and actual running-Task
   mode is NOT certified. Fixture E2E uses a synthetic dispatcher
   (#11/#15); ghost/R1/R2 reliability defects reproduced then FIXED
   (latest acceptance rerun 47 pass/1 ignored). Legacy pipe remains the sole default transport.
2. **Consolidated freeze contract published; ratification still pending.**
   `architecture.md` is now 927 lines (§§0–12.8 incl. §7.1 seam, §12.5 F1–F6, §12.6 SDK/D16/D17, §12.8 D18)
   and is the governing record (`:11-13`); the coordinator Phase-2 record
   (`coordinator/phase2-execution-20261213`) §12.6/§12.8 D17 ratifies **isolated opt-in ONLY** (SDK-backed dependency ratified superseding §6 sys-direct; release/default expressly NOT ratified, acceptance NOT CERTIFIED concurred). Production wiring
   beyond isolated fixtures awaits the B1 ratification record + security delta re-check (§10.1–10.2) + D18 watchdog consumption (sequence implemented+verified; no sample-comparing consumer yet).
3. **Comparable (adoption-grade) performance evidence does not exist.**
   Baseline + performance synthetic echo numbers now reproduce each other
   within 1.25× (performance lane; acceptance-reviewed in #18), but the
   production-equivalent Task-pipe-vs-VectorIPC fixture, serializer
   isolation, Rust SDK benches, qualifying idle, and child-CPU/allocation
   accounting are still missing. No speedup is claimed, adoption is
   DEFERRED (concurred), and the ≥30% p95 threshold is **unevaluable**.
4. **Acceptance full suites still NOT-RUN; targeted reruns PASS.** Phase 2
   acceptance independently ran domain-contract (16/16), rust workspace
   (abi 8/8, ping_pong 9/9, doc 2/2), sys layout (6/6), engine standalone
   (13/13) — all exit 0, isolated temp target dirs (#10/#13/#14/#19).
   Still NOT-RUN: `pnpm test/build`, `npm test`, Task-crate cargo
   check/test (no wiring to check), fault-suite CMake run, benchmarks.
   Compilation success alone certifies nothing.

## 1. Method and evidence actually used by acceptance

Read (governing): root `AGENTS.md`, `task/STYLE_GUIDE.md`,
`vector-ipc/AGENTS.md`, `task-audit.md` (§0, §8–§9, §11; `task-audit` lane).

Source spot-inspected independently by acceptance (not copied from audits):
`agent_bridge.rs` endpoint/token (`:266-268`), auth+dispatch
(`:419-555`), CSPRNG (`:558-566`), serve-loop caps (`:688-722`), methods and
`deny_unknown_fields` (`:64-75,:392-393`); `agent-mcp/src/main.rs` full
(`:94-196`); `vipc_protocol.h` (full), `vipc.h:100-193`,
`vipc_protocol.c:64-148`, `vipc_win_pipe.c` pipe-name (`:248-292`),
peer session/pid (`:530-580`), client SQOS (`:1077-1086`);
`vectoripc-sys` `Cargo.toml`, `build.rs` (full), `src/raw.rs:145-204`.

Checks acceptance executed itself (read-only): content searches above;
SHA-256 recomputation (`Get-FileHash`) of `vipc_protocol.h`,
`vipc_protocol.c`, `vipc_win_pipe.c` vs `vendor/MANIFEST.sha256` — **all three
match**; file-existence inventory (§3); `git status --porcelain` counts
(§3.3). Acceptance ran **no** cargo/pnpm/npm/cmake build or test, no
benchmark, no live Task, and no browser (STYLE_GUIDE.md:61-63 forbids local
browser testing; hosted UI is CI-owned).

Peer evidence consumed (not re-run): task-audit, security-review
(`security-review/overlap-check`, `security-review/checklist-v1`),
architecture preliminary freeze, webview decision, baseline.md + 2 JSON
result files, sys-build crate, fault-tests source/CMake registration.

## 2. Acceptance matrix

Legend: **PASS** source/evidence verified · **FAIL** gate not met ·
**PARTIAL** present but incomplete/unproven · **NOT-RUN** not executed ·
**BLOCKED** waiting on an upstream gate. “Legacy” = today's Task transport;
“Integrated” = the proposed VectorIPC seam.

| # | Gate | Status | Evidence (acceptance-verified unless noted) |
|---|---|---|---|
| 1 | Canonical VectorIPC is genuine VIPC/1.0, ABI v1, v0.1.3 | **PASS** | `vipc_protocol.h:11-17` (VIPC/1.0, 32B header, 16MiB, app-min `0x100`), ABI asserts `:67-85` (`vipc_message` 24B, offsets 0/4/8/12/16); `vector-ipc/package.json` version `0.1.3`; sys crate `Cargo.toml:3` `0.1.3`, `links="vectoripc"`. |
| 2 | Canonical validation fails closed; no reinterpretation | **PASS** | `vipc_protocol.c:64-74` flags mask = ERROR only, payload ≤16MiB; decode `:105-148` exact magic, major==1, minor≤0, headerSize==32, then validate. Matches `vector-ipc/AGENTS.md` rules 6–10. |
| 3 | Windows transport trust: session-scoped name, peer-session reject, client SQOS | **PASS** | Pipe name `\\.\pipe\VectorIPC.{sessionId}.{endpoint}` (`vipc_win_pipe.c:248-292`); peer≠local session → `VIPC_ERR_ACCESS_DENIED` (`:564-574`), pid/session failure fails closed (`:547-562`); client `SECURITY_SQOS_PRESENT\|SECURITY_IDENTIFICATION` (`:1083-1086`). Current-user-only server DACL per security-review/architecture citations (`vipc_win_pipe.c:398-407`) — acceptance verified the three items above directly. No peer SID/image check beyond same-user DACL + session (by design; see #16). |
| 4 | No second wire codec anywhere | **PASS** | Task production: no VIPC framing path wired (legacy JSON pipe only; unwired client module delegates framing to sys FFI). Sys crate: extern-only declarations + const layout asserts. Safe SDK: acceptance grep found no LE/magic codec implementation in `rust/src` (only sys-re-exported wire constants `lib.rs:95-99` and doc comments); encode/decode exercised via native sys calls in tests. Vendored C sources digest-verified by `build.rs` before compile. |
| 5 | Legacy opt-in + token + revocation preserved | **PASS (legacy)** | No listener until enabled; 32B `BCryptGenRandom` (`agent_bridge.rs:558-566`, no fallback), pipe `task-agent-{pid}-{token[..16]}` (`:268`), version checked before constant-time 64-byte token compare (`:427-432,:549-555`). Disable drops session/listener (task-audit §2.1). Integrated equivalent: **not implemented** (#11). |
| 6 | Legacy bounds: 12KiB req / 128KiB resp, finite deadlines, `deny_unknown_fields` | **PASS (legacy)** | Server rejects size 0/>12288 **before alloc** (`:695-698`), drops oversize responses (`:708-717`), 3s server timeout (`:690`); client pre-checks >12288 (`agent-mcp/main.rs:102-104`), rejects 0/>131072 before alloc (`:127-131`), 6s total (`:105`); `deny_unknown_fields` at `:64,68,75,392`. Integrated caps-mapping (`BUFFER_TOO_SMALL` → app error, never alloc 16MiB): **not implemented**. |
| 7 | Seven MCP methods, schemas, errors, exact process identity | **PASS (legacy) / FAIL (integrated)** | Allowlist `status,findProcesses,inspectProcess,recentHistory,openView,focusProcess,uiStatus` (`agent_bridge.rs:433-437,541`); `focusProcess` requires pid>4 + digit `creationTicks` ≤20 and re-inspects exact identity (`:450-459`); MCP tools mirror methods (`main.rs:150-183`). No VectorIPC adapter preserves these yet. |
| 8 | UI pending/ack semantics; no retry after ambiguous delivery | **PASS (legacy) / FAIL (integrated)** | openView/focusProcess return `state:"pending", confirmed:false` with “not yet verified” notes (`:471-500`); dispatch failure clears pending (`:467-470`); unknown navigation typed error (`:509-512`). Client retries **attach only** on open errors 231/2, never after write (`main.rs:105-120`). No integrated equivalent exists. |
| 9 | Architecture freeze (endpoint/ops/auth/env) | **BLOCKED — consolidated contract published; ratification pending** | 465-line `architecture.md` spot-verified §§5/7.1/10/11: normative H5/H6 = max4 no-accept zero-queue, pending/assembly 3000ms, engaged idle 30000ms, **dual auth counters** (strike consecutive reset-on-success 3rd flushed+FLAG_ERROR then close; flood independent sliding-60s count success-not-clear ≥5th silent close) (`:230-252`); H6 250/3000/6000 listener≤300 idle≤600 busy≤3500 + generation recheck dispatch+emit (`:215-229`); dispatcher seam = existing `execute()` (`agent_bridge.rs:419-441`) verbatim both transports, adapters own framing/corr/deadlines/generation only (`:338-351`); feature `vectoripc` default OFF both crates, feature-off selection ⇒ `NOT_CONFIGURED` (`:352-359`); two-stage packaging (sibling A gated under feature, vendored B required shipping). §12.6/§12.8 D17: isolated opt-in ONLY ratified (SDK-backed dependency ratified superseding §6 sys-direct; release/default expressly NOT ratified, acceptance NOT CERTIFIED concurred); D16 health contract ratified with D18 deviation (accept_sequence owed or explicit limitation supersession at ratification). Open: B1 scoped ratification record, security delta re-check (§10.2), D10/W2-2 compute-once. |
| 10 | Rust sys crate: reproducible pinned native build | **PASS (crate lane; acceptance rerun)** | Complete on disk: `src/lib.rs` (wiring only), `src/raw.rs`, `Cargo.lock`, `tests/layout_and_smoke.rs` (9,749 B). `build.rs` now compiles the **vendored** pinned sources (`vendor/src/...`, tag v0.1.3 commit `13696f3…`) after verifying every `MANIFEST.sha256` digest before compiling (`:36-70`) — no network/git/sibling paths; MSVC `/W4 /WX /sdl`; ExternalObject excluded. Acceptance reruns exit 0: sys `layout_and_smoke` **6/6** (ABI layout locked, endpoint grammar matches C, native encode/decode round-trip fail-closed, synthetic ping echo). Remaining is not the crate but Task-local Stage B consumption (#23/B3). |
| 11 | Server adapter (`task.snapshot`, dispatch to existing `agent_api`) | **PARTIAL — compiled in-crate, façade adopted, real-dispatcher same-session equivalence PASS; running-Task E2E not certified** | Landed + wired: `lib.rs:3-4` cfg mod, `Cargo.toml:70,92-93` optional deps, plus the adopted **façade** `src/vectoripc_server.rs` declared at `lib.rs:13` — `set_agent_connection` computes transport once (`:242`), binds via `vectoripc_server::start` (`:253`), fails closed with rollback (`:255-256`), re-reads `current()` post-bind so enable reports real health (`:262`), and stops on disable (`:265`). Acceptance reruns at current source: feature-on agent_bridge **25/25 PASS** (incl. **same-session cross-transport equivalence** — legacy `serve_loop` pipe vs production VectorIPC adapter over the same `dispatch_payload`/token/session/Monitor, identical payloads, byte-semantic Value equality on deterministic error cases, status data sampler-volatile) and façade unit tests **5/5** (sanctioned endpoint only, capture rejects disabled/zero generation, start passes captured generation exactly once, never-starts-when-inactive, starter error not reported as bound). Limits held: fixture smokes use a live (not frozen) dataset, allocations unsupported, in-app running-Task E2E not run — **no B6/adoption claim**. Open: ghost listener-death FIXED narrowly (recover only `Transport(PeerClosed, Phase::Accept)`; ghost PASS in latest fixture rerun 59/1 — acceptance fixture rerun at 47-state was COMPILE-BLOCKED E0583 `mod health` #[path] resolution, now resolved in current source per coordinator 59/1 + acceptance clippy PASS); spawn-failure arm publishes `WorkerSpawnFailure` health but still breaks silently; resp-oversize telemetry absent; ratification pending (D17 isolated-only). Real-dispatch pipe parity PASS in-crate (`production_adapter_dispatch_parity_over_pipe`, agent_bridge 22/22 latest rerun). |
| 12 | Client adapter (`agent-mcp` over VectorIPC, env semantics) | **PARTIAL — compiled in-crate behind default-OFF feature; clippy PASS; R1/R2 fixed, parity/ratification open** | Wiring landed: `main.rs:6-9` cfg mods, `execute()` prefers client when constructed (`:102-113`), startup exact `TASK_MCP_TRANSPORT==vectoripc` gate (`:208-217`), legacy pipe only under unset/legacy (`:222-224`) — feature-off/invalid-mode ⇒ `NOT_CONFIGURED` fail-closed by construction. Acceptance rerun in-crate: `cargo test --offline --features vectoripc` **37/37 PASS** (Wave8 reconciliation re-run). Strict clippy now **PASS** acceptance rerun (`cargo clippy --offline --features vectoripc --all-targets -- -D warnings` Finished clean after client-lane dead-code/collapsible fixes; earlier 11-error failure superseded). **Reliability R1/R2 FIXED (acceptance-verified):** atomic `close_requested` consumed by worker before next Job (`:596-601,:642-644`), `abandon_channel` only stores flag (`:806-810`) — depth-1 queue no longer contended by CloseChannel; timeout test synchronizes on send-entered counter (`:1749-1783`). Latest fixture rerun green incl. both regression tests; coordinator repeated the four high-risk tests 5× each (20/20, peer evidence). Still owed: security delta re-check sign-off, 6000 ms pin confirmation at wiring (`from_env` default), `ENDPOINT_BUSY` mapping confirm, production-equivalent parity (#18). |
| 13 | Domain contract fixtures (typed payloads = today's JSON) | **PASS (acceptance rerun)** | Crate realized: `src/lib.rs`, `CONTRACT.md`, `fixtures/{requests,responses}.json`, `tests/golden_fixtures.rs`. Acceptance independent rerun `cargo test --locked --offline` (isolated temp target): **5 unit + 11 golden = 16/16 pass** — incl. all-seven-methods golden requests, operation table, unknown-fields rejection, FLAG_ERROR equivalence, endpoint grammar-vs-allowlist, token-shape-not-auth, debug-never-prints-token. Matches architecture's claimed rerun exactly. |
| 14 | Safe idiomatic Rust SDK over sys crate | **PASS (library lane; acceptance rerun)** | Workspace `vector-ipc/rust` (members `.` + `vectoripc-sys`; package `vectoripc` 0.1.3): safe `src/{lib,channel,deadline,endpoint,error,message,server}.rs`, `examples/ping_pong.rs`, `tests/{abi_and_headers,ping_pong}.rs`. Acceptance rerun `cargo test --locked --offline` exit 0: abi/headers **8/8**, ping_pong **9/9** (real local pipe: endpoint-in-use typed, buffer-too-small drains+resyncs, receive-timeout poisons, wait_readable preserves, full-duplex threads), doc compile-fail 2/2. Note architecture defers the sys-direct→SDK amendment for the server (server pinned sys-direct, §6/§10.3) — SDK tests passing does not itself select it for Task wiring. |
| 15 | Native isolated roundtrip (canonical ping/matrix, memcmp gate) | **PASS (acceptance reruns: fixture 83+1 incl. resilience + health/panic/D18/terminal-race + H6 SLA + R1 deadline + wake proberesilience + health/panic/D18/terminal-race + 5 H6 SLA + 3 R1 deadline + 1 client wake probe, workspace 9, harness 36)** | Fixture suite in-tree (`task/tests/vectoripc-server-adapter-fixture`) acceptance reruns `cargo test --offline`: **77 passed, 0 failed, 1 ignored** at latest expanded suite (78 total incl. 5 H6 SLA (300/600/≤3500 ms hard assertions) + 3 R1 one-Instant deadline + 1 client reply-wake scheduling probe (informational; asserts sample counts only, no latency threshold) + 8 coordinator resilience tests + health unit/integration/panic/terminal-race tests; acceptance targeted `simultaneous_failures_cannot_tear_terminal_error_triplets` PASS 1/1, full-suite count coordinator-attributed): 4×32 concurrent, fifth-capacity, singleton/rebind/token-rotation, idle-shutdown drain, unknown-op auth, abrupt-child-death no-replay, partial-2-byte-header, ghost-preaccept survival) (ignored = child-entry helper) — incl. `real_native_roundtrip_via_actual_mcp_client_state_machine`, `app_authorization_error_preserved_through_native_client`, and `native_cross_process_mcp_roundtrip` (subprocess server bind via ready-file, actual `VectorIpcClient::execute`, FILETIME `creationTicks` decimal-string preserved, clean sentinel shutdown). Dispatcher in fixture remains synthetic (status/findProcesses only) — application parity vs real `dispatch_payload` is unit-proven (#11 tests) but not pipe-E2E-proven. Plus Phase-2 workspace ping_pong 9/9 and milestone harness 36/36. No Task process, no perf claim. Reliability history: ghost listener-death FAILED acceptance rerun (46/1/1) before narrow `PeerClosed`/`Accept` recovery fix; abandon-race R1 + timeout-determinism R2 coordinator-observed then FIXED (atomic `close_requested`; send-entered sync) — latest rerun green. |
| 16 | Adapter security invariants (token, DACL decision, caps, SQOS, peer-pid) | **PARTIAL — wired code verified; measured/race corrections open** | Verified by reading + tests: generation mint on enable / SeqCst revoke-to-0 on disable (`agent_bridge.rs:272,309-319`), dispatch snapshot filtered by generation (`:420`), pre-emit `live()` recheck before UI dispatch in both UI paths (`:603-606,:630-633`, pending cleared on stale), adapter generation-tagged slot idempotent `Bound`/stale-`Replace` outside locks (`:438-493`), stop joins outside locks after revocation. Server counters/caps/FLAG enumeration as #11. Open corrections: silent listener death on accept/spawn errors — ghost failure FIXED narrowly (recover only `Transport(PeerClosed, Phase::Accept)` adapter `:137-147`; ghost test PASS latest rerun; spawn-failure arm still breaks silently); bind race FIXED + verified (slot lock across check+bind+store `agent_bridge.rs:440-466`, concurrent-start test PASS, agent_bridge 20/20); resp-oversize telemetry absent, H6 disable latency MECHANICALLY MEASURED by acceptance (revoked 4-engaged p95/max 257.79 ≤300; 4-engaged idle p95/max 257.48 ≤600; no-client max 0.16 ≤600; busy 2700 ms dispatch 2696.12 ≤3500, no stale reply; partial native frame 2959.84 ≤3500 — synthetic dispatcher, single host, NOT CPU-saturation p99) and H5 flood/caps under load still owed; **R1 one-Instant request budget FIXED+verified** (source: `request_deadline = Instant::now() + assembly_budget` once before receive adapter:375; BufferTooSmall INVALID_FRAME uses remaining-only, skips send when expired :382-395; dispatch :434; response send bounded by `request_deadline.saturating_duration_since(now)`, zero ⇒ close no late reply :483-491; last_complete only after successful send :493. Acceptance rerun r1_deadline 3/3 PASS: 3200ms dispatch suppressed + fresh channel viable + responses_sent 0; 1650ms in-window success; 1700ms staged raw frame + 1650ms dispatch shares one 3s deadline, exits before peer close, responses_sent 0. Classification: Task native R1 budget mechanics on synthetic dispatcher — NOT B6 parity, NOT production p99, NOT CPU-saturation), D16 residuals (accept_sequence IMPLEMENTED+verified — acceptor_pass every loop pass incl timeouts/capacity adapter:224, saturating health.rs:195-201, idle/capacity/freeze tests PASS, exposed via current() with progressing derivation agent_bridge:312-324; no admission_refusals counter — capacity_saturated_polls counts loop pauses not distinct refused peers; spawn/protocol closes as terminal reasons only; pre-bind EndpointInUse/InvalidConfiguration via enable Err only; frontend consumption absent), **terminal-publication race FIXED+verified** (claim_terminal CAS Listening|Stopping→PUBLISHING_TERMINAL health.rs:192-210, intermediate snapshot mapped Stopping with masked metadata :30,131-161, winner-only relaxed stores then Release phase :212-237, sticky first terminal; simultaneous-failure race test PASS acceptance targeted rerun, full fixture 66/0/1 coordinator-attributed), formal security delta re-check (§10.2) pending. Real-dispatch pipe parity PASS in-crate (`production_adapter_dispatch_parity_over_pipe`, agent_bridge 22/22 latest rerun); running-Task E2E still owed. |
| 17 | Fault/adversarial tests | **PARTIAL** | `vector-ipc/tests/transport_faults.c` present (1200 lines; public-ABI + raw-peer corruption both directions, header comment `:13-28`), CMake-registered (`CMakeLists.txt:209-242`, `add_test`). **Acceptance isolated CTest run: `vectoripc_transport_faults` Passed (8.93s) within 10/10 suite PASS** (VS2022 x64 Release, TEMP build). |
| 18 | Comparable performance (p50/p95/p99, CPU, idle, memory) | **PARTIAL — synthetic reproducibility PASS (peer evidence); adoption FAIL** | Performance lane independent rerun (ping×5+matrix×3 vs baseline authoritative JSON) reviewed and extraction-verified by acceptance: `correctnessGatePass=true, failures=0`, all 13 payloads `within-1.25x` (ratios 0.60–1.00; 512B 0.60 baseline-noise, 4KiB 1.00), cold ratio 0.975 (28.105 vs 28.828 ms), short idle 2×5s informational PASS (wake median 8.588 ms tick-bound). JSON env HEAD `daf0d4f…` v0.1.3, `dirtyEntries=5`; acceptance git check: `benchmarks/src/include` clean vs HEAD (dirty = CMakeLists/NATIVE.md mods + untracked rust/prototypes/faults). Acceptance did **NOT** rerun benches (rerun = NOT-RUN; no load-quiet window requested). Still missing for adoption: production-equivalent fixture with response-equality, serializer isolation, Rust SDK benches, qualifying 300s idle (short run is informational only), child-CPU (parent-only 0.406s/37.9s labelled under-count) and allocations (`instrumented:false`). **No Task speedup claimed; ≥30% p95 adoption bar unevaluable; adoption DEFERRED - concurred with performance lane.** B6 client-wake A/B (performance lane, reviewed): polling exe `754E2BF4…752D62AD` vs rebuilt oneshot exe `0946C360…7525D48`, identical contract/driver/fixture, Repetitions=1/IdleSeconds=2 (qualifying=false) — vectoripc arm medians status 30,448.8→15,092.7 µs and find25 30,482.3→15,114.3 µs (≈−50%), p95 31,168.8→16,315.1 / 31,432.4→15,981.8; legacy control stable 695.6→732.5 / 849.6→789.8 µs; timer resolution queried pre-A min 15.625/cur 0.5/max 1 ms. **Not adoption evidence:** a uniform ~15 ms one-tick component remains per call in the vectoripc arm (unattributed — candidate client/worker/SDK receive-path sleep or poll, explicitly not measured native pipe time), the earlier ~0.62 µs-class medians are unexplained pre-fix runs, live sampler not frozen, dev app present, n=1. Client oneshot reply wait verified in source (`vector_ipc_client.rs:572` `oneshot::Sender`, `:889` `oneshot::channel`). Conclusion: the A/B isolates a client-scheduling effect, not transport parity; ≥30% p95 remains unevaluable and B6 stays OPEN pending quiet-window Repetitions≥3 + 300s qualifying idle + timer state per phase + frozen dataset. Architecture §12.14 (D23) concurs: `wait_readable` is PeekNamedPipe+Sleep polling in vendor `daf0d4f` (tick-bounded, 0.104% core idle envelope) and an overlapped prefetch would be a fork/contract change (consume-drain-timeout-cancel-settle/read_busy/state-machine), NOT a ratified optimization; the oneshot ~30→15 ms figures are NOT ratified transport evidence (15 ms floor implicates client polling; same-harness A/B with timer resolution required); Task interim = none (250 ms slices dwarf tick). Vendor pin/defaults/release unchanged; event-readiness POC is EXPERIMENT ONLY (not B6, not release; provenance re-anchor pending — see preamble). |
| 19 | Single collector/recorder; no duplication; minimized sampling semantics | **PASS (preserved; engine seam design-only)** | Production: no wiring landed (Phase-2 inventory) — single in-process sampler/Arc snapshots/sequence-aware IPC untouched (STYLE_GUIDE.md:48-58). Engine-lifecycle seam landed unwired with single-collector lease design; acceptance `rustc --test` rerun **13/13** (incl. single_collector_lease_and_drain, recorder opt-in). Seam is outside the crate (`lib.rs` zero refs), spawns/persists nothing, and stays separately gated (§10.6). Recorder/graph semantics unchanged; integrated equivalence N/A until #11 wires. |
| 20 | Legacy default preserved; explicit feature selection + rollback | **PASS (default preserved; P0 fixed+verified) / PARTIAL (running mode uncertified)** | Acceptance-verified current source: both manifests define `vectoripc` **default OFF** (no `default=` entry); feature-off builds compile (agent-mcp test + src-tauri check) with mods cfg'd out and client fail-closed `NOT_CONFIGURED` under `vectoripc` selection by construction (`main.rs:222-224`). Server bind requires feature + Agent-access enable + Task-process env exactly `vectoripc` (`lib.rs:194-215`, predicate `agent_bridge.rs:394-396` exact-match unit-tested) — **legacy runtime mode does not bind** (flagged concern resolved in current source). **F1 exclusive bind FIXED in current source:** `change_with_app` binds exactly one transport by mode (`:297-343` — vectoripc mode skips legacy pipe/serve_loop entirely; feature-off + vectoripc env fails enable `:305-307`). Caveats: server selection reads the same env var name as the client (process-start operator choice; persisted native setting still future); `AgentConnection.vectoripc_active` now reported via `current()` (`:264-275`, enable response may lag adapter start). D10 IMPLEMENTED in current source (`ServerTransport::Invalid` fail-closed, selection `:266-278`; task-audit §14.3 hash-verified enable Err before bind) — residual W2-2 CLOSED — compute-once enum at `lib.rs:204-205` with post-bind `current()` re-read (`:222-226`); frontend health consumption LANDED (panel `:18-28,70-81,148,164-165`; §12.17). **Binding evidence (acceptance-run, Wave8):** `cargo tree` feature-OFF has **0** vectoripc lines, ON = exactly **1 wrapper + 1 sys**; no `task-vectoripc-fixture.exe` in debug or release; default `task.exe` (sha16 `BD1FFB70E806B01A`, 31,178,752 B) ASCII scan finds **0** occurrences of `task.snapshot` / `vipc_` / `vectoripc-sys` / `task-vectoripc-fixture` and **7** of generic `vectoripc` (serde field names + D10 fail-closed selection/error text; integration reported 8 — counting-method delta, neither indicates endpoint or linkage). Rollback unset/legacy = legacy pipe by construction; running-Task mode NOT certified. |
| 21 | Browser/WebView boundary; hosted UI honesty | **PASS (boundary) / FAIL (B8 hosted adjudication not runnable)** | Webview decision v1: no renderer change — VectorIPC has no JS/browser binding and cannot replace Tauri `ipc:`/Response; browser preview stays synthetic-labeled (STYLE_GUIDE.md:12), renderer never sees endpoint/token. Acceptance independently re-ran the boundary suite `tests/vectoripc-webview-boundary.test.mjs` (renamed from `webview-vectoripc-boundary.test.mjs`, old name removed) at current source → **10/10 PASS** (0 fail, 75 ms), and `pnpm test` totals **1065 tests / 1062 pass / 0 fail / 3 skipped EXIT 0** (the renamed suite is included via the `tests/*.test.mjs` glob). Coverage: panel model carries redacted native health not transport secrets; badge separates reading/busy/failed/starting/listening/disabled; failed listener surfaces redacted terminal reason without claiming sampler death; health refresh is native+enabled gated with no invented progress; Rust health literals match panel branches; preview cannot obtain a credential or invoke the bridge; displayed config redacted with token only in user-initiated copy text; endpoint fixed native-owned literal (only in `agent-mcp-config.ts` builder); renderer Tauri-invoke-only. Prior peer-reported `tauri-dev-csp` + `windows-mcp-release` 9/9 attributed, not acceptance-run. **B8 blockers verified independently:** `git remote` count in this checkout is **0**, so `.github/workflows/ui.yml` has never executed; and the known `ui-html-port-actions` failure is **not a workflow step** — `test:html-ports` exists in `package.json` but `ui.yml` runs only test/build/processes/recorder/ui/ui:startup, so the pre-rule failure cannot be adjudicated by the hosted job as-is. Required: add `pnpm test:html-ports` to `ui.yml`, publish the repo to a remote, and let CI run (the new boundary suite is already covered via `pnpm test`'s `tests/*.test.mjs` glob). **Remediation artifact exists (acceptance-verified):** `docs/coordination/vectoripc/webview-wave8-workflow.patch` (sha `67FFB732…7CE075F6`; baseline `ui.yml` sha `A6B30675…E4B37E2`) inserts a `pnpm test:html-ports` step after `test:ui`; acceptance ran `git apply --check` on the current tree → **EXIT 0** (applies cleanly, non-mutating). `ui.yml` is still unedited and no git remote exists, so **B8 remains OPEN** until integration/CI applies the patch post-publish and the hosted job actually runs. Acceptance certifies **no** hosted-browser success. |
| 22 | No secret logging | **PASS (no-logging) / PARTIAL (fixture credential hygiene owed)** | Activity ring records canonical method + response only; token never written to activity; MCP sidecar never puts credentials on stdout. Security-review Wave4 delta (accepted): adapter auth single-authority via `dispatch_payload` (generation-filtered, token never leaves `AgentAccess`), no deadlock (atomic generation_live, joins outside locks incl. lib.rs disable order), pre-dispatch + pre-emit rechecks, R1 single deadline, dual counters exact; health CAS coherent with masked intermediate and only phase/reason/sequence strings exposed (native codes internal); no token/PID/payload in health. **Fixture hygiene F1–F3, re-verified at current source (supersedes the earlier "no post-run deletion" note):** F1 deletion **FIXED** — the harness deletes the token file immediately after reading it into memory (`:592`) and again in `Stop-FixtureServer` (`:624`), with the pre-arm delete at `:532`; **residual** is ACL only: the fixture binary creates the token file with `create_new` and "sets none of its own" ACL (inherits the directory's) and its own docs require the harness to place it in a per-user restricted directory — the script does not create or validate such a directory, so confirm/enforce that before shared/CI use. F2 LOW unchanged — legacy ready-file `pipeName` embeds `token[..16]` (ready file is credential-adjacent). F3 LOW unchanged — predictable recorder temp dir without cleanup. POC BF5E source cancel-fix validated (save unexpected `CancelIoEx`, settle-first 25 ms, then IO/PHASE_CANCEL + poison; no UAF; pinned vendor D387773A unchanged and BF5 correctly unpinned). Integrated adapter must preserve no-token-in-logs. |
| 23 | Packaging + full validation (`pnpm test/build`, Rust checks, `npm test`) | **PARTIAL — pnpm test/build + both cargo modes re-verified PASS; hosted UI/full Rust suite NOT-RUN** | Acceptance reruns exit 0: fixture **83 passed/0 failed/1 ignored** (84 total; ghost+health/panic/D18/terminal-race+H6 SLA+R1 deadline+wake probe; acceptance re-ran on current tree), agent-mcp feature-on **37/37**, src-tauri `cargo check --locked --features vectoripc` PASS (Wave8 re-run: feature-OFF, feature-ON and `--features diagnostics` all EXIT=0), agent_bridge feature-on **25/25** (incl. same-session cross-transport equivalence; façade 5/5), default **20/20**, feature-off checks PASS (agent-mcp test + src-tauri check; 1 pre-existing unrelated dead-code warning + feature-off `AgentDispatchOutcome` dead-field warning). **Strict clippy PASS** at latest acceptance reruns: agent-mcp feature-on `-D warnings` Finished clean (earlier 11-error failure superseded by client-lane fixes); fixture clippy strict PASS. **Acceptance-run full JS suite: `pnpm test` EXIT=0 — 1065 tests / 1062 pass / 0 fail / 3 skipped (includes the renamed `vectoripc-webview-boundary` suite); `pnpm build` EXIT=0 — 41 JS chunks, production React runtime verified (one >500 kB chunk warning, no failure). Both modes re-verified after the P0 fix: feature-OFF EXIT=0, feature-ON EXIT=0; default agent_bridge 19/19 PASS. Fixture 78/0/1 + strict clippy PASS (consolidated snapshot). Still NOT-RUN: hosted UI (B8), full src-tauri Rust test suite, acceptance benchmark rerun, canonical `npm test` (CTest 10/10 PASS, #17). Packaging: Task-local `crates/vectoripc`(+sys) landed — sampled SDK sources hash-identical to `vector-ipc/rust` (manifests/build.rs differ by packaging adaptation, diff unverified); shipping Stage-B lock/pin discipline still to verify at packaging gate. |
| 24 | Provenance/diff isolation | **PARTIAL** | `vector-ipc`: `M CMakeLists.txt` + untracked `rust/`, `prototypes/`, `tests/transport_faults.c` (4 porcelain entries) — attributable. `task/`: **entire tree untracked** (17 `??` entries incl. `src-tauri/`, `agent-mcp/`, `src/`, `docs/`) — no baseline commit exists to diff the integration against; provenance rests on file hashes/content inspection (task-audit §9 tripwires), not git history. No commit was requested or made (per coordinator constraints). |

## 3. Deliverable inventory (existence at review time)

1. `task/docs/coordination/vectoripc/` at fourth amendment:
   `architecture.md` (27,682 B, 465 lines; consolidated freeze contract),
   `task-audit.md` (79,727 B), `vipc-audit.md` (49,974 B),
   `security-review.md` (29,820 B), `baseline.md` + 2 result JSONs
   (authoritative `…T20-15-31-241Z.json`), `performance.md` +
   `performance-results-2026-12-13T20-44-25Z.json`, `engine-lifecycle.md`
   (10,537 B), this file.
2. Present: `vector-ipc/rust/vectoripc-sys/` complete (`Cargo.toml` +
   `Cargo.lock`, vendored-digest `build.rs`, `src/{lib,raw}.rs`,
   `tests/layout_and_smoke.rs`, `vendor/` + manifest); safe SDK workspace
   `vector-ipc/rust/` (`src/*`, examples, tests); `task/crates/
   task-ipc-contract/` + fixtures; `vector-ipc/tests/transport_faults.c` +
   CMake registration; bench scripts (baseline + native);
   `vector-ipc/prototypes/` (engine C++ prototype, untouched).
3. Present wired-behind-feature (default OFF, excluded from default
   build): server adapter mod in `lib.rs`, client modules in `main.rs`
   (#11/#12); fixture crate in `task/tests/` (#15); engine seam still
   unwired (#19). Absent: default-on anything, running-Task
   certification, production dispatcher E2E. Present standalone: sys
   crate, safe SDKs (upstream + Task-local copies), domain-contract
   (#10/#13/#14).

## 4. Concrete blockers (in dependency order)

- **B1 — Coordinator ratification + security delta re-check** (owners:
  coordinator, security-review; architecture §10.1–10.2). Consolidated
  contract (927 lines) + normative H5/H6 (§5) + dispatcher seam (§7.1) + D16 health contract (§12.6, D18 deviation)
  are published; §12.6/§12.8 D17 ratifies isolated opt-in ONLY (SDK-backed dependency ratified superseding §6 sys-direct pinning; release/default expressly NOT ratified, acceptance NOT CERTIFIED concurred).
  Production wiring beyond isolated fixtures waits ratification, the
  client-v3 security re-check sign-off, the 6000 ms pin, and
  `ENDPOINT_BUSY` confirmation. Acceptance takes numbers from the
  consolidated contract, not superseded §12.13–§12.15 iterations.
- **B2 — Server must implement frozen H5/H6** (owner: server-adapter):
  numbers now frozen normative (§5: max4 no-accept zero-queue, pending/
  assembly 3000ms, engaged idle 30000ms, dual auth counters, H6
  250/3000/6000 listener≤300 idle≤600 busy≤3500, generation recheck
  before dispatch AND before UI emit). No unbounded accept backlog, no
  dispatch-after-disable — verifiable only once the server exists (#16).
- **B3 — Task-local Stage B vendored ABI pin** (owners: sys-build,
  integration, packaging; architecture §6/§10.3): the sys crate itself is
  DONE (vendored digest-verified build; acceptance layout 6/6 + workspace
  PASS). Remaining: Stage B hash/diff verification of the Task-local pin vs canonical `daf0d4f` + one-`links=vectoripc` per consumer graph proof at packaging gate (§10.3/§12.6) — SDK-backed dependency itself ratified, sys-direct pinning superseded.
- **B4 — Production-wiring corrections N1–N6** (owner: integration sole
  wiring owner; server/client lanes support): C1/N5 real-dispatch parity PASS in-crate (`production_adapter_dispatch_parity_over_pipe` vs real `dispatch_payload`) **and same-session cross-transport equivalence PASS** (legacy `serve_loop` pipe vs production VectorIPC adapter, same dispatcher/token/session/Monitor, byte-semantic equality on deterministic errors; acceptance re-ran feature-on agent_bridge **25/25** + façade **5/5**); residual: fixture dataset is live not frozen, allocations unsupported, in-app running-Task E2E owed;
  C2 feature-off `NOT_CONFIGURED` + zero-code proof at package level
  (code construction verified, package proof owed); C4/N4 listener
  accept/spawn failure surfacing (no silent thread death) +
  resp-oversize telemetry + op-mismatch disposition vs §4;
  C6/N1 strict clippy green in-crate DONE (agent-mcp + fixture PASS latest acceptance reruns); N2 bind race FIXED (slot lock across check+bind+store + concurrent-start test, acceptance agent_bridge 20/20);
  N3 server env coupling + mode visibility to operator (persisted native
  setting future). H6 disable latency now MECHANICALLY MEASURED by acceptance
  (300/600/3500 ms hard bounds PASS; synthetic dispatcher, no CPU
  saturation); H5 accept/backpressure + auth-flood under load still
  owed. Contract fixtures byte-pin today's JSON (#13).
  **R1 FIXED** abandon-channel atomic close_requested + deterministic
  regression (client lane; never resend after send); **R2 FIXED**
  timeout-test send-entered synchronization (client lane); **R3 FIXED
  narrowly** listener survives transient pre-accept disconnects
  (PeerClosed/Accept only; spawn arm publishes WorkerSpawnFailure
  health, current() health-driven with accept_sequence progressing
  derivation — admission_refusals semantics + frontend consumption
  still owed D18; **terminal-publication CAS FIXED+verified**
  (claim_terminal CAS, intermediate Stopping masked snapshot,
  winner-only Release publication, sticky first terminal — §12.11
  invariants 1–5 met in code; simultaneous-failure barrier test PASS)
  (server/coordinator lane). F1 exclusive bind verified in
  current source (`change_with_app` single-transport bind); D10
  IMPLEMENTED (`ServerTransport::Invalid` fail-closed), W2-2 double-read
  compute-once owed.
- **B5 — Fault-test run evidence DONE (acceptance run)** (owner: fault-tests):
  acceptance isolated VS2022 CTest: **10/10 PASS** incl.
  `vectoripc_transport_faults` Passed 8.93s (malformed/oversized/
  truncated/timeout/partial/disconnect/bad-version/buffer-exhaustion
  coverage per vector-ipc AGENTS). Lane-owned `npm test` full-suite
  publication still owed for packaging gate; acceptance does not
  self-certify Task integration from C results.
- **B6 — Comparable performance fixture** (owners: performance, baseline,
  integration): production-equivalent Task-pipe (per-request attach, no warm
  mode — state so) vs VectorIPC persistent channel, **response-equality**
  vs in-process `agent_api` (not echo-only), serializer isolation, child+parent
  CPU, qualifying 300s idle refresh (short 2×5s done, informational),
  allocation counts, Rust SDK benches. Synthetic ceiling reproduction is
  DONE (#18) and is not adoption evidence. Only then can the ≥30% p95
  adoption threshold be judged. Until then: **no speedup claim**.
- **B7 — Full validation rerun** (owner: acceptance): `pnpm test`
  1038/0/3 EXIT 0 and `pnpm build` EXIT 0 DONE; feature-OFF/ON
  `cargo check` both EXIT 0 after the Monitor-gating P0 fix
  (acceptance re-verified); default agent_bridge 19/19. Owed: hosted UI
  (B8), full src-tauri Rust test suite, canonical `npm test`.
  targeted reruns DONE in Phase 2 (domain 16, workspace 19, sys layout 6,
  engine 13 — all exit 0, isolated temp targets). Remaining actuals owed:
  `pnpm test/build`, `npm test`/CTest incl. transport_faults run (B5),
  Task-crate cargo check/test post-wiring. A future update must attach
  actual results, not intentions.
- **B8 — Hosted UI adjudication** (owner: webview/CI): hosted `ui.yml` must
  run and resolve the single `ui-html-port-actions` failure (#21). No local
  browser run will be used as a substitute (STYLE_GUIDE.md:61-63).

## 5. What acceptance will certify when re-run

End-to-end certification requires, jointly: B1 final freeze text verified
against canonical ABI; B3+B4 landed with no second codec (#4) and legacy
semantics preserved byte-for-byte at payload layer (#5–#8, #22);
`BUFFER_TOO_SMALL` mapped under product caps with pre-alloc bound checks
(#6); H5/H6 numbers implemented and finite (#16); B5 fault exit 0; B6
production-equivalent data with correctness equality (speedup only if
actually measured); B7 actual green runs; B8 hosted UI green. Partial
compilation success at any single lane is explicitly **not** certification.

*Reviewer note:* this matrix is a living gate document. Rows should be
upgraded only with new concrete evidence (file:line, command output hashes,
or result artifacts), each upgrade attributable to the owning lane.

## 6. Final certification status (task `swt_b_c6fbcdf2…`)

Independent end-to-end review, evidence-only. Source identity at this
snapshot: `agent_bridge.rs` **B597EDE8**, `lib.rs` **4406A8A4**,
`agent_api.rs` **3939FD6E** (unchanged ⇒ single-sampler/recorder surface
intact), Task-local crates v0.1.3, vendor `vipc_win_pipe.c`
**`D387773A…DEF1EE`**, POC candidate commit **`ed040a38`** file
**`0ED3FB02…D49727`** (isolated only).

**CERTIFIED — isolated, default-OFF opt-in product surface** (all
acceptance-run at the source above):

| Claim | Evidence |
|---|---|
| Builds in all shipped modes | `cargo check` feature-OFF / feature-ON / diagnostics = EXIT 0; `pnpm build` EXIT 0, 41 chunks |
| Web/product suites | `pnpm test` 1065 total / 1062 pass / 0 fail / 3 skipped EXIT 0 |
| Native adapter mechanics | fixture **83 pass / 0 fail / 1 ignored**; strict clippy EXIT 0 |
| Client adapter | agent-mcp **37/37** + strict clippy EXIT 0; env matrix, poison-on-parse, atomic abandon, no-replay |
| Legacy + VectorIPC arms | agent_bridge **20/20** OFF, **25/25** ON incl. real-dispatcher parity and **same-session cross-transport equivalence** (byte-semantic on deterministic errors) |
| Façade wiring | `vectoripc_server` 5/5; compute-once selection, start/stop, post-bind `current()` re-read, fail-closed rollback |
| Security invariants | token single-authority via `dispatch_payload` (constant-time), generation checks pre-dispatch + pre-emit, dual auth counters, caps, redacted health, terminal CAS (I1–I5) |
| Lifetime budgets | H6 5/5 (≤300/600/3500 ms, synthetic dispatcher) and R1 one-Instant request deadline 3/3 |
| Packaging surface | verifier **30/30** (vendor 7/7 digests + byte-match, unique `links="vectoripc"`, OFF tree excludes native stack, no fixture exe shipped, inventory unchanged) |
| Default preservation | `cargo tree` OFF 0 vectoripc lines; default `task.exe` has 0 `task.snapshot`/`vipc_`/`vectoripc-sys`/fixture strings |
| Native research (separate) | POC 0ED3: non-EO CTest 11/11, cancel-faults 100/100 (≈2,300 outcomes), 300 s 4800/4800 + 0.04999 % CPU (attributed) |

**NOT CERTIFIED — everything release-bearing:**

1. **B1** no ratification record exists (architecture assigns no version).
2. **B3 release proof** no upstream commit/version/tag decision, no
   Stage-B re-pin, no shipped installer proof; `/guard:cf` waiver open.
3. **B4 residuals** H5 accept/backpressure + auth-flood under real load,
   measured production-dispatcher parity under contention, F1-ACL
   residual, F2/F3 fixture hygiene.
4. **B6** no frozen-dataset, production-equivalent legacy-vs-VectorIPC
   parity (response equality, FILETIME, UI ack, cold/warm, 300 s idle,
   CPU/allocations, p50/p95/p99); ≥30 % p95 **unevaluable**; the client
   A/B (30.4→15.1 ms) is mechanics-only. **Wave10 engaged-hold audit**
   (see `acceptance-wave10-audit.md`): proof-gating PASS (no
   false-positive engaged qualification under the trusted-contract model;
   equality flag separate and correctly False on the normalized
   contract); 36 s heartbeats ≠ 300 s zero-traffic idle; pinned v0.1.3
   p95 in that 36 s smoke is *slower* than legacy (2.069 vs 15.760 ms),
   so no speedup; recommendation R1: pin hold argv to the engaged-hold
   script (now implemented: ps1:456-470 requires the canonical holder with
   exact args). **Wave11 candidate-vs-pinned audit** (see
   `acceptance-wave11-audit.md`): six-block ABBA×3, same workload (30/20
   samples, 600/version, 1,200 total), artifacts/provenance/binaries
   hash-verified and comparator output reproduced identically; candidate
   native p95 −90.64 %/−74.65 % vs pinned native **but** legacy control
   drift +19.58 %/+22.10 % (uncontrolled, cross-stage), and
   candidate-vs-own-legacy only **24.32 %/15.15 % — below the 30 % bar**;
live normalized (no frozen equality), no 300 s, no hosted, client CPU
   and allocations null. Not adoption evidence; B6 stays OPEN.
   **Follow-up (frozen oracle):** `integration-wave11-frozen-expected.json`
   pins a deterministic frozen dataset and four expected digests
   (`4f247c07/5dd400b0/643a2045/ec4d8f05`); acceptance verified the
   manifest, all four binary hashes, and re-ran the in-crate
   `frozen_oracle` determinism test (1 passed) — the content-equality leg
   is evidenced (cross-process run attributed), while timing/300 s/
   allocations/in-app/hosted stay open. **Identity unified:** single-tree
   candidate fixture `B913CA64…` + client `76E1BF8D…` (one
   `%TEMP%\wave11-cand\target` dir, hashes re-verified; manifest
   `72904C32…` final, nit fix re-verified) with repo-tracked driver evidence `CC657592…` (both runs
   EXIT 0, all four digests equal); earlier staged `521EFEC4…` is a
   distinct earlier identity — timing reruns must use the unified pair.
   **Wave-12 ledger audit** (`acceptance-wave12-release-gate-audit.md`):
   independent rerun reproduces `NOT_RELEASE_CERTIFIED` (5 PASS / 7 BLOCKED
   with idle300; 4/8 before), 1,080/1,080 frozen digests and 360/360 idle
   digests recomputed, aggregates recomputable, 53/53 negative cases as
   expected, but script PASS gates are spoofable: p95 gate trusts
   `aggregates` without recompute (inflated JSON → PASS), idle gate is
   JSON-only, `driverInvariantFailures` ignored; real p95 3/4 below 30%
   (`28.19/14.55/9.50/30.99%`). Details in
   `acceptance-wave12-negative-tests-result.json`.
5. **In-app E2E** no test drives the shipped Task app over the façade.
6. **B7 remainder** hosted UI, full src-tauri Rust suite, canonical
   `npm test`.
7. **B8** `git remote` count 0 (workflow never executed); the
   `test:html-ports` patch applies cleanly but `ui.yml` is unedited.

**Release path (ordered):** B1 ratification record → upstream
commit/version/tag + Stage-B re-pin and installer proof (B3) → B4
load/parity measurements → B6 frozen-dataset parity with measured
p95 → in-app E2E → B7 full suites → B8 hosted UI green. **Verdict:
NO-RELEASE / NOT CERTIFIED.** Legacy transport remains the default and
the `vectoripc` feature remains OFF; no speedup, adoption, or
performance-superiority claim is made or implied.
