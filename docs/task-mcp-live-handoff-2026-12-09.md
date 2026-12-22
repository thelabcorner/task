# Task MCP installed-client handoff — 2026-12-09

Goal: `gol_da219a488ffe8A56ObJf29m2zL` — absolute installed companion path in Agent access
config + live installed negotiation verification. Companion: `task-mcp.exe` (read-only stdio
sidecar, `agent-mcp/src/main.rs:1-2,150-183`), installed at
`C:\Program Files\Task\task-mcp.exe`, SHA-256 `20b672ee1971d50d065c71dfc6db37e5c6288b350faaa3ad813a0bb448cd284e`
(byte-identical to the Dec 1 candidate embedded sidecar). **NotSigned; no signed/release-ready claim.**

## Code change (source only — not yet in the installed binary)

- `src-tauri/src/agent_bridge.rs`: new `AgentConnection.mcpExecutablePath` (camelCase),
  populated in all states by `resolved_mcp_executable_path()` — pure helper
  `sibling_mcp_executable_path(current_exe)` joins `task-mcp.exe` onto the exe's parent
  (non-empty parent required); resolver returns it only if the file exists. Read-only semantics unchanged.
- `src/lib/agent-mcp-config.ts` (new): extracted `clientConfiguration` + `companionCommand`
  (absolute backend path, else the explicit bare-name dev/web fallback).
- `src/components/agent-access-panel.tsx`: Connection/DISABLED carry the new field; clipboard
  config and redacted preview use `companionCommand(connection.mcpExecutablePath)`; instructions
  now state the installed companion path directly when reported, else the build-it-yourself fallback.
- Mocks updated: `scripts/ui-readiness.mjs` (`mcpExecutablePath: null`),
  `scripts/ui-agent-focus.mjs` (absolute mock path).
- `scripts/test-task-mcp.mjs` live branch minimally adapted for a real GUI: `task_focus_process` /
  `task_open_view` accept a typed success (PENDING payload) **or** a coded fail-closed error;
  `task_ui_status` asserts a string state and logs the actual value. Renderer-less harness behavior
  (fail-closed `UI_UNAVAILABLE` etc.) still passes those branches.

Post-change SHA-256:
`agent_bridge.rs A48AB936…775531`, `agent-access-panel.tsx EC37B3F3…E437`,
`agent-mcp-config.ts 3155453D…91FF`, `ui-readiness.mjs BE670F09…17`,
`ui-agent-focus.mjs 9607C906…B96E`, `test-task-mcp.mjs 1F876C13…264`,
`agent-mcp-config.test.mjs 5A58D55A…BF4995` (repo has no commits; hashes are the audit trail).

## Tests actually run

- `node --test tests/agent-mcp-config.test.mjs` — **2 passed**: absolute path emitted for
  opencode-v1 / opencode-v2 / claude dialects with pipe+token env preserved; bare name only as fallback.
- `cargo test --manifest-path src-tauri/Cargo.toml --lib agent_bridge` — **14 passed**, including
  new `sibling_mcp_path_resolves_next_to_current_exe` and `disabled_state_never_exposes_credentials`.
  (First run of the new test failed on `Path::parent("task.exe") == Some("")`; helper now requires
  a non-empty parent — real `current_exe` is absolute, installed behavior unchanged.)
- Full project `tsc --noEmit` — **exit 0**. (A scoped temp-tsconfig check flagged only the
  pre-existing CSS side-effect import; the project config is clean.)

## Live installed verification (actuals, redacted)

Operator enabled Agent access in the installed app and copied the session configuration.
The credential was read from the clipboard into process environment only — never printed,
logged, or persisted by the agent; the first clipboard-clear attempt failed
(`Set-Clipboard ""` throws on PS 5.1), then cleared with a single space and verified blank.

- Non-live vs installed exe (`artifacts/mcp-live-20261209/nonlive-installed.log`):
  `PASS: 2026-07-28 MCP stateless discover/tools/call; fail-closed when bridge is unavailable` +
  invalid-argument rejection. Installed sidecar launches and negotiates.
- Live vs installed app (`artifacts/mcp-live-20261209/live-installed.log`, exit 0):
  `PASS: 2026-07-28 real Task sampler attached via authenticated MCP; 3-row query bounded` +
  invalid-argument rejection. Script-asserted actuals: `task_status` live sequence > 0,
  bounded `task_find_processes` rows, identity-checked `task_inspect_process`, history frames.
  - `task_focus_process`: no acceptance logged → took the coded fail-closed branch
    (one of `UI_UNAVAILABLE|STALE_IDENTITY|PROCESS_NOT_FOUND`; exact code not in output).
  - `task_open_view(recorder)`: **accepted as PENDING** —
    `{"confirmed":false,"requestedView":"recorder","state":"pending","requestId":171720200946746}`;
    immediate `task_ui_status` returned `state: pending`. Navigation delivery was **not**
    confirmed within the probe; record it as pending, not opened-by-evidence.
- After the run the session credential exists only in the still-enabled app session;
  turn Agent access off (or close Task) to revoke it, and re-enable to mint a new one.

## Boundary (plainly stated)

The installed Dec 1 binary **predates** the panel/backend patch above: its GUI still emits the
bare `task-mcp.exe` name. The live run verified negotiation against the installed sidecar exe and
the installed app's pipe (protocol unchanged by the patch except the added serialization field,
absent in the installed build). Exercising the new absolute-path panel requires a rebuild,
new source-freeze, and reinstall — **not done here**.

## Not claimed

- Third-party client connection (OpenFork/OpenCode/Claude Desktop) not separately run;
  `scripts/test-task-mcp.mjs` acted as the protocol client.
- `task_ui_status` confirmation polling to `confirmed` not captured (pending at probe time).
- Signing/publisher approval: **outstanding** (`NotSigned`).
- No System32 or IFEO changes were made by this work (IFEO key verified absent at Stage 2b final;
  MCP probe performed no registry writes). No commit/stage/clean.
