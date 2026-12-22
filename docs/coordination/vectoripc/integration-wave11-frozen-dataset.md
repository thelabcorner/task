# Wave 11 — frozen snapshot oracle + exact cross-transport equality

Owner lane: `integration`. Fixture-only deterministic dataset; no
production collector change, no fake dispatcher, no default switch.

## Design

- **Injection point:** the existing diagnostics-only fixture Monitor
  (`Monitor::diagnostic_fixture()`, `monitor.rs:293`) — no sampler
  thread, no recorder thread, no archive. `agent_bridge::frozen_snapshot()`
  (feature `vectoripc` + `diagnostics`, Windows) builds one immutable
  `Snapshot` and `frozen_fixture_monitor()` publishes it through the
  real current/history slots (`diagnostic_publish_fixture`). The
  production sampler/collector code is untouched; the fixture bin
  selects it only via `--dataset frozen` (default remains `live`).
- **Determinism:** sequence `424242`; `captured_at` fixed at
  `2_000_000_000_000` (post-epoch on purpose so `snapshotAgeMs`
  saturates to 0 in every process/run — documented, expires 2033);
  all scalar fields fixed; 120 seeded rows (LCG, fixed seed
  `0x5EED202612130001`); row 17 carries creationTicks
  `133500000070000133` (18-digit decimal string, >2^53).
- **Workloads:** status, findProcesses (`query=proc-01`, 10 matches,
  no cursor), inspectProcess (pid 5119 = row 17, exact ticks),
  recentHistory (limit 1). No normalization is applied anywhere in
  frozen mode: responses are compared by canonical digest
  (parse → compact sorted-keys JSON → SHA-256) of the MCP
  `structuredContent` (data on success).

## Evidence

| Check | Result |
|---|---|
| `cargo test --offline --features vectoripc,diagnostics --lib agent_bridge` | 27/27 EXIT=0 (incl. `frozen_oracle_responses_are_exactly_deterministic`) |
| `cargo test --offline --lib agent_bridge` (default) | 20/20 EXIT=0 |
| Fixture bin build `--features vectoripc,diagnostics --bin task-vectoripc-fixture` | EXIT=0, exe SHA-256 `842829F928D55A38E1D2ADC40885E79B8446B8BDC9BBEBF49F26CD2E01B8608F` |
| Cross-process driver (independent legacy + vectoripc fixture processes, real agent-mcp client) | ALL_EQUAL_NO_ERRORS=True, exit 0 |

Per-operation canonical SHA-256 (identical in both arms):

| Op | Digest |
|---|---|
| status | `4f247c0773ee1a2d9e94517cc4504f60381e128728a7d37c7584ffad85f4ce02` |
| findProcesses (proc-01) | `5dd400b0dcee87e4f7a76baa20490cd930227d618f062ea4c6f0acf6bec660e8` |
| inspectProcess (5119) | `643a204594d9191d020f5c7e14572b2a0f68ea8bb99d4089539f2b49311ab8be` |
| recentHistory (limit 1) | `ec4d8f05a54c623d67393fa9499bb7005c279fc80649fea135a6edf868ece21d` |

Reproduction: build the fixture bin, then per arm run
`task-vectoripc-fixture --transport legacy|vectoripc --dataset frozen
--ready-file R --pid-file P --token-file T --legacy-pipe-file L
--health-file H`, wait for R, drive the feature-on `task-mcp` client
(legacy env: `TASK_MCP_PIPE`=L file, `TASK_MCP_TOKEN`=T file;
vectoripc env: `TASK_MCP_TRANSPORT=vectoripc`,
`TASK_MCP_VIPC_ENDPOINT=task.snapshot`, `TASK_MCP_TOKEN`=T file),
call the four tools, canonicalize `structuredContent`, compare digests.
Token file is create-new; harness deletes it after each arm.

## Limitations

- Candidate (0.1.4 stage) frozen arm not yet available: the staged
  source snapshot predates the frozen-mode code; coordinator restage
  required before candidate frozen digests can be produced. Pinned
  arm evidence above is current-source (0.1.3 vendor).
- Frozen mode uses the diagnostics fixture Monitor: optional
  disk/network/hardware history sources are absent (default
  `HistorySources`); status/find/inspect/history workloads above are
  unaffected.
- Allocations remain unsupported (null) in fixture timing claims.
- Full B6 ABBA + 300 s idle, in-app running-Task E2E, ratification
  and hosted UI remain gated. **NOT CERTIFIED; legacy default.**

## Wave 11 audit addendum — candidate frozen arm + pinned contract

The previously recorded candidate limitation (stage predates frozen
code) is now closed by an isolated temp-copy build: current
`agent_bridge`/fixture sources copied to `%TEMP%\wave11-cand` with
candidate crates (0.1.4) from stage `W:\Dev\task-vipc-014-Ux5MQ4`
(stage itself untouched), built `--offline --features
vectoripc,diagnostics -j4` EXIT=0, exe SHA-256
`B913CA64BC9EBCABA5AE686E630BBA882096AD33F2374FF5725616372A7F5261`.
Cross-process driver (candidate fixture + stage candidate client
`00C8E6B7…`) reproduced all four expected digests above exactly in
both arms. Machine-readable pins:
`integration-wave11-frozen-expected.json` (same directory).
