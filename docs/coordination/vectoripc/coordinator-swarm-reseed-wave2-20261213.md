# Task × VectorIPC — second-wave comprehensive swarm reseed (2026-12-13)

Swarm ID: swr_k_4008b5691e8b4e24280263875200d7f951c80ef1. All 20 members: OpenCode Go / Muse Ember 1.1 Free / high reasoning. This document updates coordinator-swarm-reseed-20261213.md (read both). Do not treat scheduler admissions as completion or code existence as certification.

## Scope and mission
Implement native-only VectorIPC beneath Task's existing opt-in read-only MCP sidecar. The legacy named pipe remains the default. Do NOT replace Tauri/WebView2 IPC, spawn a second sampler/recorder, add unrelated process mutation abilities, privilege elevation, daemon, unreleased operation codes, or UI browser testing. Preserve single Arc<Snapshot> native collector, bounded history, existing PcodecRecorder and FILETIME exact identities.

## Native protocol and invariants
Canonical 32-byte LE VIPC/1.0 header; product app JSON version 1, C ABI version 1; Task endpoint token task.snapshot. Exactly seven ops 0x100..0x106 (status, findProcesses, inspectProcess, recentHistory, openView, focusProcess, uiStatus). No competing codecs/headers. Per-enable 32-byte random credential, strict constant-time per-request auth through AgentAccess.dispatch_payload, no token in endpoint, logs, telemetry or renderer. Native DACL grants current-user session peers only, NOT application authorization. Request cap 12288, response cap 131072; error frame FLAG_ERROR iff app ok=false. Unknown app op authenticated then UNKNOWN_METHOD; known method/op mismatch never dispatches. Status 10/11 attach retryable BEFORE first send; internal status 6 terminal; after send ambiguous => no replay.

Server: max 4 engaged native channels and no local dispatch queue; 250ms accept/readiness polling, 3s first frame from accept and 3s assembly per frame, 30s engaged idle. 3rd consecutive NOT_AUTHORIZED is parseably returned then close; separate 5th unauthorized within 60s closes silently. Generation check before dispatch and before any UI emit. Native channel handles joined before destroy and NEVER joined while holding AgentAccess state or adapter mutex. Recover ONLY Transport(PeerClosed, Phase.Accept) after canonical reset; other fatal IO stays fatal. Compile feature default OFF, runtime native-owned explicit transport selection; no silent fallback. Browser synthetic preview is never native.

## Fresh evidence, not claims
Coordinator isolated native fixture: 47 PASS / 0 FAIL / 1 intentionally ignored child entry, strict Clippy -D warnings PASS. Eight new coordinator tests cover four persistent concurrent clients x32=128 correlated calls, fifth capacity refusal, same endpoint rebind and credential rotation, four engaged idle worker shutdown, unknown app op authenticated, actual separate Windows child server kill/restart and no invisible request replay, partial two-byte raw VIPC header without blocking a healthy client, 96 ghost-client preaccept disconnects without listener death. Four sensitive regressions repeated 5x each, 20/20 PASS. The fixture application dispatcher remains SYNTHETIC; it does not certify Task live dispatcher or adoption-grade performance.

Other peers independently report agent-mcp feature-on 27/27 PASS with strict Clippy, src-tauri agent_bridge feature-on 20/20 PASS, native adapter tests 9/9 PASS, canonical isolated Windows CTest 10/10 PASS. Real MCP stdio modes: feature OFF+vectoripc => NOT_CONFIGURED; feature ON without native server => timeout without fallback; legacy default remains legacy. Acceptances eighth amendment agrees 47 PASS / 1 ignored, but verdict is NO RELEASE / NOT CERTIFIED.

Previously reproduced-and-fixed client bug: sync_channel(1) CloseChannel control message occupied only queue slot before immediate next Job -> false TaskUnavailable; owner changed to atomic close_requested consumed before next job. Deadline test now send-entry-synchronized. Previously reproduced-and-fixed native server bug: preaccept ghost disconnect killed listener -> healthy follow-up EndpointNotFound; coordinator now retries only native ACCEPT PeerClosed after transport reset. No silent generalized retries.

## Outstanding blockers and coordination
B1 architecture freeze/ratification: newer architecture.md supersedes stale earlier text. Historic sys-direct intent vs current Task safe Rust SDK implementation needs explicit adjudication; no implicit ratification.
B3 release vendored native ABI pin, unique links=vectoripc, offline Cargo/installer packaging proof.
B4 C4/N4: listener spawns after synchronous bind, and may terminate on accept/worker spawn error with no app-visible typed terminal health. A bound endpoint does NOT prove continuing worker liveness. Response oversize, protocol close and admission refusals need bounded redacted diagnostics. B4 D10 invalid runtime native mode/env fail-close and honest operator state. B4 exact app dispatcher parity, correct token/FILETIME/activity/UI ack.
B6 true production-equivalent Task frozen workload against legacy per-request connect and VectorIPC persistent; same JSON, request and response equality vs in-process agent_api; cold/warm, 300-second idle, CPU, allocations, p50/p95/p99; synthetic echo numbers cannot substantiate >=30% p95.
B7 full Task build/test both feature modes, B8 hosted UI CI. Do not claim performance, production readiness, release or default adoption until independent acceptance.

## EXCLUSIVE coordinator independent lane
Coordinator owns native listener health/terminal reason contract: new task/src-tauri/src/vectoripc_listener_health.rs, surgical integration into coordinator-owned task/src-tauri/src/vectoripc_server_adapter.rs, and tests under task/tests/vectoripc-server-adapter-fixture. Intended design: lock-free redacted health snapshots, typed immutable terminal causes after unexpected listener exit, finite counters for accepted/recovered/failed sessions and errors, no credentials/no payload/no process command lines, no allocations in native hot path. This directly addresses C4/N4 without changing Task's sampler. Coordinator will publish a concrete API for integration agent to wire into operator-visible state. Integration alone owns src-tauri/src/agent_bridge.rs, lib.rs, manifests, main.rs and any UI. Server peer may independently review; DO NOT concurrently edit coordinator-owned files.

## Role assignments and context
task-audit: verify sampler single ownership, agent session mode/revocation, and stale 'enabled' state risk.
vipc-audit: canonical native accept reset and Win32 C ABI error status/phase; distinguish recoverable from poisoned.
baseline: native legacy pipe parity semantics, fair workload method without echo microbench as product speed.
architecture: reconcile actual SDK vs old sys-direct text, bless isolated feature-on only, ratification separate from release.
security-review: cross-transport token isolation, endpoint being public, fail-close env, generation and terminal health redaction.
sys-build: pinned Task-local vendor and exact SHA/MSVC source provenance, avoid sibling native link duplicate.
ffi: repr(C) 24-byte message / 12-byte error, 19 exact FFI calls, alignment and timeout tests.
rust-sdk: channel/server ownership, safe Drop after finite native work, error classification, concurrency and no UB.
server-adapter: independent review of coordinator source and new typed health API; do not edit coordinator files uncoordinated.
client-adapter: preserve atomic close_requested, hard 6s request budget, no replay after ambiguous send; strict crate Clippy.
domain-contract: exact JSON v1 fixtures, seven ops, FILETIME text fidelity, method mismatch.
streaming: experimental bounded latest-value subscription, no production unapproved op or duplicate collector.
history: experimental recorder range chunking/gaps/source epochs and backpressure; no production op.
webview: maintain Tauri UI boundary, synthetic preview, hosted UI CI B8; no local browser.
engine-lifecycle: native lifecycle generation and single-collector lease; independent daemon remains unapproved.
packaging: feature-off binaries, Task-local vendored native packaging, no unwanted install dependencies/services.
fault-tests: canonical C failure tests including ghost disconnect; separate from coordinator Rust fixture.
performance: equal Task JSON workload, CPU/allocations and 300s idle; coordinate integration on real dispatcher fixture.
integration: own production app entrypoints, native opt-in env and D10, adapt future health() snapshot after coordinator contract; no dual listener.
acceptance: own independent B1-B8 release gate, repeat source-backed validations, preserve NO RELEASE until real parity.

## Worker contract
Read BOTH coordinator reseeds, latest architecture and acceptance, security review, Task STYLE_GUIDE, canonical VectorIPC AGENTS, and your relevant exact source before writing. Check ownership and current peer status. Make concrete code/test/review progress in your owned lane, publish source lines and exact commands/results. Never force settlement of a task blocked by scheduler or claim steering delivery equals execution. No unrelated git reset/clean/stash, bulk-format, live app restarts, browser tests, or unsupported implementation claims.
