# Local endpoint trust and compatibility invariants — security review

Status: **read-only audit deliverable, no production edits.** Owner lane:
`security-review`. Exclusive write path for this document only:
`task/docs/coordination/vectoripc/security-review*`.
Date basis: swarm session 2026-12-13. Sources are cited as `file:line`
relative to `task/` unless the path starts with `vector-ipc/`.
Predecessor evidence consumed (not re-litigated): `task-audit.md`
(incl. §12.7–§12.10 supplements) and `vipc-audit.md` (canonical
`vector-ipc` HEAD `daf0d4f955b30fa6786181642caa036e3dc81b7d`, v0.1.3).

## 0. Verdict

1. **Today's Task agent pipe is a sound opt-in design and must not be
   weakened by a transport swap.** Its authorization is application-layer
   (per-enable 256-bit token, constant-time compared, checked before any
   dispatch), transport-layer (explicit current-user+SYSTEM DACL,
   remote clients rejected, first-instance bind), and lifecycle-layer
   (no listener/thread/credential when disabled; rotation on re-enable).
2. **VectorIPC canonical transport is a strictly weaker authorization
   boundary on its own**: a deterministic per-session endpoint, a
   current-user-only DACL, peer-session equality — any same-user,
   same-session process may connect; there is no application token, no
   peer SID/image/integrity check, and `vipc_channel_peer_pid/session_id`
   are creation-snapshot telemetry only. This is by design in canonical
   VectorIPC ("every accepted peer is treated as untrusted… product
   helpers still authenticate/validate their own application handshake",
   `vector-ipc/AGENTS.md:77-78`). A Task adapter therefore **must**
   re-establish Task's token authorization inside the payload; the ACL
   substitution is not a downgrade path.
3. **Production state at audit time:** `src-tauri/src/` still contains
   **0** VectorIPC matches (server adapter absent, legacy pipe only);
   `agent-mcp/src/` now contains the client-adapter lane's **module-only**
   `vector_ipc_client.rs`, which is **not wired** into `main.rs`
   (verified: no `mod vector_ipc_client`, no `TASK_MCP_TRANSPORT` reads in
   `main.rs`; `main.rs` hash unchanged from task-audit's tripwire). Task
   still does not use VectorIPC in production.
4. Architecture's decisions to date (drop SYSTEM ACE for the VectorIPC
   lane, client-set SQOS identification, explicit
   `TASK_MCP_TRANSPORT` env model, per-session singleton endpoint,
   per-request token in the JSON envelope with no hello op, frozen
   `FLAG_ERROR` mapping) are security-sound; §§5–6 record the residual
   gaps that must close before wiring, chiefly the still-owed finite
   H5/H6 numbers and one client-module conformance gap (G1).

## 1. Current Task authorization model (legacy pipe, source-verified)

File: `src-tauri/src/agent_bridge.rs`; client: `agent-mcp/src/main.rs`.

| Layer | Invariant | Evidence |
|---|---|---|
| Opt-in lifecycle | Disabled by default: no listener, thread, credential or socket; enable is an explicit user action; disable drops the session (`LiveSession` Drop sends stop) | `agent_bridge.rs:1-3,252-262,384-389` |
| Credential | Fresh 32 CSPRNG bytes per enable (`BCryptGenRandom` + `BCRYPT_USE_SYSTEM_PREFERRED_RNG`, **no fallback**), hex-encoded to 64 chars; derived bytes also seed the 48-bit UI request-id space so stale renderer acks cannot confirm a new session | `agent_bridge.rs:266-291,558-573` |
| Credential handling | Never persisted (in-memory + `AgentConnection` to renderer only; `persistent_pairing_available:false`); comment "Never log this value"; auth failures record no activity | `agent_bridge.rs:214-226,373-382,430-441` |
| Verification | Version gate (`version==1`) then token check with fixed-length (64-byte) constant-time XOR compare; other lengths fail closed without prefix exposure; `deny_unknown_fields` on envelope and every param struct | `agent_bridge.rs:391-399,427-432,549-555`; `agent_api.rs:28,267,311` |
| Transport DACL | Explicit SDDL `D:P(A;;GA;;;SY)(A;;GA;;;{sid})` — SYSTEM + current user only, protected DACL, SID derived from process token and validated; never Everyone/Anonymous | `agent_bridge.rs:585-632` (esp. 618,622) |
| Remote/first-instance | `reject_remote_clients(true)`; `first_pipe_instance(true)` only on the initial exclusive bind; one in-flight + one standby instance bound **before** the active instance is released | `agent_bridge.rs:635-651,678-685` |
| Framing bounds | u32-LE length prefix; request `1..=12288` checked **before allocation**; response `<=131072` (oversize write dropped server-side); 3 s server read/write, 6 s MCP total | `agent_bridge.rs:689-722`; `agent-mcp/main.rs:102-131` |
| Client env filters | `TASK_MCP_PIPE` must start `\\.\pipe\task-agent-` and be `<150` chars; `TASK_MCP_TOKEN` exactly 64 hex chars; anything else ⇒ `NOT_CONFIGURED`; credentials never printed (stdout is MCP) | `agent-mcp/main.rs:186-196` |
| Client retry discipline | Attach-only retry (OS 231 busy / 2 not-found, ≤6 × 20 ms) **before any send**; once a send may have delivered, never replay | `agent-mcp/main.rs:105-120` (comment 106-108 is the contract) |
| Read-only surface | 7 allowlisted methods; `agent_mutations_available:false` hard-coded; `agent_api` opens no process handles; UI mutations limited to navigation requests awaiting renderer ack | `agent_bridge.rs:433-548`; `agent_api.rs:1-3,140,263-266` |
| Exact identity | `inspectProcess` optional `expectedCreationTicks` (1–20 decimal digits, mismatch ⇒ `STALE_IDENTITY`); `focusProcess` mandatory pid>4 + exact ticks, live-revalidated before dispatch **and** before ack-confirm; cursors bound to snapshot generation `v1:{seq}:{offset}:{fingerprint}` | `agent_api.rs:153-169,287-306`; `agent_bridge.rs:446-466,316-323` |
| UI receipts | Single pending navigation slot, supersede semantics, 10 s expiry, exact id/view/pid/ticks ack matching, rejected acks resolve terminally to `not_found` with `lastError`; lock-free `ack_probe` (must never take a mutex) | `agent_bridge.rs:78-83,140-209,316-351` |
| Activity privacy | Ring (≤64) records authorized calls only: canonical method + OK/error-code + timestamp; never arguments/token/command lines (test-pinned) | `agent_bridge.rs:21-46,438-439,728-755` |

Known legacy-shape gap (pre-existing, must not be carried into the
adapter): `serve_loop` rechecks the stop flag before the read and after
the write (`agent_bridge.rs:677,719`) but **not** between read-complete
and `execute()`/UI dispatch, so a request read just before disable could
execute (including a UI emit) after the user disabled the bridge. The
adapter must bind every request to a session generation and recheck
enabled+generation immediately before dispatch and before any UI emit
(checklist A4/G4, shared `security-review/checklist-v1`).

## 2. Canonical VectorIPC security model (v0.1.3, source-verified)

| Property | Canonical behavior | Evidence |
|---|---|---|
| Endpoint | Product token, not a path: ASCII `[A-Za-z0-9._-]`, 1–80 chars; OS name `\\.\pipe\VectorIPC.{sessionId}.{endpoint}` built from the **caller's** session (both roles) — deterministic and discoverable within the session | `vipc_status.c:59-83`; `vipc_win_pipe.c:248-292` |
| Server DACL | Explicit single ACE: `GENERIC_ALL` for the server process-token user's SID only, protected DACL, `bInheritHandle=FALSE`; **no SYSTEM ACE, no API to inject one** without an upstream change | `vipc_win_pipe.c:309-427` (esp. 398-407) |
| Remote/first-instance | `PIPE_REJECT_REMOTE_CLIENTS`, byte mode; `FILE_FLAG_FIRST_PIPE_INSTANCE` on first bind ⇒ `VIPC_ERR_ENDPOINT_IN_USE` on contention; `PIPE_UNLIMITED_INSTANCES` thereafter | `vipc_win_pipe.c:429-474` |
| Client impersonation bound | Client opens with `SECURITY_SQOS_PRESENT \| SECURITY_IDENTIFICATION` at `CreateFileW` — set by the **client**, bounding what the server can impersonate; library server never calls `ImpersonateNamedPipeClient` | `vipc_win_pipe.c:1077-1086` |
| Peer identity | `channel_from_pipe` fails closed if peer pid/session lookup fails; rejects `peer_session != local_session`; pid/session are creation-time snapshots (PID-reuse caveat), exposed via `vipc_channel_peer_pid/session_id`. **No** peer SID, image, signer or integrity check beyond DACL + session equality | `vipc_win_pipe.c:530-580`; `vipc.h:149-150` |
| Wire | VIPC/1.0, 32-byte LE header; exact magic, major==1, minor ≤ supported (0 today), headerSize==32, kind 1–5, flags mask = `ERROR` only, payload ≤16 MiB — all validated before a message is returned; unknown/malformed poisons the channel, no magic-scan resync | `vipc_protocol.c:64-148`; `docs/PROTOCOL.md:36-106` |
| Ops | `VIPC_APP_OPERATION_MIN=0x100` is a **constant only** — codec/transport enforce neither op range nor kind/op combinations and assign no ops; `0x00..0xFF` reserved by convention | `vipc_protocol.h:17`; `docs/PROTOCOL.md:47-53` |
| Correlation | Transported, never interpreted or generated by the library; any value (incl. 0) passes the codec (`REQUEST` nonzero is a higher-layer recommendation the transport does not enforce) | `docs/PROTOCOL.md:55-63` |
| Lifecycle | Single-acceptor; destroy must not race in-flight accept/send/receive (finite timeouts are the shutdown boundary; destroy under stuck I/O quarantines/leaks rather than UAF); one reader-side + one writer-side op, same-direction overlap ⇒ immediate `BUSY`; receive timeout poisons, `wait_readable` timeout is non-destructive; single deadline per op with 25 ms cancel-settle | `vipc.h:106-193`; `vipc_win_pipe.c:582-675,1133-1157` |
| Buffer-too-small | Valid oversize-vs-buffer frames are **drained** within the same deadline preserving stream sync (`VIPC_ERR_BUFFER_TOO_SMALL`); drained bytes cannot be reread | `vipc.h:178-193`; `vipc_win_pipe.c:1443-1470` |

## 3. Trust delta — what changes, what must not

| Dimension | Legacy Task pipe | VectorIPC lane | Required invariant |
|---|---|---|---|
| Endpoint discoverability | Random per-enable suffix (`{pid}-{token[..16]}`) — name itself carries 64 bits of credential-prefix entropy | Fixed sanctioned token `task.snapshot`, session-scoped only — enumerable by any same-session process | Token must move **entirely** into the app payload; endpoint is public (§6 decision 5 already freezes this) |
| Who may connect (transport) | SYSTEM or the owner's SID (DACL) | Owner's SID only (DACL), same session enforced twice (name + peer check) | Accept the narrowing explicitly (SYSTEM drop, breaking change recorded); never widen adapter-locally |
| Who is authorized (app) | Per-request token, constant-time, before dispatch | Nobody — transport has no app auth | **Per-request token in existing JSON envelope, no hello op** (frozen decision 5); auth failure ⇒ `NOT_AUTHORIZED`, no dispatch, no activity record |
| Peer metadata | None used | pid/session snapshots available | Telemetry only, never authZ (PID-reuse caveat) |
| Impersonation | No visible SQOS request on legacy client (`ClientOptions::open`, `agent-mcp/main.rs:111`) — no claim made | Client-set `SECURITY_IDENTIFICATION` bounds server impersonation | Claim only the canonical client behavior; server must never impersonate/delegate (§2) |
| Framing trust | Length checked ≤12 KiB before allocation | Header payload ≤16 MiB validated pre-copy, but a 16 MiB allocation from an untrusted header would be a new DoS surface | Product caps (12288/131072) enforced app-side; receive into fixed product buffer; never size allocation from header |
| Versioning | Payload `version:1` | Wire `VIPC/1.0`, ABI 1 | Three distinct versions; wire mismatch fails closed/poisons, never reinterpreted as payload version |
| Session scoping | None in name (DACL user-scope only) | SessionId in pipe name + peer-session equality check | Strictly stronger isolation; multi-instance-per-session becomes fail-closed singleton (accepted, decision 4) |
| Connection bounding | 1 active + 1 standby, sequential | `PIPE_UNLIMITED_INSTANCES` + single acceptor: OS backlog can accumulate pending unauthenticated connections | Adapter-owned pending-channel cap + idle-auth deadline (**H5, still owed**) |
| Shutdown | Drop session ⇒ watch-stop; loop exits at next select (≤3 s read/write bound) | Blocking accept/send/receive; destroy-under-race quarantines | Finite accept poll + join-before-destroy ordering (**H6 budget still owed**); generation recheck before dispatch (A4) |

## 4. Client-module audit (`agent-mcp/src/vector_ipc_client.rs`, unwired)

Scope note: module landed by the client-adapter lane after task-audit;
`main.rs` is unwired (hash `1DA4A6C4A701…`, identical to task-audit's
tripwire), so nothing below is production behavior yet. Line numbers are
at audit time (module under concurrent edit; 1561→1565 lines observed
during this audit — re-verify before wiring).

Conforming (verified in source):
- Env selection implements the corrected architecture model in code:
  `TASK_MCP_TRANSPORT` exact `legacy|vectoripc`, unset⇒legacy,
  other/empty⇒`NOT_CONFIGURED`; `TASK_MCP_VIPC_ENDPOINT` required in
  vectoripc mode with no default; `TASK_MCP_PIPE` legacy-only and never
  reinterpreted; cross-mode var set ⇒ `NOT_CONFIGURED`; token filter
  unchanged (`validate()` 260-296, `from_env_with` 305-334).
- Extra hardening beyond the freeze text: endpoint token-material guard
  rejects an endpoint equal to/containing the token or a ≥8-char
  substring of it (252-257) — precisely the legacy `token[..16]` mistake
  class, closed.
- `Debug` for `ClientConfig` redacts the token field (214-226).
- Single worker thread owns the channel; native calls never run on the
  Tokio reactor; channel destroyed only on the worker between jobs,
  never racing an in-flight call (40-71, 455-500, 562-582).
- One overall finite deadline (default 6 s) spans attach+send+receive;
  every phase gets only the remainder (≥1 ms, never 0) (46-49, 551-560).
- Attach-only retry: busy/not-found only, ≤6 × 20 ms, strictly before
  any send, within the same deadline (50-52, 593-621).
- Once send is attempted, delivery is ambiguous: no resend on any error
  path; channel destroyed; client-side timeout poisons the client
  (53-58, 624-645, 811-829).
- Correlation: client-generated, starts at 1, skips 0 on wrap (694,
  710-717); single-in-flight gate with deadline-aware wait (766-783).
- Receive validation is fail-closed and matches the frozen `FLAG_ERROR`
  mapping in the parseable cases: RESPONSE kind, nonzero echoed
  correlation, operation echo, flags mask, non-empty payload, payload
  length vs fixed 131072 buffer (never header-sized) (847-861);
  `FLAG_ERROR ⇔ ok:false` mismatch poisons and delivers nothing
  (865-887). `BUFFER_TOO_SMALL` (drained by native layer) maps to
  `BAD_RESPONSE` with the channel kept — sync preserved (667-672, 835-838).
- Method allowlist enforced pre-send (`UnsupportedMethod`); request
  payload >12288 ⇒ `REQUEST_TOO_LARGE` pre-send (755-762).

Gaps to close before wiring (owner: integrator/client-adapter; none
blocks the module-only prototype state):
- **G1 — `FLAG_ERROR` + unparseable payload does not poison/close.**
  `serde_json::from_slice` failure returns `BadResponse` at line 870
  *before* the flag-consistency poison at 877-880, regardless of flags.
  The frozen mapping (`architecture/flag-error-mapping-decision`:
  "`FLAG_ERROR` set ⇔ `WireResponse ok:false`, disagreement = protocol
  error + close") requires protocol-error + close + `TASK_UNAVAILABLE`
  class for `FLAG_ERROR` with empty/unparseable/`ok:true` payloads (and
  `flags==NONE` with `ok:false`). Empty payload is already poisoned at
  856; unparseable non-empty is not. Fix: parse-failure branch must
  poison when `FLAG_ERROR` is set (recommend: poison on any unparseable
  response payload — stream trust is broken either way, and the frame
  was fully drained so close costs nothing). Add a synthetic test:
  scripted channel returning `kind=RESPONSE, flags=ERROR, payload="…not json"`.
- **G2 — Sanctioned-endpoint allowlist not enforced.** `validate()`
  (281-293) accepts any grammar-valid, non-token-embedding endpoint;
  architecture sanctions `task.snapshot` for this product. Arbitrary
  grammar-valid tokens (`..`, other products' endpoints) would present
  the Task token to a foreign same-user server. Acceptable for the
  injected-config prototype (architecture approved not-frozen defaults),
  but the wiring/final-freeze step must pin the sanctioned value (or
  record an explicit decision that any grammar-valid endpoint is
  operator-trusted config). Security recommendation: pin it.
- **G3 — `Debug` still prints `legacy_pipe` verbatim (221)**, and legacy
  pipe names embed `token[..16]`. The token field is redacted; the pipe
  field leaks the 64-bit prefix. Redact/truncate `legacy_pipe` in
  `Debug` (or never log `ClientConfig`) before wiring.
- **G4 — Stale doc comment.** `from_env_with` doc (298-304) still
  describes the superseded presence-based sketch
  ("`TASK_MCP_ENDPOINT` selects VectorIPC…") while the code (313-322)
  implements the corrected transport-enum model. Doc-only drift; fix
  with G1.
- **G5 — Correlation allocated before gate acquisition (764 before
  769).** Under concurrent `execute()` callers, allocation order can
  differ from send order (still unique/nonzero and correctly echoed per
  job, so wire-correct; only strict send-order monotonicity is lost).
  MCP stdio calls are effectively sequential; note as benign or move
  allocation after gate acquisition at wiring time.
- **G6 — Timeout validation ceiling is the native 24 h cap (264-265).**
  The 6 s default is correct, but `validate()` would accept an
  integrator-supplied 24 h deadline. Prefer a product validation cap
  (legacy semantics: 6 s class) at wiring so a misconfigured integrator
  cannot silently create an unbounded-feeling wait.

## 5. Server-adapter obligations (not yet implemented; normative for its lane)

1. **Listener lifecycle:** create the `vipc_server` only on the
   user-gated enable path (opt-in preserved, `persistent_pairing_available`
   stays `false`); fixed endpoint `task.snapshot` (per-session
   singleton; `ENDPOINT_IN_USE` surfaced in enable UX, no retry loop);
   canonical current-user-only DACL via the library — no adapter-local
   SD construction, no SYSTEM widening.
2. **Session generation binding (A4):** every accepted channel and every
   dispatched request carries the enable-generation; recheck
   enabled+generation immediately before dispatch and before any UI
   emit; mismatch ⇒ close, dispatch nothing, record nothing. Disable
   closes the listener first, then channels, then destroys the server
   only after accept/in-flight work has returned (join-before-destroy).
3. **App-layer conformance (transport enforces none of this):**
   dispatch only `kind==REQUEST` with `operation>=0x100` and assigned
   ops `0x100..0x106`; `correlation_id!=0` required on REQUEST;
   violations ⇒ close channel, no dispatch, no response (never echo an
   invalid corr/op back). Unknown op `>=0x100` ⇒ app `UNKNOWN_METHOD`
   (parseable `WireResponse`, `FLAG_ERROR` set, corr echoed).
4. **`FLAG_ERROR` mapping (frozen):** server success ⇒ `RESPONSE`
   flags=`NONE` + `WireResponse{ok:true}`; any app error (auth, version,
   allowlist, unknown-op, typed `execute` errors) ⇒ `RESPONSE`
   flags=`FLAG_ERROR` + **required parseable** `WireResponse{ok:false,
   error}`, op+corr echoed, channel may continue sequentially; empty/
   unparseable `FLAG_ERROR` payloads are forbidden (synthesize the JSON
   error, never send empty). Transport decode/timeout failures ⇒ no
   frame (canonical poison/close governs).
5. **Auth before dispatch, per request:** payload
   `{version:1, token, method, params}` with `deny_unknown_fields`
   preserved; version gate, then constant-time token compare; failures
   ⇒ `NOT_AUTHORIZED` app error, no activity record, channel may
   continue (consistent with legacy sequential semantics) — but see §6
   oversize strike policy for unauthenticated abuse bounding.
6. **Product caps:** receive into a 12288-byte request buffer (never
   allocate from header); `payload_size > 12288` (and ≤16 MiB) ⇒ never
   dispatch, drain via canonical semantics, reply `INVALID_FRAME` +
   `FLAG_ERROR` when corr/op were parsed, else close. Responses capped
   at 131072 before serialization (legacy drops oversize writes; the
   adapter must instead produce a typed app error within cap — never
   emit an over-cap frame).
7. **Bounded everything (H5/H6 closures owed):** cap concurrent/
   pending unauthenticated channels and expire idle unauthenticated
   channels by deadline (the single-acceptor `BusyInflight` bound is
   **not** connection bounding); finite accept poll so disable latency
   is bounded by (accept poll + channel-close wait); one outstanding
   REQUEST per channel, serialized dispatch on adapter-owned threads,
   Monitor locks only for snapshot reads; `ack_probe` stays lock-free.
8. **No new authority:** dispatch allowlist is exactly the 7 existing
   methods over the existing `agent_api`/UI-ack lifecycle; no sampler/
   collector duplication, no raw handles, no mutation surface,
   `agent_mutations_available:false` preserved; activity ring records
   authorized canonical method + result code only.

## 6. Regression gates / acceptance checklist (normative)

All items are synthetic-fixture testable **without** live Task, live
credentials, or third-party tooling:

- [ ] Disabled ⇒ no listener (connect ⇒ not-found), no thread/credential;
  enable ⇒ fresh token; disable mid-flight (idle / connected-unsent /
  partial-frame / executing-UI-method) ⇒ no dispatch, no UI emit, no
  activity after disable (generation recheck, A4); re-enable ⇒ old
  token/request-ids/activity all rejected/empty.
- [ ] Wrong/short/long token ⇒ `NOT_AUTHORIZED`, version gate first,
  zero activity recorded, next legitimate request on a fresh channel
  succeeds.
- [ ] Unknown envelope/param fields, unknown method, unknown op
  `>=0x100` ⇒ typed app errors; op `<0x100`, `correlation==0`,
  non-REQUEST kind from client ⇒ close, no dispatch, no response.
- [ ] `FLAG_ERROR ⇔ ok:false` both directions, both peers: mismatch,
  `FLAG_ERROR`+unparseable, `NONE`+`ok:false` ⇒ protocol error + close,
  nothing delivered to caller (closes G1 on the client).
- [ ] Frame abuse (isolated fixture): payload 12289 B…16 MiB, >16 MiB
  header, bad magic/major/minor>supported/headerSize≠32/unknown flag
  bits, truncated header/payload, trickle past deadline ⇒ bounded
  allocation (product buffers only), deadline expiry, poison/close,
  next fresh channel works; repeated-oversize strike policy (H5) closes
  persistently abusive channels.
- [ ] Correlation: 0, duplicate, mismatched echo, RESPONSE-from-client
  ⇒ close/no-resend; send-timeout fixture ⇒ client never resends,
  server executed at most once (single pending UI slot intact).
- [ ] Identity: recycled-PID synthetic rows ⇒ `STALE_IDENTITY`/
  `BAD_IDENTITY`, dispatcher never emits focus for a recycled pid;
  stale cursor ⇒ `STALE_CURSOR`; historical rows stay `historical_only`.
- [ ] Env matrix: unset⇒legacy; `legacy`/`vectoripc` exact; uppercase/
  empty/other ⇒ `NOT_CONFIGURED`; vectoripc without endpoint ⇒
  `NOT_CONFIGURED` (no default); cross-mode var set ⇒ `NOT_CONFIGURED`;
  full-path/backslash endpoint ⇒ `NOT_CONFIGURED`; endpoint embedding
  token material ⇒ `NOT_CONFIGURED`; renderer-originated endpoint/mode
  values ignored (native-owned selection only); browser preview ⇒
  `NOT_CONFIGURED` in all modes.
- [ ] Secrets hygiene: synthetic token appears in no log line, activity
  record, `Debug` output (incl. legacy pipe field, G3), stderr, evidence
  JSON, or shared state; MCP stdout carries only protocol frames.
- [ ] Shutdown: disable latency ≤ H6 budget; destroy never races
  accept/send/receive (no quarantine leak in logs); second Task
  instance enable ⇒ `ENDPOINT_IN_USE` surfaced, no retry loop, first
  instance unaffected.
- [ ] Perf regression gate (adoption, not correctness): measured
  production-equivalent comparison (legacy per-request pipe vs VectorIPC
  persistent channel, identical JSON dispatch) — no speedup/zero-copy
  claim without it (webview >=30% p95-at-equal-correctness threshold
  stands as the adoption bar).

## 7. Evidence — bounded focused checks actually run

Read-only searches/counts/hashes only. No builds, no cargo/pnpm/npm
tests, no live Task, no browser, no live credentials read or printed.
Tree is live/concurrent; hashes are drift tripwires at audit time.

1. Hashes (SHA-256, first 12 hex) + measured line counts this audit:
   - `task/src-tauri/src/agent_bridge.rs` — `A48AB9366EFE…` (991 measured
     lines; matches task-audit §9 tripwire — legacy server unchanged)
   - `task/src-tauri/src/agent_api.rs` — `3939FD6ECBAD…` (667 measured;
     matches tripwire)
   - `task/agent-mcp/src/main.rs` — `1DA4A6C4A701…` (179 measured;
     matches tripwire ⇒ **client module not wired into `main.rs`**)
   - `task/agent-mcp/src/vector_ipc_client.rs` — `00D26FC9E47E…`
     (1460 measured lines at hash time; read-tool totals moved
     1561→1565 during the audit — concurrent lane edits, re-verify at wiring)
   - `vector-ipc/src/platform/win/vipc_win_pipe.c` — `D387773A6FF5…`
   - `vector-ipc/src/core/vipc_protocol.c` — `3760865A5BE6…`
   - `vector-ipc/include/vectoripc/vipc.h` — `4671A0F11530…`
   - `vector-ipc/include/vectoripc/vipc_protocol.h` — `6830DD55D32E…`
2. Content searches (`VectorIPC|vipc_|vectoripc`):
   `task/src-tauri/src/*.rs` ⇒ **0 matches**;
   `task/agent-mcp/src/*.rs` ⇒ **89 matches, all in the new
   `vector_ipc_client.rs`** (incl. its env-selection tests at 1173-1235);
   `main.rs` contains no `vector_ipc_client` / `TASK_MCP_TRANSPORT` /
   `TASK_MCP_VIPC` references.
3. Full reads (this session): `agent_bridge.rs` (wire 391-441,
   security 549-722, lifecycle/tests 242-389, 890-1036),
   `agent_api.rs` (full), `agent-mcp/main.rs` (full),
   `vector_ipc_client.rs` (1-110, 185-409, 443-901, test-name inventory),
   `vipc.h`, `vipc_protocol.h/.c`, `vipc_status.c`,
   `vipc_win_pipe.c` (security/lifecycle ranges), `docs/PROTOCOL.md`,
   `vector-ipc/AGENTS.md`, `task/STYLE_GUIDE.md`, predecessor audits
   `task-audit.md` + `vipc-audit.md` (via swarm handoffs and §12).
4. Not run (honest gaps): cargo tests for the client module or legacy
   bridge, canonical `npm test`, any cross-process socket-level test,
   ASan/stress, live Task, browser/WebView2. Client-module test
   *existence* was inventoried (env matrix, operations validation,
   flag-mismatch cases around lines 1162-1428); test *pass/fail* is the
   client-adapter/integrator lanes' evidence to publish, not claimed here.

## 8. Peer handoffs and dependency status

- `architecture` (freeze owner): decisions 1–6 + env/correlation
  correction + `FLAG_ERROR` mapping are security-concurred (§§3-5).
  Still owed **before the server-adapter gate**: H5 finite numbers
  (pending/unauthenticated channel cap, idle-auth deadline, oversize
  strike limit) and H6 disable-latency budget, to be assigned
  architecture/server-adapter/security jointly. Final freeze doc +
  coordinator ratification remain architecture's step; no wiring until then.
- `client-adapter` / integrator: close G1–G4 (and consider G5/G6) in the
  module before `main.rs` wiring; pin sanctioned-endpoint enforcement
  (G2) per final freeze; publish the module's own test outcomes.
- `server-adapter`: §5 is the normative obligation list; no
  implementation is authorized by this audit.
- `sys-build` / `rust-sdk`: no security objection; FFI must mirror ABI v1
  exactly (vipc-audit §13) — quote this audit's §2 for the security-relevant
  subset (DACL is constructed inside canonical C; safe SDKs must not add
  impersonation/delegation opens around it).
- `acceptance`: §6 is the security gate list; synthetic fixtures only —
  no live-credential or third-party attack tooling. Certification stays
  blocked until final freeze + implementation lanes + H5/H6 land.
- `engine-lifecycle`: v3 disposition of my five promotion conditions
  (recursive-mutex serialization, hook reentrancy guard, H5 documented as
  adapter obligation, explicit `reopen_ui()`, documented fail-drain/
  deadline reliance; 15/15 tests PASS self-reported) is **accepted as
  prototype disposition**; no re-review of the delta code was performed
  for this audit (self-reported outcomes, concurrent lane). Production
  seams must still set Task-class deadlines explicitly (3 s/6 s), not
  prototype defaults.
- `webview`: renderer boundary unchanged; endpoint/mode selection
  native-owned only (checklist F, shared `security-review/env-native-owned`
  as corrected by `env-semantics-v2`); panel redacted display only;
  browser preview `NOT_CONFIGURED` in all modes.

## 9. Unresolved items (explicit)

1. H5: pending/unauthenticated channel cap + idle-auth deadline +
   oversize strike limit — finite numbers owed (blocks server-adapter).
2. H6: disable-latency budget (accept-poll interval + maximum
   channel-close wait) — finite numbers owed (blocks server-adapter).
3. Final architecture freeze doc + coordinator ratification (endpoint/
   ops `0x100..0x106` remain preliminary until then).
4. Client-module gaps G1–G4 (G5/G6 discretionary) — before wiring.
5. Sanctioned-endpoint enforcement point (client `validate()` vs
   integrator config construction) — decide at final freeze (G2).
6. Production-equivalent performance fixture (legacy pipe vs VectorIPC,
   identical dispatch) — adoption evidence, owned by baseline/performance
   lanes; no perf claim made here.
