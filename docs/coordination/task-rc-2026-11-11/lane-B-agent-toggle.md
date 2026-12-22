# Lane B — agent-access toggle crash: root cause, fix, and proof

Defect found by lane-d on the canonical artifact, root-caused and fixed by lane-b-native during a
lead-approved fix window. Scope was limited to this one defect plus its regression test, per the
lead's ceiling.

## Symptom (as observed on the shipped artifact)

Toggling Settings > Integrations > "Allow local MCP agents to connect" killed the app:

```
thread 'main' (12880) panicked at tokio-1.53.2/src/net/windows/named_pipe.rs:132:17:
there is no reactor running, must be called from the context of a Tokio 1.x runtime
```

Process exit code `0xC0000409`. Heartbeats were healthy at 15.9 s / 51.2 s / 70.7 s and the process
was dead by 95.4 s; the toggle invoke was the last action. So the authenticated MCP surface was not
merely untested on that build — it was unreachable, and enabling it aborted the process.

Why it dies instead of logging and continuing: `src-tauri/Cargo.toml` sets `panic = "abort"` in
`[profile.release]`. A panic in the main thread therefore fail-fasts, which Windows reports as
`STATUS_STACK_BUFFER_OVERRUN` (`0xC0000409`). The exit code is a consequence of the profile, not a
second fault.

## Root cause (chain)

1. `src-tauri/src/lib.rs:76` — `set_agent_connection` is declared `#[tauri::command]` with **no**
   `(async)`. A synchronous Tauri command runs off the async runtime, so its thread has no Tokio
   reactor context.
2. `src-tauri/src/agent_bridge.rs:220` — `change_with_app` called `new_pipe(&pipe_name, &descriptor, true)`
   directly, i.e. socket construction happened before any runtime was involved.
3. `src-tauri/src/agent_bridge.rs:538-553` — `new_pipe` calls
   `ServerOptions::create_with_security_attributes_raw`, which constructs a tokio `NamedPipeServer`
   and registers it with `PollEvented`. That registration requires a current runtime handle, hence
   the panic at tokio `named_pipe.rs:132`.
4. The `tauri::async_runtime::spawn(...)` at `agent_bridge.rs:236` wraps only `serve_loop`, i.e. it
   runs *after* the offending call, so its presence did not help. `tokio::sync::watch::channel` at
   `:222` needs no reactor and is not implicated.

This is pre-existing, not introduced by the clippy pass: the call shape is identical in the
2026-11-01 pre-campaign backup (`docs/coordination/task-parity-2026-11-01/merge-backup-*/...lib.rs`).
The enable path had simply never been exercised against a running binary.

## Why the test suite could not catch it

Every in-crate caller of `change(true, ..)` was `#[tokio::test(flavor="current_thread")]`
(`agent_bridge.rs:757, 784, 831, 863`). Those tests **supply** the reactor the production command
thread lacks, so `live_pipe_requires_credentials_and_revokes_without_reopening` passed while the
shipped toggle aborted. This is context-blindness, not a coverage gap: the green number was earned
under an execution context the product never has. The same failure shape appeared twice elsewhere in
this campaign (ui-smoke green under a foreign dev server; a commented-out `#[tauri::command]` counting
as a declaration).

## Fix (option (b), as approved)

`agent_bridge.rs:220` now enters the runtime only when one is missing, so the synchronous command
keeps its synchronous error contract and its thread:

```rust
let opened = match tokio::runtime::Handle::try_current() {
    Ok(_) => new_pipe(&pipe_name, &descriptor, true),
    Err(_) => tauri::async_runtime::block_on(async {
        new_pipe(&pipe_name, &descriptor, true)
    }),
};
let server = opened
    .map_err(|_| "Unable to open a private agent listener; check conflicting Task instances".to_string())?;
```

Rejected alternatives: making the command `(async)` (option a) moves a `std::sync::Mutex` plus
security-descriptor work onto an async worker and silently changes error timing to the UI;
`spawn_blocking` would panic identically because blocking-pool threads have no reactor.

Answer to the lead's follow-up question: `tauri::async_runtime::spawn(serve_loop)` **does** work from
a non-runtime thread — it forwards to the global Tauri runtime. That is confirmed empirically by the
new test below, which reaches and returns from the enable path off-runtime; there is no second latent
defect in that function.

## Regression test and proof obligation

New test `agent_bridge::tests::enabling_agent_access_works_without_an_ambient_tokio_reactor` in
`agent_bridge.rs`. It is a **plain `#[test]` with no runtime harness**, calls `change(true, ..)` on a
normal test thread, and asserts an enabled session with a concrete pipe name and a 64-character
session token, then disables.

Proof obligation met, both directions observed:

- **With the fix** — passes:
  `test agent_bridge::tests::enabling_agent_access_works_without_an_ambient_tokio_reactor ... ok`
  (`cargo test --lib` → 315 passed / 0 failed / 32 ignored).
- **With the fix temporarily reverted** (the `Err(_)` arm calling `new_pipe` directly) — FAILED with
  the same panic as the shipped binary:
  ```
  thread 'agent_bridge::tests::enabling_agent_access_works_without_an_ambient_tokio_reactor' (102348)
  panicked at tokio-1.53.2/src/net/windows/named_pipe.rs:132:17:
  there is no reactor running, must be called from the context of a Tokio 1.x runtime
  test result: FAILED. 0 passed; 1 failed; 0 ignored; 346 filtered out
  ```
  The revert was then removed; the final tree contains the fix.

That is the discriminating evidence: the test fails on exactly the production failure and passes with
the fix, so it is not another context-supplied green.

## Call-site sweep (required, read-only)

Searched `src-tauri/src/**` for `tokio::net`, `ServerOptions`, `ClientOptions`, `TcpListener`,
`TcpStream`, `UdpSocket`:

- `agent_bridge.rs` — the only `tokio::net` uses are `new_pipe` (the fixed call) and the client side
  in async tests (`:731, :735, :779`). No other non-async construction site.
- `portgarden.rs:276, :521`, `sigcheck_etw.rs:377, :389, :514`, `sigcheck_tcp_probe.rs:338, :346` —
  all `std::net` (blocking) APIs, which require no reactor and cannot fail this way.

**No second instance of the reactor defect exists in `src-tauri/src/**`.**

## Verification (final tree)

| Check | Result |
|---|---|
| `cargo clippy --all-targets` | exit 0, **0 errors / 0 warnings** |
| `cargo test --lib` | exit 0, **315 passed / 0 failed / 32 ignored** (21.83 s) |
| New off-runtime enable test | ok, in the full suite |
| Reverted-fix run of the same test | FAILED with the production panic (proof above) |

## Artifact note — the on-disk exe is still the pre-fix build

`src-tauri/target/rc-20261111-final/release/task.exe` still hashes
`4DF41A3B518A94B91B48C97EA5A1C5E900735473B6AA9D013AC043939BEE5D03` (11,149,824 B) — unchanged,
because it was **not rebuilt**. That is expected: my source edit cannot retroactively alter a file
someone already linked. It does **not** mean the fix is inert.

Consequence for the release: **that artifact still contains the crash and must not be shipped as the
final RC.** Lane C must rebuild from this tree; the post-rebuild exe must have a different hash, and
lane D's toggle run is the only acceptance evidence that counts for this defect — `cargo test` cannot
substitute for it, though it now fails without the fix.

## Acceptance — behavioural gate PASSED (lane D, artifact B71C6BC8…)

Lane D re-ran the toggle on the rebuilt artifact and the agent surface worked end to end:

- artifact `B71C6BC8066DE77B0E4300B6CB84F1FE44205A5A1C5C9DF31AD623D2EA5B44C7`, 11,155,968 B,
  mtime `2026-11-11T20:17:36.646Z` — a different hash from the condemned `4DF41A3B…`, as required
  for a non-test source change;
- toggle enabled without aborting the process;
- pipe `\\.\pipe\task-agent-50848-0c991ce53b6cc79a`;
- two authenticated samples 15 s apart: sequence 151 → 168, processCount 603 → 612, CPU 40.81 % →
  32.02 %;
- two renderer-confirmed `task_open_view` round trips.

Source cross-check on that pipe name: `agent_bridge.rs:218` builds it as
`format!(r"\\.\pipe\task-agent-{}-{}", std::process::id(), &token[..16])`. The observed name embeds
PID 50848 and a 16-character hex prefix (`0c991ce53b6cc79a`) of the 64-character bearer token, which
is exactly the contract in the fixed source — independent confirmation that the running artifact is
built from this code path, not merely that the process survived a click.

Verdict: **defect RESOLVED and behaviourally verified.** The unit-level regression test proves the
code path cannot regress silently in an off-runtime context; lane D's run proves the shipped toggle
now works.

## Residual risk

- The fix enters the Tauri runtime synchronously from the command thread. Pipe creation is a fast
  local operation; if a future change moves expensive work into `change_with_app`, that would need a
  real async design rather than a `block_on` wrapper.
- Scope was deliberately limited: the shutdown-drain defect, the resizable-buffer ratchet and the
  sparse-delta root cause remain documented and unfixed (see `lane-B-lifecycle.md`).
