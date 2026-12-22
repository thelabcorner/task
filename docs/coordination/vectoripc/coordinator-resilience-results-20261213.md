# Task × VectorIPC — coordinator native resilience lane evidence

Date: 2026-12-13
Owner: coordinator. This lane is independent of Task production integration, native C fault tests, performance and acceptance.
Source: task/tests/vectoripc-server-adapter-fixture/src/resilience.rs (new) and minimal src/lib.rs registration. Fixture edition set to Rust 2024 because the actual imported MCP client module now uses 2024 let-chains; the canonical vectoripc SDK itself remains Rust 2021 and unchanged.

## New adversarial tests (real native Windows named pipes, synthetic Task application dispatcher)

1. Four persistent concurrent native channels, each 32 fully correlated requests: 128 exact successful calls, no duplicate or mismatched response.
2. Endpoint singleton rejects second bind; listener clean shutdown then rebind same token, previous credential rejected and new credential accepted.
3. Four engaged idle channels join before destroy; stop drains within a permissive 3s regression budget (NOT a certification of native H6 600ms SLA).
4. Unknown app operation requires product auth before returning UNKNOWN_METHOD; channel remains usable for normal status afterwards.
5. Separate child-server process is killed/reaped after a success. Existing MCP client receives an error on its stale channel; a fresh process and fresh MCP client recover, without invisible replay.
6. FIFTH client request does NOT dispatch while 4 engaged channels consume Task's explicit admission capacity, even if native pending OS handle exists.
7. Raw native Windows named-pipe client transmits only 2 bytes of VIPC header; a second normal client succeeds while malformed sender holds its 3s assembly period, no partial frame dispatched, healthy client still operates afterward. No privileged/process-side effects.

## Verified commands and exact results

Working dir task/tests/vectoripc-server-adapter-fixture; isolated Temp CARGO_TARGET_DIR.

- Earlier full suite after first 5 new tests: 44 passed, 0 failed, 1 ignored, strict cargo clippy --locked --offline --all-targets -- -D warnings PASS.
- Targeted fifth-capacity test: PASS (1 test).
- Targeted partial native header test: PASS (1 test, 3.48s).
- Latest FULL suite after all 7 new resilience tests: cargo test --locked --offline -- --test-threads=1 **EXIT 101**, 44 passed, 2 failed, 1 ignored; the SEVEN coordinator resilience tests ALL passed. Do not report full suite green. Strict Clippy was skipped by the chained command because cargo test failed.

## Critical existing MCP client races revealed by combined suite

F1: task/agent-mcp/src/vector_ipc_client.rs:1646-1683 test invalid_frame_delivered_then_channel_locally_abandoned failed at :1678: next execute("status") returned Call(TaskUnavailable) instead of fresh-channel result. Current client uses sync_channel(1) worker queue and a CloseChannel control message queued by abandon_channel with try_send, immediately followed by a new Job submitted by try_send. If the worker has not yet dequeued CloseChannel, the single bounded slot is full and the healthy Job is rejected and client poisoned, despite no in-flight application request. This is a real queue/lifecycle correctness race, not an app server issue. Architectural repair (client owner only): consider a dedicated atomic abandon_requested intent consumed on the worker before the next Job, removing control-message competition; or another proven single-owner FIFO mechanism with explicit capacity/ordering proof. No blind sleeps/retry after ambiguous send, no unbounded queue.

F2: task/agent-mcp/src/vector_ipc_client.rs:1752-1773 test async_deadline_poisons_misbehaving_link_without_replay failed at :1768: expected sends=1, observed 0 under a 30ms total deadline. A worker may not be scheduled to send within 30ms under contention. Test must synchronize reaching the intentionally misbehaving receive phase to assert the post-send case, or explicitly branch on before-send vs after-send verified status; never relax production no-replay semantics. Client owner was separately instructed to fix and reproduce under scheduling pressure.

Steering accepted for client-adapter, integration, security-review and acceptance peer sessions, with source path and exact failure. Existing client files are owned by client agent, coordinator intentionally did not overwrite those.

## Further qualification gates

- Rerun strict Clippy and the FULL suite after client-owner fix. Repeat under realistic concurrent builds; classify proven suite results distinctly from isolated test results.
- Run actual Task AgentAccess auth/version/activity/PI+D identity under feature-gated binary; our dispatcher is synthetic.
- Canonical native C CTest/npm fault tests owned separately by fault-tests agent.
- Production legacy-vs-VectorIPC parity on equal frozen Task workloads and real Task dispatcher remains unmeasured.
- Host UI CI, complete native Task test/build, runtime toggle and installer gating remain independent requirements.

## Follow-up closure: fixes verified

A separate coordinator-owned ghost-client test used 96 rapid raw named-pipe connect/disconnect attempts. Initially it FAILED: a healthy follow-up client received native EndpointNotFound. Root cause: task/src-tauri/src/vectoripc_server_adapter.rs listener_loop broke on every non-timeout accept error. Canonical vipc_win_pipe.c resets its listener before emitting ACCEPT-phase PEER_CLOSED for a pre-accept disappearing client. Coordinator patched the adapter to continue ONLY on Transport(Status::PeerClosed, Phase::Accept); fatal IO, CancelStuck, BUSY and poisoned listener still break. Previously failing native ghost test now PASS.

Client-agent independently fixed the two client findings without coordinator edit ownership conflicts: close-request now an atomic flag consumed by worker before next Job (depth-one job queue no longer contends with CloseChannel), and test-only deadline scheduling was synchronized.

Latest complete run, cargo test --locked --offline -- --test-threads=1 with Rust 2024 fixture and isolated target: **47 passed, 0 failed, 1 ignored**. Strict cargo clippy --locked --offline --all-targets -- -D warnings **PASS**. Eight new coordinator resilience tests all PASS, including raw partial header and ghost-peer survival. This **supersedes** the earlier 44/2 failing snapshot (preserved above as useful regression provenance). Full production Task remains unverified, no speedup or release claimed.

## Repeated focused stability evidence

Coordinator reran four high-risk tests five times each, using cargo test --locked --offline and isolated target directory: ghost_clients_disconnect, fifth_request_never_dispatches, invalid_frame_delivered_then_channel_locally_abandoned, async_deadline_poisons_misbehaving_link_without_replay. **20/20 focused runs passed** (five complete rounds, zero failures). This is targeted stability evidence, not proof of deterministic scheduling or release-grade p99 behavior.

This document is a time-stamped evidence handoff, not certification or endorsement of a default transport switch.
