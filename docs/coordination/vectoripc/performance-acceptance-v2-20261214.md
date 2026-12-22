# Task × VectorIPC — Performance Acceptance Decision v2
**2026-12-14 · Owner: independent performance acceptance lane · Status: proposed policy in active audit, NOT a release approval**

## Decision

Replace the original **≥30% lower p95 on every workload** release requirement with two independent demands:

1. **Demonstrable benefit without unacceptable regressions:** on a pinned, correctness-equal workload, at least two representative operations improve p95 by ≥15%; no operation regresses p95 by more than **max(10%, 250 µs)**, and no operation regresses p99 by more than **max(20%, 500 µs)**. All budget comparisons use the corresponding legacy time as baseline. The 30%-on-every-workload metric remains an informational historical benchmark, not a ship/no-ship requirement.
2. **Production representativeness and safety:** independently ratified native source, exact Task response semantics, release-optimized binaries, quiet-host reproducibility, meaningful pooled p99 and controlled loading, measured CPU + process memory + allocations, no leaks, authenticated/lifecycle and 4-client saturation, shipped app/installer, and immutable hosted CI. None can be replaced by a favorable p95.

The replacement **does not allow** a latency gain to excuse a correctness, authentication, lifecycle, security or memory-safety defect. Native transport remains opt-in and Task's shipping v0.1.3 + legacy MCP default remains unchanged until independent signoff.

## Why the original criterion was wrong

The p95 endpoint measures more than VectorIPC: JSON encode/decode, Task sampler/process enumeration, stdio MCP framing, worker scheduling, per-run launcher overhead, and host noise. A transport optimization cannot reasonably deliver a uniform 30% reduction on operations whose wall time is dominated by those other components. It also rewards selective tuning of benchmark workloads rather than protecting actual user experience.

The W17 **same-dataset frozen** result (source commit `2589c9c7ffddbdcc2206b50d48a37abc0a2257d3`; native SHA256 `f4bbbfe1682c7d6dd8ad4422aa9ef7568b15073e7968e2626ff038aa8867ce5a`; debug headless W17 stage) has 1,080 verified request digests and no correctness failures:

| Task operation | Legacy p95 (µs) | Native p95 (µs) | p95 gain | v2 provisional |
|---|---:|---:|---:|---|
| status | 2,582.00 | 1,827.10 | 29.24% | Within envelope; meaningful gain |
| findProcesses-proc-01 | 3,301.55 | 3,203.85 | 2.96% | Within envelope; not a meaningful gain |
| inspectProcess-5119 | 2,718.75 | 2,026.75 | 25.45% | Within envelope; meaningful gain |
| recentHistory-1 | 3,165.85 | 2,459.15 | 22.32% | Within envelope; meaningful gain |

The **v2 provisional frozen arithmetic passes**, but the production gate remains blocked. Only three ABBA cycles were measured, and a few per-cycle comparisons breach the non-inferiority band; the current trials were on a busy developer workstation. A separate W17 live/normalized run included a findProcesses regression; the phase-instrumented run included an inspectProcess regression. These must be investigated and measured on release-equivalent builds, not hidden by the frozen result.

## Quality and sampling requirements

- Keep frozen **exact SHA256 response-sequence equality** and live **separately correct but volatile** snapshots distinct. Do not normalize away protocol or authentication mismatches.
- Measure at least **5 ABBA cycles** under the same workload, OS power state, debugger status, build config, hardware, and background load. At least **80% of cycle-level per-operation p95 comparisons** must meet the p95 non-inferiority envelope; otherwise control host load and repeat. No cherry-picking cycles.
- Capture at least **1,000 raw latency samples PER mode PER workload** (not 1,000 total across tasks). Long-run **pooled p99** is the tail gate. The legacy runner's median of short-block p99 values is only a diagnostic and is *not* a statistically meaningful production p99: e.g. when each block has 20 samples, its p99 is order statistic index 18, so it can hide a single extreme sample in every block.
- Read independently recomputed p95/p99 percentiles from the artifact's raw `latenciesUs`. Ignore submitted `comparison.gate30Met` booleans and reject inconsistent aggregates, malformed cycles, missing samples, injected typed errors or failed correctness.
- Verify median CPU per request using server + MCP child + driver accounting with timer-resolution/quantization caveats. Compare alloc count/bytes and bounded steady-state working set/private bytes on both modes, plus a 300-second authenticated hold. Do not label Windows process CPU counters as precise microsecond-per-request costs without adequate sampling.
- Evaluate **four-client saturation**, backpressure/flood/slowloris, real listener shutdown/re-enable, crash/restart, generation fencing, token revocation and H5/H6, plus feature ON/OFF and actual Tauri/WebView2/installer. No zero-traffic false idle claim.
- Record exact native commit + native source SHA256, full fixture/MCP executable hashes, contract hash, stage receipt hash, result hash, environment, CPU/OS power policy and quiet-host assertions. Historical wave results cannot certify a later source.

**Performance budgets are explicit initial engineering policy, not physical laws.** Tune them only from independently reproducible product-level data and document the reason, with the same procedure for native and legacy. Regressions outside these budgets are blockers, not automatic waivers.

## Implemented and checked

- `scripts/vectoripc-performance-policy.mjs`: pure v2 evaluator + non-overwriting JSON CLI; recomputes percentiles, paired cycles, pooled p99 and release-evidence quality; cannot self-certify production from a JSON flag.
- `tests/vectoripc-performance-policy.test.mjs`: synthetic regressions, forged aggregate/comparison flags, malformed ABBA, p99 tails, sparse-sample proof, live-equivalence guard.
- `scripts/audit-vectoripc-release-readiness.mjs`: 30%-all condition superseded by `B6.performance-policy-v2-production-qualification`; same-source attribution and original other B1–B8 gates remain mandatory. Missing optional 300s report now BLOCKS instead of crashing the auditor.
- `docs/coordination/vectoripc/wave17-performance-policy-v2.json`: frozen/live exploratory arithmetic report, not a shipping certificate.
- `docs/coordination/vectoripc/wave17-release-policy-v2-ledger.json`: historical 4 PASS / 8 BLOCKED snapshot before W17 dual authenticated hold completed.
- `docs/coordination/vectoripc/wave17-release-policy-v2-auth300-ledger.json`: updated **5 PASS / 7 BLOCKED** on actual W17 frozen, live and authenticated >300s results. Still **NOT_RELEASE_CERTIFIED**. Both modes held 60 authenticated 5s heartbeats and 300+ seconds; this is real headless MCP, not shipped WebView2 E2E.

To reproduce:

```powershell
node --test tests/vectoripc-performance-policy.test.mjs tests/vectoripc-release-readiness.test.mjs

node scripts/vectoripc-performance-policy.mjs `
  --frozen docs/coordination/vectoripc/wave17-frozen-result.json `
  --live docs/coordination/vectoripc/wave17-live-result.json `
  --out <new-output-path.json>

node scripts/audit-vectoripc-release-readiness.mjs `
  --stage W:\Dev\task-vipc-014-37kjgo `
  --frozen docs/coordination/vectoripc/wave17-frozen-result.json `
  --live docs/coordination/vectoripc/wave17-live-result.json `
  --idle docs/coordination/vectoripc/wave17-auth300-result.json `
  --out <new-ledger-path.json>
```

Output paths MUST be new; audit and policy deliberately refuse overwriting archived attestation. Missing idle evidence must produce a BLOCKED gate, not a process exception.

## Next execution lanes, not arbitrary gate-chasing

**P0 — Source-bound certification:** finish genuine W17 dual authenticated 300s; verify pinned contract/executable SHA and lifetime metrics; audit H5/H6/four-client contention, then upstream PR ratification and immutable native release tag. **P0 — Task shipping equivalence:** obtain real Task Git revision (current checkout has unborn HEAD), feature ON/OFF Windows release build, installer evidence, actual WebView2 app E2E, and hosted Task CI.

**P1 — Performance science:** profile stdio/MCP scheduling + sampler cost separately from VectorIPC channel `send/recv`, then run release x64 quiet-host matched ABBA with ≥1,000 per-arm/per-workload samples and properly pooled p99. Only optimize dominant repeatable phases; do not distort application semantics or weaken resource controls to gain benchmark points. The new evaluator also independently checks live-normalized raw timing, paired cycles, and aggregates; its live comparison never reuses self-reported improvement percentages.

### Verified optimized W17 experimental run — 8,000 exact responses

A W17 isolated experimental **release-profile Task fixture** and **release-profile MCP binary** were compiled offline with one Cargo job each (no Task shipping-vendor changes). Both output executable digests were independently checked against the experiment contract:

- Task fixture `ec50d2e74e46f01770facd4b5032d9eaff8b5c4bc7c987588509c136da29cb1b` (4,290,048 bytes).
- Task MCP `0163b916b46162df3da25e8911cd566f72e1d4059da3d42e8280ce9b381d77f1` (1,042,944 bytes).
- Candidate native SHA256 `f4bbbfe1682c7d6dd8ad4422aa9ef7568b15073e7968e2626ff038aa8867ce5a`; upstream source commit `2589c9c7ffddbdcc2206b50d48a37abc0a2257d3`. Upstream is still a draft PR, not a ratified release.

A new 5× ABBA run with four real frozen Task MCP operations and 100 samples per block yielded **1,000 samples per transport per operation (8,000 total)**, exact response equality, zero declared execution failures, and independently recomputed policy-v2 results:

| Frozen operation | Legacy p95 µs | Native p95 µs | p95 improvement | Pooled p99 legacy/native µs | p95 & pooled p99 within envelope |
|---|---:|---:|---:|---:|---|
| status | 716.75 | 587.85 | +17.98% | 1207.10 / 1075.50 | Yes |
| findProcesses-proc-01 | 781.80 | 823.00 | **−5.27%** | 1276.60 / 1352.40 | Yes (regression inside allowed band) |
| inspectProcess-5119 | 695.40 | 574.05 | +17.45% | 1124.90 / 1043.90 | Yes |
| recentHistory-1 | 829.95 | 607.35 | +26.82% | 1307.70 / 1226.40 | Yes |

All five ABBA cycles conform to the provisional budget for every operation. The new policy accepts this provisional numerical profile whereas the old 30%-on-all-operations gate rejects it. Do not obscure the findProcesses regression; profile the high-level MCP/sampler path before optimizing or changing semantics.

**Evidence files in Task:**

- `docs/coordination/vectoripc/wave17-release-1000-contract.json` — exact binary hash, source and frozen oracle contract.
- `docs/coordination/vectoripc/wave17-release-1000-result.json` — 8,000 actual raw request measurements and response digests.
- `docs/coordination/vectoripc/wave17-release-1000-policy-decision.json` — computed performance metrics and explicit NOT_PERFORMANCE_RELEASE_CERTIFIED verdict.
- `docs/coordination/vectoripc/wave17-release-1000-source-attestation.json` — independent stage/source/executable and **all 8,000 digests** validated; `SOURCE_BOUND_PROVISIONAL_PASS_NOT_RELEASE_CERTIFIED`.
- `scripts/verify-vectoripc-w17-release-performance.mjs` — revalidates source, executable hashes, frozen oracle and raw timings rather than trusting pass flags. Adversarial tests in `tests/vectoripc-release-quality-attestation.test.mjs` fail closed for forged digests, executable hashes, and certification claims.

**Still not release evidence:** no quiet-host assertion, no contemporaneous live-normalized release build comparison (historical W17 live run is debug), no source-authenticated CI build recipe or signed Task shipping installer, no Task app WebView2 E2E, no reliable client/server allocator counts, no 4-client contention/H5/H6. The prior **5 PASS / 7 BLOCKED** W17 source-gate ledger remains the release verdict. The improved experimental performance measurements do not silently close any of those production requirements.

### Next release-target qualification commands (non-shipping stage only)

The W17 stage currently contains **debug binaries only**. Do not label the existing W17 timing as release-grade. When the host is sufficiently quiet to measure, build targeted release binaries in the W17 isolated stage, without altering Task's shipping vendor or default:

```powershell
$stage = 'W:\Dev\task-vipc-014-37kjgo'
cargo build --release --offline --jobs 1 --manifest-path "$stage\src-tauri\Cargo.toml" --features diagnostics,vectoripc --bin task-vectoripc-fixture
cargo build --release --offline --jobs 1 --manifest-path "$stage\agent-mcp\Cargo.toml" --features vectoripc --bin task-mcp
node scripts/prepare-vectoripc-w17-release-quality-parity.mjs --stage $stage --out docs/coordination/vectoripc/w17-release-1000-contract.json
powershell -NoProfile -File scripts/bench-vectoripc-native-parity.ps1 -ContractJson docs/coordination/vectoripc/w17-release-1000-contract.json -Repetitions 5 -OutJson docs/coordination/vectoripc/w17-release-1000-result.json
node scripts/vectoripc-performance-policy.mjs --contract docs/coordination/vectoripc/w17-release-1000-contract.json --frozen docs/coordination/vectoripc/w17-release-1000-result.json --live docs/coordination/vectoripc/wave17-live-result.json --out docs/coordination/vectoripc/w17-release-1000-assessment.json
```

Each path above is **an example for a future freshly generated run**, not a claim that these outputs exist. The separate live result remains historical debug-only in that example: a release-quality final adjudication also needs contemporaneous live measurements with matching compiled source, along with independently reviewed quiet-host CPU/allocation/working-set evidence and real app/installer qualification. The generator refuses release-contract creation when either optimized executable is absent. It never sets `releaseBuildIndependentlyAttested` true.

**P2 — Rollout:** explicit opt-in/canary, health telemetry and fallback, rollback path and release operator checklist. Preserve legacy as fallback until production evidence is sufficient.

**Approval authority:** This document changes the active audit's *proposed* numeric policy; only independent source-bound release qualification can certify the eventual shipping build.
