# Sigcheck interoperability: CPU/WinHTTP observation and SHA-256 binding

Date: 2026-10-11. Windows Task native Sigcheck provider. Follows sigcheck-interoperability-continuation-2026-10-11.md and sigcheck-interoperability-bridge-2026-10-11.md.

## Prior result and engineering decision

Previously signed Microsoft Sigcheck 2.92 incurred ~2–5 ms child spawn versus ~0.9–1.4 s live child running time. Patching private functions solely to remove process startup lacks a measured justification. This iteration instead introduces low-level CPU/IO observation and a metadata-only WinHTTP ETW research harness, plus a stronger content-identity safeguard. The Microsoft executable is never changed; no third-party credentials are inspected or reused.

## Native counters (production)

In src-tauri/src/sigcheck_bridge.rs, after the Sigcheck child exits, Task queries GetProcessTimes and GetProcessIoCounters on the same child process handle. The optional TASK_SIGCHECK_TRACE=1 output gives child user/kernel CPU time, aggregate IO operation counts and bytes alongside the existing trust/spawn/running/collect wall timings. No URLs, paths, file hashes, header values or network payloads are printed. Aggregate Windows process IO counters do not isolate network traffic.

One explicitly user-authorized integrated live lookup:
- Known subject: running Microsoft Windows Explorer, 5,620,984-byte executable.
- Task native process-image SHA-256 and identity: 5.776 ms; independently pinned file.
- Bridge trust: 24.580 ms; CreateProcess: 2.925 ms; running: 895.315 ms; bridge total: 922.892 ms.
- End-to-end provider: 929.62 ms; child user+kernel CPU: 78.125 ms (~8.7% of child wall).
- Sigcheck returned 0/76; reported inspected file SHA-256 and VT link matched Task's pinned SHA-256.

This is one dev/test-build observation. CPU/wall quotient indicates the child is not CPU-active most of the measured interval, but does NOT prove it is all network waiting.

## WinHTTP ETW observation-only research (test-only)

src-tauri/src/sigcheck_etw.rs starts a unique, short-lived, in-memory Windows WinHTTP provider session (GUID 7d44233d-3055-4b9c-ba64-0d47ca40a232). Its callback exclusively reads EVENT_RECORD.EventHeader (process ID, timestamp, event ID, opcode, keyword). It never dereferences UserData or ExtendedData. It retains event headers only for the exact selected process PID, set in a spawn hook before Sigcheck starts WinHTTP. Collection is bounded to 4,096 records; lost-event counters are checked. No ETL file is written. Session stop, thread join and consumer close run on normal completion and drop.

**Important:** Enabling an ETW provider imposes OS-wide tracing overhead even though no other process records are retained. This feature is test-only, ignored by default, opt-in and may require elevation. It is not enabled for application monitoring.

Local control: An ephemeral server on 127.0.0.1 answered a synthetic two-byte WinHTTP GET. ETW reported two events, zero loss and zero discarded records, consumer status 0. Windows provider metadata identifies event IDs 834 and 835 as 'Autoproxy full scenario started/stopped'; the pair was 1.273 ms apart. An additional normal unit test supplies an invalid payload pointer to the callback and confirms it reads no payload, filters by PID, and enforces its event cap.

One explicitly authorized live ETW experiment: signed Sigcheck queried Microsoft Windows Notepad using only its documented hash-lookup flags. Outcome: genuine 0/76. Child running wall time 640.633 ms; child CPU 46.875 ms. ETW returned exactly those two auto-proxy events (834 and 835), only 0.365 ms apart, zero loss, successful consumer shutdown.

**Negative finding:** Those events are proxy autoconfiguration, NOT HTTP send/receive/response timings. They cannot establish the network round trip or explain all other waiting. Do not attribute the entire residual 594 ms to network without additional measurements. The WinHTTP provider is too sparse in the observed configuration to justify a private-function ABI bridge.

## Same-invocation vendor SHA-256 validation (production)

The process-image FILE_SHARE_READ pin prevents ordinary writes/replacement, but alone cannot completely rule out previously created writable mappings or unexpected path resolution. The signed Sigcheck documented -h option works together with -vt -v and prints the SHA-256 of the bytes Sigcheck inspected in that **same request**.

Verified against Windows Notepad: SHA-256 49F096CBF9337B0A80BDE835D29BE41BC9371057C4FF6C72F8A36158C29CFA3A, VT 0/76, matching official VirusTotal file link.

Production now invokes Sigcheck with -nobanner -accepteula -vt -v -h and verifies that the vendor's reported SHA-256 equals Task's separately calculated pinned-file hash. Any missing, malformed, duplicate or mismatched vendor SHA-256 fails closed; a different or unrecognized VT link also fails. Cache insertion happens only after both content-identity checks. The live Explorer test returned 0/76 with the new checks. The detection parser also rejects repeated VT detection fields, including contradictory clean/unknown combinations. Extra wall-time cost from -h is not separately measured.

## Test commands

From task/src-tauri:
- Offline: cargo test --lib --quiet
- Local-only ETW: cargo test --lib local_winhttp_provider_metadata_only -- --ignored --nocapture
- Opt-in one live Sigcheck ETW query: set TASK_VT_LIVE=1 and TASK_SIGCHECK_ETW=1, then cargo test --lib live_sigcheck_winhttp_stages_metadata_only -- --ignored --nocapture
- Opt-in live full provider: set TASK_VT_LIVE=1 and optionally TASK_SIGCHECK_TRACE=1, then cargo test --lib integration_live_known_microsoft_explorer_only -- --ignored --nocapture

Unset opt-in variables afterward. Do not run all ignored tests together; some cause external hash disclosures. None of the normal tests require external VirusTotal service access.

## Validation closeout

- cargo test --all-targets --quiet: 95 library tests passed, 13 intentionally ignored (offline/manual/live), plus 1 separate integration test passed; zero failures.
- cargo clippy --all-targets -- -D warnings: passed.
- cargo fmt -- --check: passed.
- pnpm run build: passed; existing oversized main JavaScript chunk warning (~639 kB minified) remains and is unrelated to the native provider.
- Explicit ETW loopback and one explicit live WinHTTP test passed. One complete live provider test after enabling vendor SHA-256 binding also passed (0/76). These do not establish sustained upstream service reliability; prior error 31 remains intermittent and is still surfaced as failure.
- No unrelated files intentionally modified, no repository clean/reset, no Git commit/push.

## Next decision

Investigate additional metadata-only Windows TCP/IP telemetry or thread-state profiling in a separate, bounded experiment if permission/privacy/session-cleanup validation supports it. Avoid invasive patching to eliminate 2–5 ms startup while the dominant child waiting time remains unidentified. Preserve the signed CLI route and the independent appropriately authenticated VirusTotal v3 transport.
