# Sigcheck TCP lifetime attribution — PID-owned TCP tables + header-only TCP/IP ETW

Date: 2026-10-11. Actual Task repository `task/`. Continuation of [the WinHTTP/CPU instrumentation](sigcheck-winhttp-observation-2026-10-11.md), [Rust bridge](sigcheck-interoperability-bridge-2026-10-11.md), and [Ghidra call graph](sigcheck-interoperability-continuation-2026-10-11.md).

## Why this experiment

Previous live, authenticated-by-Sigcheck hash lookups returned genuine 0/76 reports, but the child consumed only ~47–94 ms CPU during ~641–1,369 ms of execution. Existing WinHTTP ETW yielded exclusively proxy auto-discovery event IDs 834/835, not request/response phases. Process creation was already ~2–5 ms. Exposing private Sigcheck functions solely to eliminate that cost is not supported by observed performance.

The next falsifiable question was whether the large off-CPU interval overlapped actual Sigcheck-owned TCP socket lifetime, rather than only startup/signature checks or a proxy-autoconfiguration call.

## New test-only instrumentation

### PID-owned TCP state sampling

`src-tauri/src/sigcheck_tcp_probe.rs` uses documented Windows `GetExtendedTcpTable` for both IPv4 and IPv6, `TCP_TABLE_OWNER_PID_CONNECTIONS`, at ~15 ms intervals, starting immediately after the Sigcheck `CreateProcess` callback. It stores **only** the count of sockets in coarse states (connecting, established, closing, other) and sample offsets, for the exact Sigcheck process ID.

IP addresses, port numbers, hostnames, certificate contents, request data, and service credentials are **discarded without being stored or logged**. Sampling is test-only, bounded to 1,400 samples, with ≤4 MiB temporary table buffers, no persistent files, and a stop+join lifecycle. The Windows TCP ownership table can miss brief connections, and a connection being `ESTABLISHED` says nothing conclusive about actual HTTP work on that socket. A regression test verifies that a real loopback TCP session is attributed to the current PID.

`Capture::timeline` identifies the first connected/established samples and estimates the occupied duration across sampled intervals, ignoring >75 ms sampling gaps. It does not label that duration `HTTP round-trip time`. Unit tests exercise state aggregation and missing-observation handling.

### TCP/IP ETW event headers

Extended `src-tauri/src/sigcheck_etw.rs` to optionally enable installed Windows provider `Microsoft-Windows-TCPIP`, GUID `2F07E2EE-15DB-40F1-90EF-9D7BA282188A`, independently verified via local `logman query providers`. Keywords are bounded to endpoint/TCP state/connect/close/process hint classes, not payload, packet, or address collection. As before, the callback **only dereferences `EVENT_RECORD.EventHeader`**; in particular, never `UserData` or `ExtendedData`.

Filter by the exact child PID after `CreateProcess`, cap at 4,096 captured headers, and ignore `TcpConnectionRundown` event 1300: these background snapshots otherwise consume most of the collection budget without representing new requests. Trace sessions are ephemeral, in memory and stopped/closed on failure and normal completion. Enabling the provider is machine-wide, even though this collector retains records for one PID; this is **ignored test-only instrumentation**, not production Task telemetry.

A local loopback TCP control generated 38 matching headers across 17 event IDs after suppressing event 1300; 480 provider callbacks, zero discarded, zero buffer loss, clean consumer completion. Local Windows `wevtutil gp Microsoft-Windows-TCPIP /ge:true` maps relevant event task IDs: `1002=TcpRequestConnect`, `1004=TcpTcbSynSend`, `1031=TcpConnectTcbProceeding`, `1038=TcpCloseTcbRequest`, `1039=TcpAbortTcbRequest`, `1040=TcpAbortTcbComplete`, `1044=TcpShutdownTcb`, `1051=TcpTcbStateChange`. These names come from the **installed OS provider manifest**, not third-party binary string extraction. UDP and other events also occur: an event-header PID alone cannot prove a given event belongs to the VirusTotal transaction. Kernel observations can reflect other networking in the process.

## Live validation: known Microsoft Notepad executable only

Each deliberately enabled test invoked the installed, original, Microsoft-signed Sigcheck 2.92 with `-nobanner -accepteula -vt -v -h` against `%WINDIR%\System32\notepad.exe`. The file was pinned against new writers. No `-vs` submission, no unknown-file upload, no third-party credential extraction, no automatic/background lookups. All three executions returned valid `VT detection: 0/76`. Previous Windows error 31 was intermittent; these successes do not establish perpetual service availability.

| Trial | Child execution | Child CPU | TCP connection observations |
| --- | ---: | ---: | --- |
| A, TCP table sampler | 704.501 ms | 78.125 ms | 43 samples; 0 errors; first PID-owned socket at ~152.2 ms, last socket at ~697.4 ms |
| B, refined TCP sampler | 908.332 ms | 93.750 ms | 51 samples; first TCP at 172.880 ms; first established at 223.175 ms; last established at 897.576 ms; estimated established occupancy **674.402 ms**; sample max gap 34.288 ms |
| C, combined ETW + sampler | 1,096.808 ms | Not recorded in combined test output | 64 samples, 0 errors; estimated established occupancy **912.793 ms**; first established at ~181.46 ms |

**Combined trial C TCP/IP ETW timestamps**, anchored using `GetSystemTimePreciseAsFileTime` in the Sigcheck-child spawn callback and the ETW FILETIME clock:

- `TcpRequestConnect` (1002): **+137 ms**.
- `TcpTcbSynSend` (1004): **+137 ms**.
- `TcpConnectTcbProceeding` (1031): **+137 ms**.
- `TcpTcbStateChange` (1051): observed at **+137** and **+1,094 ms**.
- `TcpCloseTcbRequest` (1038), `TcpAbortTcbRequest` (1039), `TcpAbortTcbComplete` (1040), and `TcpShutdownTcb` (1044): **+1,094 ms**.
- **33 retained matching event headers**, 1,451 provider callbacks (including non-target and ignored event 1300), **0 discarded, 0 lost buffers**, ETW consumer status 0. TCP sampler 0 errors.

The span from connect initiation (+137 ms) to close/abort (+1,094 ms) is **approximately 957 ms**, i.e. ~87% of the measured 1,097 ms child execution. The sampled ESTABLISHED-state occupancy is ~913 ms. These two independent measurements support the conclusion that the majority of *that trial's elapsed wall time overlapped a live Sigcheck-owned TCP connection*. They **do not** measure actual outbound request send, TLS handshake, VirusTotal server compute time, response first-byte time, or socket payload activity. In particular, an established connection can be idle; the recorded close/abort event names do not establish a failed HTTP request because Sigcheck returned a valid report. Enabling the trace itself may also affect latency.

## Reproduction

From `task/src-tauri`:

```powershell
# No external VirusTotal calls:
cargo test --lib sigcheck_tcp_probe -- --nocapture
cargo test --lib local_tcpip_provider_pid_attribution_control -- --ignored --nocapture

# The following each transmit the local Notepad SHA-256 using signed Sigcheck,
# and must only be run when explicit external query authorization is present:
$env:TASK_VT_LIVE='1'
$env:TASK_SIGCHECK_TCP='1'
cargo test --lib live_sigcheck_pid_owned_tcp_timeline -- --ignored --nocapture
Remove-Item Env:\TASK_SIGCHECK_TCP

$env:TASK_SIGCHECK_TCP_ETW='1'
cargo test --lib live_sigcheck_tcpip_event_timeline_only -- --ignored --nocapture
Remove-Item Env:\TASK_SIGCHECK_TCP_ETW, Env:\TASK_VT_LIVE
```

Verify cleanup with `logman query -ets` (no `TaskSigcheckTcpIp-*` sessions should remain).

## Engineering decision

We now have **direct, PID-correlated evidence** of a long network-connection lifetime overlapping Sigcheck's dominant wait interval. Therefore, do not patch Microsoft's executable solely to eliminate a 2–5 ms spawn cost. Further worthwhile research would measure WinHTTP SendRequest → ReceiveResponse boundaries using a carefully isolated observation-only technique **without collecting or reproducing third-party credentials**, or compare genuine remote client behavior under appropriate licensed VirusTotal access. The existing native keyed VirusTotal v3 path bypasses Sigcheck and remains independent.

No third-party binary patches, private offsets, credentials, or raw packet contents were used. These are local test-only diagnostics and are not shipped in normal production polling.

## Validation closeout

- `cargo test --all-targets --quiet`: **99 Rust library tests passed, 16 intentionally ignored**, plus one integration test passed; 0 failures.
- `cargo clippy --all-targets -- -D warnings`: passed, including TCP table parsing and ETW tests (after fixing a strict slice-size lint).
- `cargo fmt -- --check`: passed.
- `pnpm run build`: passed; pre-existing >500 kB main-bundle warning remains (~639 kB minified).
- TCP owner lookup validated with a real 127.0.0.1 connection; TCP/IP ETW local provider control passed with zero loss; three deliberately gated Sigcheck reputation experiments returned 0/76.
- `logman query -ets`: **NO_TASK_SIGCHECK_ETW_SESSIONS** remained after the experiments.
- Changes are local. No Git commit, push, or vendor executable modification.
