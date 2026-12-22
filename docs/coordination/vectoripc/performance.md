# VectorIPC native performance suite — comparative evidence

Owner lane: `performance` (swarm task `swt_b_595c37af4701189fa26a9720207e8f88c09ac125`).
Exclusive writes: `task/scripts/bench-vectoripc-native.ps1`, this file, and
`performance-results-*.json` evidence produced by the script.

## Scope — read this first

- **Synthetic canonical transport only.** Task does **not** use VectorIPC
  today: its current agent pipe is `\\.\pipe\task-agent-{pid}-{token[..16]}`
  (`task/src-tauri/src/agent_bridge.rs:268`, JSON v1, u32-LE framing,
  12 KiB request / 128 KiB response product caps, per-enable token). Nothing
  here measures that pipe, the Tauri/WebView boundary, or Task JSON semantics,
  and no numbers here may be cited as "Task over VectorIPC".
- The benches below are the read-only canonical ones in
  `../vector-ipc/benchmarks/` (`ping_bench.c`, `matrix_bench.c`, optionally
  `readiness_idle_bench.c`): a separate helper process, **one persistent
  channel**, REQUEST → echo RESPONSE, payload echoed each way, in-bench
  `memcmp` correctness gate. Operations inside the benches are
  `VIPC_APP_OPERATION_MIN+1` (ping) / `+90` (matrix) — bench-internal, not
  Task ops. Task app-op IDs (`0x100..0x106` in task-audit.md §8.2) are a
  *proposal* pending architecture freeze after vipc-audit; this suite
  freezes nothing.
- Security-review delta applies to any future adapter, not to these benches:
  VectorIPC's current-user-only DACL is **not** authentication. The Task
  per-request token must stay in the application handshake, and the
  12 KiB/128 KiB product caps must cap allocations regardless of the 16 MiB
  wire cap (see shared `security-review/overlap-check`).

## Relationship to the baseline lane

`baseline` owns `task/scripts/bench-vectoripc-baseline.mjs` and
`baseline-results-*.json` (first run 2026-12-13T20:13:52Z, ping ×2 + matrix
×1, isolated temp build kept). This suite is the *independent comparative*
counterpart, not a duplicate:

| Aspect | Baseline (`bench-vectoripc-baseline.mjs`) | This suite (`bench-vectoripc-native.ps1`) |
|---|---|---|
| Repetitions (defaults) | ping ×2, matrix ×1 | ping ×5, matrix ×3 |
| Aggregation | median-of-run-medians (upper-middle pick; baseline is correcting an even-count median issue and rerunning) | proper median (even count = mean of two middles), plus per-payload repetition spread (min/max/relative %) |
| Payload scaling | per-payload table | per-payload table **plus** least-squares overhead model for payloads ≥16 KiB (slope µs/byte, intercept, asymptotic duplex MiB/s) |
| Idle/readiness | pointer to canonical `bench:idle` docs | optional short `-IncludeIdle` run (informational only; see Limitations) |
| Comparison | — (produces the reference JSON) | exact-`payloadBytes` comparison vs a baseline JSON (`-BaselineJson`): native/baseline median ratio, Δ%, p95/p99 ratios, cold-start ratio; bands `within-1.25x` / `within-2x` / `drift-review` |
| CPU | Node parent `process.cpuUsage()` (labelled parent-only) | PowerShell parent-process CPU delta (labelled parent-only under-count) + per-run wall |

Join key (from baseline's published schema): matrix `payloadBytes` (exact
integer bytes, each-way echo payload). In both JSONs `p50Us` is an alias of
the benches' reported `medianUs` — aliased, not separately measured.
`ping_bench` emits no p99 (`p99Us: null`); p99 comes from `matrix_bench` only.

**Timing coordination (important):** microsecond IPC numbers on this host
move under concurrent load. Baseline asked peers to hold heavy runs until
its corrected rerun (ping ×3 + matrix ×1) is published in shared
`baseline/handoff`; this suite's evidence runs must likewise be announced
before starting and not overlapped with other peers' bench runs. A ratio
landing in `drift-review` (>2× vs baseline) is a prompt to rerun serially,
not a verdict.

## How to run

```powershell
# Parser/median smoke test (no bench executed):
powershell -NoProfile -File scripts\bench-vectoripc-native.ps1 -TestParse

# Full run: isolated temp CMake build (tests/ExternalObject OFF - no ESABI
# network fetch; benchmarks ON), ping x5 + matrix x3, compare vs baseline:
powershell -NoProfile -File scripts\bench-vectoripc-native.ps1 `
  -BaselineJson docs\coordination\vectoripc\baseline-results-<stamp>.json

# Reuse the baseline peer's kept isolated build (exe hashes recorded either way):
powershell -NoProfile -File scripts\bench-vectoripc-native.ps1 `
  -SkipBuild -BuildDir <baseline build.buildDir from its JSON> `
  -BaselineJson docs\coordination\vectoripc\baseline-results-<stamp>.json

# Optional short readiness-idle probe (informational, ~10 s+):
#   -IncludeIdle -IdleIntervalMs 5000 -IdleSamples 2
```

Output: `docs/coordination/vectoripc/performance-results-<UTC stamp>.json`
(schema `vectoripc-native-performance/1`): environment (OS/CPU/PowerShell/
CMake/vector-ipc git HEAD+dirty count/package version), build artifacts with
SHA-256, per-run raw stdout/stderr + exit codes + wall times, aggregates,
scaling model, comparison rows, `correctnessGatePass`, and limitations.
Exit code is non-zero if any run fails its gate. The owned temp build dir is
deleted after hashing unless `-KeepBuild`.

Bench-internal methodology (canonical, unchanged by this harness):
ping_bench = 25 cold spawn→connected samples, 2,000 warmup round trips,
20,000 timed 0 B + 10,000 timed 1 KiB round trips on one persistent channel;
matrix_bench = per-payload warmups + samples from 0 B to 4 MiB (sample counts
in `matrix_bench.c`), one persistent channel, separate helper process.

## Historical canonical reference (not current-session evidence)

From `vector-ipc/docs/BENCHMARKS.md` (Ryzen 9 5900X, Windows 11 22631,
MSVC 19.44.35228, Release x64, 2026-09-23): spawn→connected median 29.256 ms;
0 B warm RTT median 10.3 µs / p95 16.6 µs (×3-run median-of-medians 10.3 µs);
1 KiB median 12.6 µs / 135.9 MiB/s duplex in the headline run (12.8 µs /
124.8 MiB/s as median-of-three-runs); matrix 16 KiB 20.8 µs / 1.40 GiB/s,
64 KiB 22.0 µs / 4.69 GiB/s, 256 KiB 63.8 µs / 6.57 GiB/s, 4 MiB 1.480 ms /
4.81 GiB/s. Readiness idle (300 s qualifying run): 0.104 % of one core,
wake median 8.116 ms / p95 14.972 ms — tick-bounded by `Sleep()` rounding to
the 15.625 ms system timer, *not* the nominal 2 ms poll constant. These are
single-host historical numbers; current-session values must come from fresh
runs below.

## Current-session evidence

Run: `performance-results-2026-12-13T20-44-25Z.json` (ping ×5, matrix ×3,
short idle 2×5 s; `-SkipBuild` reusing the isolated temp build from this
lane's earlier `-KeepBuild` run; compared vs baseline authoritative
`baseline-results-2026-12-13T20-15-31-241Z.json`). Harness validated first
(`-TestParse` PASS + 1×1 smoke exit 0). Correctness gate: **PASS**
(`correctnessGatePass=true`, `failures=[]`; every run exit 0 with in-bench
memcmp verification). No other peer bench ran concurrently (announced
window; baseline acked holding).

Environment: AMD Ryzen 9 5900X (24 logical), Windows 11 Pro 10.0.22631,
PowerShell 5.1.22621.6133, CMake/MSVC VS2022 x64 Release (SDK 10.0.26100.0);
vector-ipc HEAD `daf0d4f955b30fa6786181642caa036e3dc81b7d` (same as baseline),
dirty=5 at capture (concurrent peer work in that worktree — sources of the
three bench targets are the canonical committed files; hashes below).
Artifacts (this build; distinct from baseline's separate isolated build):
`vectoripc_ping_bench.exe` 32768 B sha256 `8b013b1d…219`,
`vectoripc_matrix_bench.exe` 30720 B `98f4fdac…fcc9`, `vectoripc.lib` 63184 B
`72c4fefd…795`, `vectoripc_readiness_idle_bench.exe` 38912 B `b9343492…39508`.
Harness parent CPU 0.406 s over 37.9 s wall (parent-only under-count).

Ping aggregates (median-of-5-run-medians; cold n=25/run):

| Case | p50 (median) | p95 | Rep. spread (min–max p50) |
|---|---:|---:|---:|
| helper spawn → connected (cold) | 28.105 ms | 29.491 ms | 15.206–28.633 ms (47.8%) |
| warm 0 B | 10.5 µs | 21.1 µs | 10.3–11.2 µs |
| warm 1024 B | 12.5 µs | 24.4 µs | 12.4–14.4 µs |

Matrix aggregates (median-of-3-run-medians, persistent channel, each-way payload):

| Payload | p50 | p95 | p99 | Duplex (last run) |
|---:|---:|---:|---:|---:|
| 0 B | 10.4 µs | 20.7 µs | 30.9 µs | — |
| 1 B | 12.4 µs | 25.6 µs | 41.3 µs | 0.125 MiB/s |
| 32 B | 12.4 µs | 24.7 µs | 35.8 µs | 3.97 MiB/s |
| 512 B | 13.2 µs | 27.6 µs | 41.6 µs | 39.2 MiB/s |
| 1 KiB | 12.7 µs | 24.7 µs | 39.4 µs | 98.8 MiB/s |
| 4 KiB | 14.0 µs | 28.2 µs | 50.4 µs | 251 MiB/s |
| 16 KiB | 15.7 µs | 32.7 µs | 42.9 µs | 1.26 GiB/s |
| 64 KiB | 21.4 µs | 58.2 µs | 82.5 µs | 3.78 GiB/s |
| 256 KiB | 63.9 µs | 190.5 µs | 314 µs | 4.81 GiB/s |
| 1 MiB | 443.1 µs | 633 µs | 733.8 µs | 4.20 GiB/s |
| 4 MiB | 2185.1 µs | 2967.4 µs | 3527.4 µs | 3.45 GiB/s |

(Full 13-payload table in the JSON. Scaling fit ≥16 KiB: slope
0.000527 µs/byte, intercept −43.0 µs — negative intercept shows the linear
model is dominated by large payloads and is exploratory only; implied
asymptotic duplex ≈3.62 GiB/s.)

Comparison vs baseline (exact payloadBytes; ratio = this run / baseline):
**all 13 payloads `within-1.25x`** (ratios 0.60–1.00; largest deviation
512 B: 13.2 vs 22.0 µs, baseline-side noise), cold ratio 0.975
(28.105 vs 28.828 ms). This reproduces the canonical transport behaviour;
it is same-transport vs same-transport, **not** a Task-pipe comparison.

Readiness idle (short, informational): PASS. 2×5000 ms waits, deadline
median ratio 1.0007; waiter CPU reported 0.312 % of one core, conservative
bound 0.625 % (15.625 ms accounting quantum per 5 s sample — the short
window's floor; the qualifying 300 s bound is 0.130 %); blocked control
0.000 ms. Wake latency (n=41): median 8.588 ms, p95 17.978 ms, max
22.490 ms — again tick-bounded, confirming readiness wake is a
~8–18 ms mechanism, not a sub-ms one. Any adapter polling design must
budget for that tail explicitly.

## Phase 2 — equivalent-workload parity fixture (dependency-gated)

**Status: dispatcher seam ready (integration handoff: `dispatch_payload`
over shared `execute()`, headless `Monitor::start` tests 17/17, no
pipe/server); transport-level parity fixture still pending server/client
adapter wiring — no heavy transport runs until that entry exists.**

Harness built and mechanics-validated: `task/scripts/bench-vectoripc-native-parity.ps1`
implements ABBA server blocks, per-workload driver invocations, fixture-server
CPU/memory sampling, equality gating, aggregates and ≥30% p95 arithmetic
against contract schema `vectoripc-parity-fixture/1` / driver schema
`vectoripc-parity-driver/1` (shared `performance/parity-harness-contract-v1`).
Validation: `-TestParse` PASS; end-to-end against a TEMP fake fixture
(synthetic latencies) exit 0 with gate computations exercised — **that is
harness-mechanics evidence only, not performance evidence**. The real-run
path stays unproven against production fixture code until integration
publishes its ready signal; heavy runs held until then plus a coordinated
window.

Contract v2 (server-adapter P1–P6, shared
`performance/parity-harness-contract-v2`): server argv is the
integration-owned headless fixture exe hosting Monitor + seam + adapter +
legacy loop (adapter stays in-process; `readyFile` only after
bind+generation capture, `ENDPOINT_IN_USE` fails closed); auto
`TASK_MCP_TRANSPORT`/`TASK_MCP_VIPC_ENDPOINT` env applies to **client**
processes only (server env solely contract-explicit, fixture-specific);
token handoff via readyFile JSON `tokenFile` or `server.tokenFile` into
client env only — never printed or stored in results;
`dataset.equalityMode` is required (`frozen` seeded snapshot, or
`normalized` with driver-reported volatile fields; live volatile datasets
fail validation); `inspectProcess` may declare `dependsOn` with
`{pid}`/`{creationTicks}` threaded from the preceding driver context.
Harness revalidated after v2: `-TestParse` 9/9 PASS, fake-fixture E2E
exit 0 (mechanics only).

Server-adapter confirmed v2 unblocks start-API conformance (shared
`server-adapter/parity-contract-v2-confirmation-v1`): ready/pid/token
files are written by **integration fixture code** (adapter `start()`
returns Ok after bind with generation already captured; adapter never
touches the token). Remaining integration-finalization details:
tokenFile raw 64-hex, newline-trimmed, rotated per fixture start;
legacy ready point = listener bound + session created; normalized
volatile list must cover sequence/captured_at/age/cpu (find
`next_cursor` handling still to define — v2 inspect threading uses
pid/creationTicks only).

Actual cross-layer fixture inspected
(`task/tests/vectoripc-server-adapter-fixture/src/lib.rs`, 160 lines):
real native pipe + `AdapterSession` + `VectorIpcClient` state machine
linked from source, but **same-process stub dispatch** (only
`status`/`findProcesses` one-row responses), unique-endpoint test remap
(`start_for_fixture`, `cfg(test)` only), deterministic test token, no
legacy mode, no production `dispatch_payload`/Monitor dataset, no
standalone driver/process entry. That is a conformance/calibration
surface — benchmarkable production-equivalent entry still owed by
integration wiring (below). Harness v3 therefore: rejects any declared
`fixtureKind` other than `headless-process-fixture` fail-closed
(validated: cargo-test-kind contract DryRun exits 1); records
`fixtureKind`/`topology`; adds `{legacyPipe}` client-argv handoff via
ready JSON `legacyPipeFile` or `server.legacyPipeFile` (never logged or
stored in results). Required production entry (integration-owned):
headless server exe hosting `AgentAccess` legacy `serve_loop` +
`AdapterSession` over `dispatch_payload` with frozen dataset +
ready/pid/token/legacy-pipe files, and a driver whose legacy arm mirrors
`agent-mcp/main.rs` per-request open/write/read semantics and whose
VectorIPC arm uses `VectorIpcClient::execute` (persistent worker),
reporting equality/context/`attachUs`. Note `start_for_fixture` is
`cfg(test)`-only in the adapter source — a non-test fixture exe must use
production `start()` (sanctioned `task.snapshot`, serialized runs) or an
integration-added fixture feature; harness does not prescribe internal
visibility. Revalidated after v3: `-TestParse` PASS, DryRun PASS,
fail-closed reject PASS, fake-fixture E2E exit 0 (mechanics only).

Two-process evidence update (coordinator handoff
`coordinator-native-integration-handoff.md`, 2026-12-13): the fixture now
also spawns a separate Windows server **process** (ignored child-entry
test invoked by the parent test binary; env-carried endpoint/ready/stop
files; ready only after synchronous bind; bounded sentinel shutdown;
39 passing / 0 failing / 1 ignored, strict Clippy PASS per handoff).
Assessed: stronger correctness/topology evidence (real
`VectorIpcClient::execute` → `NativeLinkFactory` → native pipe → child
`AdapterSession` in a distinct OS process), but still synthetic stub
dispatch/data on a unique remapped endpoint with the client in the
parent test process — **not** production-equivalent parity (no legacy
arm, no production `dispatch_payload`/frozen Monitor, no sanctioned
`task.snapshot` serialized run, client CPU/memory not separately
attributable). Heavy parity benchmarking is therefore **reserved**
until the actual Task dispatcher/frozen-Monitor fixture lands,
integration's default-OFF wiring settles, and no heavy build conflicts
remain. No benchmark will be run from the conformance fixture; synthetic
calibration results are unchanged.

Phase 3 wiring update (integration, shared
`integration/phase3-wiring-v1`): default-OFF `vectoripc` feature wiring
has landed in-app on both sides (src-tauri `Arc<AgentAccess>` +
generation-tagged adapter slot with stop-outside-locks and rollback on
bind error, gated by an explicit server-process
`TASK_MCP_TRANSPORT=vectoripc` opt-in; agent-mcp startup selection with
legacy default and feature-off `NOT_CONFIGURED` fail-closed) with
integration-reported tests (agent-mcp 27/27, agent_bridge 18/18
default / 19/19 feature-on, adapter 9/9, fixture 39 pass/1 ignored —
not rerun by this lane). This is **explicitly not a parity ready
signal**: no production in-app enable→bind→MCP roundtrip was run, the
headless production fixture exe (Monitor + legacy loop +
`AdapterSession` over `dispatch_payload`, pid/ready/token/legacy-pipe
files) is not built, and F1–F4 adapter findings plus C1/C4, ratification,
security re-check, and Stage B shipping gates remain open. Method note:
cold-attach comparisons must also surface attach-status outcomes —
integration flags `ENDPOINT_BUSY` numeric mapping (6 vs vipc.h 11) as
still to confirm end-to-end in acceptance, so attach times must not
silently absorb retry-semantics differences. Heavy runs remain held
until the fixture exe + contract JSON + ready signal + quiet window;
≥30% p95 gate unmeasured.
Server-adapter confirmed v3 unblocks the production-fixture design:
production `start()` binds exactly `task.snapshot`, serialized ABBA
blocks suffice (shutdown joins and frees the endpoint before the next
block), and no adapter API change is requested. Precondition recorded
in the harness limitations: no other `task.snapshot` holder in the
session during a run — a live Task with the adapter enabled yields
`ENDPOINT_IN_USE` → no readyFile → fail-closed recorded failure, no
fallback. Unique fixture endpoints would only be needed for parallel
same-session runs and are not requested.

Reseed ingestion (2026-12-13: `coordinator-swarm-reseed-20261213.md` +
architecture §12 + acceptance sixth amendment B1–B8/N1–N6 +
security-review + STYLE_GUIDE + vector-ipc AGENTS, verified against
current source this session): production parity is gate **B6** — same
frozen Monitor data and equal JSON methods over the legacy per-request
pipe vs persistent VectorIPC, cold-vs-warm factored, with sample counts,
CPU, driver-reported allocations, 300 s idle, p50/p95/p99, and
response-equality correctness gating; echo/synthetic/cross-layer
conformance numbers remain calibration only. Current-source verification
by this lane: `resilience.rs` absent at check (coordinator-owned lane,
untouched); default-OFF wiring present (`dispatch_payload`,
`start/stop_vectoripc_adapter`, exact opt-in predicate incl.
trailing-space rejection); `ENDPOINT_BUSY=11`/`ENDPOINT_NOT_FOUND=10`
retryable fix verified in client source+tests (internal BUSY=6
terminal) — superseding the older 6-vs-11 open note above, still to be
confirmed end-to-end via recorded attach outcomes in fixture runs.
Method constraints from §12 / task-audit §13 / vipc-audit reseed:
(a) dual-listener F1 — arms must run as isolated server processes
(legacy-only vs vectoripc-only) with contract-declared `features[]`; a
vectoripc-mode process that also binds legacy is not a
transport-isolated arm; (b) saturation — max4 channels + exactly 1
kernel pending instance (connect-ok-unserviced, next
`ENDPOINT_BUSY=11`), so concurrent arms stay ≤4 and attach/service
outcomes are recorded, not assumed refusals; (c) silent-listener-death
risk (adapter breaks on any non-timeout accept error) — liveness-probe
(`status`) between blocks and record server death as failure, never
silently drop samples. Harness B6 adaptations (light validation only;
cargo busy at check, fake E2E deferred): optional per-sample
`allocCount`/`allocBytes` + top-level `clientCpuUs` aggregated (absent
⇒ null, never fabricated); `-IdleSeconds` protocol requiring
`contract.idle.hold.<mode>.argv`, qualifying only at ≥300 s in a quiet
window (validated: TestParse 10/10 PASS, DryRun plan PASS at 300 s,
no-idle contract fails closed). Heavy runs remain held until
integration publishes the production fixture contract/ready signal and
a quiet window (no coordinator resilience/heavy builds concurrent).

Coordinator resilience evidence (2026-12-13,
`coordinator-resilience-results-20261213.md`; assessed, not rerun, by
this lane): eight new native resilience tests (4×32 concurrent
correlated requests; fifth bounded; singleton/rebind/token rotation;
idle shutdown drain; unknown-op-requires-auth; separate-process
crash/restart; partial 2-byte header while healthy client continues;
96 ghost pre-accept disconnects) — latest complete isolated run
**47 passed, 0 failed, 1 ignored**, strict Clippy PASS, superseding an
earlier 44-pass/2-fail snapshot that exposed two real client races.
Source-verified by this lane: the adapter now continues **only** on
`Error::Transport(PeerClosed, Phase::Accept)`
(`vectoripc_server_adapter.rs:137-147`; other accept errors and worker
spawn failures still break the listener), and the client consumes an
atomic `close_requested` flag before the next job instead of a queued
`CloseChannel` (`vector_ipc_client.rs:596-644`). Method implications
for B6 (no gate upgrades from this evidence): ghost-disconnect churn
is a correctness/liveness precheck, not timed samples — the driver
must probe `status` liveness between blocks and record listener death
as failure with no silently dropped samples; the fifth-channel test
confirms ≤4 engaged arms only (5th connect-ok-unserviced, never
dispatched); the idle-shutdown test used a permissive 3 s regression
budget and does **not** certify the H6 600 ms disable SLA — fixture
shutdown timing must be measured separately in parity runs. Production
parity, release, and ≥30% p95 remain unmeasured; heavy runs held.

Wave 2 ingestion (both reseeds read completely; architecture §12.5/§12.6;
acceptance eighth amendment; security-review; STYLE_GUIDE; current source
spot-verified this session — session `task=null`, no execution claim):
exclusive bind verified in `change_with_app`
(`agent_bridge.rs:313-353`: selection read once there, feature-off +
`vectoripc` fails closed, legacy spawned only in legacy mode) and D10
invalid-env fail-closed verified (`ServerTransport::Invalid` → Err
before bind, `:322-332`; task-audit §14.3/baseline correction concur).
Coordinator C4 health lane now exists: `vectoripc_server_adapter/health.rs`
(`ListenerHealthSnapshot{phase, terminal_reason, native_*, channels_*,
recoverable_accept_disconnects, requests_dispatched, responses_sent,
authentication_rejections, invalid_frames, oversized_responses}`) exposed
via `AdapterSession::health_snapshot()` — but the snapshot has **no
`accept_sequence` counter field** as D16 describes (delta flagged to
coordinator: liveness proof currently via phase + counter progression),
and `current()` `vectoripc_active` remains slot-presence only
(`agent_bridge.rs:282-293`), not health-derived (W2-1/D12 surfacing still
owed via integration). No production fixture exe/contract JSON exists yet
(`task/tests/` still only the conformance fixture crate). Harness v4:
optional `contract.health.file` snapshot (fixture-written, redacted) read
at block start, recorded per run (`healthState`/`healthSnapshot`), with
Failed* state failing the block closed before any workload samples;
`healthProbeDeclared` recorded in results. Baseline Wave-2 W1–W10 frozen
workload spec (`baseline.md §9.2`) is adopted as the B6 workload basis —
contract workloads must map to W1–W10 labels with its normalization rules
(cursor sig opaque/SipHash divergence noted); baseline’s Node legacy
attach numbers are calibration only (Node ≠ serde/Rust driver, explicitly
not comparable to VectorIPC echo). Light validation only this session:
`-TestParse` 10/10 PASS, DryRun PASS (incl. 300 s idle plan print);
fake-fixture E2E **deferred** — cargo/rustc active at check (coordinator
builds), so new health/alloc/idle execution branches remain unproven
until a quiet-window smoke. Heavy runs held; ≥30% p95 unmeasured.

Wave 2 health update (coordinator health contract
`coordinator-native-health-contract-20261213.md` + current source
verified this session; fixture now 59 passed/0 failed/1 ignored +
strict Clippy as reported/attributed, not rerun by this lane): health
lane landed —
`ListenerHealthSnapshot{phase: Listening|Stopping|Stopped|Failed,
terminal_reason, native_status/phase/platform_code, channels_accepted,
channels_active, channels_finished, recoverable_accept_disconnects,
requests_dispatched, responses_sent, authentication_rejections,
invalid_frames, oversized_responses}` via lock-free atomics (counters
individually sampled, not transactional; Failed sticky).
`AgentAccess::current()` now derives `vectoripc_active` from
`phase == Listening` plus redacted phase/terminal-reason strings
(`agent_bridge.rs:287-343`) — superseding the slot-presence note above;
the snapshot still has no `accept_sequence` field (D16 delta stands,
flagged to coordinator). Performance use is **diagnostic/correctness
only, never timing input**: harness v5 records start+end health
snapshots per block (`healthBlocks`: dispatched/responses deltas vs
expected workload counts, recorded not gated except Failed* phase
fail-closed at block start/end). No production Task parity, H6 SLA, or
≥30% p95 claim is upgraded by the 59/1 synthetic-dispatcher evidence;
heavy runs remain held pending integration’s production fixture.

D18 update (coordinator health contract latest + source verified this
session): `accept_sequence` is now implemented — `acceptor_pass()` is
the first instruction of every live listener-loop pass
(`vectoripc_server_adapter.rs:221-224`, including accept timeouts and
the 20 ms capacity-backpressure path), saturating at `u64::MAX`
(`health.rs:192-208`, saturation unit test `:295-308`); real-pipe tests
prove idle progress without clients, progress with four engaged
clients while `capacity_saturated_polls` counts capacity-loop pauses
(explicitly **not** distinct denied peers), and freeze after shutdown
(`health_tests.rs`). Residual per task-audit §16 was: `current()` phase-gated without
sequence exposure, so a frozen-but-not-terminal loop could
stale-report active in the operator surface until a watchdog
compares samples; post-landing `current()` exposes
`vectoripc_accept_sequence` with two-sample >250 ms progressing
derivation (task-audit §17) — harness uses the two-sample sequence
delta as diagnostic liveness only, never as timing input/surrogate.
Fixture evidence now 62/0/1 + strict Clippy (attributed, not rerun by
this lane); B4 watchdog closure, B6 parity, and release remain open;
heavy runs held.
Task-audit §15.3 spot-check concurs (WorkerPool RAII stop-before-join,
catch_unwind→Failed(ListenerPanic), sticky shutdown Err) and records
frontend consumption was absent at the §15.3 check (0 `vectoripcActive/
Health/TerminalReason` matches in `task/src`); superseded post-landing
per task-audit §17 — panel consumption landed and `current()` exposes a
configured→listening→progressing ladder (two-sample >250 ms,
generation-scoped). Harness probes the
fixture health file directly and does not depend on UI/current()
surfacing.

Wave 3 CAS update (coordinator terminal-linearization doc + current
`health.rs` verified this session; coordinator files untouched):
terminal publication is now CAS-claimed — `claim_terminal()`
compare-exchanges Listening/Stopping → `PUBLISHING_TERMINAL` (AcqRel,
`health.rs:192-210`), the sole winner writes reason/native codes and
Release-publishes Stopped/Failed (`:212-237`); `snapshot()` Acquire-loads
phase first and masks terminal fields to None/zero until final
(`:131-161`). This supersedes the pre-landing load/store race note
above. One nuance flagged for coordinator reconciliation (review only):
during CAS reservation `from_raw(5)` maps to Failed (`health.rs:19-27`),
so a snapshot sampled mid-publication reads phase=Failed with
reason=None/codes=0 rather than Stopping as the contract prose states —
harness gates only on Failed* phase fail-closed and records snapshots
verbatim, so this is conservative for B6 diagnostics. `current()` now
also exposes `vectoripc_accept_sequence` (`agent_bridge.rs:239,310-349`)
and, post-landing per architecture §12.17, derives progressing via
gen-scoped two-sample >250 ms accept_sequence comparison
(`:301-351`); harness health-file probe remains independent
diagnostic. Fixture evidence now
66/0/1 + strict Clippy (attributed, not rerun by this lane); terminal
finalization is rare (non-hot-path) and not a throughput input. B4
watchdog closure, B6 parity, B8, and release remain open; heavy runs
held pending integration’s production fixture.

B6 cargo-test precheck (Wave 3 active turn; correctness only, no
timing): the parity harness now accepts `fixtureKind=cargo-test-parity`
contracts (`contract.cargoTest.commands[]`) that run existing in-crate
real-dispatch tests once and parse cargo pass/fail counts into a
`vectoripc-parity-precheck/1` results artifact — no latency samples
are emitted or claimed. Grounded entries verified in current source:
`production_adapter_dispatch_parity_over_pipe`
(`agent_bridge.rs:1455-1511`: production `AdapterSession::start` on
sanctioned `task.snapshot`, real `dispatch_payload` over a real
Monitor vs direct dispatch — status ok-parity, wrong-token
`NOT_AUTHORIZED`+FLAG_ERROR equality, unknown-op `UNKNOWN_METHOD`
equality; raw SDK channel client, not MCP `VectorIpcClient`, and no
legacy-transport arm) and `seam_dispatch_matches_legacy_*` (seam vs
legacy `execute()` equality incl. auth/unknown-method). Example
contract: `performance-cargo-test-contract.example.json` (this
directory). Validation this session: `-TestParse` 10/10 PASS, DryRun
PASS for both the precheck example and the headless fake contract;
actual cargo-test execution **deferred** (cargo/rustc busy at check —
no heavy parallel distortion), so the precheck execution branch is
parse/DryRun-proven only until a quiet-window run. Production-equivalent
timing still requires integration’s headless fixture (real dispatcher,
frozen dataset, legacy per-request vs persistent VIPC arms, W1–W10);
≥30% p95 remains unmeasured and no speedup is claimed.

B6 live-smoke contract (integration `fixture-contract-v1`, headless
`task-vectoripc-fixture` exe verified in source: real Monitor +
`AgentAccess`, argv-exclusive legacy/VIPc, ready-last JSON,
raw-token/legacy-pipe/health files; **live sampler, not frozen** —
normalized equality, allocations unsupported declared null, idle hold
= fixture process lifetime): performance-owned MCP-stdio driver
(`bench-vectoripc-native-parity-driver.mjs`, real `agent-mcp`
initialize/tools-call timing, normalized-hash recording) plus
proposed contract `performance-fixture-contract.live-smoke.json`
(status/find25 smoke subset, per-mode health files) and harness
`{paramsJson}` plumbing are built. Validation this session: DryRun
PASS against the live contract (health declaration corrected for
per-mode `server.health.file` nesting); bounded smoke **deferred** —
cargo busy at check though both exes exist
(`task-vectoripc-fixture.exe`, `task-mcp.exe`), so the smoke is ready
to execute in the first quiet serialized window. No timing evidence
yet; ≥30% p95 unmeasured; no speedup claimed.

Bounded live smoke executed (2026-12-13T17:12-06:00 pre-check
rustcBusy=0/cargo parent idle on legacy dev app; Repetitions=1,
IdleSeconds=2 mechanics, status30/find25, ABBA L/V/V/L): **gate PASS**
— all 8 runs correct (driver equality + counts), ready 255-271 ms per
block, both vectoripc health blocks listening start/end, idle blocks
recorded (2 s, qualifying=false), token files deleted+verified
(2→0), no fixture/agent-mcp processes left. Fixes from the first
attempt en route: driver now emits `volatileFieldsNormalized`
(normalized-mode gate was false-failing), harness pre-deletes contract
token files (fixture `create_new` fail-closed on ABBA reuse), health
state search accepts `vectoripcHealth`, and bare `node` resolution
falls back to Program Files (the `.cmd` shim is unusable by
CreateProcess). **Timing anomaly — mechanics only, not parity
evidence:** vectoripc per-call medians were ~30.4 ms in this smoke vs
~0.62 ms in the first smoke attempt with the same fixture/driver
(legacy ~0.71 ms here); uniform ~30 ms quantization is consistent
with a timer-granularity/client reply-poll interaction hypothesis
(unverified), and batch wall times corroborate per-call waits. Full
B6 must record timer-resolution state, run genuinely quiet, treat
client polling waits as part of the measured system, and repeat
before any conclusion. No parity/speedup claim drawn.

Native wait root-cause (vendored `vipc_win_pipe.c:1182-1277` verified
this session; pinned vendor untouched): `vipc_channel_wait_readable()`
loops `PeekNamedPipe` then `Sleep(min(remaining, VIPC_READABLE_POLL_MS))`
(nominal 2 ms) — the in-source comment states `Sleep()` rounds up to
the system timer tick (15.625 ms at default resolution), so effective
readiness period is one tick, with prior qualification wake p50
6.7–8.2 ms / p95 14.1–15.0 ms over 300 s. Layered attribution for the
smoke anomaly is therefore: A (polling reply) ≈ reply-poll tick +
native wait tick ≈ 30 ms; B (oneshot reply) ≈ native wait tick alone
≈ 15 ms — consistent with A/B medians, still **not** a transport
speedup or adoption claim (canonical echo remains µs-scale; the tick
waits are scheduling artifacts in client/native readiness paths, and
the first smoke’s ~0.62 ms medians remain unexplained). Future
event-driven readiness (overlapped I/O / event handles) A/B belongs
in a separate safe upstream worktree with its own pin/hash review —
never by editing the pinned Task vendor in place. Full B6 remains
gated on a genuinely quiet window with per-phase timer logging.

Refined attribution (client-adapter investigation + source verified
this session): the server worker loop calls
`channel.wait_readable(READ_POLL.min(remaining))` before **every**
receive (`vectoripc_server_adapter.rs:353` → `:376`), including the
engaged/authenticated loop — a request arriving during the canonical
Peek+Sleep wait is detected up to one tick late. Client-side paths
are now exclusion-verified: `run_job` issues a single
`ch.receive(buffer, ms)` (`vector_ipc_client.rs:712`), the SDK inner
receive is one direct `vipc_channel_receive` call, canonical receive
is overlapped `ReadFile` + `WaitForSingleObject` event wait
(`vipc_win_pipe.c:594,1395-1402`), and the gate CAS `sleep(1ms)` loop
fires only on contention (uncontended sequentially). So B’s residual
~15 ms is attributed to **server readiness-poll quantization**, not
client polling or SDK slicing — subject to the v3.8 discriminating
rerun (gate sleep eliminated, production async path zero sleeps;
B exe SHA-256 `028DCCD0…4AA9A0609` superseding `0946C360…`): if B
medians persist ~15 ms with zero client sleeps, the server poll is
implicated by elimination; if they collapse sub-ms, the gate loop
was somehow in path. Either outcome is attribution only — no
transport speedup, parity, or ≥30% claim. Fix options belong to
server/canonical lanes (direct blocking receive in engaged loop vs
event-based wait_readable; D23 adjudication: no vendor change
ratified for the pinned tag).

Wave 5 readiness POC (coordinator docs + exact C source verified this
session; detached worktrees only, pinned Task vendor untouched —
`task/crates/vectoripc-sys/vendor/.../vipc_win_pipe.c` hash
`D387773A…` unchanged at check): same-HEAD (`daf0d4f`) matched native
readiness A/B — baseline Peek+Sleep poll p50 7.992 ms / p95 14.616 ms
vs overlapped-1-byte+prefetch p50 0.023 ms / p95 0.032 ms (121/121
frames each), 300 s idle 5×60 s PASS within 2%-of-core budget with
post-idle waits p50 0.025 ms / p95 0.048 ms, 192 adversarial frames +
102 cancel cases exact-order PASS, full `npm test` EXIT 0 / CTest
12/12 + installed consumers PASS (all coordinator-attributed, not
rerun by this lane). Source-verified mechanism in POC
`vipc_win_pipe.c:1304-1398`: `prefetched_valid` fastpath → Peek
fastpath → `wait_overlapped_first_byte` (overlapped 1-byte ReadFile +
event wait); byte buffered privately and drained exactly once by
receive; timeout cancels only that OVERLAPPED (25 ms settle,
byte-wins-race retained, unresolved quarantined). This is a **native
wake primitive only** — ratios (~347× median) must never be quoted as
Task throughput. Architecture §12.16 pin-incompatibility stands
(D23): adoption needs upstream commit/version + hash re-pin +
acceptance list, no local vendor patch. Performance plan unchanged:
after safe pin/ratification, same-harness three-way attribution —
polling-client+baseline-native (A), oneshot-client+baseline-native
(B), oneshot-client+event-native (C) — on the real Task fixture in a
quiet window; until then B6 stays open, ≥30% unmeasured. POC hashes moved during iteration (doc anchor `D8BB0327…`, at-check
`5D07E028…`, security-verified `BF5E7D79…`, latest Wave6-verified
`A47B7BF1…C13F` with settle-first classification: unexpected
CancelIoEx saved → IO/PHASE_CANCEL wins, only genuine
OPERATION_ABORTED or race-won byte yields reusable TIMEOUT) —
coordinator to re-anchor at pin time. Token hygiene (security F1): harness now
reads the fixture token file once post-ready and deletes it
immediately (in-memory client injection thereafter, plus finally
cleanup in `Stop-FixtureServer`); fixture-side DACL and ready-file
pipeName token-prefix exposure (F2) remain integration/security
items before shared/CI use.




Client-wake A/B protocol (recorded after source verification of the
reply-poll loop at `vector_ipc_client.rs:914-929` — `try_recv` +
`tokio::time::sleep(1ms)`, no oneshot present yet): the polling-build
`agent-mcp` exe is preserved at
`%TEMP%\parity-live\task-mcp-polling.exe` (SHA-256
`754E2BF428008ECDFF6448C577AE81EA1BA52397076F6243842BE7BD752D62AD`,
copy hash-verified identical to source) with fixture exe hash
`7127661F4DD1CAD8AC2FCCE3711363E73758671CA55D365EE7DBB6D97767249E`.
A/B repeat (only after client-adapter confirms the oneshot build is
compiled and a genuinely quiet window exists): identical temp
live-smoke contract/driver, `BENCH_MCP_EXE` selecting preserved
polling exe (A) vs rebuilt oneshot exe (B), Repetitions≥3 ABBA-style
alternation if exe swap allows without rebuilds between phases,
IdleSeconds=2 mechanics (300 s qualifying idle stays separately
gated), timer-resolution state recorded in the run log, per-call
median/p95 compared **within the vectoripc arm only** to isolate
client wake overhead from native pipe cost. Until that A/B runs, the
~30 ms vs ~0.62 ms smoke discrepancy remains an unverified
timer-quantization hypothesis — not a parity finding in either
direction, and no speedup claim is made.

A/B executed (2026-12-13T17:27-17:28-06:00; rustcBusy=0 at both phase
starts, cargo parent idle on legacy dev app, integration holding
builds, serialized fixture, Repetitions=1/IdleSeconds=2 mechanics —
**not** parity-grade): A = preserved polling exe
(`754E2BF4…752D62AD`, via `BENCH_MCP_EXE`), B = rebuilt feature-on
oneshot exe (`0946C360…7525D48`, client-adapter confirmed). Both
phases: exit 0, correctness gate PASS, 8/8 runs correct, ready
252-274 ms/block, vectoripc health listening start/end, idle blocks
recorded (2 s, qualifying=false), token files cleaned (2→0 each
phase), no fixture processes left. Vectoripc-arm medians (median of
2 rep medians): status A 30,448.8 µs → B 15,092.7 µs; find25 A
30,482.3 µs → B 15,114.3 µs (≈−50% each); p95 status 31,168.8 →
16,315.1 µs, find25 31,432.4 → 15,981.8 µs. Legacy control stable:
status 695.6 → 732.5 µs, find25 849.6 → 789.8 µs. Timer resolution
queried pre-A via `NtQueryTimerResolution`: min 15.625 ms / current
0.5 ms / max 1 ms (query-time only). Interpretation limits: removing
the reply-poll layer halved the observed quantization but a uniform
~15 ms per-call component remains in the vectoripc arm (one-tick
scale, unattributed — candidate remaining sleep/poll inside
client/worker/SDK receive paths, **not** measured native pipe time);
the first smoke’s ~0.62 ms vectoripc medians were pre-fix runs with
correctness gate failed on the volatile-field check and remain
unexplained by this A/B. No transport speedup, parity, or ≥30% p95
conclusion is drawn; full B6 still requires genuinely-quiet-window
repeats with timer state logged per phase.


Wake-probe evidence (coordinator `reply_wake_probe.rs` inspected +
client source verified this session; coordinator files untouched):
48 alternating scheduling-only trials (no native pipe) — polling
(`mpsc try_recv` + `tokio::time::sleep(1ms)`) p50 14.7685 ms /
p95 15.4552 ms vs event-driven oneshot p50 0.1799 ms / p95 0.9963 ms
(coordinator-attributed; probe prints `CLIENT_REPLY_WAKE_ONLY`).
Current `vector_ipc_client.rs` has landed the oneshot reply wait
(`Job.reply: oneshot::Sender` :572, channel :889,
`timeout_at(deadline, reply_rx)` :918-933 with poison-on-close/timeout
and no replay preserved; client-adapter confirms compiled
feature-on build + 33/33 tests + strict Clippy, attributed). This
proves the wake mechanism in isolation only: the ~82× probe median
ratio is **not** a transport speedup, and attributing the B6 smoke
~30 ms to polling still requires the reserved A/B on the real
fixture (preserved polling exe SHA-256 `754E2BF4…752D62AD` vs rebuilt
feature-on exe hashed at window time; current target exe still hashes
identical to the polling build at check). No timing claim upgraded.




Wave 4 update (both reseeds + `coordinator-native-health-contract`
latest + `h6_sla.rs` inspected this session; coordinator files
untouched): H6 hard-budget measurements are **synthetic-dispatcher OS
timing, not Task benchmark evidence** — revoked listener with 4 engaged
channels max 262.55 ms ≤300 ms, 4-engaged idle disable max 260.69 ms
≤600 ms, no-client disable max 0.14 ms, bounded 2700 ms dispatch
disable 2700.69 ms ≤3500 ms with no stale reply, two-byte
partial-header busy disable 2957.40 ms ≤3500 ms with no dispatch
(coordinator-attributed, fixture now 71 pass/0 fail/1 ignored +
strict Clippy). These must not
be substituted for B6 production parity timings under real load.
CAS terminal publication re-verified in current `health.rs`
(`claim_terminal` AcqRel into `PUBLISHING_TERMINAL`, sole winner writes
reason/native codes then Release-publishes final phase; snapshot
Acquire-first masks terminal fields until final — with the sentinel
nuance that `from_raw(5)` reads Failed during reservation, flagged
previously). Live-smoke recheck this session: both exes present
(fixture 2026-12-13 16:49, agent-mcp 15:58 feature-on per integration
smoke), DryRun PASS, but cargo busy=2 at check (coordinator H6 builds
active) — smoke remains deferred to the first quiet serialized window
so as not to distort H6 timings. No timing evidence yet; ≥30% p95
unmeasured; B4/B6/B8/release remain open.








Coordinator Phase 2 (`coordinator/phase2-execution-20261213`) approves
opt-in isolated experimental integration only — release/default adoption is
explicitly **not** approved. The synthetic results above are **calibration
(context for fixture design) only** and support no speedup claim against
Task's pipe, per architecture §7.1's cycle break: opt-in wiring →
parity fixture → performance measurement → acceptance/default decision.

Dependency chain for this lane: integration (sole wiring owner) publishes
a fixture-ready signal for an isolated fixture that runs **legacy and
VectorIPC modes against the same `execute()` dispatcher seam**
(`agent_bridge.rs:419-441` reused verbatim; adapters own only
framing/correlation/deadlines/generation) with a deterministic dataset —
then performance measures, then acceptance adjudicates. Contract asked of
integration: shared `performance/phase2-fixture-contract` (exact per-mode
commands, feature flags `vectoripc` default OFF, endpoint isolation for
the `task.snapshot` singleton, dataset seed/generation, ready/shutdown
signals, process identifiers for CPU/memory sampling).

Measurement matrix once the fixture exists (all reps published, modes
interleaved in repeated blocks, same generation):

| Dimension | Legacy (Task pipe) | VectorIPC |
|---|---|---|
| Workloads | `status`; `findProcesses` 25/100-row; `inspectProcess`; bounded `recentHistory`; `uiStatus`; valid size sweep within 12 KiB/128 KiB caps; serializer-only JSON baseline | identical payloads/dispatch |
| Lifecycle | per-request attach (cold inherent, retry + 6 s deadline); cold attach reported separately; no warm mode exists | cold attach (connect + first status) separately; warm persistent; reconnect; 1/2/4 concurrent channels (max 4) |
| Metrics | latency p50/p95/p99 + mean/wall (stated warmup/n), payload bytes, process CPU deltas, working-set/private-bytes (idle/warm/end), idle CPU/memory over bounded window | identical |
| Correctness | response equality vs in-process `execute()` results (echo memcmp insufficient), token success path, caps enforced | identical |

`openView`/`focusProcess` are excluded from latency claims unless the
fixture's UI seam is deterministic and equal in both modes. If the fixture
shows no improvement (or a regression), that is the report — no
cherry-picked repetitions, no invented speedups. Outputs stay in this
lane's owned paths (`bench-vectoripc-native*` parity extension +
`performance*` docs/JSON).

## Adoption gate — what would justify adopting VectorIPC for Task's agent pipe

This suite can only establish the **native transport ceiling** and its
reproducibility. Adoption is justified only when **all** of the following
hold; until then the recommendation is *defer* (keep legacy pipe as default):

1. **Reproducibility here:** native aggregates reproduce the baseline JSON
   within the stated bands on exact payloads (especially 0 B–1 KiB, the
   Task-relevant range under the 12 KiB request cap), with no
   `drift-review` rows unexplained by a serial rerun. **Met** by the
   current-session run above (all `within-1.25x`). Note the webview lane's
   adoption bar (webview/decision v1): VectorIPC for the external
   agent-mcp↔Task boundary only on **≥30 % p95 gain at equal correctness
   and no connect regression** — that bar applies to the production-
   equivalent fixture in (2), comparing VectorIPC vs the existing Task
   pipe; same-transport reproduction (ratios ≈0.85–1.00 above) neither
   meets nor evidences it.
2. **Real-stack parity:** the Rust sys/SDK + server/client adapters pass
   contract tests carrying the *actual* JSON payloads (status, bounded
   process pages, history ranges) under the 12 KiB/128 KiB caps, token
   handshake, finite timeouts, and frozen ops — measured end-to-end (raw
   transport vs JSON encode/decode vs whole operation), warm persistent
   *and* cold attach, including concurrent consumers (one reader/one writer
   per channel).
3. **Idle/sustained cost:** qualifying readiness-idle evidence (canonical
   300 s methodology) plus sustained-load CPU/working-set within Task's
   footprint constraints; tail latency (p95/p99, incl. the timer-tick
   readiness caveat) acceptable for the telemetry use case.
4. **Acceptance:** `acceptance` peer's independent serial rerun agrees;
   no duplicate sampler/recorder, no live-Task or browser regression.

If the native ceiling itself were slower than the baseline transport at
equivalent payloads, that would be published as a negative recommendation —
no speedups are claimed in advance.

## Limitations

- Single host / single Windows session / separate helper per run;
  scheduler and concurrent swarm-peer load shift µs-scale results.
- Parent-only CPU is an under-count (bench + helper CPU excluded);
  allocations are not instrumented by the canonical benches.
- Short `-IncludeIdle` runs are informational: Windows CPU accounting is
  tick-quantised and the canonical bench's own docs require long windows
  for a meaningful bound. Upstream `main()` also rejects `argc>5`, so the
  cpu-budget argument is unreachable and is never passed.
- `vipc_channel_wait_readable()` wake latency is bounded by the system
  timer tick (see above); a sub-tick design would need a different
  mechanism, not a tighter poll constant.
- Exact-payload comparison vs baseline says nothing about Task JSON
  semantics, auth handshake cost, or Tauri/WebView behaviour.

## Wave 8 fixture hygiene + Wave 9 candidate-stage coordination (2026-12-13, performance lane)

Assignment `swt_b_23c7a8ec6b9ed9df20a056f1a3856e2b45ab0434` (Wave 8). Owned path only:
`task/scripts/bench-vectoripc-native-parity.ps1`, SHA256
`BDE0F3C189699C82DDBBBDE5BB43CD62B677F8DDDD442707A3F186F27A900D47`
(pre-edit `5B0E445C…`). Pinned Task vendor unchanged:
`task/crates/vectoripc-sys/vendor/src/platform/win/vipc_win_pipe.c` SHA256
`D387773A6FF510A866D5D4C3C1C768DE4E7B19B359C67A8D161664AEB4DEF1EE`.
No repin/release/tag/push, no live Task restart, legacy remains default.

Hygiene implemented (security F1–F3, harness side):

- Per-run unique scratch root `%TEMP%\vipc-parity-<guid32>` created in the main
  try block; owner-only ACL attempted via `icacls /inheritance:r /grant:r
  <user>:(OI)(CI)F`, outcome recorded as `contract.benchScratch.aclRestricted`.
- TEMP contracts without a declared `cwd` get unique per-block workdirs
  `run-<mode>-<guid8>` inside the scratch root. Relative metadata paths
  (ready/token/pid/health/legacy-pipe) resolve against the fixture working
  directory; rooted paths keep contract resolution (identical behavior when
  workdir == contract dir).
- Ready metadata and legacy-pipe metadata files are deleted immediately after
  parse (values retained in memory only; legacy pipe names can embed a token
  fragment). Token files are read-once-then-deleted on every path, including
  the workload/idle fallbacks (in-memory `tokenValue` preferred in idle);
  `Stop-FixtureServer` re-attempts token/ready/legacy-pipe/log cleanup.
- Server/hold logs and driver outputs live only in the scratch root.
  The `finally` block deletes driver temps, then removes the scratch tree only
  when the leaf matches `vipc-parity-[0-9a-f]{32}` and the root is under TEMP.
- Metadata parent dirs under TEMP get best-effort owner-only ACL restriction.
  Fixture-side owner-only DACL remains defense-in-depth for the fixture lane
  (security-review owns that note; not edited here).

Validation (exact):

- `-TestParse` exit 0 (11 PASS lines; aggregation logic only).
- `-DryRun -ContractJson %TEMP%\parity-live\contract.json` exit 0
  (`VALID (no process was started)`; ABBA×3 sequence printed).
- Smoke attempt 1, 2026-12-13T19:25:36-06:00: **SKIPPED** — rustcBusy=1 at the
  per-phase gate; zero fixture/driver processes started.
- Smoke attempt 2, quiet at 19:26:06-06:00
  (`NtQueryTimerResolution`: min 15.625 ms, cur 0.5 ms, max 1 ms): harness
  exit 1, `Start-Process` file-not-found at the fixture launch because
  `task/src-tauri/target/debug/task-vectoripc-fixture.exe` no longer existed
  (present with SHA256 `322BCF39…` at 19:24:47, missing by 19:26 — mid-relink).
  Fail-closed as designed; cleanup verified: scratch leftovers 0,
  fixtureRunning 0 — despite the throw, the finally cleanup ran.
- Bounded 300 s wait to 19:31:24-06:00: fixture exe still missing
  (glob `**/task-vectoripc-fixture.exe` under `task/src-tauri/target`: none;
  only stale `.d`/`.pdb` artifacts). Builds active again by 19:31:36
  (rustc=4, cargo=1). Pre-existing stale `%TEMP%\parity-live` metadata from
  pre-Wave8 runs remains on disk (ready=2, legacy-pipe=1, token=0); the next
  wrapper attempt deletes stale `fixture-*` metadata before starting, and the
  new harness deletes ready/legacy metadata in-run. Live Task process
  (pid 11488, started 19:24:21) exited on its own by the 19:25:36 check;
  it was not disturbed, killed, or restarted by this lane.

Wave 9 candidate stage (coordinator-attributed, read-only check by performance):

- Isolated stage `W:\Dev\task-vipc-014-YZYLJp` exists, from immutable local
  candidate branch `candidate/vectoripc-0.1.4-event-readiness`, commit
  `ed040a3863985b13ce25989210472b4cab96bea7` (never an official tag).
  Native C SHA256 `0ED3FB02DCE683BF9F645DAC5CA024A20A8AF57EC7A31D2773F8A17048D49727`;
  header SHA256 `C89F57E50396EB5A594332E2A6DB65545799A5E491A8E8D3F33E6CD51D437441`.
- At the 19:31:36 check the stage fixture exe was absent (integration owns the
  real fixture build) while a stage agent-mcp exe was present. Main-workspace
  agent-mcp target hashes churned across the session (`028DCCD0…` v3.8 →
  `0A34C0CF…` v3.9 → `2086FA45…` latest client-adapter note, client source
  unchanged `7DCCD31C…`); hashes must be re-recorded at window open.
- Protocol: continue pinned-baseline evidence first when integration restores
  the pinned fixture exe and a genuinely quiet serialized window is signaled;
  then matched candidate ABBA in the same overlay design (separate binary
  paths per arm, exact build hashes, normalized equality, serialized
  `task.snapshot` with no endpoint overlap, Repetitions≥3, true 300 s app
  idle, CPU/memory sampled, allocations null until instrumented). A smoke is
  never B6 evidence; the ≥30 % p95 adoption gate remains unmeasured.

### Wave 10 dataset provenance (integration/wave10-dataset-v1, adopted)

Integration's new same-snapshot parity test passes feature-on 26/26 (legacy
pipe vs production adapter, same session/Monitor/snapshot sequence; status and
findProcesses equal modulo `snapshotAgeMs` only — the sole diagnosed delta,
e.g. 54 vs 66 ms, after an exact-compare version failed honestly first).
Adopted contract terms for live arms: dataset mode `live-same-sequence`
(fingerprint null/live — the frozen `2764c488…` fingerprint is **not** borrowed
for the live dataset), `volatileKeys=[snapshotAgeMs]`, per-sample-pair
sequence-equality gate (retry on rollover), digest = parse → remove
`snapshotAgeMs` → compact sorted canonical → SHA256. Frozen-template arms keep
domain canonical-bytes digests separately. Allocations remain unsupported/null.

Driver-v2 mapping: the temp live contract now declares
`benchEquality=normalized` + `benchVolatileKeys=[snapshotAgeMs]` per workload
(control keys stripped from tool arguments). `sequence` is retained in the
digest so per-sample digests group by snapshot sequence for cross-arm pairing;
parityClaim stays conformance-only for live data. Full ABBA Rep≥3 + 300 s
remains gated on the quiet serialized window; the in-crate parity test is
correctness evidence, not B6 timing.

### Wave 11 — isolated candidate p95 attribution (offline analysis, 2026-12-14)

Inputs (verified, not release): coordinator report
`coordinator-b6-engaged-parity-wave10-20261214.md`; comparator
`task/scripts/compare-vectoripc-parity-artifacts.mjs` (SHA256 `74046A18…`);
`%TEMP%\task-vipc-pinned-wave11-reps3.json` (SHA256 `78F5B3E9…`, 136247 B) and
`%TEMP%\task-vipc-candidate-wave11-reps3.json` (SHA256 `54819B11…`, 136242 B);
comparator report `%TEMP%\task-vipc-controlled-comparison-wave11.json`
(SHA256 `6AB28C6B…`). Both builds: 24 runs, failures [], gate PASS,
all 600 requests successful (180 status + 120 find per mode), typed/malformed
0, `parityClaim=conformance-only`, cross-transport equality unverified (live).
Owned analysis: `task/scripts/bench-vectoripc-native-wave11-analysis.mjs`
(SHA256 `1292BD7B…`, `node --check` exit 0) →
`performance-wave11-analysis.json` (SHA256 `8D57C214…`, analysis exit 0).
Candidate is isolated LOCAL 0.1.4 commit
`ed040a3863985b13ce25989210472b4cab96bea7` via stage
`W:\Dev\task-vipc-014-YZYLJp`, never an official tag; shipping pin stays 0.1.3.

Median-of-rep p95 (µs table in analysis JSON `attributionRows`):

| Workload | Pinned legacy | Pinned native | Candidate legacy | Candidate native | Legacy drift |
|---|---:|---:|---:|---:|---:|
| status | 1628.9 | 15757.1 | 1947.9 | 1474.1 | +19.6% |
| findProcesses-25 | 3912.5 | 15988.5 | 4777.3 | 4053.3 | +22.1% |

Attribution:

- **Native wait (pinned floor):** pinned native p50 is workload-independent
  (status 15192.8 µs, find 15043.4 µs) with tight status rep spread (2.6%) —
  the tick-rounded readiness poll. Pinned→candidate native Δp95: status
  −14283.0 µs (−90.6%), find −11935.2 µs (−74.6%). This delta is an
  upper-bound estimate of the readiness-wait component (drift-confounded).
- **Candidate fixed per-call floor:** candidate native status p95 1474.1 µs
  (p50 1132.4 µs) sits **below** its own legacy control (1947.9 µs, −24.3%):
  persistent channel avoids legacy per-request pipe attach/auth per call.
  The beat-legacy margin (−473.7 µs status, −724.0 µs find) bounds avoided
  attach cost minus persistent-path overhead (client scheduling/channel
  wake, framed receive, MCP stdio JSON framing in Node+agent-mcp, minimal
  Task dispatch). Native wake primitive (~0.02 ms class) bounds transport
  readiness far below this floor — the remaining ~1.1–1.5 ms is
  adapter/client/dispatch/stdio work, not native waiting.
- **Process-search dispatcher + serialization (transport-common):**
  candidate native find−status Δp95 = +2579.2 µs (p50 +1851.1 µs); candidate
  legacy find−status Δp95 = +2829.5 µs. The marginal search/snapshot-scan +
  ≤25-row serialization cost is essentially transport-independent; the
  native path does not add measurable marginal search cost over legacy.
- **Client scheduling CPU:** sampled server CPU/invocation drops pinned
  native status 0.0182 s → candidate 0.0026 s (200 ms polling, under-sampled
  on short calls — directional only). Attach (spawn→initialize) is
  transport-independent ~17–20 ms with isolated outliers (62 ms, 102 ms).
- **Unmeasured here:** allocations and driver client-CPU are null in the
  artifacts and `responseBytesMedian` recorded 0, so byte-level serialization
  attribution uses the latency marginal only. UI/WebView overhead is not in
  these headless artifacts (no uiStatus workload) — no UI claim. One pinned
  find rep p95 spiked to 26383.2 µs (spread 67.3%) vs 2.6% status spread.
- **Gate arithmetic (not adoption):** candidate vs own-legacy p95
  improvement is 24.3% (status) / 15.2% (find) — the ≥30% gate is **not met**
  on either workload. Control-adjusted candidate-vs-pinned-native gains
  (92.2% / 79.2%) measure readiness-mechanism removal, not the adoption gate.

Next discriminators (separate follow-up, quiet window): vary find limit
1/5/25/100 to split scan vs row-serialization; single-row inspectProcess
control; driver/agent-mcp internal phase timestamps behind env flags
(lock/channel/stdio/dispatch splits); back-to-back reps3 in one window to
shrink drift. No B6/adoption claim from this analysis.

### Wave 12 — frozen dispatcher p95 attribution (offline, 2026-12-14)

Input verified: `%TEMP%\task-vipc-w12-hardening-frozen-abba3.json` SHA256
`7607BCC2D8ECB5EB2CFD54C2091BA43BCEB5D4A75BCD8BA2CD137B99EA999BD2`
(351445 B), schema `vectoripc-parity-performance/1`, gate PASS, failures [],
`crossTransportResponseEqualityVerified=true`, reps=3, dataset frozen,
seed `frozen-snapshot-424242`, 48 runs / 1080 samples. Exact digests are
single-valued per workload and cross-arm equal (status `4f247c07…ce02`,
find `5dd400b0…660e8`, inspect `643a2045…ab8be`, history `ec4d8f05…21d`) —
full exact-content parity at this fixture, unlike Wave11 live conformance.
Stage fixture `W:\Dev\task-vipc-014-WjIWAA\src-tauri\target\debug\task-vectoripc-fixture.exe`
SHA256 `DC523C28…5662`; stage client observed in the active run
`agent-mcp\target\debug\task-mcp.exe` SHA256 `A7E72438…69A13E5` (ABBA3's own
client exe is not recorded in its contract block — provenance gap to close at
rerun). SRW-locked native source `W:\Dev\vectoripc-w11-handle-safe\src\platform\win\vipc_win_pipe.c`
SHA256 `05007D5BA7F4D7BFD5DE6BAF1A962394E1E6DB1057A4CEAA3D5049BFA6889A76`.
Per architecture §12.23 the SRW lease is verified only in that uncommitted
`05007D5B` state (committed `ed040a3…`/`0ED3FB02…` lacks SRW); promotion gate
G1–G8 applies, no version assigned, no re-pin/default/release authorized.

Owned offline analysis (coordinator comparator/benchmark/ps1/driver files not
modified): `task/scripts/bench-vectoripc-native-wave12-analysis.mjs` SHA256
`EAACC933…499E` (`node --check` exit 0) →
`performance-wave12-analysis-v2.json` SHA256 `2C77C70A…DEF7` (exit 0);
v1 without warmup sensitivity was `8D57C214…` predecessor in Wave11 form —
Wave12 v1 output `performance-wave12-analysis.json` is superseded by v2.

Gate table — native vs legacy improvement % (median-of-rep aggregates):

| Workload | p50 | p95 | p99 | p95 gate ≥30%? | Warmup-excluded pooled p95 sensitivity |
|---|---:|---:|---:|---|---:|
| status | 18.5% | 28.2% (1597.1 vs 2224.1 µs) | 31.4% | No (near) | 32.4% |
| findProcesses proc-01 | 3.6% | 14.6% (2492.4 vs 2916.9 µs) | 14.6% | No | 21.2% |
| inspectProcess pid5119 | 8.1% | 9.5% (1983.1 vs 2191.2 µs) | 9.5% | No | 20.0% |
| recentHistory limit1 | 13.7% | 31.0% (1970.7 vs 2855.7 µs) | 31.0% | Arithmetic only | 33.5% |

Attribution:

- **First-sample / warm-pickup scheduling dominates the tail.** Median
  first-sample inflation vs rest is 1353–1862 µs (legacy) and 1419–2059 µs
  (vectoripc) on every workload — spawn→initialize aftermath, first channel
  pickup/attach, and first-touch dispatcher caches inside each driver batch.
  Post-hoc warmup-excluded pooled p95 sensitivity lifts every workload
  (status crosses 30% arithmetically) — sensitivity only, **not** gate
  evidence (different estimator, post-hoc exclusion). The honest fix is a
  disclosed untimed warmup call in the driver before timed samples (same for
  both arms, counts disclosed), implemented at the next safe window; editing
  the driver while the coordinator's frozen run was in flight (fixture
  pid 52788 + client pid 50216 observed 13:12:39-06:00, drained by 13:18)
  would have perturbed that run's provenance, so it was deferred.
- **Dispatcher marginals vs status (p95 µs):** find +692.9 legacy / +895.3
  vectoripc; inspect −32.9 legacy / +386.0 vectoripc; history +631.6 legacy /
  +373.7 vectoripc. Search/serialization marginals are largely
  transport-common (find/history); inspect's native-only marginal is the
  anomaly to chase (framing/serialization copies on the native inspect path
  vs noise — per-rep spreads are 33–120%, so treat as hypothesis, not fact).
- **Client gate/queue/send/receive split is unmeasured in ABBA3:** phase
  medians are null (TASK_MCP_PHASE_TIMING was off); allocations and client
  CPU are null and responseBytesMedian recorded 0. The flag-on discriminating
  run (driver already emits phaseTimingMediansUs) is the next measurement.
- **Windows scheduling / estimator caution:** per-rep p95 spreads are
  32.5–120.1% of median and pooled p95s exceed median-of-rep p95s by
  ~25–31% (legacy status pooled 2819.1 vs aggregate 2224.1 µs) — debug-build
  fixture + small N (6 blocks/mode). Status at 28.2% is inside drift noise
  of the gate; find/inspect gaps are not.
- Ranked levers for the ≥30% gate: (1) warmup-call hygiene (measurement,
  both arms); (2) client send/recv wake scheduling once phase stamps exist
  (warm persistent send should be µs-class; first-call pickup is the tail);
  (3) native inspect-path serialization/framing copies (server-adapter lane);
  (4) find scan/serialization shaping — lifts both arms, closes % gap only
  via legacy attach amortization, so ranked last for the gate specifically.

Blockers: no performance rerun executed — coordinator frozen run in flight at
analysis start and cargo dev-app parent still present (cargo=1 at 13:18);
matched frozen ABBA with phase timing + warmup calls + per-arm binary hashes
recorded is owed at a quiet serialized window. No B6/adoption claim: only
recentHistory meets the ≥30% arithmetic on the headline estimator.

#### Wave 12 follow-up — idle300 verified, warmup toggle landed, rerun gated

Coordinator dual 300 s engaged test verified from artifact
`%TEMP%\task-vipc-w12-hardening-frozen-idle300.json` SHA256
`5897C813DAAF79022794023F9E54AEF442A244CE1BCF1CB75038672E875B933B`:
gate PASS, failures [], exact frozen parity true; legacy wall 300474 ms /
vectoripc 300797 ms, 60/60 heartbeats each, `engagedAuthenticated=true`,
`qualifying=true`, proofReadFailures 0, server+MCP CPU sampled both arms.
This closes the engaged-300s evidence item for the stage build; it does not
close the ≥30% p95 gate (see table above) or any release gate
(audit reported 5 green / 7 blocked, attributed to coordinator).

Driver warmup implemented in owned
`task/scripts/bench-vectoripc-native-parity-driver.mjs` SHA256
`E5CFDE44C8F44DFC3FFF1E78794D23148717121EB8FBAA21B834CEA50348AADB`
(pre-edit `53D95DD9…`; `node --check` exit 0): `BENCH_DRIVER_WARMUP_CALLS`
(default 0 = prior behavior) issues that many untimed calls before the timed
loop, counts completions, skips the corresponding successful phase stamps
during alignment, adjusts the phase-coherence expectation, and discloses
`warmupCallsRequested/Completed` in the driver doc. Frozen digest indexing
is unaffected (warmup is outside the timed/sampled indices).

Matched frozen ABBA rerun (Rep3, warmup=1, `TASK_MCP_PHASE_TIMING=1`, stage
fixture `DC523C28…` + stage client `A7E72438…`, contract
`%TEMP%\task-vipc-w12-hardening-frozen-parity-fixed.json` SHA
`8a8d6606…a754`) was **not executed**: bounded 240 s wait ended 13:23:53-06:00
rustc=0/cargo=2/fixture=2 with zero processes started by performance; a
coordinator/integration frozen run (fixture pid 14084 + client pid 59016
since 13:20:19) and a stage cargo test (pid 48252 since 13:23:18) were active,
plus the user's dev-app cargo parent (pid 38196 since 12:36:55). Warmup-on
p50/p95/p99 + phase medians remain owed at a genuinely quiet serialized
window. No ≥30% claim is made from the warmup-excluded sensitivity.
