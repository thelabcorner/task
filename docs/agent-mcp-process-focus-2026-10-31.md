# Task agent-native process focus — October 31, 2026

## Scope

Adds a **seventh, non-destructive MCP tool**: `task_focus_process({pid,creationTicks})`. The existing six tools, local-only session-bound named pipe, immutable native sampler, Tauri UI navigation and desktop inspector are reused. No process-control permission, persistent agent enrollment, independent worker, OS mutation, or additional sampling thread was added.

## Semantics

- The caller obtains `pid` and exact **decimal string** `creationTicks` from `task_find_processes`. The PID must be greater than 4; missing or malformed creation identities are rejected before dispatch.
- The native bridge checks the current sampler's exact identity before sending the requested focus with a required sampler sequence. If a PID was recycled or the process exited, the typed error is returned rather than opening a different process.
- The renderer waits for a sample **at least as new as** the checked native generation. It matches PID **and the original FILETIME string**, not an imprecise JavaScript number. Missing targets receive a negative acknowledgment.
- On a match, React navigates to Processes, activates the existing process selection and inspector, applies an exact PID query, and requests reveal through the existing virtualized table.
- A positive acknowledgment is issued after the selected identity, inspector and query commit. The native side revalidates the latest sampler identity before marking the request **confirmed**.
- `task_ui_status({requestId})` reports `pending`, `confirmed`, `not_found`, or `expired` (after ten seconds). Wrong IDs and superseded requests fail closed. This is an application-selection receipt, **not** a guarantee that a window has been foregrounded or pixels rendered.

## Limits and outstanding gates

This feature is strictly local, opt-in and non-destructive. It does not implement agent process termination, priority changes, persistent client grants, disk archives, or UI-element screenshots. Native-only tests intentionally have no renderer, so they **cannot** prove real desktop selection. Real running-GUI acceptance is still required to establish that the virtualized inspector and revealing behavior work in a packaged WebView2 release.

The process-query ranker was separately changed to use O(n) introselect for unordered, shallow CPU/numeric pages and sort only the required prefix. Already ordered/reverse-ordered numeric snapshots bypass the selection step; name sorting and deep pages retain Rust's adaptive full sort to avoid regressions. All four sort orders, filters, tie breaking, cursor boundaries, and an adversarial 20,000-process matrix are checked against full sorting. The ignored performance probe compares equivalent full-query paths on ordered and shuffled synthetic rosters; it is not a production throughput guarantee.

## Verification commands

```powershell
pnpm test
pnpm exec tsc --noEmit
cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo build --manifest-path agent-mcp/Cargo.toml
node scripts/test-task-mcp.mjs
```

The wire method remains named `focusProcess` and the payload is `{pid,creationTicks}`. Never log the user's named pipe bearer token or insert it into test fixtures.

## Verified results — October 31 checkout

- Native library: **181 passed, 0 failed, 32 ignored** (213 total), including exact focus receipts, live native sampler/sidecar IPC and mixed-order pagination.
- Frontend Node test suite: passed, including the three pure focus-resolution tests; TypeScript `tsc --noEmit` passed.
- Tauri native `cargo check`, Rust MCP companion `cargo build`, and frontend `pnpm build`: passed.
- Actual compiled sidecar + native pipe integration tested for MCP **2026-07-28, 2025-11-25, and 2024-11-05**.
- 20,000-process first-page dev-binary benchmark (30 runs per setting): ordered CPU p50 16.00 → **2.34 ms**; shuffled CPU 14.72 → **2.46 ms**; shuffled memory 12.59 → **1.72 ms**; shuffled PID 11.41 → **2.01 ms**. Ordered memory remained approximately 0.69 ms and ordered PID 0.53 → 0.57 ms. Name ordering stayed on the full sort, with roughly equivalent performance. These are local end-to-end query microbenchmarks, not release throughput.
- The existing broad browser UI smoke script **did not pass**: its first two assertions relied on removed Settings controls (the old General “Light” button and “Dense process rows” switch). This is a stale baseline harness, unrelated to the agent-focus bridge, and is not counted as desktop GUI certification. It requires a scoped update to the current Customize/theme and density interfaces before being used as an acceptance gate.