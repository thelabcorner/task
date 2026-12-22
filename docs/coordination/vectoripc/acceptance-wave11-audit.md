# Wave 11 — independent audit of six-block candidate/pinned parity evidence

Owner lane: `acceptance` (exclusive `task/docs/coordination/vectoripc/acceptance*`).
Task: `swt_b_16a19aabef5ae7a883265026ff4aec557701e3b2`. Read-only audit; no coordinator/peer file edited.
Audited at 2026-12-14; hashes are sha256-prefix unless full.

## 0. Verdict

**The evidence is internally consistent, honestly bounded, and reproduces exactly.
It is NOT adoption or B6 evidence.** The headline candidate-vs-pinned native
improvements (90.64 % status, 74.65 % findProcesses p95) are real *cross-stage*
deltas, but the legacy control drifted **19.58 % / 22.10 %** between the two
sequential sessions, so they are **not controlled causal speedups**. Against its
own same-build legacy arm the candidate native is only **24.32 % / 15.15 %**
faster — **below the ≥30 % p95 adoption bar**. Dataset is **live/normalized**
(no frozen response equality), there is **no 300 s** qualification, **no hosted
UI**, **no allocations**, **no client CPU**, single host, and p95 includes
Node+MCP dispatch overhead. NO-RELEASE / NOT CERTIFIED; B6 stays OPEN; legacy
default unchanged.

## 1. Inputs and identities (verified)

| Input | Identity |
|---|---|
| `scripts/compare-vectoripc-parity-artifacts.mjs` | `74046A18069D308F`, 9,427 B (mtime 12:32:51; grew from 8,322 B during the session — final version audited §5) |
| `scripts/prepare-vectoripc-candidate-parity.mjs` | `1AF2696BC4D471BD`, 6,687 B |
| `scripts/stage-vectoripc-candidate.mjs` | `03858A0A429D8663`, 5,567 B |
| `scripts/verify-vectoripc-candidate-staging.mjs` | `08ED4EE07DD85CF8` |
| `%TEMP%\task-vipc-pinned-wave11-reps3.json` | `78f5b3e91de0fc41…` , 136,247 B |
| `%TEMP%\task-vipc-candidate-wave11-reps3.json` | `54819b11cd6a5354…`, 136,242 B |
| pinned contract `…\performance-fixture-contract.live-smoke.json` | `c47435c4fd1d5d6f…`, 3,187 B (matches result.contract.sha256) |
| candidate contract `%TEMP%\task-vipc-candidate-parity-wave11.json` | `34b17eebeb642b05…`, 4,878 B (matches result.contract.sha256) |
| `%TEMP%\task-vipc-controlled-comparison-wave11.json` | `6AB28C6BB3035FB6…`, 3,819 B |
| `…wave11-verified-binaries.json` | **byte-identical** to the above (`6AB28C6BB3035FB6`) |
| Task shipping vendor `vipc_win_pipe.c` | `D387773A6FF510A8…DEF1EE` **unchanged** |
| Task-local sys/wrapper crates | `0.1.3` (comparator re-checks sys Cargo.toml) |
| Candidate stage `W:\Dev\task-vipc-014-Ux5MQ4` | exists; `candidate-stage.json` receipt present |

Candidate staged binaries hash-verified **directly by acceptance** against the
contract's provenance (not just trusted from the JSON):
`…\src-tauri\target\debug\task-vectoripc-fixture.exe` = `521EFEC497BE1165…`
and `…\agent-mcp\target\debug\task-mcp.exe` = `00C8E6B751AC8DCF…`, both
referenced identically by both arms. Pinned arm resolves (contract-relative) to
`task\src-tauri\target\debug\task-vectoripc-fixture.exe` and carries **no**
`candidateProvenance`, as required.

## 2. Independent recomputation (matches the comparator exactly)

| Workload | Pin legacy | Pin native | Cand legacy | Cand native |
|---|---:|---:|---:|---:|
| status p95 µs | 1628.90 | 15757.10 | 1947.90 | 1474.15 |
| findProcesses-25 p95 µs | 3912.55 | 15988.50 | 4777.35 | 4053.35 |

Derived (recomputed from raw aggregates, independent of the report):
candidate-vs-pinned native **90.64 % / 74.65 %**; candidate-vs-own-legacy
**24.32 % / 15.15 %**; legacy control drift **+19.58 % / +22.10 %** (within the
25 % tolerance, near it); control-adjusted **92.18 % / 79.24 %**;
`meets30PctNativeVsLegacyArithmeticOnly` **false** for both (ratios 0.757 /
0.848); `adoptionCertified` **false**.

## 3. Exact same workload — proven

Both contracts declare identical `workloads`
(`[{"op":"status","count":30},{"op":"findProcesses","count":20,"params":{"limit":25}}]`),
identical seed `live-monitor-smoke`, `datasetEqualityMode=normalized`,
`repetitions=3`, `fixtureKind=headless-process-fixture`,
`topology=separate-server-and-client-processes`. Each result carries **24 runs**
(3 reps × ABBA 2 × 2 workloads × 2 modes), **6 runs per arm/workload**, every
run `correct=true`, `exitCode=0`, `timedOut=false`, latency arrays exactly
30/20 entries. Samples per version = 6×30×2 + 6×20×2 = **600** (1,200 total) —
matches the "600 per build" claim.

## 4. Provenance / stage integrity

Candidate contract `candidateProvenance`:
`status=LOCAL_CANDIDATE_ONLY_NO_RELEASE`, `sourceCommit=ed040a38…`,
`stageVersion=0.1.4`, `shippingVersion=0.1.3`, `shippingUnchanged=true`,
`nativeSha256=0ed3fb02…`, `headerSha256=c89f57e5…`, plus fixture/MCP exe hashes
(all re-verified above). `prepare-vectoripc-candidate-parity.mjs` recomputes
staged blob hashes against a reviewed manifest and stage receipt before emitting
the contract (source-verified logic). Shipping vendor and Task-local crate
versions are unchanged, so this is an **isolated experiment**, not a pin move.

## 5. Comparator review (current 9,427 B version)

Enforced and re-read: result `schema`; `correctnessGatePass===true` and empty
`failures`; `crossTransportResponseEqualityVerified===false` (live-only input);
normalized + headless-process-fixture + separate-process topology;
`repetitions>=3`; **contract sha256 re-hash** (drift fails); seed equality;
workload-list JSON equality; `runs.length === reps*2*workloads*2`; per-arm
`reps*2` runs all correct/exit0/!timeout with `count` samples; aggregates
`correctAllReps`, `reps=6`, finite p95; candidate provenance block (commit,
stage, shipping, native sha); **new in this version** — both arms must reference
one existing staged fixture exe and one MCP exe whose **actual file hashes**
match provenance (lines 85–99), which I confirmed passed on a fresh end-to-end
rerun. Refuses to overwrite an existing output.

Residuals:
- **R2** — the pinned arm's fixture binary hash is not verified (only the
  candidate's); a swapped pinned build would not be detected beyond sys
  `0.1.3`. Hash both arms.
- **R3** — legacy drift is only *flagged* (`within25PctLegacyControlDrift`),
  never gated; a claim reader could quote the 90.6 % figure. The verdict string
  and `adoptionCertified:false` mitigate, but consider failing comparisons with
  |drift| > 25 %.
- The comparator hard-codes `exactFrozenResponseEqualityVerified:false` and
  `qualification300sAppIdleVerified:false` — correct for these inputs, but it
  means it cannot be the tool for a future frozen-parity claim.

## 6. CPU / memory bound

Server working-set per run: pinned 16.59–18.85 MB, candidate 16.18–18.13 MB;
private bytes 8.18–10.35 MB / 8.41–10.23 MB; sampled server CPU delta 0–0.047 s
/ 0–0.063 s over **1–3 samples** (200 ms polling, coarse). **No runaway growth**
in the sampled server process, but `driverClientCpuUs` is **null** and
`allocCountMedian`/`allocBytesMedian` are **null for 24/24 runs**, `attachUs`
absent. So CPU/memory is *bounded but partial*; allocations and client CPU are
unmeasured, which independently blocks the adoption bar's equal-correctness CPU
leg.

## 7. No frozen parity, no 300 s, no hosted

Both results: `crossTransportResponseEqualityVerified=false`, scope
`UNVERIFIED: per-mode conformance only`; run-level `parityClaim=conformance-only`,
`equalityMode=distribution`, `distinctDigestCount` 1–2 (pinned) / 1
(candidate) — live data varies, so no exact sequence. `idleResults` empty and
`idleSecondsRequested=0` in both; comparison sets
`exactFrozenResponseEqualityVerified=false`, `qualification300sAppIdleVerified=false`,
`hostedUiVerified=false`. Integration's separate frozen-oracle note
(`integration-wave11-frozen-dataset.md`) claims byte-identical frozen digests
cross-process, but the **candidate frozen arm requires a restage** and none of
the audited artifacts use it.

## 8. Interpretation (what may and may not be said)

- May say: the event-driven 0.1.4 candidate removes the ~15 ms tick-rounding
  floor visible in pinned v0.1.3 native (15,757 µs → 1,474 µs status p95 in
  this fixture), and is directionally faster than its own legacy arm in the
  same build.
- May NOT say: adoption, ≥30 % p95, production speedup, or a causal 90 %
  improvement — control drift ≈20 %, live dataset, single host, Node overhead,
  no allocations/client CPU, no contention/p99.
- Wave-10 R1 (canonical holder pin) is now implemented: ps1:456–470 requires the
  hold script to resolve to `scripts/bench-vectoripc-engaged-hold.mjs` with
  exact mode/endpoint/pipe/proof/interval args — my earlier recommendation is
  closed.

## 9. Reruns (bounded; no benchmark executed)

| Command | Result |
|---|---|
| `node --check scripts/compare-vectoripc-parity-artifacts.mjs` | EXIT 0 |
| `node --test tests/bench-vectoripc-candidate-provenance.test.mjs` | **3/3 PASS**, EXIT 0 (missing stage refused; production checkout refused as candidate; unverified manifest refused) |
| `node scripts/compare-vectoripc-parity-artifacts.mjs --pinned … --candidate … --out %TEMP%\wave11-audit-repro.json` | reproduced **identical** rows; also validated the staged binary hashes at compare time |

## 10. Status

Candidate-vs-pinned native p95 improvement is **real but uncontrolled**;
candidate-vs-own-legacy is **below the 30 % bar**; frozen equality, 300 s
engaged, allocations/client CPU, contention p99, in-app E2E, hosted UI, official
version/tag and Stage-B pin all remain open. **B6 OPEN. NO-RELEASE / NOT
CERTIFIED.**

## 11. W11-1 handle-safe guard — isolated, non-shipping audit

Worktree: `W:/Dev/vectoripc-w11-handle-safe`, **detached at `ed040a38…`**
(branch reported as `HEAD`), 4 porcelain entries; `git diff --stat` touches
only `src/platform/win/vipc_win_pipe.c` (+42) and
`tests/readiness_cancel_faults.c` (+85/−3). **Non-shipping confirmed:** a
`*.toml|*.json|*.rs` search of the Task tree (excluding `target/`) finds the
worktree named only in the coordinator Wave-11 report — no manifest, lock,
build script or source reference; Task vendor `vipc_win_pipe.c` is still
`D387773A…DEF1EE` and Task-local crates remain `0.1.3`. The worktree is
uncommitted and untracked by design.

**Provenance defect (needs correction before citation):** the recorded
"research source SHA" in the coordinator report and in
`docs/W11_READINESS_HANDLE_HARDENING.md` is **62 hex characters** — truncated
(`0C8DFBB75CA82D5431972F4DF6DFB87F4723812C3D26F044E01D7B9413D987`). The actual
file hash is **`0C8DFBB75CA82D5431972F4DF6DFDFB87F4723812C3D26F044E01D7B9413D987`**
(the recorded string drops two characters at `…F6DF|DFB87…`). The fault-test
anchor `CBEAFB7A…10D9BC` matches the file exactly (64 chars). Recommend
correcting both documents' source-SHA strings; this is a typo, not a
source mismatch.

**Guard review (source-read):** `read_wait_pipe_revoked(channel, captured)`
atomically re-reads `channel->pipe` and the poisoned flag and treats
NULL/`INVALID_HANDLE_VALUE`/mismatch/poison as revoked;
`read_wait_revoked_result()` clears `read_pending` only if the read event is
signalled and otherwise leaves it set so destroy quarantines kernel-owned
OVERLAPPED/buffer storage. Four rechecks bracket the kernel calls: after
`WAIT_OBJECT_0`, after `GetOverlappedResult`, before `CancelIoEx`, and after
the cancel settle (diff hunks at `vipc_win_pipe.c:~1238-1361`). Revocation maps
to `VIPC_ERR_NOT_CONNECTED` / `VIPC_PHASE_WAIT_READABLE` /
`ERROR_INVALID_HANDLE`. Wire framing, public ABI, `read_busy`/`write_busy`,
healthy-channel timeout semantics and prefetch behavior are untouched; only
file-local statics were added.

**Residual (author-owned and correct):** a check-to-use TOCTOU window remains
between an atomic revalidation and the subsequent `GetOverlappedResult`/
`CancelIoEx`; the worktree doc explicitly does **not** claim race freedom and
calls for a designed handle-lifetime synchronization scheme. Acceptance agrees
this prohibition stands: no promotion on the strength of this patch alone.

**Independent rerun:** the prebuilt
`build-wave11/Release/vectoripc_readiness_cancel_faults.exe 25 15 2 150` ran
**5/5 times EXIT 0** (single process, test-local shims; it exercises both new
poison-window branches). I did **not** rerun the full CTest 10/10, the npm
suite, or the 25× repeat — those remain coordinator-attributed. The reported
10/10 CTest and npm EXIT 0 are consistent with the pattern seen in this
session's earlier independent POC runs but are not acceptance-executed here.

**Classification:** isolated research hardening of the *unpatched-candidate*
weakness (write-poison during an overlapped readiness wait). It is **not** the
benchmarked candidate and **must not** receive the Wave-11 §2 performance
numbers (those belong to source `ed040a3` before this patch). Promotion gate:
security/architecture TOCTOU assessment → new source pin → isolated CTest and
Task-stage re-verification. **No release; legacy default and vendor pin
unchanged.**

## 12. Frozen-oracle evidence (Wave-11 follow-up) — mechanism verified, cross-process run attributed

Integration closed the earlier "candidate frozen arm" gap with a machine-readable
manifest plus a temp-copy candidate build. Acceptance verified everything that
is locally checkable without re-running the cross-process driver:

- **Manifest** `docs/coordination/vectoripc/integration-wave11-frozen-expected.json`
  (sha16 `D9A5F4B5ECF061C7`, 1,722 B): schema
  `task-vectoripc-frozen-expected/1`; frozen seed identity (LCG, snapshot seq
  424242, 120 rows, row17 pid 5119 / ticks `133500000070000133`); canonicalization
  `structuredContent → sorted-key compact JSON → SHA-256` with **no normalization**
  (`volatileKeys=[]`); four expected digests `4f247c07…` (status), `5dd400b0…`
  (findProcesses), `643a2045…` (inspect), `ec4d8f05…` (recentHistory).
- **Binary identities verified by acceptance:** pinned fixture
  `task/src-tauri/target/debug/task-vectoripc-fixture.exe` = `842829F9…` and
  pinned client `task-mcp.exe` = `72A58F87…` match the manifest; candidate
  fixture `%TEMP%\wave11-cand\…\task-vectoripc-fixture.exe` = `B913CA64…` and
  staged candidate client `W:\Dev\task-vipc-014-Ux5MQ4\agent-mcp\…\task-mcp.exe`
  = `00C8E6B7…` match the manifest too. All four binaries exist.
- **Mechanism verified in source, and acceptance re-ran its unit proof:**
  `agent_bridge::frozen_snapshot()` (`:315`) / `frozen_fixture_monitor()` (`:413`)
  publish a deterministic Snapshot through the diagnostics fixture Monitor (no
  sampler thread). `cargo test --offline --features vectoripc,diagnostics
  frozen_oracle` → **1 passed** — two independently constructed frozen Monitors
  produce byte-identical digests (`frozen_oracle_responses_are_exactly_deterministic`,
  `:1964-1996`). The parity driver's frozen mode requires
  `benchExpectedDigests[count]` with per-index SHA-256 equality before it may
  claim `exact-frozen` (driver `:271-275`, `:297-301`).
- **Cross-process 4-op equality is attributed, not re-executed by acceptance:**
  integration reports independent legacy+vectoripc processes per build with all
  four digests equal to the expected values on both arms. Acceptance did not run
  that driver (it needs the full fixture/MCP pair); it is recorded as peer
  evidence with a concrete manifest, and a repeat is cheap for integration to
  publish with exit codes.

**Identity ambiguity — RESOLVED by the unifying action (re-verified by acceptance):**
the candidate froze on a temp-copy tree (`%TEMP%\wave11-cand` = current
`src-tauri` + current `agent-mcp` + stage `Ux5MQ4` 0.1.4 crates, **one target
dir**), producing fixture `B913CA64BC9EBCAB…` and client `76E1BF8D80024F3F…`
— I re-hashed both files in that single directory and they match the updated
manifest (`integration-wave11-frozen-expected.json`, unifying-action sha16
`3757876663401326`, 2,283 B; **final** after the nit fix sha16
`72904C32A77762BA…`, 2,540 B — parses, `candidateClientExeSha256` removed,
old `00C8E6B7…` retained as `supersededStagedClientExeSha256DoNotUseForTiming`,
note declares the single candidate identity). A repo-tracked execution record now
exists: `integration-wave11-driver-evidence.txt` (sha16 `CC657592F4140AFD`,
3,372 B) containing both runs verbatim — pinned `EXIT 0` and unified candidate
`EXIT 0`, each with ready-JSON, per-op digest lines (`equal=True` for status /
find / inspect / recent) and `ALL_EQUAL_NO_ERRORS: True`. The earlier staged
timing exe `521EFEC4…` is explicitly disambiguated as a **different, earlier
build identity**; per integration's own note (and acceptance's concurrence),
**timing reruns must use `B913CA64` + `76E1BF8D`** so equality and timing share
one identity. The stale-hash nit I flagged is closed (manifest re-verified by
acceptance); the cross-process runs remain integration-attributed (I verified
the evidence file's content and the binaries, not a fresh execution).

**What this closes and does not close:** it closes the *content-equality* leg
(no normalization, pinned expected digests, deterministic oracle) — a genuine
advance. It does **not** close B6: equal-frozen-dataset legacy-vs-candidate
**timing** (p50/p95/p99, 300 s, allocations, contention), in-app E2E, hosted
UI, ratification and the vendor/version decision all remain open. **NO-RELEASE /
NOT CERTIFIED.**
