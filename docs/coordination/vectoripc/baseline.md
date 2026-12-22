# Task × VectorIPC — reproducible IPC baseline (lane: baseline)

Date: 2026-12-13 · Member: `baseline` · Task: `swt_b_be8ab392d0b4e6004e6079c2e1217e1336bc47ad`
Owned writes only: `task/scripts/bench-vectoripc-baseline.mjs`,
`task/docs/coordination/vectoripc/baseline.md`, `baseline-results-*.json`.
No production edits. No live Task restart. No browser/WebView test. Canonical
`vector-ipc/` treated read-only (isolated CMake build under `%TEMP%`).

## 0. Verdict in one paragraph

**Superseded by §8 (2026-12-13 reseed): Task production code now contains
default-OFF VectorIPC wiring, but the legacy transport remains the default,
full production acceptance is NOT CERTIFIED, and no speedup claim is made.**
The §4 numbers are the canonical VectorIPC v0.1.3 native transport measured
in isolation (separate helper process, one persistent channel, echo payloads
verified in-bench) — a *transport floor*, never a Task comparison. §8 adds
the missing legacy side: a real per-request-attach fixture over the exact
legacy wire with frozen parity shapes. Neither was run against live Task.

## 1. Current Task transport (source-backed, read-only audit)

| Surface | Mechanism | Source |
|---|---|---|
| Webview → sampler | Tauri `invoke("get_process_snapshot_delta", {sequence})`; fallback `invoke("get_snapshot_since", {sequence})` only after an unsupported-command error. Non-overlapping (`busy` ref), suspended-page polls skipped. Browser preview (`!nativeRuntime`, `__TAURI_INTERNALS__` absent) uses a synthetic `samplePreview()`, explicitly "Never used by native mode". | `task/src/hooks/use-monitor.ts:9,70-141` |
| Sampler → webview | Rust collector thread publishes immutable snapshots through a short `Arc` lock; sequence-aware IPC avoids re-sending the identical snapshot; frontend reconciliation reuses unchanged row objects (structural sharing, not a wire delta protocol by itself). | `task/STYLE_GUIDE.md:48-50` |
| Sampler topology | Same process as Tauri. "A separate recovery/broker process is not yet implemented." "Shared-memory transport, ETW events and driver diagnostics remain future work, not shipped claims." | `task/STYLE_GUIDE.md:56-58` |
| Agent pipe (opt-in) | `\\.\pipe\task-agent-{pid}-{token[..16]}`, Tokio `NamedPipeServer`/`ServerOptions` + `PipeDescriptor::for_current_user()`; 32 CSPRNG bytes → 64-hex token per enable; no listener/thread when disabled; closing/revoking drops the session. Wire: JSON `{version:1, token, method, params}`, u32-LE length prefix, request ≤ 12 288 B, response ≤ 131 072 B; methods `status, findProcesses, inspectProcess, recentHistory, openView, focusProcess, uiStatus`. | `task/src-tauri/src/agent_bridge.rs:1-3,264-309` (framing/caps per peer `task-audit` + `security-review` reads of `:430,549-651,695`) |
| Agent client attach | Per-request attach (coordinator brief): connect per request, u32-LE + JSON, 6 s total deadline, attach-only retry 6×/20 ms on busy/not-found. **There is no warm reusable Task-pipe transport to benchmark as-is** — cold attach is part of every production-equivalent request. | coordinator brief 2026-12-13; client in `agent-mcp` (see task-audit) |
| VectorIPC in Task | **Superseded — see §8.** At first audit: none. Current source: default-OFF Cargo feature wiring exists in both crates (`src-tauri/Cargo.toml:70,92-93`, `agent-mcp/Cargo.toml:8,11`; `lib.rs:3-4,194-215`; `agent-mcp/src/main.rs:6-9,87-113,209-227`), legacy remains default, and a dual-bind defect (F1) is confirmed open. | §8 audit below with file:line |

Existing Task data-plane benches (already in-tree, not created here):
`task/scripts/bench-data.mjs` (sort/index/reconcile over synthetic rows;
header: "measures Node.js algorithms, NOT WebView2 p99"),
`bench-process-delta-apply.mjs`, `bench-reconcile.mjs`. Run outcomedata is
recorded in §4.3 — these measure frontend algorithms, **not** IPC.

## 2. Canonical VectorIPC contract used for the fixture

Source: `/vector-ipc` @ `daf0d4f955b30fa6786181642caa036e3dc81b7d`, package 0.1.3,
working tree dirty (3 entries at capture — see JSON `environment.vectoripc`).

- Wire `VIPC/1.0`: fixed **32-byte** little-endian header
  (`vipc_protocol.h:11-17`); max payload **16 MiB**; application operations
  start at `VIPC_APP_OPERATION_MIN = 0x100` (`0x00..0xFF` reserved).
- Endpoint: token `[A-Za-z0-9._-]{1..80}` mapped to
  `\\.\pipe\VectorIPC.<windows-session-id>.<endpoint>`; current-user-only DACL,
  `PIPE_REJECT_REMOTE_CLIENTS`, client `SECURITY_SQOS_PRESENT |
  SECURITY_IDENTIFICATION`; peer PID/session exposed, **no application token
  in the transport** (`vipc.h`, `AGENTS.md` Security §, README Security Model).
- Channel: max one concurrent reader + one writer (`VIPC_ERR_BUSY` otherwise);
  every blocking op takes a finite timeout; malformed frames fail closed;
  uncertain cancellation poisons the channel (`AGENTS.md` rules 6–10).
- Security delta vs Task pipe (security-review lane, agreed): Task = per-enable
  256-bit token + SYSTEM+current-user DACL + 12 KiB/128 KiB product caps;
  VectorIPC = deterministic session-scoped endpoint, no SYSTEM ACE, no token,
  16 MiB wire cap. **An adapter must not silently drop the Task token** (keep it
  in an application handshake above VectorIPC), must keep the 12 KiB/128 KiB
  product caps (map `VIPC_ERR_BUFFER_TOO_SMALL` to an app error; never allocate
  16 MiB from an untrusted header), and must decide the SYSTEM-ACE question
  explicitly. This lane freezes none of that; task-audit §8.5/§11 own the
  proposal (`task.snapshot` endpoint, ops `0x100..0x106`, quoted as *proposed,
  not frozen*). Update: the architecture lane has since recorded preliminary
  decisions (shared `architecture/freeze-decisions-pending-vipc-audit`):
  drop SYSTEM ACE for the VectorIPC lane, SQOS identification canonical,
  env selection corrected to explicit `TASK_MCP_TRANSPORT=legacy|vectoripc`
  (unset ⇒ legacy; `TASK_MCP_VIPC_ENDPOINT` required in vectoripc mode with no
  default; `TASK_MCP_PIPE` legacy-only; cross-mode vars set ⇒ NOT_CONFIGURED,
  no silent fallback — shared `architecture/env-and-correlation-decision`),
  token stays in the
  per-request JSON envelope with no hello op, peer pid/session is telemetry
  only. Final freeze still withheld pending the vipc-audit canonical-ABI gate;
  baseline numbers above do not depend on any of these decisions.

## 3. Harness (this lane's deliverable)

`task/scripts/bench-vectoripc-baseline.mjs` (run `node --check` clean):

```powershell
# full isolated build + ping x2 + matrix x1 (first run, superseded medians, kept as repeat evidence)
node task/scripts/bench-vectoripc-baseline.mjs --runs 2 --matrix-runs 1 --keep-build
# authoritative rerun against the same isolated build (3 ping runs) + Task data-plane bench
node task/scripts/bench-vectoripc-baseline.mjs --skip-build --build-dir %TEMP%\task-vectoripc-baseline-gAcuOB --runs 3 --matrix-runs 1 --task-data
```

- Isolated `mkdtemp` build dir; CMake `Visual Studio 17 2022`, x64, Release;
  `VIPC_BUILD_TESTS=OFF, VIPC_BUILD_BENCHMARKS=ON, VIPC_BUILD_EXTERNALOBJECT=OFF,
  VIPC_BUILD_CPP_TESTS=OFF` (ExternalObject OFF also avoids the ESABI
  FetchContent network fetch). `vector-ipc/build` is never written.
- Artifacts (authoritative run): `vectoripc_ping_bench.exe` 32 768 B,
  `vectoripc_matrix_bench.exe` 30 720 B, `vectoripc.lib` 63 132 B.
  Full SHA-256 digests are in JSON `build.artifacts` (not transcribed here).
- Correctness gate: both canonical benches verify every echoed payload with
  `memcmp` and exit non-zero on any mismatch
  (`ping_bench.c:295-305`, `matrix_bench.c:223-234`); the harness additionally
  requires exit 0 and parses every case line. All runs below passed.
- Results JSON schema (join key for the performance lane = `payloadBytes`):
  `ping.runs[].cases[] = {label,n,meanUs,p50Us,medianUs,p95Us,p99Us:null,
  roundTripsPerSec,duplexMiBPerSec}`, `matrix.runs[].cases[] = {payloadBytes,n,
  meanUs,p50Us,medianUs,p95Us,p99Us,maxUs,roundTripsPerSec,duplexMiBPerSec}`,
  summaries `*MedianOfRunMedians*`. `p50Us` is aliased to the bench's emitted
  `median` (not separately measured); ping emits no p99 (`null`, not invented).

## 4. Measured results (2026-12-13, this host)

Environment (verbatim in JSON): AMD Ryzen 9 5900X (24 logical), Windows 11 Pro
10.0.22631, Node v24.21.0, CMake 4.4.4, MSVC 19.44.35230 x64 (`cl` probe),
VS2022 generator, Release x64. Competing load was not controlled beyond
"no other bench running" (performance lane was asked to hold heavy runs);
treat sub-20 µs figures as scheduler-sensitive, exactly as canonical
`docs/BENCHMARKS.md` warns.

### 4.1 ping_bench — cold + warm persistent (authoritative: 3 runs)

Topology: parent client ↔ freshly spawned helper process per cold sample;
one persistent channel for warm cases. Cold = helper spawn → pipe connected
(n=25/run), warm 0 B (n=20 000), warm 1 KiB (n=10 000), 2 000 warmups.

| Case | median-of-run-medians | median-of-run-p95 | runs |
|---|---:|---:|---:|
| helper spawn → connected (cold) | 28.828 ms | 29.762 ms | 3 |
| warm 0 B | 13.8 µs | 24.3 µs | 3 |
| warm 1 024 B | 18.9 µs | 31.1 µs | 3 |

Per-run medians — cold: 28.843 / 28.510 / 28.828 ms; 0 B: 13.7 / 13.8 / 15.6 µs;
1 KiB: 19.2 / 18.9 / 18.3 µs. (Superseded 2-run set: cold 28.4 ms, 0 B 13.4–13.9 µs,
1 KiB 14.0–17.6 µs — same distribution, recorded in the §5 file.)

### 4.2 matrix_bench — payload sweep, one persistent channel (2 independent runs)

Echo each way; op = `VIPC_APP_OPERATION_MIN+90`. Authoritative run =
`baseline-results-2026-12-13T20-15-31-241Z.json`; repeat = `…T20-13-52-828Z.json`
(median µs shown as authoritative / repeat):

| Payload each way | n | p50 (median) µs | p95 µs | p99 µs | duplex MiB/s |
|---:|---:|---:|---:|---:|---:|
| 0 B | 20 000 | 12.2 / 10.9 | 23.5 | 34.8 | — |
| 1 B | 15 000 | 13.3 / 12.8 | 28.7 | 45.7 | 0.1 |
| 32 B | 15 000 | 12.7 / 12.9 | 26.2 | 38.2 | 3.8 |
| 128 B | 15 000 | 14.6 / 12.9 | 31.3 | 48.9 | 13.2 |
| 512 B | 12 000 | 22.0 / 17.0 | 52.0 | 88.1 | 37.5 |
| 1 KiB | 10 000 | 13.5 / 15.2 | 25.1 | 36.8 | 120.6 |
| 4 KiB | 5 000 | 14.0 / 23.4 | 29.0 | 42.8 | 449.2 |
| 16 KiB | 2 500 | 18.1 / 22.9 | 32.1 | 44.0 | 1 491.7 |
| 64 KiB | 1 000 | 24.2 / 44.7 | 67.4 | 101.1 | 3 719.0 |
| 256 KiB | 400 | 67.5 / 64.0 | 237.3 | 272.9 | 4 743.5 |
| 1 MiB | 100 | 556.2 / 623.4 | 1 027.8 | 1 277.1 | 3 196.0 |
| 4 MiB | 25 | 2 391.2 / 2 562.3 | 3 299.3 | 3 486.8 | 3 143.6 |

Full rows (mean/max/rps per payload) are in the JSONs. Repeat-to-repeat spread
at some sizes (e.g. 64 KiB median 24.2 vs 44.7 µs) is real scheduler noise on
microsecond-scale local IPC — report distributions, never a single best run.
These numbers are consistent in magnitude with canonical
`docs/BENCHMARKS.md` (2026-09-23, same CPU/OS class: 0 B 10.3 µs, 1 KiB
12.6–12.8 µs median, cold 27.6 ms) **but that document is not a Task
comparison either**.

### 4.3 Task data-plane (existing bench, `--task-data`, 20 000 rows, 35 runs)

`bench-data.mjs` via the harness (wall 2 002 ms): sort median 11.328 ms /
p95 16.317 ms; stable query+update 7.009 / 11.599 ms; live rerank 8.617 /
13.629 ms; ancestry 9.566 / 15.079 ms; structural sharing 2.143 / 3.552 ms;
identity index 4.739 / 9.915 ms. Heap used 155.78 MB (Node harness process).
This is frontend algorithm cost only (see bench header) — **not** IPC latency
and not WebView2 p99 (STYLE_GUIDE.md:59,61-63).

### 4.4 CPU / allocations — honest limits

- Parent (Node harness) `process.cpuUsage()` delta: 31 000 µs total
  (0 user / 31 000 system) over the authoritative rerun's 8 501 ms wall.
  This **excludes** bench-child CPU and is an under-count; it is recorded
  because it is measurable, not because it characterizes the transport.
- Idle-CPU evidence for VectorIPC readiness waiting already exists upstream
  (`vectoripc_readiness_idle_bench`, 0.104 % of one core over 300 s in
  canonical `docs/BENCHMARKS.md`); a short idle run was out of scope here
  (bounded-run rule) — rerun `npm run bench:idle` in `vector-ipc` if the
  adapter needs it refreshed on this host.
- Allocations: not instrumented by the canonical benches and **not claimed**.
  Fixed allocations only: ping sample arrays (20 000 + 10 000 doubles) +
  1 KiB stack payloads; matrix 2 × 4 MiB buffers + 20 000-double samples.
  No per-round-trip allocation counter exists; adding one would require
  editing canonical sources (out of this lane's ownership).

## 5. Evidence files

| File | Content |
|---|---|
| `task/docs/coordination/vectoripc/baseline-results-2026-12-13T20-15-31-241Z.json` | **Authoritative.** ping ×3 + matrix ×1 (fresh build, first configure+build) + Task data-plane. env/build hashes/CPU/raw stdout included. |
| `task/docs/coordination/vectoripc/baseline-results-2026-12-13T20-13-52-828Z.json` | First run (ping ×2 + matrix ×1, same isolated build). Kept as repeat evidence; its ping *summaries* used a fixed-since even-count median bug (upper-middle instead of mean) — raw per-run cases are correct and are what §4 cites. |
| `task/scripts/bench-vectoripc-baseline.mjs` | Harness (reproducible; see §3). |

Note on the first-run files: the harness stdout line for the `--skip-build`
rerun printed `(deleted)` for the build dir although the JSON correctly
records `kept:true` and the directory was retained. The one-line log bug is
fixed in the script; JSON `build.buildDir`/`kept` are authoritative.

## 6. Gaps / exactly what the next lanes must supply (no apples-to-oranges)

1. **Production-equivalent Task-pipe fixture (not done here).** Per coordinator
   brief: same payloads and dispatch work over (a) the real per-request Tokio
   pipe protocol (`status`, 25/100-row `findProcesses`, bounded `recentHistory`,
   synthetic size sweep, 12 KiB/128 KiB caps, 6 s deadline, attach retry) vs.
   (b) the same JSON payloads dispatched over one persistent VectorIPC channel.
   Factor cold attach separately from warm reusable transport; state plainly
   that (a) has no warm mode. Correctness: response equality against the
   in-process `agent_api` results, not just echo memcmp. This lane's synthetic
   echo numbers must not be quoted as that comparison.
2. **Readiness/idle tax if the adapter polls.** `vipc_channel_wait_readable`
   wake latency is system-tick bound (~8 ms median / ~15 ms p95 upstream);
   a server that must notice new clients vs. push notifications changes the
   design. Measure with `bench:idle` before choosing.
3. **Serializer isolation.** JSON (serde) encode/decode cost must be measured
   alone (same payloads, no transport) so transport deltas are not serializer
   deltas in disguise.
4. **Freeze decisions owned elsewhere:** SYSTEM ACE (architecture: drop for
   VectorIPC lane), SQOS, `TASK_MCP_ENDPOINT` env semantics, token-in-handshake
   (no hello op), endpoint token + op IDs (task-audit proposal `task.snapshot`,
   `0x100..0x106` — preliminary-accepted, FINAL freeze pending vipc-audit),
   `VIPC_ERR_BUFFER_TOO_SMALL` mapping. Webview lane verdict (shared
   `webview/decision v1`): no renderer change; VectorIPC is a candidate only
   for the external agent-mcp↔Task-Rust boundary, adopted only on ≥30 % p95
   gain at equal correctness in the production-equivalent fixture (§6.1) —
   which the synthetic numbers here cannot by themselves satisfy.
5. **Rust binding lane (sys-build)** builds the same canonical C sources; its
   Numbers must be compared only at exact `payloadBytes` against §4.2 and only
   for identical topology (separate-helper persistent vs. cold-per-request).

## 7. Validation performed by this lane

- `node --check task/scripts/bench-vectoripc-baseline.mjs` — clean (×3, incl.
  after each edit).
- Harness runs: full isolated configure+build (VS2022 x64, benchmarks only) —
  exit 0; ping ×2 + matrix ×1 — exit 0, all memcmp gates passed; authoritative
  `--skip-build` rerun ping ×3 + matrix ×1 + `--task-data` — exit 0.
- No `pnpm test` / `cargo test` / `npm test` run by this lane (no production
  code changed; canonical suite belongs to sys-build/acceptance lanes).
  No browser test (explicit user preference + STYLE_GUIDE.md:61-63).
- `vector-ipc` untouched: build went to `%TEMP%\task-vectoripc-baseline-gAcuOB`
  (deleted after capture; hashes in JSON). `task/` writes limited to §5 paths.

## 8. Reseed reconciliation (2026-12-13, lane: baseline) — current source beats stale docs

Seed read in full: `coordinator-swarm-reseed-20261213.md`, `architecture.md`
(Phase 2 §1-11 + Phase 3 §12 as amended through §12.5), `acceptance.md`
(sixth amendment; B1-B8/N1-N6 §4), `security-review.md`,
`coordinator-native-integration-handoff.md` (fixture 39 PASS + 1 ignored,
synthetic dispatcher — not live Task, not performance evidence), `STYLE_GUIDE.md`,
`vector-ipc/AGENTS.md`, plus exact current source below. Coordinator's
`tests/vectoripc-server-adapter-fixture/src/resilience.rs` lane untouched.
Reseed ingestion + concrete next action recorded in shared `baseline/reseed-ingestion`.

### 8.1 Current wiring (source-verified this session; hashes in legacy-results JSON)

| Fact | Source |
|---|---|
| Server feature: `vectoripc = ["dep:vectoripc", "dep:task-ipc-contract"]` on `../crates/vectoripc` + `../crates/task-ipc-contract`, both `optional`, **no `default` feature** → feature OFF by default | `src-tauri/Cargo.toml:68-70,92-93` |
| Client feature: `vectoripc = ["dep:vectoripc"]`, same Task-local path, no default | `agent-mcp/Cargo.toml:7-11` |
| Server module compiled only under feature; `set_agent_connection`: on enable, `change_with_app(true)` runs **first**, then (feature-on only) exact `TASK_MCP_TRANSPORT == "vectoripc"` predicate (`vectoripc_server_opted_in`, `agent_bridge.rs:394-396`) gates `start_vectoripc_adapter`; adapter-start failure rolls back via `change_with_app(false)` (fail-closed); on disable `stop_vectoripc_adapter()` joins outside locks | `lib.rs:3-4,193-215`; `agent_bridge.rs:437-501` |
| **F1 [HIGH, confirmed open] dual listener:** `change_with_app` unconditionally binds the legacy pipe and spawns `serve_loop` on every enable (`agent_bridge.rs:284,315`); in `vectoripc` mode `lib.rs` *additionally* binds `task.snapshot`. Same token/UI/activity reachable via both endpoints in one session; exclusivity today is client-side only. Architecture §12.5 disposition: exclusive bind required (enum at call site, exactly one listener, no legacy fallback on VIPC failure); blocks running-Task certification, fixtures unaffected. Integration owns the correction. | `agent_bridge.rs:267-328`; `lib.rs:193-215` |
| **F3:** feature-OFF server binary ignores `TASK_MCP_TRANSPORT=vectoripc` (the whole block is cfg'd out) and silently serves legacy — no server-side `NOT_CONFIGURED`. Architecture §12.5 D10 requires fail-closed enable in that case. Client side already fails closed (below). | `lib.rs:194-215` (cfg) |
| Legacy loop gaps unchanged: `serve_loop` rechecks stop before read/after write but not between read-complete and `execute()` (legacy path passes `live=None`, `agent_bridge.rs:855`); VectorIPC path fixed via generation rechecks (:611-614/:638-641 pre-emit, `dispatch_payload:417-427`). Legacy `execute` is otherwise the shared seam: parse → version → constant-time token → `execute_authorized` → activity (`:563-585`). | `agent_bridge.rs:563-585,809-874` |
| Client feature-off: `client=None`; legacy pipe accepted only when transport unset/`legacy` (`main.rs:222-224`); `transport=vectoripc` or garbage ⇒ pipe `None` ⇒ `NOT_CONFIGURED` at execute (`main.rs:114-116`). No silent fallback. | `agent-mcp/src/main.rs:87-116,205-232` |
| Client feature-on vectoripc: `ClientConfig::from_env_with` (exact lowercase transport, required `TASK_MCP_VIPC_ENDPOINT`, cross-mode var ⇒ `NOT_CONFIGURED`, 64-hex token); **G2 fixed** — `validate()` requires `e == SANCTIONED_ENDPOINT` (`"task.snapshot"`, `vector_ipc_client.rs:112,317-330`); **G3 fixed** — `Debug` redacts token *and* `legacy_pipe` (:246-262); **G1 fixed** — any unparseable RESPONSE payload poisons, delivers nothing, `BAD_RESPONSE` (:937-962, escape test `parse_failures_poison_in_vipc_mode`); attach retry only `ENDPOINT_NOT_FOUND=10`/`ENDPOINT_BUSY=11`, internal `BUSY=6` terminal (:147,467-476,663), 6000 ms default deadline (:102) | `agent-mcp/src/vector_ipc_client.rs` |
| Server adapter numeric set matches normative H5/H6: accept/read poll 250 ms, pending+assembly+op 3000 ms, engaged idle 30 s, max 4 channels no-accept-beyond-bound (`:116-120`), strike-3 flushed-then-close + independent sliding-60 s flood ≥5 silent close (`:274-311`), req oversize `INVALID_FRAME`+close (`:216-228`), resp oversize never-emit+close (`:263-271`), op mismatch close/no-dispatch (`:245-256`). Flood/strike coincident precedence and silent-listener-death surfacing (adapter break on non-timeout accept error `:136-138`, N4) remain architecture-tracked (F4/F5) — not baseline-lane items. | `vectoripc_server_adapter.rs:20-26,104-313` |

Env/feature matrix (source-derived; this lane did **not** rerun cargo suites —
acceptance sixth-amendment attribution: agent-mcp 27/27, agent_bridge 19/19,
fixture 39+1, strict in-crate MCP clippy still FAILS = N1):

| Build | Server env | Client env | Result |
|---|---|---|---|
| feature off | unset/`legacy` | unset/`legacy` + pipe+token | legacy pipe only (default) |
| feature off | `vectoripc` | any | server binds **legacy** (F3); client `NOT_CONFIGURED` — mismatch, fail-closed client-side only |
| feature on | unset/`legacy` | unset/`legacy` | legacy pipe only; VIPC module compiled, never bound |
| feature on | `vectoripc` | `vectoripc` + endpoint `task.snapshot` + token | **both** listeners bound (F1); client uses VIPC only |
| feature on | `vectoripc`, adapter bind fails | — | rollback disables session, error surfaced (`lib.rs:204-210`) |
| any | garbage/empty transport | garbage/empty | server: legacy (predicate false); client: `NOT_CONFIGURED` |

### 8.2 Real per-request legacy-attach baseline (new evidence)

`task/scripts/bench-vectoripc-baseline-legacy-attach.mjs` — isolated child
server process speaking the exact legacy wire (u32LE + JSON v1, caps
12 288/131 072, one request per connection, 6 s deadline, ≤6×20 ms
attach-only retry) over a **frozen** 120-row / 40-frame synthetic dataset
(identical bytes every sample; FILETIME strings >2^53). Gates: 12/12
correctness PASS — deep-equal wire bytes vs the frozen dispatch spec for
`status`, `findProcesses` 25/100 (row counts, cursor), `recentHistory`
(12 frames, `historicalOnly`), `inspectProcess` hit; error shapes
`STALE_IDENTITY`, `UNKNOWN_METHOD`, `NOT_AUTHORIZED`, `BAD_LIMIT`,
`UI_UNAVAILABLE`, `uiStatus` idle; cursor page-2 disjoint from page-1.
Evidence: `baseline-legacy-results-2026-12-13T21-51-17-489Z.json`
(samples 200/case/run, warmup 20, runs 2, raw samples included).

Per-request attach, identical request every sample (ms; median of run medians):

| Case | resp B | p50 | p95 | p99 | ser/de-only p50 | dispatch-only p50 |
|---|---:|---:|---:|---:|---:|---:|
| status | 289 | 0.219 | 0.386 | 0.663 | 0.010 | 0.008 |
| findProcesses-25 | 6 209 | 0.319 | 0.836 | 1.497 | 0.038 | 0.035 |
| findProcesses-100 | 24 159 | 0.444 | 0.960 | 2.027 | 0.111 | 0.038 |
| recentHistory-12-top3 | 3 768 | 0.220 | 0.457 | 0.698 | 0.032 | 0.012 |
| inspectProcess-hit | 224 | 0.176 | 0.293 | 0.559 | 0.009 | 0.008 |

(Run1/run2 medians: status 0.266/0.172, find-25 0.395/0.243, find-100
0.492/0.396, history 0.219/0.220, inspect 0.176/0.176. p50/p95/p99 in the
table are medians of the two run medians/p95s/p99s.)

Reading (methodology, not a comparison):
- **Cold attach dominates.** End-to-end p50 (0.18-0.44 ms) is 10-25× the
  serialization-alone p50 (0.009-0.111 ms) and 10-55× dispatch-alone at
  small shapes; the remainder is connect+pipe I/O+process scheduling in
  Node↔Node over a real Windows named pipe. At find-100, Node JSON
  ser/de of the 24 KiB response (0.111 ms) is visible but not dominant.
- **There is no warm mode to measure on legacy:** one request per
  connection by protocol construction (server closes after responding,
  `agent_bridge.rs:870`), so every production request pays attach.
  Any "warm legacy" number would be a different protocol.
- **Not comparable to §4 VectorIPC echo numbers.** §4 is persistent-channel
  echo with no dispatch/JSON; §8.2 is per-request attach + JSON dispatch
  in Node (not serde, not the Rust dispatcher). Quoting either against
  the other as an application p95 delta would be the apples-to-oranges
  error B6 exists to prevent. The valid B6 fixture runs the **same Rust
  `dispatch_payload`** behind both transports over the same frozen
  Monitor dataset (or a frozen snapshot fixture injected into both),
  factors attach vs persistent reuse, serializer alone (serde), and
  reports child+parent CPU and allocation counts — still outstanding.
- CPU: parent harness 906 000 µs total (incl. ser/dispatch loops, this
  process only); server child self-reported 546 000 user + 218 000 system µs,
  RSS 78.3 MB (Node child process, not Task). Allocations not instrumented.

### 8.3 What changed vs §0-§7, and what remains blocked

- §0/§1 "Task does not use VectorIPC" and §6.1/§6.4 freeze wording are
  superseded by §8.1 (wiring exists; F1/F3 defects open; endpoint/ops/
  H5/H6 now normatively frozen architecture-side, coordinator ratification
  + B1 still pending per acceptance).
- §4 synthetic echo numbers remain valid **only** as canonical transport
  context (performance lane corroborated within 1.25×); they support no
  adoption judgment. The ≥30% p95 bar (webview) remains unevaluable (B6).
- This lane's new legacy evidence closes the "no legacy-side fixture"
  half of B6's shape/correctness factoring, but B6 itself (same-frozen-data
  legacy-vs-VectorIPC applicative parity with the real dispatcher, CPU,
  allocations, 300 s idle) is **still open** — owners performance/integration/
  acceptance. Baseline claims no closure of B6/B7/B8 or certification.

## 9. Wave-2 reconciliation + frozen same-dispatcher workload spec (2026-12-13)

Seed: `coordinator-swarm-reseed-wave2-20261213.md` (53 lines) read in full
plus wave-1 reseed (39), `architecture.md` (686 lines at read; §12.1-§12.5
F1-F6 in full), `acceptance.md` eighth amendment (B1-B8 §4:174-237; fixture
47/0/1, NO-RELEASE/NOT CERTIFIED), `security-review.md`, `STYLE_GUIDE.md`,
`vector-ipc/AGENTS.md`, own source. Coordinator-only lanes untouched
(`vectoripc_listener_health.rs`, `vectoripc_server_adapter.rs`, fixture
`resilience.rs` — read-only awareness only). Attribution discipline: the
47/47+1 fixture, 20/20 focused reruns, strict Clippy and CTest 10/10 below
are coordinator/acceptance evidence, **not rerun by this lane**.

### 9.1 Identity corrections vs §8 (current source wins)

- **F1 FIXED** (was confirmed open in §8.1): `change_with_app` now computes
  `vectoripc_mode` once and binds exactly one listener — vectoripc mode ⇒
  `pipe_name="task.snapshot"`, `server=None`, no `serve_loop` spawn; legacy
  ⇒ Tokio pipe only (`agent_bridge.rs:297-353`, hash drift `BA9C5FA6…`→
  `83502b07…`→`0dc8fefc…` during this session; landed JSON records its own
  capture hash). Acceptance eighth amendment concurs; architecture §12.5/§12.6 concur.
- **D10 IMPLEMENTED after first wave-2 read (corrected 2026-12-13):**
  `ServerTransport::{Legacy,VectorIpc,Invalid}` at `agent_bridge.rs:258-268`,
  invalid non-empty selection returns `Err` before any bind (`:330-331`),
  with table tests (`:1344-1348`). At this lane's first wave-2 read only
  the feature-off+exact-`vectoripc` case failed closed (`:305-307` then);
  architecture §12.7 (850 lines) verifies the completed form. Remaining
  conformance debt is W2-2 only: env still read twice (`agent_bridge.rs`
  selection + `lib.rs` call site) vs compute-once-before-certification.
- **SDK ratified (architecture §12.6):** §6 sys-direct pinning superseded;
  server imports the safe `vectoripc` SDK, Task-local `crates/vectoripc`
  is the verified upstream copy (sole manifest diff). B3 hash/one-`links`
  verification still owed by packaging/sys lanes.
- Dispatch seam line drift (current): `execute` `:600`, `execute_authorized`
  `:624`, focus pending `:658-660`, openView pending `:685-687`,
  `serve_loop` `:846`. `agent_api.rs` hash unchanged (`3939fd6e…`) —
  single sampler/recorder identity preserved.
- Listener-health liveness (coordinator D16 lane, not baseline): a bound
  endpoint does not prove loop progress; baseline measurements below make
  no liveness claim beyond their own fixture server `READY` + per-request
  responses. Baseline does not consume or judge the health API.

### 9.2 Frozen same-dispatcher workload (normative spec for the B6 fixture)

The B6 parity fixture (integration/performance/acceptance-owned) must run
exactly this workload behind the **same Rust `dispatch_payload`**
(`agent_bridge.rs:417-427` seam → `execute():600`) over (a) legacy
per-request pipe and (b) VectorIPC persistent channel, and assert
**semantic response equality after parse** (per `task-ipc-contract`
CONTRACT.md:39-41 — no production byte-format mandate; key order free).
Byte goldens below are an additional fixture-internal tripwire only.

Frozen dataset: one fixed `Snapshot`-equivalent (sequence pinned,
120 rows, 40 history frames) injected identically into both harnesses;
no live sampler contact. Rows carry exact decimal FILETIME **strings**
(1..20 ASCII digits; values >2^53 — JSON number form must fail
validation). In this lane's fixture: `creationTicks =
133500000000000000n + i*10000019n` for row `i` (pid 4000+i), >2^53 for
every row; e.g. inspect target pid 4007 ticks `"13350000070000133"`.

| # | Request (JSON v1 envelope, token = per-run synthetic 64-hex) | Expected data (semantic) | Error shapes |
|---|---|---|---|
| W1 | `status` params `{}` | `AgentStatus` subset/full: sequence/processCount/agentMutationsAvailable=false pinned | non-empty params ⇒ `UNKNOWN_METHOD` |
| W2 | `findProcesses {limit:25}` | `returned=25,totalMatches=120`, rows[0].creationTicks string >2^53, `nextCursor=v1:{seq}:25:{sig16}` | `BAD_LIMIT` (>100), `BAD_CURSOR`, `STALE_CURSOR` (seq mismatch, retryable) |
| W3 | `findProcesses {limit:100}` | `returned=100`, cursor continues disjointly | as W2 |
| W4 | `findProcesses {cursor:<W2 cursor>}` | page 2 disjoint from page 1, same fingerprint | changed query/filters ⇒ fingerprint mismatch `BAD_CURSOR` |
| W5 | `inspectProcess {pid:4007, expectedCreationTicks:<exact>}` | `ProcessInspection{sequence,capturedAt,…,row}` row.pid=4007, row.creationTicks exact string | absent pid `PROCESS_NOT_FOUND`; ticks mismatch `STALE_IDENTITY`; malformed ticks `BAD_IDENTITY` |
| W6 | `recentHistory {limit:12, topN:3}` | `HistoryPage.source="Task in-memory history ring (not disk archive)"`, 12 frames, leaders `historicalOnly:true` + string creationTicks | `BAD_LIMIT` (limit∉1..40 or topN∉1..5) |
| W7 | `openView {view:"Processes"}` | UI-attached: `{requestId,requestedView:"Processes",state:"pending",confirmed:false,note:"Delivery was requested, not yet verified. Call task_ui_status with this requestId."}`; headless: `UI_UNAVAILABLE` retryable | bad view `INVALID_PARAMETERS` |
| W8 | `focusProcess {pid:4007,creationTicks:<exact>}` | UI-attached: `{requestId,requestedView:"Processes",focusPid:4007,state:"pending",confirmed:false,note:"Selection has been requested, not confirmed. Check task_ui_status with this requestId."}`; headless `UI_UNAVAILABLE` | pid≤4/malformed ticks `BAD_IDENTITY`; stale `STALE_IDENTITY`; absent `PROCESS_NOT_FOUND` |
| W9 | `uiStatus {}` / `{requestId:<W7/W8 id>}` | idle `{state:"idle",requestId:null,view:null,confirmed:false}` (no ackProbe keys); pending includes ackProbe/focusPid/lastError | unknown id `UNKNOWN_NAVIGATION` |
| W10 | wrong token / version 2 / unknown method / unknown envelope field | — | `NOT_AUTHORIZED` / `VERSION_MISMATCH` / `UNKNOWN_METHOD` / `INVALID_REQUEST` (deny_unknown_fields; auth failures never activity-logged) |

Normalization rules for byte/semantic comparison in B6: `snapshotAgeMs`
and wall timestamps are never equality-compared; `requestId` is
session-seeded (48-bit CSPRNG start, `agent_bridge.rs:311-315`) —
normalize by capturing W7/W8's issued id and feeding it to W9, never
golden-pin it; cursor `sig16` is SipHash-based in Rust
(`agent_api.rs:144-151`, `DefaultHasher` over query/sort/minCpu/minMem) —
opaque, compare only structure + cross-request consistency, **not**
against this fixture's FNV fingerprint (known divergence, below).

Known fixture divergences from the Rust dispatcher (explicit, bounded):
(1) cursor fingerprint algorithm differs (FNV here vs SipHash there —
structure/codes mirror, bytes do not); (2) `deny_unknown_fields` on
per-method params is only partially enforced here (W2 keys checked;
inspect/history/openView/focus param unknown-key rejection is
Rust-only); (3) missing `params` defaults to `{}` here vs `null` there
(status/find semantics equivalent, inspect/history null-params would
fail `from_value` in Rust); (4) response field subsets (ProcessRow /
HistoricalSummary carry more fields in Rust; leaders/frames here are
the named subsets); (5) Node JSON number formatting vs serde_json
float formatting can differ byte-wise — another reason B6 equality is
semantic, with goldens only pinning this fixture against itself.

### 9.3 Byte-for-byte goldens + fresh native-connection measurement (this lane)

`bench-vectoripc-baseline-legacy-attach.mjs` now pins SHA-256 goldens of
exact wire response bytes (embedded in script; verified `match:true` on
the measured run): status 289 B `c2b53de8…`, findProcesses-25 6 209 B
`53bf1f9e…`, inspectProcess-hit 391 B `aca5f857…` (contains exact
`"creationTicks":"13350000070000133"`, asserted string-typed and never
JSON-number form), recentHistory-12 6 486 B `2a005251…`, uiStatus-idle
82 B `333a23fe…`, openView/focusProcess headless `UI_UNAVAILABLE` 133 B
`f17f0578…` (full hashes in script + JSON). Correctness gates this run:
**15/15 PASS** (12 wire/semantic cases incl. cursor-page2 disjoint +
`STALE_IDENTITY`/`UNKNOWN_METHOD`/`NOT_AUTHORIZED`/`BAD_LIMIT`/
`UI_UNAVAILABLE` shapes, FILETIME exact-string, UI-pending spec shape).

Fresh true native-connection measurement (isolated child server,
`baseline-legacy-results-2026-12-13T22-07-23-315Z.json`): per-request
attach, n=200/case/run, warmup 20, runs 2, real Windows named pipe:

| Case | resp | p50 (med-of-medians) | p95 | p99 | ser/de-only p50 | dispatch-only p50 |
|---|---:|---:|---:|---:|---:|---:|
| status | 289 B | 0.193 ms | 0.303 | 0.494 | 0.009 | 0.007 |
| findProcesses-25 | 6 209 B | 0.268 | 0.503 | 0.829 | 0.030 | 0.029 |
| findProcesses-100 | 24 159 B | 0.308 | 0.619 | 0.819 | 0.067 | 0.028 |
| recentHistory-12-top3 | 6 486 B | 0.218 | 0.325 | 0.601 | 0.028 | 0.028 |
| inspectProcess-hit | 391 B | 0.138 | 0.227 | 0.412 | 0.008 | 0.006 |

(per-run p50s: status 0.261/0.124, find25 0.329/0.207, find100
0.321/0.294, history 0.243/0.193, inspect 0.153/0.122 — run-to-run
scheduling spread is real; cite distributions, not best runs.)
CPU: parent harness 593 000 µs total (parent-only, incl. ser/dispatch
loops); server child self-reported 437 000 user + 187 000 system µs,
RSS 79.1 MB (Node child ≠ Task). Allocations not instrumented.

Validity restated: these are legacy-attach + Node-dispatch numbers on
an isolated fixture. They are **not** an application p95 for Task, not
serde/Rust costs, and not comparable to §4 persistent-echo numbers or
to any VectorIPC persistent-channel run. B6 (same Rust dispatcher,
both transports, same frozen data, CPU/allocations/cold-vs-warm
factored, 300 s idle) remains open; ≥30% p95 remains unevaluable;
release remains NOT CERTIFIED. No live Task contact, no browser test,
no coordinator-lane edits by this lane.

## 10. Wave 3 (2026-12-13): contract-checked frozen workload + health source verification

Seed: `coordinator-wave3-reseed-20261213.md` (47 lines) + wave2 reseed (53) +
`architecture.md` §12.10 D18 closure (1043 lines at read) + `acceptance.md`
amendments through D18 post-tenth (62/0/1, NO RELEASE) + `security-review.md`
+ `STYLE_GUIDE.md`. Coordinator EXCLUSIVE terminal-publication lane
(`vectoripc_server_adapter/health.rs` + adapter + fixture) untouched —
read-only verification only below.

### 10.1 Current-source verification (read-only, this session)

- **Terminal publication race FIXED in source:** `health.rs` now claims
  terminal publication exclusively via CAS to a `PUBLISHING_TERMINAL`
  sentinel (`claim_terminal():180-198`); `stopped():200-206` and
  `fail():208-224` store reason/native triplet (Relaxed) then release-store
  the final phase; snapshots Acquire-load phase and redact terminal fields
  unless final (`:134-150`); `begin_stop():166-175` cannot overwrite
  failure. First-finalizer-wins; no Failed→Stopped regression. (Wave-3
  reseed §4 describes the pre-fix shape; current source supersedes it —
  security/architecture review of the new lane remains theirs.)
- **D18 consumption LANDED:** `AgentConnection` now carries
  `vectoripc_accept_sequence` (`agent_bridge.rs:239,324`);
  `current():301-326` reads health *after* releasing the state lock and
  requires strictly advancing sequence across >250 ms samples
  (`accept_progress():329-344`) before `vectoripc_active=true`.
  §12.10's "phase-only current()" is stale vs current source. Frontend
  consumption exists in minimal form (`agent-access-panel.tsx:18,27,116,148`
  reads `vectoripcActive/Health/TerminalReason`, defaults inactive) —
  watchdog/two-sample operator UX depth remains integration/webview-owned.
- **W2-2 compute-once LANDED in bridge:** `server_transport_from_env():289-291`
  computes the enum once from env; session creation receives it. (lib.rs
  call-site passing verified only at the bridge seam level by this lane.)
- Coordinator fixture evidence at wave start: 62/0/1 (architecture +
  acceptance independently reran), strict clippy + src-tauri feature check
  attributed coordinator — **not rerun by baseline**. NO RELEASE stands.

### 10.2 Harness extension: domain-contract envelope parity (owned script)

`bench-vectoripc-baseline-legacy-attach.mjs` now also loads the frozen
contract fixtures read-only (`crates/task-ipc-contract/fixtures/`:
`requests.json` 12 cases, `responses.json` 16 cases, `adversarial.json`
39 cases; SHA-256 recorded in results JSON) and applies one shared
semantic checker (`CONTRACT.md` invariants) to three populations:
(a) this fixture's 12 wire responses, (b) the contract crate's 16 frozen
responses, (c) builder-side request envelopes for all 7 methods
(exactly `{version,token,method,params}`, 64-hex token) plus each
method's dispatch envelope. Checker asserts: top-level keys ⊆
`{ok,data,error}`; `ok:true` ⇒ data present + error absent; `ok:false`
⇒ error `{code,message,retryable}` exactly (typed), data absent; every
`creationTicks` anywhere is `string(1..20 digits)|null`, never a number.
Adversarial semantics remain the Rust contract-crate tests (attributed
acceptance evidence) — this harness inventories them (39) and does not
reimplement Rust validators in Node.

### 10.3 Fresh bounded run (wave-3 evidence)

`baseline-legacy-results-2026-12-13T22-35-31-857Z.json` (samples 200 ×
runs 2, warmup 20, real Windows named pipe, isolated child server):
**18/18 gates PASS** in JSON `gatesPassed` (13 wire/semantic incl.
FILETIME exact-string + UI-pending spec shape, + 3 contract-envelope
groups: fixture responses 12/12, contract responses 16/16, 7-op request
envelopes 7/7). All 7 byte goldens unchanged (`match:true`).
Per-request attach p50 medians-of-medians: status 0.230 ms (runs
0.291/0.169), find‑25 0.283 (0.327/0.239), find‑100 0.379 (0.430/0.327),
history‑12 0.262 (0.293/0.230), inspect 0.184 (0.196/0.172); ser/de-only
Node p50 0.011-0.111 ms by shape. CPU: parent 624 000 µs (parent-only);
server child self-reported 578 000 user + 171 000 system µs, RSS
79.6 MB (Node child ≠ Task). Allocations not instrumented. (The mid-run
console line `correctness gates: 13/13` prints before FILETIME/UI-spec/
contract pushes; JSON `gatesPassed: 18` is authoritative.)

Validity unchanged from §9.3: legacy-side fixture evidence only;
Node dispatch ≠ Rust `dispatch_payload`; numbers are not application
p95 and not comparable to VectorIPC echo. **B6 remains open** — the
identical-workload parity run (same Rust dispatcher behind legacy
per-request attach *and* VectorIPC persistent channel over the §9.2
W1-W10 frozen workload, response semantic equality, child+parent CPU,
allocations, 300 s idle) is integration/performance-owned and still
owed; ≥30% p95 unevaluable; release NOT CERTIFIED. No live Task
contact, no browser test, no coordinator-lane edits by this lane.

## 11. Waves 4+5 (2026-12-13/14): frozen dataset identity + native readiness reconciliation

Seeds read in full: `coordinator-wave4-reseed-20261213.md` (51 lines) and
`coordinator-native-event-readiness-20261213.md` (30) plus the POC notebook
`vector-ipc-readiness-poc/docs/READINESS_EVENT_POC_2026-12-13.md` (59).
Coordinator lanes (H6 `h6_sla.rs`, health terminal publication, readiness
POC worktrees) untouched by this lane.

### 11.1 Frozen dataset identity (wave 4 ask)

The harness now records a **dataset fingerprint** in every results JSON:
SHA-256 over canonical JSON of `{seq, capturedAt, rows[120], frames[40]}`
generated from in-script constants, plus per-case request-template
hashes (token normalized to 64 zeros; live token never recorded).
Authoritative run `baseline-legacy-results-2026-12-14T00-01-44-743Z.json`:

- dataset sha256 `f83564fe…` (full value in JSON `frozenDataset.sha256`;
  canonicalBytes/rows/frames recorded alongside — transcribe from JSON,
  not from this prose)
- inspect target pid 4007 ticks `"133500000070000133"` (18 digits,
  = 133500000000000000n + 7×10000019n). **Erratum:** §9.2's example
  `13350000070000133` (17 digits) was arithmetically wrong prose; the
  generated constant and wire bytes have always carried the 18-digit
  value (FILETIME exact-string gate asserts against the generated
  BigInt expression, re-verified this run). Golden hashes are unaffected
  (they pin actual bytes).
- Round-trip stability gate: fingerprint recomputed after
  JSON parse→stringify must match (caught no drift; the first wave-4 run
  failed on my wrong hard-coded tick literal and wrote a failure JSON
  `…T00-00-57-793Z.json` — kept as honest failure evidence, superseded
  by the corrected run above).
- **Frozen ≠ live:** the fingerprint covers generated constants only.
  Timing samples in the same JSON are live measurements of those frozen
  inputs on this host at capture time and must never be quoted as frozen
  dataset bytes. B6 integration fixture must reproduce this fingerprint
  from its injected frozen Monitor data (semantic field equality per
  §9.2 normalization) before any transport comparison.

Fresh attach medians (this run, med-of-medians p50): status 0.216 ms,
find‑25 0.247, find‑100 0.325, history‑12 0.233, inspect 0.178
(ser/de-only p50 0.008-0.067 ms by shape in JSON). 18/18 gates,
goldens 7/7 `match:true`. Node dispatch ≠ Rust; not application p95.

Coordinator H6 evidence (wave 4, attributed — architecture independently
reran fixture 71/0/1): revoked 4-engaged max 262.55 ms ≤300, idle
260.69 ms ≤600, no-client 0.14 ms, busy 2700.69 ms ≤3500 with synthetic
dispatcher on real native pipes. This lane did not rerun those tests;
they measure shutdown budgets with a *synthetic* dispatcher and do not
close B4 production parity or B6.

### 11.2 Native readiness: baseline vs POC (wave 5 reconciliation)

Worktree verification this session (read-only `git -C`):
`vector-ipc-readiness-baseline` and `vector-ipc-readiness-poc` are both
at HEAD `daf0d4f955b30fa6786181642caa036e3dc81b7d`; baseline clean;
POC modifies only `benchmarks/readiness_idle_bench.c`,
`src/platform/win/vipc_win_pipe.c` (+135/−14 at capture),
`tests/readiness_stress.c`, plus the untracked POC notebook. Canonical
`vector-ipc` and Task vendor unchanged by the POC.

Matched harness (same HEAD/host/MSVC, `readiness_idle_bench`, 121 wake
events, coordinator-attributed, not rerun by baseline): baseline
`PeekNamedPipe+Sleep(2)` wake **p50 7.992 ms / p95 14.616 ms**, 121/121
frames; POC overlapped-1-byte-prefetch **p50 0.023 ms / p95 0.032 ms**,
121/121. 300 s idle POC: 5×60 s exact TIMEOUT, channel open, CPU within
2% budget (counter-quantized; not literal zero), post-idle wakes
p50 0.025 ms. Adversarial: 192 framed messages, 64 pre-send + 38 delayed
cancellation timeouts, exact order PASS; POC `npm test` EXIT 0,
CTest 12/12 (coordinator-attributed).

**Three-layer distinction (do not conflate):**
1. *Native wake primitive* (this section): `vipc_channel_wait_readable`
   notification latency only. At the pinned `daf0d4f` vendor it is
   tick-bound by `Sleep` (~15.625 ms tick; §4/§10 context). The POC
   event design changes the wait contract (logically non-destructive
   via exactly-once prefetched byte; cancel-settle failure newly
   reachable as `CANCEL_STUCK`+poison) — architecture §12.16 ratifies
   it as isolated experiment only; adoption needs new canonical
   commit/version + re-pin (sys-build GATE0 outline), none done.
2. *Client reply poll* (wave-5 Layer 1, coordinator/performance
   attributed): Tokio oneshot replacing 1 ms sleep poll cut real-Task
   smoke status/find p50 ~30.45→15.09 ms / 30.48→15.11 ms (8/8
   correctness), legacy ~0.7-0.8 ms. Still not B6-certified.
3. *B6 Task workload* (§9 W1-W10): same Rust dispatcher, legacy
   per-request attach vs VectorIPC persistent channel, semantic
   response equality, CPU/allocations, 300 s idle. **Neither layer 1
   nor layer 2 numbers are B6 evidence**, and no `>=30%` judgment is
   possible until layer 3 runs on a re-pinned or current vendor with
   the §9.2 workload. The adapter's 250 ms accept/readiness slices
   additionally dwarf the ~8 ms median wake tick cost today, so the
   POC's 347× wake ratio must not be quoted as a Task request-latency
   ratio under any current configuration.

Release remains NOT CERTIFIED; default OFF / legacy default unchanged.
