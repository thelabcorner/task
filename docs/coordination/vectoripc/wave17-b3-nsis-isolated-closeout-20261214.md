# Task × VectorIPC W17 — isolated NSIS artifact closeout (NOT RELEASE CERTIFIED)
**2026-12-14 · B3 packaging and B4 Task native source qualification, scope-limited.**

## Actual achieved output

An **isolated** Task source snapshot `W:\Dev\task-vipc-014-KVmOJX`, pinned to W17 native v0.1.4 experimental branch (NOT upstream-released), successfully compiled both optimized Task/MCP executables, inserted the exact W17 MCP bytes into its Tauri `externalBin` slot, and completed a Tauri NSIS bundle build. The bundled executable bytes were independently extracted and compared with 7-Zip. **No installer was executed, no application was installed, and no shipping Task code/vendor was promoted.**

| Artifact | SHA-256 | Result |
|---|---|---|
| Experimental upstream native source (`vipc_win_pipe.c`) | `f4bbbfe1682c7d6dd8ad4422aa9ef7568b15073e7968e2626ff038aa8867ce5a` | Verified at W17 branch commit `2589c9c7ffddbdcc2206b50d48a37abc0a2257d3` |
| Pre-bundle optimized Task executable | `a762a4a5426a34ee72a5c91f9fe98264fea54279c58e2337755f031bff3fd3f8` | Local optimized first build, **not** reused as postbundle identity |
| Matched optimized Task MCP | `95b5365ab8bbde425e224b60013b9182cd27c9de59716aa0e29ee47df75d5da6` | Exact same bytes in `agent-mcp/target/release/task-mcp.exe` and Tauri `externalBin` |
| Post-Tauri-build `task.exe` | `6e4b45c8056709632e5ac8e45e650667f055a903a17e32a4c0cbba004ab43b21` | Tauri rebuilt Task before bundling; changed size/content from manual standalone build |
| Embedded NSIS `task.exe` | `5a36b9b556250a63d23791ab4b07cc4c90c5d4ad4f570a5d068939eafdb1a543` | Equivalent to post-Tauri-built Task exe **only** via separately verified Tauri UNK→NSS 3-byte bundle marker patch |
| Embedded NSIS `task-mcp.exe` | `95b5365ab8bbde425e224b60013b9182cd27c9de59716aa0e29ee47df75d5da6` | **Exact byte identity** to staged native v0.1.4 MCP |
| Embedded NSIS `TaskManagerBridge.exe` | `c97e4f3f930d31df65e0e8f24b58669551f49c8546d695f23b56fe97f21066ec` | **Exact byte identity** to post-Tauri-built bridge |
| NSIS installer | `4451a9d0c1bcb46bb55ae05f5246a0ded0c49a36a3633006ae56a9aeb7ed1fe2` | 5,164,163 bytes (~4.92 MiB), archive content and freshness checks passed. **Authenticode NotSigned** |

Installer path: `W:\Dev\task-vipc-014-KVmOJX\src-tauri\target\release\bundle\nsis\Task_0.1.0_x64-setup.exe`.

**Tauri command:** isolated stage workdir, external Task checkout's Tauri CLI, `build --runner W:\Toolchains\Rust\cargo\bin\cargo.exe --config src-tauri/tauri.release.conf.json --features vectoripc --bundles nsis --ci --no-sign`. Build exit 0, compiled Rust optimized with unused-code warnings only, ran `makensis` successfully. Explicit `--no-sign` makes the status intentionally unsigned. The installer was not executed.

## Why this work was important

The stage generator originally copied Task's **old shipping MCP** into `src-tauri/binaries/task-mcp-x86_64-pc-windows-msvc.exe` (990,720 bytes), while its experimental app and MCP source declared native **v0.1.4**. Packaging without intervention would have bundled a stale-vendor companion. The fail-closed stage-only sidecar tool replaces this exact slot with the compiled W17 MCP bytes and writes a pre-bundle source/byte receipt. It refuses shipping checkout paths and absent or unverified binaries.

During actual NSIS packaging, Tauri **rebuilt** the Task executable. Therefore a pre-bundle `task.exe` SHA can no longer attest the final archive. The source-matched receipt remains immutable and the read-only verifier explicitly detects `taskRecompiledByBundle:true`, requiring independent archive-byte comparison. The dedicated W17 NSIS inspector then compares all three extracted executable payloads against the **actual postbundle release files**, accepting only the known 3-byte Tauri marker patch for Task itself. MCP and bridge permit **no binary deltas at all**.

The original shipping `scripts/verify-windows-mcp-installer.mjs` is deliberately NOT modified to accept arbitrary `--sidecar` paths. A separate `scripts/inspect-vectoripc-w17-nsis-stage.mjs` takes a single source-bound `--stage` and checks the exact stage-local sidecar, release outputs and NSIS artifact. This avoids a spoofable reference-file override in the official release gate.

## Inspectable evidence and tests

- `W:\Dev\task-vipc-014-KVmOJX\candidate-stage.json`: 35 passing checks, W17 native SHA and three Task lifecycle source hashes.
- `docs/coordination/vectoripc/wave17-b4-lifecycle-with-raw-logs.json`: 118 executed Rust tests (29 real Task AgentAccess, 5 integration entrypoint, 84 native fault resilience) plus 1 intentionally ignored subprocess fixture entry, full Cargo logs and test-executable hashes.
- `W:\Dev\task-vipc-014-KVmOJX\vectoripc-matched-release-sidecar.json`: immutable source-bound pre-bundle sidecar receipt.
- `docs/coordination/vectoripc/wave17-isolated-nsis-inspection.json`: archived isolated NSIS archive listing verdict, all extracted file SHA comparisons, matching sidecar and freshness.
- `scripts/inspect-vectoripc-w17-nsis-stage.mjs`: read-only, inspect actual stage archive, no arbitrary reference-sidecar override, outputs NOT_RELEASE_CERTIFIED.
- `scripts/verify-vectoripc-b4-lifecycle-evidence.mjs`, `scripts/qualify-vectoripc-b4-lifecycle.mjs`: independently verify real Task and fault-suite evidence.
- `.github/workflows/native-transport.yml`: new Windows native feature ON/OFF, real Task test and release-build CI definition; **not yet run by hosted GitHub**.
- `tests/vectoripc-w17-nsis-inspector.test.mjs`, `tests/vectoripc-w17-matched-sidecar.test.mjs`, `tests/windows-mcp-installer.test.mjs`, `tests/task-nsis-verifier.test.mjs`: positive/negative artifact, byte hash and wrong-sidecar-spoof checks.

A targeted Node suite covering the B3/B4 artifact, hosted CI contract, installer archive and sidecar safety completed **26 passes, 0 failures, one deliberately skipped shipping-installer opt-in test**. Existing B4 staged Rust tests completed 118/118 executed passes and source-verifier 35/35. Task + MCP Rust configurations compiled successfully with VectorIPC OFF and ON.

## Strictly unclosed production release gates

1. **B1:** Upstream v0.1.4 source PR #4 remains open/draft and is not an official immutable tag or ratified release.
2. **B3:** This experimental NSIS is **unsigned** (`Get-AuthenticodeSignature=NotSigned`); no signature authority, installer installation, repair, upgrade, per-machine permission, uninstall and rollback cycles. Shipping Task remains v0.1.3 and legacy-default.
3. **B4:** Real Task-native source-level lifecycle and contention pass, but **no installed packaged Task 4-client/H5/H6 load/slowloris/reconnect under App/WebView2**.
4. **B6:** Prior 8,000-sample optimized performance evidence is pinned to an earlier W17 Stage `37kjgo` with different Task lifecycle source. New K stage requires its own matched full source performance evidence, long-run resource and CPU/allocator measurement.
5. **B7:** No verified native Tauri/WebView2 full user journey, although an NSIS installer now exists.
6. **B8:** New workflow is local source-only. The Task checkout has **unborn Git HEAD and no remote**; no immutable hosted Task CI run or source-release certificate.

**Bottom line:** B3 isolated build and binary-equivalence requirements have substantially stronger true executable evidence, and B4 real source integration passed. **Still NOT RELEASE CERTIFIED.** The old 5/12 official source-gate ledger should not be relabeled “ready” using these new experiments; a future independent full application/source-bound ledger is necessary.
