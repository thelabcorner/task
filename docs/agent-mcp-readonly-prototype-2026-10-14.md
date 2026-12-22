# Task agent-native MCP — native read-only + acknowledged UI navigation prototype

**Date:** 2026-10-14. **Scope:** a functional, opt-in Windows read-only native-management slice plus non-destructive desktop view navigation (with request ID + renderer acknowledgment). This is a developer preview, **not** complete native control or per-client authorization.

## What was actually added

| Owner | Implementation |
|---|---|
| `src-tauri/src/agent_api.rs` | Bounded native process discovery, exact instance-aware process inspection, status, recent in-memory Flight Recorder history, provenance, typed read errors, exact 64-bit Windows FILETIME as **decimal string**, generation-bound cursors, 20k-row tests. Reuses `Monitor::snapshot_since(0)`. |
| `src-tauri/src/agent_bridge.rs` | Opt-in, session-scoped native pipe. No listener at disabled startup. Windows user SID-restricted SDDL, SYSTEM access, reject-remote-client flag, exclusive first instance, maintained namespace ownership, 32-byte BCrypt RNG secret, constant-time credential comparison, per-request deadline/caps, revocation, wire v1. A separately guarded UI navigation lane emits only allowlisted view IDs to the existing `main` renderer and tracks an exact confirmation receipt. **A new session-owned bounded activity buffer (up to 64 operations)** stores only sanitized operation name, timestamp and result, preventing revoked-session events crossing into a later session. |
| `src-tauri/src/lib.rs` | Small Tauri `get_agent_connection`, `set_agent_connection`, `get_agent_activity` and exact `agent_ack_view` commands with managed `AgentAccess`; no changes to the native sampler, archive writer or Win32 mutation owners. |
| `agent-mcp/` | Independent Rust sidecar using official `rmcp` 3.5.1; serves six MCP stdio tools: `task_status`, `task_find_processes`, `task_inspect_process`, `task_recent_history`, `task_open_view`, `task_ui_status`. Does not import Tauri or collect Windows system data. Returns structured results and typed tool failures. |
| `src/components/agent-access-panel.tsx` | Native Settings → Integrations with opt-in toggle, session-only connection instructions, secret-safe on-screen redaction, clipboard configuration action, capabilities and limitations. Activity tab displays a bounded snapshot of native sanitized session event history with manual refresh (no polling); clears on disable. Lazy-loaded. |
| `src/app.tsx` | Existing React navigation reused for agent UI requests; a post-commit renderer acknowledgment is reported to native Task. Same-view requests also acknowledge. No independent UI router. |
| `scripts/test-task-mcp.mjs` | JSON-RPC/MCP client smoke, genuine 2026-07-28 stateless discovery and 2025/2024 handshake modes, tool discovery, real pipe calls, schema rejection and fail-closed UI request in native-only test harness. |

## Local developer setup

1. Build the companion with `cd agent-mcp && cargo build` on Windows.
2. Start Task from this checkout as usual. The integration is **off by default**.
3. Open **Settings → Integrations → Connections** and enable local agent access.
4. Click **Copy configuration**, paste into a trusted local MCP client's configuration, and replace `task-mcp.exe` with the actual absolute executable path (e.g. `<repo>/agent-mcp/target/debug/task-mcp.exe`) unless on PATH.
5. Select the correct client dialect in Task: **OpenCode/OpenFork V1**, **OpenCode V2**, or **Claude Desktop**. Click Copy configuration and merge the snippet under the proper object; do not overwrite unrelated settings. Start/reload the MCP client. Four native read-only tools and two non-destructive UI-navigation tools are advertised. **Disabling access or closing Task invalidates the session credential.** At the next launch, opt in and configure a new session.
6. To test the stand-alone protocol without Task: `node scripts/test-task-mcp.mjs`. To test live attachment, set `TASK_MCP_PIPE`, `TASK_MCP_TOKEN`, and optionally `TASK_MCP_EXE` to values from an enabled Task instance, then run the same script.

**Security:** Configuration contains a bearer secret, although the on-screen preview masks it. Do not paste the actual config into logs, issues, or messages. Avoid untrusted agent host executables. Read-only native observation still exposes sensitive process names, CPU and memory profiles. UI navigation is permitted but **no native Windows mutation** is available; no remote, elevated, persistent, unattended, or privileged access is provided.

## Wire v1

Each sidecar tool opens a single-use duplex Windows pipe handle, writes a 4-byte little-endian length followed by bounded JSON, and reads a correspondingly framed response:

- Request `{version:1, token:string, method:"status"|"findProcesses"|"inspectProcess"|"recentHistory"|"openView"|"uiStatus", params:object}`.
- Reply `{ok:true, data:...}` or `{ok:false, error:{code,message,retryable}}`.
- Request maximum: 12,288 bytes. Response maximum: 131,072 bytes. Per-stage operation deadline: 3 seconds. Client deadline: 6 seconds.
- Named pipe is local-only, with restricted per-user ACL; no network port. Version and credential must match before native read. Client connect retries are restricted to pre-request attachment race; **no replay** after transmission.
- At most one processed request and one waiting bound pipe instance; no CPU-tight polling loop.
- `status` uses one immutable Monitor generation. `recentHistory` returns at most 40 already-retained ring frames (five historical CPU leaders per frame maximum), with source evidence and recorder backpressure metadata; it does not read the on-disk archive. `findProcesses` returns at most 100 projections (default 25) with source timestamp and sample readiness. Continuation cursor is bound to generation and query; source changes return `STALE_CURSOR` rather than silently mixing frames. `inspectProcess` returns the existing native telemetry row only for an exact PID and, when supplied, matching original decimal `creationTicks`; a recycled PID returns `STALE_IDENTITY` rather than unverified details.
- The exact `creationTicks` decimal string is never routed through a JavaScript number. Process rows with missing exact creation identity are flagged non-actionable.
- `openView` accepts only Task's existing 9 workspace view IDs. The bridge returns `pending` and an exact `requestId`, never claims navigation complete on event dispatch. After the main React renderer commits the view, it acknowledges that exact ID using `agent_ack_view`. `uiStatus(requestId)` returns `confirmed` only for this acknowledgment; wrong and superseded IDs fail closed. The native-only integration harness has **no renderer**, so its UI navigation test verifies `UI_UNAVAILABLE`, not a fake successful navigation. Actual desktop view E2E requires a GUI process.
- Activity logs **only authenticated** local agent requests, in memory, capped at 64 entries per session, and is exposed to the native Settings UI on demand; no periodic wakeups, disk writes, credentials, request parameters, process names, or untrusted agent-provided text. Both the activity ring and navigation pending-state are owned by the live session. Old session buffers cannot contaminate a new session even if an old client request races a disable/reenable. Navigation request IDs begin at a cryptographically random 48-bit offset, remain exactly representable in JavaScript, and prevent stale renderer acknowledgments from confirming a different session's navigation.

## Nonclaims / remaining work

- **Not a production profile manager:** one session token is shared among intentionally configured clients, and no persistent encrypted per-client enrollment, per-client revocation, expiring profiles, or source identity attestation exists yet. The 64-entry ephemeral activity trail cannot attribute a call to a specific agent and is not a durable audit log.
- **Not complete process/action parity:** no agent-driven native mutations, service/startup changes, persisted Flight Recorder archive scans, detailed UI process targeting, exact termination, native approvals or durable operation receipts. Existing in-memory recorder reads, exact process inspection, and acknowledged main-view navigation are present. Do not advertise capabilities not implemented.
- **Not installed/packaged yet:** sidecar is a separate developer build, not bundled/signed/discovered by a release installer. No automatic MCP client config writes or auto-repair. Six-tool optimized `task-mcp.exe` measured **950,272 bytes (928 KiB)** on Windows.
- **Not necessarily low-latency at scale:** native snapshot sorting currently sorts matching references for each page. Synthetic 20k-row correctness is tested; per-page latency/bytes and CPU under high concurrent clients still require dedicated measurements.
- **Not proven against malicious same-user code:** explicit SID ACL and ephemeral bearer secret reduce exposure, but don't defend against a compromised local user session. Per-client binding and process identity checks are forthcoming.
- **No full AX-16 efficacy claim:** real model+host trajectories, task corpus comparisons, Windows desktop GUI navigation E2E, and memory/wakeup/sampler p99 under concurrency remain pending. The native-only cross-process integration verifies all three listed MCP revisions. Standalone sidecar release binary size can be measured from `agent-mcp/target/release/task-mcp.exe`; do not extrapolate to Task's main process.

## Verification

From Task root:

```powershell
pnpm exec tsc --noEmit
pnpm test
pnpm build
cargo test --manifest-path src-tauri/Cargo.toml agent_ --lib
cargo check --manifest-path src-tauri/Cargo.toml --lib
cargo build --manifest-path agent-mcp/Cargo.toml
node scripts/test-task-mcp.mjs
```

Real cross-crate Windows integration test `agent_bridge::tests::real_mcp_sidecar_reads_the_existing_native_sampler` checks a genuine Task native producer via the official RMCP stdio companion and Node client against MCP `2026-07-28` stateless discovery and `2025-11-25`/`2024-11-05` handshakes. **A 2026-07-28 client does not use the legacy `initialize` handshake.** The test is conditional on the companion executable being present. Run the sidecar build first, and **check the test output** rather than assuming it executed.

## AX-16 continuity

- **Observed/implemented:** six-tool allowlist; explicit query schemas; bounded typed results; freshness/provenance; cursor stale recovery; win32-local opt-in and revoke; fail-closed missing service; round-trip tests; UI navigation request/ack state machine; 64-entry in-memory sanitized session activity trail; native isolated legacy+modern MCP trials.
- **Experimental:** native read-only/GUI navigation bridge, pending separate app GUI E2E and OS resource-profile tests.
- **Unimplemented:** per-client policy, mutating action preview/approval/receipt, durable replay, delegation policy, task-trajectory success, permanent/authorized activity log.
- **Next:** desktop GUI E2E on production app build, measured footprint, automatic packaging/sidecar discovery, then per-client enrollment+revocation and native mutation approvals with durable receipts. Keep all work additive and preserve concurrent dirty checkout changes.

No Git reset/staging/commit is required for this prototype.
