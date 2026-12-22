# Task × VectorIPC — Wave 4 comprehensive swarm reseed and H6 measurement

Date 2026-12-13. Swarm swr_k_4008b5691e8b4e24280263875200d7f951c80ef1: 20 managed peer sessions, OpenCode Go, Muse Ember 1.1 Free, high reasoning. Read this AND Wave 3/Wave 2/master handoffs, current architecture, acceptance and source before acting. Broker task DAG may lag source; 10 completed, 4 ready and 10 blocked; admissions are NOT execution/settlement.

## Product mission and invariants
Native VectorIPC is an explicit default-OFF experimental transport UNDER existing Task read-only MCP sidecar. Legacy named pipe stays the default; no UI/browser native pipe, no second native Task monitor/sampler or recorder, service, elevated helper or new mutation API. Exactly seven Task application operations 0x100–0x106 with original JSON v1/AgentAccess.dispatch_payload; exact FILETIME decimal identity; native VIPC/1.0 32-byte little-endian header, request cap 12,288 B and response cap 131,072 B, corr and FLAG_ERROR mirror WireResponse. Per-enable fresh 256-bit token checked by the original authorized dispatcher every request, never logged; same-user Windows DACL is not Task app authorization. Generation revoke checked before dispatch and UI emit. No replay after any ambiguous send, no native destroy racing I/O, four accepted channels maximum, zero product queue, bounded timeouts and join-before-destroy; invalid native env must fail closed without fallback.

## Current verified evidence
Wave 3 coordinator fixed a genuine terminal observer race in src-tauri/src/vectoripc_server_adapter/health.rs with exclusive atomic CAS PUBLISHING_TERMINAL, only the winning writer publishing final reason/error codes, masked intermediate Stopping state, final Release + reader Acquire. Architecture §12.11 and independent acceptance checked this; 66 native tests passed before new H6 tests. D18 accept_sequence now exists, with two-sample generation-scoped current() progress evaluation; phase alone is not proof of accept-loop progress. Integration-owned src-tauri/src/bin/task_vectoripc_fixture.rs has been created: hosts REAL Task Monitor and AgentAccess with one selected legacy or native transport per process, temp ready/token/pipe/health files, synthetic sources absent. Performance worker is actively implementing its equal-workload client harness; do not overwrite their files.

Most recent independent acceptance pnpm test run: 1,041 total, 1,038 passed, 0 failed, 3 skipped; pnpm build passed across 41 JS chunks. Earlier coordinator run had 1,038 total/1,035 pass as repo was evolving. Native Task cargo check --locked --offline BOTH default feature-off and --features vectoripc currently pass after integrator fixed accidental Monitor re-export gating. No default migration or release.

## NEW coordinator-owned H6 hard-budget native regression lane
Implemented in task/tests/vectoripc-server-adapter-fixture/src/h6_sla.rs and registered only in fixture src/lib.rs. Actual canonical Windows native named pipes, actual Task native server adapter, real worker pool/accept, deterministic synthetic read-only app dispatcher; no real Task production UI, no privileged action. Architecture §5 H6: listener gone within 300ms after generation disable, idle full shutdown within 600ms, busy with in-flight bounded dispatch within 3500ms. Tests assert the hard limits using Instant and print distributions:
- Revoked listener with four engaged authenticated native channels: 8 samples; p50 246.21ms, max/p95 262.55ms, ALL <=300ms without calling owner shutdown first; then join and verify 0 workers.
- Four authenticated engaged idle channels, full disable: 8 samples, p50 244.75ms, max/p95 260.69ms, ALL <=600ms.
- No-client full idle disable: 10 samples, p50 0.11ms, max/p95 0.14ms, ALL <=600ms.
- Busy native channel with controlled 2700ms dispatch: one sample shutdown 2700.69ms <=3500ms; generation revocation prevented a stale success reply.
- New H6 tests targeted 5/5 PASS; FULL fixture now 71 passed, 0 failed, 1 intentionally ignored subprocess-entry, exit 0, and strict Clippy -D warnings exit 0. Additional real raw-pipe test sends just two bytes of the VIPC header, revokes generation during native blocked frame assembly, verifies no application dispatch/worker leak, and measures complete shutdown 2957.40ms <=3500ms busy limit. Full evidence in coordinator-h6-native-measurements-20261213.md. These are local real native pipe measurements with a synthetic dispatcher. NOT CPU-saturation p99, 300-second idle, full production parity or release certification. No H6 default change or native implementation files changed in this lane.

## Highest-value remaining blockers
B1/B3 architecture release ratification versus isolated opt-in, Task-local vendored canonical C source SHA and unique links=vectoripc, clean offline MSVC and shipped installer proof.
B4 real production AgentAccess and feature-on/off behavior under real workload; D10 invalid runtime mode; H5 accept/backpressure and auth flood; native health and UI operator states; H6 under CPU load with actual Task dispatcher. New coordinator H6 tests improve evidence but do not independently close B4. No vendor/installer, CPU-saturation p99 or 300s idle evidence is inferred from the samples.
B6 still no adoption-grade equal frozen Task payload native persistent vs legacy per-call attach benchmark: validate serialized response equality, exact FILETIME, UI pending/ack, sampler epoch provenance, cold/warm and 300-second idle, parent+child CPU and allocations, p50/p95/p99. Do NOT claim >=30% p95 based on synthetic echo. Integration worker owns the new real-Monitor fixture. Performance owns parity scripts.
B7 headless Task pnpm tests/build and native on/off checks recently green, but full native runtime/installer and longer stress remain.
B8 hosted Windows WebView2 UI CI remains unverified; Task STYLE_GUIDE prohibits local browser tests.

## Role assignments and boundaries
task-audit: source audit real collector single ownership and truth of configured/listening/progressing states, generation and UI.
vipc-audit: native canonical C error status/phase mapping, DACL, poison, preaccept reset and native lifecycle.
baseline: frozen same Task JSON reference and legitimate legacy per-request attach measurement.
architecture: review exact new H6 results versus normative H5/H6; distinguish synthetic app dispatcher and production acceptance.
security-review: verify observer redaction, auth/generation, four channels, native fixture token temp-file ACL/cleanup and no process privilege.
sys-build: Task-local vendored pin/hash and unique native link reproducibility on MSVC.
ffi: canonical C ABI repr/offsets, timeout/pointer/handle lifetime.
rust-sdk: safe channel ownership, cancel/join-before-destroy, native phase semantics and finite timing.
server-adapter: independent coordinator H6 test review and missing admission-refusal telemetry; don't edit coordinator fixture.
client-adapter: no replay after attempted send, persistent recovery and bounded 6000ms client deadline.
domain-contract: seven real method golden fixtures, FILETIME string exact, FLAG_ERROR, UI ack.
streaming: bounded coalesced telemetry prototype ONLY; no product wire or sampler.
history: recorder chunk/gap/epoch fidelity prototype ONLY, bounded and no second sampler.
webview: Tauri-only browser boundary, redacted operator health UI, hosted B8 CI; no local browser.
engine-lifecycle: H6 generation and worker stop/join, independent daemon remains unapproved.
packaging: release packaging feature-on inclusion, default-off exclusion and no extra service.
fault-tests: canonical CTest/npm actual fault conditions, separate from coordinator Rust fixture.
performance: B6 equal actual Task fixture transports; no synthetic speedup claim.
integration: own production lib.rs/agent_bridge.rs/manifests and real-Monitor parity fixture; validate feature-off/no fallback.
acceptance: independent H6 rerun, B1–B8 evidence with NO RELEASE pending real production/hosted certification.

## Worker execution discipline
Read current source and every relevant handoff, reserve only owned files, use exact commands and measured results, publish peer handoffs. No sweeping git reset/clean/stash, no task-settle without real lease, no synthetic/queued messages reported as executed. OXP sometimes rejects admission pre-dispatch under SQLITE_BUSY: retry boundedly only when the error explicitly states it did not start. Don't reset live Task processes or use a local browser. Preserve legacy default and release NOT CERTIFIED.
