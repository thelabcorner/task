# Wave 11 — VectorIPC candidate vs pinned Task real-dispatcher parity

Date: December 14, 2026. Coordinator evidence. All source/binaries remain isolated; no Task default or shipping vendor change. The native 0.1.4 label is a LOCAL CANDIDATE CLAIM, NOT an official upstream release.

## Source/build provenance

- Shipping Task 0.1.3 native Windows pipe SHA-256: D387773A6FF510A866D5D4C3C1C768DE4E7B19B359C67A8D161664AEB4DEF1EE.
- Isolated upstream commit: ed040a3863985b13ce25989210472b4cab96bea7; event candidate native SHA-256: 0ED3FB02DCE683BF9F645DAC5CA024A20A8AF57EC7A31D2773F8A17048D49727; revised header SHA-256: C89F57E50396EB5A594332E2A6DB65545799A5E491A8E8D3F33E6CD51D437441.
- Candidate stage: W:/Dev/task-vipc-014-Ux5MQ4. Created with scripts/stage-vectoripc-candidate.mjs; its candidate-stage.json pins seven upstream vendor blobs and seven Task source inputs.
- Both staged binaries built successfully offline/locked: Cargo features vectoripc, task-vectoripc-fixture and task-mcp, exit 0. Built fixture SHA-256: 521EFEC497BE1165F0F760E6E253A0DA7F59AF6B509919E3BCD43914DA3986A4. Built MCP SHA-256: 00C8E6B751AC8DCF508C0F026CC040857EB36982073DFF39179DA1D3C1B9950E.
- scripts/verify-vectoripc-candidate-staging.mjs: 24/24 pass, vendor remains 7/7 intact and 0.1.3 in Task, feature-off trees contain no native stack.
- scripts/prepare-vectoripc-candidate-parity.mjs verifies source blobs, stage receipt, and built binary identities and emits isolated non-shipping experiment contract. Dry-run with 300s engaged hold gate passes without starting processes.

## Measured real Task headless Monitor/AgentAccess over MCP

Each build: ABBA (legacy/native/native/legacy) x 3; six blocks per mode; each block 30 status + 20 findProcesses25 actual Task tools/call requests. 600 per build, 1200 total. All correctness checks pass, exit 0; LIVE normalized data, NOT frozen content equality.

Median-of-six per-arm p95 in microseconds:

| Workload | Pin legacy | Pin native 0.1.3 | Candidate legacy | Candidate native 0.1.4 |
|---|---:|---:|---:|---:|
| status | 1628.90 | 15757.10 | 1947.90 | 1474.15 |
| findProcesses25 | 3912.55 | 15988.50 | 4777.35 | 4053.35 |

Candidate native p95 is 90.645% lower than pinned native for status, 74.648% lower for findProcesses. Candidate versus its own contemporary legacy control is 24.321% faster status and 15.155% faster findProcesses, below the proposed >=30% gate. Legacy control drift between the separate benchmark sessions was 19.584% status and 22.103% find; cross-version native speedups are promising directionally but not independently controlled causal findings. All results are development-only, not release evidence.

Evidence artifacts on the host TEMP:
- task-vipc-pinned-wave11-reps3.json
- task-vipc-candidate-wave11-reps3.json
- task-vipc-controlled-comparison-wave11-verified-binaries.json
- task-vipc-candidate-wave11-results.json (earlier one-repetition ABBA + short engaged hold)

New read-only scripts/compare-vectoripc-parity-artifacts.mjs checks source identities, staged fixture and MCP executable hashes, contract sha256, fixture topology, workload names/counts, six rep blocks per mode, actual non-error latencies, exact result flags, stage version, and independent legacy controls. Report always explicitly says adoptionCertified:false and exactFrozenResponseEqualityVerified:false for these LIVE normalized inputs.

## Guardrails and follow-up

- Acceptance audit R1: qualifying 300s fixture now requires canonical real Task engaged MCP holder script and EXACT positional mode/endpoint/pipe/proof/interval args; fake hold proof writers fail before launching servers. Tests cover spoofed holder and interval mismatch; combined provenance and hold contract checks 10/10 PASS. 36s prior authenticated client hold crossed the 30s worker idle window successfully but was correctly NONQUALIFYING for 300s.
- Wave10 fault worker independently implemented seven additional H5 native adapter tests (24 total incl unit) and twice verified 24/24 pass; clippy -D warnings pass. Synthetic dispatcher scope only. Real Task same-session cross-transport test independently passed (26/26 feature-on, 20/20 feature-off) but a fully frozen external dataset is still owed.
- Wave11 worker lanes reseeded for exact frozen snapshot/oracle, timing decomposition, native event/cancel/security, isolated packaging, and independent acceptance review.

Still required: frozen Task response equality, 300s Task engaged session, contention/CPU/allocations/p99, >=30% native-vs-legacy p95 under equal correctness, official upstream release/version decision and Task Stage B pin, shipped in-app E2E and hosted CI. NO RELEASE; current Task legacy default remains unchanged.

## Post-audit isolated native hardening: W11-1

Independent security-review-wave11.md identified a latent stale numeric pipe HANDLE after simultaneous writer poison during an overlapped readiness wait. I created a NEW detached worktree W:/Dev/vectoripc-w11-handle-safe at the same ed040a3 parent; the original benchmarked candidate, canonical repo and Task shipping source have NOT been edited. In that new research worktree I implemented guarded read-wake/cancel completion revalidation and deterministic writer-poison injection (wake + timeout). The guard classifies a revoked channel as NOT_CONNECTED / WAIT_READABLE / INVALID_HANDLE, and preserves read_pending until kernel completion so destroy quarantines unsettled overlapped storage.

Evidence: MSVC VS2022 Release targeted fault build EXIT 0; targeted cancellation CTest 1/1 PASS; full native CTest 10/10 PASS; full repository npm test EXIT 0 (C/C++ package smoke included, not an Illustrator-runtime test); fault-test executable repeated 25/25 PASS with both injected revoke branches each run; git diff --check EXIT 0. Research source SHA 0C8DFBB75CA82D5431972F4DF6DFB87F4723812C3D26F044E01D7B9413D987 and test SHA CBEAFB7AD1A06CAF0EFB8EF9562BD8F6A59FA8D2E9259F1EFF334FEA4710D9BC. Detailed design and residual lifetime concerns: W:/Dev/vectoripc-w11-handle-safe/docs/W11_READINESS_HANDLE_HARDENING.md.

Important limitation: simple atomic pre/post-validation does not eliminate the narrow check-to-use TOCTOU gap if a writer closes the handle immediately after revalidation; full race-freedom would require a designed handle-lifetime synchronization scheme with separate stress coverage. This is an isolated hardening candidate ONLY, not a shipping fix. Existing Task performance results remain attributable to the unchanged ed040a3 source, not this new patch.
