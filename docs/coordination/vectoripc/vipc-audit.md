# VectorIPC Canonical Implementation & ABI Audit (vipc-audit)

**Role:** `vipc-audit` — audit canonical VectorIPC implementation and ABI.
**Exclusive write path:** `task/docs/coordination/vectoripc/vipc-audit.md` (this file).
**Date:** 2026-12-13. **Canonical source tree:** `/webstormprojects/vector-ipc`
(`C:\Users\slooshied\WebstormProjects\vector-ipc`), read-only; no upstream mutation.
**Task tree:** `/webstormprojects/task`, read-only except this file.

Baseline (agreed by all lanes, restated so this audit is not misread):
Task does **not** use VectorIPC today (task-audit: 0 matches in `src-tauri` /
`agent-mcp`; independently re-checked `src-tauri` here: no `vectoripc|VectorIPC|vipc_`
matches). The synthetic canonical ping baseline is separate evidence, not Task
adoption. No application operation IDs are frozen by this document; op/endpoint
freeze is the coordinator/architecture gate, with canonical facts supplied below.

---

## 1. Source identity, versions, build inputs

### 1.1 Commit and tree state

| Item | Value |
|---|---|
| HEAD | `daf0d4f955b30fa6786181642caa036e3dc81b7d` (`Merge remote-tracking branch 'origin/main'`) |
| `git describe --tags` | `v0.1.3-3-gdaf0d4f` (HEAD is 3 commits past the v0.1.3 release merge `13696f3`) |
| Core sources vs HEAD | Clean (only `CMakeLists.txt` modified in working tree at audit end: a concurrent test-target addition `vectoripc_transport_faults`, +11/−1 lines, not mine; plus untracked `rust/vectoripc-sys/**`, `tests/transport_faults.c`, `prototypes/engine-lifecycle/**` from peer lanes) |
| License | MIT (`LICENSE`, `package.json:6`) |

Audited-file SHA-256 (working tree at audit time; reproducible against this commit):

| File | SHA-256 |
|---|---|
| `include/vectoripc/vipc.h` | `4671A0F1153080ED9EB132208F8470C49BDBF64A95A7314EB6B405AAA1A0B046` |
| `include/vectoripc/vipc_protocol.h` | `6830DD55D32EC6F458317286BCCF81FB150088C2D06C28A06756CFD248E8AE04` |
| `include/vectoripc/vipc.hpp` | `7647B48E702B7CB0DD52548887F2963E7D353E437D12454C9C9CBC071E9E0582` |
| `src/core/vipc_protocol.c` | `3760865A5BE6D271ACA2933D7F78432F9EA01A7B4F0950446D9D12EEBF1A98E0` |
| `src/core/vipc_status.c` | `7EE81717B8A000E7380A876D06D5E936D44ED1E00CAE7A9AB7FCF8170EEDDC72` |
| `src/platform/win/vipc_win_pipe.c` | `D387773A6FF510A866D5D4C3C1C768DE4E7B19B359C67A8D161664AEB4DEF1EE` |
| `src/platform/posix/vipc_posix_unimplemented.c` | `06AD8FAB7AEC8C3C33FEEA75121823862E1D60DE64F386B5AF0A686209D5C45E` |
| `CMakeLists.txt` (working tree, incl. concurrent test target) | `EC9997CE1D25D4504C829169CE5F179FBB14EC73E3A17D1D0A728ACC630A9D25` |

Observation for sys-build: the vendored copies under
`rust/vectoripc-sys/vendor/**` (peer lane, untracked at audit end) hash-match
canonical `vipc.h` and `vipc_win_pipe.c` exactly. That is a point-in-time
observation, not a guarantee; sys-build must re-verify at its own gate.

### 1.2 Version surfaces (independent axes — do not conflate)

| Surface | Value | Anchor |
|---|---|---|
| Product version | `0.1.3` | `vipc.h:21-24`, `CMakeLists.txt:3`, `package.json:3` |
| C ABI version | `1` (`vipc_abi_version()==1`) | `vipc.h:26`, `vipc_status.c:3-5` |
| Wire protocol | `VIPC/1.0` (major 1, minor 0, header 32) | `vipc_protocol.h:11-15`, `docs/PROTOCOL.md:3` |
| ExternalObject adapter | `3` | `docs/releases/v0.1.3.md:52` (Adobe-only; irrelevant to Task) |
| ExtendScript wrapper | `5` | same |
| ESABI dependency | `v0.3.0` @ `3e99040c43cef573b477ad372b2a3a96c4d3a7d7` | `CMakeLists.txt:64-65` (only fetched if ExternalObject enabled) |

CMake package version compat is `SameMinorVersion` against the product version
(`CMakeLists.txt:372-376`) — a consumer pinned to 0.1.x is not promised 0.2.x.

### 1.3 Exact build inputs (Windows)

Static library target `vectoripc` (`VectorIPC::vectoripc` alias), the **only**
target a Task/Rust integration should build (`CMakeLists.txt:24-52`):

- Sources: `src/core/vipc_protocol.c`, `src/core/vipc_status.c`,
  `src/platform/win/vipc_win_pipe.c` (POSIX stub instead on non-Windows).
- Language: C11, extensions off (`:8-10`); C++17 only for the façade tests (`:17-22`).
- Link (PUBLIC): `advapi32` (`:42`). Rust `build.rs` MUST emit the equivalent
  (`cargo:rustc-link-lib=advapi32` on Windows).
- Defines (PRIVATE): `WIN32_LEAN_AND_MEAN`, `NOMINMAX`, `_WIN32_WINNT=0x0601` (`:43-47`).
  `_WIN32_WINNT=0x0601` (Win7) is the floor for `GetNamedPipeClientProcessId` etc.
- Flags: MSVC `/W4 /WX /sdl /guard:cf` (`:54-56`); other compilers
  `-Wall -Wextra -Wpedantic -Wshadow -Wconversion` (`:58-60`).

**ExternalObject trap:** `VIPC_BUILD_EXTERNALOBJECT` defaults **ON** on Windows
(`:14`, `:63`) and then `find_package(esabi …)` / FetchContent-clones ESABI from
GitHub (`:66-95`) — network access and an Adobe DLL nobody in the Task lane needs.
A reproducible/offline build MUST set `-DVIPC_BUILD_EXTERNALOBJECT=OFF`.
`VIPC_API` in `vipc.h:9-15` is empty unless `VIPC_BUILD_DLL`/`VIPC_USE_DLL` is
defined; the CMake target is STATIC-only, so static consumers (incl. Rust-sys)
need no import/export macros and no DLL.

Install/export (`:333-390`): static archive, the three headers, CMake config
under `VectorIPC::vectoripc`; ExternalObject DLL/JSX only if that target exists.

---

## 2. Wire protocol (`VIPC/1.0`)

Defined once in `include/vectoripc/vipc_protocol.h` + `docs/PROTOCOL.md`;
codec in `src/core/vipc_protocol.c`. Header is **not** the ABI struct (§3).

### 2.1 Envelope — fixed 32 bytes, all integers unsigned little-endian

| Offset | Size | Field | v1 rule |
|---:|---:|---|---|
| 0 | 4 | magic | ASCII `VIPC` |
| 4 | 2 | major | `1` |
| 6 | 2 | minor | `≤` receiver-supported minor (see §2.4) |
| 8 | 2 | headerSize | exactly `32` |
| 10 | 2 | kind | 1..5 (u16 on wire) |
| 12 | 4 | flags | only bit0 `ERROR` may be set |
| 16 | 4 | operation | product-defined |
| 20 | 8 | correlationId | product-defined u64 |
| 28 | 4 | payloadSize | bytes following header, no padding |

Payload follows immediately; payload bytes are **opaque** — no serializer in
core, no JSON/CBOR/ESON anywhere in the transport (`AGENTS.md` rule 5,
`PROTOCOL.md` §6).

### 2.2 Kinds, flags

Kinds (`vipc_protocol.h:25-31`): `REQUEST=1`, `RESPONSE=2`, `NOTIFY=3`,
`EVENT=4`, `CONTROL=5`. Kind 0 / >5 invalid on the wire.
Flags (`:33-37`): `NONE=0`, `ERROR=1<<0` (payload is a product/application
error, not a transport failure — transport vs application failures are separate
domains, `AGENTS.md` rule 8); `KNOWN_MASK = ERROR`. All other bits reserved and
**rejected**, never guessed.

### 2.3 Operations and correlation (conventions, NOT transport-enforced)

- `0x00000000..0x000000FF` reserved for VectorIPC control; `VIPC_APP_OPERATION_MIN
  = 0x100` (`vipc_protocol.h:17`, `PROTOCOL.md` §4). **The codec/transport do not
  enforce this range, any kind/operation combination, or assign any operation.**
  `vipc_protocol_validate` checks only kind range, flag mask, payload ceiling
  (`vipc_protocol.c:64-74`). A wrapper that wants "app ops ≥ 0x100" must enforce
  it itself.
- Correlation (`PROTOCOL.md` §5): REQUEST should be non-zero; RESPONSE must
  repeat the request's ID; NOTIFY/EVENT may be 0. The transport carries the
  value opaquely — no generation, no matching, no request table, no rejection
  of correlation 0 on a REQUEST. Multiplexing policy is entirely product-owned
  (architecture's "client-generated nonzero monotonic u64, one-in-flight v1,
  echo-mismatch ⇒ close" is a wrapper contract to implement above, §12).

### 2.4 Version compatibility and fail-closed decode

Decode order (`vipc_protocol.c:105-148`): exact magic → version → headerSize →
kind/flags/size validation. Version rule: `major == 1 AND minor <=
VIPC_WIRE_MINOR` where `VIPC_WIRE_MINOR` is **0 today** (`:127-130`). Correct
phrasing: *"minor ≤ receiver-supported"*, which with the current build means a
received minor of 1 is rejected; it is not a permanent "minor must be 0"
protocol invariant. Payload ceiling `VIPC_MAX_PAYLOAD_BYTES = 16 MiB`
(`vipc_protocol.h:16`) is checked at decode, **before any payload copy/allocation**
(`AGENTS.md` rule 7). Product/application version negotiation is a separate
payload-level handshake `PROTOCOL.md` §7 — the wire carries no product version.

### 2.5 Stream behavior, poisoning, drain

Byte-stream framing `[32B header][payload]…` even on named pipes (byte mode,
decision D3); readers must do exact-length reads, never assume one OS read = one
frame (`PROTOCOL.md` §8). Two hard rules products routinely get wrong:

1. **Malformed/oversized frames poison the channel.** Once a bad header, a
   mid-frame timeout, or any I/O failure occurs, the stream cannot be
   resynchronized (scanning for magic would let attacker bytes become framing);
   the channel is closed and must be discarded/reconnected by the product.
2. **Undersized receive buffer drains the frame.** If a *valid* payload exceeds
   `payload_capacity`, the transport drains it within the same deadline, returns
   `VIPC_ERR_BUFFER_TOO_SMALL`, sets `out_message->payload_size` = required size
   and `*out_payload_size = 0`. The frame is **consumed and cannot be re-read**;
   the next receive gets the next frame (verified live in §14).

---

## 3. C ABI (v1)

All public scalars are fixed-width `uint32_t` typedefs, never C enums in ABI
positions, precisely so layout does not depend on compiler enum representation
(`vipc_protocol.h:19-23,67-85`; decision D20).

### 3.1 Locked layouts

| Type | Size | Offsets (compile-time asserted in headers) |
|---|---:|---|
| `vipc_message` (API descriptor, **not** wire) | 24 B | `kind=0, flags=4, operation=8, payload_size=12 (u32 each), correlation_id=16 (u64)` |
| `vipc_error` | 12 B | `status=0, phase=4, platform_code=8` (all u32) |
| `vipc_message_kind`, `vipc_protocol_status`, `vipc_status`, `vipc_phase` | 4 B each | — |
| `vipc_server`, `vipc_channel` | opaque | heap-allocated by library; never sized by consumers |

The 24-byte `vipc_message` is field-mapped by the codec into the independent
32-byte LE wire envelope; locking the native ABI does not change wire bytes.

### 3.2 Status and phase domains

`vipc_status` (`vipc.h:32-55`): `OK=0, INVALID_ARGUMENT=1, INVALID_ENDPOINT=2,
OUT_OF_MEMORY=3, UNSUPPORTED=4, NOT_CONNECTED=5, BUSY=6, TIMEOUT=7,
CANCEL_STUCK=8, ACCESS_DENIED=9, ENDPOINT_NOT_FOUND=10, ENDPOINT_BUSY=11,
ENDPOINT_IN_USE=12, PEER_CLOSED=13, IO=14, PROTOCOL_MAGIC=15,
PROTOCOL_VERSION=16, PROTOCOL_INVALID=17, PAYLOAD_TOO_LARGE=18,
BUFFER_TOO_SMALL=19, INTERNAL=20`.

`vipc_phase` (`:57-71`): `NONE=0, ENDPOINT, SECURITY, LISTEN, ACCEPT, CONNECT,
WRITE_HEADER, WRITE_PAYLOAD, READ_HEADER, READ_PAYLOAD, CANCEL, WAIT_READABLE=11`.
`vipc_error{status, phase, platform_code}` is an optional out-param (NULL
tolerated everywhere; cleared at entry: `vipc_status.c:52-57`, and at the head
of every public entry point). `platform_code` is the Win32 error or 0 for
protocol/domain errors. `vipc_protocol_status` (codec-local, `:55-65` of the
protocol header) maps to transport statuses in `map_protocol_status`
(`vipc_win_pipe.c:89-107`: BAD_MAGIC→`PROTOCOL_MAGIC`, BAD_VERSION→
`PROTOCOL_VERSION`, PAYLOAD_TOO_LARGE→`PAYLOAD_TOO_LARGE`, BAD_ARGUMENT→
`INVALID_ARGUMENT`, everything else-kind/flags/header→`PROTOCOL_INVALID`).

### 3.3 Endpoint tokens (not paths)

`vipc_endpoint_is_valid` (`vipc_status.c:59-83`): non-empty, length ≤
`VIPC_ENDPOINT_MAX=80` (`vipc.h:27`), every char in `[A-Za-z0-9._-]`. That is
the whole grammar — `..`, `.`, `-x` are grammatically valid (verified live, §14);
the library imposes no namespacing, casing, or reserved-word policy. Windows
pipe name built in `build_pipe_name` (`vipc_win_pipe.c:248-292`):

```
\\.\pipe\VectorIPC.{sessionId}.{endpoint}
```

`sessionId` = decimal `ProcessIdToSessionId(GetCurrentProcessId())` of the
**caller** (both server and client build the name from their own session).
`vipc_client_connect` takes this token, never a path (`vipc.h:130-134`). The
library reads **no environment variables** and offers no name override — any
`TASK_MCP_TRANSPORT`/`TASK_MCP_VIPC_ENDPOINT` selection semantics are
wrapper-layer policy (architecture's corrected env decision is consistent with
this). Pipe-name capacity is compile-time checked: `19 + 10 + 1 + 80 + 1 ≤ 256`
(`vipc_win_pipe.c:5-16`).

### 3.4 Entry points (complete C surface)

`vipc_abi_version`, `vipc_status_name`, `vipc_phase_name`, `vipc_error_clear`,
`vipc_endpoint_is_valid`, `vipc_server_create`, `vipc_server_destroy`,
`vipc_server_accept`, `vipc_client_connect`, `vipc_channel_destroy`,
`vipc_channel_is_open`, `vipc_channel_peer_pid`,
`vipc_channel_peer_session_id`, `vipc_channel_wait_readable` (new in 0.1.3),
`vipc_channel_send`, `vipc_channel_receive`; codec: `vipc_protocol_validate/
encode/decode/status_name`. Signatures exactly as in `vipc.h:98-193` and
`vipc_protocol.h:87-97`; §13 restates them as FFI inputs for sys-build.

---

## 4. Windows platform implementation (`src/platform/win/vipc_win_pipe.c`, 1470 lines)

### 4.1 Server / listener

- `create_listen_pipe` (`:429-474`): `CreateNamedPipeW` with
  `PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED`, byte mode
  (`PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT`), **`PIPE_REJECT_REMOTE_CLIENTS`**,
  `PIPE_UNLIMITED_INSTANCES`, 64 KiB buffers (`VIPC_DEFAULT_PIPE_BUFFER_BYTES`,
  `vipc.h:28`), explicit `SECURITY_ATTRIBUTES`.
- First instance adds `FILE_FLAG_FIRST_PIPE_INSTANCE` (`:441`); `ERROR_ACCESS_DENIED`
  on that first instance maps to **`VIPC_ERR_ENDPOINT_IN_USE`** (`:455-461`) —
  this is what makes a per-session endpoint a singleton and surfaces collisions
  instead of silently queuing.
- Accepted instance is **never reused** as a listener: after each successful
  accept the server immediately creates the next instance (`:1034-1041`), so a
  persistent client does not block a second connect. Listener instances are
  also recreated after failed/transient accepts (decision D22, `:851-859` and
  the recovery branches in accept).
- **Security descriptor** (`build_current_user_security`, `:309-427`): DACL with
  **one** ACE — `AddAccessAllowedAce(…, GENERIC_ALL, currentUserSid)` from the
  server process's own token (`:398-402`), installed via
  `SetSecurityDescriptorDacl(…, TRUE, acl, FALSE)` (`:403-407`). There is **no
  SYSTEM ACE, no other-user ACE, no API to inject a custom SD** — adopting the
  canonical transport as-is necessarily drops any SYSTEM+DACL behavior a legacy
  pipe may have; re-adding SYSTEM requires an upstream change + re-review, never
  adapter-side widening (architecture decision (1) is consistent with source).
- `PIPE_UNLIMITED_INSTANCES` + immediate listener recreation means the OS can
  complete many connects kernel-side before the product accepts them — a
  connect-flood/backlog consideration the adapter must bound above the
  transport (security-review H5; §12).

### 4.2 Client

- `CreateFileW(pipeName, GENERIC_READ|GENERIC_WRITE, share=0, OPEN_EXISTING,
  FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION)`
  (`:1077-1086`). Precision matters: **SQOS is set by the client** and bounds
  the impersonation level the *server* side may obtain; the library's server
  never calls `ImpersonateNamedPipeClient` at all (no such call exists in the
  file). Legacy Task MCP clients without SQOS get no such guarantee — do not
  claim parity for the legacy lane.
- Connect retries within the single deadline on `ERROR_FILE_NOT_FOUND` /
  `ERROR_PIPE_BUSY` / `ERROR_SEM_TIMEOUT`, sleeping 2 ms (not-found) or
  `WaitNamedPipeW` ≤25 ms (busy) (`:1075-1126`). Terminal mapping is sticky:
  if busy was ever seen, expiry returns `ENDPOINT_BUSY`, else
  `ENDPOINT_NOT_FOUND` (`:1112-1117`). `ERROR_ACCESS_DENIED` fails immediately
  as `ACCESS_DENIED` — a same-name pipe owned by another user is not retried.

### 4.3 Channel construction and peer identity

`channel_from_pipe` (`:476-580`), called for both accepted and client channels:

- Creates manual-reset events + per-direction `OVERLAPPED` storage embedded in
  the channel object (`:22-36` struct: pipe handle, events, read/write
  overlapped, `read_busy/write_busy/read_pending/write_pending/poisoned` as
  `volatile LONG`, `server_side`, `peer_pid`, `peer_session_id`).
- Peer PID/session via `GetNamedPipeClientProcessId/SessionId` (server side) or
  `GetNamedPipeServerProcessId/SessionId` (client side) (`:530-540`).
- **Fail-closed:** failure to obtain local session, peer PID, or peer session
  fails channel creation (`:547-562`); peer session ≠ local session is rejected
  with `ACCESS_DENIED` (`:564-574`). Only then are `peer_pid`/`peer_session_id`
  stored (`:576-577`); getters return the snapshot, and `0` only for a NULL
  channel (`:1174-1180`).

Scope limits (often overstated): the PID is a **snapshot taken at channel
creation** — after peer exit the same numeric PID may be reused by an unrelated
process, and the stored value does not track that. There is **no** peer image
path, signer, integrity-level, or SID check beyond (a) the current-user-only
DACL at pipe creation and (b) same-session equality. `peer_pid` is therefore
telemetry/debug evidence only, never an authentication input (architecture
decision (6) is correct).

---

## 5. Threading & lifecycle contract (the part most likely to be misused)

Contract statements are in the header (`vipc.h:106-146`); enforcement is CAS
slots in the implementation. Summary:

| Resource | Concurrency rule | Enforcement |
|---|---|---|
| Server accept | **Single acceptor** only | `accept_busy` CAS in `vipc_server_accept` (`win:893`); second concurrent accept → `VIPC_ERR_BUSY` immediately |
| Channel reader side | **One** of `receive` / `wait_readable` at a time | shared `read_busy` CAS (`win:1204` wait, `:1386` receive) |
| Channel writer side | **One** `send` at a time | `write_busy` CAS (`win:1316`) |
| Reader + writer | May run **concurrently** (full duplex) | independent slots/OVERLAPPED |
| Same-direction duplicates | Above-transport serialization is the caller's job; transport returns `BUSY` | immediate, non-blocking, **does not poison** |

Lifecycle rules that are contractual, not advisory:

1. `vipc_server_destroy` must not race an in-flight `vipc_server_accept`;
   `vipc_channel_destroy` must not race in-flight send/receive/wait. Shutdown =
   signal product stop → let the finite-timeout call return → join the worker →
   destroy. Destruction is **not** cross-thread cancellation (decision D21).
2. The misuse path is leak-safe but still a bug: destroy with busy/unsettled I/O
   quarantines the object (leaks the tiny channel/server allocation) rather
   than freeing `OVERLAPPED` storage the kernel may still touch
   (`win:816-849`, `:1133-1157`). A Rust wrapper must treat "destroy raced" as a
   programming error (join-first discipline), not a supported shutdown mode.
   Note `vipc_server_destroy` sets `poisoned` and closes the listen handle
   *before* checking `accept_busy` (`:823-844`) — another reason racing it is
   outside the contract even though it cannot UAF.
3. Graceful vs abortive close (decision D7): normal destroy uses plain
   `CloseHandle` (no `DisconnectNamedPipe`) so already-buffered peer-bound
   bytes remain drainable by the client (`win:130-156`). Poison/abort paths
   `DisconnectNamedPipe` (server side) + close. Products must not expect
   `DisconnectNamedPipe` semantics from a graceful destroy.
4. `vipc_channel_is_open` is the truth source after any non-timeout,
   non-BUSY return (§6): handle non-NULL **and** not poisoned (`win:1159-1172`).
5. Accepted channels are independent of the listener and may outlive individual
   accepts; the server owns only the listener instance.
6. No threads are created by the library. Worker-thread topology (single
   alternating loop, dedicated receiver + outbound queue, request multiplexer)
   is product choice (`docs/NATIVE.md`, AGENTS.md rule 9). Nothing in the
   transport may run on/for an Illustrator SDK thread in the Adobe lanes
   (rule 11) — for Task: keep transport waits off the Tauri main/sampler thread
   (see §12).

C++ façade notes (`vipc.hpp`): move-only, `noexcept`, non-throwing RAII over the
C handles; `Channel::connect` / `Server::open` connect into a temporary first
and only replace the destination on success (failure leaves an existing owned
handle intact); `reset()` destroys without any busy check — same join-first
contract applies. `operator bool` ≡ `is_open()`. The façade adds no policy
(decision D16).

---

## 6. Deadlines, timeouts, cancellation

### 6.1 One monotonic deadline per operation

Every blocking call takes `timeout_ms`; there is **no unbounded wait anywhere**
(AGENTS.md rule 6). Implementation: one `GetTickCount64` deadline computed at
entry (`win:69-83`), shared across all underlying waits/partial I/O of that call
— send header+payload share one budget (`:1324-1342`), receive
header+payload+drain share one (`:1394-1462`), connect retry loop shares one
(`:1073-1126`), accept shares one (`:897`). Validity: `timeout_ms ≤
VIPC_TIMEOUT_MAX_MS = 86 400 000` (24 h, `vipc.h:30`; checked `win:65-67`);
larger values are `INVALID_ARGUMENT` with the operation's entry phase
(send=`WRITE_HEADER` — verified live, §14; receive=`READ_HEADER`;
wait=`WAIT_READABLE`; accept=`ACCEPT`; connect=`CONNECT`).

`timeout_ms == 0` is legal and means "deadline already exhausted": connect
tries once then reports NOT_FOUND/BUSY; accept performs one connect attempt
then the cancel/settle path; send/receive may still complete a synchronously-
finishing first `ReadFile/WriteFile` but any pending leg goes to
cancel+timeout+poison. It is a poll-with-side-effects, not a pure peek — use
`wait_readable(0)` for a non-destructive peek.

### 6.2 Cancellation settle and CANCEL_STUCK

`finish_pending_io` (`win:582-653`): on deadline expiry it `CancelIoEx`es only
that direction's `OVERLAPPED`, then waits up to `VIPC_CANCEL_SETTLE_MS = 25`
(`vipc.h:29`) for the event. Settled ⇒ `VIPC_ERR_TIMEOUT` (+ poison, §6.3).
Not settled ⇒ `VIPC_ERR_CANCEL_STUCK` (phase `CANCEL`), channel poisoned/
aborted, and the `OVERLAPPED` storage deliberately stays attached to the
channel object whose destructor will leak it rather than risk UAF (`:640-652`).
Accept cancellation additionally recreates the listener instance after settle
(`:940-966`); if recreation fails the server is poisoned and the recovery error
takes precedence. Accept timeouts therefore do **not** strand the server
(decision D22), but they do consume the full deadline + up to 25 ms settle —
disable/shutdown latency budgets must include both (security-review H6).

### 6.3 Timeout destructiveness — the critical asymmetry

| Call | On `VIPC_ERR_TIMEOUT` | Channel afterwards |
|---|---|---|
| `vipc_channel_wait_readable` | **Non-destructive** — no bytes consumed | Open and synchronized; safe to loop |
| `vipc_channel_receive` | **Destructive** — a partial frame may already be consumed | **Poisoned/closed**; discard channel, reconnect |
| `vipc_channel_send` | Destructive — partial header/payload may be written | Poisoned/closed |
| `vipc_server_accept` | Non-destructive to server (listener recreated) | Server usable for next accept |

Mechanics: `wait_readable` only `PeekNamedPipe`s (`win:1231`) and explicitly
poisons only on non-OK/non-TIMEOUT returns (`:1272-1274`) — i.e. terminal
`PEER_CLOSED`/IO closes the channel before returning, so `is_open()` tells the
truth. Receive/send poison on **any** failure status (`:1344`, `:1403-1407`,
`:1414-1418`, `:1437`, `:1456-1460`). `wait_readable` caveat (decision D23,
`win:1252-1262`): nominal 2 ms poll (`VIPC_READABLE_POLL_MS`) is delivered at
the 15.625 ms system timer tick (`Sleep` rounding) — wake latency is
tick-bounded, nominally 0.104 % of one core idle measured upstream (§11), not a
2 ms promise.

`io_exact` (`win:713-748`) loops partial transfers under the one deadline; a
zero-byte progress read maps to `PEER_CLOSED/ERROR_BROKEN_PIPE`, zero-byte
write to `IO/ERROR_WRITE_FAULT`. `map_io_error` (`:109-122`): broken-pipe/
not-connected/no-data → `PEER_CLOSED`; access-denied → `ACCESS_DENIED`; rest →
`IO`, always carrying the Win32 code in `platform_code`.

Send-side precedence quirk worth knowing: `vipc_channel_send` validates
arguments and *encodes* (protocol errors) **before** acquiring `write_busy`
(`:1290-1322`). Two racing sends where the loser also has a bad kind/flags/size
therefore report the protocol error, not `BUSY`. Harmless, but tests that
assert `BUSY` must use an otherwise-valid message (cf. §14 probe design).

---

## 7. Message ownership & memory behavior

- **Send:** caller keeps `payload` valid until `send` returns; the call is
  synchronous from the caller's perspective (overlapped completion is waited
  inside the call), so on return the library retains no pointer. The envelope
  is not materialized as a copy of the payload: header (32 B stack buffer) and
  payload are written as two `io_exact` legs directly from the caller buffer
  (`win:1325-1342`) — no payload copy "merely to serialize the envelope"
  (AGENTS.md performance rules). Kernel pipe buffering still copies bytes, as
  with any pipe; do not claim end-to-end zero-copy.
- **Receive:** `payload_buffer` is caller-owned with explicit
  `payload_capacity`; on success exactly `payload_size` bytes are copied in and
  `*out_payload_size` reports the count. `payload_buffer` may be NULL only when
  capacity is 0 (then any non-empty valid frame takes the drain path).
  On `BUFFER_TOO_SMALL` the caller's buffer contents are unspecified (nothing
  is copied), `*out_payload_size == 0`, `out_message->payload_size` = required
  size — and the frame is gone (§2.5). Drain uses a 4 KiB stack chunk
  (`VIPC_DRAIN_CHUNK`, `win:20,1358`) under the same deadline; a drain that
  itself times out/errors poisons the channel.
- **Allocation profile:** header codec is allocation-free; library allocations
  are the channel/server objects (process heap) plus the server's SD/ACL at
  creation. There is no per-message heap allocation and no internal payload
  buffering — a 16 MiB payload is transferred through the caller's buffer, so
  product caps (§12) directly bound product memory.
- **Lifetime of `vipc_message`:** by-value descriptor; `send` copies it into the
  header synchronously, `receive` writes it out synchronously. No retention.

---

## 8. Peer identity & security boundary — what is and is not proven

Proven by the transport (Windows implementation):

1. Peer is on the **same machine** (`PIPE_REJECT_REMOTE_CLIENTS`, `:437`).
2. Peer could open a pipe whose DACL grants only the **server process's current
   user** SID — i.e. same-user on the connecting side resolved by Windows DACL
   evaluation (the DACL is built from the *server's* token user).
3. Peer is in the **same Windows session** as the local process (explicit
   equality check, `:564-574`; pipe name is also session-scoped).
4. Client-side SQOS `SECURITY_IDENTIFICATION` bounds the server's impersonation
   of the client token (`:1083-1086`); the library server never impersonates.
5. Peer PID/session IDs are available as a snapshot (§4.3) — identification for
   logs/telemetry, subject to PID-reuse-after-exit limits.

**Not** proven, deliberately left to the product (`docs/NATIVE.md`
"Application handshake", AGENTS.md §Security):

- Which same-user process it is (any same-user, same-session process that knows
  or guesses the ≤80-char token endpoint can connect; endpoint names are
  discoverable by same-session enumeration and are **not secrets**).
- Anything about peer integrity level, binary identity, or intent. Every
  accepted peer is untrusted even after ACL checks (AGENTS.md).
- Product protocol/build version or capability negotiation.

Consequences adopted as cross-lane invariants (security-review checklist,
architecture decisions (1)-(6) — all consistent with source):

- The Task per-enable random token stays in the **application payload**
  (per-request envelope field, validated before dispatch and re-checked before
  any UI emit; no transport "hello" exists to piggyback on). **Never embed the
  token (or any secret) in the endpoint name** — it would be a visible,
  low-entropy-placement secret in a session-enumerable namespace. Endpoint
  tokens should be treated as public, stable names (`task.snapshot` is fine).
- Dropping SYSTEM ACE for the VectorIPC lane is a real trust-semantics change
  vs a SYSTEM+current-user legacy DACL; it is acceptable only as the explicit,
  recorded architecture decision, with legacy mode keeping its own DACL — never
  a silent widening in the adapter.
- Two finite numbers are still owed by adapter/architecture before
  implementation (security-review H5/H6): the pending/unauthenticated channel
  cap + idle deadline (mitigating `PIPE_UNLIMITED_INSTANCES` backlog), and the
  disable-latency budget (accept-poll interval + up-to-25 ms cancel settle +
  channel-close join). The transport provides the mechanisms (finite timeouts,
  `wait_readable`, `is_open`) but no product numbers.

---

## 9. C++ façade (`include/vectoripc/vipc.hpp`)

Header-only, move-only, non-throwing, noexcept RAII (`Channel`, `Server`,
`Error`). Semantics relevant to any C++ consumer: failed `connect`/`open`
leaves the destination's existing handle intact, success atomically replaces
it; `release()` surrenders ownership without destroy; `reset()` destroys
immediately (join-first contract still applies — `reset` is not cancellation).
`Error::output()` clears the stored `vipc_error` before each call. Verified to
compile at object level against canonical headers in §14
(`tests/cpp_api.cpp` compiled clean). The façade is **not** needed by the Rust
lane (Rust wraps the C ABI directly); noted here for completeness.

---

## 10. POSIX stub and other limitations

Non-Windows (`src/platform/posix/vipc_posix_unimplemented.c`): the public
library still builds; **every** transport operation returns
`VIPC_ERR_UNSUPPORTED` with the operation's phase (create=`LISTEN`,
accept=`ACCEPT`, connect=`CONNECT`, send=`WRITE_HEADER`,
receive=`READ_HEADER`, wait=`WAIT_READABLE`), out-objects nulled, destroys are
`free()` no-ops, getters return 0/false. No Unix-domain-socket transport exists
today (decision D9 — must be exercised on a real macOS target before claiming).
Further stated limitations (CHANGELOG 0.1.0 §Known limitations; DECISIONS D8):
helper lifecycle (spawn/replace/kill/health) is above transport; destruction is
not cancellation; no browser/JavaScript transport exists or is planned —
VectorIPC can never be a WebView2/Tauri `ipc:` replacement (webview lane's
decision v1 is consistent), and browser-preview/synthetic builds must never
claim a VectorIPC or native path. No operation IDs, correlation policy,
multiplexing, authentication, or product handshake are provided by the library.

---

## 11. Tests & release metadata

### 11.1 HEAD test inventory

CTest-registered targets at HEAD (`CMakeLists.txt:120-292`):
`vectoripc_selftest`, `vectoripc_protocol_fuzz`, `vectoripc_full_duplex_test`,
`vectoripc_transport_stress`, `vectoripc_transport_boundaries`,
`vectoripc_timeout_stress`, `vectoripc_full_duplex_stress`,
`vectoripc_transport_soak`, `vectoripc_cancellation_stress`,
`vectoripc_readiness_stress`, `vectoripc_cpp_api`, plus Windows/ExternalObject
`vectoripc_externalobject_smoke` + `vectoripc_externalobject_sessions` = 13
(on a Task-lane build with ExternalObject OFF: the first 11). Benchmarks
(separate, not tests): `ping_bench`, `matrix_bench`, `readiness_idle_bench`.
A 14th target, `vectoripc_transport_faults`, exists only in the concurrent
working-tree diff noted in §1.1 (peer lane; not audited here, not at HEAD).

### 11.2 Upstream-reported gates (NOT re-run by vipc-audit — attribution required)

From `docs/releases/v0.1.3.md` §Validation / `CHANGELOG.md` (v0.1.3, 2026-09-29):
release suite 12/12 CTest (their gate configuration), protocol fuzz 500k cases
across releases, 19 payload sizes through 16 MiB, 2,000 timeout cycles +
2,000 accepts + 500 blocked writes with stable handle counts, 100k messages
each direction full-duplex, 1M-frame soak, MSVC `/analyze` and ASan gates pass;
installed-package C11/C++17 consumers pass. Benchmarks (`docs/BENCHMARKS.md`,
upstream host/baseline figures): warm empty RTT median ~10.3 µs, 1 KiB ~12.8 µs;
readiness idle 0.104 % of one core over 300 s, wake median 8.116 ms / p95
14.972 ms, tick-bounded (D23). The baseline lane's independent synthetic numbers
are in `baseline.md` / `baseline-results-2026-12-13T20-15-31-241Z.json`.
**None of these upstream numbers are re-measured or endorsed here**; §14 lists
exactly what vipc-audit itself ran. In particular: no full `npm test`, no
CTesting suite run, no ASan/analyze run, no stress/soak run, no Illustrator
live probe (ExternalObject is out of scope and was not built), no benchmark run.

---

## 12. Safe wrapper contract for Task (normative — for ffi/rust-sdk/server/client lanes)

Derived from §§2-8; "MUST" = required to stay inside canonical semantics.
Architecture's preliminary freeze points are marked ✔ where source confirms
them; final freeze remains the coordinator's.

**Server side**

1. Create the server once per endpoint with a finite accept loop:
   `accept(timeout_ms)` in a loop (e.g. 100-500 ms poll) so *disable* is
   observed; never accept with an unbounded/`INFINITE` wait (the API cannot
   express infinite timeouts >24 h — values above are rejected — and product
   code must not pass 0 expecting a blocking wait).
2. Treat `ENDPOINT_IN_USE` at create as a hard, surfaced misconfiguration; do
   not retry-loop against another live owner's endpoint, and do not silently
   fall back to a different endpoint or transport mode (`✔` fixed
   `task.snapshot` singleton).
3. One acceptor thread total per `vipc_server`. Hand accepted channels to
   per-session workers; each channel has exactly one reader-side worker and
   one writer path (serialize sends above the transport with a mutex/queue;
   surface `BUSY` as an internal programming error, not a retryable I/O error).
4. Bound pending unauthenticated sessions above the transport: cap concurrent
   channels, impose an idle/auth deadline per channel, and close channels that
   never present a valid token (H5 numbers owed — §8). Remember the listener
   is recreated immediately (`PIPE_UNLIMITED_INSTANCES`), so kernel connect
   backlog is not self-limiting.
5. Shutdown order: set stopping flag → let the in-flight accept return (finite
   timeout) → join acceptor → for each channel: let in-flight ops return
   (finite deadlines) → join workers → `vipc_channel_destroy` → finally
   `vipc_server_destroy`. Disable must mean *no listener*: after destroy, the
   endpoint name is freed for a future enable; verify by connect-failure in
   tests (H6 budget: accept poll + ≤25 ms cancel settle + joins).
6. Use `vipc_channel_wait_readable` (non-destructive timeout) for idle
   recorder/activity waits; never poll by calling `receive` with short
   timeouts — a receive timeout **poisons** the channel. After any
   non-TIMEOUT/non-BUSY readiness return, check `is_open()` and treat the
   channel as gone.
7. On `receive` `TIMEOUT` (and any send/receive error): the channel is
   poisoned — drop it, close the session, do not attempt to resync or reuse.
   Reconnect/accept a fresh channel instead.

**Client (agent-mcp) side**

8. `vipc_client_connect(endpoint, timeout)` with a bounded product timeout;
   `ENDPOINT_NOT_FOUND`/`ENDPOINT_BUSY` are the only "try again later" signals
   (and only within an explicit product retry budget — connect already retries
   internally until its deadline). `ACCESS_DENIED` is terminal (wrong user/
   session), not retryable.
9. One in-flight request per channel in v1 (`✔` architecture correlation
   decision): allocate a non-zero, monotonically increasing u64 correlation ID
   per request; require the RESPONSE correlation to echo exactly; on mismatch
   treat as protocol error — close the channel, **do not resend** on the same
   channel, surface a typed error. Reject `correlation_id == 0` requests
   server-side (transport allows them; the product must not).
10. Enforce product operation IDs `>= 0x100` at the application dispatcher
    (transport does not); map the seven Task methods to ops per the frozen
    table only after architecture freeze (task-audit §8.2 proposal 0x100-0x106
    is preliminary-accepted, not frozen by this audit).

**Payloads & authentication (both sides)**

11. Keep product caps — request ≤ 12 KiB, response ≤ 128 KiB — as hard
    application limits **below** the 16 MiB wire ceiling. Size receive buffers
    to the product cap, never to a header-advertised `payload_size`: a header
    claiming > product cap is drained by the transport and surfaces as
    `BUFFER_TOO_SMALL` (with `out_message.payload_size` = claimed size), which
    the wrapper MUST map to an application protocol error and close — the
    frame cannot be re-read, and the claimed size must never drive allocation.
    (`✔` security invariant (2).)
12. Validate the per-enable token on **every** request, before dispatch, and
    re-check session generation/stop state after read completes and before any
    UI emit (security-review A4/G4 gap in the legacy loop shape carries over:
    read→execute and execute→emit are separate check points). Failed auth ⇒
    `FLAG_ERROR` RESPONSE with a product error payload (transport error domain
    stays separate), or silent close for unauthenticated floods — pick one in
    the domain contract; either way, do not dispatch. Token rotation takes
    effect immediately because there is no transport session auth to revoke
    (`✔` per-request, no hello).
13. Keep wire `VIPC/1.0`, product payload version, and C ABI `1` distinct in
    code and tests; unknown kinds/flags/versions fail closed via codec status
    mapping (§3.2) — surface them as protocol errors, never reinterpret.
14. `peer_pid`/`peer_session_id`: log/telemetry only (`✔`), never auth, never
    a liveness check (PID reuse). Mode/endpoint selection is native-owned at
    startup only (env/config), never renderer-influenced; browser preview is
    `NOT_CONFIGURED` for agent transport in all modes (webview corollary).
15. Preserve opt-in semantics: no server/listener exists until explicitly
    enabled; disabling destroys listener + channels (rule 5) so no endpoint
    remains connectable. No sampler/recorder duplication: VectorIPC wraps the
    existing single authoritative native sampler's read-only views; it must
    not become a second sampler or a Tauri-event replacement.

---

## 13. Exact FFI / Rust-sys build inputs (handoff to sys-build / ffi / rust-sdk)

From §1.3 + the headers. Types: `vipc_status/vipc_phase/vipc_message_kind/
vipc_protocol_status = u32`; `#[repr(C)] VipcMessage { kind:u32, flags:u32,
operation:u32, payload_size:u32, correlation_id:u64 }` (24 B);
`#[repr(C)] VipcError { status:u32, phase:u32, platform_code:u32 }` (12 B);
`VipcServer`/`VipcChannel` opaque (`*mut c_void`-style). All functions are
plain C ABI (`extern "C"`), no `VIPC_API` decoration for static linking.

Constants: `WIRE_MAJOR=1, WIRE_MINOR=0, HEADER_SIZE=32, MAX_PAYLOAD=16*1024*1024,
APP_OPERATION_MIN=0x100, ABI_VERSION=1, ENDPOINT_MAX=80,
DEFAULT_PIPE_BUFFER=64*1024, CANCEL_SETTLE_MS=25, TIMEOUT_MAX_MS=86_400_000`;
kinds 1-5; flag `ERROR=1`; statuses §3.2; phases §3.2.

Functions (status-returning unless noted; `error: *mut VipcError` nullable):

- `vipc_abi_version() -> u32`
- `vipc_status_name(vipc_status) -> *const c_char`
- `vipc_phase_name(vipc_phase) -> *const c_char`
- `vipc_error_clear(*mut VipcError)`
- `vipc_endpoint_is_valid(*const c_char) -> c_int`
- `vipc_server_create(*const c_char, *mut *mut VipcServer, *mut VipcError) -> vipc_status`
- `vipc_server_destroy(*mut VipcServer)` (NULL-safe)
- `vipc_server_accept(*mut VipcServer, u32 timeout_ms, *mut *mut VipcChannel, *mut VipcError) -> vipc_status`
- `vipc_client_connect(*const c_char, u32 timeout_ms, *mut *mut VipcChannel, *mut VipcError) -> vipc_status`
- `vipc_channel_destroy(*mut VipcChannel)` (NULL-safe)
- `vipc_channel_is_open(*const VipcChannel) -> c_int`
- `vipc_channel_peer_pid(*const VipcChannel) -> u32`
- `vipc_channel_peer_session_id(*const VipcChannel) -> u32`
- `vipc_channel_wait_readable(*mut VipcChannel, u32, *mut VipcError) -> vipc_status`
- `vipc_channel_send(*mut VipcChannel, *const VipcMessage, *const c_void, u32, *mut VipcError) -> vipc_status`
- `vipc_channel_receive(*mut VipcChannel, *mut VipcMessage, *mut c_void, u32 cap, *mut u32 out_size, u32, *mut VipcError) -> vipc_status`
- Codec: `vipc_protocol_validate/encode/decode/status_name` per `vipc_protocol.h:87-97`
  (encode takes `uint8_t out[32]`; decode takes `const uint8_t in[32]`).

Safe-wrapper obligations on the Rust side (beyond raw FFI): NUL-terminated
endpoint `CString`s validated by `vipc_endpoint_is_valid` before any call;
payload pointers valid for the call duration; per-channel reader/writer
serialization tokens enforcing §5; join-before-destroy ownership (no
`Drop` racing an in-flight call — `Drop` must only run after the worker that
owns the call has joined); `BUFFER_TOO_SMALL` mapping per §12.11;
timeout `u32` sanity (reject > `TIMEOUT_MAX_MS` at the wrapper for a typed
error rather than relying on transport `INVALID_ARGUMENT`).

Confirmed for architecture's six freeze questions (source-cited): (1) DACL
current-user-only single ACE, no SYSTEM pathway without upstream change
(`win:398-407`). (2) Client SQOS `SECURITY_IDENTIFICATION` (`win:1083-1086`);
library server never impersonates. (3) Endpoint grammar 1..80
`[A-Za-z0-9._-]` (`vipc_status.c:59-83`); pipe name from caller session
(`win:248-292`); connect takes token, not path. (4) Ops ≥0x100 are
app-convention (constant only, unenforced); wire 32 B, minor ≤ supported (0
today), flags mask ERROR-only, 16 MiB ceiling. (5) Finite-timeout accept →
join → destroy; destroy must not race in-flight ops; one-reader
(wait counts)/one-writer with immediate non-poisoning `BUSY`. (6) Peer
PID/session snapshot at creation, query failure fails closed, cross-session
rejected; no image/signer/integrity checks. No canonical-source contradiction
with the preliminary decisions was found; final freeze is coordinator/architecture's.

---

## 14. Validation performed by vipc-audit (exact outcomes)

Method: isolated manual `cl` builds in
`%TEMP%\openfork\vipc-audit-build` (canonical sources compiled read-only;
ExternalObject/ESABI not built; no writes to the canonical tree; no CMake
configure in-tree; no live Task; no browser). Compiler: MSVC `cl` on PATH
(`vswhere` warning from the shell shim is cosmetic; builds exited 0).

1. **Audit probe** (`vipc_audit_probe.c`, compiled with canonical
   `vipc_protocol.c` + `vipc_status.c` + `vipc_win_pipe.c`, `/W3`,
   `_WIN32_WINNT=0x0601`, linked `advapi32`): **48 checks, `probe failures=0`, exit 0.**
   Covers: ABI sizes/versions/constants (24 B/12 B/`abi==1`/32 B/16 MiB/80/24 h/
   0x100); endpoint grammar incl. 81-char rejection and the `..` quirk; codec
   byte layout (magic, LE major/minor/headerSize/kind/op/correlation/payloadSize)
   and roundtrip; decode rejections (bad magic, minor=1, headerSize=31, kind=0,
   unknown flag bit, payload >16 MiB); live in-process server/client exchange
   (send/recv with correlation echo, peer PID == process PID);
   `wait_readable` idle `TIMEOUT` with the channel left usable (event-synchronized
   probe — an initial probe run failed this one check due to a probe-side race
   where the client sent before the wait expired, correctly returning `OK`;
   fixed deterministically and re-passed, recorded here for honesty);
   `BUFFER_TOO_SMALL` drain (`got=0`, required=8, channel still open, next
   frame received correctly — stream stays synchronized);
   `timeout > 24 h` ⇒ `INVALID_ARGUMENT` with `phase=WRITE_HEADER` and **no**
   poisoning. Caveat: client+server in one process exercises plumbing, not
   cross-process DACL/SQOS enforcement (in-process peer == self by definition).
2. **Upstream selftest** (`tests/selftest.c` + canonical sources, same
   isolated build): builds clean, prints `VectorIPC selftest: PASS`, exit 0.
3. **C++ façade**: `tests/cpp_api.cpp` compiled to object (`/std:c++17 /EHsc`)
   against canonical headers: exit 0 (47,775-byte `.obj`). Object-only; the
   cpp_api test binary was not run.
4. **Vendored-copy spot check** (sys-build lane): SHA-256 of
   `rust/vectoripc-sys/vendor/include/vectoripc/vipc.h` and
   `.../vendor/src/platform/win/vipc_win_pipe.c` equal canonical hashes (§1.1).
5. **Tree-state checks**: `git status`/`diff` read-only at HEAD `daf0d4f`
   (§1.1); Task `src-tauri` grep for VectorIPC references: 0 matches.

**Not run** (no unsupported claims): full `npm test`/`verify`, CMake/CTest
suite, `/analyze`, ASan, stress/soak/fuzz executables, package-consumer
install smoke, benchmarks, live Illustrator probes, any Task cargo/pnpm test,
any cross-process or cross-user/session security test (S4TL/SQOS/DACL
enforcement under separate tokens was **not** exercised — §8 statements are
source-derived). Heavy/shared builds were deliberately avoided per task
constraints; the three isolated `cl` builds above are the entire execution
footprint of this audit.

---

## 15. Anomalies, quirks, and watch items (source-verified)

1. **Endpoint grammar is permissive:** `.`, `..`, `-`, leading dots/dashes all
   pass validation. Namespacing (`task.*`) is product policy, not library
   policy. Also: endpoint is public/discoverable — never a secret (§8).
2. **Op-range and correlation rules are conventions:** transport accepts op 0,
   op <0x100, kind/op mismatches (e.g. `CONTROL` with app op), and REQUEST
   correlation 0. Wrapper enforcement is mandatory if the product wants the
   documented semantics (§2.3).
3. **Minor-version phrasing:** decode requires `minor <= VIPC_WIRE_MINOR`
   (0 today). Future minor bumps that stay ≤ a newer receiver's supported minor
   are the designed extension path; incompatible changes need major bumps (§2.4).
4. **Send error precedence:** protocol validation precedes `BUSY` acquisition
   (§6.3) — concurrent-send tests must use valid messages to observe `BUSY`.
5. **`timeout_ms == 0` is not a pure poll** for send/receive/accept (§6.1);
   only `wait_readable(0)` is a clean non-destructive peek.
6. **Destroy-on-misuse leaks by design** (quarantine) rather than failing
   loudly; a wrapper that relies on it will leak per incident and may mask
   lifecycle bugs. `server_destroy` also closes the listen handle before its
   busy check (§5.2). Treat any such path as a defect in product code.
7. **`CANCEL_STUCK` leaks the channel object** by design (bounded, rare);
   wrappers should log it as an internal error with the phase, not retry on
   the same channel.
8. **Connect terminal-status stickiness:** once `ERROR_PIPE_BUSY` is seen, a
   later expiry reports `ENDPOINT_BUSY` even if the name subsequently vanished
   (`win:1107-1117`). Product retry UX should not over-interpret the distinction.
9. **Listener backlog:** `PIPE_UNLIMITED_INSTANCES` + immediate recreation
   (§4.1) — unauthenticated connect flooding is a product-cap problem (H5),
   not solved by the transport.
10. **Readiness latency floor:** `wait_readable` wake latency is system-tick
    bounded (~15 ms p95 upstream-measured), nominal 2 ms poll notwithstanding
    (§6.3). Recorder/idle-loop designs must budget ticks, not milliseconds.
11. **Working-tree drift:** canonical `CMakeLists.txt` currently carries a
    concurrent fault-test target (§1.1) and `rust/vectoripc-sys` is untracked
    peer work. Any freeze or vendoring decision must re-hash at decision time;
    this audit's hashes are a dated snapshot.

---

## 16. Handoffs & open items

- **architecture (freeze gate):** §13 confirms all six canonical facts behind
  the preliminary decisions (incl. corrected env semantics
  `TASK_MCP_TRANSPORT=legacy|vectoripc`, `TASK_MCP_VIPC_ENDPOINT` with no
  default — both wrapper-layer, library reads no env). Remaining freeze inputs
  owed elsewhere: H5 pending-channel cap + idle deadline numbers, H6
  disable-latency budget (security-review). Nothing here freezes ops/endpoint.
- **sys-build / ffi / rust-sdk:** §1.3 (sources, defines, `advapi32`,
  ExternalObject OFF) + §13 (full FFI surface, layout asserts, wrapper
  obligations). Vendored copies currently hash-match canonical (§14.4) —
  re-verify at your gate; prefer building from canonical paths or an
  explicit, hashed vendor sync over silent copies.
- **rust-sdk / server / client lanes:** §12 is the wrapper contract
  (join-before-destroy, one-reader/one-writer, drain≠reread, poison⇒reconnect,
  per-request token, product caps, correlation discipline).
- **task-audit:** endpoint `task.snapshot` is grammar-valid (§3.3); ops
  0x100-0x106 are in the app range but unenforced by transport (§2.3) —
  dispatcher must reject <0x100. Your token-in-payload model matches §8.
- **security-review:** §8 confirms DACL/SQOS/session facts; H5/H6 numbers and
  the read→execute / execute→emit recheck (A4/G4) remain adapter obligations
  (§12.4, §12.5, §12.12).
- **performance / baseline:** §6.3 tick-bounded readiness and §11.2
  upstream-reported figures are context only; adoption still requires the
  lane's equal-correctness equivalence fixture (baseline.md §6) — no speedup
  or zero-copy claim is made or implied by this audit.
- **webview:** no browser transport exists (§10); renderer must never see
  endpoint/token (§12.14) — consistent with webview decision v1.

*End of vipc-audit deliverable. Canonical tree untouched; sole write is this file.*

---

## 17. Reseed addendum (2026-12-13, coordinator reseed ingestion)

Scope of this addendum: canonical status codes `10/11/6`, wire fidelity of the
safe Rust SDK vs canonical C, native-handle shutdown semantics in the SDK and
Task adapters, DACL/SQOS inheritance, and — new — accept pending-instance
behavior under server saturation (product bound: 4 channels) and slowloris
(partial-frame trickle). Governing inputs read in full this session:
`coordinator-swarm-reseed-20261213.md`, `architecture.md` Phase 2 (+ Phase 3
§12 published mid-audit, noted where relevant), `acceptance.md` through the
sixth amendment (B1–B8/N1–N6), `security-review.md`,
`coordinator-native-integration-handoff.md`, Task `STYLE_GUIDE.md`,
`vector-ipc/AGENTS.md`, and the current Task-local wrapper/adapter sources.
Canonical C sources are unchanged at HEAD `daf0d4f…` (SHA-256 `vipc.h`
`4671A0F1…`, `vipc_win_pipe.c` `D387773A…` re-verified identical to §1.1).
Full production acceptance remains **NOT CERTIFIED** (acceptance §0); nothing
below upgrades that verdict. This session held no active Swarm task run at
ingestion (`task=null`); the evidence below is this session's own work, and no
settlement is claimed on steering admission alone.

### 17.1 Status codes 10 / 11 / 6 — mapping verified at every layer

Canonical meanings (`vipc.h:32-55`): `VIPC_ERR_BUSY=6` (a conflicting
same-direction operation holds the native slot, or single-acceptor slot),
`VIPC_ERR_ENDPOINT_NOT_FOUND=10` (no listener instance by connect deadline),
`VIPC_ERR_ENDPOINT_BUSY=11` (instances occupied at connect deadline; the C
connect loop's sticky `saw_busy` makes 11 win if `ERROR_PIPE_BUSY` was ever
seen, `vipc_win_pipe.c:1107-1117`).

| Layer | 10 | 11 | 6 | Verdict |
|---|---|---|---|---|
| Canonical C | produced by `vipc_client_connect` expiry | produced likewise (sticky) | produced by `accept_busy`/`read_busy`/`write_busy` CAS, immediate, non-poisoning | — |
| Safe SDK (`crates/vectoripc/src/error.rs:73-78,102-107`) | `Status::EndpointNotFound` via sys constant | `Status::EndpointBusy` via sys constant | `Status::Busy`; `TransportError::is_busy()` is true **only** for 6 (`:361-365`) | PASS — distinct types, no conflation, no hardcoded numbers |
| Task native link (`agent-mcp/src/vector_ipc_native_link.rs:97-103`) | raw status preserved via `Status::to_raw()` | preserved verbatim | preserved verbatim | PASS — no remapping of transport statuses |
| MCP client (`agent-mcp/src/vector_ipc_client.rs:138-150,466-477`) | `STATUS_ENDPOINT_NOT_FOUND=10` retryable | `STATUS_ENDPOINT_BUSY=11` retryable | `STATUS_BUSY=6` explicitly **never** attach-retried (doc + test `:1493`) | PASS semantically; note these are hardcoded duplicates of sys constants (equal today under ABI v1 freeze; drift risk only if a future ABI revives numbers — pin-to-sys-consts would be stronger) |

Retry composition finding (informational, for coordinator/fault-tests):
the MCP worker's attach loop (`vector_ipc_client.rs:651-678`) passes the
*entire remaining job deadline* (~6000 ms) to `factory.connect` on the first
attempt. Canonical `vipc_client_connect` already retries internally until
that deadline and only then returns 10/11, so for the native link the outer
≤6×20 ms retry loop is effectively vestigial — 10/11 arrive only as the
overall deadline expires, and the next loop iteration exits via
`DeadlineBeforeSend`. The composition still satisfies the frozen total bound
(never exceeds 6000 ms, never retries after send — send errors destroy the
channel unread, `:686-693`), and matters for the legacy factory whose connect
returns quickly. But if a future requirement wants "retry across a
slot-freeing moment," per-attempt connect slices must be smaller than the
total budget. The resilience fixture should assert the *observed* composition
(one native connect consuming the budget), not 6 native connects.

### 17.2 Wire fidelity: SDK delegates, does not fork — with one stricter layer

- `encode_header`/`decode_header` delegate to native
  `vipc_protocol_encode`/`decode` (`crates/vectoripc/src/message.rs:494-529`);
  there is no Rust LE/magic codec anywhere in the SDK (grep-verified). The
  32-byte LE envelope has exactly one implementation: canonical C.
- Intentional stricter-than-C construction layer: `validate_operation`
  (`message.rs:181-198`) rejects non-Control ops <0x100 and Control ops
  ≥0x100 for *constructed* messages (`Message::request/response/
  error_response` at `:235-261`), and `MessageHeader::new`/`validate` apply
  it plus the 16 MiB ceiling. Canonical C enforces none of this. This is
  safe-direction strictness for senders, but two boundary consequences:
  (a) a received header is preserved verbatim (`from_sys`, `:460-485` — kind/
  flags/payload checked, op range *not*), so adapter conformance decisions
  (op<0x100/corr==0/kind≠REQUEST ⇒ close) remain reachable and implemented
  server-side (`vectoripc_server_adapter.rs:231-238`);
  (b) `Message::error_response` cannot be constructed for op<0x100 — the
  adapter's `send_app_error` guards this first (`:162-168`, returns without
  sending), consistent with the frozen no-response-on-header-conformance rule.
  Fault-tests note: do not assert SDK pass-through of op<0x100 sends; assert
  the typed `InvalidOperation` instead.

### 17.3 Native handle shutdown: SDK structure vs C contract

- `Server::accept(&mut self)` + `Drop` destroy (`crates/vectoripc/src/
  server.rs:80,110-118`): destruction while an accept is in flight is
  unrepresentable in safe code (both need `&mut`; `Server` is `Send`, not
  `Sync`). This *structurally* eliminates the C-level
  destroy-races-accept hazard and the quarantine-leak misuse path (§5) for
  SDK users — strictly stronger than the C contract, not a divergence.
- `ChannelInner` is destroyed only at unique `Arc` ownership
  (`channel.rs:200-207`); split `Reader`/`Writer` ends each require `&mut`
  per direction. Destroy-while-I/O-in-flight is likewise unrepresentable
  through the safe API. Accepted channels are independent of the listener
  (dropping `Server` does not destroy accepted channels — matches C,
  `vipc.h:109-110`).
- Task server adapter (`vectoripc_server_adapter.rs:85-99,104-144`): stop =
  atomic flag → listener thread's finite 250 ms accept returns → loop exits
  → workers joined → `Server` dropped at thread-function exit. Channel
  workers check liveness between 250 ms `wait_readable` slices and before
  dispatch/after dispatch. **Conditional bound finding:** the busy-disable
  H6 number (≤3500 ms) is only as good as the synchronous
  `hooks.dispatch` (`AgentAccess.dispatch_payload`) returning promptly —
  the adapter imposes no timeout on the callback itself (it cannot without
  detaching, which is correctly refused), and `listener_loop` joins workers
  unconditionally (`:141-143`). A wedged dispatcher therefore wedges
  shutdown by design (safe, but unbounded). Resilience evidence should use a
  synthetic dispatcher that blocks longer than budget and assert
  *shutdown waits and then completes*, measured separately from any
  ≤3500 ms claim (coordinator handoff already warns against claiming the
  number while dispatch is unmeasured). Shutdown is joined outside
  state/adapter locks per adapter structure (stop flag is atomic; join in
  `AdapterSession::shutdown`); the lock-inversion care remains the
  integration lane's disable path, not re-audited here beyond the seam.
- Client side symmetric: native_link `close()` drops the channel only on the
  worker thread between jobs (`vector_ipc_native_link.rs:76-79`; client
  worker destroys channels between jobs, `vector_ipc_client.rs:628-640`).

### 17.4 DACL / SQOS inheritance — no wrapper-side surface

The safe SDK contains no `CreateFile`/`CreateNamedPipe`/security-descriptor
code (grep: only doc comments). Pipe creation (current-user-only DACL,
`PIPE_REJECT_REMOTE_CLIENTS`), client `SECURITY_SQOS_PRESENT |
SECURITY_IDENTIFICATION`, session-scoped naming, and peer-session rejection
are inherited entirely from canonical C, exactly as §4/§8 state. There is no
SDK or adapter API to widen the DACL, add a SYSTEM ACE, raise SQOS to
delegation, or impersonate — the SYSTEM-drop decision (§3 of architecture)
is therefore enforced by construction in the Task-local stack, not merely
by convention. `peer_pid`/`peer_session_id` reach Rust only as cached
telemetry snapshots (`channel.rs:78-93,349-361`).

### 17.5 Accept pending-instance behavior under saturation (new probe evidence)

Canonical listener mechanics (`vipc_win_pipe.c:429-474,861-1046`): at any
moment exactly **one** listen instance exists outstanding. `CreateNamedPipeW`
creates it (with `PIPE_UNLIMITED_INSTANCES` as a *cap parameter*, not a
backlog); `ConnectNamedPipe` is issued per accept; on success the accepted
instance becomes the channel and the next instance is created immediately;
on transient failure the instance is recreated (D22).

Isolated probe this session (canonical C sources, temp dir, 17 checks, all
PASS, exit 0; endpoint `vipc-audit-sat-1`, in-process):

1. `vipc_client_connect` **succeeds before any `vipc_server_accept` call** —
   the OS completes the connection against the pending instance. A product
   that stops calling `accept` (adapter at `MAX_CHANNELS=4`,
   `vectoripc_server_adapter.rs:117-120`) therefore still has exactly **one**
   kernel-pending connection whose buffered first bytes (≤64 KiB pipe
   buffer) wait unread. "Zero queue" is true at the product layer; it is
   not literally zero at the kernel layer — the bound is exactly 1 pending
   instance, never more.
2. A second concurrent client connect with no free instance retries
   internally and returns **`VIPC_ERR_ENDPOINT_BUSY` (11)**, phase
   `CONNECT`, at its deadline — it is not silently queued by the OS beyond
   the single instance.
3. After accept, the next instance exists immediately: the previously
   refused client shape connects on retry.
4. Concurrent second `vipc_server_accept` ⇒ **`VIPC_ERR_BUSY` (6)**
   immediately (<1 s measured bound in probe), no channel published; the
   blocked accept then completes normally. (SDK `&mut` makes this
   unrepresentable for Rust consumers; recorded for C-truth completeness.)
5. After `vipc_server_destroy`, connect ⇒ **`VIPC_ERR_ENDPOINT_NOT_FOUND`
   (10)`** — no listener residue.

Implications for the coordinator resilience fixture (assert these, do not
assert connect-refusal at capacity): (a) the 5th client *connects* at OS
level and its `Channel::connect` returns Ok — saturation is only observable
as *no service* (its receive waits until a slot frees and the adapter
accepts it, or its own deadline expires); (b) the 6th client surfaces
ENDPOINT_BUSY pre-send (attach-retryable per §17.1); (c) pending-first-frame
budget is measured from **accept return** in the adapter
(`accepted = Instant::now()`, adapter `:174`), conforming to the reseed
wording — so total connect-to-first-complete-frame latency at saturation =
kernel-pending dwell + ≤3000 ms pending budget; measure dwell separately;
(d) a pre-accept trickle into the pending instance is buffered harmlessly
(bounded by the 64 KiB pipe buffer; the raw client's own write blocks/errors
beyond that) and its assembly clock starts at accept.

### 17.6 Slowloris (partial-frame trickle) — bounded at every phase

Same probe, raw OS-pipe client writing 10 bytes of a valid header then
stalling: server `wait_readable` returns Ok (first bytes visible), framed
`receive` with a 600 ms deadline returns `TIMEOUT` and **poisons only that
channel** (`is_open()==0`); a healthy echo on a separate channel pair
succeeds immediately after — the listener and other channels are unaffected.

Why trickle cannot extend a frame indefinitely (source): `io_exact` runs
under one fixed deadline per receive call (`vipc_win_pipe.c:69-83,713-748`);
bytes arriving during that window do not reset it. The adapter composes
this correctly: post-readiness it enters `receive` exactly once with
`assembly_budget = min(3s, pending-remaining)` pre-auth (`:205-213`), so a
trickle either completes within the single budget or the receive times out
and the channel is poisoned/dropped. Pre-auth idle is measured from accept
(`:186-193`); engaged idle within 250 ms slices from last complete frame
(`:308` updates only on completion). Remaining slowloris surface is thus
pure capacity: ≤4 trickling channels can occupy all workers for at most
their pending (3 s) / engaged-idle (30 s) budgets, plus the single
kernel-pending instance at capacity (§17.5). No allocation grows with
trickle duration (fixed 12 KiB adapter buffer; header claim never sizes
allocation). Recommended fixture cases: (i) 10-byte header trickle at
1 byte/100 ms pre/post auth ⇒ channel closes ≤ assembly deadline, server
healthy; (ii) full header + partial payload trickle ⇒ same; (iii) trickle
into the pre-accept pending instance at capacity ⇒ accepted later, assembly
clock from accept, no dispatch of partials; (iv) 4 slowloris + 1 healthy
client ⇒ healthy client gets ENDPOINT_BUSY pre-send until a slot frees (do
not expect service).

### 17.7 Findings issued (owner + severity)

- **F1 (coordinator/fault-tests, medium — expectation correction):**
  saturation semantics of §17.5. Product "no accept beyond bound" ≠ OS
  connect refusal; exactly one pending instance completes connects at
  capacity. Resilience assertions must be written against
  connect-ok-but-unserviced (5th) vs ENDPOINT_BUSY (6th+).
- **F2 (server-adapter via coordinator, medium — silent listener death):**
  `listener_loop` breaks on **any** non-timeout accept error
  (`vectoripc_server_adapter.rs:136-138`) and on channel-thread spawn
  failure (`:133`). Canonical C explicitly recovers transient pre-accept
  disconnects by recreating the listener instance and only then surfacing
  e.g. `PEER_CLOSED` (D22, `win:923-936`); a raw client that connects and
  vanishes before/during accept can therefore surface a recoverable accept
  error that the adapter treats as fatal — thread exits, workers join,
  `Server` drops, endpoint silently gone until re-enable (acceptance
  #11/N4 silent-death item; this supplies the C-side cause).
  Recommendation (adapter lane): continue on recoverable accept statuses
  (`PEER_CLOSED`, transient `IO`) with listener recreation already done by
  C; break+telemetry only on poisoned/CANCEL_STUCK/NOT_CONNECTED-class
  errors; surface spawn failure instead of silent break. Fixture: loop
  raw connect→immediate-close ×N, then assert a healthy client still
  connects and echoes on the same listener.
- **F3 (informational):** client attach-retry composition (§17.1) — native
  link's first connect consumes the whole remaining budget; outer retries
  are vestigial for VectorIPC (legacy factory unaffected). Total bound
  intact (6000 ms); no resend-after-send anywhere found.
- **F4 (informational):** SDK construction-time op-range strictness (§17.2)
  is stricter than C by design; receive path preserves op verbatim for
  adapter conformance. No action; fault-tests should assert the typed SDK
  error for op<0x100 sends.
- **F5 (medium — H6 conditional):** busy-disable ≤3500 ms depends on the
  synchronous dispatch callback returning (§17.3); unmeasurable at
  transport level. Fixture must not claim the number with a synthetic
  dispatcher that returns instantly without labeling it synthetic, and must
  include a blocking-dispatcher case asserting join-then-complete.
- **F6 (pass):** DACL/SQOS/session inheritance (§17.4) and 10/11/6 mapping
  (§17.1) conform at SDK, native-link, and client layers. Client hardcoded
  status constants are equal to sys constants today; consider pinning to
  sys values at wiring (defense-in-depth, not a present defect).

### 17.8 Validation performed for this addendum (exact)

- Isolated saturation/slowloris C probe (canonical `vipc_protocol.c` +
  `vipc_status.c` + `vipc_win_pipe.c`, MSVC `cl`, temp build dir):
  **17 checks PASS, failures=0, exit 0** — pending-instance connect before
  accept; second connect `ENDPOINT_BUSY(11)`; accept recreates instance;
  concurrent accept `BUSY(6)` immediate; raw partial-header trickle →
  wait_readable Ok → receive `TIMEOUT` → channel poisoned; healthy echo
  after; post-destroy `ENDPOINT_NOT_FOUND(10)`.
- Source reads with line citations: SDK `server.rs`/`channel.rs`/
  `message.rs`/`error.rs`, adapter `vectoripc_server_adapter.rs`,
  native link, client status/retry sections, canonical win-pipe accept/
  connect ranges. Grep: no pipe/SD construction in SDK.
- Re-hashes: canonical `vipc.h`/`vipc_win_pipe.c` unchanged vs §1.1;
  `crates/vectoripc/src/{channel,server}.rs` and
  `vectoripc_server_adapter.rs` hashes recorded at audit time in session
  evidence (concurrent tree; re-verify at wiring gates).
- **Not run:** fixture cargo suite (39+1 is coordinator-attributed in the
  reseed), any Task build/test, benchmarks, live Task, browser. No
  production files edited; sole write is this document. Coordinator's
  `resilience.rs` lane not touched.

*End of reseed addendum (§17). Original §1–§16 stand as the base audit.*

---

## 18. Wave-2 addendum: canonical accept-error taxonomy & listener-health mapping

Inputs: wave-2 reseed (full), wave-1 reseed (full), current
`architecture.md` (686 lines, Phase 3 §12 incl. D2/D12), `acceptance.md`
eighth amendment (ghost fix verified, fixture 47/1, NO-RELEASE stands),
current `vectoripc_server_adapter.rs` (hash `42BF2BC9…` at audit time; the
narrow `PeerClosed/Accept` recovery at `:137-147` is landed — wave-1 F2's
accept half is fixed there; spawn-failure break at `:133` and silent
terminal break at `:148` remain), and canonical `vipc_win_pipe.c`
accept paths `:861-1046` + `map_io_error` `:109-122` re-read this session.
Coordinator-owned `vectoripc_listener_health.rs` did not exist at audit
time; nothing in that lane was edited. Session `task=null` at ingestion —
evidence below is executed work, not admission.

### 18.1 Every accept branch, classified (source-derived)

`vipc_server_accept` outcomes. "Server after" = usable for next accept
without recreate, unless stated. All line refs `vipc_win_pipe.c`.

| # | Branch (lines) | Returned (status, phase) | Server after | Class |
|---|---|---|---|---|
| 1 | Null/invalid args, timeout >24h (`:875-881`) | `INVALID_ARGUMENT(1), ACCEPT` | untouched | **Recoverable** (programming error; SDK pre-validates durations >24 h) |
| 2 | Poisoned or no listen pipe (`:884-891`) | `NOT_CONNECTED(5), ACCEPT` | dead (already poisoned) | **Terminal** |
| 3 | Concurrent accept CAS (`:893-895`) | `BUSY(6), ACCEPT` immediate | untouched | **Recoverable** (programming-busy; unreachable via SDK `&mut Server`) |
| 4 | `ConnectNamedPipe` immediate error ≠ pending/connected (`:988-1001`) | `map_io_error`, usually `PEER_CLOSED(13)/ACCEPT`, platform=winerr | listener **recreated first** (`reset_listener_instance`); if recreation fails → poisoned + recovery status (phase `LISTEN`) | **Recoverable** iff no `LISTEN`-phase return |
| 5 | Pending wait completes, `GetOverlappedResult` fails (`:916-937`) | as #4 | as #4 | **Recoverable** iff no `LISTEN`-phase return |
| 6 | Pending wait times out, cancel settles ≤25 ms (`:940-966`) | `TIMEOUT(7), ACCEPT`, platform 121 | listener recreated; recreation failure → poisoned + recovery status | **Recoverable** iff no `LISTEN`-phase return |
| 7 | Pending wait times out, cancel does **not** settle (`:968-978`) | `CANCEL_STUCK(8), CANCEL(10)`, platform 121 | **poisoned**, listen handle closed/NULL | **Terminal** |
| 8 | Wait itself fails (not timeout/object) (`:979-987`) | `IO(14), ACCEPT`, platform=wait winerr | **poisoned** (`:984`) | **Terminal** |
| 9 | Connected, but `channel_from_pipe` fails — peer vanished pre-query, session mismatch, event alloc (`:1017-1032`) | original failure (typically `PEER_CLOSED/ACCEPT` platform 232, `ACCESS_DENIED(9)/ACCEPT` for session mismatch `:564-574`, or `IO`) | next instance created first; creation failure → poisoned + recovery status | **Recoverable** iff no `LISTEN`-phase return |
| 10 | Channel built, next-instance creation fails (`:1034-1041`) | creation status, phase `LISTEN` | **poisoned**; fresh channel destroyed | **Terminal** |
| 11 | Recovery (`reset_listener_instance`/`create_listen_pipe`) fails in #4/#5/#6/#9 | recovery status, phase **`LISTEN`** (`:931-935,957-960,1026-1030`) | **poisoned** in every such path | **Terminal** — phase `LISTEN` on an accept return is the unambiguous poison marker |

`map_io_error` (`:109-122`): winerr 109 `ERROR_BROKEN_PIPE`, 233
`ERROR_PIPE_NOT_CONNECTED`, 232 `ERROR_NO_DATA` → `PEER_CLOSED(13)`;
5 → `ACCESS_DENIED(9)`; 995 `ERROR_OPERATION_ABORTED` and default → `IO(14)`;
phase passed by caller (`ACCEPT` in accept paths). Note `platform_code`
preserves the winerr verbatim in all cases.

**The one genuinely ambiguous triple:** `(IO, ACCEPT)` is returned both by
recoverable branches #4/#5/#9 (default/995 mapping, listener already
recreated) and by fatal branch #8 (poisoned). `(status, phase)` alone cannot
separate them (platform codes can also coincide). Health classification must
either (a) probe once — a following finite accept returns `NOT_CONNECTED(5)`
immediately iff poisoned, vs `TIMEOUT(7)`/`PEER_CLOSED`/`OK` iff alive — or
(b) conservatively terminal-classify `IO/ACCEPT` (destroy + recreate server).
Either is defensible; silently `continue`ing on `IO/ACCEPT` is not (branch #8
would spin on a dead handle returning `NOT_CONNECTED` forever, unnoticed
without health state).

### 18.2 Executed repro (recoverable branch #5, deterministic)

Isolated probe vs canonical C (temp dir, 2 runs, identical):
raw client connects then immediately closes ×5 before accept; one finite
accept (400 ms) per ghost records:

```
ghost N accept status=13(peer-closed) phase=4(accept) platform=232 out_null=1
```

(232 = `ERROR_NO_DATA`, the `GetOverlappedResult` failure on the reset path
#5; no `LISTEN`-phase return in any attempt = recreation succeeded every
time). After 5 ghosts: healthy client connects, accepts, echo succeeds on
the same listener. 17 checks ×2 runs PASS, exit 0 both. This independently
corroborates fault-tests' landed `test_preaccept_disconnect_survival`
(462 checks) and the coordinator fixture's 96-ghost case (attributed,
wave-2 reseed) at the exact `(status, phase, platform)` granularity the
health contract needs. Fatal branches #7/#8/#10 cannot be forced without
kernel fault injection (stuck cancel, wait failure, instance-creation
failure) — those classifications are **source-derived only**, labeled as such.

### 18.3 Proposed health mapping (for coordinator C4/N4 design; no code written)

Classify each `accept` return synchronously (no new threads/timers) into:

- `Listening` — continue accepting. Inputs: `OK` (accepted++),
  `(TIMEOUT,ACCEPT)` (poll-expected, separate counter, not an error),
  `(PEER_CLOSED,ACCEPT)` (recovered_accepts++; branch #5 — already the
  adapter's narrow recovery `:137-147`, correct as-is),
  `(ACCESS_DENIED,ACCEPT)` (recovered_accepts++ + rejected++ — branches
  #4/#5/#9 recreate the listener before returning; **diverges from wave-2's
  "recover ONLY PeerClosed"**: source proves the listener is alive here, so
  either adopt continue-with-counter or explicitly terminal-classify with
  the divergence recorded — what is not correct is silent break),
  `(BUSY,ACCEPT)` and `(INVALID_ARGUMENT,ACCEPT)` (programming_error++;
  branches #1/#3 leave server untouched; unreachable via safe SDK, so any
  occurrence is a defect signal, not a transport failure).
- `DegradedUnknown` — exactly one state: `(IO,ACCEPT)` pending the §18.1
  probe-or-terminal decision. Record `(status,phase,platform_code)` verbatim.
- `Terminal{reason}` — immutable once set; reasons are canonical triples,
  redacted (no payload/credentials; the endpoint token is public by design,
  §8): `ListenerRecreateFailed{status,phase=LISTEN,platform}` (any
  `LISTEN`-phase accept return), `AcceptCancelStuck` (`CANCEL_STUCK/CANCEL`),
  `ServerPoisoned` (`NOT_CONNECTED/ACCEPT` as first observation),
  `AcceptIoPoisoned` (probe-confirmed or conservatively chosen),
  `WorkerSpawnFailed` (adapter `:133` — accepted channel dropped, listener
  exits; must become a surfaced terminal reason, not a silent break),
  `NativeContractViolation` (SDK-synthetic `Internal` on C `OK`+NULL,
  `server.rs` accept wrapper).

Counters (saturating u64, lock-free atomics): `accepted_sessions`,
`recovered_accepts` (PeerClosed + AccessDenied continues),
`accept_timeouts`, `programming_errors`, each terminal transition recorded
once with its triple. Terminal ⇒ `AgentAccess` enable-state must surface
listener-dead (D12) — canonical endpoint reachability (`ENDPOINT_NOT_FOUND`
on probe connect) is *not* sufficient evidence of worker liveness, which is
precisely the C4 gap (bind success ≠ loop alive).

### 18.4 SDK mapping review (current sources)

`crates/vectoripc/src/error.rs` (hash `9D3F0C84…`): `Status::from_raw`
maps all 0–20 by sys constants with `Unknown(u32)` escape (`:75-88`);
`Phase::from_raw` likewise (`:162-185`); `TransportError::from_native`
preserves `(status, phase, platform_code)` verbatim (`:328-334`);
`is_timeout`/`is_busy` test status only (`:357-365`). No accept-branch
information is lost by the SDK: every row of §18.1 is distinguishable in
Rust except the inherent `(IO,ACCEPT)` ambiguity, which is a C-level
information limit, not an SDK loss. The adapter model-matches only
`(Timeout)` and `(PeerClosed,Accept)` continuations today; all other accept
errors fall into the silent `Err(_) => break` (`:148`) — with health states
above, each break gains its typed reason (spawn failure `:133` included).

### 18.5 Validation & non-claims (wave 2)

Executed: §18.2 probe ×2 PASS (17 checks each, exit 0); full reads of
accept paths `:861-1046`, `map_io_error`, current adapter listener loop;
wave-2 coordinator fixture evidence (47/1, 20/20 reruns, ghost×96) and
fault-tests 462-check suite are **attributed peer evidence, not rerun** here.
Not run: any Cargo test/build, CTest, live Task, browser. Fatal accept
branches #7/#8/#10: source-derived only (no kernel fault injection attempted).
Sole write: this document (§18). Coordinator health/adapter/fixture files
not edited.

*End of wave-2 addendum (§18). §1–§17 stand.*

**§18.3 alignment note (post-publication peer input):** architecture §12.6/D16
landed while this addendum was being written, with health states
`NotStarted/Binding/Listening/Stopping/Stopped/FailedTerminal`, typed
terminal reasons, finite counters, and an `accept_sequence` liveness proof
(bound endpoint ≠ liveness; saturation = exactly 1 kernel pending per §17).
That state machine is compatible with the §18.3 classification: `Listening`
continues per the recoverable rows, `FailedTerminal` carries the §18.3
terminal reasons, and `accept_sequence` is the liveness evidence that
distinguishes a live accept loop from a bound-but-dead listener (cf.
task-audit W2-1 stale `vectoripc_active`). The two open classification
decisions for the coordinator remain (§18.3): `(ACCESS_DENIED,ACCEPT)`
continue-vs-terminal, and `(IO,ACCEPT)` probe-once-vs-conservative-terminal.

---

## 19. Wave-2 delta audit: listener health as landed (2026-12-13, continuation)

Delta against §18: the coordinator health lane has since landed as
`src-tauri/src/vectoripc_server_adapter/health.rs` (SHA-256 `68DCC6A6…` at
audit time; adapter `5D3430C5…`, 725 lines). Coordinator files read-only;
no edits. Findings:

1. **`accept_sequence` implemented (closes the §18/D18 mechanism gap).**
   `acceptor_pass()` is the first statement of every listener-loop pass
   (`vectoripc_server_adapter.rs:221-224`), covering timeout passes (250 ms
   accept), capacity passes (20 ms sleep loop, `:229-235`), recovered
   disconnects, and successful accepts alike. It saturates instead of
   wrapping (`health.rs:195-201`, MAX-boundary test `:295-306`), so a
   wedged loop is distinguishable from an idle one *by comparing two
   samples* — exactly the D16 contract. Residual nuance (task-audit §16,
   concurred): `AgentConnection`/`current()` expose phase only, not the
   sequence, so no consumer yet performs the two-sample liveness
   comparison; `Listening` remains "bound and not known dead" at any single
   sample, including the `join_all` exit window before terminal republish.
   Exposing sequence/progressing, or recording a limitation supersession,
   remains the integration/coordinator decision — mechanism now exists.
2. **Terminal reasons typed and recorded (silent death closed).** Accept
   fallthrough now publishes `TerminalReason::AcceptFailure` with the
   verbatim native `(status, phase, platform_code)` triple
   (`:266-279`); worker-spawn failure has its own reason (`:252`);
   panics publish `WorkerPanic`/`ListenerPanic`. The §18.3 divergences are
   thereby *recorded conservatively*: `(ACCESS_DENIED,ACCEPT)` and the
   recoverable sub-case of `(IO,ACCEPT)` terminal-classify with their triple
   preserved for post-hoc analysis, rather than continuing. Safe direction;
   revisit only with evidence.
3. **Capacity accounting honest.** `capacity_saturated_polls` counts
   20 ms loop polls at capacity, explicitly not distinct refused clients
   (`health.rs:67-68`; adapter comment `:230-231` cites the single kernel
   pending instance from §17). Matches the C pending-instance reality.
4. **Low-severity publication races (new).** `fail()` is check-then-store,
   not a CAS claim (`health.rs:174-190`): concurrent publishers (listener
   `AcceptFailure` vs worker `WorkerPanic` vs panic path) can both pass the
   `Failed` check and interleave fields, yielding a torn
   `(reason, status, phase, platform)` snapshot. `stopped()` has the same
   check-then-store shape against a concurrent `fail()` (`:162-172`).
   Snapshot ordering itself is sound for the single-publisher case
   (fields Relaxed → phase Release; snapshot phase Acquire-first,
   `:125-135`) and counters are documented non-transactional (`:6-7`).
   Impact is diagnostic fidelity only (no control-flow effect: loop exit
   does not depend on the published reason). Fix when convenient: claim
   `Failed` via `compare_exchange(Listening|Stopping → Failed)` before
   publishing fields, or document listener-thread sole-publisher discipline
   for accept reasons.
5. **Fail-closed decoding.** Unknown phase byte → `Failed`, unknown reason
   byte → `ListenerPanic` (`health.rs:19-27,41-52`): future/corrupt values
   fail safe. `Listening` is constructed only after synchronous bind
   succeeds (`:103-104`), so phase alone never claims pre-bind liveness.

Not rerun: fixture suites (59/0/1, 62/0/1 attributed to coordinator/
architecture/task-audit lanes), clippy, live Task, browser. Sole write:
this document.

*End of wave-2 delta (§19).*

---

## 20. Wave-3 addendum: terminal-publication race + DACL bounded lifetime

Inputs: wave-3 reseed (full; coordinator exclusive lane = CAS-hardening of
`vectoripc_server_adapter/health.rs` terminal publication), architecture
§12.10 (D18 closed at observer level; consumer two-sample duty remains),
acceptance eighth/D18 amendments (fixture 62/0/1 attributed, not rerun
here), current `health.rs` (SHA-256 `D78700F5…` at audit time — hash moved
since §19's `68DCC6A6…` while coordinator lane is active; re-verify at
review), current adapter + `agent_bridge.rs` consumer. Canonical
`vipc_win_pipe.c` unchanged (`D387773A…`); §18 taxonomy (incl. executed
`PeerClosed/Accept` reset repro) stands unamended. Session `task=null`;
no settlement claimed. Coordinator files read-only.

### 20.1 The race as landed (precise interleavings)

`begin_stop()` is already a correct single CAS
(`Listening→Stopping`, `health.rs:151-160`). `fail()` (`:174-190`) and
`stopped()` (`:162-172`) are check-then-store sequences over separate
atomics. With concurrent publishers (listener thread `AcceptFailure`/
`RequestedStop` vs worker-reap `WorkerPanic` at adapter `:188,202`, panic
paths `:92,117`), three distinct defects are reachable:

1. **Torn triple:** two `fail()` calls both pass the `!=Failed` check, then
   interleave field stores — snapshot can show reason from publisher B with
   `(status, phase, platform)` from publisher A.
2. **Terminal regression:** `fail()` and `stopped()` both pass their checks,
   then `stopped` stores `Stopped` *after* `fail` stored `Failed` —
   phase regresses `Failed→Stopped`, erasing a failure (the exact hazard
   named in the wave-3 brief §4). Symmetric overwrite possible in the
   other order. The adapter's snapshot-check before `stopped()`
   (adapter `:292`) narrows but cannot close this (TOCTOU).
3. **Incoherent transient snapshot:** fields are stored Relaxed *before*
   the Release phase store; a reader loading phase first (Acquire,
   `:128`) can observe the old phase (`Listening`) together with partially
   rewritten reason/triple, or — after phase flips — a winner's fields
   mid-overwrite by a loser. Consumers mapping phase and reason
   independently (`agent_bridge.rs:362-377`) can thus display a mixed pair.

Severity: diagnostic fidelity + potential Failed→Stopped masking of a real
listener death. No control-flow decision in the adapter consumes these
fields (loop exit is driven by `stop`/`live()`), so this is not a dispatch
safety hole; it is exactly the publication-integrity defect the coordinator
lane targets.

### 20.2 Requirements for the CAS design (audit input to coordinator lane)

Any correct hardening must satisfy, and its tests should assert:

- **R1 single winner:** exactly one terminal claim succeeds, via CAS on one
  atomic word (a dedicated claim byte, or phase+reason packed in one
  atomic). Losers write nothing.
- **R2 claim-before-fields, fail-closed visibility:** claim is CAS'd
  *before* detail fields are written; snapshot loads claim/phase with
  Acquire first and maps claimed-but-not-yet-phased states to the terminal
  phase (never healthy `Listening`), so no stale-healthy read exists
  during the publication window. Transient zero/stale triple under a
  claimed terminal must be documented (phase is the fail-closed signal;
  triple is diagnostic).
- **R3 absorbing terminal, no regression:** transitions only
  `Listening|Stopping → Failed` and `→ Stopped`, first claim wins;
  `Failed`/`Stopped` never transition again in either direction.
  `fail()` must still win over `Stopping` (failure sticky after stop
  requested — existing `begin_stop` intent), i.e. claim CAS accepts from
  both `Listening` and `Stopping` for `Failed`, and from both for
  `Stopped` only if no prior claim exists. `begin_stop`'s existing CAS is
  the pattern to extend, not replace.
- **R4 reason/triple coherence:** reason is either packed in the claim word
  or written solely by the claim winner before the Release phase store;
  snapshot retry (load claim → fields → re-load claim, retry if changed)
  or the R2 claimed-mapping must make a torn pair unobservable.
- **R5 hot path untouched:** counters remain relaxed atomics (saturating
  `try_update` for `accept_sequence`/`capacity_saturated_polls` is already
  correct, `health.rs:195-208`); no locks, no allocation, no blocking in
  worker/accept loops; counters are not part of the claim.

Deterministic test shape (for coordinator lane): barrier-synchronized
threads racing `fail(WorkerPanic, tripleA)` vs `fail(AcceptFailure,
tripleB)` vs `stopped(RequestedStop)` (×N iterations), reader loop asserting
per snapshot: phase never regresses once terminal observed; `(reason,
triple)` always equals exactly one publisher's tuple (modulo the documented
R2 transient); final phase is the first claim's. Single-threaded unit tests
cannot see this class — the barrier shape is the evidence that matters.

### 20.3 Consumer note (two-sample progress, landed)

`agent_bridge.rs:312-344` now consumes `accept_sequence`: `vectoripc_active
= Listening && progressing`, where progressing requires a strictly greater
sequence sampled >250 ms after the stored sample. Correct in shape.
One fragility for integration awareness (not a canonical finding): the
stored timestamp refreshes on *every* `current()` call (`:342`), so a
consumer polling faster than 250 ms continually rebases its own baseline
and may never observe `progressed=true`; the intended cadence is the
once-per-second status leaf. If a future fast poller is added, compare
against the oldest sample or only rebase on progress. This is integration
territory; recorded here because it bounds what `Listening` ≠ progress
means operationally (D16/D18).

### 20.4 DACL and bounded lifetime (canonical, re-verified)

- **DACL lifetime = server-object lifetime.** The current-user SD+ACL are
  heap-owned by `vipc_server` (`vipc_win_pipe.c:365-427`), held until
  `vipc_server_destroy` frees them (`:294-307,846-848`). No other code path
  widens, copies, or persists the descriptor; the SDK exposes no SD
  parameter (§17.4). Misuse-quarantine (§5) leaks at most one server object
  (incl. its SD/ACL) per contract-violating destroy race — bounded, and
  unreachable through the safe SDK's `&mut` ownership.
- **Endpoint lifetime = listener lifetime.** `FILE_FLAG_FIRST_PIPE_INSTANCE`
  singleton (§17.5) ends when the listen handle closes at destroy; a fresh
  bind may then succeed (coordinator fixture rebind/rotation attributed).
  Accepted channels are independent objects with their own lifetimes and
  are unaffected by listener destruction (C contract, `vipc.h:109-114`).
- **Kernel buffering bounded per instance:** 64 KiB in/out pipe buffers per
  created instance (`:443-451`); at any instant ≤1 listen instance exists
  plus product-held accepted channels (≤4 in Task), so kernel-side pending
  data is bounded by ~(4+1)×128 KiB plus in-flight frames — `PIPE_UNLIMITED`
  is a creation cap parameter, never an unbounded queue (§17.5 executed).
- **Health-state lifetime:** fixed atomics only. `accept_sequence` and
  `capacity_saturated_polls` saturate (no wrap-lies); monotonic counters
  `fetch_add` wrap only at 2⁶⁴ (unreachable); `channels_active` is
  RAII-paired (`entered()` → `ActiveChannel` guard `Drop::exited()`,
  adapter `:140-156`) under a ≤4 worker pool, so no drift/underflow in
  correct use. Snapshot is a by-value copy; no allocation in hot paths.
- **SQOS/session:** unchanged from §17.4 — client-set
  `SECURITY_IDENTIFICATION`, server never impersonates, session equality
  enforced at channel construction. No DACL widening is possible from Task
  or SDK layers; any future SYSTEM peer remains an upstream change.

### 20.5 Validation & non-claims (wave 3)

Executed this session: full reads of wave-3 reseed, architecture §12.10,
acceptance D18 amendments, current `health.rs` fail/stopped/begin_stop and
consumer progress logic; hash re-verification (canonical win-pipe unchanged
`D387773A…`; health.rs moved to `D78700F5…` during coordinator lane work —
this audit is a dated snapshot of the pre-CAS state it analyzes).
§18's executed ghost/accept taxonomy (17/17 ×2 runs) stands; canonical
sources unchanged, so no rerun was needed. **Not run:** any cargo/test/
clippy/live/browser (fixture 62/0/1 is coordinator/architecture-attributed).
Sole write: this document. Coordinator health lane not edited — §20.2 is the
audit input to it.

*End of wave-3 addendum (§20).*

---

## 21. Wave-4 addendum: CAS closure verified + H6 harness audit

Inputs: wave-4 reseed (full), wave-3/wave-2/master (read), architecture §5
(H5/H6 normative) + §12.10, acceptance through D18 closure (fixture 62/0/1
attributed), current `health.rs` (SHA-256 `18506884…` at audit time —
coordinator CAS lane landed since §20's `D78700F5…` snapshot), current
adapter + consumer, and coordinator-owned
`tests/vectoripc-server-adapter-fixture/src/h6_sla.rs` (read-only here).
Canonical `vipc_win_pipe.c` unchanged (`D387773A…`); §17/§18 executed
evidence stands. **No builds/tests were run by vipc-audit this wave**
(performance B6 lane active; load discipline) — coordinator 70/0/1 and
architecture/acceptance reruns are attributed, not re-executed. Session
`task=null`; no settlement claimed.

### 21.1 CAS terminal publication: §20 R1–R5 verdict = satisfied

Current design (`health.rs:11-14,192-237` + snapshot `:130-176`): a
sentinel `PUBLISHING_TERMINAL=5` claimed by CAS loop from
`Listening|Stopping` (AcqRel, weak-CAS retry); only the winner writes
reason/native triple (Relaxed), then Release-stores final `Failed`/`Stopped`.
Snapshot loads phase Acquire first, maps sentinel→`Stopping`, and gates
reason/triple on final phase only (zeroed otherwise).

- **R1 single winner ✓** — one CAS claim; losers write nothing.
- **R2 fail-closed window ✓** — during publication observers see
  `Stopping` + redacted fields, never `Listening`, never torn triple.
  (Eventual `Failed` may transiently read `Stopping` for the four field
  stores' duration — nanosecond-scale, and consumers gate "active" on
  `Listening`, so the safe direction holds.)
- **R3 absorbing ✓** — claim rejects `PUBLISHING/Failed/Stopped`;
  `Failed→Stopped` regression and torn-triple interleavings from §20.1 are
  now unreachable. `begin_stop` CAS (`Listening→Stopping`) preserved;
  failure still wins over `Stopping` (claim accepts from both).
- **R4 coherence ✓** — winner-only Relaxed field writes ordered before
  Release phase store; Acquire-first snapshot synchronizes-with it.
- **R5 counters untouched ✓** — relaxed/saturating atomics unchanged.

§19's low-severity publication-race finding is **closed** in current source
(read-only verification; coordinator deterministic tests attributed via
acceptance/architecture reruns).

### 21.2 H6 harness audit: real adapter measures, one alignment weakness

All four cases in `h6_sla.rs` drive the actual `AdapterSession` over real
Windows pipes with a synthetic dispatcher — **not** raw echo. Timing points
verified in source:

- **Revoked listener ≤300 ms** (`:137-173`): 4 authenticated engaged
  channels, generation flipped false, *no* owner shutdown call; asserts
  health phase reaches `Stopped` within 300 ms (3 ms poll), then joins and
  asserts `channels_active==0`. Path exercised: listener exits accept/
  capacity loop on `live()==false`, `join_all` stops workers (250 ms
  `wait_readable` slices), publishes `stopped(GenerationRevoked)`. Max
  262.55 ms /8 is consistent with overlapping 250 ms accept + worker-slice
  remainders. Minor precision note: `Stopped` publishes just before the
  `Server` handle drops at listener-thread exit (ε later) — "gone" is
  phase-observed, not socket-probed; ε is negligible but distinct.
- **Four engaged idle ≤600 ms** (`:110-134`): `channels_active==4` asserted
  pre-timing; revoke+`shutdown()` (stop → listener join → worker joins).
  244.75/260.69 ms matches the 250 ms slice bound. Real adapter timing ✓.
- **Busy dispatch ≤3500 ms** (`:176-222`): synchronization is genuine —
  harness waits for the dispatcher's `entered` flag (set inside dispatch
  before its 2700 ms sleep, `:37-42`), then revokes and times `shutdown()`
  join; post-dispatch liveness check (adapter `:466`) suppresses the reply;
  client thread asserts receive **error** (no stale success). 2700.69 ms ≈
  chosen dispatch remainder + overhead. ✓ real, with the standing caveat:
  the 3500 bound is *conditional on dispatch returning* — 2700 was chosen
  <3500 by construction; production `dispatch_payload` latency is the B4/B6
  measurement, not this fixture's synthetic sleep.
- **Empty idle ≤600 ms — alignment weakness (finding, coordinator lane):**
  `launch()` binds+spawns, then t0 is taken and stop set *immediately*
  (`:94-99`), with no synchronization that the listener thread has entered
  its 250 ms accept wait. Reported p50 0.11 ms / max 0.14 ms is only
  consistent with the thread not yet having run its first `live()` check
  (spawn race), i.e. the harness measures thread-start exit, **not** the
  worst-case blocked-in-accept shutdown path (~250 ms by construction).
  The ≤600 bound still holds by construction (250 ms poll + joins), but
  this case as written does not evidence it. Fix suggestion: gate t0 on
  observed `accept_sequence ≥ 1` (loop entered, imminently inside accept)
  — expected distribution then centers near ~250 ms.

`p95` in `summarize()` (`:80-90`) for n=8/10 resolves to max — labeled as
such in wave-4 reseed reporting; no saturation/p99 claim is made (header
`:1-2` honest). These are local, unsaturated-machine measurements with a
synthetic dispatcher, exactly as the coordinator lane states.

### 21.3 Canonical teardown budget decomposition (why the numbers compose)

`shutdown()` duration ≈ max of concurrently-running remainders, plus
small sequential joins (listener exit overlaps worker drain;
`join_all` runs inside the listener thread before it exits):

| In-flight op at revoke | Bound on remaining time | Source |
|---|---|---|
| Listener blocked in `accept(250)` | ≤250 ms poll remainder (no cross-thread cancel; destroy never races) | adapter `ACCEPT_POLL`; C overlapped wait `remaining_timeout` |
| Worker in `wait_readable(250 slice)` | ≤250 ms + tick (~15.6 ms) | C `PeekNamedPipe` poll (D23) |
| Worker in framed `receive` | ≤3000 ms op deadline; timeout ⇒ poison that channel only | C single-deadline `io_exact`; §18 |
| Worker in `send` (incl. blocked on full pipe buffer) | ≤3000 ms + 25 ms cancel-settle; timeout ⇒ poison | C `finish_pending_io` settle, `vipc.h:29` |
| Worker in dispatch callback | **unbounded at adapter layer** (synchronous join; no detach by design) | adapter `channel_loop` dispatch + post-dispatch `live()` `:466` |
| Oversize drain in progress | ≤ receive deadline (same budget; mid-drain failure poisons) | C drain loop §2.5 |

So idle/revoked ≤600 and listener-gone ≤300 compose from the 250 ms polls
with overlap; busy ≤3500 composes iff dispatch returns within ~3.5 s of
revoke. The fixture's busy case proves the * mechanics* (revoke during
dispatch ⇒ join waits, reply suppressed, no detach) at 2700 ms; it cannot
prove the bound for production dispatch latency.

### 21.4 Untested cancellation/timeout cases (canonical + adapter)

1. **Dispatch overrun:** synthetic dispatch sleeping >3500 ms (e.g. 10 s)
   during disable — shutdown necessarily waits (correct no-detach
   semantics) and would exceed H6-busy; no fixture case asserts
   wait/no-stale-reply at over-budget durations. Bound is conditional;
   label it so wherever quoted.
2. **Blocked send at shutdown:** client stops reading; 128 KiB response
   fills the 64 KiB pipe buffer; worker sits in overlapped `WriteFile`
   until its 3000 ms deadline + 25 ms settle, then poisons. Adapter-level
   shutdown-during-blocked-send is untested (C-level timeout machinery is
   upstream-tested per release notes, attributed §11).
3. **Blocked receive/trickle at shutdown:** partial-frame worker bounded by
   assembly deadline (§17.6/§18 executed at C level); adapter-level
   revoke-during-trickle join timing untested.
4. **`CANCEL_STUCK` branches** (accept cancel unsettled; channel I/O cancel
   unsettled): source-derived classification only (§18.2) — not forceable
   without kernel fault injection; adapter shutdown design avoids the
   accept-cancel path entirely (join waits out the poll instead of
   cancelling), which is why H6 doesn't depend on it.
5. **Oversize drain racing shutdown:** `BUFFER_TOO_SMALL` drain +
   `INVALID_FRAME` reply while generation revokes mid-drain — C semantics
   executed at transport level (fault-tests, attributed); adapter-level
   composition untested.
6. **Empty-idle alignment** (§21.2): worst-case blocked-in-accept phase not
   exercised by the current harness timing point.

### 21.5 Validation & non-claims (wave 4)

Executed this session: full reads (wave-4 reseed; `h6_sla.rs` complete;
current `health.rs` CAS/snapshot; adapter shutdown/listener/worker-pool
paths; architecture §5 + §12.10; acceptance D18 amendments); hash
re-verification (canonical unchanged; health/adapter/harness hashes noted
at audit time — coordinator lanes are live, re-verify at gates).
**Not run:** any cargo/test/clippy/build/live/browser (coordinator
70/0/1, architecture/acceptance 62/0/1 reruns attributed; performance B6
lane active — no concurrent load added). Sole write: this document.

*End of wave-4 addendum (§21).*

---

## 22. 15 ms `wait_readable` bottleneck: prefetch feasibility (proposal only)

**Status discipline:** this section is a *feasibility investigation*, not an
implementation in any shipped tree. Architecture §12.14 already adjudicated:
overlapped prefetch is **not ratified** for the Task vendor tag/release;
patching the pinned vendor copy locally would fork the digest-verified
`daf0d4f` pin. The prototype below was built and measured **only** as a temp
copy under `%TEMP%\openfork\vipc-prefetch-proto\` (upstream `vector-ipc/`
tree, Task pinned vendor, and coordinator files untouched; canonical
`vipc_win_pipe.c` SHA-256 still `D387773A…`). No speedup is claimed for Task;
the Task adapter's 250 ms slices dwarf the effect (architecture §12.14
interim: none). Session `task=null`; no settlement claimed.

### 22.1 Root cause (canonical, verified)

`vipc_channel_wait_readable` (`vipc_win_pipe.c:1182-1277`): loop of
`PeekNamedPipe` → if none available and deadline remains,
`Sleep(min(remaining, VIPC_READABLE_POLL_MS=2))` (`:1231,1262`). Source
comment (`:1252-1260`) states `Sleep` rounds to the 15.625 ms system timer
tick; upstream readiness bench measured wake median 6.7–8.2 ms / p95
14.1–15.0 ms at 0.104 % of one core idle (decision D23, attributed §11 —
not rerun). Exit semantics to preserve: timeout consumes no bytes and
leaves the channel synchronized (`:1265-1271`); any other failure poisons;
`read_busy` slot shared with `receive` (`:1204` vs `:1386`).

### 22.2 Prototyped mechanism (variant A: per-call cancel)

Hybrid, contained in `vipc_win_pipe.c` only (~110 lines changed in temp
copy; no ABI/wire/header change — `vipc_channel` is opaque):

1. **Prefetch buffer check:** if a previously prefetched byte is buffered,
   return `OK` immediately.
2. **Peek fast path (unchanged):** `PeekNamedPipe` once — if bytes
   available, `OK` with nothing consumed; if deadline already exhausted
   (incl. `timeout_ms==0`), `TIMEOUT` with *no* overlapped op issued —
   preserving exact 0 ms non-destructive semantics.
3. **Event-driven block:** issue overlapped 1-byte `ReadFile` into a
   channel-owned `prefetch_byte` (sets `read_pending`), wait on the
   existing manual-reset `read_event` for the remaining deadline.
   Completion with 1 byte → buffer it (`prefetch_len=1`), return `OK`.
   Completion error → `map_io_error(..., WAIT_READABLE)`; zero-byte
   completion → `PEER_CLOSED/WAIT_READABLE`. Sleep-poll loop eliminated.
4. **Deadline expiry:** `CancelIoEx` this op only, settle ≤25 ms
   (`VIPC_CANCEL_SETTLE_MS`, same pattern as `finish_pending_io`
   `:613-653`): settled-aborted → clear `read_pending`, return `TIMEOUT`
   (non-destructive, nothing consumed); settled-with-byte (data landed
   during settle) → buffer byte, return `OK` (byte never lost);
   settled-with-error → mapped status; **not settled → `CANCEL_STUCK`
   phase `CANCEL` + poison/abort** (newly reachable from `wait_readable`;
   mirrors the existing catastrophic path, `OVERLAPPED` storage stays
   attached for destructor quarantine — no UAF).
5. **Buffered receive:** `io_exact` read path drains `prefetch_byte`
   before issuing any `ReadFile` (works for header, payload, and the
   `BUFFER_TOO_SMALL` drain legs unchanged). `read_busy` ownership,
   `read_pending` quarantine in destroy, and poison rules are otherwise
   untouched. A concurrent send-side poison while a prefetch wait blocks
   surfaces as a read completion error on the closing handle (terminal
   path above) — bounded, never a hang beyond deadline+settle.

**Variant B (held pending across calls)** — discussed, *not* prototyped:
keep the overlapped prefetch pending across `wait_readable` slices instead
of cancelling per slice. This avoids cancel churn in the adapter's 250 ms
slice pattern, but holding `read_pending` while releasing `read_busy`
breaks the native slot invariant (a concurrent `receive`'s `io_once` would
`ZeroMemory` the in-flight `OVERLAPPED`), and every idle destroy would hit
the quarantine-leak path unless destroy itself gains cancel+settle
semantics (blocking destructor). That is a genuine state-machine/contract
change requiring a new decision superseding D23 — architecture §12.14's
concern stands. Variant A is the only version that preserves today's
contract shape; its cost is one cancel cycle per idle slice (settle wait
returns on abort completion, not the full 25 ms cap — idle-CPU re-bench
still required, see §22.4).

### 22.3 Measured A/B (same harness, both variants, 2 runs each)

Harness: in-process client thread sends sequenced 4-byte frames after
LCG-random 0–30 ms `Sleep`s; server thread times per-frame *wake lag* =
`wait_readable` return − send-completion timestamp (QPC, matched by
correlation), n=200/run; no `timeBeginPeriod` in either binary (default
15.625 ms timer resolution makes the tick effect visible — same conditions
both variants). Commands: `cl` builds of identical `measure.c` against
canonical sources vs temp variant source, both exit 0; runs exit 0.

| Variant | Run | Median wake lag | p95 | Max |
|---|---|---:|---:|---:|
| Canonical poll | 1 | 14,745 µs | 15,771 µs | 16,088 µs |
| Canonical poll | 2 | 14,941 µs | 15,584 µs | 15,940 µs |
| Prefetch (temp copy) | 1 | 3 µs | 14 µs | 55 µs |
| Prefetch (temp copy) | 2 | 4 µs | 12 µs | 36 µs |

Correctness checks passed identically on both variants (each run):
sequenced receive integrity through the wait path (incl. split
1+31-byte header consumption in variant), 60 ms timeout slice
non-destructive + channel open, `wait(0)` immediate `TIMEOUT` with no data
(<50 ms bound asserted) and `OK` when data present, peer-close during wait
→ `PEER_CLOSED/WAIT_READABLE` + `is_open()==0`.

**Honesty caveats:** (a) canonical median here (~14.9 ms) exceeds upstream's
cross-thread bench median (6.7–8.2 ms) because in-process `Sleep`-delayed
senders phase-lock to the same timer tick as the poller — absolute values
are harness artifacts; the *delta* (tick quantization eliminated) is the
finding, consistent with D23's own analysis. (b) First harness iteration
measured wait-duration including sender delay (medians ~15–16 ms both
variants, p95 tail 45.6→31.1 ms) and was discarded for the lag harness
above. (c) Idle CPU of variant A cancel cycles was **not** measured;
upstream's 0.104 %-core poll envelope is the comparison target for any
adoption bench. (d) This is an in-process same-machine measurement, not
cross-process Task fixture evidence.

### 22.4 Edge tests required upstream (before any ratification)

1. Prefetched byte integrity: header split 1+31, payload split, zero-length
   payload frame immediately after a prefetched byte.
2. Deadline-boundary capture: byte arriving during the 25 ms settle window
   ×1000 — buffered, `OK`, no loss/duplication (sequence-verified payloads).
3. Timeout slice ×1000 idle: non-destructive every time; idle CPU vs poll
   baseline envelope (0.104 % core) re-benched; cancel-cycle latency noted.
4. `timeout_ms==0` with/without data (peek path only; assert no overlapped
   op issued — e.g. timing <1 ms and no settle delay).
5. Peer close during overlapped wait, during peek, and during settle —
   `(PEER_CLOSED, WAIT_READABLE)` + `is_open()==0` each time.
6. `BUSY` matrix: wait∥receive, wait∥wait, receive∥wait → immediate
   `BUSY(6)`, channel unpoisoned, blocked op completes.
7. Destroy during pending prefetch (contract-violation path): quarantine,
   no UAF, handle-count stable (fault-injection timing; may need test seam).
8. Send-side poison racing a blocked prefetch wait: terminal error within
   deadline+settle, no hang, no resurrection.
9. Trickle after prefetch: first byte prefetched, rest stalls → framed
   `receive` deadline ⇒ `TIMEOUT` + poison (bounded, §17.6 semantics).
10. `BUFFER_TOO_SMALL` drain consuming a prefetched first byte, next frame
    synchronized (sequence check).
11. `CANCEL_STUCK` reachability: black-box unforceable without kernel fault
    injection — classify source-derived; if upstream wants coverage, an
    internal test seam (injectable settle timeout) is a separate decision.
12. Soak: 100k wait/receive cycles mixed timeout/ready/close, handle count
    stable, no leaked pending ops (mirrors existing stress gates).

### 22.5 Ownership recommendation

- **Upstream `vector-ipc`** owns the change (new decision superseding D23,
  patch release e.g. 0.1.4 with release note documenting the newly reachable
  `CANCEL_STUCK` from `wait_readable`); `fault-tests` lane owns §22.4 tests
  in `transport_faults.c`/`readiness_stress.c`; `rust-sdk` verifies no API
  change needed; `sys-build` re-vendors + re-hashes; coordinator re-pins
  Task-local vendor (Stage B) only after a tagged upstream commit.
- **Never** patch Task's pinned vendor copy directly (fork of the
  digest-verified pin — architecture §12.14), and no Task interim workaround
  (250 ms adapter slices dwarf the tick; no `timeBeginPeriod`, no busy-poll).
- Acceptance bar for any future adoption: §22.4 suite + idle-CPU bench vs
  the 0.104 % envelope + CTest + Task fixture reruns on the new pin (§12.14).

### 22.6 Validation & non-claims (this investigation)

Executed: canonical source root-cause read; temp-copy variant build (MSVC,
exit 0, warnings-as-errors not applied to prototype); A/B harness builds
exit 0; 2 runs/variant with lag table above; all correctness checks PASS
on both. Not run: upstream test suites against the variant, idle-CPU bench,
cross-process measurement, any Task cargo/fixture run. **No implemented
speedup exists in any tree** — upstream, vendor, and Task sources are
byte-unchanged by this investigation (hashes §22 header). Sole repo write:
this document.

*End of wave-5/prefetch addendum (§22).*

---

## 23. Independent review: coordinator event-readiness POC (2026-12-13)

Scope: read-only audit of detached worktree `vector-ipc-readiness-poc`
(HEAD `daf0d4f`, SHA-256 of `src/platform/win/vipc_win_pipe.c`
`D8BB0327…FE0` verified identical to coordinator report; diff = 3 files:
win_pipe.c, readiness_stress.c, readiness_idle_bench.c) against its
notebook `docs/READINESS_EVENT_POC_2026-12-13.md` (read in full),
coordinator handoff (read in full), canonical §18 taxonomy, and my §22
temp-copy prototype. No POC/vendor/Task files edited; sole write is this
document. Session `task=null` — no settlement claimed.

### 23.1 Implementation audit (exact diff)

Design matches §22 Variant A with four deliberate differences, all assessed:

1. **Slot:** `uint8_t prefetched_byte; int prefetched_valid;` embedded in
   the heap channel struct (plain int, not Interlocked — correct: only
   reader-side ops under `read_busy` touch it; `is_open()` never reads it).
   My prototype used a `volatile LONG` counter — equivalent under the slot
   invariant; POC's bool is the cleaner encoding.
2. **Timeout-retain semantics (POC ≠ mine, POC preferred):** on deadline,
   POC cancels + settles (≤25 ms); a byte completing during settle is
   retained (`prefetched_valid=1`) but the call still returns `TIMEOUT`.
   Mine returned `OK`. POC is stricter and matches the header contract
   ("no bytes became readable *before the deadline*", `vipc.h:155-157`):
   the byte arrived after the deadline, so `TIMEOUT` is truthful, and the
   next wait/receive consumes the buffered byte exactly once. The Task
   adapter's slice loop (timeout → continue → wait → receive) is agnostic
   to the distinction. **Adopt POC semantics.**
3. **Poison-check ordering:** POC checks handle/poisoned before the slot
   (existing loop head), mine checked the slot first. POC order is safer
   under concurrent send-side poisoning. Adopt POC's.
4. **Wait-failure path:** POC cancels+settles then returns `IO` with the
   wait error, relying on the common exit poison (no explicit abort in the
   helper); mine aborted inline. Equivalent end state, POC cleaner.

Contract preservation, point by point:

- **`ERROR_NOT_FOUND` winner:** `CancelIoEx` FALSE+`NOT_FOUND` (op already
  completed) does **not** set poisoned; the settle wait then observes the
  completion event and `GetOverlappedResult` retrieves the byte → retained,
  `TIMEOUT` returned. Correct per Microsoft semantics (cancel does not wait;
  `GetOverlappedResult` determines the result). No lost wakeup: the
  peek→issue gap is covered because the overlapped read itself observes
  buffered data.
- **Exactly-once:** the byte is kernel-copied into `prefetched_byte` only
  via a retrieved completion (sync, evented, or settle-captured);
  `prefetched_valid` is set only on retrieved 1-byte completions and cleared
  only by the `io_exact` drain (`win_pipe.c` POC `+725` region: drain at
  entry, `offset=1`, before any `ReadFile`). No other clear path exists;
  destroying the channel with a buffered byte discards it with the dying
  stream — never replayed on a new channel.
- **25 ms settle + quarantine:** unsettled cancel ⇒ `read_pending` stays 1,
  poisoned + abort, `CANCEL_STUCK`/`CANCEL` returned; destructor
  quarantines (leaks) the object — and because `OVERLAPPED` *and* the
  destination byte are co-located in that single allocation, the kernel's
  outstanding pointers remain valid forever: **no UAF by construction**,
  same argument as canonical `finish_pending_io` (§6.2). Settled paths
  clear `read_pending` before every return.
- **Logical nondestructiveness:** peek fast-path unchanged (0 ms and
  already-available cases never issue an overlapped op — verified by
  harness checks below); timeout returns leave the channel synchronized
  with at most one byte privately buffered, invisible to the public frame
  stream. `read_busy` still serializes wait/receive; `BUSY` remains
  immediate and non-poisoning.
- **`CANCEL_STUCK` newly reachable from `wait_readable`:** true, rare
  (requires a cancel that does not settle in 25 ms — the same exposure
  class `receive`/`send` already carry), documented in POC notebook and
  here. SDK already maps status 8 (`error.rs`); adapter treats any
  non-timeout wait error as channel-terminal, which matches the C
  exit-poison for this status. Header doc comment should record it at
  release time (comment-only; no ABI change).
- **D23 supersession:** POC tree leaves `docs/DECISIONS.md` D23 text
  untouched (3-file diff) — correct for an isolated POC, but an upstream
  merge **must** add the superseding decision record (poll rationale →
  event rationale + timeout-retain + `CANCEL_STUCK` reachability) or the
  tree will carry contradictory normative text.

Minor telemetry note (non-blocking): on the settle path, a
`GetOverlappedResult` failure with a non-abort error during a *timeout*
return is masked into `TIMEOUT` (platform=`ERROR_SEM_TIMEOUT`); the real
error surfaces on the next wait via the peek path. No safety impact;
upstream may prefer mapping settle errors (except `ERROR_OPERATION_ABORTED`)
through `map_io_error` even on the timeout branch.

### 23.2 Independent execution (this audit)

Compiled the POC `vipc_win_pipe.c` (with POC-tree core sources) in temp
 against my §22 harness (public API only) and ran it: **exit 0** —
wake lag (send-completion→wait-return, QPC, n=200): **median 5 µs, p95
31 µs, max 201 µs**, vs canonical poll in the same harness 14,745–14,941 µs
median (phase-locked in-process caveat §22.3 applies to the canonical
absolute; POC numbers align with coordinator's cross-thread bench
0.023 ms median). All correctness checks PASS on POC source: sequenced
frame integrity through prefetch (1+31 split), 60 ms timeout slice
non-destructive, `wait(0)` immediate-timeout and ready cases, peer-close
→ `(PEER_CLOSED, WAIT_READABLE)` + `is_open()==0`.

Attributed (not rerun by vipc-audit): coordinator matched 121-wake A/B
(p50 7.992→0.023 ms), 300 s idle 5×60 s within 2 % CPU, 192-frame
adversarial cancel stress, `npm test` 12/12 CTest + package consumers —
as recorded in the POC notebook. Slice-cadence cancel-cycle CPU (adapter
250 ms timeout slices under Variant A) remains unmeasured by both POC
bench (single long waits) and this audit; §22.4 test 3 stands as the
upstream acceptance item.

### 23.3 Verdict

**POC implementation: CORRECT under audit — no UAF, byte loss, replay,
slot-ownership, or phase-mapping defect found.** The mechanism is safe to
adopt *upstream* as a patch release subject to: (1) D23-superseding decision
record + header-comment note for `CANCEL_STUCK` reachability and
timeout-retain semantics; (2) slice-cadence idle-CPU bench vs the 0.104 %
envelope (§22.4 #3); (3) full canonical suite on the final source
(coordinator-attributed PASS to be re-run by fault-tests/acceptance at
adoption). **Not certified for Task vendor adoption**: that additionally
requires the §22.5 chain (upstream tag → sys-build re-vendor/re-hash →
Stage B pin → B6 parity). Task shipped behavior is unchanged by this POC;
default-OFF/legacy-default and NOT CERTIFIED verdicts are unaffected.
Distinction preserved: POC correctness ≠ release certification ≠ Task
speedup (300 s adapter-slice idle and B6 parity still owed).

*End of wave-5/POC review (§23).*

**§23 erratum (architecture §12.16 nuance, concurred):** in the settle path,
a `CancelIoEx` failure other than `ERROR_NOT_FOUND` sets `poisoned=1`
directly, yet the timeout branch still returns `VIPC_ERR_TIMEOUT` — so
`is_open()==0` can accompany a `TIMEOUT` return, contradicting the header's
"timeout leaves the channel open/synchronized" sentence for that rare
sub-case. Consumers must check `is_open()` after any wait return (cheap,
already the documented discipline §12.6), and upstream should either map
that sub-case to `IO`/`CANCEL_STUCK` or document the exception at release.
Architecture §12.16's ordered adoption chain (upstream commit/docs →
vipc-audit/security cancel review → new-tag CTest → vendor re-pin → B6
parity) and acceptance list otherwise match §23.3 exactly.

**§24 Source-safety revision (BF5 supersedes D8BB):** coordinator fix
verified read-only — new SHA `BF5E7D79…1B94` (hash recomputed, matches
claim; diff vs canonical now +149/−16 in win_pipe.c). The §23 erratum
(non-`NOT_FOUND` `CancelIoEx` failure poisoning yet returning `TIMEOUT`)
is **fixed**: unexpected cancel error is saved to `cancel_error`, the
settle wait completes *before* any return (kernel still owns `OVERLAPPED`
+ prefetch destination until then), and only then does the helper return
terminal `VIPC_ERR_IO`/`PHASE_CANCEL` with the saved platform code — the
outer exit poisons fail-closed. No path now returns `TIMEOUT` on a
poisoned channel: `TIMEOUT` requires `cancel_error==ERROR_SUCCESS`
(cancel accepted or `ERROR_NOT_FOUND` already-completed winner, both
leaving `poisoned` untouched); unsettled settle still returns
`CANCEL_STUCK` with `read_pending` left set for quarantine. If both the
wait and the cancel fail unexpectedly, `IO/PHASE_CANCEL` (cancel error)
takes precedence over the wait error — terminal either way. Independent
execution this session (BF5 source compiled in temp vs §22 harness):
exit 0, wake lag median 6 µs / p95 24 µs / max 139 µs (n=200), all
correctness checks PASS (split integrity, 60 ms slice non-destructive,
`wait(0)` semantics, peer-close phase). Buffer lifetime unchanged:
`prefetched_byte` + `read_overlapped` co-located in the heap channel,
stable addresses under settle/quarantine. Newly reachable `CANCEL_STUCK`
from `wait_readable` remains as §23 stated (contract-version gated at
upstream release). Coordinator-attributed post-fix `npm test` 12/12 +
package consumers PASS not rerun here. Verdict otherwise unchanged:
POC correct; upstream adoption gates (D23 supersession record, header
note, slice-cadence idle-CPU bench, final-source suite) and the
tag→re-vendor→Stage B→B6 chain still stand. Task pin `D387773A…`
unchanged; no release/default change.

---

## 25. Wave-4 continuation: slice-cadence CPU + POC test-coverage audit

Executed this session (temp builds only; canonical/POC/Task trees
untouched; `task=null`, no settlement claimed):

**Slice-cadence idle measurement** — same harness both variants: 120 ×
`vipc_channel_wait_readable(250ms)` timeout slices (Task adapter cadence),
thread CPU via `GetThreadTimes`, wall via QPC:

| Variant | Timeouts | Wall | Thread CPU | % 1 core |
|---|---:|---:|---:|---:|
| Canonical poll | 120/120 | 29.999 s | 62,500 µs | 0.208 % |
| POC BF5 prefetch | 120/120 | 31.286 s | 0 µs (<1 timer quantum) | <0.05 % (bound) |

Both exit 0, channel open after all slices. Two findings: (1) at slice
cadence the prefetch cancel cycle is **not** a CPU liability — below one
15.625 ms CPU quantum over 31 s, vs poll's 4 quanta (0.208 % ± quantum);
both are far inside the 2 % budget, so the §22.4 #3 acceptance item is
answered at this cadence (long-wait 300 s bench remains coordinator's).
(2) **Settle overshoot:** POC slices run ~260.7 ms vs the requested 250 ms
(+10.7 ms/slice average — cancel-completion latency after deadline), wall
31.286 s for 120 slices. This matches the POC 300 s bench's max deviation
(+13.895 ms on 60 s waits) and is benign for budget-checked loops (adapter
recomputes elapsed at loop top), but `wait_readable` timeout semantics now
read "deadline + settle (≤25 ms cap)" on the timeout path — worth one line
in the upstream release note alongside §23's contract items.

**POC test-coverage audit** (`tests/readiness_stress.c` diff vs canonical,
read-only): the new `test_wait_timeout_vs_delivery_race` (192 frames,
64 forced pre-send 1 ms timeouts, 38 delayed-send 25 ms races) asserting
exact correlation/content order, `WAIT_READABLE` phase, `is_open` through
timeouts, zero-timeout repeated waits, and exactly-once drain
(empty-pipe `wait(0)` must time out after drain) covers §22.4 items
#1 (split integrity), #4/#5 partially (#2 settle-window capture is
probabilistic — delayed sends race the cancel path but the exact
settle-window microsecond is not deterministically forced), #6 via
pre-existing `test_reader_slot_busy`. Still uncovered in POC suite:
destroy-during-prefetch quarantine (#7), send-poison racing a blocked
prefetch (#8), `BUFFER_TOO_SMALL` drain starting from a prefetched byte
(#10), slice-cadence CPU (measured here instead), `CANCEL_STUCK`
(black-box unforceable, source-derived §23). None of these gaps blocks the
§23 correctness verdict; #7/#8/#10 are the recommended upstream additions
before a release tag.

*End of wave-4 continuation (§25).*

---

## 26. Wave-6 review: A47 late-settle classification + cancel-fault shim

Read-only audit of detached POC at SHA-256 `A47B7BF1…C13F` (recomputed,
matches claim; HEAD `daf0d4f`; diff vs canonical: win_pipe.c +156/−17,
CMakeLists test registration, readiness_stress +131, new
readiness_cancel_faults.c + readiness_slice_bench.c, both docs read in
full). Coordinator files unedited; sole write is this document.
Session `task=null`; no settlement claimed.

### 26.1 Late-settlement classification (the A47 delta vs BF5)

Verified in `wait_overlapped_first_byte` settle tail: after settle +
`GetOverlappedResult`, classification is now kernel-result-first —

- `cancel_error != SUCCESS` (unexpected `CancelIoEx` failure) →
  `IO/PHASE_CANCEL` with saved platform code, outer exit poisons.
  Precedence over a simultaneously-late peer error is explicit
  (contract-draft matrix) and safe: both branches are terminal+poison;
  only the reported cause differs.
- `did_timeout && !ok && io_error != ERROR_OPERATION_ABORTED` →
  `map_io_error(io_error, WAIT_READABLE)`: late `BROKEN_PIPE` →
  `PEER_CLOSED`, `ACCESS_DENIED` → `ACCESS_DENIED`, both terminal —
  **never reusable `TIMEOUT`** (this closes the BF5-era masking noted in
  §23; previously any settle error collapsed to `TIMEOUT`).
- `did_timeout && ok && done==0` → `PEER_CLOSED` (EOF zero-progress,
  consistent with `io_exact`).
- `ABORTED` (or successful cancel) → reusable `TIMEOUT/WAIT_READABLE`,
  byte retained iff `done==1` (then `TIMEOUT` still returned per §23
  retained-byte semantics; next wait sees it via slot).
- Unsettled after 25 ms → `CANCEL_STUCK/CANCEL`, `read_pending` left set,
  abort + quarantine — unchanged from BF5.

No hidden misclassification found: every settle outcome maps to exactly
one contract-draft matrix row, phases are `WAIT_READABLE` for kernel
completion errors and `CANCEL` only for cancel-operation failures, and
`platform_code` is preserved from the actual `GetLastError` in all
terminal branches (the old BF5 timeout-masking of platform codes is gone
except the genuine `ERROR_SEM_TIMEOUT` timeout return).

### 26.2 Shim fidelity (`tests/readiness_cancel_faults.c`)

The five-mode shim is test-TU-only (`#define` around `#include` of the
production `.c`, `#undef` after; no production hook, no shipped-code
change — verified by reading the TU and the CMake diff scope). Fidelity
per mode: (1) real cancel performed, API result lied to `ACCESS_DENIED` —
production settle-first then `IO/CANCEL` ✓; (2) real cancel + lied
`NOT_FOUND` → reusable `TIMEOUT`, channel open, exact frame after ✓;
(3) cancel genuinely withheld → real unsettled kernel op exercises the
25 ms settle timeout → `CANCEL_STUCK` + quarantine (channel object leaked
in the test process by design; assertions on `is_open==0` and next-call
`NOT_CONNECTED` hold) ✓; (4)/(5) real completion consumed, then error
reclassified to `BROKEN_PIPE`/`ACCESS_DENIED` — this tests *classification
logic* faithfully but not natural kernel generation of those codes
(covered separately by peer-close/abrupt-exit tests in readiness_stress).
One interception-scope note: mode is consumed via atomic exchange on the
first `CancelIoEx` after arming (test asserts exactly one interception),
so earlier/later unrelated cancels cannot alias — sound.

### 26.3 Independent execution (this audit, temp builds only)

- Cancel-fault suite compiled from POC sources in temp: **PASS ×3 runs**
  (`injected=5`, exit 0 each) — modes 1–5 classify exactly as §26.1.
- Wake harness vs A47 source: **median 6 µs, p95 19–108 µs, max 44–201 µs**
  (n=200, 2 sequential runs; one apparent failure was my harness's fixed
  endpoint colliding across parallel runs — rerun sequentially PASS),
  correctness PASS (split integrity, slice non-destruction, `wait(0)`,
  peer-close phase). Coordinator-attributed (not rerun): npm test 13/13,
  192-frame stress, 121-wake A/B, 300 s idle, 960-slice cadence — whose
  +11.5 ms mean overshoot corroborates §25's +10.7 ms slice measurement,
  and whose raw-cycle ABBA is correctly *not* converted to time/percent.

### 26.4 Verdict

**Concurrence, no substantive defects found.** A47 correctly linearizes
late kernel results: `ABORTED` ≡ reusable timeout, everything else
terminal with preserved phase/platform, cancel failures fail-closed after
settle, unsettled operations quarantine with stable co-located storage.
Contract-draft matrix matches code row-for-row (sole precedence choice:
unexpected-cancel-error outranks a simultaneous peer-close cause — both
terminal, documented). Stage B / release status unchanged: **RESEARCH
ONLY** — upstream commit + D23-supersession + header contract note +
slice-CPU acceptance (§25) remain gates; Task pin `D387773A…` untouched,
no vendor adoption, NOT CERTIFIED.

*End of wave-6 review (§26).*

---

## 27. Adversarial prefetch cases executed vs A47 (wave-6 continuation)

Temp-built harness against POC A47 sources (POC tree untouched), 2 sequential
runs, identical results, exit 0 both. Closes §22.4 items #10, #7, #8
(executably, at C level):

- **A. Drain-through-prefetch:** waiter blocked in overlapped prefetch
  (150 ms head start), client sends 100-byte frame → wait `OK`; undersized
  receive (cap 10) returns `BUFFER_TOO_SMALL` with required=100, got=0,
  channel still open; next frame (`done`, corr 42) receives byte-exact.
  The prefetched first byte is consumed by the drain's header read exactly
  once; stream stays synchronized.
- **B. Destroy during pending prefetch:** waiter blocked in
  `wait_readable(5000)`; main thread destroys the channel (contract-
  violation path). Waiter terminates promptly with
  `(13 PEER_CLOSED, phase 11 WAIT_READABLE, platform 109 BROKEN_PIPE)` —
  handle close completes the overlapped read as broken pipe; no crash, no
  hang. Object quarantined by the destructor's unsettled-io check
  (leaked by design in this misuse path; process exits cleanly).
- **C. Send-poison race:** waiter blocked in prefetch; writer thread sends
  a 16 MiB frame (blocks on full pipe buffer, peer not reading); peer
  destroyed mid-send → writer fails `PEER_CLOSED(13)`, waiter returns
  `PEER_CLOSED(13)` phase `WAIT_READABLE`, `is_open()==0`, both threads
  terminate <4 s. Send-side poison correctly wakes/fails the blocked
  reader-side prefetch with a terminal mapped status — no hang, no
  resurrection.

Coverage status after this + §25/§26: §22.4 items #1–#6, #10, #12(partial,
192+200+200 frames this audit lineage) executed; #7 exercised above in its
destroy-completes-as-broken-pipe form (true kernel-unsettled quarantine
remains shim-only, fault-tests mode 3, whose handle-close teardown means
pre-drop quarantine assertions are not directly exercised — held-handle
variant still recommended upstream); #8 exercised above; #9 trickle-after-
prefetch executed at C level in §17/§18 lineage; #11 `CANCEL_STUCK`
black-box unforceable (source-derived). Slice CPU (§25) and settle-window
capture (POC 38 delayed cases + §26 shim) complete the matrix except the
noted held-handle quarantine variant.

*End of wave-6 continuation (§27).*

---

## 28. Wave-7 review: `finish_pending_io` terminal classification (A43F)

Read-only review of the coordinator's additional patch in the detached POC
(current SHA-256 `A43F311A…196DE6D`, recomputed; supersedes A47 for this
function). Task vendor (`D387773A…`) untouched. Builds/tests for these
latest edits had **not** been run by any lane before this audit; executed
below in temp only. Sole write: this document.

### 28.1 Branch audit vs canonical `finish_pending_io`

Canonical settle-success returned blanket `TIMEOUT` (poisoning the channel
but reporting a benign timeout even when `CancelIoEx` failed unexpectedly
or the completion itself carried a terminal error). Patched settle tail
(current POC `win_pipe.c:632-663`), in order:

1. **Settle first, classify second** — retrieval via `GetOverlappedResult`
   into a *local* count (`ignored`), never `*bytes_done`, before any
   return; `read_pending` cleared only after the event signals. Kernel
   ownership of `OVERLAPPED` + payload buffer is respected on every path,
   including the unexpected-cancel-error path (error saved, settle still
   awaited ≤25 ms). Unsettled ⇒ unchanged `CANCEL_STUCK/CANCEL`,
   `read_pending` left set, destroy quarantines the co-located allocation.
2. **Poison always (framed ops):** `poison_channel` runs before every
   settle classification return — correct for receive/send, whose timeout
   contract is destructive. No `TIMEOUT`-on-live-channel remains.
3. **`cancel_error` precedence:** unexpected `CancelIoEx` failure →
   `IO/PHASE_CANCEL` with saved platform code (mirrors the wait-helper
   rule §24; deliberate phase change, both outcomes terminal+poisoned).
4. **Zero-byte completion:** phase-discriminated exactly as `io_exact`:
   write phases → `IO/ERROR_WRITE_FAULT`, read phases →
   `PEER_CLOSED/ERROR_BROKEN_PIPE`. (Write zero-progress cannot be
   injected by the current shim — source-derived verdict for this branch.)
5. **Late completion errors:** non-`ABORTED` → `map_io_error` under the
   *caller* phase (`BROKEN_PIPE→PEER_CLOSED`, `ACCESS_DENIED`, other→`IO`);
   genuine `ABORTED` or completed-with-bytes → `TIMEOUT`/caller phase +
   poison. Kernel-result-wins linearization matches the wait contract.
6. **No buffered replay:** settle bytes land in the caller's buffer but are
   never exposed — every settle return is an error, `*out_payload_size`
   stays 0 (framed test asserts), channel is poisoned, and the prefetch
   slot is never set from the framed path. Fast-path (OBJECT_0) and
   wait-failed branches are byte-identical to canonical.

No status/phase regression found: fast-path mapping, wait-failure `IO`,
and unsettled `CANCEL_STUCK` are unchanged; the only deltas are the
intended terminal classifications replacing blanket `TIMEOUT`.

### 28.2 Framed-receive fault injection (test audit)

`run_framed_receive_mode` (same TU-local shim technique): empty-pipe framed
receive with 1 ms deadline deterministically enters pending header read;
each mode asserts exactly one interception, status+phase matrix
(mode1 `IO/CANCEL`, mode2 `TIMEOUT/READ_HEADER` recoverable-class but still
poisoned per framed semantics, mode3 `CANCEL_STUCK/CANCEL`, mode4
`PEER_CLOSED/READ_HEADER`, mode5 `ACCESS_DENIED/READ_HEADER`),
`received_len==0`, `is_open==0`, and next-call `NOT_CONNECTED` (no replay).
Shim fidelity limits mirror §26.2 (modes 4/5 reclassify a real completion;
mode 3 genuinely withholds cancel). Write-phase settle branches share this
code path but are not directly injected — noted as the one coverage gap.

### 28.3 Independent execution (first runs of these edits)

Temp builds against current POC sources, exit 0 all:

- `readiness_cancel_faults` (now 10 modes: 5 wait + 5 framed receive):
  **PASS, injected=10**
- Wake harness vs patched source: median **6 µs**, p95 110 µs (n=200),
  correctness PASS (split integrity, slice, `wait(0)`, peer-close phase)
- `readiness_stress 25 15 2 150`: **PASS** — 192 exact frames
  (64 pre-send + 38 pending-send timeouts), peer-close 156 ms
  (platform 109), abrupt exit 250 ms (platform 6), long-idle sync

### 28.4 Verdict

**Concurrence — no substantive defects.** The `finish_pending_io` patch
removes the last blanket-`TIMEOUT` masking in the framed paths with
correct settle-before-return lifetime discipline and no replay surface.
Upstream adoption gates unchanged (§23/§26: D23 supersession record,
header notes for newly reachable statuses/phases from both wait and framed
paths, slice-CPU acceptance §25, final-source suite — now independently
executed here for faults/stress/wake, with coordinator 13/13 attributed
for the pre-patch source). RESEARCH ONLY for Task purposes; vendor pin
unchanged; NOT CERTIFIED.

*End of wave-7 addendum (§28).*

---

## 29. Read-only review: latest POC `finish_pending_io` + accept cancel (SHA `0ED3FB02…`)

Scope discipline: source-only review (coordinator 300 s Task-cadence idle
bench running; **no builds/benchmarks/tests were triggered by this audit**).
Current POC hash `0ED3FB02…` (recomputed) supersedes A47 for the
`finish_pending_io` delta below; coordinator-attributed execution claims
(20-mode harness ×100 PASS, npm 13/13) are **not** endorsed by execution
here. Sole write: this document.

### 29.1 `finish_pending_io` (framed read/write settle tail)

Branch audit vs canonical + BF5/A47 (§28):

- **Settle-first, then classify (correct):** unexpected `CancelIoEx` error
  is saved (`cancel_error`), the 25 ms settle wait runs to completion
  *before* any return, completion is retrieved into a local count, and
  only then terminal `IO/PHASE_CANCEL` is returned with the outer caller
  poisoning fail-closed. Kernel ownership of `OVERLAPPED` + caller buffer
  is respected throughout; `ERROR_NOT_FOUND` (already-completed winner)
  leaves `cancel_error==ERROR_SUCCESS` and classifies by the retrieved
  completion — identical winner logic to the wait helper (§26).
- **Poison-always on framed settle:** `poison_channel` precedes every
  settle classification return, so no settle outcome (including genuine
  `ABORTED` → `TIMEOUT`) leaves a reusable framed channel. Ambiguous
  partial delivery is discarded with the channel; `*bytes_done` is never
  written on settle paths (local `ignored`), so `io_exact` cannot loop or
  expose partial progress; the prefetch slot is untouched by framed paths
  (no replay surface).
- **Zero-byte discrimination:** completed-with-0-bytes maps by caller
  phase — write phases (`WRITE_HEADER/WRITE_PAYLOAD`, the only phases
  write call sites pass) → `IO/ERROR_WRITE_FAULT`; read phases →
  `PEER_CLOSED/ERROR_BROKEN_PIPE`. Matches `io_exact` zero-progress
  semantics. Kernel-plausibility note: zero-byte *successful* read
  completion is the natural EOF case (real); zero-byte successful *write*
  completion for a nonzero request is essentially synthetic-only (kernel
  reports aborted/broken-pipe instead) — the new mode-6 shim forces it to
  pin the classification branch, which is legitimate logic coverage.
- **Late errors:** non-`ABORTED` completion errors map via `map_io_error`
  under the caller phase with platform code preserved; `ABORTED` or
  completed-with-bytes ⇒ `TIMEOUT`/caller phase + poison. Unsettled ⇒
  `CANCEL_STUCK/CANCEL`, `read_pending` left set, abort — destructor
  quarantine with co-located storage, no UAF.
- **Precedence note (minor, documented):** when an unexpected cancel
  failure and a late peer-close completion race, `IO/CANCEL` (cancel
  error) wins over `PEER_CLOSED` (completion error). Both are terminal +
  poisoned; only the reported cause differs. Matches the contract-draft
  matrix; no semantic risk.

### 29.2 `vipc_server_accept` timeout/cancel (lines 974–1045)

Verified against §18 branches #6/#7 with the same settle-first hardening:

- Timeout → cancel (save unexpected error, `NOT_FOUND` benign) → 25 ms
  settle → retrieval → **always reset listener instance** (an accept that
  completed exactly at the deadline is deliberately discarded, canonical
  behavior preserved) → reset failure ⇒ poisoned + recovery status
  (`LISTEN` phase marker, §18 #11); else unexpected-cancel ⇒ poisoned +
  `IO/CANCEL`; else settled non-abort error ⇒ mapped `…/ACCEPT` on the
  *fresh* listener (recoverable); else `TIMEOUT/ACCEPT`.
- Unsettled ⇒ poisoned, listen handle closed/NULL, `CANCEL_STUCK/CANCEL`;
  `accept_pending` remains set so destroy quarantines the embedded
  `accept_overlapped` (stable server-object address) — canonical pattern.
- Wait-failed branch unchanged from canonical (cancel unchecked, poison,
  `IO/ACCEPT`, pending left set for quarantine) — pre-existing, not a POC
  regression.
- Ordering subtlety checked: reset creates the fresh instance *before*
  the cancel-error poison store, all under held `accept_busy` on the
  single acceptor thread — no concurrent-accept window; a client racing
  onto the fresh instance during that window simply gets disconnected at
  destroy, bounded and canonical-consistent.

### 29.3 Fault-shim audit (20-mode harness, source only)

TU-local macro substitution (`CancelIoEx`/`GetOverlappedResult`/
`WaitForSingleObject` forced-timeout on first hit per armed event) —
production object code unaffected. Modes 1–3 exercise real kernel
operations (real cancel + lied result; real withheld cancel → genuine
unsettled quarantine, incl. the framed-send test deliberately leaking its
16 MiB payload buffer because the kernel may still own it — correct
lifetime reasoning by the test author). Modes 4/5 consume the real
completion then override classification; mode 6 forces successful
zero-byte — classification logic tested faithfully, kernel-natural
generation of those exact results is covered by peer-close/abrupt tests
elsewhere (readiness_stress). Framed-send mode asserts a genuinely
pending 16 MiB write via the deadline-event hit counter before injecting.
No hidden misclassification found between shim expectations and §29.1
branches, including phase expectations (`CANCEL` only for modes 1/3,
caller phase otherwise) and `is_open`/next-call assertions.

### 29.4 Verdict

**Concurrence — no substantive defects in the latest source.** The
`finish_pending_io` hardening removes the last blanket-`TIMEOUT` masking
in framed paths with correct lifetime discipline on read and write paths
alike; accept timeout/cancel preserves canonical reset/poison semantics
with the same settle-first classification. Remaining notes are
documentation-grade: dual-failure cause precedence (above), synthetic-only
zero-byte-successful-write branch, and the previously recorded gates
(D23 supersession, header contract note incl. settle-overshoot wording,
slice-CPU acceptance §25, final-source suite by owning lanes). Source
SHA for any future citation must be re-verified — this lane is actively
moving (`0ED3FB02…` at audit time). RESEARCH ONLY; Task pin `D387773A…`
unchanged; NOT CERTIFIED. No builds/tests/benchmarks were triggered by
this review (300 s cadence bench in flight, coordinator-attributed).

*End of wave-7 source review (§29).*

**§30 Closure note (wave-7 executed evidence):** core source re-hashed this
session — still `0ED3FB02…49727`, unchanged since §29; test file now
`F886A22A…5846B`. Coordinator-attributed execution on this exact source:
23 deterministic pending-cancellation cases (wait 6 + framed receive 6 +
blocked send 6 + accept 5, incl. the 3 zero-byte completion modes) ×100
executable repetitions PASS (2,300 outcomes), `npm test` 13/13 CTest +
package consumers PASS, and source-matched 300 s four-channel ×1200×250 ms
cadence (4,800/4,800 timeouts, exact post-idle frames, 312.547 s wall,
0.04999 % process CPU, max wait 306.457 ms — settle overshoot consistent
with §25). This closes §29's last source-derived-only branch: the
zero-byte write classification (`IO/WRITE_FAULT`) is now injection-
executed, not merely read. No new findings; §29 verdict and all adoption
gates (upstream commit/D23 supersession/header note/slice-CPU/final
suite, then tag→re-vendor→Stage B→B6) stand unchanged. RESEARCH ONLY;
Task pin `D387773A…` unchanged; NOT CERTIFIED.

---

## 31. Wave-8: D24 / header-version / retained-ABI audit (candidate 0.1.4)

Scope: detached POC candidate `0.1.4` vs canonical `0.1.3` at HEAD
`daf0d4f` (native source SHA `0ED3FB02…49727` recomputed unchanged).
Read-only; no vendor repin, tag, or release. Task vendor
(`D387773A…`) untouched.

**Version surfaces — consistent 0.1.4:** `vipc.h` macros
(`PATCH 4u`, `"0.1.4"`), CMake `project(VERSION 0.1.4)`, `package.json`
`0.1.4`, package-consumer exact-string test updated to 0.1.4. ABI stays
`VIPC_ABI_VERSION 1`; wire stays `VIPC/1.0`; CMake
`SameMinorVersion` compat unchanged (0.1.3 consumers accept 0.1.4
package); ExternalObject adapter/ESABI pins untouched (not in diff).
CHANGELOG labels 0.1.4 honestly as "Unreleased candidate… not a published
version or Task vendor authorization" ✓.

**Retained ABI — verified three ways:**
1. `vipc_protocol.h` and `vipc.hpp` are **byte-identical** POC vs canonical
   (SHA-256 `6830DD55…` / `7647B48E…` both trees) — layouts, asserts,
   codec signatures, façade untouched.
2. `vipc.h` diff is comments + version macros only — no prototype,
   type, enum, or constant changes (exported symbol surface identical
   by construction; static-lib linking, no DLL/ABI break).
3. Executed probe (temp builds, both header sets, exit 0):
   canonical `VERSION=0.1.3 ABI=1 WIRE=VIPC/1.0 HDR=32 MAXPAY=16777216
   EPMAX=80 TMAX=86400000 SETTLE=25 MSG=24 ERR=12`; POC identical except
   `VERSION=0.1.4`. Static layout asserts pass under both.

**D24 record — accurate, correctly scoped:** supersedes D23 "for this
candidate only," states logical nondestructiveness + exactly-once drain,
zero-timeout check-only semantics, settle-before-reuse with late-byte
preservation, framed-expiry terminality, accept reset precedence, and
version rationale (existing statuses, ABI 1, wire 1.0, same-minor compat;
broader terminal reachability explicitly documented). Each clause matches
the audited code (§§26–29). Header contract comments added for
server-create (settle window, reset, terminal cancel), channel lifecycle
(framed expiry closes, no replay), and wait_readable (logical
readability, retained byte on timeout, zero-timeout no-pending-read,
settle overshoot, `IO/CANCEL` + `CANCEL_STUCK/CANCEL` reachability,
terminal-closes-before-return) — all verified against implementation.

**Missing-public-documentation findings (minor, promotion-time):**
1. Per-function `send`/`receive` header docs do not yet enumerate the new
   terminal classifications replacing blanket `TIMEOUT` (late
   `PEER_CLOSED`/`ACCESS_DENIED`, unexpected-cancel `IO/CANCEL`); the
   lifecycle comment + CHANGELOG cover it generally — recommend one line
   per function at promotion. Not a correctness issue (statuses are
   pre-existing ABI values; consumers must already handle terminal
   errors poisonously).
2. D24's evidence refs point at POC docs that are still **untracked**
   in the worktree (`READINESS_WAVE7_COMPLETE_NATIVE_CANCELLATION_20261213.md`,
   `READINESS_EVENT_CONTRACT_DRAFT.md`, slice/cancel evidence) and
   `BENCHMARKS.md` carries only D23-era numbers. Promotion must land
   these in the canonical docs tree (or fold into BENCHMARKS/release
   notes) or the decision's provenance evaporates with the worktree.
3. `PROTOCOL.md` correctly unchanged (wire untouched); settle-overshoot
   timing is an API-contract matter already in the header — no wire-doc
   gap.

**Verdict:** D24/header/version package is internally consistent and ABI-
retaining; no substantive documentation or precedence defect beyond the
two minor promotion-time notes above. This audit does **not** authorize
repinning: canonical commit + version decision + items above →
re-vendor/re-hash → Stage B → B6 parity chain stands (§§22–30). Wave-8
task evidence: hashes + diffs cited, ABI probe exit 0 both header sets,
POC native SHA unchanged `0ED3FB02…`, Task vendor `D387773A…` untouched,
no release/tag/push, legacy default preserved.

*End of wave-8 addendum (§31).*

---

## 32. Wave-12 source review: SRWLOCK pipe-handle lifetime gate (`05007D5B…`)

Read-only audit of detached worktree `vector-ipc-w11-handle-safe` (HEAD
`ed040a3`, native SHA-256 `05007D5B…6889A76` recomputed and matching;
diff vs canonical confined to `vipc_win_pipe.c` + test files).
**No builds/tests were triggered** (coordinator stage builds running);
coordinator compile/CTest/×100 claims are attributed, not rerun.
Sole write: this document.

### 32.1 Gate discipline — verified at every channel callsite

Design: per-channel `SRWLOCK pipe_lifetime_lock` (first struct field,
zero-initialized via `HEAP_ZERO_MEMORY` allocation — valid
`SRWLOCK_INIT` zero state). `acquire_channel_pipe` takes SHARED, revalidates
`pipe != NULL/INVALID`, `current == expected` (when captured), and
`poisoned == 0` under the lock; `release_channel_pipe` drops it after the
single syscall. Close/abort take EXCLUSIVE around `take_pipe_handle` +
`DisconnectNamedPipe`/`CloseHandle`. Verified holds:

- **No lease spans a wait:** every guarded wrapper
  (`guarded_io_start` Read/Write :658-682, `guarded_get_overlapped_result`
  :621-638, `guarded_cancel_io` :640-656, manual Peek lease :1565-1576)
  releases before returning to code that `WaitForSingleObject`s —
  H6 shutdown latency unchanged (destroy exclusive waits at most one
  syscall-issue duration, never an I/O completion).
- **No unguarded channel-pipe syscall remains:** full-file audit of
  ReadFile/WriteFile/GetOverlappedResult/CancelIoEx/PeekNamedPipe/
  DisconnectNamedPipe/CloseHandle sites — channel sites are exactly the
  four wrappers + exclusive close/abort. Remaining unguarded sites are
  construction-time (unpublished channel: `channel_from_pipe` failure
  cleanups :535-603), token handles, and the **listen pipe**
  (accept/destroy/reset — see scope note below).
- **Expected-handle matching is ABA-safe:** `pipe` transitions
  handle→NULL exactly once (take under exclusive) and is never reassigned;
  a recycled numeric value from a *different* object can never equal this
  channel's captured expectation after revocation (`NULL` mismatch).
  `io_once` captures expected via atomic read outside the lock, then the
  lease revalidates under SHARED — TOCTOU-closed.
- **No same-thread upgrade deadlock:** poison/abort (exclusive) is only
  ever called after wrappers release (framed exits, settle tail, wait
  exit, destroy) — never while holding SHARED. `poison_channel` setting
  `poisoned` before blocking on EXCLUSIVE is the correct order: new
  acquisitions fail closed (`NOT_CONNECTED`) while the closer waits.

### 32.2 Cancellation / quarantine interplay

- Lease-denied retrieval clears `read_pending` only after the completion
  event was observed signaled (kernel completion already recorded in the
  embedded `OVERLAPPED`) — safe; unsettled paths leave pending set and
  destroy quarantines (leaks) the object, co-locating overlapped +
  prefetch buffer in the leaked allocation. Stable-address argument
  intact.
- Wait helper rechecks revocation at every kernel boundary after wake
  (`:1422,1430,1446,1475,1483` + peek `:1577`); a byte retrieved before
  revocation is discarded with the dying channel (valid flag set only
  after the :1430 recheck on the evented path), never delivered.
- One asymmetry (minor): the *synchronous* completion path in the wait
  helper (`:1408-1414`) marks the byte valid and returns `OK` without a
  post-release revocation recheck. Outcome is still safe — a racing
  poison closes the channel, the subsequent receive drains the slot
  in-memory then fails `NOT_CONNECTED` on the next guarded call, frame
  never delivered — but an evented-path `OK` and sync-path `OK` differ
  under concurrent poison. Recommend a matching recheck for symmetry;
  not a correctness defect.
- Concurrent poison after a *successful* syscall is benign: the transfer
  completed under lease before release; poison afterwards only revokes
  future calls. Prefetch byte captured under lease survives in-slot until
  receive drains it or channel death discards it — exactly-once preserved.

### 32.3 Writer starvation / shutdown

Shared leases are single-syscall-scoped (issue/retrieve/cancel/peek —
all non-blocking calls), released between reader slices; an exclusive
closer therefore waits at most one syscall issue (or one synchronous
pipe-buffer copy ≤64 KiB), even under the adapter's 250 ms slice loop.
No hold-across-wait exists to starve on. Destroy ordering
(poison → exclusive close → busy/pending quarantine check) is unchanged
from canonical and composes correctly with the gate: an op thread parked
in `WaitForSingleObject` holds no lease, destroy closes promptly, the
waiter wakes to aborted completion and fail-closed `NOT_CONNECTED`.

### 32.4 Scope boundary (listen pipe)

The gate is per-channel by design. `listen_pipe` accept/destroy/reset
syscalls remain guarded only by the canonical contract (single acceptor
via `accept_busy`; destroy-not-racing-accept with quarantine mitigation
in `vipc_server_destroy` :958-991). That is unchanged canonical exposure,
not a gate omission — but any future claim of "handle-safe" must scope
itself to channel pipes, or extend the same gate to the server object.

### 32.5 Tests reviewed (source only)

`tests/readiness_cancel_faults.c` (755 lines in this worktree): the
mid-call close test intercepts `GetOverlappedResult` *inside* the lease
and proves the writer cannot close/reuse the handle mid-syscall
(deterministic, non-vacuous assertions incl. stale-query counters);
lease-blocked close test holds SHARED manually and asserts handle
validity/identity until release; writer-poison-during-wait covers both
wake and timeout legs asserting zero stale queries. Coordinator-reported
×100 repetition PASS attributed (not rerun per no-build instruction).

### 32.6 Verdict

**Concurrence — gate design is correct and complete for channel pipes;
no substantive defects.** Release-gate promotion remains blocked on the
separate chain (upstream adoption decision → canonical commit/version →
re-vendor/Stage B → Task B6 parity); this POC correctness verdict does
not promote any vendor change. Task pin `D387773A…` unchanged;
default-OFF/legacy; NOT CERTIFIED. Minor notes: sync-path revocation
recheck asymmetry (§32.2), listen-pipe scope boundary (§32.4).

*End of wave-12 review (§32).*
