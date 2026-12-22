# Packaging validation — Stage B Task-local VectorIPC pin (Wave 2/3/4/5)

Lane: packaging (exclusive `task/scripts/verify-vectoripc*` + this report).
Seed ingestion confirmed: coordinator reseeds (master + Wave 2–5 briefs),
architecture.md governing contract (§6 Stage B, §11/§12 supersession index),
acceptance amendments as attributed by peers, STYLE_GUIDE, vector-ipc AGENTS.
Steering admission is **not** claimed as task execution; this report records
only commands actually executed in this session (2026-12-13).

## Verifier (reproducible, offline)

    node scripts/verify-vectoripc-packaging.mjs            # full (cargo trees + isolated sys tests)
    node scripts/verify-vectoripc-packaging.mjs --skip-tests
    node scripts/verify-vectoripc-packaging.mjs --skip-cargo

Latest executed outcome: **30 PASS / 0 FAIL / 0 SKIP, exit 0**
(`{"kind":"verify-vectoripc-packaging","passed":true,"pass":30,"fail":0,"skip":0}`).
(Superseded earlier run: 29/0/1 — the sys crate has since landed its own
`Cargo.lock`, turning the former SKIP into a PASS.)

## Provenance (Stage B pin)

- Task-local sys crate: `task/crates/vectoripc-sys` v0.1.3, `links = "vectoripc"`,
  MIT LICENSE included, `vendor/MANIFEST.sha256` pins upstream tag v0.1.3
  (commit `13696f3e…`), provenance HEAD `daf0d4f955b30fa6786181642caa036e3dc81b7d`.
- All 7 manifest digests recomputed in-session and matched, and all 7 vendored
  files byte-match the canonical `vector-ipc/` working copies (LICENSE,
  both headers, `vipc_protocol.c`, `vipc_status.c`, Windows pipe, POSIX stub).
- Wave 5 readiness POC is **not** shipped or copied: vendored paths are
  unchanged (7/7 match above); no new version/hash provenance exists yet, so
  no POC source enters the pin. A future prefetch library requires a new
  version + manifest + this verifier re-run before inclusion. POC `win_pipe.c`
  hashes iterate continuously (`D8BB0327…` → `BF5E7D79…` → `A47B7BF1…` →
  `A43F311A…` → Wave 7 `0ED3FB02DCE683BF9F645DAC5CA024A20A8AF57EC7A31D2773F8A17048D49727`)
  and **none is pinned** — every one is
  research-only. Rule: re-hash the POC worktree at any future adoption
  decision; never cache a POC hash in pin planning (this paragraph therefore
  deliberately carries no POC hash as "current"). Vendor `win_pipe.c` remains
  canonical `D387773A…` (≠ every POC iteration, no leak).
- `build.rs` re-verifies every digest before compiling (tamper = build fail);
  C11, MSVC `/W4 /WX /sdl` (mirrors CMake), `WIN32_LEAN_AND_MEAN`/`NOMINMAX`/
  `_WIN32_WINNT=0x0601`, `advapi32` public — matching the canonical STATIC
  target. Documented deviation: `/guard:cf` is not propagated by Cargo
  (waiver-or-final-link remains an architecture/packaging decision; packaging
  makes no change here).

## Dependency graph (unique links, feature OFF/ON)

Verified via `cargo tree --offline --locked` in both consumer graphs:

- `src-tauri` (`task`): feature `vectoripc = ["dep:vectoripc", "dep:task-ipc-contract"]`,
  both deps `optional = true`, **not** in default features (no `default` list →
  implicit empty). OFF: 0 `vectoripc`/`vectoripc-sys` lines. ON: exactly 1 wrapper + 1 sys.
- `agent-mcp` (`task-mcp`): feature `vectoripc = ["dep:vectoripc"]`, same optional
  Task-local path `../crates/vectoripc` v0.1.3. OFF: native stack absent. ON: exactly 1 + 1.
- Wrapper `task/crates/vectoripc` v0.1.3 depends only on `../vectoripc-sys`
  (Task-local); it declares **no** `links` key. No manifest references the
  Stage A sibling `vector-ipc/rust/vectoripc-sys` as a dependency path
  (comment mentions only). No absolute paths in any of the four manifests.
- Lockfiles: both consumer locks resolve `vectoripc-sys 0.1.3` and a unified
  `cc 1.14.0` (sys floor declared `cc = "1.11.0"`); wrapper standalone lock
  exists (`cc 1.11.0`); the sys crate now also carries its own `Cargo.lock`
  (landed offline, `cc 1.14.0`; in-tree `--locked --offline` tests pass per
  sys-build/ffi). Consumer locks remain the shipping pin authority.
- Offline isolated sys-crate tests: temp copy + `cargo test --offline`
  exit 0 (isolated target under `%TEMP%`; no lock written into the crate).

## Inclusion / exclusion (no leaked native lib, no extra services)

- `src-tauri/src/lib.rs`: `mod vectoripc_server_adapter` is
  `#[cfg(feature = "vectoripc")]`; `src/vectoripc_server_adapter/health.rs`
  is bundled as its submodule (`pub(crate) mod health;`) — feature ON path
  exists; feature OFF excludes the whole adapter tree by cfg.
- Fixture bin `task-vectoripc-fixture` is `required-features = ["vectoripc"]`;
  excluded from default/shipping builds.
- Static linking only (cc-compiled `vectoripc` static lib into the consuming
  binary): no new shipped DLL. Release-dir inventory re-checked with the
  existing NSIS gate logic: exactly `task.exe`, `task-mcp.exe`,
  `TaskManagerBridge.exe`; no diagnostics, no fixture, no native lib artifacts.
- No new service/executable is introduced by the verified surfaces: health is
  in-process adapter state, the sidecar remains the existing `task-mcp.exe`
  (feature-gated client), legacy default is preserved (feature OFF default).

## Binary-size measurement (agent-mcp, isolated offline release builds)

Executed 2026-12-13 in an isolated `%TEMP%` CARGO_TARGET_DIR, `--offline --locked`:

- Feature OFF: `cargo build --release --manifest-path agent-mcp/Cargo.toml`
  exit 0 (54.6s cold) — `task-mcp.exe` **961,024 bytes**.
- Feature ON: same + `--features vectoripc` exit 0 (34.0s incremental;
  compiled `cc 1.14.0`, `vectoripc-sys 0.1.3`, `vectoripc 0.1.3`, `task-mcp`)
  — `task-mcp.exe` **1,003,008 bytes** (SHA-256 `DB2EDC6E…8C23E`).
- **Delta: +41,984 bytes (+4.37%)** for the native-stack sidecar. No new
  shipped executable/DLL either way (static link into the same binary).
- Fresh OFF build is +1,024 B vs the previously staged sidecar baseline
  (960,000 B) — source drift in agent-mcp since staging, not a VectorIPC
  effect. `task.exe` ON/OFF deltas NOT measured here (heavy Tauri build;
  coordinator/acceptance lanes own full-build evidence).

## Wave 8 candidate-staging preflight (offline, read-only)

Script: `node scripts/verify-vectoripc-candidate-staging.mjs`
(executed 2026-12-13: **24 PASS / 0 FAIL / 0 SKIP, exit 0** on the
immutable candidate commit below; supersedes the earlier 23/0/0 run
against the dirty detached worktree);
shipping verifier re-run same session: 30/0/0 exit 0).

Candidate identity (detached POC worktree
`../vector-ipc-readiness-poc`, never written by this script):

- Immutable local candidate: branch
  `candidate/vectoripc-0.1.4-event-readiness`, commit
  `ed040a3863985b13ce25989210472b4cab96bea7`, worktree **clean**
  (0 uncommitted entries; `git describe` = `v0.1.3-4-ged040a3`).
  **No `v0.1.4` tag exists** — the 0.1.4 claim is candidate-local
  only, not an official release/tag (never claimed as such).
- Version claims: `package.json` = 0.1.4, CMake `project VERSION` = 0.1.4.
- `src/platform/win/vipc_win_pipe.c` SHA-256 exactly
  `0ED3FB02DCE683BF9F645DAC5CA024A20A8AF57EC7A31D2773F8A17048D49727`.

Diff scope vs shipping vendor (byte-level, all 7 manifest paths):
 exactly two files differ — `src/platform/win/vipc_win_pipe.c`
 (candidate implementation) and `include/vectoripc/vipc.h`
 (+23/−7 vs canonical HEAD; candidate SHA
 `C89F57E50396EB5A594332E2A6DB65545799A5E491A8E8D3F33E6CD51D437441`).
 **Header revision flagged:** a `vipc.h` change rides the canonical
 PROTOCOL/header + version decision (architecture §12.19 gate) and
 must never silently enter the shipping vendor. (Architecture §12.20
 meanwhile classified this candidate header diff as doc-only and
 ABI-stable — version macros + wait/accept/destroy comments, no
 symbol/enum/layout/wire/DACL change — approved to upstream
 promotion REVIEW only; still no re-pin authorized.) All other vendor
 paths (core C, protocol header, POSIX stub, LICENSE) are
 byte-identical candidate↔vendor.

Shipping pin proof (untouched by candidate staging): vendor 7/7 vs
 `MANIFEST.sha256`; sys/wrapper/consumers remain **0.1.3** (candidate
 0.1.4 NOT adopted); exactly one `links = "vectoripc"`; consumer locks
 pin sys 0.1.3 + unified `cc 1.14.0`; offline cargo graphs: feature OFF
 excludes the native stack in both consumers, feature ON resolves
 exactly one wrapper + one sys. No vendor repin, no release/tag/push,
 no installer published.

## Wave 11 isolated-stage receipt verification (non-shipping)

Script: `node scripts/verify-vectoripc-stage-receipt.mjs`
(executed 2026-12-13: **28 PASS / 0 FAIL / 0 SKIP, exit 0**;
candidate-staging and shipping verifiers re-run same session:
24/0/0 and 30/0/0, both exit 0). Inputs read (peer-owned, unedited):
`scripts/stage-vectoripc-candidate.mjs`,
`scripts/prepare-vectoripc-candidate-parity.mjs`,
`scripts/verify-vectoripc-candidate-staging.mjs`.

Stage under verification: `W:\Dev\task-vipc-014-Ux5MQ4` (outside the
repo; coordinator-built fixture+MCP on commit `ed040a3…`).
Independent checks passed:

- Receipt `candidate-stage.json`: schema `task-vectoripc-isolated-stage/1`,
  upstreamCommit exactly `ed040a3863985b13ce25989210472b4cab96bea7`,
  candidate version `0.1.4` (stage-local), shippingVersion `0.1.3`,
  `shippingModified: false`, stage path identity matches realpath.
- Blobs: all 7 staged vendor files re-hash to receipt digests;
  `win_pipe.c` = `0ED3FB02…49727`, `vipc.h` = `C89F57E5…0441` exact;
  the other five blobs equal the shipping MANIFEST digests (diff
  scope vs shipping = exactly {win_pipe.c, vipc.h}).
- Task inputs: all 7 receipted staged inputs re-hash identical
  (immutability re-check at verification time).
- Staged binaries (debug, stage-local only):
  `task-vectoripc-fixture.exe` 11,850,240 B
  (SHA-256 `521EFEC4…986A4`), `task-mcp.exe` 5,680,640 B
  (SHA-256 `00C8E6B7…9950E`) — present, hashed, outside the repo.
- Installer exclusions: shipping release dir still exactly
  `task.exe` / `task-mcp.exe` / `TaskManagerBridge.exe`; staged
  fixture exe absent there; staged MCP bytes differ from the
  shipping sidecar (distinct artifacts, no staged binary leaks
  into the shipping inventory).
- No shipping 0.1.4: shipping vendor 7/7 vs MANIFEST (win_pipe
  still canonical `D387773A…`), sys/wrapper/consumers still 0.1.3,
  and no `version = "0.1.4"` string in any shipping manifest.
- Graphs: `cargo tree --offline --locked` — feature OFF excludes
  the native stack in both consumers; feature ON resolves exactly
  one `links = "vectoripc"` chain (sys=1) in both.
- Secrets (bounded): no token/secret-shaped material in the receipt
  text; depth-3 filename scan of staged crates/agent-mcp/src-tauri
  sources found no token/secret/credential/`.env` artifacts.

No release, production change, vendor repin, or default switch.

## Not run by packaging (attributed, not claimed)

Full `task.exe` feature-ON/OFF builds and their size deltas, NSIS
bundle/install, canonical `npm test`/CTest, fixture suites (coordinator
70-pass native fixture), perf/parity measurements. Those belong to
coordinator/acceptance/performance lanes; packaging certifies the
manifest/lock/graph/vendor/installer-inventory surface only, in an
isolated opt-in (release/default promotion NOT ratified).

## Open packaging items

1. `/guard:cf` waiver-or-final-link (architecture decision; needs a final-link
   hook if required — none exists in the sys crate by Cargo design).
2. Any future native prefetch/readiness library: new upstream version +
   MANIFEST re-pin + package smoke + installer proof before Stage B refresh.
3. Release CI: `.github/workflows/ui.yml` remains frontend-only; this local
   verifier is the current gate until a packaging job exists.
