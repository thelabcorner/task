# Task × VectorIPC Wave 16 — source-bound release qualification

**2026-12-14 — NOT RELEASE CERTIFIED.** This report is a rolling source-specific evidence ledger. Never substitute a green Wave 15 result or a green native unit-test suite for Wave 16 packaged Task release certification.

## Canonical source identities

| Component | Identity |
|---|---|
| VectorIPC W16 Git source commit | `940d7ce8c8487c655b66c8a504c85206a5802814` |
| W16 Windows C SHA-256 | `02231a5afd6f7081156652657334aba0dfba43ccd798e3e86ae2d6ef6a508b37` |
| W16 adversarial fault-test SHA-256 | `9bc86c371020a14e79b448c24184e1842f092c4506e8908d376aa575f497fc29` |
| W16 Task isolated stage | `W:\Dev\task-vipc-014-1U1Xfz` |
| W16 stage hardeningKind | `W16_COMPLETION_BOUNDS_AND_HEADER_PREFLIGHT` |
| Task shipping v0.1.3 Windows C SHA-256 | `d387773a6ff510a866d5d4c3c1c768de4e7b19b359c67a8d161664aeb4def1ee` |
| Upstream candidate review | [VectorIPC draft PR #4](https://github.com/thelabcorner/vector-ipc/pull/4) |

Stage B3 checker `scripts/verify-vectoripc-w16-stage.mjs` reported **31 passed, 0 failed**, including a check that the native C source matches the committed branch bytes, the complete stage file inventory, native manifests and Task lockfiles, and that the shipping v0.1.3 native vendor is unaltered. Its status is `EXPERIMENTAL_COMMITTED_BRANCH_NOT_RELEASE`; it is **not** a release/tag or licensed promotion to ship.

## Implemented native behavior

- Event-driven non-consuming one-byte prefetch readiness instead of Windows scheduler-quantized PeekNamedPipe sleep polling.
- Short shared/exclusive Windows SRW native pipe HANDLE lifetime leases; no held lock across an overlapped wait.
- Read/write busy slots acquired before post-CAS poison/open inspection; no reset of an unresolved OVERLAPPED.
- Channel-owned overlapped staging, persistent events and completion DWORDs through an ambiguous stuck cancellation; no returned C stack or Rust borrow remains in a kernel-pending request.
- Geometric persistent read/write staging capped at 256 KiB per direction, streamed over the same 16 MiB frame protocol.
- Outbound staging preflight before header emission, allowing an allocation error to leave the outgoing frame synchronized.
- Additional W16 fail-closed: an impossible completion count greater than the requested segment fails `IO/INVALID_DATA` and poisons the framed channel, without offset wrap or uninitialized caller output.
- Additional W16 recovery: initial read header-stage OOM is preflighted before consuming any bytes and allows a retry; payload-stage OOM after header consumption remains terminal.

The C ABI, VIPC/1.0 framing and SDK-preview v0.1.3 vendor/manifests were not changed. W16 is a new source identity: do not inherit the 1,080-response or 300-second evidence from W15 even though the API/wire shape is compatible.

## Native local test record

W16 `npm test`: **13/13** CTest, plus installed package-consumer smoke, PASS.

W16 MSVC `npm run test:analyze`: PASS.

W16 MSVC AddressSanitizer `npm run test:asan`: PASS.

W16 `npm run test:stress`: PASS, including 2,000 accept-cancel cycles, 500 blocked-write cancels (unchanged handle census), 20 × 5,000-ms readiness long-idle rounds, 100,000 messages per full-duplex direction, 1,000,000 frame soak at up to 4 KiB, and 50,000 frame soak at up to 256 KiB. These are local physical Windows native tests, not GitHub hosted or packaged Task proof.

## W16 real Task frozen equality

**Evidence supersession notice:** The first `wave16-frozen-abba-*` contract accurately bound the native C digest and compiled stage, but incorrectly placed the base `ed040a3` candidate commit in its `sourceCommit` field. Its correctness measurements remain a historical debug comparison, **not final source-commit attestation**. The generator now derives the actual committed W16 `940d7ce` from the stage receipt, labels `candidateBaseCommit` separately, and all independent B6 verifiers reject stale or forged source-commit metadata. New `-v2` source-bound contracts are required for final acceptance; never silently rewrite an original result.

Source-pinned staging scripts build the actual Task Monitor + AgentAccess fixture and real Task MCP executable from the W16 vendored native source using `cargo build --offline --locked` in a separate worktree.

Evidence:
- `wave16-frozen-abba-contract.json`: SHA-256 `bd511f04ecd5dfe9be16d580a10c4235514d39273ab5be533f5fdec14c03d449`.
- `wave16-frozen-abba-result.json`: SHA-256 `163bb27cddf99cd652c0d5b5b3e47ad14116f821a7b7f308d45776f740b2c52d`.

ABBA ×3 used separate real server and MCP-client processes, both native and legacy transports, 4 externally SHA-pinned frozen operations with **1,080/1,080 identical result digests**, zero volatility normalization, zero failures, `correctnessGatePass:true` and `crossTransportResponseEqualityVerified:true`.

| Frozen RPC | Legacy median-block p95 µs | W16 native p95 µs | Improvement |
|---|---:|---:|---:|
| status | 2437.75 | 1685.20 | 30.87% |
| findProcesses-proc-01 | 3420.40 | 3335.20 | 2.49% |
| inspectProcess-5119 | 2368.95 | 2631.40 | **11.08% regression** |
| recentHistory-1 | 3728.50 | 2731.20 | 26.75% |

**Only 1/4 workloads meets the proposed >=30% p95 threshold.** The legacy/native p95 is noisy and debug/headless with many costs outside native transport. It is not statistically sufficient for release p99/CPU/alloc/saturation claims; no measured speed-up should be marketed as a blanket property.

## Open, independently required release gates

1. **B1:** PR #4 reviewed, merged as appropriate and immutable official native 0.1.4 tag (not yet done).
2. **B3:** official vendor pin advanced only after native release ratification and reproducible signed packaged Task NSIS/installer build (not done; shipping intentionally unchanged).
3. **B4/H5/H6:** real Task 4-client saturated shutdown/fence/crash handling under production contention, not just native unit tests.
4. **B6:** Wave16-source-specific 300-second engaged authenticated MCP sessions in both transport modes; live normalized task workloads; p95 >=30% on all accepted calls, production p99 and allocation/CPU/memory.
5. **B7:** actual Task Tauri/WebView2 desktop application E2E, not the headless fixture.
6. **B8:** real Windows GitHub Actions workflow result green on exact W16 native commit and packaging CI, not merely uploaded CI YAML.

Release ledger tool `scripts/audit-vectoripc-release-readiness.mjs` explicitly treats an experimentally committed W16 branch as **non-shipping**, enforces source-specific receipts and refuses cross-wave 300-second evidence. Complete Wave16 live and held-session evidence must be attached before a qualified verdict is recorded.
