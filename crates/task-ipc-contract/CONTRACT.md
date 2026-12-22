# task-ipc-contract — design decision and contract summary

Status: **realized against the frozen architecture record**
(`task/docs/coordination/vectoripc/architecture.md`, pending coordinator
ratification). This crate is step 2 of the architecture integration
order (sys crate → domain-contract → adapters → integration wiring →
parity/measured adoption).

## What this crate is (and is not)

- **Is:** the v1 JSON application-message envelope (`WireRequest` /
  `WireResponse` / `WireError`), frozen operation IDs, endpoint
  constants, small pure validators, and golden semantic fixtures
  (`fixtures/requests.json`, `fixtures/responses.json`) with tests.
- **Is not:** a typed copy of the business payloads, a transport, or an
  auth implementation. `params`/`data` stay `serde_json::Value` (opaque
  to VectorIPC and to this crate). Server payload types live in
  `agent_api`; client param types live in `agent-mcp`. A third typed
  copy here would drift — responses embed monitor types
  (`ProcessRow`, `RecorderHealth`, …) that this crate must not own.

## Normative rules implemented or pinned

- **Version axes distinct:** product payload `version == 1`,
  wire `VIPC/1.0` (receiver: `minor <= supported`, 0 today), C ABI `1`.
  No in-band negotiation handshake in v1.
- **Request:** `{version,token,method,params}` with
  `deny_unknown_fields`; `params` defaults to `null` when absent.
  Per-request token in every request — **no hello op**. Server checks
  version first, then constant-time token compare, before dispatch;
  auth failures are not activity-logged. This crate replicates
  **neither** generation **nor** comparison: only the client-side
  64-hex shape check (`has_token_shape`) and a redacted `Debug`.
- **Response:** `{ok,data?,error?}`; `data` absent on error, `error`
  absent on success. No client-side `deny_unknown_fields` in v1:
  unknown fields inside `data` pass through opaquely.
- **Caps:** request ≤ 12,288 B, response 1..131,072 B (product caps,
  far below the 16 MiB wire ceiling). Buffers are sized to product
  caps, never to a header-advertised `payload_size`. Fixtures assert
  semantic shape after parse — **no byte-format mandate** (key order /
  whitespace free); only caps are normative.
- **Methods/ops:** `status` 0x100, `findProcesses` 0x101,
  `inspectProcess` 0x102, `recentHistory` 0x103, `openView` 0x104,
  `focusProcess` 0x105, `uiStatus` 0x106. Process management and inspection
  extend the registry at 0x110–0x116; hardware, port, service and startup
  diagnostics extend it at 0x120–0x123. See the registry in src/lib.rs.
  Existing IDs are unchanged. `>= 0x100` is convention
  only — the transport enforces neither op range nor kind/op combos;
  the server adapter must app-enforce `kind == REQUEST` +
  `op >= 0x100` (unknown `op >= 0x100` ⇒ `UNKNOWN_METHOD`).
- **Identity:** `creationTicks` is an exact decimal **string**
  end-to-end (1..20 ASCII digits; FILETIME values exceed 2^53 — the
  JSON number form must fail). `requestId` is a JS-safe u64
  (≤ 2^53−1, 48-bit session seed). Pagination cursors are opaque,
  native-sequence-bound strings (`v1:{sequence}:{offset}:{sig16}`);
  `STALE_CURSOR` (retryable) vs `BAD_CURSOR` (non-retryable) is
  server-owned. Historical leaders carry `historicalOnly: true` and
  are not live action targets; `recentHistory` exposes no recorder
  epoch (asymmetry preserved).
- **UI pending/ack:** `openView`/`focusProcess` success is *delivery*
  (`state:"pending"`, `confirmed:false`), not confirmation; confirm
  via `uiStatus`. Idle vs active `uiStatus` shapes are asymmetric
  (idle has no `ackProbe`/`focusPid`/`lastError` keys) — pinned by
  fixtures.
- **Errors:** `{code,message,retryable}` only. Transport failures are
  a separate domain and are never synthesized into this shape by
  adapters (client-local MCP codes such as `TASK_UNAVAILABLE` /
  `TIMEOUT` / `BAD_RESPONSE` belong to the client crate).
  `INVALID_FRAME` (product-cap oversize) is non-retryable.
- **`FLAG_ERROR` equivalence (frozen):** `FLAG_ERROR` set ⇔
  `ok:false`, enforced both directions by both peers; disagreement
  (including empty/unparseable payload under either flag) ⇒ protocol
  error + close, no delivery. Parse failure poisons in both flag
  states. Header-conformance failures (`op<0x100`, `corr==0`,
  `kind!=REQUEST`) ⇒ close, no dispatch, no response. Transport
  failures emit no fabricated FLAG_ERROR frame.
- **Oversize dispositions (frozen):** request oversize ⇒ drain +
  `INVALID_FRAME`+`FLAG_ERROR` (corr parsed) then close-at-first;
  client delivers it, then locally abandons the channel (named
  exception — never rely on server-close propagation). Response
  oversize ⇒ never emit >131,072, close + telemetry. Client
  `BUFFER_TOO_SMALL` on receive ⇒ protocol error + close
  (client-local class error, not a server app error).
- **Correlation:** client-generated nonzero monotonic u64,
  one-in-flight in v1; RESPONSE kind+correlation echo validated
  first; mismatch ⇒ protocol error + close + no resend. Receive
  `TIMEOUT` poisons the channel. Correlation is never auth and never
  the UI navigation request-id.
- **Env/endpoint:** `TASK_MCP_TRANSPORT=legacy|vectoripc` (unset ⇒
  legacy), `TASK_MCP_VIPC_ENDPOINT` required in VectorIPC mode,
  allowlist exactly `task.snapshot` (+ grammar), native-owned at
  startup only, no silent fallback. `TASK_MCP_PIPE` is legacy-only.
  The endpoint is a per-session singleton; the token is never
  embedded in it and never logged (fixtures use a fake all-zero token).
- **Lifecycle numbers (H5/H6 normative final)** are adapter-layer
  obligations, not JSON semantics; see
  `architecture.md` §5 (max 4 channels/no-accept/zero-queue, pending
  3000 ms, engaged idle 30000 ms, assembly 3000 ms, flood
  ≥5 `NOT_AUTHORIZED`/60 s ⇒ silent close on 5th, accept 250 ms /
  operation 3000 ms / client 6000 ms, generation recheck before
  dispatch and before UI emit).

## Tests

`cargo test` in this crate covers: all seven golden requests, the
status `null|{}|missing` matrix, `creationTicks` string-vs-number and
>2^53 identity, findProcesses null==missing, request
`deny_unknown_fields`, redacted `Debug`, response envelope invariants,
`uiStatus` idle/active asymmetry, error code/retryability table
(including `INVALID_FRAME`), opaque seq-bound cursor shape, pending≠
confirmed, JS-safe `requestId`, and the frozen op table. FLAG_ERROR /
oversize / correlation channel dispositions are adapter-layer tests
(server/client crates), not JSON fixtures.
