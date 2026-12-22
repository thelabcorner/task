# Wave 12 — hardened candidate exact frozen ABBA

Independent qualification lane, 2026-12-14. **Experimental only; no release certification or vendor promotion.**

Stage: `W:\Dev\task-vipc-014-WjIWAA`. Native digest `05007d5ba7f4d7bfd5de6baf1a962394e1e6db1057a4ceaa3d5049bfa6889a76`. Stage verifier 27/27 before and after execution; shipping 0.1.3 remains unchanged. Same stage-built fixture/client pair in both modes, SHA-256 prefixes dc523c28/a7e72438. The generator records complete hashes, oracle and harness identities.

Implemented a separate hardened/frozen contract generator (does not loosen the ordinary candidate gate), corrected Windows argv JSON escaping, rejected malformed driver params and nonempty frozen volatile keys, validated Task's actual inspection row PID and exact decimal creationTicks, independently checked per-sample expected digest at harness boundary, persisted sample digests and invariant failures. Initial ABBA x1 failed inspection on both transports because driver expected a nonexistent top-level process/pid key; corrected the invariant against ProcessInspection.row without changing the oracle. Other three workloads passed on that first run. Negative malformed JSON probe exited 2 before spawning MCP.

Final real separate-process ABBA x3: 12 server blocks, 48 workload invocations, 1080 samples; correctnessGatePass=true, crossTransportResponseEqualityVerified=true, failures=[], exit 0. Independent post-run reread matched all 1080 sample digests to pinned oracle and verified six hashes (two binaries, three scripts, contract). No normalization.

| workload | legacy p95 us | VectorIPC p95 us | improvement |
|---|---:|---:|---:|
| status | 1749.55 | 1560.65 | 10.80% |
| findProcesses proc-01 | 2613.50 | 2107.95 | 19.34% |
| inspectProcess 5119 | 1966.95 | 1700.20 | 13.56% |
| recentHistory limit1 | 2323.60 | 1959.10 | 15.69% |

Raw evidence (byte-identical copies of original TEMP contract/result; result references the original contract location):
- wave12-hardened-frozen-abba-contract.json SHA256 72275c19b85a77ad985a18e8ac43a67fa59d5f48d06820607b30e61a417eaeda
- wave12-hardened-frozen-abba-result.json SHA256 a2e31cfb2529266943fe9ecafa2433b5abd9c6686bab8313eb0d91a1d265787e

Reproduce on the same workstation with a fresh unique output contract:
```powershell
node scripts/prepare-vectoripc-hardened-frozen-parity.mjs --stage W:\Dev\task-vipc-014-WjIWAA --out "$env:TEMP\fresh-hardened-frozen.json"
powershell -NoProfile -File scripts/bench-vectoripc-native-parity.ps1 -ContractJson "$env:TEMP\fresh-hardened-frozen.json" -OutJson "$env:TEMP\fresh-hardened-frozen-result.json" -Repetitions 3
```

Limitations: debug headless Task fixture; 20-30 samples per workload per block, not statistically sufficient for tail certification. This run is not an isolated quiet-host benchmark, does not reach the proposed 30% p95 gate on any workload, does not measure allocations or prove contention/saturation, and did not request 300-second holds. No hosted UI, full app idle/recovery, final upstream ratification or installer certification. No actual shipping change. Do not credit unpatched candidate speedups to this derivative. Repository main is unborn and source files untracked, so no Git commit claimed.
