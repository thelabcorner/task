# Acceptance — Wave 12 independent release-gate ledger audit

Independent audit lane (`acceptance`), 2026-12-14. **Declared verdict:
NO-RELEASE / NOT CERTIFIED.** Legacy transport remains default; `vectoripc`
feature remains OFF; vendor pin unchanged. No coordinator-owned source was
modified by this audit.

## 1. Inputs and hashes (all re-read by acceptance)

| input | identity |
|---|---|
| staged Task (isolated) | `W:\Dev\task-vipc-014-WjIWAA` (not a git repo; receipt `sourceKind: local-uncommitted-native-delta`) |
| staged native C | `05007d5ba7f4d7bfd5de6baf1a962394e1e6db1057a4ceaa3d5049bfa6889a76` (59,178 B) — matches `candidate-stage.json` and hardening pin |
| shipping vendor C (repo) | `d387773a6ff510a866d5d4c3c1c768de4e7b19b359c67a8d161664aeb4def1ee` (44,739 B) — unchanged 0.1.3 |
| staged fixture exe | `dc523c280751e633861b99f4b3e0f83c14569e3a6a051d0af1d2427b2d5e5662` (11,866,112 B) |
| staged client exe (`task-mcp`) | `a7e724387b199c42427673f45c614c7d0253de828750b6bb926f5b17069a13e5` (5,691,392 B) |
| frozen ABBAx3 artifact | `%TEMP%\task-vipc-w12-hardening-frozen-abba3.json` sha `7607bcc2d8ecb5eb2cfd54c2091ba43bceb5d4a75bcd8ba2cd137b99ea999bd2` (351,445 B) |
| frozen contract (referenced) | `%TEMP%\task-vipc-w12-hardening-frozen-parity-fixed.json` sha `8a8d6606d57bf0299684eb6afd566b673f94c180733ef7a70e0589c27527a754` (14,547 B) — matches artifact `contract.sha256` |
| live ABBAx3 artifact | `%TEMP%\task-vipc-w12-hardening-abba3.json` sha `8c5cb7ea7a03ca8813fd38696507a6d1e92b5a2e88529701ee93c6524c56ade9` (137,781 B) |
| live contract (referenced) | `%TEMP%\task-vipc-w12-hardening-real-parity.json` sha `4aa56f237ffe80241dbd1a45bb0617e8fa39f37e89a401f0ce2915bf36b1e95b` (4,881 B) — matches artifact `contract.sha256` |
| idle300 artifact (completed during audit) | `%TEMP%\task-vipc-w12-hardening-frozen-idle300.json` sha `5897c813daaf79022794023f9e54aef442a244ce1bcf1cb75038672e875b933b` (138,111 B, mtime 13:17:41 local) |
| oracle | `integration-wave11-frozen-expected.json` sha `72904c32a77762ba3372ee1bc3647da6b61233dfae1ba8f115c3112f434245d1` |
| coordinator script (audited) | `scripts/audit-vectoripc-release-readiness.mjs` sha `1f0b56e7c3b8902c950cb77d5fda4c064e67efa5b68225400470106c1caeaaff` (13,712 B, mtime 13:12:39) |
| acceptance negative-test script (new, acceptance-owned) | `acceptance-wave12-negative-tests.mjs` sha `1700a2ab839e535d8627f3f4ecc5d043788e3d44a7bfb851d1e70fdf3ce327b4` |
| acceptance result | `acceptance-wave12-negative-tests-result.json` sha `96d88fcc2206fb6dcbc1499c98083bbfc6f98892fc70773c0be1f0f9d4fc76c6` |

Note: the coordinator script changed in the audit window (`8861CA0F…` 12,220 B
at first listing → `1f0b56E7…` 13,712 B at 13:12:39). Every run, case and
spoof probe below was executed against `1f0b56E7…`; the recorded hash is the
audited identity. Logic for the gates below was re-read in that version.

Note: the task brief described the idle300 hold as "not yet done"; by audit
time the artifact was complete (mtime 13:17:41, before my first test run) and
is audited here. Earlier coordinator ledgers: before-idle sha
`e16a99875a7495e3686ade3a146f3d6c894f761c5d52dda37189234c2176aae4`
(4 PASS / 8 BLOCKED), after-idle sha
`f2f18f9f0d0023b2b368a97e6374f20c43855b49c08d9683201c9315c8bb9010` (5 PASS /
7 BLOCKED).

## 2. Independent verification (20/20 checks pass)

All checks are recomputed from the raw JSON/binaries by the acceptance script,
not read from the coordinator's report.

- **Hashes and provenance.** Stage receipt is
  `EXPERIMENTAL_UNCOMMITTED_NOT_UPSTREAM_RELEASE`, shipping 0.1.3; staged C =
  hardening pin; shipping vendor = pinned unchanged; both contracts'
  `hardeningProvenance.nativeSha256/fixtureExeSha256/mcpExeSha256` match the
  actual staged binaries; both contract files hash to the artifacts'
  `contract.sha256`; oracle has all four expected digests.
- **Frozen exact equality — 1,080/1,080 samples.** 48 runs = 6 blocks
  (repetitions 3 × 2) per mode per workload × 2 modes × 4 workloads. Every run:
  `correct=true`, `exitCode=0`, `timedOut=false`, `parityClaim=exact-frozen`,
  `equalityMode=frozen`, expected `driverSuccessCount` (30/20/20/20),
  typed/malformed counts 0, `driverInvariantFailures = {}` (empty object, not
  array — shape noted), `distinctDigestCount=1`, and **all 1,080
  `driverSampleDigests` equal the pinned oracle digest** for their workload
  (`4f247c07…` status, `5dd400b0…` find, `643a2045…` inspect, `ec4d8f05…`
  recent). Contract workloads: `benchEquality=frozen`, volatile keys `[]`,
  `benchExpectedDigests` length = count and every entry = oracle digest.
- **Live conformance — 600/600 successes.** 24 runs = 3 repetitions × 4 blocks
  × 2 workloads (`status` 30, `findProcesses-25` 20). All rows correct, exit 0,
  not timed-out, 0 typed/malformed. Declared honestly as **normalized**
  (`datasetEqualityMode=normalized`, `crossTransportResponseEqualityVerified=false`),
  so it is a conformance run only, not exact response equality.
- **Aggregate recomputation.** All 8 frozen aggregates and 4 live aggregates
  reproduce exactly from `runs[].latenciesUs` under the harness convention:
  per-row p50 = linear interpolation at 0.5; p95/p99 = `sorted[floor(p*(n-1))]`
  (lower index, no interpolation); aggregate = median across the 6 frozen / 4
  live blocks; `pooled.n` = sum of samples (180/120 frozen, etc.). Exact
  match to 1e-6 relative on p50/p95/p99/reps/pooled.n.
- **Idle300 — present, bound, 360/360 digests.** 16 runs (2 blocks per mode per
  workload), every row exact-frozen with all 360 sample digests equal oracle.
  Contract binding verified: artifact `contract.sha256` = referenced contract
  file hash; contract `hardeningProvenance` matches staged binaries;
  `modes.*.server.argv[0]` = staged fixture; `dataset.equalityMode=frozen`;
  `idle.hold` = `engaged-mcp` `intervalMs 5000`; artifact
  `repetitions=1`, `fixtureTopology=separate-server-and-client-processes`,
  `benchScratch.aclRestricted=true`, `serverArgv0.vectoripc` = staged fixture;
  `harnessWallMs=613,631` (two sequential holds). Rows:
  - legacy: `kind=engaged-mcp`, `engagedAuthenticated=true`, `qualifying=true`,
    `requestedSeconds=300`, `wallMs=300,474`, `successfulHeartbeats=60`,
    `heartbeatIntervalMs=5000`, `maxHeartbeatAgeMs=5003`,
    `serverCpuDeltaSec=0.515625`, `mcpClientCpuDeltaSec=0.125`,
    `proofReadFailures=0`, `sampleCount=263`
  - vectoripc: same shape, `wallMs=300,797`, heartbeats 60, maxAge 4996,
    serverCpu 0.75, mcpClientCpu 0.078125, proofReadFailures 0, sampleCount 263
- **Coordinator script baseline (acceptance rerun).** With idle omitted (pre-idle
  inputs): exit 0, `verdict=NOT_RELEASE_CERTIFIED`, `readyForShipping=false`,
  4 PASS (`B3.isolated-source-and-unchanged-vendor`, `B3.test-binaries`,
  `B6.exact-frozen-MCP-response-equality`, `B6.real-live-workload-conformance`)
  / 8 BLOCKED — identical gates and verdict to the coordinator's before-idle
  ledger `e16a9987…`. With real idle300: 5 PASS (adds
  `B6.application-engaged-300s-both-transports`) / 7 BLOCKED, verdict unchanged,
  `provenance.idleInputSha256 = 5897c813…` — identical gates and verdict to the
  coordinator's after-idle ledger `f2f18f9f…`.

## 3. 30% threshold correctness

The script's arithmetic is **correct as specified**: per frozen workload it
computes `ratio = vectoripcP95 / legacyP95` from the aggregate
`medianOfRepP95Us`, requires `ratio <= 0.70` (i.e. ≥30% p95 improvement), and
applies that to **all four** frozen workloads (no cherry-picking); null or
non-positive values fail closed (`meets=false`).

Independently recomputed real ratios for the audited artifact:

| workload | legacy p95 µs | vectoripc p95 µs | improvement | ≥30%? |
|---|---:|---:|---:|---|
| status | 2224.10 | 1597.10 | 28.19% | no |
| findProcesses proc-01 | 2916.95 | 2492.45 | 14.55% | no |
| inspectProcess pid5119 | 2191.20 | 1983.10 | 9.50% | no |
| recentHistory limit1 | 2855.70 | 1970.75 | 30.99% | yes |

Gate legitimately **BLOCKED** (3 of 4 workloads below 30%). This is debug
headless fixture data with 20–30 samples per block — not release-quality p99/
tail evidence.

## 4. Spoofed-proof acceptance findings (negative probes)

These are real weaknesses demonstrated by mutating copies of the artifacts in
acceptance temp scratch; no coordinator source was edited. The verdict stays
`NOT_RELEASE_CERTIFIED` in every case because six gates are hardcoded BLOCKED,
so the script is fail-closed at verdict level, but its individual PASS gates
are spoofable.

- **F-W12-1 (MEDIUM — B6.p95 gate trusts unverified aggregates).** The script
  reads `report.aggregates[].medianOfRepP95Us` directly (lines 163–173) and
  never recomputes from `runs[].latenciesUs`; the `comparison` block is ignored.
  Probe **S01**: legacy aggregates multiplied ×10 in the JSON, runs untouched →
  gate flipped to **PASS** with reported improvements 90.95–93.10%. Probe
  **S02** (forged `comparison.gate30Met=true`) also PASS. Since aggregates are
  independently reproducible (see §2), the fix is to recompute p95 from
  `runs[].latenciesUs` and require `recomputed == reported` before computing
  any ratio.
- **F-W12-2 (design limitation — JSON self-attestation).** Probe **S03**: a
  fully fabricated idle artifact (no processes ever run, CPU numbers and
  wallMs written by hand) passes `B6.application-engaged-300s-both-transports`.
  The gate is a schema/plausibility check (`wallMs>=300000`,
  `requestedSeconds>=300`, `heartbeats>=50`, finite CPU, `proofReadFailures=0`,
  16 bound runs). It cannot attest a real hold occurred. Sign-off on this gate
  must rest on independently witnessed execution or OS-level evidence outside
  the JSON; the real idle300 is verified here for content/binding only and
  remains coordinator-attributed.
- **F-W12-3 (LOW — invariant failures not inspected).** The `B6.exact` loop
  (lines 115–124) never reads `driverInvariantFailures`. Probe **S04**: a run
  set to `{spoofedInvariant:"failure record"}` still produced gate **PASS**.
  Present audited data carries `{}` on all rows (my independent check enforces
  empty), so no present-data error — only gate blindness.
- **F-W12-4 (LOW — doc drift).** `wave12-hardened-frozen-abba.md`'s p95 table
  (10.80 / 19.34 / 13.56 / 15.69%) belongs to the earlier docs-embedded run
  (`wave12-hardened-frozen-abba-result.json` sha `a2e31cfb…`, contract
  `72275c19…` → temp `task-vipc-hardened-frozen-ff2fdb…json`), **not** the
  audited `%TEMP%` artifact `7607bcc2…` (contract `8a8d6606…`) whose p95
  improvements are 28.19 / 14.55 / 9.50 / 30.99%. Both runs fail the 30% gate
  (0/4 and 1/4 met), so the conclusion is unchanged, but the coordinator doc
  should name the audited artifact or label both runs.

## 5. Negative tests (acceptance-owned, 53/53 behaved as expected)

Script: `acceptance-wave12-negative-tests.mjs` (acceptance lane, read-only on
coordinator script/stage; all mutated copies written under
`%TEMP%\acceptance-wave12-negative-3\`). Synthetic fixtures are test data and
are never evidence.

- Frozen artifact mutations (13): one sample digest changed, one run
  exitCode=1, parityClaim normalized, run removed, typed error, malformed
  count, contract sha mismatch, contract path missing, correctnessGatePass
  false, equalityMode normalized, failures non-empty, timedOut true,
  driverSuccessCount wrong → each flips `B6.exact-frozen-MCP-response-equality`
  to BLOCKED.
- Frozen contract mutations (7, re-pinned hash into artifact to reach the
  contract checks): argv0 swapped, volatile keys non-empty, expected digest
  changed, provenance native sha wrong, provenance mcp sha wrong, workload
  count wrong, contract equalityMode normalized → each BLOCKED.
- Live mutations (8): exitCode=1, crossEq=true, dataset frozen, failures
  non-empty, contract serverArgv0 wrong, timedOut, typed error, missing run →
  each BLOCKED on `B6.real-live-workload-conformance`.
- Sparse stage mutations (4 cases + 4 paired test-binaries assertions):
  shippingUnchanged=false, hardenedNativeSha256 wrong, receipt status changed,
  staged C file tampered → each BLOCKED on
  `B3.isolated-source-and-unchanged-vendor` and `B3.test-binaries`.
- Synthetic idle gate-logic (16 negative + 1 positive control): positive
  control reaches PASS (gate is reachable); missing vectoripc row, wallMs
  299,999, requestedSeconds 299, heartbeats 49, interval 20,001,
  proofReadFailures 1, CPU null, kind idle, not authenticated, qualifying
  false, run digest wrong, runs 15, failures non-empty, contract sha mismatch,
  contract argv0 swapped, artifact dataset normalized → each BLOCKED.

## 6. Actual Task console / hosted release scope

- The evidenced binary is the **headless diagnostics fixture**
  (`task-vectoripc-fixture.exe`, `fixtureKind: headless-process-fixture`)
  plus `task-mcp.exe` over real agent-mcp stdio sessions. It is **not** the
  shipped Tauri/WebView2 Task console, not an installer, not a hosted run.
  Script scope text ("headless diagnostics fixture only; not production sampler
  or WebView") is accurate for `B6.exact`; `B6.live` likewise says "REAL Task
  Monitor/AgentAccess and MCP; LIVE normalized conformance only".
- Repo state: `task` branch `main` has **no commits yet**; `git remote -v`
  is empty → `.github/workflows/ui.yml` (1,616 B) has never executed → hosted
  CI cannot be claimed. `B7.in-app-E2E` and `B8.hosted-CI-green` are among the
  six hardcoded BLOCKED gates, as are `B1.canonical-upstream-tag-ratified`,
  `B3.shipping-vendor-release-pin-and-installer`,
  `B4.production-contention-saturation-and-H5-H6`,
  `B6.release-quality-p99-CPU-allocations`.
- The script can therefore never emit `READY_FOR_INDEPENDENT_RELEASE_SIGNOFF`
  as written; that is the correct fail-closed default given no authority for
  B1/B3/B4/B6-release/B7/B8 exists.

## 7. Verdict and conditions

- **Rerun of the coordinator ledger on its own inputs:**
  `NOT_RELEASE_CERTIFIED`, `readyForShipping=false`, 5 PASS / 7 BLOCKED (with
  idle300) — matched exactly across two independent acceptance invocations and
  the coordinator's before/after-idle reports.
- **What this evidence does establish (isolated, experimental, default-OFF
  only):** source/vendor hash pins; frozen exact response equality across
  transports at 1,080/1,080 samples; live normalized conformance at 600/600;
  an engaged 300 s dual-transport hold with 60 authenticated heartbeats per
  transport and 360/360 frozen digests; a fail-closed ledger that stays
  NOT_RELEASE_CERTIFIED.
- **What remains authoritative and OPEN:** B1 canonical ratification B1
  (architecture §12.23 G1–G8 promotion matrix unchanged); B3 version/tag +
  Stage-B re-pin + installer proof; B4 contention/saturation/H5-H6 under real
  load; B6 frozen-dataset timing gate (3/4 workloads below 30% p95; no
  release-quality p99/CPU/allocation envelope) and independent repeat; in-app
  E2E; B7 hosted/full Rust/canonical npm; B8 hosted CI.
- **Recommended ledger hardening before any future release reliance:**
  1. recompute aggregates from `runs[].latenciesUs` and require
     `recomputed == reported` before the p95 gate (F-W12-1);
  2. reject non-empty `driverInvariantFailures` (F-W12-3);
  3. record an execution witness (process start/exit times or an append-only
     witness log) for the idle300 gate, or require live acceptance witnessing
     (F-W12-2);
  4. update `wave12-hardened-frozen-abba.md` to reference the audited artifact
     or label both runs (F-W12-4).
- Native lane claims in the brief (CTest 10/10, 100 fault repeats green) were
  not re-executed by acceptance in this audit; only the source/vendor hashes
  and the Wave-12 Task-side artifacts listed above were independently checked.
  **RELEASE NOT CERTIFIED.** Legacy default, feature OFF, shipping vendor
  unchanged (0.1.3, `d387773a…`).
