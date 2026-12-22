# Task × VectorIPC — Wave 3 terminal-state publication hardening

Date 2026-12-13. Coordinator's independent lane. Source implemented, native fixture and strict Clippy PASS. **NO RELEASE / NOT CERTIFIED**, legacy transport default and native VectorIPC feature default OFF.

## Root cause reproduced by source inspection

Previous health.rs stopped()/fail() each used load-then-relaxed-write-then-Release-store. Concurrent failures could interleave terminal_reason and native_status/native_phase/oscode. A normal stop could overwrite a concurrent failure's final phase, incorrectly reporting Stopped instead of Failed. This is documented independently in architecture.md §12.11.

## Atomic publication architecture

The new coordinator-owned source task/src-tauri/src/vectoripc_server_adapter/health.rs implements a CAS claim from Listening/Stopping into an internal PUBLISHING_TERMINAL=5 sentinel (AcqRel). Exactly one terminal publisher can claim fields. The winning publisher writes the terminal reason and any status/phase/platform codes, then stores final Stopped or Failed with Release. Competing publishers see the reservation or final phase and do not mutate fields. begin_stop CAS only Listening→Stopping and cannot overwrite the reservation or terminal states. snapshot() reads phase Acquire first and masks terminal fields as None/zero when not final; during reservation it exposes non-listening Stopping, never fabricated healthy state or partial error tuple. Final snapshots observe the one winner's coherent error tuple; final state is immutable after publication. Native accept_sequence, capacity_saturated_polls and other counters are unchanged.

## Verified tests (actual Windows native pipe environment)

- cargo test --locked --offline -- --test-threads=1 in task/tests/vectoripc-server-adapter-fixture: **66 PASS / 0 FAIL / 1 intentionally ignored subprocess-entry**, exit 0. Includes existing real native Windows named-pipe tests, synthetic app dispatcher and cross-process MCP client.
- cargo clippy --locked --offline --all-targets -- -D warnings: **PASS**, exit 0.
- New health.rs tests: simultaneous_failures_cannot_tear_terminal_error_triplets (180 barriers); racing_normal_stop_failure_and_stop_request_publish_one_terminal_outcome (180 barriers); concurrent_normal_stops_preserve_first_terminal_reason (120 barriers); intermediate_terminal_publication_never_exposes_partial_metadata (explicit in-flight snapshot and postpublication).
- The initial three focused regressions each repeated six times: **18/18 PASS**.
- rustfmt on scoped health.rs PASS. Actual full Task src-tauri cargo check --locked --offline both with --features vectoripc and default feature-off: exit 0 after initial CAS implementation; latest delta was the fourth test-only case. Reported warnings were unrelated preexisting unused TaskManagerBridge and feature-off-only code, not native health.

## Full Task project validation (coordinator run)

- From Task repository root, `pnpm test`: **EXIT 0**, Node test summary **1,038 total / 1,035 passed / 0 failed / 3 skipped**, 0 cancelled, 0 todo, reported duration ~20.65s. This is headless test coverage, NOT hosted WebView2 acceptance.
- From Task repository root, `pnpm build`: **EXIT 0**, production React runtime verified across **41 JS chunks**, production build finished in ~26.91s. Warning only: one main output chunk exceeds 500 kB minified; no failure and no claim of runtime p99 performance.
- From Task `src-tauri`, `cargo check --locked --offline --features vectoripc` and `cargo check --locked --offline` with isolated target: **BOTH EXIT 0**, with unrelated preexisting dead-code warnings. Native fixture fully rerun after final concurrency regression: **66 PASS / 1 ignored**, strict Clippy PASS.
- No local browser/WebView2 UI tests were run; hosted GitHub Actions B8 remains required. No Task process restart, installer build or release was performed.

## Contracts and next gates

Architecture/security/acceptance peers should independently inspect exact source and rerun I1–I5 terminal-race invariants before signing off B4. This improvement does not authorize performance claims or default adoption, and does not prove production Task dispatcher parity, operator two-sample watchdog, release-grade packaging or hosted UI. B1/B3/B4/B6/B7/B8 still require independent proof. No integration-owned lib.rs/agent_bridge.rs/main.rs/frontend files were edited by coordinator. Scope stays native lifecycle observer only with no additional sampler, process privilege, payload logs or credential access.
