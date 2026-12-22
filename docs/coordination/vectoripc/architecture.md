# Task × VectorIPC migration architecture & peer contracts

Status: **Phase 2 consolidated normative contract.** The coordinator
approves this direction for **isolated opt-in implementation only**
(shared `coordinator/phase2-execution-20261213`); it does **not**
imply release/default ratification or certification, which remain
pending §10. Owner lane: `architecture`. Exclusive write path:
`task/docs/coordination/vectoripc/architecture*` (this file).
Inputs consumed in full or at governing-section depth:
`task-audit.md` (1230 lines incl. §12.1–§12.16 supplements),
`vipc-audit.md` (845 lines, canonical HEAD
`daf0d4f955b30fa6786181642caa036e3dc81b7d`, v0.1.3-3-gdaf0d4f),
`security-review.md`, plus the shared-state decision records cited
inline. Where any earlier architecture proposal conflicts with this
document, **this document governs**; superseded records are listed
in §11. Task production code was not edited by this lane.

## 0. Verdict and scope

Task does not use VectorIPC today (task-audit §0/§9: 0 matches in
`src-tauri/src` and `agent-mcp/src` at audit time; the landed
`agent-mcp/src/vector_ipc_client.rs` module is unwired, `main.rs`
hash unchanged). VectorIPC therefore enters **only** as a transport
replacement underneath the existing opt-in agent endpoint:

- **In scope first:** the external, read-only MCP agent lane —
  `agent-mcp` sidecar ⇄ Task native server — behind an explicit
  opt-in transport selection, legacy pipe remaining the default.
- **Out of scope:** Tauri commands/events and the WebView2 renderer
  (77 commands, task-audit §5), the in-process sampler/collector
  threads, the recorder, and all mutation/diagnostic Tauri surface.
  No blanket IPC replacement, no second sampler, no new mutation
  tools, no privilege/process changes.
- **Browser:** VectorIPC has no browser transport. Browser preview
  is synthetic and must behave as `NOT_CONFIGURED` for agent
  transport in all modes; the renderer never sees endpoint or token.

The seam is the one task-audit §8 identified: the adapter replaces
only framing/transport around the existing
`execute()`/`execute_authorized()` dispatch, `agent_api`
projections, `UiControl` ack lifecycle, and activity ring. Application
payloads, method semantics, error codes, and tool schemas are
byte-preserved.

## 1. Endpoint, operations, application protocol

- **Endpoint token:** `task.snapshot` (fixed). Windows pipe name is
  canonical-derived: `\\.\pipe\VectorIPC.{sessionId}.task.snapshot`
  (`vipc_win_pipe.c:248-292`). The endpoint is a per-session
  **singleton**: a second enabled instance in the same session fails
  `ENDPOINT_IN_USE` at enable time, surfaced in the existing enable
  UX, never retry-looped or silently re-endpointed (vipc-audit §12.2).
  This explicitly breaks the legacy `{pid}-{token[..16]}`
  multi-instance discriminator; Windows session scoping separates
  sessions. Revisit only by new architecture decision on evidence.
- **Operations (REQUEST kind, `correlation_id` client-generated):**

  | Op | Method | Payload |
  |---|---|---|
  | `0x00000100` | `status` | existing JSON params/response |
  | `0x00000101` | `findProcesses` | existing JSON |
  | `0x00000102` | `inspectProcess` | existing JSON |
  | `0x00000103` | `recentHistory` | existing JSON |
  | `0x00000104` | `openView` | existing JSON |
  | `0x00000105` | `focusProcess` | existing JSON |
  | `0x00000106` | `uiStatus` | existing JSON |

  `>= 0x100` is application convention only — **the transport does
  not enforce op range or kind/op combinations**
  (`VIPC_APP_OPERATION_MIN`, vipc_protocol.h:17; vipc-audit §2.3/§15.2).
  The server adapter MUST app-layer enforce `kind == REQUEST` and
  `operation >= 0x100`; unknown op `>= 0x100` ⇒ `UNKNOWN_METHOD`
  application error. No ops `> 0x106` are assigned;
  subscription/streaming ops require a separate admitted decision (§8).
- **Payload compatibility:** existing JSON v1 envelopes unchanged —
  request `{version,token,method,params}` (`deny_unknown_fields`),
  response `{ok,data|error{code,message,retryable}}`. Cursor format
  `v1:{sequence}:{offset}:{sig16}`, exact-PID + decimal-FILETIME
  identity, and the `recentHistory` epoch asymmetry (no
  `recordingSession` exposed) are preserved verbatim (task-audit §3).
- **Version axes stay distinct:** wire `VIPC/1.0` (32-byte LE header;
  receiver requires `minor <= supported`, 0 today — not a permanent
  "minor==0" invariant), product payload `version==1`, C ABI `1`.
  Unknown kind/flags/magic/version fail closed via codec (vipc-audit
  §12.13). Capability/transport negotiation is **not** app version
  negotiation; there is no in-band negotiation handshake in v1.

## 2. Transport selection and environment semantics

Selection is **native-owned only** (process env / native config at
startup, mode fixed at startup): never a WebView2/browser-preview
control, never constructed from renderer input, never
runtime-switchable from the renderer (security-review
`env-native-owned`, adopted `architecture/env-native-owned-ack`).
Rationale: task-mcp presents the per-enable token to its configured
endpoint; renderer-influenced selection would permit token
harvest/replay redirection.

- `TASK_MCP_TRANSPORT`: exact lowercase `legacy|vectoripc`;
  unset ⇒ `legacy` (default behavior preserved until parity);
  empty/other ⇒ `NOT_CONFIGURED`.
- `TASK_MCP_VIPC_ENDPOINT`: **required, no default**, in VectorIpc
  mode. Client `validate()` must require **exactly** `task.snapshot`
  (allowlist of one) plus canonical grammar
  (`[A-Za-z0-9._-]{1,80}`); any other value — including
  grammar-valid non-sanctioned tokens, backslash/full paths, empty —
  ⇒ `NOT_CONFIGURED`, never passed raw to `CreateFileW` (canonical
  `build_pipe_name` re-validates as defense in depth).
- `TASK_MCP_PIPE`: legacy-only, unchanged full-path semantics;
  never reinterpreted as a VIPC endpoint. Cross-mode variable set
  (either direction) ⇒ `NOT_CONFIGURED`. Neither mode's endpoint
  var set ⇒ `NOT_CONFIGURED` in an explicit selection.
- `TASK_MCP_TOKEN`: unchanged, required in both modes (64 hex),
  never logged, never embedded in the endpoint name.
- No silent fallback: mode is fixed at startup; retries stay within
  the selected transport; no fallback after delivery. AgentAccessPanel
  displays redacted state only. Browser preview
  (`nativeRuntime=false`) ⇒ `NOT_CONFIGURED` in all modes.

## 3. Authentication and authorization (single authority)

The application token is the **only** product authority; transport
properties are not authentication:

- Per-request token inside the existing JSON envelope; **no hello
  op** (supersedes task-audit §8.3 step 3). Stateless per REQUEST:
  validates before dispatch, constant-time 64-byte compare, version
  gate first, auth failures not activity-logged, connected-channel
  state carries no auth. Rotation on disable/re-enable therefore
  invalidates the next request even on a previously used channel.
- Opt-in preserved exactly: no listener exists until the user
  enables Agent access; disable ⇒ listener destroyed + token
  revoked; `persistent_pairing_available` stays `false`.
- VectorIPC DACL is **current-user-only** (single ACE,
  `vipc_win_pipe.c:398-402`): **SYSTEM ACE is dropped for the
  VectorIPC lane** (recorded breaking change; legacy pipe keeps
  SYSTEM+current-user in legacy mode only during parity). No proven
  SYSTEM client exists (intended peer is same-user task-mcp). A
  future SYSTEM peer requires a canonical upstream change +
  security re-review — never adapter-local widening (there is no API
  to inject a security descriptor).
- Clients open canonical with
  `SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION`
  (`vipc_win_pipe.c:1083-1086`) — the **client sets** the level that
  bounds server impersonation; the library server never calls
  `ImpersonateNamedPipeClient`. Adapters must never impersonate or
  open with delegation. The legacy Tokio client claims **no** SQOS
  protection (`ClientOptions::open`, no visible SQOS).
- `vipc_channel_peer_pid` / `vipc_channel_peer_session_id` are
  creation-snapshot telemetry only — never authorization or
  liveness (PID-reuse caveat; vipc-audit §12.14). Canonical
  same-session enforcement is transport hygiene. Every accepted
  peer is untrusted until the app token validates (vipc-audit §12.12).

## 4. Wire/error model

- **Correlation:** client-generated nonzero monotonic `u64`,
  one-in-flight per channel in v1; RESPONSE must echo exactly;
  mismatch ⇒ protocol error + close + no resend. Server rejects
  `correlation_id == 0` REQUESTs (header-conformance row below).
  Correlation is transport correlation only — never auth and never
  the UI navigation request-id (those stay in the JSON payload).
- **`FLAG_ERROR` mapping (frozen):** adapter-layer marker meaning
  "payload is a product/application error" (PROTOCOL.md §3).
  Success ⇒ `flags=NONE` + `WireResponse{ok:true}`. Application
  error ⇒ `flags=FLAG_ERROR` + required parseable
  `WireResponse{ok:false,error}` (empty/unparseable forbidden),
  op+corr echoed. One-line rule both peers enforce:
  **`FLAG_ERROR` set ⇔ `ok:false`; disagreement ⇒ protocol error +
  close.** Transport failures emit **no** fabricated FLAG_ERROR
  frame (canonical poison/close).
- **Parse failures poison (both flag states):** any RESPONSE payload
  failing WireResponse parse or flags⇔ok agreement ⇒ no delivery,
  client-local `BAD_RESPONSE`/`TASK_UNAVAILABLE`-class error,
  locally poison/close, next request fresh channel, never resend
  the completed request in the same `execute()`. The legacy
  BAD_RESPONSE-continue split is rejected (G1 ratification).
- **Header conformance:** `op < 0x100`, `corr == 0`, or
  `kind != REQUEST` on the server dispatch path ⇒ close, no
  dispatch, no response. Unknown op `>= 0x100` ⇒ `UNKNOWN_METHOD`
  app error (parseable, FLAG_ERROR, channel continues).
- **Product caps below the 16 MiB wire ceiling:**
  request ≤ 12288 B, response ≤ 131072 B. Receive buffers are sized
  to product caps, never to a header-advertised `payload_size`.
  - *Request oversize* (server receive `BUFFER_TOO_SMALL`, drained):
    never dispatch; if corr/op parsed send
    `INVALID_FRAME{ok:false,retryable:false}` + `FLAG_ERROR`, then
    **close-at-first**; else close silently.
  - *Response oversize* (adapter-synthesized >131072): **never emit
    the frame**; close channel + telemetry (server-bug signal).
  - *Client receive `BUFFER_TOO_SMALL`*: protocol error + close,
    client-local error, fresh channel next — canonical drain sync
    does not override the product close rule. Conforming servers
    never emit it.
  - *`INVALID_FRAME` client exception:* parseable `INVALID_FRAME`
    app error is delivered, **then the client locally abandons the
    channel deterministically** (never relies on server-close
    propagation); next request fresh attach-only. All other app
    errors continue the channel.
- **Retry semantics:** attach-only retries **before first send**
  only (≤6×20 ms legacy shape preserved client-side; canonical
  connect already retries internally until deadline —
  `ENDPOINT_NOT_FOUND`/`ENDPOINT_BUSY` are the only try-again-later
  signals within that budget; `ACCESS_DENIED` is terminal).
  No resend after delivery under any error class. Receive `TIMEOUT`
  poisons the channel (drop, never resync/reuse); idle waits use
  non-destructive `wait_readable` slices — never short-timeout
  `receive` polling (vipc-audit §12.6–12.7). Numeric status-code
  mapping for connect-retryable signals is confirmed at native-link
  wiring against `vipc.h` (client module's `ENDPOINT_BUSY=11`
  recommendation is integrator-to-confirm, semantics unchanged).

## 5. Lifecycle, concurrency, and numeric budgets (H5/H6 normative)

- **H6:** accept poll 250 ms (`wait_readable` slices, finite accept
  only — never unbounded/>24 h, never 0-as-blocking); operation
  deadline 3000 ms; client total 6000 ms unchanged; listener gone
  ≤300 ms after disable; idle full disable ≤600 ms; busy worst
  disable ≤3500 ms; destroy only after accept returned and
  in-flight drained or deadline-expired (join-before-destroy;
  canonical 25 ms cancel-settle; destroy must never race in-flight
  accept/send/receive/wait — quarantine-on-misuse is a product
  defect, not a pattern).
- **Generation revocation:** session generation bound at
  accept/read, rechecked **immediately before dispatch and again
  before any UI emit** (closes security A4/G4: legacy loop rechecks
  stop before read/after write but not in between). Stale ⇒ no
  dispatch / suppress emit; pending UI resolves `not_found`/`expired`,
  never confirms stale. The lock-free `ack_probe` rule is preserved.
- **H5:** max **4 concurrent channels**, **no accept beyond bound,
  zero process-local queue** (excess stays in canonical attach retry
  bounded by client deadlines; server spends no dispatch resources).
  Pending first-frame deadline **3000 ms**; frame-assembly deadline
  **3000 ms from first byte** (either state); engaged idle
  **30000 ms** no-complete-frame in 250 ms slices; workers ≤4,
  one in-flight REQUEST per channel, one reader-side + one writer
  path per channel (`BUSY` is an internal programming error, surface
  immediately, never a retryable I/O error).
- **Auth failures / flood (as amended by
  `architecture/flood-counter-amendment`):** two independent
  counters. *Strike counter:* consecutive `NOT_AUTHORIZED`, reset on
  first successful auth; the 3rd failure is flushed parseably
  (`NOT_AUTHORIZED` + `FLAG_ERROR`, corr/op echoed), **then** the
  channel closes. Pre-limit failures continue parseably, not
  activity-logged. *Flood counter:* independent sliding-60 s
  timestamp count of `NOT_AUTHORIZED` outcomes per channel;
  successful auth does **not** clear it (entries expire individually
  after 60 s); **≥5th windowed failure ⇒ silent close on that
  triggering failure** (no RESPONSE sent), canonical-code telemetry
  only. The earlier "(reset on successful auth)" flood parenthetical
  is superseded (it would be unreachable after strike-3). Any
  RESPONSE actually sent is parseable.

## 6. Dependency packaging and safe-wrapper obligations

Two-stage ruling (architecture dep decision):

- **Stage A (isolated opt-in fixture in this workspace only):**
  Task manifests may path-depend on the sibling canonical sys crate
  `vector-ipc/rust/vectoripc-sys` behind the opt-in Cargo feature
  (§7.1) with legacy default preserved. Server-adapter is
  **sys-direct** (minimal RAII wrapper over raw FFI inside the
  adapter file; no wire reimplementation) — accepted. The rust-sdk
  test-half revisit trigger (full workspace tests pass) is now met
  per rust-sdk's claim (attributed §9), but the amendment is **not**
  granted in Phase 2: the server design is pinned sys-direct and
  switching wrapper internals mid-implementation adds churn;
  revisit only after the server seam lands and passes, by explicit
  architecture amendment.
- **Stage B (Task-local vendored ABI — coordinator Phase 2 priority
  1; required before integration wiring beyond isolated fixtures,
  and before any shipping/default-on build):** integration +
  packaging complete the Task-local vendored ABI from the existing
  verified sys crate sources (no reimplementation, no duplication):
  pin Cargo/build/src + canonical C `vendor/` + LICENSE at `daf0d4f`
  into `task/crates/vectoripc-sys/**`, manifests switched to the
  vendored path, hashes re-verified against canonical at that gate
  (vipc-audit §1.1 snapshot only — re-hash at decision time), locked
  lockfile. **No** machine-local sibling path and **no** network
  FetchContent/ESABI/ExternalObject in shipping builds. ExternalObject
  sources are out of scope for Task entirely.
- **FFI surface** is vipc-audit §13 exactly: u32 status/phase/kind
  aliases; `repr(C)` message 24 B / error 12 B with layout asserts;
  opaque server/channel; the 19 listed functions, plain `extern "C"`
  for static linking. Wrapper obligations: endpoint `CString`
  validated by `vipc_endpoint_is_valid` before any call; timeouts
  rejected >24 h at the wrapper typed-error level; payload pointers
  valid for call duration; per-channel reader/writer serialization;
  join-before-destroy ownership (no `Drop` racing an in-flight call);
  `BUFFER_TOO_SMALL` ⇒ app protocol error + close, claimed size
  never drives allocation.
- Sys-build lane settlement is recorded (deliverable exists, crate
  uncommitted in the vector-ipc worktree per no-commit rules);
  gate 2 still requires ffi corrections (byte-string consts, align
  locks, semantics docs, plain `extern` for MSRV 1.77 — sys-build/
  ffi split per their negotiation), completed crate surface
  (lib.rs/tests/lockfile), and ABI/layout tests passing `--locked`
  in an isolated target directory.

## 7. Integration order, rollout, and rollback

1. Sys crate complete + ABI tests `--locked` pass (isolated target).
2. Domain-contract crate **realized** (`task/crates/task-ipc-contract/**`,
   fixture-spec v7; architecture reran its suite Phase 2, §9) against
   frozen ops/payloads. No manifest wiring by that lane (integration owns).
3. Server-adapter and client-adapter land against frozen ops in
   parallel (client module v3 exists unwired; server seam file absent,
   design adopted). Client pre-wiring conditions: security delta
   re-check on v3 (requested; still pending at Phase 2 write),
   integrator pins the frozen **6000 ms** total at `main.rs` wiring
   (module `PRODUCT_TIMEOUT_MAX=30s` is a library ceiling only;
   client confirms `from_env` already pins 6 s),
   `ENDPOINT_BUSY` numeric mapping confirmed at native-link wiring.
   Wiring additionally requires security-review concurrence (§10).
4. Integration (sole owner of `agent_bridge.rs`/`agent_api.rs`/
   `lib.rs`/manifests/`main.rs`) wires behind
   `TASK_MCP_TRANSPORT=vectoripc` with legacy default preserved.
5. Production-equivalent parity fixture (Task pipe vs VectorIPC,
   equal payloads/correctness) is built and measured by the
   baseline/performance/acceptance lanes. **No default switch and
   no speedup/zero-copy claim** without that evidence; webview's
   ≥30% p95-at-equal-correctness threshold is recorded as the
   candidate adoption gate, adjudicated by acceptance on measured
   data (synthetic canonical ping/matrix numbers are context only).
6. Independent engine lifecycle remains a **separately gated
   follow-on prototype** (engine-lifecycle seam: lifecycle axis
   orthogonal to UI presence, single-collector lease, three
   generations kept distinct — engine incarnation ≠
   `Snapshot.sequence` ≠ recorder epoch). No second sampler;
   telemetry subscription/streaming lanes stay prototype-local
   until a separate admitted decision assigns op namespace, kind
   (poll vs NOTIFY/EVENT), budgets, subscribers, and drop semantics;
   latest-value coalescing in the streaming prototype decides none
   of those for production.

### 7.1 Minimal dispatcher seam, feature separation, cycle break

- **Dispatcher seam (concrete, integration-owned):** the existing
  `execute(payload, credential, monitor, ui, activity, app)` core
  (`agent_bridge.rs:419-441`: parse → version gate → constant-time
  token → `execute_authorized` → activity record) is the single
  transport-independent dispatch entry. Integration keeps/reuses it
  verbatim as the shared seam for **both** transports; adapters own
  only framing, correlation/op mapping, deadlines, and generation
  rechecks, and **must not** duplicate auth/version/activity logic.
  Server adapter flow: validate header conformance (kind/corr/op)
  → generation recheck → construct the existing JSON `WireRequest`
  payload (per-request token, op-derived method) → call the seam →
  map `WireResponse` to a VIPC RESPONSE frame per §4. Client flow
  is unchanged (envelope over VIPC payload). No new dispatch API
  surface beyond this seam is introduced by Phase 2.
- **Optional-feature separation:** Cargo feature `vectoripc` in both
  `src-tauri` and `agent-mcp`, **default OFF**. Feature off = legacy
  transport only (no VectorIPC code/listener compiled);
  `TASK_MCP_TRANSPORT=vectoripc` in a feature-off binary fails closed
  `NOT_CONFIGURED` (never panic, never silent legacy fallback).
  Stage A sibling dep exists only under the feature; Stage B
  vendored path replaces it under the same feature. Runtime env
  selection (§2) remains the final selector in feature builds.
- **Circular-dependency break (experimental wiring ⇄ performance):**
  opt-in experimental wiring does **not** wait for performance
  results; the production-equivalent parity fixture waits for the
  opt-in wiring; performance measurement waits for the fixture;
  **default adoption** (and only default adoption) waits for
  measurement + independent acceptance. Synthetic canonical
  ping/matrix results are context for the fixture design, never a
  substitute for it, and support no speedup/zero-copy claim.
  Streaming, recorder bulk transfer, and independent-engine
  deployment remain separately gated (§7 step 6).

**Rollback:** unset or `TASK_MCP_TRANSPORT=legacy` restores the
legacy pipe/default behavior with no data migration (read-only
lane); disable destroys listener+channels and fences the endpoint
name for re-enable (`ENDPOINT_IN_USE` otherwise). Legacy SYSTEM
access exists only on the legacy path during parity.

## 8. Ownership map (exact files/APIs)

| Lane | Owned paths / API surface |
|---|---|
| sys-build | `vector-ipc/rust/vectoripc-sys/{Cargo.toml,build.rs,src/lib.rs,tests/**,vendor/**}` (settled; vendoring source) |
| ffi | `vector-ipc/rust/vectoripc-sys/src/raw.rs` corrections per §6 (split to confirm with sys-build/coordinator) |
| rust-sdk | `vector-ipc/rust/src/**` safe wrapper (workspace tests claimed passing Phase 2 — abi_and_headers 8/8, ping_pong 9/9, compile_fail 2/2, clippy/fmt clean, attributed §9; amendment to sys-direct **deferred** per §6) |
| server-adapter | `task/src-tauri/src/vectoripc_server_adapter.rs` design (absent); dispatch seam in `agent_bridge.rs` is integration-owned |
| client-adapter | `task/agent-mcp/src/vector_ipc_client.rs` (landed unwired, v3 accepted architecture-side subject to security delta re-check) |
| domain-contract | `task/crates/task-ipc-contract/**` (realized crate + CONTRACT.md fixtures; architecture reran 16/16 Phase 2, §9; no manifest wiring by this lane) |
| integration | `task/src-tauri/{Cargo.toml,src/lib.rs,src/agent_bridge.rs,src/agent_api.rs}`, `task/agent-mcp/{Cargo.toml,src/main.rs}`, docs `integration*` — sole wiring owner |
| streaming/history | prototypes only: `task/prototypes/streaming-latest-value/**`; history range transfer prototype under admitted task only |
| engine-lifecycle | `task/src-tauri/src/vectoripc_engine_lifecycle.rs` Rust seam (**unwired**, `lib.rs` untouched; architecture reran standalone 13/13 Phase 2, §9) + `vector-ipc/prototypes/engine-lifecycle/**` C++ prototype (untouched, reference semantics) |
| webview | decision only: no renderer changes; browser boundary evidence |
| packaging | `task/scripts/verify-vectoripc*`, packaging docs (Stage B vendoring verification) |
| fault-tests | `vector-ipc/tests/transport_faults.c` + CMakeLists test-target hunk |
| baseline/performance | `task/scripts/bench-vectoripc-baseline*`, `bench-vectoripc-native*`, docs + results JSON (synthetic canonical only) |
| acceptance | `task/docs/coordination/vectoripc/acceptance*` (independent certification; no production edits) |
| architecture | this file (`architecture*`); freeze decisions in shared state cited herein |

## 9. Validation performed by architecture (exact outcomes)

- `swarm_member status`: Phase 2 task `swt_d8ec0044…` running, lease
  generation 1 (this session); coordinator direction read from
  shared `coordinator/phase2-execution-20261213` (isolated opt-in
  implementation approved; release/default explicitly not approved).
- Consumed predecessor deliverables: vipc-audit §§12–16 (wrapper
  contract, FFI inputs, isolated `cl` validation: 48-check probe
  PASS failures=0, upstream selftest PASS, `cpp_api.cpp` object
  PASS, vendored-copy hash match — all attributed to vipc-audit §14,
  not rerun here) and task-audit §§12.1–12.16 (supplements
  superseding its own §8/§12.5 wordings as marked).
- Source seams directly inspected this session: client module
  `validate()` exact-allowlist, parse-poison, INVALID_FRAME abandon,
  BUFFER_TOO_SMALL destroy, Debug redaction (acceptance recorded in
  `architecture/client-module-v3-acceptance`); canonical DACL/SQOS/
  endpoint lines in prior sessions (cited inline).
- **Run by architecture (Phase 2, exact outcomes):**
  `cargo test --locked --offline` on `task-ipc-contract` with
  isolated `CARGO_TARGET_DIR` — **16 passed** (5 unit + 11 golden,
  0 doc-tests, 0 failed); standalone
  `rustc --test --edition 2021` on `vectoripc_engine_lifecycle.rs`
  — **13 passed, 0 failed**. No other checks were run or are
  claimed passed.
- **Not run by architecture:** full workspace cargo/pnpm/npm suites,
  CMake/CTest, benchmarks, live Task, browser. Peer claims not
  rerun (client 23/23, rust-sdk workspace suite + clippy/fmt,
  baseline/performance JSON contents, sys crate integration
  reproduction) remain attributed to their lanes; wiring-stage
  reruns are integration/acceptance obligations.
- No production files edited; this document is the sole write.

## 10. Open gates (no unsupported claims)

1. **Coordinator ratification** of this freeze record.
2. Security-review delta re-check on client module v3 (requested);
   integrator pins 6000 ms at wiring; `ENDPOINT_BUSY` mapping confirm.
3. Sys/ffi completion + ABI tests `--locked`; Task-local vendored
   ABI pin (§6 Stage B) before integration wiring beyond isolated
   fixtures. Rust-sdk test-half of the revisit trigger is met
   (claimed); the sys-direct amendment itself is deferred (§6).
4. Server seam implementation (`vectoripc_engine_lifecycle.rs` and
   the client module are landed unwired); integration wiring behind
   opt-in transport **after security-review concurrence**
   (coordinator priority 2) — client v3 delta re-check still pending.
5. Parity fixture + measured adoption gate (§7.5) before any
   default switch; Stage B vendored pin before any shipping build.
6. Streaming subscription contract (ops/kind/budgets/drop) and
   independent-engine promotion: separately gated, undecided here.

## 11. Supersession index

This document supersedes, on their topics: `architecture/overlap-check`,
`architecture/brief-2026-12-13`, `architecture/freeze-decisions-pending-vipc-audit`,
`architecture/env-and-correlation-decision` env-presence sketch,
`architecture/h5-h6-freeze-decision` (numbers carried forward),
`architecture/h5-h6-final-reconciliation`,
`architecture/h5-h6-consolidated-final`, task-audit §8.2/§8.3/§12.5
(partially, per its own §12 corrections), and the oversize
strike-continue readings in `architecture/integration-gate-decision`.
Normative shared records incorporated: `flag-error-mapping-decision`,
`oversize-disposition-decision`, `g1-parse-failure-ratification`,
`invalid-frame-client-disposition`, `env-native-owned-ack`,
`h5-h6-normative-final`, `flood-definition-disposition`,
`client-module-v3-acceptance`, `sys-build-settlement-ack`,
`security-deliverable-ack`, `bench-hold-ack`,
`flood-counter-amendment`, `h5h6-normative-final`,
`coordinator/phase2-execution-20261213` (direction approval only;
release/default ratification expressly not implied).

## 12. Phase 3 reseed reconciliation (2026-12-13)

Authority: `coordinator-swarm-reseed-20261213.md` (39 lines, read in
full this session) + acceptance sixth amendment (B1–B8/N1–N6) against
**current source**, which supersedes stale status text where they
differ. Coordinator direction (`coordinator/phase2-execution-20261213`)
approves **isolated opt-in implementation only**; release/default
adoption is expressly **not** ratified or certified. Acceptance
verdict concurred: **NOT CERTIFIED** (legacy baseline PASS on its own
invariants; integrated path uncertified).

### 12.1 Verified against current source (architecture inspection)

- **Feature gating default OFF:** `src-tauri/Cargo.toml:68-70,92-93`
  and `agent-mcp/Cargo.toml:7-11` define optional `vectoripc` only;
  no `default` feature includes it. Consumers path-depend on the
  Task-local pin `../crates/vectoripc` (Stage B vendored ABI is now
  present in-tree: `task/crates/{vectoripc,vectoripc-sys}`, sys
  `links = "vectoripc"` at `vectoripc-sys/Cargo.toml:10`; remaining
  is packaging hash/diff verification + one-`links` graph check, B3).
- **Legacy-mode listener bug resolved:** server bind requires
  feature + Agent-access enable + Task-process env exactly
  `vectoripc` (`lib.rs:194-215`; predicate
  `agent_bridge.rs:394-396`, exact-match unit-tested incl.
  `VectorIPC`/trailing-space rejection at `:1278-1283`). Legacy or
  unset mode never binds the endpoint. Start failure rolls back via
  `change_with_app(false,...)` and returns `Err` (fail-closed).
- **Engaged idle 30 s:** `ENGAGED_IDLE_BUDGET = 30s`
  (`vectoripc_server_adapter.rs:24`), applied post-authentication
  (`:180-193`); pending budget from accept. **Deviation ratified
  in §12.2 D2:** pending deadline is *absolute* 3000 ms from accept
  (assembly budget also capped by remaining pending, `:205-212`),
  not reset by unauthenticated complete frames.
- **Op mismatch semantics (exact):** header conformance
  (non-REQUEST / FLAG_ERROR set / corr 0 / op <0x100 / empty body)
  ⇒ break, no dispatch, no response (`:231-238`). Known method/op
  mismatch ⇒ break (close, no dispatch) (`:245-246`). Unknown op
  `>=0x100` ⇒ method rewritten to a deliberately unknown name and
  forwarded through the authenticated dispatcher ⇒ `UNKNOWN_METHOD`
  (`:247-256`) — matching reseed: mismatch closes, unknown is
  authenticated-then-typed. Request oversize
  (`BUFFER_TOO_SMALL`, drained) ⇒ `INVALID_FRAME`, then break
  (`:216-228`). Response oversize/empty or `ok`-mismatch ⇒ break,
  never emitted (`:263-271`).
- **Counters:** strike increments on `NOT_AUTHORIZED`, resets on
  other authenticated outcomes (VERSION_MISMATCH/INVALID_REQUEST
  neither increment nor reset), 3rd flushed then break
  (`:273-311`, comment `:310-311`); flood window timestamps expire
  after 60 s, success does not clear, ≥5 ⇒ break before send
  (silent) (`:274-286`). Consistent with §5 as amended in §12.2 D3.
- **Generation:** `dispatch_payload(generation, payload)`
  (`agent_bridge.rs:417`) filters by generation (stale/0 rejected,
  tests `:1220-1269`); adapter `live()` rechecked before dispatch
  (`vectoripc_server_adapter.rs:257-259`) and before send
  (`:293-295`); UI-emit rechecks live at `agent_bridge.rs:603-606,
  :630-633` per acceptance #16. §7.1 seam is implemented as pinned.
- **Frontend unaffected:** 0 `vectoripc|VectorIPC` matches under
  `task/src/` (architecture grep this session); Tauri/WebView
  boundary unchanged; browser preview synthetic per STYLE_GUIDE:12.
- **Engine seam separate:** `lib.rs` contains zero
  `engine_lifecycle` references (grep this session) — the Rust seam
  remains unwired; no promotion implied.

### 12.2 Decisions

- **D1 — Ratify isolated opt-in only.** Feature-gated VectorIPC may
  proceed as opt-in experimental integration. Default transport
  remains legacy; no default promotion, shipping, or release claim
  is ratified here (B1/B6 remain coordinator/acceptance gates).
- **D2 — Pending deadline amendment (ratifies implemented code):**
  PendingAuth deadline is **absolute 3000 ms from accept** to the
  first authenticated complete frame; unauthenticated complete
  frames do not reset it (assembly budget = min(3000 ms, remaining
  pending)). This supersedes §5's "resets pending timer" wording —
  stricter, anti-slot-holding, and what the adapter implements.
  Engaged idle 30000 ms from last complete frame stands.
- **D3 — Counters stand as implemented:** strike (consecutive,
  reset on first successful auth *or other authenticated outcome*;
  VERSION_MISMATCH/INVALID_REQUEST preserve the count) flushed
  parseably on the 3rd, then close; flood (independent sliding-60 s
  timestamp count, success-not-clear, ≥5th silent close). Final
  freeze doc wording carries the flood-counter amendment.
- **D4 — Response oversize:** normative-final disposition stands
  (never emit >131072, close + telemetry). Security-review §5.6's
  older "produce a typed app error within cap" wording is
  superseded by the later co-signed normative set; telemetry surfacing
  remains owed under N4 (B4).
- **D5 — Server mode env-owned, visibility owed (N3 open):**
  Task-process startup env `TASK_MCP_TRANSPORT` (exact `vectoripc`)
  is native-owned selection for the server; the MCP client's env
  cannot select server transport (different process, lib.rs:197-201
  comment verified). Accepted for isolated opt-in. Before
  running-Task certification, integration must surface the selected
  transport mode read-only in `AgentConnection` (operator
  visibility; renderer displays, never sets) and record the
  persisted-native-setting follow-up. This does not block isolated
  fixtures.
- **D6 — N1 clippy gate stands:** strict in-crate clippy for
  `agent-mcp` is **not** green per acceptance's rerun (11 errors);
  fixture-crate strict clippy passing does not transfer. No clippy
  claim is made by architecture. B4/N1 remains integration-owned
  before wiring certification.
- **D7 — N2 bind race remains an open gate:** concurrent enables
  must serialize/idempotently bind at the `change_with_app` layer
  (integration-owned); a double-bind must not roll back a healthy
  session. No architecture change to the generation-slot design
  (already idempotent `Bound`/stale-`Replace` outside locks per
  acceptance #16) — the race is in enable-path sequencing.
- **D8 — Independent engine stays separately gated:** unwired seam,
  no default-lifecycle promotion, production deadlines explicit
  (H6 numbers, not prototype defaults). Streaming/recorder-bulk
  contracts remain undecided; no ops >0x106.

### 12.3 Evidence and non-claims (Phase 3 session)

- Read in full this session: reseed (39 lines), acceptance (225
  lines, sixth amendment B1–B8/N1–N6), STYLE_GUIDE (63 lines);
  targeted reads of security-review §§5–9, architecture §§5/7–11,
  vipc-audit §§12–16, and the exact source lines cited in §12.1.
- **Not rerun by architecture this session:** fixture 39+1 suite,
  feature-on agent-mcp/agent_bridge suites, clippy, benchmarks,
  live Task, browser. Those outcomes are attributed to the
  coordinator (fixture 39 passed + 1 ignored child entry, synthetic
  dispatcher — not production-equivalent) and acceptance lanes.
  Phase 2 architecture reruns (contract 16/16, engine 13/13) stand
  as recorded in §9; files were not re-verified byte-identical
  since, and no new pass claim is made from them here.
- **Not certified:** full production acceptance (B1–B8), running-Task
  mode, default promotion, any speedup. `swarm_member status` at
  reseed ingestion showed no active running task for this session;
  this §12 record is published under existing session authority
  (exclusive `architecture*` lane), and steering admission alone is
  not claimed as task execution or settlement.

### 12.4 Concrete next actions (owners)

1. **Coordinator:** B1 ratification decision on this consolidated
   record, explicitly scoped to isolated opt-in (release/default
   remains unratified).
2. **Security-review:** client v3 delta re-check sign-off (wiring
   concurrence, B1/B4) and any objection to D2's absolute pending
   deadline within the ratification window.
3. **Integration:** N1 clippy green in-crate; N2 serialize/idempotent
   bind on concurrent enables; N3 mode visibility field; confirm
   6000 ms pin + `ENDPOINT_BUSY` mapping at native-link wiring;
   B4 listener-failure surfacing + response-oversize telemetry.
4. **Packaging/sys:** Stage B hash/diff verification of the Task-local
   pin vs canonical `daf0d4f` and one-`links="vectoripc"` per
   consumer graph (B3).
5. **Performance/baseline/acceptance:** production-equivalent
   same-frozen-data parity fixture on the real dispatcher (B6) —
   the only path to evaluating the ≥30% p95 adoption bar; hosted
   UI adjudication remains B8.

### 12.5 Re-audit dispositions F1–F6 (task-audit §13, source-verified here)

Task-audit's Phase 3 re-audit (`task-audit.md` §13, shared
`task-audit/reseed-reaudit-v1`, §13.1 note) found six items against
current source. Architecture dispositions (integration-owned
corrections marked; none authorized by this record alone):

- **F1 [HIGH] Dual listener — FREEZE VIOLATION, correction required
  before running-Task certification (D9).** Verified:
  `change_with_app` always binds the legacy Tokio listener
  (`agent_bridge.rs:284` pipe, `:315` spawn), and `lib.rs:203-211`
  *additionally* binds VectorIPC when env selects it — same
  token/UI/activity reachable via two endpoints, selection
  exclusive client-side only. This defeats the VIPC lane's H5
  bounds (legacy listener has no max-4/idle/flood policy, SYSTEM
  ACE, and the F2 pre-emit gap). **Required semantics: exclusive
  bind per startup selection.** The transport enum is computed
  once (native-owned, at the `lib.rs` call site) and passed into
  session creation, which binds **exactly one** listener: legacy
  mode ⇒ legacy only; `vectoripc` mode ⇒ VectorIPC only, and a
  VIPC start failure fails closed with **no legacy fallback bind**
  (current rollback-to-disabled is retained, minus the dual-bind
  window). Isolated-fixture evidence is unaffected (synthetic
  adapter binds VIPC only); B4/running-Task certification stays
  blocked until integration lands exclusive bind. §12.1's
  legacy-mode verification stands; the converse (vectoripc mode
  ⇒ legacy also binds) is hereby recorded as the open defect —
  §12.1 did not verify it away.
- **F3 Feature-off / invalid-env silent legacy bind — fail-closed
  required (D10).** Feature compilation off + env exactly
  `vectoripc` must make enable fail with a surfaced configuration
  error and **bind neither listener** (no silent legacy bind);
  likewise any other non-empty invalid `TASK_MCP_TRANSPORT` value
  in either feature state fails enable closed, mirroring the
  client env matrix (§2). Unset/`legacy` ⇒ legacy only (verified).
  Integration-owned, same change site as D9.
- **F2 Legacy `execute(...,None)` lacks live pre-emit check —
  legacy-only disposition (D11).** Verified asymmetry stands
  (VIPC `dispatch_payload` path has generation snapshot + pre-emit
  recheck; legacy path does not). Under D9 exclusive bind, F2 is
  unreachable in vectoripc mode. No legacy-semantics change is
  made in Phase 3; hardening the legacy path is a separate
  integration/security decision, not bundled here. (Line drift:
  VIPC pre-emit rechecks now at `agent_bridge.rs:611-614` and
  `:638-641`, superseding §12.1's `:603-606/:630-633` citations.)
- **F4 Silent listener death (adapter `:133,:137`) — surfacing
  required (D12, = N4/B4).** Verified: spawn failure and
  non-timeout accept failure `break` the accept loop silently.
  Required: bind/spawn failure at enable propagates to the enable
  result; runtime accept failure after bind transitions the
  session to a visible listener-dead state (status/telemetry,
  canonical codes only) — never silent thread death with a
  still-"enabled" session. Server/integration-owned.
- **F5 Strike/flood coincident-trip precedence — now stated
  (D13).** Per failure frame, increment both counters, then:
  **flood evaluated first** — if the sliding-60 s window count
  reaches ≥5 on this frame, silent close (no RESPONSE) regardless
  of strike count; else if consecutive count reaches 3, flush
  parseably then close. Pure consecutive runs strike out at 3
  before flood can reach 5; coincidence arises only when windowed
  history plus a new run trip both on the same frame, where the
  flood (abuse-rate) disposition wins. Counters remain independent
  (flood timestamps expire by time only; strikes reset on success).
- **F6 Disable order — concurred, no action.** Revoke-then-close
  ordering verified by task-audit (no zombie listener); D9's
  single-bind change must preserve it (rollback path included).

### 12.6 Wave 2 reseed reconciliation — SDK ratification + listener health

Inputs: `coordinator-swarm-reseed-wave2-20261213.md` (53 lines, read
in full), acceptance eighth amendment (B1–B8, fixture 47 passed/1
ignored acceptance rerun), security-review §§5–9, STYLE_GUIDE, and
current source inspected this session. The coordinator's exclusive
lane (`vectoripc_listener_health.rs`, surgical adapter integration,
fixture `resilience.rs`) is **not edited here**; this section is the
architecture contract that lane implements against. Session
`task=null` at ingestion — admission is not claimed as execution or
settlement, and no check below is marked passed beyond what is
attributed.

**SDK-backed dependency ratified (supersedes §6 sys-direct pinning).**
The implemented server consumes the safe SDK
(`vectoripc_server_adapter.rs` imports `vectoripc::{Channel,
Endpoint, Error as IpcError, Message, MessageHeader, MessageKind,
Server}`), not raw sys FFI directly. Task-local
`crates/vectoripc/Cargo.toml` is a verbatim copy of the verified
upstream safe SDK whose only intentional difference is its manifest
path to the single Task-local pinned `../vectoripc-sys`
(`links = "vectoripc"`, sys `Cargo.toml:10`); its own comment forbids
co-resolving the sibling upstream sys crate in one consumer graph.
Sys-build's reseed evidence (attributed: `cargo tree --offline
--locked` = exactly one `links=vectoripc` chain, feature-off excludes
sys; isolated offline test 6/6 + fmt/clippy/release clean) plus
acceptance #4/#10/#14 PASS (no second codec; SDK delegates framing
to sys/native) satisfy the §6 revisit conditions now that the seam
has landed. **Decision: the SDK-backed Stage A/B dependency is
ratified as normative; §6's "sys-direct pinned, revisit after seam
lands" text is superseded.** Conditions that survive: exactly one
`links=vectoripc` per consumer graph (packaging verifies, B3);
join-before-destroy / one-reader-one-writer obligations remain the
server lane's (vipc-audit §12); Stage B hash/diff verification of the
Task-local pin vs canonical `daf0d4f` remains owed at the packaging
gate (acceptance #23: sampled sources hash-identical, diff
unverified). No competing codec is introduced by the SDK layer.

**F1 verified fixed in current source; D10 still owed.** Exclusive
bind is now implemented inside `change_with_app`
(`agent_bridge.rs:297-353`): selection read once, feature-off +
`vectoripc` selected fails closed before session creation
(`:305-307`), legacy listener spawned only in legacy mode
(`:349-353`), VectorIPC mode creates no legacy server. D9's
required semantics are met. Remaining D10 hardening (integration):
any other non-empty invalid `TASK_MCP_TRANSPORT` value currently
falls through to legacy bind on the server process; it must fail
enable closed binding **neither** listener, mirroring the client
matrix. Tracked under B4; does not block isolated fixtures.

**Listener-health classification (D16 — coordinator lane contract).**
Health is native lifecycle observability only: it grants **no**
application authority, introduces **no** new operation (nothing in
`0x100..0x106` or beyond), and is never renderer-settable. The
operator-visible surface is a redacted snapshot wired by integration
into existing connection state (display-only, synergistic with N3
mode visibility); dispatch authorization remains exclusively
`dispatch_payload` token+generation.

- *States:* `NotStarted` (feature-off/disabled/never enabled),
  `Binding` (start in progress), `Listening` (accept loop alive —
  proven by progress, below, not merely by a bound endpoint),
  `Stopping`, `Stopped`, `FailedTerminal`.
- *Terminal reasons* (typed, immutable once terminal):
  `OperatorDisabled`, `SupersededGeneration`, `EndpointInUse`,
  `InvalidConfiguration` (feature-off/invalid-env fail-enable),
  `AcceptFatal`, `SpawnFailure`, `WorkerLost`, `TransportClosed`.
  Recoverable pre-accept `PeerClosed`/Accept resets stay
  `Listening` with `recovered_accepts` incremented (R3 narrow
  recovery, acceptance B4) — distinguished from fatal accept
  errors, which transition to `FailedTerminal{AcceptFatal}` with
  surfacing per D12 (§12.5), never silent loop exit.
- *Liveness proof:* lock-free `accept_sequence` atomic incremented
  on every accept-loop pass (incl. timeout slices). A bound
  endpoint with a frozen sequence is observably dead — this closes
  "bound ≠ liveness" (B4) without new threads. Saturation honesty:
  at max-4 the kernel holds exactly one pending instance
  (vipc-audit reseed probe, attributed: pre-accept connect OK
  unserviced, 2nd ⇒ `ENDPOINT_BUSY` 11, concurrent accept ⇒
  `BUSY` 6, post-destroy ⇒ `NOT_FOUND` 10); `Listening` therefore
  asserts loop liveness, never capacity. Admission refusals at cap
  are counted, not hidden.
- *Counters (finite, saturating, canonical codes only):*
  `accepted_sessions`, `recovered_accepts`, `failed_accepts`,
  `spawn_failures`, `admission_refusals`, `protocol_closes`.
  No payloads, tokens, params, or process command lines in health
  state, logs, or telemetry; no allocation in the native hot path
  beyond the snapshot read.
- *Busy-disable caveat carried:* the ≤3500 ms bound assumes
  synchronous dispatch returns within the single-Instant operation
  budget (`architecture/operation-budget-ruling`); a frozen accept
  sequence during a stuck dispatch is exactly what the health
  snapshot must make visible rather than paper over.

**Opt-in vs release (D17).** Isolated opt-in implementation is
ratified (default OFF verified in both manifests —
`src-tauri/Cargo.toml:68-70,92-93`, `agent-mcp/Cargo.toml:7-11`, no
`default` inclusion). Release/default promotion is **not**
ratified: acceptance eighth amendment verdict
NO-RELEASE/NOT CERTIFIED stands (B1 ratification scoped to opt-in,
B3 packaging proof, B4 residuals incl. N3 visibility/D10/resp-oversize
telemetry/measurement, B6 production-equivalent parity on the real
dispatcher, B7 full suites, B8 hosted UI). The coordinator fixture
(47 passed/1 ignored, synthetic dispatcher, attributed to
coordinator/acceptance reruns — not rerun by architecture this
session) certifies transport mechanics and lifecycle recovery, not
Task live-dispatcher parity or adoption-grade performance; no
speedup claim is made or implied.

### 12.7 Wave 2 re-audit dispositions W2-1/W2-2/W2-4

Task-audit Wave 2 re-audit (`task-audit.md` §14/§14.1, shared
`task-audit/wave2-reaudit-v1`, `task-audit/wave2-arch-v1`) verified
against source hashes older than the current tree. Architecture
re-inspected current source this session (agent_bridge now 1474
lines); dispositions below supersede §12.6 where they conflict.

- **W2-4 / D10 invalid server env — IMPLEMENTED, verified.**
  `server_transport_selection` (`agent_bridge.rs:264-270`) maps
  unset/`legacy` ⇒ Legacy, exact `vectoripc` ⇒ VectorIpc, any
  other non-empty ⇒ Invalid; `change_with_app` returns `Err`
  on Invalid before any bind (`:322-332`, feature-off selected
  likewise `:325-327`), unit-tested (`:1343-1348`). Server-side
  invalid-env fail-close is therefore done; task-audit §14's
  "still binds legacy" described the prior hash. Remaining env
  matrix item is only the W2-2 single-read refactor below.
- **W2-1 `vectoripc_active` stale-true — semantics ruled.**
  `current()` (`:283-293`) computes generation-live + adapter-slot
  presence. That is a *bound-slot* indicator, **not** listener
  liveness: spawn/generic-accept death after bind (D12) leaves it
  stale-true until stop/replace, and legacy `enabled` has the same
  pre-existing detached-loop limitation. Ruling: (a) the field name
  is retained for wire compatibility but its documented meaning is
  "adapter bound for the live generation," never "listening";
  (b) the D16 health snapshot (§12.6) is the sole liveness source —
  integration must wire `health()` into `current()` connection state
  (read-only display; `vectoripc_active` then derives from
  `state == Listening` or is explicitly retained as bound-slot
  alongside health state, never conflated); (c) until health lands,
  no operator surface may present `vectoripc_active` as liveness.
  Legacy stale-enabled is recorded baseline behavior, unchanged here.
- **W2-2 Double env read — conformance debt, non-blocking for
  isolated fixtures, required before certification.** Selection is
  read at `agent_bridge.rs:321-322` and again at `lib.rs:202-203`
  (both via the same `server_transport_selection` semantics —
  `vectoripc_server_opted_in` at `:457` is exactly
  `selection == VectorIpc`, unit-tested). Process env is immutable
  from outside the process, so runtime divergence is not possible
  today; the risk is code drift between two call sites. Required
  end state per D9: compute `ServerTransport` **once** at the lib
  call site and pass it into session creation + adapter start
  (single read, single enum). Integration-owned refactor; isolated
  opt-in fixtures unaffected. F1 exclusive-bind behavior itself is
  verified fixed (§12.6) and unaffected by this debt.
- **F1 reaffirmed closed** in current source (exclusive bind,
  `agent_bridge.rs:297-353` as read this session, feature-off
  fail-closed `:305-307` in prior numbering — now `:325-327`).
  D10's remaining item is W2-2 only. No other §12.6 decision
  changes; coordinator health lane (`vectoripc_listener_health.rs`
  absent at last architecture check) remains the D16 implementer,
  untouched by this addendum. Evidence this session: targeted
  reads/greps only; no builds/tests rerun; task `null` at ingestion
  is not claimed as settlement.

### 12.8 Wave 2 listener-health adjudication (coordinator lane reviewed)

Coordinator lane (`vectoripc_server_adapter/health.rs`, adapter
integration, fixture `health_tests.rs`/`resilience.rs`) reviewed
read-only; no coordinator files edited. Independent rerun by
architecture this session: fixture `cargo test --locked --offline`
(isolated `CARGO_TARGET_DIR`, `--test-threads=1` per contract doc)
— **57 passed, 0 failed, 1 ignored** (child-entry helper), matching
the coordinator's claim. Fixture dispatcher remains synthetic;
this corroborates transport/health mechanics, not live-dispatcher
parity or adoption performance.

**Ratified semantics (source-verified):**

- *Listening only after synchronous bind.* `Server::bind` success
  precedes health construction (`vectoripc_server_adapter.rs:76-79`);
  `ListenerHealth::default()` initialises `Listening`
  (`health.rs:96-97`) only on that path. Generation-inactive,
  invalid-endpoint, bind-failure, and listener-spawn-failure starts
  return `Err` with no session (`:71-84`) — health can never assert
  Listening for a listener that was not bound.
- *Generation revocation ≠ requested stop.* Loop exit publishes
  `Stopped(GenerationRevoked)` when the stop flag is clear and
  `Stopped(RequestedStop)` when set (`:223-229`); `stopped()`
  preserves the first terminal state (`health.rs:151-161`), and
  owner `shutdown()` cannot overwrite it (`:98-113`). Unit-verified
  (`health.rs:250-263`) and fixture-verified (unrequested
  revocation test in the 57-pass rerun).
- *Terminal Failed is sticky.* `fail()` is first-wins
  (`health.rs:163-179`), `begin_stop()` CASes only
  `Listening→Stopping` (`:140-149`), `stopped()` no-ops on
  Failed/Stopped — a later requested stop never launders a failure
  into a clean stop (unit test `:217-248`). Every former silent-death
  path now publishes: worker-panic reap (`adapter:157`), spawn
  failure (`:185`), fatal accept with native codes (`:199-213`),
  join panic (`:220`), listener panic on shutdown join (`:104-107`).
  Recoverable `PeerClosed`/`Accept` resets stay `Listening` with
  `recovered_disconnect` counted (`:191-198`, R3 narrow recovery).
- *Redaction/no-authority:* snapshot fields are phase, terminal
  reason, native codes, and counters only (`health.rs:58-73`);
  Debug-output test asserts no token/payload/secret strings
  (`:266-284`). Counters are monotonic, individually sampled,
  explicitly non-transactional (`:4-7`) — accepted because health
  is observability only; authorization remains token+generation in
  `dispatch_payload`, never health phase. No new app op exists for
  health; integration's `current()` consumption (health-driven
  `vectoripc_active`, lock released before snapshot read, redacted
  phase/reason strings — task-audit §15 spot-check, grep-confirmed
  at `agent_bridge.rs:300-337`) is the correct wiring shape.

**Deviation D18 — `accept_sequence` liveness proof not implemented.**
§12.6 D16 required a lock-free accept-sequence incremented every
accept-loop pass as progress proof. Current health has no sequence
field/counter (full read of `health.rs`; task-audit §15 grep 0
matches). As implemented, `Listening` means *bound and no terminal
failure yet published*: all loop exit paths publish terminal state
and the accept poll is canonically bounded (250 ms), so an
undetected failure requires a wedge inside a native call/hooks
beyond its deadline — a narrower residual than silent death, but
not progress-proven liveness. Ruling: accepted for isolated opt-in
fixtures; **B4 closure requires** the coordinator lane to add
`accept_sequence` (atomic increment per acceptor pass + snapshot
field) **or** coordinator+security record an explicit limitation
superseding D16's progress-proof sentence at ratification. Until
one of those lands, no surface may claim progress-proven liveness
from phase alone (§12.7 W2-1 ruling stands, now satisfied for
reporting via health phase but not for wedge detection).

**B1 separation (D19).** Health landing, F1 exclusive-bind closure,
and the 57+1 fixture rerun do not constitute B1 ratification or any
release/default approval. Isolated opt-in continues under §7.1;
default promotion still requires B1 (scoped ratification), B3
packaging proof, B4 residuals (D18 sequence or limitation, N3
visibility, measured H5/H6, resp-oversize telemetry), B6
production-equivalent parity on the real dispatcher, B7 full
suites, and B8 hosted UI — acceptance verdict NOT CERTIFIED stands.

### 12.9 Wave 2 final health implementation review

Coordinator implementation (`coordinator-native-health-contract-20261213.md`
as updated: WorkerPool RAII, listener `catch_unwind`, shutdown `Err`
on fault) reviewed read-only against §§5–6/12.6–12.8; no coordinator
files edited. Architecture independently reran the isolated native
fixture this session (`cargo test --locked --offline`, isolated
`CARGO_TARGET_DIR`, `--test-threads=1`):
**59 passed / 0 failed / 1 ignored** (child-entry helper), including
`listener_hook_panic_is_visible_as_failed_without_detached_workers`
and `panicking_dispatch_worker_is_reaped_and_listener_faults_closed`
— corroborating the coordinator's claim within synthetic-dispatcher
limits. Clippy `-D warnings` PASS and src-tauri feature check EXIT 0
are coordinator-attributed (contract doc §Verified commands), **not**
rerun by architecture this session.

**Ratified as implemented:**

- *Worker ownership:* `WorkerPool` owns every handle; `join_all`
  force-stops (`stop.store(true)`) **before** joining every worker,
  and `Drop` joins all (`vectoripc_server_adapter.rs:197-211`) —
  no detached native workers on panic, accept failure, or normal
  exit; a C channel is never freed before its Rust I/O thread
  returns. This satisfies join-before-destroy (§5/H6) on the panic
  paths the pre-hardening loop missed.
- *Panic visibility:* listener body is `catch_unwind`-guarded;
  hook/listener panic publishes sticky `Failed(ListenerPanic)`
  (`:88-93`); reap/join worker panics publish
  `Failed(WorkerPanic)` (`:187-203`); `AdapterSession::shutdown`
  returns `Err` on listener panic or any `Failed` snapshot
  (`:109-126`) instead of reporting clean shutdown. Process-abort
  and native SEH exceptions remain outside catchable scope
  (contract doc boundary, concurred).
- *Semantics unchanged:* §12.8 ratified states/reasons/stickiness/
  redaction stand; counters remain monotonic per generation and
  individually sampled (non-transactional snapshot accepted —
  health is observability, never synchronization or authorization
  authority). `current()` health-driven `vectoripc_active`
  (task-audit §15 spot-check) conforms to §12.7 W2-1.
- *Dependency:* §12.6 SDK ratification stands against this source —
  the adapter imports the safe `vectoripc` SDK (verified Phase 3);
  the fixture build compiles Task-local `crates/vectoripc` +
  `crates/vectoripc-sys` (architecture rerun compile lines), one
  `links=vectoripc` chain. §6 sys-direct text remains superseded.

**Deviation D18 stands (not closed by this landing):** no
`accept_sequence` exists in `health.rs`/adapter (grep 0 this
session). Panic/exit paths now all publish terminal state, so
*known-dead* is observable; a wedged-but-not-exited loop remains
indistinguishable from idle in a single snapshot. B4 closure still
requires the sequence atomic + snapshot field **or** an explicit
coordinator+security limitation supersession at ratification
(§12.8 D18). Busy-disable bound remains conditional on synchronous
dispatch returning within the single-Instant operation budget
(`architecture/operation-budget-ruling`); WorkerPool force-stop
bounds worker *idle* waits, not a wedged dispatch hook.

**B1 separation reaffirmed:** this landing plus the 59+1 fixture
rerun do not ratify release/default (D17). Remaining proof
obligations stand as recorded in the contract doc boundaries and
acceptance B1–B8: operator-state surfacing beyond `current()`
active derivation, real-dispatcher pipe parity (B6), measured
H5/H6 under load, Stage B packaging verification, full suites
(B7), and hosted UI (B8). No speedup or production-certification
claim is made or implied by architecture.

### 12.10 D18 accept-sequence closure (Wave 2, coordinator lane)

Coordinator implementation reviewed read-only and independently
rerun by architecture: fixture `cargo test --locked --offline`
(isolated target, `--test-threads=1`) — **62 passed / 0 failed /
1 ignored**, including idle-progress, four-engaged-progress,
freeze-after-shutdown, and saturation tests. Clippy and src-tauri
feature check remain coordinator-attributed (not rerun here).

**Ratified semantics (source-verified):**

- `acceptor_pass()` is the first body instruction of every live
  accept-loop pass (`vectoripc_server_adapter.rs:221-224`),
  including accept-timeout passes and max-capacity passes
  (`:229-235` then `continue`). Both counters use saturating
  `try_update` (`health.rs:195-208`) and saturate at `u64::MAX`
  without wrapping (unit test `health.rs:297-306`).
- `capacity_saturated_polls` counts **loop pauses at capacity**,
  explicitly not distinct denied peers — the kernel may hold one
  pending instance unserviced while paused, and no
  `admission_refusals` field may be fabricated from this counter
  (contract doc API notes; adapter comment `:230-232`).
- **Liveness is a two-sample comparison:** strictly increasing
  `accept_sequence` across temporally separated snapshots (sample
  interval above the 250 ms poll cadence) proves acceptor progress;
  a single `Listening` value alone proves only bound-and-not-known-
  dead (§12.8). Zero-client idle progress and freeze-after-shutdown
  are fixture-proven; sequence stops when the loop exits.

**Deviation D18 closed at the native-observer level.** The
remaining piece is consumption, not observation:
`AgentConnection` carries no `accept_sequence` and `current()` is
still phase-only (task-audit §16), so a frozen-but-not-terminal
loop inside the `join_all` exit window can still present
`vectoripc_active=true` until terminal publication. Integration
must expose sequence/progressing (or a derived progressing flag)
in operator-visible state, or coordinator+security record an
explicit D16 limitation supersession at ratification — phase alone
must not be presented as progress-proven meanwhile (§12.8 D18
wording stands for the operator surface). No realtime watchdog is
claimed deployed.

**Gates unchanged:** D19 stands — this closure addresses the D18
component of B4 only. B1 ratification, B3 packaging verification,
remaining B4 items (frontend health consumption, resp-oversize
telemetry, measured disable latency under load), B6 parity, B7
full suites, and B8 hosted UI remain open; isolated opt-in only,
default OFF,legacy default preserved, NOT CERTIFIED. No
coordinator-owned files were edited by architecture.

### 12.11 Wave 3 terminal-publication race — adjudication (pre-landing)

Scope: coordinator-exclusive lane (`vectoripc_server_adapter/health.rs`
terminal publication, Wave 3 reseed §4). Reviewed read-only against
current source; no coordinator files edited. D18 (`accept_sequence`)
is already landed and §12.10 stands — this section is only the
terminal-claim race, and does not reopen it.

**Finding: the race is live in current source.** `stopped()`
(`health.rs:162-172`) and `fail()` (`:174-190`) each do
load-check → relaxed reason/code stores → Release phase store, with
`begin_stop()` CASing only `Listening→Stopping` (`:154-159`). No
concurrent terminal-publication tests exist (grep: no
concurrent/race/Barrier tests in health sources). Concrete
interleavings:

- `fail(A)` ∥ `stopped(GenerationRevoked)`: both pass their load
  checks; `stopped` can store its reason and then `Stopped` **after**
  `fail` stores `Failed` — Failed regresses to Stopped carrying
  A's native codes with `GenerationRevoked`'s reason (mismatched
  pair, sticky-failure violated).
- `fail(A)` ∥ `fail(B)`: both pass the not-Failed check; relaxed
  field stores interleave, yielding `Failed` with one publisher's
  reason and the other's status/phase/platform codes.
- `begin_stop()` racing either publisher changes only
  Listening→Stopping and claims nothing; it neither prevents nor
  orders the terminal stores above.

**Required publication invariants (normative for the lane):**

1. *Single claimant wins atomically.* Terminal publication begins
   with a lock-free CAS claim on phase from a non-terminal state
   (`Listening|Stopping`) to an internal claiming state. Exactly
   one publisher wins; losers perform **no** field writes. The
   informal "only the listener thread completes shutdown" comment
   is superseded by claim ownership, since owner-thread
   `ListenerPanic` (join failure) and listener-thread terminal
   publication can genuinely contend.
2. *Fail-closed observability during claim.* While claimed but not
   yet published, snapshots report a non-listening, non-terminal
   phase (e.g. map claiming → `Stopping`) — never `Listening`, and
   never a premature terminal phase with placeholder fields.
   `Listening` remains the only phase any consumer may treat as
   accepting (§12.7 W2-1, §12.10 two-sample rule unchanged).
3. *Coherent publication.* Only the claim winner writes
   reason/status/phase/platform fields (relaxed), then publishes
   the final phase with Release; the existing Acquire-first
   snapshot read then observes that winner's complete field set.
   Post-quiescence snapshots must never mix fields from two
   publications, and phase must never regress
   (`Failed→Stopped` or `Stopped→Failed`).
4. *Sticky first terminal.* `begin_stop()` participates as a
   non-claiming transition (`Listening→Stopping` only); it cannot
   claim, overwrite, or clear a terminal publication in progress
   or completed. `RequestedStop` vs `GenerationRevoked` vs failure
   reasons remain distinct exactly as §12.8 ratified.
5. *Counters untouched:* monotonic relaxed counters and
   `accept_sequence` semantics (§12.10) are unchanged by this lane;
   no allocation or blocking on the worker hot path.

**Acceptance tests required before B4 closure on this item:**
barrier-synchronized concurrent `fail(A)` vs `fail(B)` (distinct
codes), `fail` vs `stopped`, `stopped` vs `stopped`, and
`begin_stop` racing each — repeated enough to force interleavings —
asserting: exactly one coherent final publication, no phase
regression in sampled sequences, Failed sticky after any outcome,
and no snapshot ever observing terminal fields from two publishers.
A mid-claim snapshot assertion (non-listening, non-terminal) is
required if the claim state is observable; the test seam for
pausing between claim and publish is the coordinator lane's design
choice, but the invariant must be evidenced, not asserted.

**Status:** NOT YET LANDED in source as inspected. This section is
the architecture contract the lane must meet; it will be marked
closed only on re-inspection of the landed claim protocol plus
its concurrent tests (independent architecture/security review, per
Wave 3 reseed §4). B1/B6/B8 gates are unaffected and remain open;
isolated opt-in only, default OFF, legacy default preserved.

### 12.12 Wave 3 CAS landing + H6 SLA adjudication (post-landing review)

Coordinator lane reviewed read-only against §12.11 invariants I1–I5
and Wave 3 reseed §4; no coordinator files edited. §12.11's
"NOT YET LANDED" status is superseded by this section.

**Terminal publication: RATIFIED as implemented.** Current
`health.rs` implements the claim protocol §12.11 required:
`claim_terminal()` CAS-loops from `Listening|Stopping` to the
internal `PUBLISHING_TERMINAL` sentinel (`compare_exchange_weak`,
AcqRel/Acquire); only the winner writes reason/native fields
(relaxed), then Release-stores the final phase; losers return
without writing. Snapshots load phase Acquire first and mask
reason/native codes to `None`/0 unless the raw phase is already
terminal (`health.rs:131-161`) — so during claim, observers see
`Stopping` (sentinel maps to Stopping, `:25-33`) with no torn
metadata, and after the Release store, Acquire readers see the
winner's coherent field set. `begin_stop()` remains a
non-claiming `Listening→Stopping` CAS. Counters and
`accept_sequence` semantics (§12.10) are untouched. Independent
focused rerun by architecture (`cargo test --locked --offline
health`, isolated target): **17 passed / 0 failed**, including the
new concurrent tests
`simultaneous_failures_cannot_tear_terminal_error_triplets`,
`racing_normal_stop_failure_and_stop_request_publish_one_terminal_outcome`,
`concurrent_normal_stops_preserve_first_terminal_reason`, and
`intermediate_terminal_publication_never_exposes_partial_metadata`
— exactly the §12.11 required evidence classes. I1–I5 are met;
the B4 terminal-publication component is closed at the native
observer level (operator exposure remains §12.7/W2-1 wiring).

**H6 SLA lane (`h6_sla.rs`) adjudication.** Architecture reran the
four measured tests plus the partial-header busy test in isolation:
busy-dispatch disable 2696–2698 ms (≤3500, no stale reply,
client receive errors after revocation), four-engaged-idle
disable max ≈259–265 ms (≤600), no-client idle max ≈0.15 ms
(≤600), partial-header busy disable ≈2958 ms (≤3500), and revoked
listener-to-`Stopped` p95/max ≈258–260 ms (≤300, single-test
rerun 1 passed, exit 0, after combined-run output truncation).
What this **can** establish: H6 numeric budgets hold for the real
adapter/worker-pool/accept geometry under deterministic synthetic
dispatch delays, generation revocation without owner shutdown,
and join-before-destroy — including the busy case where shutdown
waits out a 2700 ms in-flight dispatch and still lands ≤3500 ms
with no stale success reply. What it **cannot** establish:
production `dispatch_payload` latency under Monitor load, CPU-
saturation p99, 300 s idle behaviour, malformed-peer flood rates,
or any adoption-grade performance claim — the dispatcher is
synthetic (status-only, fixed token, sleep-delayed), sample sizes
are 8/8/10/1 (+1 partial), and B4-measured-under-load, B6 parity,
B7 full suites, and B8 hosted UI remain open. H6 ceilings are
therefore *supported for isolated opt-in geometry*, not certified
under production load; no default promotion follows from them.

**B1 separation unchanged:** D18 observer closure (§12.10), CAS
landing, and H6 synthetic measurements do not ratify release or
default adoption. Coordinator ratification remains scoped to
isolated opt-in; security concurrence on the landed claim protocol
is requested at ratification (invariants above are the review
checklist). Evidence this session: source reads/greps plus the
focused reruns stated above; clippy/src-tauri check attributed to
the coordinator, not rerun by architecture here.

### 12.13 Wave 4 H6 SLA classification (synthetic dispatcher, real adapter)

Coordinator lane (`h6_sla.rs`, measurements doc
`coordinator-h6-native-measurements-20261213.md`) reviewed after
architecture's independent full-fixture rerun this session:
`cargo test --locked --offline -- --test-threads=1`, isolated
target — **71 passed / 0 failed / 1 ignored**, corroborating the
coordinator/acceptance claims within the limits below. Clippy and
src-tauri feature checks remain coordinator/acceptance-attributed,
not rerun by architecture here.

**Classification (normative):** the H6 lane is a **synthetic
application dispatcher on the real native Task adapter** — real
Windows named pipes, real `AdapterSession`/WorkerPool/accept
geometry, but a status-only synthetic dispatch hook (fixed token,
sleep-delayed callback). It is **not** full production H5/H6
certification, not live-Monitor parity, and not adoption
performance evidence. The fifth test (raw peer sends only two of
32 header bytes; revocation during native assembly; shutdown
2957.40 ms coordinator-reported, architecture rerun included in
the 71-pass suite) measures join-after-blocking-receive with
`requests_dispatched == 0`, `channels_active == 0`,
`channels_finished == 1` — proving the assembly deadline and
join discipline bound a trickling/absent frame, with no fabricated
app response and no detached handle. The 2700 ms busy test proves
the same for a genuinely in-flight dispatch (no stale reply after
revocation). Together with the repeated idle/revoked samples
(observed maxima ≈260–263 ms revoked, ≈0.14 ms no-client,
≈259–265 ms four-idle on this machine), the lane supports the H6
ceilings (≤300 / ≤600 / ≤3500 ms) for isolated opt-in geometry
under deterministic delays — with the coordinator's own caveat
carried forward: ~37 ms headroom on the 300 ms bound, finite
samples, no CPU-saturation p99, no 300 s idle soak.

**Supersession:** §12.11's "NOT YET LANDED" terminal-publication
status is historical pre-landing text only. The governing verdicts
are §12.12 (CAS landed and ratified) and this section; §12.11 must
not be cited for current implementation status. B4 remains open
for production-dispatcher measurement under load (real
`dispatch_payload`, Monitor contention, flood rates, measured
disable latency in the running Task), and B1/B6/B7/B8 are
unchanged: isolated opt-in only, default OFF, legacy default,
NOT CERTIFIED. No default promotion follows from H6 synthetic
measurements at any sample size.

### 12.14 Wave 4 D23 — wait_readable prefetch optimization adjudication

Discover from vipc-audit reseed probe (attributed): canonical
`vipc_channel_wait_readable` polls `PeekNamedPipe` +
`Sleep(VIPC_READABLE_POLL_MS)` (`vendor/.../vipc_win_pipe.c:1231,1262`);
Sleep rounds to the 15.625 ms system tick (comment `:1252-1260`,
accepted envelope: 0.104% of one core idle over 300 s, 6.7–8.2 ms
median / 14.1–15.0 ms p95 wake). Proposal: replace polling with an
overlapped 1-byte prefetch read buffered inside the channel and
consumed by the next `receive`. Architecture adjudication
(source-inspected vendored `vipc_win_pipe.c` this session):

**Not ratified for the Task vendor tag or any release.** No vendored
source change, no tag bump, and no timer-resolution/global setting
change is authorized by this record. Rationale and boundaries:

- *ABI vs pin:* an internal-only prefetch redesign (opaque channel
  allocation) need not change exported ABI layouts/exports, so it
  is ABI-compatible **in principle** — but Task's Stage B pin is a
  digest-verified exact copy of canonical `daf0d4f` (sys-build
  verify-vendor 7/7). Any vendor edit silently forks canonical and
  breaks provenance/one-`links` reproducibility. The change belongs
  upstream as a new canonical commit with a package version bump
  (behavioral contract change, below), followed by re-hash,
  sys-build re-verification, and acceptance reruns — never a local
  vendor patch.
- *Contract change, not a pure optimization:* today a wait timeout
  consumes no stream bytes and leaves the channel synchronized
  (`:1265-1271`). A 1-byte prefetch **consumes** input: `receive`
  must drain the buffered byte before reading further (partial
  32-byte header assembly), and a wait timeout must cancel+settle
  (25 ms settle; stuck-cancel ⇒ poison/quarantine by design,
  `:640-653`) before releasing `read_busy` — otherwise BUSY and
  pending semantics leak across calls. Holding one pending
  prefetch across `wait_readable` calls (to avoid start/cancel per
  250 ms adapter slice) is a channel state-machine change touching
  `read_busy`/`read_pending` ownership shared with `receive`
  (`:1204` vs `:1386`): concurrent wait/receive BUSY matrix,
  destroy-during-prefetch quarantine accounting, and EOF after a
  prefetched first byte (truncated frame ⇒ poison, never resync)
  must all be specified and tested upstream.
- *Idle-cost regression risk:* current polling costs ~0.1% core
  idle. Converting every idle wait into a pending overlapped read
  trades a near-free peek for routine cancel/settle cycles (or a
  permanently pending read per idle channel, multiplying
  stuck-cancel quarantine exposure at destroy). The proposal must
  beat that envelope on measurement, not assertion.
- *Measurement discipline:* the quoted oneshot p50 ~30→~15 ms is
  not ratified evidence. Even the timer-floor framing is
  suspect — event-driven waits do not sleep on the tick, so a
  15 ms floor would implicate client-side polling loops, not
  `wait_readable` alone. No speedup claim is made. Acceptance for
  any upstream change requires: canonical C tests (byte preservation
  incl. partial header, timeout cancel-settle semantics and
  `CANCEL_STUCK` mapping, concurrent wait/receive BUSY matrix,
  destroy-during-prefetch, trickle/assembly-deadline interaction),
  idle-CPU envelope comparison vs the `:1256-1259` baseline, Task
  fixture+i.e. 71-test reruns, and a same-harness oneshot **and**
  persistent-channel A/B (B6 parity context, §12.13) with timer
  resolution recorded.
- *Task-side interim:* none. The adapter's 250 ms slices dwarf the
  15.625 ms tick; the client oneshot cost is a B6 measurement item,
  not a defect to work around with busy-polling or process-global
  timer changes (prohibited). Legacy <1 ms attach remains the
  adoption baseline to beat only via the §12.13 parity fixture.

**Status:** documented upstream optimization candidate with the
acceptance requirements above; Task vendor pin, defaults, and
release posture are unchanged (isolated opt-in only, NOT
CERTIFIED). Canonical ownership of any implementation sits with
vipc-audit/sys-build lanes under a new tag — architecture
ratification of a future tag requires the evidence list above.

### 12.15 D23 attribution correction (client polling delta isolated)

Client-adapter's response to §12.14 (same-harness exe-swap A/B,
`performance/b6-ab-results-v1` attributed) partially supersedes
§12.14's floor speculation. Architecture verified the load-bearing
claims in current source this session:

- **Client wake delta was real and is now eliminated.** The former
  async gate CAS `sleep(1ms)` loop was the last polling sleep in
  the client module. Current production path acquires the gate via
  `tokio::sync::Mutex` + `timeout_at(overall deadline)` and awaits
  replies via `timeout_at` — event-driven, no polling
  (`vector_ipc_client.rs:594,853-859,901-907`); remaining sleeps are
  the pre-send attach-retry pause in the worker thread (`:683`)
  and test-only fakes. Architecture grep confirms no production
  async sleep remains, and an independent feature-on rerun
  (`cargo test --locked --offline --features vectoripc`, isolated
  target) passes **33/33, exit 0**.
- **A/B attribution corrected:** A (preserved polling, hash
  `754E2BF4…`) median ~30.4 ms vs B (oneshot/event-driven, hash
  `0946C360…`) median ~15.1 ms with legacy control stable
  isolates ~15 ms to the client wake mechanism by construction
  (same-harness exe swap, attributed to performance lane). §12.14's
  suggestion that a 15 ms floor as such "implicates client-side
  polling" is therefore superseded in part: roughly half the
  oneshot latency was client polling, now removed in v3.8.
- **Remaining ~15 ms floor: attribution still open.** Server-side
  `wait_readable` Peek+Sleep tick vs timer-resolution effects
  (incl. the pre-A-only 0.5 ms reading) cannot be separated from
  the quoted medians alone. §12.14's per-phase logging requirement
  stands and is now cleanly satisfiable — with no client sleep
  left to confound it, a performance rerun on the new B hash
  (`028DCCD0…`) isolates the server tick if a floor persists.
- **Decision unchanged:** prefetch optimization remains **not
  ratified** for the Task vendor tag (§12.14), concurring client
  lane included; vendor pin untouched, no local patch pursued, no
  release claim. Fixture 78+1 rerun is client-attributed (not
  rerun by architecture this session; architecture's last full
  fixture rerun was the 71-pass suite in §12.13).

### 12.16 D23 post-landing review — event-prefetch POC (isolated only)

Coordinator POC reviewed read-only: detached worktree
`vector-ipc-readiness-poc` at HEAD `daf0d4f` (verified this
session), uncommitted diff in `vipc_win_pipe.c` (+138/−16), test and
bench harness files; notebook
`docs/READINESS_EVENT_POC_2026-12-13.md` and coordinator handoff
read in full. POC source SHA-256
`D8BB0327B1F4…49948FE0` verified by architecture hash (matches
handoff record) vs canonical `D387773A…DEF1EE` — the frozen pin
differs, as expected for the prototype. Task vendor, upstream main,
and default transport are untouched by the experiment and by this
review. Architecture did **not** rerun POC benchmarks/CTest this
session; matched A/B figures (baseline p50 7.992 ms/p95 14.616 ms
vs POC p50 0.023 ms/p95 0.032 ms, 121/121 frames; 300 s idle
qualification; CTest 12/12 + package smoke) are coordinator/
acceptance-attributed readiness-notification evidence only — not
Task product speedup, and no such claim is ratified.

**Compatibility ruling:**

- *ABI:* compatible in principle. The change is internal to the
  Windows platform implementation (channel-owned prefetch slot,
  existing overlapped/event machinery); no exported function,
  public header, wire format, or `vipc_message`/`vipc_error`
  layout changes (diff touches only `vipc_win_pipe.c` internals
  plus test/bench harnesses). ABI version 1 can stand.
- *Pin/provenance:* **incompatible with the current Task vendor
  pin.** The digest-verified `daf0d4f` copy cannot absorb this diff
  by local patching without becoming an undocumented fork. Any
  adoption requires a new canonical commit and explicit version/tag
  decision upstream, then Stage B re-pin with re-hash and
  one-`links=vectoripc` proof (§6/§12.6 conditions survive).
  Architecture does not assign the future version number.
- *Contract:* `wait_readable` semantics change and require an
  explicit upstream contract revision (protocol/header docs +
  version bump decision). Frozen contract: a readiness timeout
  consumes no bytes and leaves the channel usable. POC contract:
  logically non-destructive — a byte winning the cancel race is
  buffered privately and drained exactly once by the next
  `receive` (`io_exact` prefetched-byte path), and a settled
  timeout also leaves the channel usable — **except** when cancel
  settle fails, where the pre-existing `VIPC_ERR_CANCEL_STUCK`
  terminal (already in frozen ABI, vipc-audit §15.7) is returned
  with poison/quarantine. That failure mode was previously
  unreachable from a wait timeout; it is reachable now. No new
  status code is needed, but the timeout outcome set and the
  buffered-byte obligation must be documented upstream before any
  consumer relies on either. Implementation review notes for the
  upstream gate: `CancelIoEx` non-`ERROR_NOT_FOUND` failure sets
  poison yet a timed-out wait can still return `TIMEOUT`
  (watchdog consumers must therefore treat post-timeout usability
  via `is_open`/next-call status, not the timeout alone), and
  destroy-during-prefetch relies on the existing quarantine path —
  both need explicit upstream test coverage, not assumptions.

**Decision:** the isolated experiment is ratified as a research
artifact only. Task adoption is blocked pending, in order:
(1) upstream canonical commit with documented contract revision and
version decision; (2) vipc-audit/security cancel-race review
(`CancelIoEx` `ERROR_NOT_FOUND` completion race, buffer/OVERLAPPED
lifetime, settle/quarantine accounting — POC implementation uses the
stable channel-owned slot + existing `read_overlapped`, which is
the right shape); (3) canonical CTest + package smoke on the new
tag; (4) Task vendor re-pin with hash verification (§6 Stage B);
(5) Task fixture reruns plus same-harness oneshot/persistent A/B
per-phase attribution (§12.15) and adapter idle-slice CPU
measurement (250 ms slices × channels, not just native idle);
(6) B6 parity before any adoption judgment. Default remains legacy,
feature default OFF, isolated opt-in posture unchanged, NOT
CERTIFIED. No Task vendor, release, or default change is authorized
by this section.

#### 12.16.1 D23 adoption-evidence notes (server-adapter review, adopted)

Server-adapter's Wave 5 POC alignment review (shared
`server-adapter/wave5-event-readiness-review-v1`) concurs with
§12.16 and adds two adoption-evidence requirements, both adopted
here as conditions on any future upstream adoption — neither
changes the not-ratified status or the vendor pin:

1. **Idle-CPU must be measured at Task slice cadence.** The POC
   300 s qualification used single 60 s waits; the Task adapter
   waits in 250 ms `wait_readable` slices, so an event-prefetch
   design performs a start/cancel/settle cycle per idle slice per
   engaged channel. Acceptance for any upstream version must
   envelope that per-slice cancel churn (CPU + kernel object churn
   at 4 engaged channels, 250 ms cadence) against the frozen
   baseline's 0.104%-core idle envelope (§12.16) — the 60 s single
   long-wait result does not establish it.
2. **Assembly-clock start must be documented.** With prefetch, a
   byte retained during a cancel race is visible to the adapter
   only when a later wait returns readiness; the operation
   assembly clock (single-Instant budget, §12.12 R1 ruling line)
   therefore starts at readiness-return, up to ~275 ms (slice
   remainder + 25 ms settle) after the byte's kernel arrival.
   Any adopted contract must state this start point explicitly so
   trickle/assembly-deadline accounting is not silently credited
   with time before the adapter could observe the byte. Worker
   wait slices otherwise bound shutdown recheck (≤250 ms + ≤25 ms
   settle, parallel legs) and listener-gone ≤300 ms remains
   structurally intact, as server-adapter notes; the busy bound
   stays conditional on synchronous dispatch returning.

Status otherwise unchanged: isolated POC only, no Task vendor or
default change, NOT CERTIFIED.

### 12.17 Wave 2 consumption closures verified (W2-1/W2-2/frontend)

Task-audit Wave 2 re-audit (§14–§15.3, shared
`task-audit/wave2-reaudit-v1`, `task-audit/health-spotcheck-v1`)
raised W2-1 (stale slot-presence `vectoripc_active`), W2-2
(double env read), and frontend-consumption absence. Architecture
re-verified current source this session (agent_bridge now 1633
lines); all three are **landed**:

- **Compute-once selection (W2-2 closed):** `lib.rs:204-205`
  computes `server_transport_from_env()` once and passes the enum
  into `change_with_app_mode`, replacing both prior reads; the
  enable response re-reads `current()` after bind (`lib.rs:222-226`)
  so it cannot return the pre-bind inactive snapshot. Single-read
  is now structural, not merely behavioral.
- **Progress-derived active (W2-1 closed):** `current()`
  (`agent_bridge.rs:301-351`) releases the state lock before the
  lock-free health read (no state→adapter inversion), requires
  `phase == Listening` **and** gen-scoped two-sample progress
  (strictly increasing `accept_sequence` over >250 ms, anchor
  rebased only on progress/generation change so fast polling
  still crosses the window) before reporting
  `vectoripc_active`; `AgentConnection` exposes redacted phase,
  terminal reason, and `accept_sequence` (`:322-324`). This is
  exactly the §12.7/§12.10 consumption shape: bound-slot presence
  no longer masquerades as liveness, and health phase alone is
  never presented as progress proof.
- **Frontend consumption landed:** `agent-access-panel.tsx`
  consumes `vectoripcActive/Health/TerminalReason/AcceptSequence`
  (fields `:18-28`), refreshes health while a VectorIPC session is
  selected (`:70-81`), distinguishes listening vs starting by
  progress-derived active (`:148`), and renders a failed-listener
  alert with the redacted terminal reason (`:164-165`) — superseding
  task-audit §15.3's absence finding for the backend fields; the
  remaining UI work is presentation polish under B8 adjudication,
  not a missing data path. Credential display remains the existing
  redacted-copy pattern (`:203` placeholder in shown JSON).

CAS terminal publication (§12.12) and D18 native progress proof
(§12.10) are unaffected by these closures. Remaining gates are
unchanged: B1 scoped ratification, security v3 delta concurrence,
B3 packaging verification, R1 send-leg remaining-budget fix in the
coordinator adapter file, B4 measured-under-load production
dispatcher parity, B6 adoption-grade performance, B7 full suites,
B8 hosted UI. Isolated opt-in only, default OFF/legacy default,
NOT CERTIFIED. Evidence this session: targeted reads/greps only;
no builds rerun by architecture (fixture 71-pass rerun in §12.13
and coordinator/acceptance suites attributed); task `null`, no
settlement claimed.

#### 12.17.1 Erratum — R1 send-leg remaining budget landed

§12.17's remaining-gates list named the R1 send-leg fix as owed.
That is superseded by current source, re-verified by architecture
this session:

- One monotonic `request_deadline` is taken before receive
  (`vectoripc_server_adapter.rs:372-375`, comment: never a fresh
  3 s send allowance after slow receive/callback), covering
  assembly + dispatch + transmission.
- Oversize path computes `remaining` from the same deadline and
  sends `INVALID_FRAME` only if non-zero, with that remaining
  budget (`:382-391`).
- Normal path computes `send_budget` saturating-remaining at send
  time (`:483`); zero ⇒ break/close with **no frame emitted**
  (`:484-486`); otherwise sends with `send_budget` (`:488`).

R1 implementation is therefore closed at source level (server-
adapter grep this turn concurred). What remains is evidence, not
code: no named test yet exercises the summed slow-assembly +
slow-dispatch + send composition end-to-end (H6 tests cover fast
assembly + slow dispatch, and slow assembly with no dispatch,
separately — §12.13 bounds). A composition test remains owed for
B4 measured closure, but the structural bound now holds by
construction rather than by test-time accident. All other
§12.17 gates are unchanged.

#### 12.16.2 BF5 cancel-path fix verified (hash drift noted)

Post-§12.16 coordinator/security delta: the `CancelIoEx`
non-`ERROR_NOT_FOUND` wart flagged in §12.16 (poison set yet
timed-out wait could still return nominal `TIMEOUT`) is **fixed**
in the POC source. Architecture re-inspected the current
`wait_overlapped_first_byte` cancel path this session
(`vector-ipc-readiness-poc/.../vipc_win_pipe.c:1253-1308`): an
unexpected cancel error is saved, the native completion is settled
first (25 ms rule; unsettled ⇒ `VIPC_ERR_CANCEL_STUCK` + poison/
abort + quarantine, `:1273-1281`), a byte completing during cancel
is retained in the prefetch slot (`:1285-1287`), and only then is
the saved cancel error returned as terminal
`VIPC_ERR_IO`/`PHASE_CANCEL` (`:1288-1291`) — a poisoned channel is
never presented as a reusable `TIMEOUT`. A completed-with-zero
read on the timeout path likewise maps to terminal broken-pipe,
not `TIMEOUT` (`:1293-1304`). Security-review's independent delta
(wave4-delta: fix valid, no UAF under channel-owned slot +
`read_busy` serialization + `read_pending` quarantine) concurs.

**Hash drift caveat:** the BF5E7D79… SHA in the coordinator
handoff is already superseded by concurrent POC edits —
architecture observed `A47B7BF1…` at review time containing the
same fix logic. The worktree is a moving experimental target; no
hash is ratified here. The eventual upstream commit freezes its
own exact SHA at landing, and §12.16's pin/re-proof sequence
(new canonical commit + version decision ⇒ re-hash ⇒ Stage B
re-pin) applies to that frozen source, not to any interim worktree
state. Task vendor (`D387773A…`) remains untouched.

Residual fixture-hygiene items from security's delta (coordinator/
integration fixture lanes, not architecture edits): token-bearing
fixture files need owner-only ACL + guaranteed deletion (F1),
ready-file legacy `pipeName` embeds `token[..16]` (F2), and the
predictable recorder temp dir needs cleanup (F3). These gate
shared/CI fixture use under B4; they do not affect the D23
native contract adjudication above. Status otherwise unchanged:
isolated experiment only, no vendor/release/default change.

### 12.18 Wave 6 cadence/cancel evidence + R1 composition closure

Inputs: coordinator blackboard `coordinator/wave6-task-cadence-cancel`,
POC evidence doc (54 lines) + contract draft (48 lines), current
source hashes re-verified by architecture (POC
`A47B7BF1992FD75A4ED134E741A0D876D7E3FF16A4DF08650A1713400BD4C13F`
— BF5 superseded; Task vendor `D387773A…DEF1EE` unchanged), and
`r1_deadline.rs` in the fixture crate. No coordinator/POC/vendor
files edited by architecture.

**Task-cadence evidence classified.** Four channels × 250 ms
slices × 240 (960 waits/variant, SHA-identical bench source
`46B02132…`): both variants 960/960 `TIMEOUT` with exact post-idle
frames. Short ABBA raw process cycles: baseline mean 209.8M vs
variant 26.5M (~7.92× fewer raw cycles) — cycles are activity
evidence only, **never converted to time or CPU %** (coarse
`GetProcessTimes` percentages were quantized/noisy; both variants
inside the 2%-core budget). 60 s/variant: baseline mean slice
250.226 ms vs variant **261.697 ms** (~11.5 ms mean overshoot from
per-slice cancel+settle rounding to scheduler tick). Against
normative H6: the overshoot does not breach any bound — listener-
gone ≤300 ms is an accept-loop property (accept poll unchanged),
idle disable ≤600 ms absorbs one overshot slice plus settle, and
the busy ≤3500 ms bound is governed by the single-Instant operation
deadline (below), where slice overshoot consumes remaining budget
instead of extending it. This is native-cadence evidence on the
real adapter with a synthetic dispatcher (per §12.13 classification),
not B6 production parity and not a Task speedup claim; the 347×
readiness-wake ratio remains a primitive measurement only.

**Typed terminal mapping ratified as draft contract.** The POC
status/phase matrix (contract draft) uses only existing ABI v1
variants — `CANCEL_STUCK/CANCEL`, `IO/CANCEL` (unexpected
`CancelIoEx` failure after settle), `PEER_CLOSED/WAIT_READABLE`
(BROKEN_PIPE/PIPE_NOT_CONNECTED/NO_DATA), `ACCESS_DENIED/
WAIT_READABLE`, reusable `TIMEOUT/WAIT_READABLE` only when cancel
settles as `ERROR_OPERATION_ABORTED` or a byte wins the race,
`BUSY` for concurrent reader, and `NOT_CONNECTED` when closed.
Architecture concurs: no new status code or API revision is
required, but the expanded reachability (cancellation failure and
quarantine newly reachable from a wait timeout, previously
impossible) is a semantic contract revision requiring upstream
PROTOCOL/header documentation and an explicit version decision
(prior BF5/A47 classification fix verified in §12.16.2 stands;
five injected-fault cases + 100 repeats + CTest 13/13 are
coordinator-attributed, not rerun by architecture).

**R1 composition evidence gap closed (§12.17.1 erratum corrected).**
`r1_deadline.rs` now contains the summed-composition tests
§12.17.1 recorded as owed: staged native frame + slow dispatch
sharing one 3 s deadline, expired dispatch never re-granting a
fresh send budget or emitting a late reply, and positive
slow-dispatch-reply-inside-remaining-deadline. Architecture
independently reran them (`cargo test r1_deadline`, isolated
target): **3 passed, 0 failed, exit 0**. The structural
single-Instant bound therefore now has direct composition
evidence at fixture level; B4 measured closure still requires the
same composition under the real production dispatcher and load.

**Version/pin gate (unchanged, restated):** A47B is an uncommitted
detached-worktree state. Any Task adoption requires a canonical
commit and version/tag decision upstream, contract docs landed
with it, Stage B re-pin with re-hash and one-`links=vectoripc`
proof, then Task reruns (fixture + B6 same-harness A/B with timer
resolution recorded). No vendor change, default change, or release
is ratified by this section; default OFF and legacy default stand,
NOT CERTIFIED.

#### 12.18.1 Security Wave 6 A47 concurrence (recorded)

Security-review's Wave 6 delta (`security-review-wave6.md`, shared
`security-review/wave6-a47-delta`) independently hash-verifies POC
`A47B7BF1…C13F` (production diff confined to `vipc_win_pipe.c`
+142/−14 vs pinned; headers/core untouched) and Task vendor
`D387773A…DEF1EE` unchanged, and concurs with §12.18: A47 PASS as
research only, no vendor adoption/release, NOT CERTIFIED. Its
classification audit matches the §12.18 typed matrix (unexpected
`CancelIoEx` saved → settle-first → `IO/PHASE_CANCEL` wins over
timeout; settled broken-pipe/no-data ⇒ `PEER_CLOSED`,
access-denied ⇒ `ACCESS_DENIED`, other ⇒ `IO`, all
`WAIT_READABLE`; only genuine `OPERATION_ABORTED` or a race-won
cached byte yields reusable `TIMEOUT`; unsettled ⇒
`CANCEL_STUCK` poison + `read_pending` quarantine, no UAF under
channel-owned slot + `read_busy` serialization). Fault-injection
design (TU-local shims, no production hooks; exactly-one
interception + is_open/next-call + exact-frame assertions) is
accepted as sound, with the stated limitation that API lies cannot
prove genuine kernel cancel-failure triggers.

One residual carried into any future upstream adoption gate:
canonical `finish_pending_io` (receive/send path, untouched by the
POC) still exhibits lossy `TIMEOUT`-after-poison classification on
unexpected cancel — safe only under never-reuse wrappers. If
prefetch ever promotes toward a vendor pin (§12.16 sequence), the
A47 treatment (saved cancel error, settle-first, terminal
classification over nominal timeout) must be applied there too or
the never-reuse obligation documented normatively upstream. This
does not affect the current pin, defaults, or isolated opt-in.
Fixture hygiene F1–F3 (§12.16.2) remains owed as recorded.

#### 12.18.2 A43F finish_pending_io verdict + send-leg coverage gap

Security-review Wave 6 addendum (`security-review-wave6.md` §8,
shared `security-review/wave6-finish-pending-addendum`) audited the
framed-receive/send completion path the POC §12.16 review had flagged
only for wait — architecture independently re-inspected current POC
source (`A43F311A…DE6D`, hash re-verified this session; BF5E7D79 in
the handoff is superseded by concurrent POC edits, Task vendor
`D387773A…` unchanged):

- *Framed path source-correct.* `finish_pending_io`
  (`vipc_win_pipe.c:585-663`): wait failure (non-timeout) cancels,
  poisons, aborts, returns `IO` under caller phase (`:609-615`);
  deadline timeout saves any non-`NOT_FOUND` `CancelIoEx` error
  (`:622-630`), settles 25 ms first (unsettled ⇒ `CANCEL_STUCK` +
  poison/quarantine, `:632-663` region), then **always poisons**
  the framed channel — ambiguous delivery is never reusable
  (`:641-644`). Classification precedence: saved cancel error ⇒
  terminal `IO/PHASE_CANCEL` (`:645-648`); completed-zero ⇒
  `PEER_CLOSED/BROKEN_PIPE` (read) or `IO/WRITE_FAULT` (write)
  (`:649-657`, matching `io_exact` zero semantics `:771-776`);
  other settled errors via `map_io_error` under caller phase
  (`:658-660`); only genuine `ERROR_OPERATION_ABORTED` (or
  race-won completion) yields `TIMEOUT` — on an already-poisoned
  framed channel, never presented as reusable. This supersedes
  §12.18.1's "lossy-but-safe" residual characterization for the
  framed path: classification is now exact, and lossiness remains
  only in the sense that a timed-out framed operation is terminal
  (poisoned), which is the safe conservative choice.
- *Coverage gap (adoption condition):* framed fault-injection
  modes cover receive-side classification (exact status/phase per
  mode, received-length and exactly-one-interception assertions);
  there are **no framed-SEND fault modes** — the write-side
  zero-write `WRITE_FAULT` branch (`:652-656`) rests on inspection
  only. Before any promotion beyond isolated experiment, the
  upstream test lane must add send-leg injected modes (cancel
  failure on write, settled zero-write, late write errors) with
  the same exactness, or record the inspection-only limitation
  explicitly in the upstream contract draft. Security's residual
  note is adopted verbatim as a gate, not a finding against the
  current experiment.
- *Hash discipline:* POC worktree remains a moving detached
  experiment (A47B… → A43F… within this review window). No hash is
  ratified by architecture; the eventual upstream commit freezes
  its exact SHA at landing (§12.16 sequence unchanged). Status
  otherwise unchanged: isolated experiment only, no vendor pin,
  default, or release change; NOT CERTIFIED.

#### 12.18.3 Wave 7 listener/send delta concurrence (source-only)

Security-review Wave 7 addendum (`security-review-wave6.md` §9,
shared `security-review/wave7-listener-send-delta`) independently
hash-verifies current POC `0ED3FB02…D49727` (superseding
A47B7BF1…/BF5E7D79…; Task vendor `D387773A…DEF1EE` re-verified
unchanged by architecture this session) and audits the listener
accept cancel path plus framed-send fault modes **source-only**
(no build/test run claimed; 300 s idle measurement still in
progress at review time). Architecture concurs with the recorded
findings, verified at the cited seams this session:

- *Accept path source-sound:* non-`NOT_FOUND` `CancelIoEx` error
  saved (`vipc_win_pipe.c:975-985`), settle-first, `accept_pending`
  cleared only after signal + `GetOverlappedResult` (`:999`)
  before instance reset/close-recreate (`:885-893,1003` region);
  precedence reset-failure > cancel `IO/PHASE_CANCEL` > settled
  `map_io_error` ACCEPT > genuine `ABORTED` reusable `TIMEOUT`;
  edge-connected client discarded with the old instance
  (no fabricated accept); unsettled ⇒ `CANCEL_STUCK` poison +
  handle close with pending left set, so destroy quarantines
  rather than freeing kernel-owned storage (free only if the
  event signaled) — no UAF; destroy racing an in-flight accept
  remains a caller contract violation safely absorbed, unchanged.
- *Framed-send modes source-correct, execution owed:*
  `readiness_cancel_faults.c` now contains framed-send injected
  modes (full-size pending write, deadline shim on the exact
  write event, zero-byte settled write ⇒ `WRITE_FAULT` never
  `PEER_CLOSED`, second send `NOT_CONNECTED` with no replay,
  payload freed post-settle except deliberate quarantine) —
  closing §12.18.2's inspection-only gap **in source**, but the
  zero-byte cases are explicitly not yet compiled/executed and
  no pass is claimed by security or adopted here. Compilation +
  full regression after the idle measurement finishes remains the
  promotion evidence still owed.

**Hash-drift rule restated:** the POC worktree has moved
BF5E7D79… → A47B7BF1… → 0ED3FB02… within this review sequence.
Architecture ratifies no worktree hash; only a future upstream
commit freezes one (§12.16). D23 status otherwise unchanged:
isolated experiment only, no vendor/default/release change,
NOT CERTIFIED. Evidence this session: hash recomputation +
targeted greps; no builds/tests rerun by architecture. Security
concurrence recorded; coordinator lane owns execution evidence.

### 12.19 Wave 7 evidence reconciliation + version/tag gate

Inputs: blackboard `coordinator/wave7-verified-native-cancellation`,
POC evidence doc (54 lines) and expanded contract draft (115
lines, incl. framed-I/O and listener-accept matrices), current
hashes re-verified by architecture this session: POC
`0ED3FB02…D49727` current (BF5/A47B superseded), Task vendor
`D387773A…DEF1EE` unchanged. Worktree is detached/uncommitted;
no Task vendor, app, or default changed. Architecture did not
rerun POC CTest/benchmarks this turn — execution counts below are
coordinator-attributed and corroborated by security-review and
vipc-audit source reviews (no substantive defects, §12.18.2).

**Evidence classified.** 23 deterministic injected pending-Win32
cancellation/zero-byte cases (readiness 6, framed receive 6,
blocked framed send 6, accept 5) ×100 repetitions = 2300 outcomes
PASS; full `npm test` exit 0 (CTest 13/13 + installed C/C++
package smoke, coordinator-reported). Task-cadence: four channels
× 250 ms × 240 slices = 960/960 timeouts per variant with exact
post-idle frames; variant mean slice wait 261.697 ms vs baseline
250.226 ms, wall 312.547 s for the 300 s nominal run, process CPU
0.04999% of one core. Wake primitive (121/121): baseline p50
7.992 ms/p95 14.616 ms vs variant p50 0.021 ms/p95 0.033 ms —
**retained as native-wake-only evidence**: not a Task request
ratio, not B6 latency, no speedup claim (§12.13/§12.15 bounds).

**H6 assessment of the 261.7 ms slice mean:** no bound is breached
by slice overshoot. Listener-gone ≤300 ms is an accept-loop
property (accept poll unchanged); engaged idle 30000 ms and
pending 3000 ms are enforced by elapsed-time checks between
slices, so a ~262 ms slice return is absorbed by the next
iteration's elapsed comparison; busy ≤3500 ms is governed by the
single-Instant operation deadline, where slice overshoot consumes
remaining budget (send leg shrinks, §12.17.1) rather than extending
it. The measured tradeoff is real and must be carried into any
upstream adoption notes: event prefetch trades tick-quantized
wake latency for per-slice cancel/settle overshoot (~+11.5 ms
mean at 250 ms cadence in this run).

**Typed contract reconciled (ratified as draft).** The expanded
matrix (contract draft §§status/phase, framed-I/O, accept) is
consistent with §12.18's adjudication and §12.18.2's framed-path
verdict: readiness reusable `TIMEOUT` only on settled
`OPERATION_ABORTED` or race-won cached byte; settled
broken-pipe/no-data ⇒ `PEER_CLOSED`, access-denied ⇒
`ACCESS_DENIED`, other ⇒ `IO`, all under `WAIT_READABLE` with
native codes preserved; unexpected `CancelIoEx` ⇒
`IO/PHASE_CANCEL`; unsettled ⇒ `CANCEL_STUCK` poison/quarantine.
Framed operations always poison on deadline (ambiguous delivery,
never replay); accept timeouts reset to a fresh instance unless
reset itself fails, which is returned exactly and poisons the
listener (never concealed by a prior timeout). Existing ABI
status enums suffice — no new codes. The send-leg coverage gap
from §12.18.2 is closed in source/execution by the blocked-send
fault modes (coordinator-attributed execution; architecture
source-verified the matrix, not the run).

**Version/tag gate (explicit, no silent re-pin):**

1. Upstream canonical commit lands the implementation **with**
   PROTOCOL.md/`vipc.h` contract revision documenting: buffered
   one-byte prefetch semantics, expanded reachable terminal set
   from wait timeouts, framed-timeout always-poison rule, and
   accept-reset failure precedence.
2. Upstream assigns the version (architecture does not assign
   it): layouts/exports/wire unchanged, but timeout reachability
   semantics expand — upstream's own versioning policy decides
   patch vs minor; the decision is recorded in the canonical
   changelog, not inferred here.
3. Only then: Task Stage B re-pin (exact SHA freeze, manifest +
   lockfile, one-`links=vectoripc` proof), fixture reruns on the
   new pin, and B6 same-harness A/B before any adoption judgment.

Until step 1 lands, the POC remains research-only: vendor pin,
defaults, and release posture unchanged, NOT CERTIFIED.

### 12.20 Wave 8 candidate review — header/D24/changelog/version (adjudicated)

Candidate inspected read-only in detached worktree
`vector-ipc-readiness-poc` (HEAD still `daf0d4f…`; all candidate
changes are uncommitted working-tree modifications plus untracked
docs/tests). Native SHA re-verified this session:
`0ED3FB02…D49727` (BF5/A47B superseded); Task vendor
`D387773A…DEF1EE` unchanged. No candidate, vendor, or production
files were edited by architecture; no release/tag/push performed.

**Public header: doc-only, ABI-stable.** The `vipc.h` diff bumps
version macros `0.1.3 → 0.1.4` and rewrites wait/accept/destroy
comments only: logical non-destructiveness with private one-byte
prefetch drained exactly once, zero-timeout no-start, deadline
followed by bounded settle plus OS scheduling, framed expiry
closes the channel with no replay, terminal failures (peer
closure/access denial/I/O/stuck cancel) are not timeouts. No
exported symbol, enum value, struct layout, wire format, or
endpoint/DACL semantics change (diff inspected). The header text
is consistent with the §12.18 typed matrix and §12.18.2 framed
classification, including the caveat that `VIPC_OK` means a
receive can begin, not that a full frame is available.

**D24 + changelog + package versions: coherent, candidate-only.**
DECISIONS.md D24 supersedes D23 polling *for this candidate only*,
states the deadline/settle semantics and the version rationale
(bug fix + internal implementation change, existing statuses,
ABI 1, wire VIPC/1.0, same-minor package compat), and itself
limits the decision to candidate-only status pending canonical
promotion and independent acceptance. CHANGELOG `[0.1.4] -
Unreleased candidate` mirrors that scope (no published-version or
vendor-authorization claim). `package.json` and CMake
`project(VERSION 0.1.4)` agree; CMake `SameMinorVersion` package
compat is unchanged, so 0.1.4 satisfies 0.1.x consumers — but
compatibility of the *contract expansion* (terminal statuses now
reachable from wait timeouts) still requires upstream's explicit
version decision at promotion time; architecture assigns no
version number and ratifies no tag. CMake diff beyond the version
is test/bench registration only (cancel-faults TU with local
shims, opt-in slice bench) — no install/export surface change.

**Deadline semantics incl. 306.457 ms worst slice.** The header
wording ("settle plus OS scheduling", no numeric cap) is the
correct frozen posture and is endorsed over any hard 275 ms
claim: coordinator 300 s cadence data recorded a worst observed
slice wait of 306.457 ms on a 250 ms nominal slice — beyond
250 + 25 settle + one 15.625 ms tick (~290.6 ms), i.e. scheduling
variance is real and must not be budgeted as a hard bound.
Against normative H6 this breaches nothing: listener-gone ≤300 ms
is an accept-loop property (accept poll unchanged; revoked-max
measured ~260 ms in §12.18 geometry), idle deadlines are
elapsed-based between slices, and the busy bound is the
single-Instant operation deadline where slice overshoot consumes
remaining budget (§12.19). What the 306.457 ms observation *does*
establish is that wait-return latency is nominal+settle+scheduling
with an open tail under load — B4 measured-under-load evidence
must not quote 275 ms as a cap.

**Disposition:** candidate is approved to proceed to upstream
canonical promotion review as a versioned change (commit + docs +
tag decision by upstream owners, then Stage B re-pin per §12.16).
Nothing here re-pins Task vendor, changes defaults, or certifies
release. Outstanding before any Task adoption consideration:
canonical commit/tag with frozen SHA, upstream CTest/package
smoke on that exact source, Task fixture reruns on the new pin,
and B6 parity (§12.18 gates unchanged). Evidence this session:
git diffs/status/hashes and header/decision/changelog reads only;
no builds rerun by architecture; task running per swarm status is
claimed as execution of this review only, with no release claim.

### 12.21 Streaming telemetry prototype — contract review (prototype only)

Streaming admitted-task deliverable (`streaming/telemetry-contract-v1`):
`task/src-tauri/src/vectoripc_telemetry.rs` (1227 lines), unwired
(architecture grep: zero `vectoripc_telemetry` references in
`lib.rs`), std-only pure state. Reviewed read-only; no streaming
files edited by architecture.

**Ratified as prototype mechanics only:**

- One pending slot per subscriber with publisher-never-blocks
  semantics; dropped generations explicitly counted (conservation
  tested); epoch change and cursor-ahead require explicit
  `acknowledge_resync` (never silent); source-tag transition sets
  `requires_full`; oversized generations skipped per-subscriber
  only and reported once; zero-subscriber publish does sequence
  check + pointer swap with no notification work; sequence 0
  (Monitor not-ready sentinel) and duplicate/regressing sequences
  rejected. Missing timestamps stay unknown (never invented as
  zero); stamp mapping from Monitor snapshot fields is verbatim
  scalar provenance, with `estimated_bytes` a publisher-supplied
  saturating compare-only integer.
- No endpoint, app operation, token/auth, transport, thread,
  poller, or collector exists in the module (grep-verified: no
  op/endpoint/token/VIPC surface beyond documentation), and no
  second sampler is introduced — the only sanctioned publish
  point is the existing single Monitor publication offered by
  integration at wiring time, with subscriber lifecycle bound to
  channel+generation and `hub.close()` on disable (shared record
  wiring steps 1–5 endorsed as the integration contract).

**Boundaries (nothing here freezes production semantics):**
`DEFAULT_MAX_SUBSCRIBERS=64` and all byte/drop budgets are
prototype-local fixture parameters, **not** production freezes
(D8/§12.6 stands: no ops assigned beyond `0x106`, no wire kind
chosen). Epoch publisher-session mapping, production size
accounting, and any wire op/kind remain architecture-undecided
requiring a separate admitted decision. Production waits must use
adapter readiness slices (§5), not this module's condvar
`wait_for_update` primitive directly (known ~15 ms Windows
condvar overshoot on 1 ms waits, per lane benches) — poll the hub
after readiness, never block a channel worker on condvar waits.

**Evidence:** architecture independently reran the standalone
suite (`rustc --test --edition 2021`, temp output):
**17 passed / 0 failed, exit 0**. The lane's `-D warnings` lib
compile and rustfmt claims are attributed, not rerun here. No
production wiring, default change, or release implication follows;
live/latest-vs-historical delivery semantics remain undecided
exactly as §12.13 recorded.

### 12.22 Wave 7/8 delta review — stale-handle revalidation + slicing obligation

Security-review Wave 7 addendum (`security-review-wave6.md` §9,
shared `security-review/wave7-listener-send-delta`) source-audited
current POC `0ED3FB02…` (now committed locally as `ed040a3`
"Prepare 0.1.4 event-driven Windows readiness candidate" in the
detached worktree; architecture re-verified HEAD and win_pipe SHA
this session — byte-identical to the Wave 7 reviewed source;
Task vendor `D387773A…` unchanged). Security's review is
source-only (300 s idle measurement in progress; zero-byte cases
then uncompiled) and this section concurs or dispositions each
finding; no coordinator files edited by architecture.

**W11-1 (LOW-MEDIUM) — accepted, pre-promotion fix required.**
Verified in current source: `wait_overlapped_first_byte` captures
`pipe` at loop iteration and calls
`GetOverlappedResult(pipe, …)` on the captured handle after wake
(`:1285`) and after cancel-settle wake (`:1328`), with no
revalidation. A concurrent writer-thread poison can close that
handle (`abort_channel_pipe`, `:150-165` region) in between; the
descriptor number may then be reused, so the result call can
classify against the wrong kernel object. Memory safety is not
implicated (channel-owned OVERLAPPED/destination + quarantine),
but terminal classification can degrade. **Required fix before any
upstream promotion:** after every wake (initial signal and settle
signal), reload `channel->pipe` and revalidate
`current == captured && !poisoned` *before* any
`GetOverlappedResult` on the captured handle — the framed legs'
fresh-reload pattern (`finish_pending_io` uses `channel->pipe`
directly) is the model. On revalidation failure: do not touch the
overlapped result, leave `read_pending` ownership to the existing
quarantine path, and return a terminal classification from the
poison state (never a reusable `TIMEOUT`). Add a fault-injection
case that poisons/closes between wake and result retrieval.

**W11-2 (LOW/design) — slicing obligation adopted.** There is no
cross-thread wake-on-shutdown for a long wait: a caller blocked in
one long `wait_readable` cannot be promptly cancelled from another
thread. The upstream contract text must state this explicitly —
callers needing bounded shutdown latency must slice their waits
(Task's 250 ms slices fit H6 §5/§12.9 recheck bounds; a single
60 s wait does not). This is a documentation/contract condition
for promotion, not a Task adapter change: the adapter already
conforms by construction.

**Concurred without change:** accept-path precedence
(reset-failure > cancel `IO/PHASE_CANCEL` > settled map ACCEPT >
genuine `ABORTED` reusable `TIMEOUT`), edge-connected discard on
reset, unsettled-cancel quarantine, framed-send source modes, and
the research-only verdict. Execution evidence for the zero-byte
cases remains coordinator-attributed (§12.18.3); security's
source-only stance this wave is recorded, not upgraded. Status
unchanged: isolated experiment only (now at a local candidate
commit, still not upstream main, not vendored, not tagged), no
Task vendor/default/release change, NOT CERTIFIED. Canonical
commit/version/tag decision remains upstream's (§12.16 gate
sequence), now additionally conditioned on the W11-1 revalidation
fix landing in that commit.

#### 12.22.1 SRW gate audit — design concurred, presence in candidate disputed

Security-review Wave 12 SRW audit (`security-review-wave6.md` §9+
Wave 12 delta, shared `security-review/wave12-srw-audit`) reviewed
a POC state hash-verified as `05007D5B…9A76` (1813 lines) with
shared-lease guarded wrappers and only one residual (W12-1,
unguarded listen-pipe syscalls, safe under single-acceptor +
destroy-not-race). Architecture re-verification this session
**does not reproduce that state**: the POC worktree is clean at
candidate commit `ed040a3` ("Prepare 0.1.4 event-driven Windows
readiness candidate"), `vipc_win_pipe.c` is 1644 lines hashing
`0ED3FB02…D49727` (the Wave 7 hash), and grep finds **zero**
lease/guard symbols in the file. Either security reviewed an
uncommitted working state later amended/reverted into `ed040a3`
without the SRW additions, or its hash covered a different file
set — coordinator clarification is required; architecture does
not guess which.

Disposition:

- *Design accepted in principle:* shared lease per single syscall,
  exclusive close/abort, expected-handle+poison revalidation at
  acquire, never held across waits, poison-after-success
  fail-closed — this is the right shape for the W11-1 stale-handle
  class and the Coordinator lane may land it into the candidate.
- *Implementation presence NOT verified:* until the SRW gate
  appears in the frozen candidate commit (hash + line evidence),
  §12.22's W11-1 revalidation requirement remains the governing
  obligation on the wait paths, and no SRW-based closure is
  claimed for B4. Security's W12-1 residual is adopted verbatim:
  listen-pipe syscalls (`ConnectNamedPipe:937`, accept
  `CancelIoEx:861`, closes `:863/:889/:1028` in current numbering)
  remain unguarded — safe under the single-acceptor +
  destroy-not-race contract, with stale-handle classification race
  possible only under contract-violating concurrent destroy
  (quarantine prevents UAF). Promotion condition: either
  expected-handle revalidation on accept wake paths or explicit
  upstream documentation that destroy-not-race is load-bearing
  for the listen handle.
- *Hash discipline (reaffirmed):* BF5E7D79 → A47B7BF1 → 0ED3FB02
  → (security) 05007D5B… → committed ed040a3/0ED3FB02. Vendor pin
  `D387773A…` unchanged throughout (re-verified). Only the
  eventual upstream commit's frozen SHA can be ratified; every
  interim worktree hash is evidence about that moment only.

Status otherwise unchanged: channel-gate design sound for
research, no vendor adoption/release, NOT CERTIFIED, B1/B3/B4/
B6/B8 open. No coordinator files edited by architecture.

#### 12.22.2 SRW scope correction (two distinct POC states)

Security-review's Wave 12 scope correction
(`security-review-wave12.md` amended, shared
`security-review/wave12-scope-correction`) confirms architecture's
§12.22.1 re-verification and resolves the discrepancy as two
distinct states, which this record now governs explicitly:

- **Committed candidate (governing for any promotion review):**
  `vector-ipc-readiness-poc` clean at `ed040a3`, `win_pipe.c`
  `0ED3FB02…` / 1644 lines, **no SRW gate** (grep 0, re-verified
  by both security and architecture). Wave 12 SRW findings claim
  **no closure** for this state; §12.22's W11-1 post-wake handle
  revalidation remains the governing obligation until SRW (or an
  equivalent revalidation) lands in a new frozen candidate hash
  and is re-reviewed.
- **Uncommitted handle-safe state (design-review only):**
  `W:/Dev/vectoripc-w11-handle-safe` at the same HEAD with
  uncommitted modifications (`win_pipe.c` `05007D5B…` / 1813
  lines, fault-test updates, hardening doc). Security's Wave 12
  audit (shared lease per syscall, exclusive close/abort,
  expected-handle+poison revalidation at acquire, never held
  across waits; W12-1 listen-pipe residual) applies **only** to
  this state as a design/source review — SRW gate sound for
  research, execution evidence unchanged from §12.18.3.

Coordinator clarification still needed on intent — commit the SRW
state as a new candidate vs revert it — but either way the gate
sequence is unchanged: whichever state becomes the candidate must
be frozen at an exact SHA/commit, then independently re-reviewed
(security + architecture + acceptance) before any closure claim.
No hash from either worktree is ratified here; Task vendor
`D387773A…` remains untouched, defaults unchanged, NOT CERTIFIED.

### 12.23 Wave 12 — canonical commit/version promotion criteria (B1 matrix)

SRW hardening reviewed read-only in
`W:/Dev/vectoripc-w11-handle-safe` (HEAD `ed040a3`, uncommitted
`win_pipe.c` `05007D5B…` + fault tests; architecture hash/grep
verified this session: `SRWLOCK pipe_lifetime_lock`, shared lease
acquired only around single syscalls in guarded wrappers
`guarded_get_overlapped_result`/`guarded_cancel_io`/
`guarded_io_start` (`:621-682`), exclusive close/abort
(`:171-191`), expected-handle + poison revalidation at acquire
(`:138-151`), Peek guarded (`:1566-1576`), init before publish
(`:543` region), never held across waits). This satisfies the
§12.22 W11-1 obligation *in that worktree state*; committed
candidate `ed040a3`/`0ED3FB02` still lacks it (§12.22.2). No
coordinator/SRW files edited by architecture.

**Promotion gate matrix — all rows required before any Task
re-pin or release/default judgment:**

| Gate | Criterion (exact) | Current status |
|---|---|---|
| G1 Canonical commit | Event-readiness + SRW changes land as a commit on upstream main (not detached/uncommitted worktrees); exact SHA frozen | **Not met** — POC detached `ed040a3` + uncommitted SRW diff |
| G2 Version/tag | Upstream assigns version + tag; CHANGELOG final (not "unreleased candidate"); rationale addresses reachability expansion (patch-vs-minor is upstream's call; architecture assigns no number) | **Not met** — local 0.1.4 stamps only |
| G3 ABI freeze | Exported symbols, enum values, layouts (`vipc_message` 24 B / `vipc_error` 12 B), wire VIPC/1.0, endpoint/DACL unchanged vs v0.1.3 | Met in candidate diffs inspected (header doc/version-only; SRW state touches only `win_pipe.c` + tests) — must re-verify on tagged SHA |
| G4 Terminal contract | PROTOCOL.md + `vipc.h` publish the expanded matrix: readiness (buffered byte, reusable TIMEOUT only on ABORTED/race-won byte), framed (always-poison on deadline), accept (reset-failure precedence), incl. `CANCEL_STUCK`/`IO/CANCEL` reachability from waits | Draft only (contract draft doc); not in canonical PROTOCOL/header text of any tag yet |
| G5 Native evidence on exact SHA | Full `npm test` (CTest + installed C/C++ consumers), cadence/idle envelopes, and injected cancel suites rerun on the tagged SHA — not a moving worktree (306.457 ms worst-slice and all Wave 7 numbers are pre-tag measurements) | Attributed on POC states only (§12.18–§12.19) |
| G6 Handle lifetime | SRW lease protocol as inspected (or equivalent) **in the tagged source**, plus W12-1 disposition: accept-wake expected-handle revalidation **or** explicit load-bearing destroy-not-race documentation for `listen_pipe` | SRW verified in uncommitted state only; listen_pipe residual open as recorded |
| G7 Task Stage B re-pin | Vendor copy of exact tagged SHA, manifest hashes re-verified, exactly one `links=vectoripc` per consumer graph, feature-off excludes sys (cargo-tree proof), lockfiles updated atomically | Not started for any post-0.1.3 source; current pin `D387773A…` stands |
| G8 Task reruns + parity | Fixture suite + feature on/off checks on new pin; B6 same-dispatcher parity before any adoption judgment (§12.18 bounds unchanged) | Owed at re-pin time |

**Deadline semantics (frozen wording for any promoted contract):**
a finite wait's nominal timeout bounds the readiness event, not
return time; expiry may add up to the 25 ms cancel settle plus OS
scheduling. The observed 306.457 ms worst 250 ms slice (§12.20) is
the standing proof that no hard numeric return cap below that
observed tail may be quoted. Task H6 accounting (elapsed-based
idle/pending deadlines, single-Instant operation budget) absorbs
this overshoot by construction (§12.19); generic upstream callers
looping on `TIMEOUT` must be told a settle-failed timeout is
terminal, never reusable.

**Disposition:** B1 semantic contract is ratified *as criteria*
only. No canonical version/tag is assigned, no vendor re-pin is
authorized, and no default/release change follows from this
section. Isolated opt-in continues under the v0.1.3 pin; NOT
CERTIFIED stands.
