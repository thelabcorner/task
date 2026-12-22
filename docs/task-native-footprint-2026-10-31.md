# Task native footprint audit — independent engineering lane, 2026-10-31

## Isolation and scope
This lane does not edit Task's Rust sampler, native agent API, MCP bridge, IFEO interception, process control or UI. The canonical main checkout had no HEAD commit and 493 untracked entries at inspection, and several other lanes were active. No reset, clean, commit, registry mutation or target process control occurred.

New files:
- scripts/task-footprint-native.cs: read-only Toolhelp32 process tree; Win32 GetProcessTimes exact PID+FILETIME identity; PSAPI GetProcessMemoryInfo; parent/child birth validation; CPU and per-process memory attribution.
- scripts/audit-task-footprint-native.ps1: Windows PowerShell orchestrator; measured stopwatch intervals; p50/p95; self-test; JSON evidence; query-only capture of Task+descendants and optionally Taskmgr.
- tests/footprint-native.test.mjs: Node auto-skipping Windows-specific regression contract; tests self identity/CPU math/ancestry and native capture.
- docs/task-native-footprint-2026-10-31.md: this evidence.

No WMI/CIM is used by the native sampler's hot path. The code opens each scoped process query handle, immediately closes it, and never mutates target processes.

## Reproducible commands

    powershell -NoProfile -NonInteractive -File scripts/audit-task-footprint-native.ps1 -SelfTest
    node --test tests/footprint-native.test.mjs
    powershell -NoProfile -NonInteractive -File scripts/audit-task-footprint-native.ps1 -Samples 24 -IntervalMs 1500 -OutputPath W:\Temp\task-footprint-native-extended-20261031.json

Specify -TaskPid explicitly when more than one Task root exists.

## Live instrumentation evidence (October 31, 2026, Central)

Legacy CIM observer, 8 samples and 7 CPU intervals (root Task PID 89888; Taskmgr PID 10944):
- Win32_Process CIM inventory p95 1230.54 ms, observer machine-normalized CPU 1.9427%.
- Task+WebView2 CPU p50/p95 0.8397%/1.2565%; private memory p50/p95 393.09/411.50 MiB.
- Taskmgr CPU p50/p95 0.4929%/1.0336%; private memory p50 361.91 MiB.
- Task foreground/not minimized; Taskmgr minimized. NOT a matched workload comparison.

New native observer, 10 samples at 1000 ms:
- Collection p50/p95 31.678/35.484 ms, actual interval p50 1.0428 seconds.
- Observer normalized CPU 0.2897%; seven Task-family processes; zero rejected processes.
- Task+WebView2 CPU p50/p95 0.9944%/1.4359%; private memory p50/p95 414.44/420.39 MiB.

Extended native observer, 24 samples at 1500 ms:
- Collection p50/p95 34.288/41.753 ms; actual interval p50 1.5429 seconds.
- Observer normalized CPU 0.1355%, 23 CPU intervals, zero rejected processes.
- Task+WebView2 CPU p50/p95 0.8861%/1.2701%; private memory p50/p95 416.95/423.16 MiB; working-set p50/p95 568.40/572.05 MiB.
- Taskmgr CPU p50/p95 0.5499%/0.9283%; private p50 361.91 MiB; working-set p50 695.82 MiB.

After per-process attribution was added, a separate 6-sample native run observed:
- Collection p50/p95 25.97/30.07 ms, zero rejected process observations.
- WebView2 renderer PID 90564: private 175.88 MiB, normalized CPU 0.1876%.
- WebView2 GPU PID 72104: private 133.04 MiB, normalized CPU 0.0625%.
- Native Task Rust host PID 89888: private 42.23 MiB, normalized CPU 0.4376%.
- WebView2 browser parent PID 96980: private 39.36 MiB.
- Three utility/crash handler children: combined private 25.86 MiB.
Process type classification was verified using separate, PID-scoped read-only CIM outside the benchmark. Renderer and GPU private allocation substantially exceed the Rust host in this single debug session. Memory retention/leak and production overhead have not been established.

Important: the observed reduction in CPU and collection latency applies to the benchmark observer, NOT Task itself. The legacy and native comparisons differed in cadence/run length and concurrent activity, and are not a statistical paired speedup certificate.

## Verification
- Deterministic PowerShell + live Win32 self identity tests: passed.
- Combined legacy/native Node wrapper tests: 2/2 passed.
- Full frontend node --test tests/*.test.mjs: 355/355 passed.
- Native Cargo tests and release packaging were not run in this lane to avoid interfering with concurrent native compilation.

## Hard boundaries and next gates
- Task was not minimized, Taskmgr was; do not claim app efficiency parity. The measured CPU is delta kernel+user time normalized to 24 logical CPUs, NOT Processor Utility and not Taskmgr display parity.
- Sum of working sets double counts shared pages; descendants detached/reparented from the sampled root can be missed. Newly born child CPU is omitted until two matched identity observations exist.
- Next independent step: matched-condition, release-build profiling of visible vs minimized idle modes, then renderer/GPU memory snapshots and retained UI/Flight Recorder allocations under controlled workload.
- Another lane owns MCP pairing, mutating operations, approvals and receipts. The IFEO lane owns journal/recovery and VM-safe installer implementation; do not activate workstation Task Manager interception until rollback safety certified.
- A non-mutating PrintWindow(PW_RENDERFULLCONTENT=2) capture of the running native Task window succeeded at 1375x859; saved locally to artifacts/task-native-window-20261031.png (170,104 bytes). This verifies that a native window can be captured, NOT screenshot visual parity, semantic accessibility, interaction or pixel fidelity.
- Real WebView2 screenshot/action accessibility, native release packaging, and synchronized CPU Utility parity remain open.
