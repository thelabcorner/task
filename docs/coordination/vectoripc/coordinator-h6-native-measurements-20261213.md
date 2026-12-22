# Task × VectorIPC — Coordinator H6 native lifecycle measurement, 2026-12-13

This is real Windows VectorIPC named-pipe/Task Rust adapter lifecycle evidence, using a **synthetic application dispatcher**. It does NOT represent release-grade Task end-to-end p99, CPU-saturation testing or adoption-grade legacy/native latency comparison. Legacy MCP stays default; VectorIPC feature default OFF.

## Source implementation
- task/tests/vectoripc-server-adapter-fixture/src/h6_sla.rs: new independent coordinator-only fixture module; actual native C Windows named pipes, Task AdapterSession, WorkerPool and authentication-shaped synthetic dispatcher. Every endpoint unique; finite I/O budgets; no live Task process, browser, privileged action or default transport switch.
- task/tests/vectoripc-server-adapter-fixture/src/lib.rs: small test-only module registration. No Task production source or integration/performance files changed by coordinator in this lane.
- Architecture norm: task/docs/coordination/vectoripc/architecture.md §5/H6: listener gone ≤300ms after generation disable; idle full shutdown ≤600ms; bounded busy full shutdown ≤3500ms. All have hard assertions in new tests and emitted per-scenario measurements.

## Actual measured samples

| Scenario | Runs | p50 | p95/max observed | Norm | Result |
|---|---:|---:|---:|---:|---|
| Four authenticated engaged peers, disable without owner shutdown first; wait for Stopped then join | 8 | 246.21 ms | 262.55 ms | ≤300 ms listener stopped | PASS |
| Four authenticated engaged idle peers, complete disable/worker join | 8 | 244.75 ms | 260.69 ms | ≤600 ms idle disable | PASS |
| No peers, complete idle disable | 10 | 0.11 ms | 0.14 ms | ≤600 ms idle disable | PASS |
| One deliberately in-flight 2700ms Task-Adapter dispatch, revocation suppresses stale reply | 1 | n/a | 2700.69 ms | ≤3500 ms busy disable | PASS |
| Real raw Windows pipe peer transmits only TWO bytes of VIPC 32B header; revocation during native frame assembly with no app dispatch, native worker join | 1 | n/a | 2957.40 ms | ≤3500 ms busy disable | PASS |

The incomplete-native-frame test specifically measures join-after-native-blocking receive (not idle). It maintains the peer's pipe handle open through shutdown and checks requests_dispatched==0, channels_active==0 and channels_finished==1 after join, so no fabricated app response or detached native handle. The bounded busy case holds a real in-flight native worker in a 2700ms application callback; a concurrent peer fails to receive a response after generation revocation, as required.

## Exact validation
- rustfmt scoped to coordinator h6_sla.rs and test-only lib.rs: PASS.
- Targeted tests: H6 5/5 PASS.
- Full native fixture command from task/tests/vectoripc-server-adapter-fixture: cargo test --locked --offline -- --test-threads=1 using isolated temp CARGO_TARGET_DIR: **71 PASS, 0 FAIL, 1 intentionally ignored subprocess helper**, exit code 0. This includes native cross-process MCP-client state tests and previous fault/reliability/health tests.
- cargo clippy --locked --offline --all-targets -- -D warnings: PASS, exit code 0.
- Process load/scheduler caveat: samples are finite real Windows pipe trials on the development machine, not production Task CPU contention, 300s idle soak, installer acceptance or stable p99 confidence intervals. In particular the 300ms hard threshold has ~37ms observed headroom, and saturation/load may need additional measurement. Never promote a single local sample to universal H6 guarantee.

## Handoff and release dependencies
Acceptance, architecture, server adapter and native fault agents should independently rerun the new hard SLA tests and classify as Task-adapter-mechanics verified, not B4 fully closed. Integration should run equivalent measurements against the actual Task Monitor/AgentAccess fixture and verify the latest feature-OFF shipping build, without interfering with coordinator-owned tests. Performance is responsible for B6 genuine legacy-per-call versus native-persistent same Task response data, CPU/alloc/300s idle and p95; this H6 suite does not make or imply a speedup claim. B1/B3/B4/B6/B7/B8 release evidence remains independent and **NO RELEASE/NOT CERTIFIED**.
