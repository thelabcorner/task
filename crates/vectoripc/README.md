# vectoripc — safe Rust SDK for VectorIPC

Safe, idiomatic Rust wrapper over the VectorIPC C ABI v1
(`VIPC/1.0`, native v0.1.3) via the `vectoripc-sys` crate in
`vectoripc-sys/` (vendored, digest-pinned canonical C sources;
compiled with `cc` at build time — no network, no CMake, no
ExternalObject).

## Design invariants

- **No second wire format.** Header encode/decode delegate to
  `vipc_protocol_encode`/`vipc_protocol_decode`; payloads are opaque.
- **One reader, one writer.** `Channel::split()` yields exactly one
  `Reader` and one `Writer`; `wait_readable` and `receive` share the
  reader slot and are `&mut`-exclusive. Destruction is RAII-only and
  cannot race an in-flight operation.
- **Finite everything.** All timeouts are checked `Duration`s
  (ceil-ms, `<= 24h`); zero means poll-once. `Deadline` budgets an
  end-to-end exchange across operations.
- **Bounded, caller-owned buffers.** `receive` borrows your reusable
  buffer and never allocates from an untrusted header. Undersized
  buffers yield `Error::BufferTooSmall` — the frame was drained by
  the native layer and cannot be re-received, but the channel stays
  synchronized.
- **Timeout semantics differ by operation** (native truth):
  `wait_readable` timeout = non-destructive, channel usable;
  framed `receive` timeout / send failure / decode failure =
  channel poisoned (`is_open() == false`), drop and reconnect.
- **Transport errors != application errors.** Native failures carry
  `(status, phase, platform_code)` in `Error::Transport`;
  application errors are payloads flagged `Message::error_response`.

## Security model

Windows: current-user-only DACL, `PIPE_REJECT_REMOTE_CLIENTS`,
client `SECURITY_IDENTIFICATION`, per-session pipe names
`\\.\pipe\VectorIPC.{sessionId}.{endpoint}`. This proves same-user,
same-session only — no peer SID/image authentication, no transport
token. `Endpoint` values are public names (ASCII `[A-Za-z0-9._-]`,
1..=80), never paths, never secrets. `peer_pid()` /
`peer_session_id()` are telemetry only. Products needing stronger
authentication run their own payload handshake above this SDK.

## Quick start

```rust
use std::time::Duration;
use vectoripc::{Channel, Endpoint, Message, Server};

let endpoint = Endpoint::new("task.snapshot")?; // product name, not a path
let mut server = Server::bind(&endpoint)?;
let mut client = Channel::connect(&endpoint, Duration::from_secs(5))?;

client.send(&Message::request(0x100, 1)?, b"ping", Duration::from_secs(5))?;
let mut accepted = server.accept(Duration::from_secs(5))?;
let mut buf = [0u8; 64];
let (header, payload) = accepted.receive(&mut buf, Duration::from_secs(5))?;
assert_eq!(payload, b"ping");
accepted.send(
    &Message::response(0x100, header.correlation_id())?,
    b"pong",
    Duration::from_secs(5),
)?;
# Ok::<(), vectoripc::Error>(())
```

The SDK is synchronous: run accept/receive loops on bounded worker
threads you own (never block an async executor or UI thread).
Correlation IDs and operation IDs (`>= 0x100` application) are
owned by the product; the SDK transports them verbatim.

## Building and testing

Edition 2021, MSRV 1.77. Requires a C compiler for `vectoripc-sys`
(`cc` crate). Windows uses the native pipe transport; other
platforms link the upstream POSIX stub (operations report
`Unsupported`).

```sh
cargo test            # ABI/header guards + real-pipe integration tests
cargo run --example ping_pong
cargo clippy --all-targets
```

## Task-local vendoring (Stage B)

This copy lives in the Task repository so shipping builds need no
sibling checkout of the upstream `vector-ipc` repo. Provenance:

- Sources (`src/`, `tests/`, `examples/`) are a **verbatim copy** of
  the verified safe SDK in upstream `vector-ipc/rust/` (package
  `vectoripc` 0.1.3; upstream evidence: `cargo test --locked
  --offline` 8 ABI/header + 9 real-pipe + 2 compile-fail doctests
  passing, clippy `-D warnings` clean). No protocol logic was
  rewritten for this copy.
- The only intentional difference is `Cargo.toml`: the sys
  dependency is the single canonical Task-local crate
  `../vectoripc-sys` (Stage B vendored native sources, pinned to
  upstream tag `v0.1.3` commit
  `13696f3e2d6965961db924ffab5f690ec628a3d7`, digest-verified by its
  `build.rs`). Both sys crates declare `links = "vectoripc"`, so
  Task manifests must reference **only** the Task-local sys crate —
  never a sibling path into `vector-ipc/rust/vectoripc-sys` — or
  resolution/linkage breaks. Exactly one native `vectoripc` link
  target exists in any conforming Task consumer graph.
- Refresh rule: re-copy `src/`+`tests/`+`examples/` from a verified
  upstream tree and re-run this crate's tests; never edit the
  vendored copy independently of upstream (and never edit the
  upstream crate from a Task-local change). Native-source changes
  flow only through the sys crate's digest-pinned vendor refresh.

Consumers depend on this crate by path, e.g.
`vectoripc = { path = "../crates/vectoripc" }` from `task/agent-mcp`
or `vectoripc = { path = "../../crates/vectoripc" }` from
`task/src-tauri`, feature-gated default-off by the integrator.
