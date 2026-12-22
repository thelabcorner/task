# Sigcheck 2.92 — Ghidra and Task-native performance research

Date: 2026-10-11. Checkout: /webstormprojects/task.

**Later update:** The earlier authorized live lookups failed with Windows error 31, but a subsequent continuation produced **two successful Sigcheck 2.92 0/76 reports** against Microsoft Windows Explorer. See [the interoperability continuation](sigcheck-interoperability-continuation-2026-10-11.md) for new Ghidra callgraph evidence, pinned-file correctness, native Authenticode benchmarks and SHA-256 performance results. Historical observations below are retained as originally measured.

## Source and method

- Examined the installed Microsoft Sysinternals sigcheck64.exe, version 2.92, size 527,160 bytes, SHA256 3A081D7AE5A052F5A2FE918C1A9FED11EF7A6686AB2BF51204B5F1F75BF4038E.
- Authenticode signature valid, publisher Microsoft Corporation.
- Ghidra 12.1.4 headless PE import and caller-site audit; no execution, network tracing, secret extraction or proprietary decompilation reuse.
- Script: scripts/SigcheckImportAudit.java; exact observed import list: docs/sigcheck-ghidra-imports.tsv.
- Ghidra identified 1,499 functions, 211 external symbols and 59 relevant imports.
- ADVAPI32: CryptAcquireContextW, CryptCreateHash, CryptHashData, CryptGetHashParam.
- CRYPT32: CertGetCertificateChain, CertGetNameStringW, other certificate APIs.
- WINTRUST: CryptCATOpen, CryptCATEnumerateMember, CryptCATEnumerateAttr, CryptCATClose.
- KERNEL32: CreateFileW, ReadFile, file mapping, GetProcAddress.
- WINHTTP: WinHttpOpen, WinHttpConnect, WinHttpOpenRequest, WinHttpSendRequest, WinHttpReceiveResponse, WinHttpReadData, WinHttpWriteData, WinHttpQueryHeaders.
- Conclusion: Win32 file/crypto/HTTPS components are present. Import analysis **does not establish** the specific VirusTotal authentication mechanism, entitlement or private service agreement.

References: https://learn.microsoft.com/en-us/sysinternals/downloads/sigcheck and https://docs.virustotal.com/reference/intro/getting-started .

## Actual native improvements implemented

1. Hashing already exists as native Rust SHA-256. The old path invoked process_metadata::inspect(pid, started_at), which unnecessarily loaded command line from WMI plus executable VERSIONINFO. The new process_metadata::fast_executable_path uses OpenProcess, GetProcessTimes, QueryFullProcessImageNameW, GetExitCodeProcess, a pinned process handle and identity checks, with **no WMI**. The existing full identity observation after hashing remains.
2. Sigcheck 2.92 pipes UTF-16LE output. Previously interpreting the output as UTF-8 inserted alternating NULs and broke parsing of VT detection ratios. The new decoder supports bounded UTF-16LE (BOM or recognizable byte pattern) and UTF-8 fallback; unit tests cover 0/76, nonzero detections, unknown, malformed input and response budgets.
3. Instead of spawning PowerShell for Authenticode verification on every lookup, the Sigcheck trust cache first verifies Microsoft's signature and hashes the entire signed executable. On later lookups a fresh complete SHA-256 must match those verified bytes; if the binary changes, full Authenticode verification is required again.
4. Sigcheck child stdout/stderr are now read concurrently with explicit byte budgets. This eliminates the possible child-pipe deadlock from waiting for exit before draining, while retaining the 20-second process timeout.

## Quantified Windows component benchmarks (not network-inclusive)

| Operation | Original | Optimized | Approx. component ratio |
| --- | ---: | ---: | ---: |
| Resolve selected process executable path | Extended WMI + VERSIONINFO median 1513.102 ms (6 runs) | Native Win32 median 0.034 ms (25 runs), p95 0.038 ms | 44,503x |
| Validate installed Sigcheck executable | First Authenticode verification 308.602 ms | Repeated full-file SHA256 digest median 12.064 ms (15 runs) | 25.6x |

Independent offline Sigcheck -h invocation on Windows Notepad: 64.24, 51.47, 41.70 and 42.17 ms, 4 iterations. These results include local startup and file inspection, but exclude VT network latency.

The numbers above are not end-to-end VirusTotal speedups and do not generalize to all machines.

Reproducible ignored benchmarks:
- cargo test --lib benchmark_fast_image_lookup_against_extended_metadata -- --ignored --nocapture
- cargo test --lib benchmark_full_signature_vs_cached_sha256_trust -- --ignored --nocapture

## Verification and hard boundaries

- Rust cargo test --lib --quiet: 86 passed, 5 ignored, 0 failed after implementation.
- Ghidra static audit was run on an actual signed Microsoft executable; no packet capture or decompilation of authentication routines.
- Historical baseline: no remote VirusTotal report requests were made during the initial Ghidra audit. Later, user-authorized live requests were attempted; see the live validation results below.
- Official VT REST APIs require appropriate authentication. Public API keys cannot be used for commercial products under VirusTotal's terms. Reproducing proprietary keyless entitlements is not equivalent to porting local hashing.
- Task's native reqwest VirusTotal API path is already implemented. Sigcheck remains an updateable, signed, opt-in keyless provider rather than an unlicensed cloned HTTP client.
- No automatic background file-hash disclosure, mass online queries, executable uploads or destructive process actions introduced.
- Reports marked Unknown remain unknown, not clean. Zero detections are advisory and do not establish safety.

## Next research gates

- Verify actual online Sigcheck output against known public test files only after explicit permission to transmit hashes.
- Consider a licensed provider for commercial deployment; reuse native Rust in-memory hash and HTTP client.
- Compare offline signature/file hashing with Windows CNG and Rust sha2 under cold/warm cache conditions; record sizes and hardware.
- Add bounded hash-based reputation-cache semantics if explicit user privacy/retention behavior is defined.

## Native Authenticode continuation (same date)

- Replaced the PowerShell verification subprocess with native Windows WinVerifyTrust (generic Authenticode V2), the trust-provider signer chain, and CertGetNameStringW for the leaf certificate's organization attribute (OID 2.5.4.10). Both genuine trust status and exact "Microsoft Corporation" organization are required; WinTrust state is explicitly closed. Implementation: src-tauri/src/authenticode_native.rs.
- Uses cache-only URL retrieval: signature verification does not initiate network fetching. Certificate revocation checking is disabled rather than misrepresented as complete. Unsigned and tampered executables are rejected in tests.
- First native signature verification measured 37.135 ms; full SHA-256 cached-trust verification measured 11.448 ms median. These were compared to a previous, non-paired PowerShell observation of 308.602 ms (~8.3x for initial verification, not an end-to-end VT speedup).
- Implemented a transient, bounded 256-item SHA-256-keyed keyless reputation cache. Known reports last 30 minutes; unknown reports 2 minutes. Explicit repeat checks still hash the selected executable locally to establish byte identity, then reuse cached results without another subprocess or network query. No disk persistence or automatic disclosures.
- An offline Sigcheck 2.92 -c -h run against Windows Notepad confirmed its CSV stdout uses UTF-16LE under PowerShell redirection. The documented -o CSV hash input is a potential future batching strategy, but live VirusTotal output has not been tested, so no speculative production implementation was added.
- Ghidra WinHTTP imports do not reveal an authorized keyless HTTP interface. The production keyless lookup remains through signed Microsoft Sigcheck; authorized authenticated VirusTotal queries already use native Rust.
- Verification now includes signed/unsigned/tampered executables, ZIP safety, cached-score content identity/expiry, parser fixtures and UI column layout. A remote, consented VirusTotal request remains an explicit outstanding gate.

References: https://learn.microsoft.com/en-us/windows/win32/api/wintrust/nf-wintrust-winverifytrust ; https://learn.microsoft.com/en-us/windows/win32/api/wincrypt/nf-wincrypt-certgetnamestringw ; https://learn.microsoft.com/en-us/sysinternals/downloads/sigcheck.

### Execution pinning and atomic lookup refinement

- Sigcheck execution now holds a read-only Windows file handle with FILE_SHARE_READ while hashing/verifying and until CreateProcess completes. This denies new writable or deletion/replacement opens during verification and launch. An offline -h Sigcheck invocation under an equivalent exclusive-write-denying file handle returned PINNED_OFFLINE_EXECUTION_OK. It did not make VirusTotal queries.
- The first explicit keyless lookup is now one native Rust command: hash identity -> session-cache lookup -> install-if-missing -> signer verification -> pinned subprocess execution. The webview no longer calls a separate install command before every lookup. An optional manually selected absolute executable path remains supported.
- Existing installations are verified through the full-file SHA-256+native Authenticode trust cache, eliminating repeated full signature checks from the installer-discovery path.

## User-authorized live VirusTotal validation — 2026-10-11

The user explicitly authorized live external hash-based queries. No unknown executable was uploaded, and neither the `-vs` submit option nor a private extracted service credential was used.

**Test A — Microsoft Windows Notepad**, SHA-256 `49F096CBF9337B0A80BDE835D29BE41BC9371057C4FF6C72F8A36158C29CFA3A` on this machine:
- Signed installed Sigcheck 2.92; direct `-nobanner -accepteula -vt -v` invocation, UTF-16LE decode, 415 ms, subprocess exit 0.
- Actual fields: `VT detection: A device attached to the system is not functioning.` and `VT link: n/a`.
- A zero subprocess exit status **does not** establish a successful VirusTotal query.

**Test B — Windows Explorer**, using Task's native Rust integration and a running `explorer.exe` process:
- Strict process creation-time identity and SHA-256 rehash, verified Sigcheck, bounded subprocess, UTF-16LE parsing. 5,620,984-byte Microsoft executable.
- 675.9 ms and the **same error 31**. This test is intentionally `#[ignore]`, guarded by `TASK_VT_LIVE=1`; it fails when the upstream lookup fails rather than claiming success.
- Reproduce only with explicit authorization: `$env:TASK_VT_LIVE='1'; cargo test --lib integration_live_known_microsoft_explorer_only -- --ignored --nocapture`.

**Connectivity controls:** TCP 443 to `www.virustotal.com` connected, and an unauthenticated HTTPS GET for the public website returned HTTP 200. WinHTTP has no configured proxy. These checks **do not verify Sigcheck's actual upstream endpoint, authentication, or service availability**. The exact error is publicly reported by other users: https://learn.microsoft.com/en-us/answers/questions/2285001/sigcheck64-vt-detection-a-device-attached-to-the-s . Its root cause cannot be determined from the error alone.

**Changes made following live tests:**
- Detect the observed error explicitly; never translate it into `0/N`, `Unknown` or a clean verdict. Show a meaningful provider failure.
- When Sigcheck fails, the inspector obtains the local hash (without another remote request) to offer the VirusTotal browser report and the existing native authenticated API route.
- Hardened authenticated VT API v3 JSON parsing: require `data.id` to equal requested SHA-256; reject missing, invalid, overflowing, empty and implausible analysis counts. A mismatched API response cannot be attributed to a process.
- The native WinHTTP/reqwest VirusTotal v3 route **requires a valid user-provided, appropriately licensed API key**. This live session did not provide credentials and therefore did not validate the authenticated remote endpoint.
- The Ghidra WinHTTP import inventory cannot establish a documented/authorized replacement for Sysinternals' keyless service interface. Authorization to run a live test is distinct from obtaining service credentials.

Final local checks: Rust 91 passed, 6 ignored (including the opt-in live test); Clippy with warnings denied passed; TypeScript/Vite production build passed. The one deliberately executed live integration test failed as noted above.

### Production native provider and focused UI test

- Added Tauri `lookup_virustotal_process(pid, started_at, api_key)`. It validates the selected process's creation identity, hashes its executable with Rust SHA-256, then invokes the existing reqwest-based VirusTotal API v3 implementation. There is no Sigcheck, PowerShell, external process, or intermediary upload in this native request.
- Native lookups are explicitly user-initiated, with the API credential kept only in ephemeral frontend state. A complete file hash is required and the response's `data.id` must match it. Analysis counters are validated and bounded.
- The VirusTotal inspector's native action is now available *without a preceding separate hash click*. The Sigcheck provider remains the optional keyless path. After a Sigcheck failure, Task locally recovers the SHA-256 without another remote query, keeping access to the browser report and native-keyed alternative.
- Removed the redundant public install-only Tauri command; Sigcheck install-if-missing remains internally part of the single consented lookup request.
- Added `scripts/ui-reputation.mjs`, an isolated mock-IPC Chromium test. It passed and verified: 0 automatic VirusTotal calls, one explicit native request with process identity, returned detection score, matching browser report hash, and a keyless provider error surfaced without a false clean result.
- The broader `scripts/ui-smoke.mjs` remains blocked by independent, historically stale process-inspector/graph assumptions, so it must not be described as passing. Focused reputation smoke and process-column UI smoke passed separately.
- No live authenticated API verification was possible because the user authorized the live experiment but **did not supply a VirusTotal API credential**. Service authorization/test consent is not a substitute for that credential. Both real Sigcheck requests failed upstream; no valid live detection ratio has been obtained in this session.
