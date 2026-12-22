# Task × VectorIPC — Wave 5 R1 deadline and MCP reply-wake breakthrough

Date 2026-12-13. Owner: coordinator source+native validation, client-adapter peer for async worker completion. Worktree: /webstormprojects/task. Product remains native VectorIPC feature OFF by default, legacy MCP transport default, NO RELEASE / NOT CERTIFIED.

## R1 native server problem / implemented repair

Before this wave, native Task src-tauri/src/vectoripc_server_adapter.rs allowed up to 3s frame receive/assembly and then a fresh 3s native response-send timeout AFTER a potentially long synchronous AgentAccess dispatch. It did not obey the architecture's single 3000ms operation budget. Sending a late reply could cross generation/lifecycle cancellation assumptions and artificially prolong an in-flight request.

Coordinator code now creates one monotonic request_deadline immediately after the first-byte readiness wait, using pending/engaged assembly_budget (including the pending 3s absolute-from-accept cap). Native receive, Task application dispatch/validation, normal response send, and oversize INVALID_FRAME error reply all spend from that SAME deadline. Before sending, saturating_duration_since(now) gives only remaining time; zero => close without emitting a stale result or replaying. send_app_error now accepts budget+generation_live closure (six args, strict Clippy clean) instead of a fresh blanket three-second grant. No C/native ABI, operation mapping, tokens, UI, sampler or default mode changed. A synchronous callback already underway cannot be interrupted; when it returns late, response is suppressed and channel destroyed safely by its native worker.

## New R1 regression coverage

- task/tests/vectoripc-server-adapter-fixture/src/r1_deadline.rs and test registration in src/lib.rs. Real canonical Windows native VectorIPC named pipe, synthetic deterministic application dispatcher. Three tests:
  1. 3200ms synchronous callback => no response, no replay, a fresh connected channel can execute the next correlation successfully (no global listener poison).
  2. 1650ms callback within the same 3s budget => correct native response, correlation and exact decimal FILETIME preserved.
  3. Canonically encode a real 32-byte VIPC native header, stage only first byte of JSON body, wait 1700ms, send remainder then 1650ms dispatch => cumulative deadline expired; worker closes before peer disconnect, zero responses, one app dispatch.
- Focused R1 3/3 PASS on actual Windows native pipe.
- Full Task native fixture after R1 and microprobe: cargo test --locked --offline -- --test-threads=1 **78 PASS / 0 FAIL / 1 intentionally ignored subprocess helper**, exit 0.
- cargo clippy --locked --offline --all-targets -- -D warnings: **EXIT 0**.
- Task src-tauri cargo check --locked --offline BOTH --features vectoripc and default feature-off EXIT 0 (only unrelated existing unused-code warnings). Source checked after R1; client-adapter changes to MCP manifest came later and their owner tested separately.

## New measured Windows client wakeup bottleneck

On this Windows workstation coordinator inspected actual agent-mcp/src/vector_ipc_client.rs:889-929 prior to peer modification: ordinary VectorIpcClient.execute() queued a worker Job into bounded sync channel then repeatedly polled std::sync::mpsc reply_rx.try_recv with tokio::time::sleep(1ms) on Empty. Tokio timer wake delay under Windows is frequently a ~15ms tick, and two scheduling wakes can form ~30ms. This matches, but does not by itself prove, performance worker's strange 30.4ms-per-call VectorIPC smoke versus earlier 0.62ms native smoke. The legacy pipe stayed ~0.71ms in both.

Coordinator added task/tests/vectoripc-server-adapter-fixture/src/reply_wake_probe.rs, 48 alternating samples in one tokio 2-thread runtime, worker send occurs after consumer is ready, no native I/O:
- Current mpsc.try_recv+tokio sleep(1ms) reply wake p50 **14.7685ms**, p95 **15.4552ms**, max **15.5069ms**.
- Event-driven tokio::sync::oneshot reply wake p50 **0.1799ms**, p95 **0.9963ms**, max **1.8419ms**.
- Isolated notification median ratio ~82x. This is NOT 82x native transfer speedup or proof of B6 adoption-grade performance; it is scheduling-overhead evidence only. Probe test passes and requires no new native ABI.

## Client-adapter peer implementation (independently attributed)

After coordinator sent source-backed root cause to client-adapter owner, that peer implemented a v3.7 change IN ITS OWN source files:
- agent-mcp/src/vector_ipc_client.rs: Job.reply from std mpsc Sender to tokio::sync::oneshot::Sender<WorkerReply>; worker thread still synchronously sends, while execute awaits tokio::time::timeout_at(tokio::time::Instant::from_std(deadline), reply_rx). On timeout or disconnected channel, poison and preserve no-replay; no reactor blocking. Depth-1 job queue, single-inflight gate, generation and native endpoint unchanged.
- agent-mcp/Cargo.toml Tokio feature adds sync; no new crates.
- Peer reported actual agent-mcp feature-on tests **33/33 PASS**, strict Clippy -D warnings EXIT 0, fast wake regression 30 replies <300ms repeated 5x PASS. Peer also independently reran coordinator fixture 78 PASS/1 ignored. This is attributed to that peer's actual run, not claimed as coordinator's command.

## Running B6 integration state

Integration owns real Monitor/AgentAccess Task fixture in src-tauri/src/bin/task_vectoripc_fixture.rs, performance owns scripts/bench-vectoripc-native-parity.ps1. Their bounded pre-oneshot smoke executed ABBA L/V/V/L over real fixture and MCP driver, 8/8 normalized correctness pass, health listening, tokens cleaned, no fixture processes leaked; the ~30.4ms native timing was anomalous. After v3.7 oneshot, performance has been instructed to rebuild and run A/B under a quiet window. DO NOT report adoption-grade p95 until equivalent real Task data, controlled CPU/timer state, repeated ABBA, 300-second idle and process CPU/allocation evidence. No speedup claim yet.

## Safety and remaining gates

Task Tauri/frontend, native sampler and Pcodec recorder, legacy pipe default, per-enable token/generation auth, seven product operations 0x100–0x106 and error flags unaffected. No new service/elevation/browser or live Task app restart. B1/B3 packaging/ratification, B4 remaining production load/health/UI, B6 actual robust real dispatcher A/B and 300s idle, B7 full installer/hosted integration, B8 hosted WebView2 UI remain independent. Source and reports untracked/uncommitted; do not git reset/clean/stash/commit broadly on this multiworker shared worktree.
