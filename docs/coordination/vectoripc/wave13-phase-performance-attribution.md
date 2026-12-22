# Task × VectorIPC — Wave 13 phase-resolved real fixture qualification

Date: 2026-12-14. **Experimental hardened 0.1.4 stage only; no release or shipping vendor promotion.**

## What changed in qualification code

- Real MCP frame byte accounting fixed: pending-request `lineBytes` never reached the resolved reply. Request and response bytes now include the JSON-RPC line newline.
- Driver CPU sampled via `process.cpuUsage` over benchmark calls; nonzero response bytes now mandatory in phase analysis.
- Optional `--phase-timing` stage contract sets `TASK_MCP_PHASE_TIMING=1` only for the VectorIPC arm; legacy remains uninstrumented. Instrumented timings are diagnostic and should not replace uninstrumented acceptance numbers.
- Driver validates complete/integer phase traces and rejects incomplete/corrupt instrumentation; accounts for at most 4 µs of legitimate per-segment integer truncation.
- Independent analyzer matches the *actual* benchmark harness percentile convention `floor((n - 1) * p)` (not nearest rank), and independently checks the harness's p95 table. The original TEMP analysis from the first run (nearest-rank, status 36.28%) is **superseded and must not be quoted**.
- Independent analyzer verifies source/vendor, receipt and executable SHA256, all recorded sample digests, CPU, wire bytes, 12 ABBA blocks, and 540 individual VectorIPC phase records.
- Synthetic negative tests (TEMP only; never used as performance evidence) reject corrupted phase sums, absent phase stamps, wrong digests, missing real byte measurements and unverified parity. `node --test tests/vectoripc-hardened-phase-evidence.test.mjs` passed 1/1.

## Real phase-enabled ABBA ×3

Source stage `W:\Dev\task-vipc-014-WjIWAA`; native SHA256 `05007d5ba7f4d7bfd5de6baf1a962394e1e6db1057a4ceaa3d5049bfa6889a76`. The same compiled fixture/MCP process pair handles both transports. Frozen digest oracle unchanged. 48 workload runs / 1080 exact responses (540 VectorIPC samples); zero workload failures, `correctnessGatePass=true`, `crossTransportResponseEqualityVerified=true`, analysis source/hash checks pass.

| Workload | Legacy p95 µs | VectorIPC p95 µs | Improvement | Client internal median µs | External median µs |
|---|---:|---:|---:|---:|---:|
| status | 2133.45 | 1440.60 | 32.48% | 154.75 | 974.83 |
| findProcesses proc-01 | 3358.95 | 2718.65 | 19.06% | 427.00 | 1426.20 |
| inspectProcess pid 5119 | 2697.30 | 2138.40 | 20.72% | 214.75 | 1090.80 |
| recentHistory limit 1 | 2613.10 | 2107.50 | 19.35% | 279.75 | 1184.50 |

Phase medians inside VectorIPC client (gate / queue / send / receive / reply) status: 2 / 6 / 13 / 105 / 24.25 µs. Find: 2 / 6.75 / 15 / 376.5 / 24.5 µs. Receive includes server dispatch and serialization, not just native I/O. The external segment includes Node driver and JSON-RPC stdio scheduling/framing/handling and may not be attributable to native transport. **No standalone native wake latency conclusion from these external gaps.**

## Evidence

- `wave13-hardened-phase-contract.json` SHA256 `77d847e2ee486be1765db0c60e6707f77bb465ec635e863f273e084d5979be1c`
- `wave13-hardened-phase-result.json` SHA256 `f813e7fcca84405a49ff057c65c5a4ce3dca4cae44e1b51a7b9f3f41f1dba38a`
- `wave13-hardened-phase-analysis.json` SHA256 `b74a8e8fb5fb3aa65d702b303f4fa10092253e4a34e64de935ff4d681e9c5ddc`

The `result.contract.path` refers to the original TEMP bytes; the repo-tracked contract is an identical copy, and the analyzer accepts an explicit `--contract` argument and verifies SHA256. Current toolchain stage derives from `ed040a3` plus uncommitted native handle-lifetime hardening, NOT a tagged upstream release. Uninstrumented Wave12 evidence remains separate; comparison across windows is confounded by external host load.

## Release limitations and optimization direction

Native operation itself is a small fraction of status request wall-time (about 155 µs internal vs ~975 µs external median). Do not sacrifice native synchronization or correctness to chase MCP stdio overhead. Next work should isolate actual MCP stdio scheduling versus Rust rmcp JSON processing and server dispatch, and benchmark the hosted WebView path separately. Gate 30% is met arithmetically only for status in this instrumented sample; the others fail. Need quiet controlled repeated runs, allocation measurements, saturation, H5/H6 shutdown/recovery, full 300-second application, hosted UI and installer E2E, independent race audit and final upstream tag + Task vendor pin.
