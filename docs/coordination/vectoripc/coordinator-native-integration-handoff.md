# Task × VectorIPC — coordinator native adapter handoff

Date: 2026-12-13
Status: real native adapter/client compiled and tested (39 passing headless tests including separate Windows server process); the integration agent has since begun default-OFF Cargo feature wiring in the Task binary, but actual live Task behavior, production runtime opt-in, performance parity and independent certification remain unverified.

## New uncommitted files

- task/src-tauri/src/vectoripc_server_adapter.rs — opt-in native listener over the Task-local safe VectorIPC SDK. Max four channels, zero local queue, 250ms accept/readiness polling, 3s pending/assembly/operation budgets, 30s engaged idle, app-layer correlation/operation validation, request cap 12288, response cap 131072, bounded worker joins, generation liveness checks, parseable THIRD unauthorized response followed by close, separate sliding 60-second FIFTH failure silent-close. All actual application auth/dispatch remains in AgentAccess.dispatch_payload.
- task/agent-mcp/src/vector_ipc_native_link.rs — implementation of existing BlockingLinkFactory/BlockingChannel over Task-local VectorIPC SDK, no native I/O on Tokio reactor. Native errors map into existing LinkError status/phase/platform code; caller-owned fixed response buffer.
- task/tests/vectoripc-server-adapter-fixture/Cargo.toml, Cargo.lock, src/lib.rs — isolated synthetic dispatcher and endpoint; includes actual Task MCP VectorIpcClient source and native link/server modules. No live Task process, credentials, browser, or production dispatch.

## Verified results

Command from task/tests/vectoripc-server-adapter-fixture, with isolated CARGO_TARGET_DIR:

- cargo test --locked --offline -- --test-threads=1 -> PASS 39/39, zero failed, one intentionally ignored child-server entry test. Includes a separate Windows server process and real MCP-client IPC.
- cargo clippy --locked --offline --all-targets -- -D warnings -> PASS.
- rustfmt --edition 2021 --check on two coordinator transport modules -> PASS.

39 passing tests include 9 native server tests, 3 native-link tests, 24 MCP-client tests (including endpoint-busy correction), 2 threaded end-to-end tests, and 1 genuine separate-process server/MCP-client end-to-end test. One ignored child-process entry test is intentionally invoked by the parent process test. Verified real native transport, request correlation, FLAG_ERROR semantics, exact FILETIME >2^53 string fidelity, NOT_AUTHORIZED application error, no replay, oversize handling, generation revocation and bounded graceful shutdown. The separate-process fixture starts a distinct server process, waits for ready-after-bind, calls the actual MCP-client state machine, and verifies the child exits within a finite deadline. The application dispatcher and snapshot data remain synthetic: no production Tauri integration or Task-vs-legacy p95 superiority is claimed. Tokio offline lock resolved using existing agent-mcp pinned dependencies because fresh offline resolution of yanked pin-project-lite 0.2.17 was rejected; no network fetch.

Task-local vectoripc-sys prior coordinator lane: 7/7 vendored source SHA matches, six native FFI tests PASS, release and clippy PASS. Existing sys build.rs/test formatting differences remain scoped to sys-build/ffi owners.

## Exact remaining integration contract

- Integration sole owner of existing src-tauri/agent-mcp Cargo manifests and lib.rs/main.rs/agent_bridge.rs entrypoints. Add default-OFF vectoripc feature on both sides. Depend only on Task-local crates/vectoripc and its single crates/vectoripc-sys instance; never co-resolve sibling vector-ipc/rust/vectoripc-sys with duplicate links=vectoripc.
- Invoke AdapterSession::start(generation, AdapterHooks {generation_live, dispatch}) only after explicit AgentAccess enabling in selected VectorIPC mode. Production endpoint token is fixed to task.snapshot. Start binds synchronously; do not publish readiness on bind failure. The adapter never holds a credential or creates a sampler.
- dispatch callback converts AgentAccess.dispatch_payload(generation, payload) to DispatchOutcome {payload,ok}. Preserve its version/constant-time token/activity/UI navigation logic. generation_live callback must consult an ATOMIC generation mirror rather than lock state.
- DEADLOCK WARNING: AgentAccess.change_with_app disables while holding its state mutex and drops LiveSession there. If native listener shutdown joins workers whose generation checks or dispatch need that same mutex, a lock inversion can deadlock. Revoke atomic generation, extract listener ownership under lock, release mutex and only THEN join. Do not detach native threads to hide this.
- MCP main registers native link factory and VectorIpcClient only under feature; explicit TASK_MCP_TRANSPORT=vectoripc with TASK_MCP_VIPC_ENDPOINT=task.snapshot and 64-hex per-enable TASK_MCP_TOKEN, preserve legacy mode when unset. No cross-mode endpoint interpretation, no silent fallback or resend after any attempted send. Pin client overall timeout 6000ms.
- REAL INTEROP BUG RESOLVED: client-agent corrected LinkError::is_attach_retryable to accept native ENDPOINT_BUSY=11 and ENDPOINT_NOT_FOUND=10; internal BUSY=6 is terminal. Independently verified current client source lines 142-147 and 466-476 and the native combined fixture's internal_busy_is_terminal_not_attach_retryable test. All 39 tests and strict Clippy pass.
- The adapter is a native transport module. It must be wired through a generation-safe, opt-in lifecycle, with actual AgentAccess auth, and shutdown should be tested under live Task domain operations. Do not claim 3500ms worst-case disable while synchronous product dispatch is unmeasured.
- The later parity fixture must compare legacy Task named pipe versus VectorIPC with the SAME frozen Monitor dataset, JSON methods, response semantics, process identity and UI pending/ack semantics. Record p50/p95/p99, CPU, cold/warm, allocations, idle and correctness. Synthetic VectorIPC echo figures alone are not adoption-grade. Streaming, recorder bulk and independent-engine deployment remain separately gated.

## Ownership and next actions

Server-agent: review current native adapter against latest normative architecture and settle assigned task after independent validation.
Client-agent: review native link, preserve verified attach retry 10/11 correction and settle after tests.
Security: review authorization, generation and shutdown lock ordering before production opt-in.
Integration: implement default-OFF production wiring, avoid lock inversion.
Performance/acceptance: run production-equivalent parity and independent certification.

No production default change or release is authorized by this handoff.
