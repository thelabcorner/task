# Wave 10 — independent audit of B6 engaged-hold proof and live parity instrumentation

Owner lane: `acceptance` (exclusive path `task/docs/coordination/vectoripc/acceptance*`).
Task: `swt_b_1e5d307cbd6a67d61573d952878dcca987152b04`. Read-only audit; **no coordinator-owned file edited**.
Audited source (hashes at audit time, sha256 prefix / bytes):

| File | sha256 prefix | bytes |
|---|---|---:|
| `docs/coordination/vectoripc/coordinator-b6-engaged-parity-wave10-20261214.md` | `C44323E09920A9CB` | 7,378 |
| `scripts/bench-vectoripc-engaged-hold.mjs` | `80C4B884467692BE` | 7,353 |
| `scripts/bench-vectoripc-native-parity.ps1` | `EBC0686B9BDEFF7E` | 83,484 |
| `scripts/bench-vectoripc-native-parity-driver.mjs` | `8745EE1A94A214F9` | 15,415 |
| `tests/bench-vectoripc-engaged-idle.test.mjs` | `8B653BBDE403E3BD` | 3,782 |
| `docs/coordination/vectoripc/performance-fixture-contract.live-smoke.json` | `C47435C4FD1D5D6F` | 3,187 |

## 0. Verdict

**Audit PASS: the engaged-hold instrumentation is honest and does not permit a
false-positive "engaged idle" qualification under its trusted-contract model;
the exact-equality flag cannot be conflated with conformance.** One hardening
recommendation (R1, hold-argv allowlist) and three minor observations below.
**The Wave-10 runs are NOT B6 and NOT adoption evidence**: they are 6 s and 36 s
engaged probes with a periodic authenticated heartbeat (5 s interval), against a
live/normalized dataset, on the shipping-pinned v0.1.3 VectorIPC (polling
readiness). The 36 s heartbeat proof is **not** a 300 s zero-traffic idle
qualification and **not** a performance speedup — the observed legacy p95 is
*faster* than pinned VectorIPC in the doc's own table. NO-RELEASE / NOT
CERTIFIED stands; B6 stays OPEN.

## 1. Independent reruns (bounded, no benchmark / no fixture run)

| Command | Result |
|---|---|
| `node --check scripts/bench-vectoripc-engaged-hold.mjs` | EXIT 0 |
| `node --test tests/bench-vectoripc-engaged-idle.test.mjs` | **5/5 PASS**, EXIT 0 (1.93 s); each spawns PowerShell `-DryRun` only |
| `powershell -NoProfile -File scripts\bench-vectoripc-native-parity.ps1 -TestParse` | **PASS** (10 checks), EXIT 0 |
| Artifact byte/flag inspection in `%TEMP%` | see §2.4 |

Tests independently replay the five gates: 300 s contract with engaged-mcp
holds → `canQualify=True`; parked sleep hold → rejected `REQUIRES engaged-mcp
hold`; missing `{proofFile}` → rejected; interval 30000 → rejected
`requires intervalMs in 250..20000`; short parked probe → valid but
`canQualify=False`.

## 2. Risk-by-risk findings (file:line in the audited ps1 unless stated)

### 2.1 False-positive engaged qualification — none found under the contract model

- Handshake (ps1:1035–1068) starts the idle stopwatch only after a proof satisfying
  `schema=='task-vectoripc-engaged-hold/1'`, `mode==idleMode`, `ready==true`,
  `initialConnectionSucceeded==true`, `successfulHeartbeats>=1`, `mcpPid>0`
  (1046–1049). It then treats the proof PID as untrusted and verifies Win32
  identity: child `ParentProcessId == holder.Id` and `Name == 'task-mcp.exe'`
  (1063–1067). Cleanup re-verifies the same parent/name before killing
  (1164–1172).
- Timer starts at 1072 **after** the handshake; `qualifying` requires
  `IdleSeconds>=300 && engagedVerified && elapsed>=300` (1145).
- Per-second validation (1085–1104): schema/mode/ready/`mcpPid` match and
  `failedHeartbeats==0` (else throws), freshness
  `now - lastSuccessEpochMs <= 2*intervalMs + 8000` (18 s at 5 s interval;
  throw). Final `engagedVerified` (1131–1136) additionally requires
  `successfulHeartbeats >= floor(1000*IdleSeconds/intervalMs) - 2` (58 at
  300 s/5 s), `lastHeartbeatAge >= 0`, and non-null MCP CPU samples.
- Short runs: `-IdleSeconds 300 -DryRun` prints `canQualify=True`; parked
  holds rejected up-front at 440–449; short parked probe yields
  `canQualify=False` (verified by the 5 tests).
- Observations (none is a false-pass path): (a) the 18 s staleness bound and
  `-2` count tolerance allow ≈2–3 missed intervals by design; (b)
  `proofReadFailures` is recorded but not gated (a transient sharing violation
  during the holder's atomic rename is tolerated — the rename makes torn reads
  impossible in practice); (c) MCP-child liveness is not sampled inside the
  loop; a dead child surfaces within ≤1 s through `ready=false` /
  `failedHeartbeats>0` / staleness, which throw; (d) **R1** — the harness
  validates `kind`, `intervalMs` and `{proofFile}` placeholders (440–449) but
  does **not** require the hold `argv` to actually invoke
  `bench-vectoripc-engaged-hold.mjs`. A qualifying JSON therefore trusts the
  contract's declared argv; recommend pinning argv to the script name and/or
  its sha256 in the result for a 300 s claim.

### 2.2 PID / token ACL risk — addressed; two caveats

- Scratch root `%TEMP%\vipc-parity-<guid>` created then restricted with
  `icacls <dir> /inheritance:r /grant:r "<user>:(OI)(CI)F"`, exit code checked
  (578–586, 603–609); `aclRestricted` recorded; **≥300 s qualifying run is
  fatal if the ACL restriction failed** (910–911). Short runs warn and continue
  on the per-user TEMP ACL.
- Per-block fixture `workDir` is unique under the scratch root (621–627), so
  bare metadata filenames land in the restricted dir even for a repo-located
  contract; ready/token paths are pre-deleted (639–643) and token is read
  once then deleted (706–710; 800; 1020). Token is held only in the in-memory
  `ServerInfo` hashtable and set into child env; the serialized result fields
  (1270–1299) contain no token path/value.
- Hold proof path is GUID-suffixed inside the per-run GUID scratch (1003) —
  no stale-proof collision and no repo-local secret writes.
- Caveats: (a) create-then-restrict window exists (nothing secret is written
  before restriction, and `%TEMP%` is per-user); (b) declared absolute
  metadata paths outside the scratch are fixture-owned with only best-effort
  parent ACL restriction under TEMP (documented in limitations, 1303).

### 2.3 Stale epoch proof — not possible in the normal flow

- Fresh GUID scratch + GUID proof name, deleted in `finally` (1174–1176);
  freshness checked each second and at the end; `failedHeartbeats` must be 0.
  `firstSuccessEpochMs` is not explicitly compared to the run start; this is
  acceptable because the proof path did not exist before this run.
- Clock: `UtcNow.ToUnixTimeMilliseconds()` vs Node `Date.now()` (both UTC);
  a backward clock jump makes `lastHeartbeatAge < 0`, which fails the final
  `-ge 0` test (1134) even though the loop only throws on `-gt`.

### 2.4 BOM / flag conflation — none; fix verified in new artifacts

- Output is written BOM-free via `UTF8Encoding($false)` (1312; precheck 561).
  Acceptance byte-checked the three `%TEMP%` artifacts:
  - `task-vipc-b6-secure-scratch-smoke.json`: `bom=False`, `correctnessGatePass=True`,
    `crossTransportResponseEqualityVerified=False`, scope `UNVERIFIED…`,
    `datasetEqualityMode=normalized`, `aclRestricted=True`, both idle arms
    `engagedAuthenticated=True`, `qualifying=False`, 2 heartbeats.
  - `task-vipc-b6-engaged-36s.json`: `bom=False`, equality `False`/`UNVERIFIED`,
    8 heartbeats per arm, wall 36,969 / 36,240 ms, `qualifying=False`.
  - `task-vipc-b6-engaged-smoke.json` (earlier pre-fix run): **`bom=True`** —
    historical artifact, superseded by the BOM-free outputs; it should not be
    cited.
- `correctnessGatePass` (1265) and `crossTransportResponseEqualityVerified`
  (1266) are separate fields. Equality is true only if
  `dataset.equalityMode=='frozen'` **and** every non-serializer run reports
  driver `parityClaim=='exact-frozen'` and `correct` (1258–1260, 1266). In the
  driver, `exact-frozen` requires `benchExpectedDigests` with exactly `count`
  pinned per-sample digests and per-index SHA-256 match (driver 271–275,
  297–301). The live-smoke contract is `normalized` with live seed
  (`equalityMode=normalized, seed=live-monitor-smoke`), so equality stays
  `False`/`UNVERIFIED` — verified in the artifacts.

### 2.5 PowerShell compatibility / races — no blocker

- No PowerShell-7-only syntax found (grep for `??`, `?.`, `AsHashtable`,
  `-Parallel` = 0 hits); `New-Object System.Text.UTF8Encoding($false)` and
  `icacls` exit-code handling are 5.1-safe; `-TestParse` EXIT 0; the five Node
  tests that spawn `powershell.exe -DryRun` all PASS on this host.
- Proof reads race the holder's atomic rename; both handshake (1044–1054) and
  loop (1086–1103) wrap parse in try/catch (loop increments
  `proofReadFailures`; the loop rethrows only genuine `^engaged` failures).
  Timer arithmetic is all `[int]`/`[Math]::Floor` on `intervalMs` validated to
  250..20000 at 446, so `2*intervalMs+8000` cannot be zero from a missing
  field.

### 2.6 Exact response equality — correctly NOT proven

Doc §"Crucial interpretation" and ps1:1255–1267 agree: live/normalized
conformance is not cross-transport equality; the 36 s table shows legacy p95
**faster** (status 2.069 vs 15.760 ms; findProcesses 4.440 vs 16.196 ms), so no
speedup and no ≥30 % claim. `gate30Met` is reported verbatim by construction
(1264). Nothing in the audited result fields can set equality true for this
contract.

## 3. Interpretation boundaries (must travel with the Wave-10 numbers)

- 36 s + 5 s heartbeat **is** an authenticated engaged session surviving the
  30 s engaged-idle expiry under periodic use; it is **not** 300 s of
  zero-traffic idle on an engaged channel, and not a Task app-level 300 s
  qualification (`qualifying=false` in every artifact).
- Live sampler data: no immutable per-sample response equality, no replay
  determinism proof; those need a frozen dataset with pinned digests
  (driver `benchExpectedDigests`) — not present here.
- Pinned v0.1.3 (polling readiness) was measured; the event-driven v0.1.4
  candidate is **not** in the shipping vendor and was not tested as an arm.
- Alloc/CPU are sampled by the harness (server/holder/MCP per second) but are
  not allocation-site instrumentation and not a production p99.

## 4. Recommendations (for coordinator lane; acceptance does not edit it)

1. **R1** — for any 300 s qualifying claim, require the hold `argv` to invoke
   `bench-vectoripc-engaged-hold.mjs` (name + sha256 recorded in the result),
   or have the holder sign the proof with a run-scoped nonce the harness
   generates.
2. **R2** — consider gating `proofReadFailures` (e.g. fail if > N) and
   emitting `firstSuccessEpochMs` relative to the harness handshake start.
3. **R3** — sample MCP-child liveness inside the loop (currently implicit via
   proof freshness) so a dead child fails at the next sample instead of the
   next stale threshold.
4. **R4** — delete/annotate the pre-fix BOM artifact so it cannot be cited.

## 5. Status

B4 advances only by instrumentation quality (B6 proof is now not
trivially faked); **B6 remains OPEN** (no frozen-dataset parity, no 300 s
zero-traffic idle, no in-app E2E, no measured ≥30 % p95), **B8 OPEN**
(no git remote; hosted UI not executed), B1/B3/B7 remainders unchanged.
**NO-RELEASE / NOT CERTIFIED.**
