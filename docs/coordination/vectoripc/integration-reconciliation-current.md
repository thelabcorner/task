# Integration reconciliation — current source (2026-12-13)

Owner lane: `integration`. Exclusive write paths used: `task/src-tauri/Cargo.toml`,
`task/src-tauri/src/lib.rs`, `task/src-tauri/src/agent_bridge.rs`,
`task/agent-mcp/Cargo.toml`, `task/agent-mcp/src/main.rs`,
`task/src-tauri/src/bin/task_vectoripc_fixture.rs`, this document.
No coordinator/client/server/domain files edited by this lane.
Task tree is extensively untracked/concurrent (`git status` shows owned
paths as `??`); no reset/clean/stash/commit/push performed.

## Source identities at audit

| File | SHA-256 (prefix) |
|---|---|
| task/src-tauri/Cargo.toml | CEF77E4DE1F48658 |
| task/src-tauri/src/lib.rs | 4406A8A474AEBAF8 |
| task/src-tauri/src/agent_bridge.rs | B597EDE86E89EBF6 |
| task/src-tauri/src/agent_api.rs | 3939FD6ECBAD73A5 (unchanged since audit tripwire) |
| task/agent-mcp/Cargo.toml | 02C39A8073A52892 |
| task/agent-mcp/src/main.rs | 815896E37AA23609 |
| task/src-tauri/src/bin/task_vectoripc_fixture.rs | BBDD72B75B280874 |
| crates/vectoripc-sys/vendor/.../vipc_win_pipe.c | D387773A6FF510A8 (pinned, untouched) |

## Wiring map (current source)

- **Server selection (once):** `lib.rs` computes
  `agent_bridge::server_transport_from_env()` once per enable
  (`lib.rs:242`), passes the enum into session creation
  (`change_with_pairing(..., transport, pairing)`), and the adapter
  gate reuses the same enum value. Invalid non-empty values and
  feature-off `vectoripc` fail enable closed before any bind
  (`agent_bridge.rs` `ServerTransport` enum :274, selection :280,
  fail-closed arm in `change_with_app_mode`).
- **Exclusive bind:** vectoripc mode skips legacy `new_pipe`/
  `serve_loop` entirely; legacy mode never starts the adapter.
- **Façade:** enable routes through `crate::vectoripc_server::start`
  (`lib.rs:253`, generation capture + post-bind verify, rollback to
  disabled on error); disable routes through `vectoripc_server::stop`
  (`lib.rs:265`) after revocation. Post-bind enable response re-reads
  `state.current()` (`lib.rs:262`).
- **Dispatch seam:** `AgentAccess::dispatch_payload(generation, payload)`
  (`agent_bridge.rs:602`) reuses `execute()` verbatim (parse → version →
  constant-time token → authorized dispatch → activity). Adapter hooks:
  atomic `generation_live` only (never `state.lock` in callbacks),
  dispatch maps `ok` verbatim (FLAG_ERROR iff `!ok` adapter-side).
  Pre-emit generation recheck before every `dispatch_navigation`
  (legacy `serve_loop` via stop-watch predicate; vectoripc via atomic
  mirror), pending cleared on stale.
- **Health:** `current()` releases the state lock before reading
  adapter health; `vectoripc_active` requires Listening **and**
  two-sample `accept_sequence` progress (>250 ms, anchor rebased only
  on progress/generation change). Redacted phase/reason/sequence are
  exposed on `AgentConnection`; no token, no slot-presence liveness.
- **Client:** `main.rs` startup selection is exact
  (`TASK_MCP_TRANSPORT` unset⇒legacy; cross-mode⇒NOT_CONFIGURED;
  feature-off+vectoripc⇒NOT_CONFIGURED, never fallback), native factory
  client branch maps Application/Call errors onto legacy result shapes.
  Overall client deadline is the module's 6 s `DEFAULT_TIMEOUT`
  (`from_env_with` pins it; 30 s is validation ceiling only — integrator
  pin at wiring is the 6 s default actually constructed).
- **Fixture exe:** `task-vectoripc-fixture` bin (feature-gated,
  default-OFF, not shipped) hosts the real Monitor + AgentAccess in
  exactly one argv-selected mode with ready/pid/token/legacy-pipe/health
  files; token file is create-new, harness owns directory ACL + deletion.

## Evidence reproduced this session (exact commands)

| Check | Result |
|---|---|
| `cargo check --locked --offline` (src-tauri, OFF) | EXIT=0 |
| `cargo check --locked --offline --features vectoripc` | EXIT=0 |
| `cargo test --offline --lib agent_bridge` (OFF) | 20/20 EXIT=0 |
| `cargo test --offline --features vectoripc --lib agent_bridge` | 25/25 EXIT=0 (incl. real-dispatch parity E2E, same-session cross-arm equivalence, concurrent bind-once, fast-poll progress, revoked-current, pre-emit suppression) |
| `cargo clippy --offline --features vectoripc --all-targets -- -D warnings` (agent-mcp) | EXIT=0 |
| `cargo test --offline --features vectoripc` (agent-mcp) | 37/37 EXIT=0 |
| Fixture smokes both arms (prior waves, same dispatcher code) | PASS live status both arms |

## Candidate isolation

POC candidate `ed040a38…` (file `0ED3FB02…`) remains an isolated
worktree only. Task pinned vendor `D387773A…` (daf0d4f) is untouched;
no manifest re-pin, no default switch. Adoption requires upstream
canonical commit + version decision, Stage B re-pin/re-hash/one-links
verification, then Task reruns + B6 three-way attribution.

## Remaining gates (not claimed)

B1 ratification, security delta concurrence, B6 full ABBA + 300 s idle
in a genuinely quiet serialized window, B8 hosted UI, in-app
running-Task E2E (no live restart performed), full Rust suite beyond
focused filters. Fixture dataset is live sampler data (volatile fields
normalized by harness); allocations unsupported in fixture.
**NOT CERTIFIED; legacy default preserved.**
