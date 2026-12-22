# Task × VectorIPC — native listener health contract (coordinator Wave 2)

Date: 2026-12-13. Implementation status: **LANDed in coordinator-owned source, headless tests GREEN; operator UI wiring NOT YET COMPLETE.** Feature remains default-off and legacy transport remains the default.

## Source and API

- task/src-tauri/src/vectoripc_server_adapter/health.rs — a no-heap, no-global-registry, no-secrets native observer with atomic counters, Acquire terminal state reads, Release terminal state publication.
- task/src-tauri/src/vectoripc_server_adapter.rs — references health as nested module; keeps Arc<ListenerHealth> in AdapterSession; tracks real accepts, active native worker lifecycle, recovered preaccept ghosts, dispatch, sent responses, app auth rejections, invalid/mismatched frames and oversize response failures; publishes fatal accept errors and worker spawn/panic without silently calling them alive.
- task/tests/vectoripc-server-adapter-fixture/src/health_tests.rs — black-box tests use actual Windows native pipe and synthetic application dispatcher.
- task/tests/vectoripc-server-adapter-fixture/src/lib.rs — minimal test module registration.

API: AdapterSession::health_snapshot() -> health::ListenerHealthSnapshot. Fields:
- phase: health::ListenerPhase {Listening, Stopping, Stopped, Failed}.
- terminal_reason: health::TerminalReason {None, RequestedStop, GenerationRevoked, AcceptFailure, WorkerSpawnFailure, WorkerPanic, ListenerPanic}.
- native_status, native_phase, native_platform_code: u32, zero unless relevant native fatal ACCEPT transport error.
- **accept_sequence: u64 (D18 progress proof)** increments once per actual listener accept-loop pass, including timeout and saturated-capacity passes. Compare two temporally separated snapshots; `Listening` alone is NOT evidence of progress. Saturates at u64::MAX, never wraps.
- **capacity_saturated_polls: u64** counts the number of loop iterations while four channels are occupied (saturating). This is explicitly NOT a count of distinct clients refused, since a native pending pipe instance may exist. Any separately required `admission_refusals` field must not be fabricated from this counter.
- channels_accepted: u64, channels_active: u32, channels_finished: u64.
- recoverable_accept_disconnects: u64.
- requests_dispatched: u64; responses_sent: u64.
- authentication_rejections, invalid_frames, oversized_responses: u64.

All values are aggregated native session counts; no token, auth material, endpoint path, request payload, process identifier, user command, user file path or per-request detail. Counters are monotonic per enabled generation, sampled individually and therefore NOT a linearizable transaction across all fields. Terminal Failed state is sticky through ordinary shutdown, with native status/phase published before Release phase.

## Observability semantics and integration-owner handoff

C4/N4 problem: successful synchronous Server::bind proves startup readiness but NOT continued listener health. Previously listener_loop could encounter a fatal accept error or worker spawn failure, break and drop the endpoint silently, and AgentConnection.vectoripc_active could still reflect only that an AdapterSession slot was Some.

The integration owner alone may modify agent_bridge.rs/lib.rs. Suggested in AgentAccess::current(): if feature vectoripc active, inspect held session.health_snapshot().phase before reporting vectoripc_active. Only Listening qualifies as *currently accepting requests*; Stopping/Stopped/Failed must not report it active. Expose a separate **redacted, stable terminal reason** via an intentional UI/API decision if needed. It must not leak native OS usernames or credentials. The existing mode selection remains explicit native-owned; legacy mode must not bind VIPC. Do not join worker while holding AgentAccess state/adapter mutex, and never expose a transport token in the status.

For an operator, distinction between configured Agent Access, actual listener alive, and MCP client inference route health remains important: a missing UI connection does not imply failed sampler. An automatically dead listener must not be silently treated as an enabled, healthy one. Fail closed; do not force-disable the entire native sampler on an MCP listener error.

## Verified commands

Working directory task/tests/vectoripc-server-adapter-fixture, isolated target CARGO_TARGET_DIR:

cargo test --locked --offline -- --test-threads=1
RESULT (latest): **62 passed / 0 failed / 1 intentionally ignored child-entry** (4 health module unit tests, including saturating counter overflow protection, 8 native real-pipe/controlled-panic/progress health integration tests, and existing client/server/fault cross-layer tests).

cargo clippy --locked --offline --all-targets -- -D warnings
RESULT: **PASS**.

Rustfmt scoped to coordinator's parent adapter, nested health module and new fixture health tests: PASS. Full native Task src-tauri cargo check --locked --offline --features vectoripc with isolated Cargo target dir: **EXIT 0**, rerun after latest worker-ownership edits. A separate pre-existing warning was emitted in TaskManagerBridge task_manager_replacement.rs (unused validate_elevated_helper_path), unrelated to VectorIPC health. This Cargo check is compile evidence, not full Task runtime/installer acceptance. Reran `cargo check --locked --offline --features vectoripc` after D18 progress-counter changes: **EXIT 0**, with only the unrelated pre-existing TaskManagerBridge dead-code warning.

Test coverage includes native successful response+authorization rejection counters, exact FILETIME preserved through synthetic app, leaked-token-negative Debug check, generation revocation leading to Stopped(GenerationRevoked) before owner shutdown, no oversized response emission and counter, operation/method mismatch counter and no dispatch, sticky Failed state/terminal native codes, requested stop not interpreted as failure. **Additional panic-safe hardening:** a WorkerPool RAII guardian requests native worker stop and joins every handle even if the listener thread unwinds, preventing JoinHandle detachment and native I/O after listener destruction. The listener uses catch_unwind around owned Rust callback work and publishes Failed(ListenerPanic) without concealing that result; the worker panic/reap path publishes Failed(WorkerPanic), drops all active worker leases, and shutdown now returns Err on a Failed native listener. Two new controlled panic tests independently passed with bounded waits and no leaked active count. Do not infer safety for process-abort or native SEH exceptions (not caught).

## D18 acceptance-sequence progress proof — coordinator implementation

Architecture `architecture.md` §12.6 and §12.8 D18 required measurable accept-loop forward progress, because an endpoint may remain bound while a listener thread is wedged. The coordinator implemented `health.acceptor_pass()` as the first instruction in every live accept-loop pass and `health.capacity_saturated()` on full worker-capacity passes. Both are lock-free, saturating and contain no secret material. A health consumer must compare **two samples** (strictly increasing sequence over a bounded observation window) rather than interpreting the phase `Listening` as a guarantee of no native wedge. If a listener has zero accepted requests, sequence still progresses on native accept timeouts. Once listener shutdown joins, sequence stops. At four active native channels, sequence still progresses while the adapter executes the 20ms no-accept backpressure loop. Two new headless tests prove those cases (and worker counters) with real Windows named pipes. A third new unit test verifies that both counters **saturate without wrapping at u64::MAX**. Latest complete suite **62 passed/0 failed/1 ignored**, strict Clippy green, full Task feature-on Cargo check exit 0. The three D18-specific tests were each rerun five times (15/15 successful), using the isolated native target directory. This completes the *implementation* of D18, pending independent architecture/acceptance sign-off; it does **not** prove a production realtime watchdog or operator-side sampling is already deployed.

## Boundaries & remaining proof obligations

The native fixture's application dispatcher is synthetic: its evidence is actual canonical C/native Windows named pipe and actual Task server adapter, not actual running Task Monitor/agent_api/renderer. No GUI or native installer was touched. A live Task production dispatcher parity fixture, operator-state wiring, terminal failure injection on real OS, stress under CPU saturation, canonical CTest, B6 production-equivalent performance, B8 hosted UI and explicit release ratification are still required.

The coordinator did not modify integration-owned agent_bridge.rs, lib.rs, Cargo manifests, MCP main.rs, or UI. The code has not been promoted to default transport; shipping/speedup claims remain prohibited until acceptance.
