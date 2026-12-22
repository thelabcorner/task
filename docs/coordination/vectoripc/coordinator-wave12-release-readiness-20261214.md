# Wave 12 release-readiness evidence — Task × VectorIPC

**December 14, 2026. Status: NOT RELEASE CERTIFIED.** Isolated test implementation only. Task's shipping vendor, legacy transport default, and running application are unchanged.

## Source provenance (three distinct identities)

| Source | SHA-256 Windows C | Release state |
|---|---|---|
| Shipping Task VectorIPC v0.1.3 | D387773A6FF510A866D5D4C3C1C768DE4E7B19B359C67A8D161664AEB4DEF1EE | Unchanged; shipping pin |
| Committed local 0.1.4 candidate ed040a3 | 0ED3FB02DCE683BF9F645DAC5CA024A20A8AF57EC7A31D2773F8A17048D49727 | Local candidate, no SRW lock |
| Isolated uncommitted SRW-hardened candidate | 05007D5BA7F4D7BFD5DE6BAF1A962394E1E6DB1057A4CEAA3D5049BFA6889A76 | Experimental; NOT in upstream tag or shipping Task |

The hardened source is in W:\Dev\vectoripc-w11-handle-safe. Its regression test SHA-256 is 1C6361149F6D9D5EA330A4BE9E25CB02B08715A9A9A57E4AE6553EE9194B2E25.

## Native handle-lifetime breakthrough

The previous atomic HANDLE rechecks left a TOCTOU gap where a concurrent writer could close/recycle the numeric Windows pipe handle during GetOverlappedResult or CancelIoEx. The new native implementation adds a channel-owned SRWLOCK shared lease for each ReadFile, WriteFile, PeekNamedPipe, GetOverlappedResult and CancelIoEx operation, and exclusive lease for CloseHandle/DisconnectNamedPipe. No lock is held across overlapped event waits. Errors on revoked handles fail closed as NOT_CONNECTED, and unsettled kernel-owned memory is quarantined.

Test proof: MSVC Release compile PASS, CTest 10/10 PASS, 100 consecutive full cancellation-fault executable runs PASS including close-at-syscall interleaving; repository npm test with C/C++ package consumers PASS; git diff --check PASS. Four native pipes x 40 requests of 250ms with exact post-idle frames PASS. Mean native 250ms wait cost 260.804ms; max 264.312ms. Independent security-review-wave12.md and vipc-audit.md §32 concur on the channel lock design. The server listen_pipe remains under the documented single-acceptor and destroy-not-race contract; no general concurrent server destroy safety is claimed.

## Real Task application integration

A new isolated Task source stage W:\Dev\task-vipc-014-WjIWAA was generated using scripts/stage-vectoripc-hardened-experiment.mjs. It contains the hardened C ONLY in its separate vendored source, with its own digest receipt schema task-vectoripc-isolated-hardening/1. It explicitly cannot pass ordinary official candidate promotion. Task's production v0.1.3 source remains unchanged and verified by scripts/verify-vectoripc-hardened-stage.mjs.

Both actual Rust process binaries compiled offline/locked:
- Task fixture with features vectoripc,diagnostics: SHA-256 dc523c280751e633861b99f4b3e0f83c14569e3a6a051d0af1d2427b2d5e5662.
- Task MCP client with feature vectoripc: SHA-256 a7e724387b199c42427673f45c614c7d0253de828750b6bb926f5b17069a13e5.

Real separate-process, actual Monitor → AgentAccess → MCP **frozen-data ABBA×3** PASS: 1080/1080 requests, 48/48 workload blocks, all 4 externally pinned SHA-256 digests exact, every operation 100% equal on legacy and VectorIPC, zero volatility normalization. Result file (host TEMP): task-vipc-w12-hardening-frozen-abba3.json. Both correctnessGatePass and crossTransportResponseEqualityVerified are true.

The initial isolated frozen run found a test-contract error: inspectProcess RPC expects expectedCreationTicks, not creationTicks. The test was corrected without modifying the oracle, Task implementation or native backend, then rerun to green.

Frozen-workload median-of-six-block p95 (milliseconds):

| Workload | Legacy | Hardened VectorIPC | Native advantage |
|---|---:|---:|---:|
| status | 2.2241 | 1.5971 | 28.2% |
| findProcesses proc-01 | 2.9170 | 2.4924 | 14.6% |
| inspectProcess pid5119 | 2.1912 | 1.9831 | 9.5% |
| recentHistory limit1 | 2.8557 | 1.9707 | 31.0% |

**Three of four fail the proposed >=30% p95 gate.** This is a debug/headless fixture on a live workstation, not production-tail certification.

Separate real LIVE/normalized ABBA×3: 600/600 MCP requests correct, no exact response equality claim. Status p95 legacy 1.709ms vs native 1.310ms (23.35% better); findProcesses25 legacy 3.563ms vs native 3.513ms (1.41% better). This run also does not meet 30% acceptance.

## Fail-closed release audit

Implemented new read-only scripts:
- scripts/stage-vectoripc-hardened-experiment.mjs (non-shipping staged source derivation)
- scripts/verify-vectoripc-hardened-stage.mjs (staged source/input/vendor hash checks)
- scripts/prepare-vectoripc-hardened-parity.mjs (real client/server live task fixture)
- scripts/prepare-vectoripc-frozen-parity.mjs (four expected digests from independent Wave11 oracle)
- scripts/audit-vectoripc-release-readiness.mjs (B1–B8 machine gate ledger, every frozen response SHA checked, native source/binary/contract provenance and 300s proof requirements)

Tests in tests/vectoripc-release-readiness.test.mjs verify strict rejection of tampered per-sample digests, fabricated 300-second flags without actual source-bound per-sample evidence, and live conformance falsely labeled exact equality. 4/4 negative/positive tests PASS. Machine ledger baseline is NOT_RELEASE_CERTIFIED with native, exact frozen and live checks green but release gates blocked. The release ledger never promotes an untagged candidate just because tests pass.

## Explicit open release blockers

1. The hardened native code must be ratified, committed and version/tagged in upstream VectorIPC (B1); its source SHA differs from committed candidate ed040a3.
2. Task Stage B official vendor re-pin and installer/build checks must bind the exact upstream immutable tag (B3), not the uncommitted test stage.
3. >=30% native vs legacy p95 threshold is unmet for most operations, and production p99/CPU/alloc/saturation/H5/H6 load tests remain open (B4/B6).
4. The 300-second **real MCP authenticated engaged-session** test for legacy and VectorIPC was started with the frozen Task fixture. It must finish and its result must be validated before any qualification claim; periodic 5s authenticated status heartbeats are **not** zero-traffic idle.
5. Full shipped Tauri/WebView2 in-app E2E, Windows hosted UI CI and actual packaged installer (B7/B8) remain unverified.

**Verdict: NO RELEASE / NOT CERTIFIED.** The native VectorIPC Cargo feature remains default OFF; Task's legacy path remains the shipping default.
