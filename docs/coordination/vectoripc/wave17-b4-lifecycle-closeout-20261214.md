# Wave 17 — B4 native + real Task AgentAccess lifecycle closeout
**Date:** 2026-12-14 · **Scope:** Local isolated Windows source-bound correctness qualification, **NOT release certification**

## Verdict

**EXPERIMENTAL_NATIVE_AND_TASK_LIFECYCLE_VERIFIED_NOT_APP_RELEASE.** The exact W17 upstream native candidate and revised Task application-facing lifecycle code ran and passed 118 executed Rust tests, one fixture child entry intentionally ignored in the listing but invoked by a cross-process test. No failure. This settles substantial source-level B4 risks; **packaged Tauri/WebView2/NSIS H5/H6 and production-hosted CI remain blocked**.

The formal 12-gate shipping ledger must still consider B4 production contention / H5-H6 **BLOCKED** until actual packaged Task is exercised. New evidence does not justify switching the legacy default or promoting native v0.1.4 without official upstream ratification.

## Changes directly implemented

In `src-tauri/src/agent_bridge.rs`:
- Introduced **`adapter_transition: Mutex<()>`** only for serialized listener lifecycle operations. Previous implementation removed stale adapter from the slot before its listener joined, permitting a competing start to bind an OS endpoint still owned by a closing listener. Transition guard spans stop/join and rebind without holding the dispatcher `state` lock or adapter slot while joining. Per-request transport path and hot-poll data structure unaffected.
- Added `start_vectoripc_adapter_for_generation` to require the **exact** generation captured by integration. Re-checks after native bind; stale launches fail closed, do not publish a dead listener.
- Added `stop_vectoripc_adapter_for_generation` and `stop_vectoripc_adapter_matching`. A stale startup cleanup is now unable to stop the newer valid generation. Unconditional stop still exists for explicit owner shutdown.
- Added 3 real Task integration regressions: **12 concurrent stop/start cycles with native rebind**, **4 authenticated Task channels + fifth admission fence + revoke/rotate/re-enable**, and **stale-G cleanup cannot kill new-G listener**.

In `src-tauri/src/vectoripc_server.rs`: replaced integration start/cleanup using independently recaptured generation and unconditional stop with **exact captured-generation startup and conditional generation-scoped cleanup**.

The new tests exercise production `AgentAccess`, real Monitor and its sampler, production endpoint `task.snapshot`, per-session credentials and actual Task `dispatch_payload`—not exclusively synthetic adapter callbacks.

## Pinned isolated source

- W17 isolated Task stage: `W:\Dev\task-vipc-014-KVmOJX`
- Native upstream PR: `https://github.com/thelabcorner/vector-ipc/pull/4` (open draft at inspection)
- Native source commit: `2589c9c7ffddbdcc2206b50d48a37abc0a2257d3`
- W17 native implementation SHA-256: `f4bbbfe1682c7d6dd8ad4422aa9ef7568b15073e7968e2626ff038aa8867ce5a`
- Unchanged Task shipping vendor v0.1.3 SHA-256: `d387773a6ff510a866d5d4c3c1c768de4e7b19b359c67a8d161664aeb4def1ee`
- Stage receipt SHA-256: `f5f7eec0024d6f9254da0171f54e493c61fd1788a682be57e5f09bc17564e1fc`
- Task AgentAccess SHA-256: `90d65ba6b326b55f03047c13442120e55def550a5db8a69fd21514962ecd3d58`
- Task integration entrypoint SHA-256: `5b5cb5e9c701a15d8371189749ab83abc8b214633a29df3ce9defbdc369bf69d`
- Task listener health SHA-256: `18506884707fabf445451aceb2543f6aa31939ce84cc37ece1ed9d939506e311`

The stage generator now records the three Task lifecycle source identities in `candidate-stage.json`. `verify-vectoripc-w17-stage.mjs` validates **35 checks** and exposes `lifecycleSourceBound:true`. Older 31-check native-only stage receipts explicitly remain `lifecycleSourceBound:false`; never reuse previous W17 frozen timing results as proof of the revised Task application source.

## Test qualification

| Actual stage K source suite | Verified result |
|---|---:|
| `agent_bridge::tests::` — real Task AgentAccess | 29 passed |
| `vectoripc_server::tests::` — generation + sanctioned endpoint | 5 passed |
| Separate native fixture: resilience/health/H6/R1/auth/client | 84 passed, 1 child-entry intentionally ignored |
| Stage hash verification | 35 passed |
| Source-bound B4 qualifier | PASS — 118 test results verified |

All Rust tests ran `cargo test --offline --locked --jobs 1`; all tests were executed with `--test-threads=1` due singleton production endpoint and CPU contention. The test cache was deliberately located in `W:\Dev\task-vipc-014-E3K10a\src-tauri\target`, while **all manifest paths pointed to K stage**, not the shipping checkout.

Evidence files:
- `docs/coordination/vectoripc/wave17-b4-lifecycle-with-raw-logs.json`: test commands and exact complete stdout/stderr, executable hashes, test names, source pin. Non-shipping verdict.
- `scripts/qualify-vectoripc-b4-lifecycle.mjs`: fail-closed re-run qualifier; no self-signed release claims.
- `scripts/verify-vectoripc-b4-lifecycle-evidence.mjs`: verifies stage provenance and replays test logs, checks counts, test names, executable SHA, and command manifest binding.
- `tests/vectoripc-b4-lifecycle-evidence.test.mjs`: adversarial tampering and historical native-only stage rejection. **Six tests passed**.
- `tests/vectoripc-hosted-native-preflight.test.mjs`: checks hosted native build workflow's feature ON/OFF, B4 serial test commands, no fabricated production certification. **Four tests passed**.

The replay verifier positively re-read the exact 118 passing test names from complete Cargo output and checked the two actual test executable hashes against their now-source-bound files. A falsified log byte, missing/altered test name, missing executable, forged release flag, or native-only historical stage is rejected. **10/10 evidence/CI contract tests passed (zero skipped when the historical stage is supplied).**

Additional K-stage compilation results: `cargo check --offline --locked` succeeds for both **Task native feature OFF and ON** and for both **MCP sidecar feature OFF and ON**. This establishes Rust feature-graph compilation, not binary packaging.

A new `.github/workflows/native-transport.yml` defines a hosted Windows Task native preflight: exact frontend build, Task and MCP feature OFF/ON, real AgentAccess and native adapter fault tests, release Task/MCP binary builds, and output binary SHA-256 recording. **This is source-only; its GitHub Actions run is not verified** because the Task checkout currently has no HEAD commit or Git remote. The workflow itself labels the output as non-certified and contains no release-tag, signing, or installer step.

The optional historical artifact `wave17-b4-lifecycle-source-bound.json` is an earlier abbreviated report without the inspectable raw logs. Prefer **`wave17-b4-lifecycle-with-raw-logs.json`** for independent verification.

### Reproduce the exact results

```powershell
node scripts/verify-vectoripc-w17-stage.mjs --stage W:\Dev\task-vipc-014-KVmOJX
node scripts/qualify-vectoripc-b4-lifecycle.mjs --stage W:\Dev\task-vipc-014-KVmOJX --target-dir W:\Dev\task-vipc-014-E3K10a\src-tauri\target --out <new-B4-evidence-file.json>
node scripts/verify-vectoripc-b4-lifecycle-evidence.mjs --report docs/coordination/vectoripc/wave17-b4-lifecycle-with-raw-logs.json
node --test tests/vectoripc-b4-lifecycle-evidence.test.mjs
```

Output paths are immutable and refuse replacement. The replay verifier never launches Task or performs any build.

## What's STILL required before release certification

1. **B1:** upstream v0.1.4 branch approved, merged/tagged with ABI and security review. PR #4 currently draft/open.
2. **B3:** authorized canonical Task repository, exact source revision/feature ON/OFF `task.exe` and `task-mcp.exe` release binaries, consistent Cargo/MANIFEST pins, actual sidecar + WebView2 NSIS installer, upgrade/uninstall and signing decisions. Shipping source is still v0.1.3.
3. **B4 production gate:** independently packaged Task user flow, simultaneous four authenticated real MCP clients, fifth-client behavior, H5/H6 stop/restart/generation deadlines under sustained load, untrusted peer and slowloris fault injection, reconnect and rollback on same source. Native synthetic+real App unit/integration now PASS but **is not packaging evidence**.
4. **B6:** new K lifecycle source requires its own contemporary frozen/live release-binary p95/p99 CPU/allocator/quiet-host measurements and old transport parity. Historical W17 performance reports are pinned to older Task stage receipt; cannot attest K.
5. **B7:** true Tauri/WebView2 renderer workflow with real user-driven agent enable/disable/reconnect. Static React or fixture tests do not satisfy it.
6. **B8:** hosted Task Windows build/test/install CI on an immutable committed Task Git revision; this checkout still has an unborn HEAD and no origin remote.

### Additional B3 packaging discrepancy discovered during this cycle

The isolated W17 snapshot inherits the currently shipping `src-tauri/binaries/task-mcp-x86_64-pc-windows-msvc.exe` (990,720 bytes); its `agent-mcp` manifest, however, is repinned to native v0.1.4. Therefore, an otherwise successful native release build **must not be bundled with the inherited sidecar**. A Task v0.1.4 native-enabled build combined with the legacy v0.1.3 MCP binary is not a ratified matched package.

New source-only fail-closed tools:
- `scripts/stage-vectoripc-w17-matched-sidecar.mjs` requires exact W17 lifecycle source, built optimized Task and MCP binaries, matching native 0.1.4 manifests and sanctioned Tauri `externalBin`; it copies the newly built sidecar **only within the isolated stage**, preserving the previous stage-sidecar digest and a source-bound receipt. Refuses incomplete/unknown builds and duplicate receipts.
- `scripts/verify-vectoripc-w17-sidecar-staging.mjs` replays the hashes and checks the staged `externalBin` byte-for-byte against the actual optimized MCP binary. Does not claim an NSIS build was run, installed, upgraded, uninstalled or signed.
- `tests/vectoripc-w17-matched-sidecar.test.mjs` asserts shipping checkout is never staged, missing release inputs fail closed, and any receipt remains explicitly non-certified. **3/3 tests passed**, before the optimized app executable was built.

This is a packaging-integrity closure *design and implementation*, not final B3 shipping proof. The stage still requires both binaries and an actual signed/installed NSIS qualification before B3 could pass.

**Operational rule:** legacy remains the Task default and upstream native v0.1.3 remains shipping. No shadow endpoint, background native service, unsafe replays, or credential exposure introduced.
