# VectorIPC fault-tests — Wave 10 H5 adapter saturation and auth-flood regression

Status: **isolated fault-evidence lane.** Tests only; no production, vendor,
candidate, or coordinator-fixture file was edited. This is not a release or
production certification claim. Legacy transport remains default and the
`vectoripc` feature remains default-OFF.

Owner lane: `fault-tests`. Files written for this wave:

- `task/tests/vectoripc-fault-tests/h5-adapter/Cargo.toml`
- `task/tests/vectoripc-fault-tests/h5-adapter/Cargo.lock` (generated, offline)
- `task/tests/vectoripc-fault-tests/h5-adapter/src/lib.rs`
- `task/docs/coordination/vectoripc/fault-tests-wave10.md` (this file)

## Source under test (read-only; hash at run time)

| File | SHA-256 |
|---|---|
| `task/src-tauri/src/vectoripc_server_adapter.rs` | `83D002C7E36858A19073112F411BBEACD60704BF46FA0B535BB751BB612B4B40` |
| `task/src-tauri/src/vectoripc_server_adapter/health.rs` | `18506884707FABF445451ACEB2543F6AA31939CE84CC37ECE1ED9D939506E311` |
| `task/crates/task-ipc-contract/src/lib.rs` | `EDD38ECFCBF22670313A1958E929DEA59A5132CDE50DF686DF45499F1E276E03` |
| `task/crates/vectoripc/src/lib.rs` | `A342997F8D5245A91D2F43A687ACC900084A54B3A432435151C88F3750BDF9F7` |

The adapter is compiled into the fixture via `#[path]` — the same pattern the
coordinator fixture uses — so the real adapter, its `health` module, and the
Task-local SDK/contract crates run unmodified with only the two
AgentAccess-supplied callbacks synthetic.

## What was added (new coverage vs existing tests)

Existing coverage inventoried read-only: the adapter's own `#[cfg(test)]`
tests (strike-3 parseable, sliding window success-not-clear, oversize request
/ response, revocation) and the coordinator fixture (`resilience.rs`,
`health_tests.rs`: 4x32 concurrent, fifth never dispatched, health counters,
capacity poll growth). This fixture adds, in owned files only:

1. `three_consecutive_unauthorized_are_parseable_then_channel_closes`
   — three parseable `NOT_AUTHORIZED` responses with `FLAG_ERROR`, exact
   correlation and operation echo, then closure; counters
   `authentication_rejections==3`, `responses_sent==3`,
   `requests_dispatched==3`; fresh channel succeeds afterwards.
2. `success_resets_strike_but_not_flood_window_and_fifth_failure_is_silent`
   — sequence B B G B B G B: each success resets the consecutive strike
   counter (so strike-3 never fires) but the independent sliding-window
   flood counter is not cleared; the fifth windowed `NOT_AUTHORIZED` produces
   **no response frame** (`responses_sent==6` for 7 requests,
   `authentication_rejections==5`, `requests_dispatched==7`); a fresh channel
   starts with per-channel clean state and succeeds.
3. `four_engaged_channels_capacity_fifth_held_without_dispatch_then_served`
   — four authenticated channels; fifth connects (kernel pending instance)
   and sends a request, yet `dispatches==4`, `channels_accepted==4`,
   `capacity_saturated_polls` strictly grows, and `wait_readable(150ms)`
   sees nothing; after one engaged channel is dropped the same pending fifth
   connection receives the exact correlated response (`dispatches==5`,
   `channels_accepted==5`, `channels_active<=4`).
4. `exact_product_caps_are_accepted_and_overflow_is_fail_closed`
   — request of exactly `MAX_REQUEST_BYTES` (12288) dispatched and answered;
   response of exactly `MAX_RESPONSE_BYTES` (131072) received intact; request
   of 12289 → single parseable `INVALID_FRAME` with correlation echoed, then
   close, never dispatched, `invalid_frames==1`; response of 131073 → never
   emitted, `oversized_responses==1`, zero responses for that channel.
5. `generation_switch_during_dispatch_yields_no_stale_reply_and_releases_endpoint`
   — generation revoked while the synthetic dispatch callback is executing
   (gated with an mpsc handshake): exactly one dispatch, `responses_sent==0`,
   no frame ever delivered, channel ends closed, worker joined, and a fresh
   connect fails once the listener exits (endpoint released).
6. `malformed_application_envelope_is_typed_and_channel_continues`
   — non-JSON request body forwarded to the dispatcher as a typed
   `INVALID_REQUEST` application error with `FLAG_ERROR` and echo; channel
   remains usable for the next valid request; not counted as an adapter
   `invalid_frame`.
7. `invalid_header_classes_close_without_dispatch_and_unknown_op_is_typed`
   — EVENT kind with a valid op: close, no dispatch, `invalid_frames==1`;
   REQUEST with correlation 0: close, no dispatch; known op (`0x101`) paired
   with a different known method (`status`): close, no dispatch; unknown app
   op (`0x1F0`) with valid token: authenticated typed `UNKNOWN_METHOD` error
   and the channel continues; SDK rejects `Message::request(0x99, …)` while
   `Message::control(0x99, …)` remains constructible.

## Commands and exact results (2026-12-14)

Working directory: repository root. Isolated target directory:
`$env:CARGO_TARGET_DIR = "$env:TEMP\vectoripc-h5-adapter-target"`.

```
cargo test --manifest-path task\tests\vectoripc-fault-tests\h5-adapter\Cargo.toml --offline -- --test-threads=1
```

- run 1: `running 24 tests` → `24 passed; 0 failed; 0 ignored` in 5.17s, exit 0
- run 2: `running 24 tests` → `24 passed; 0 failed; 0 ignored` in 5.16s, exit 0

The 24 tests are the 7 H5 tests above plus the 17 `#[cfg(test)]` unit and
health tests that the included production adapter source brings into the same
binary (8 `server_adapter::health::tests`, 9 `server_adapter::tests`); all pass
against the same source identity. Doc-tests: 0.

```
cargo clippy --manifest-path task\tests\vectoripc-fault-tests\h5-adapter\Cargo.toml --offline --all-targets -- -D warnings
```

- `Finished dev profile` — exit 0, no warnings.

Full output captured: `C:\Users\SLOOSH~1\AppData\Local\Temp\vectoripc-h5-adapter-target\debug\build\task-vectoripc-h5-adapter-faults\...\task_vectoripc_h5_adapter_faults-*.exe`.

## Failures found

None in the adapter under this matrix: every assertion passed on two
consecutive runs against adapter SHA `83D002C7…`. No source bug was found that
would justify a coordinated production edit.

Observations recorded without changing production behaviour:

- Success does not clear the sliding-window flood counter (documented
  semantics; the test asserts the silent fifth close follows a sequence where
  the strike counter was reset twice).
- The silent fifth failure is still counted in `requests_dispatched`
  (dispatch happens before the auth outcome is known) but not in
  `responses_sent`; tests assert that split.
- A malformed application envelope reaches the dispatcher (the adapter only
  rewrites the method for unknown ops), so the typed `INVALID_REQUEST`
  classification is the application dispatcher's responsibility — exercised
  with a synthetic dispatcher that mirrors that contract.

## Non-claims and limits

- Synthetic dispatcher only: this proves adapter mechanics and counters, not
  the real Task `AgentAccess.dispatch_payload` behaviour or production
  latency/H6 budgets.
- No benchmarks, no live Task, no browser, no hosted CI; Task fixture suite
  was not rerun here.
- No release, pin, default, or certification claim; no production or vendor
  file changed.
