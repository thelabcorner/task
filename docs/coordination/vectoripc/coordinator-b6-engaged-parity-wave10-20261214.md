# Task × VectorIPC — B6 real MCP engaged-hold and equivalent-workload probe

**Implementation and measurements: December 14, 2026.** Scope: local headless Task fixture using real `Monitor` + `AgentAccess`, real `task-mcp.exe` clients, **shipping-pinned VectorIPC v0.1.3**, legacy transport default unchanged. This is **not** release approval, p95 adoption evidence or production hosted UI validation.

## Breakthrough: a false-positive B6 idle claim was closed

The old `performance-fixture-contract.live-smoke.json` represented each supposedly engaged idle client with `Start-Sleep -Seconds 3600`. A five-minute run with this configuration would prove only server/listener uptime. It could never prove that a real MCP client remained connected, authenticated and responsive, nor the server's engaged-worker lifecycle. A second invalid baseline issue was discovered: `legacyPipeFile` was missing from the contract, so all legacy `status` and `findProcesses` requests returned typed `NOT_CONFIGURED`. Timing comparisons with a working native arm were invalid.

Both have been corrected.

- `scripts/bench-vectoripc-engaged-hold.mjs` opens exactly one real MCP stdio child, initializes it and sends authenticated `task_status` calls at five-second intervals. It writes a token-free, payload-free, pipe-free, atomic JSON heartbeat proof; tracks the holder/MCP PIDs, consecutive heartbeat count, timestamps and error state; terminates its own child on failure or shutdown.
- `scripts/bench-vectoripc-native-parity.ps1` requires `kind=engaged-mcp`, `intervalMs 250..20000`, and the `{proofFile}` argument for any nominally qualifying 300s run; a parked hold cannot qualify. Timing starts only after the first successful authenticated heartbeat, and per-second monitoring checks proof freshness, child liveness, parent-child process identity, and separately samples server, holder and MCP CPU/memory. A qualifying 300s record must have a sufficient heartbeat count, no failures, sampled client metrics, and 300 actual seconds. Short runs are explicitly `qualifying=false`.
- All fixture server launch paths and relative `.mjs/.js/.ps1` driver paths resolve against the contract directory, even when fixture CWD is unique temporary scratch. This removed a real `Start-Process` executable-not-found error and the driver script-not-found error.
- The fixture contract now includes `legacyPipeFile`, enabling successful real legacy calls. The two idle holds are true engaged Task clients, not sleeping processes.
- Every new headless fixture block without explicit CWD uses a unique owner-restricted `%TEMP%\vipc-parity-<guid>\run-...` directory. This avoids writing session tokens or pipe-name metadata into a repository docs directory. For nominally qualifying 300s, ACL restriction failure is fatal. Tokens are never emitted to results; ready, token and pipe metadata are consumed in memory and deleted, scratch recursively removed afterward.
- The PowerShell output is BOM-free UTF-8 JSON. The result now separates `correctnessGatePass` (real operation conformance) from `crossTransportResponseEqualityVerified` (true only with externally pinned frozen per-sample digest expectations for both arms). For live/normalized Monitor data, equality is **UNVERIFIED** by design, even when both arms meet semantic invariants.

## Actual verified execution

| Probe | Result |
|---|---|
| Node syntax `node --check scripts/bench-vectoripc-engaged-hold.mjs` | EXIT 0 |
| PowerShell `-TestParse` synthetic arithmetic | EXIT 0 |
| `-IdleSeconds 300 -DryRun` on engaged contract | EXIT 0; `canQualify=True`; zero servers spawned |
| Five new `tests/bench-vectoripc-engaged-idle.test.mjs` negative/positive checks | 5/5 PASS |
| Real ABBA baseline+native, 30 status +20 findProcesses each of four arms | 200 real `tools/call` requests; `correctnessGatePass=true` |
| Real 12s engaged hold, legacy + VectorIPC | 3 authenticated heartbeats each; `engagedAuthenticated=true`, `qualifying=false` |
| Real 36s engaged hold, legacy | 8 authenticated heartbeats, 36.969s wall, max heartbeat age 4.941s, PASS |
| Real 36s engaged hold, VectorIPC | 8 authenticated heartbeats, 36.240s wall, max heartbeat age 5.015s, PASS |
| Real 6s engaged hold, **after** restricted scratch and path fixes, both modes | 2 authenticated heartbeats each; correctness PASS; scratch restricted and deleted; BOM-free result; frozen equality false |
| Full Task `pnpm test` | EXIT 0, 1071 tests / 1068 PASS / 0 FAIL / 3 skipped |
| Frontend `pnpm build` | EXIT 0 |

Exact named report artifacts produced in the temporary user workspace (not source-committed): `%TEMP%\task-vipc-b6-engaged-smoke.json`, `%TEMP%\task-vipc-b6-engaged-36s.json`, `%TEMP%\task-vipc-b6-secure-scratch-smoke.json`. Those contain redacted run metadata, measured latency distributions and `idleResults`; all were verified by Node `JSON.parse`. In the final 6s secure-scratch smoke, `contract.benchScratch.aclRestricted=true`, scratch directory no longer existed after run, output BOM false, `crossTransportResponseEqualityVerified=false`.

### Preliminary transport timings (not a production adoption result)

36-second smoke ABBA used live sampler, one repetition, legacy per-request attach, **Task pinned v0.1.3** VectorIPC with polling readiness. Per-workload p95 after two ABBA arms:

| Workload | Legacy p95 | Pinned VectorIPC p95 |
|---|---:|---:|
| `task_status` | 2.069 ms | 15.760 ms |
| `task_find_processes`, limit 25 | 4.440 ms | 16.196 ms |

Therefore, no claim of VectorIPC speedup or the proposed ≥30% p95 improvement is justified. The ~15ms native floor likely includes the old tick-rounded readiness loop; the event-driven proof-of-concept and v0.1.4 candidate have **not** been adopted into Task's vendor and were not tested as the shipping arm here.

### Crucial interpretation

The engaged hold sends a real authenticated status message every five seconds. That certifies connectivity **across** the 30-second Task engaged-idle expiry under periodic actual use. It does *not* certify **300 seconds of zero traffic** on an engaged channel. The separate isolated native source's 300s zero-data benchmark is not a Task app benchmark. A Task-level 300s engaged-hold run is not yet executed here; the 36s proof is intentionally labeled nonqualifying.

The live Monitor and Windows process table evolve between sequential ABBA arms. Normalized outcome/shape conformance is meaningful, but immutable per-sample response equality and replay behavior require a separately designed seeded/frozen Monitor dataset or identical deterministic oracle. Full B6 still needs source-matched candidate-vs-pinned measurements, frozen content equality, CPU/alloc instrumentation, p50/p95/p99 under contention, real 300s app-level sampling and hosted UI confirmation. B1 official upstream version/tag + Stage B vendor pin remain distinct release gates.

## Source boundaries

- Owned implementation: `task/scripts/bench-vectoripc-engaged-hold.mjs`; `task/scripts/bench-vectoripc-native-parity.ps1`; `task/docs/coordination/vectoripc/performance-fixture-contract.live-smoke.json`; `task/tests/bench-vectoripc-engaged-idle.test.mjs`.
- No Rust `Monitor`, `AgentAccess`, native C vendor, UI, installer or `task.exe` source was modified in this lane.
- No Git commit, tag, clean/reset/stash, release, default transport switch or user application restart.
