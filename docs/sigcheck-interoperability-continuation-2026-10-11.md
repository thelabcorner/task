# Sigcheck interoperability — continuation: identity, trust and callgraph

Date: 2026-10-11. Project: Task. Builds on [initial native research](sigcheck-ghidra-native-research-2026-10-11.md) and [working bridge](sigcheck-interoperability-bridge-2026-10-11.md).

## Decision 1 — close the target-image TOCTOU gap

**Earlier implementation:** `hash_process_image` opened, hashed and closed a file; afterwards, the separate Sigcheck subprocess opened that path. A file replacement or write in the gap could attribute a score for new bytes to a previous SHA-256.

**New implementation:**
1. `process_reputation::hash_process_image_pinned(pid, started_at)` resolves the executable of the exact selected process creation identity, opens a Windows `FILE_SHARE_READ` handle (no share-write or share-delete), and computes SHA-256 from a cloned handle.
2. It checks the file's length and modified time across hashing, enforces the 512 MiB bound and rechecks process creation identity.
3. `sigcheck_provider::query` retains the pinned `PinnedProcessImage` for the entire external lookup; Sigcheck can open the same file for reads, while attempts to acquire new write/delete sharing fail. An already-open writable handle causes pinning to fail closed. This protects against normal Windows file-open races, **not** all possible pre-existing memory mappings or privileged filesystem writes.
4. Cached **reputation** lookups are still hash-keyed and require exact byte identity. The separate native, user-keyed VirusTotal v3 path remains unaffected.

Verified with:
- `pinned_sigcheck_image_blocks_writers_then_releases_cleanly`: temporary Windows file cannot be opened for writes while pinned; write access returns after pin release.
- `computes_real_sha256_for_our_own_running_executable_without_network_or_upload`: pinned and ordinary SHA-256 outputs match on a live process image.
- `offline_sigcheck_observes_exact_sha256_while_image_is_pinned`: original Microsoft-signed Sigcheck 2.92 successfully runs `-h` on pinned Notepad; its reported SHA-256 equals independent Rust SHA-256.
  
These tests make no VirusTotal network requests.

## Decision 2 — use native Authenticode on **every launch**

The previous Sigcheck trust strategy cached the Microsoft signer and read/hashed the entire ~527 KiB executable on *every subsequent call*. Contrary to our assumption, that cached full-file digest was slower on this Windows host than a repeated full native Authenticode verification.

Two separate interleaved A/B trials (12 calls of each mode per trial, same signed executable, warm caches):

| Trial | Native Authenticode median | Old full-file SHA-256 trust-cache median | Relative trust-phase reduction |
| --- | ---: | ---: | ---: |
| A | 5.697 ms | 20.180 ms | 71.8% |
| B | 3.874 ms | 13.617 ms | 71.6% |

These measured intervals include the local Windows verifier or digest/check work only, not a VirusTotal request. Sample sizes are small; no claim about general hardware or cold starts.

**Production change:** Removed `TRUSTED_SIGCHECK` global mutable cache. `verify_sigcheck_for_execution` enforces a 16 MiB executable-size bound and checks the Windows Authenticode trust state plus the exact Microsoft Corporation organization on **every launch**, while Sigcheck is pinned against replacement. No PowerShell. The installer does not preverify an existing discovered executable on the critical path, because the bridge itself verifies it under the file pin. Corrupt binaries fail closed rather than being silently overwritten.

The native verifier uses `WTD_CACHE_ONLY_URL_RETRIEVAL` and no online revocation checking; an actual Microsoft signature verification does not by itself constitute online revocation verification.

**End-to-end caveat:** New 11-call offline Sigcheck benchmarks on a subsequent run showed 170.111 ms median and then 217.586 ms median total time, despite a ~5.6–5.9 ms signer verification phase. The `running` component was ~153–205 ms and dominated variance. This differs substantially from the earlier 65.366 ms median. The machine/workload conditions were not controlled, so **do not claim the entire Sigcheck lookup got faster by the signer-phase percentage**. This observation supports measuring the child separately before deeper patching.

## Decision 3 — Ghidra structural function grouping

New script: `scripts/SigcheckCallGraphAudit.java`. Raw result: `docs/sigcheck-ghidra-callgraph.tsv`.

A fresh Ghidra 12.1.4 PE analysis detected 1,295 internal enumerated functions (the earlier separate headless analysis saw 1,499; differences reflect the analysis inventory/run, not independently confirmed changes to the executable). It detected **7 internal functions with direct references to WinHTTP functions** and **6 distinct immediate upstream caller functions** (counted by the script).

Two structurally important networking paths share parent `FUN_14000af20`:

- `FUN_14000e130` calls `WinHttpOpenRequest`, `WinHttpSendRequest`, `WinHttpReceiveResponse`, `WinHttpCloseHandle` and a shared WinHTTP proxy-handling helper; it also invokes `FUN_14000dbe0` (response reading).
- `FUN_14000e920` calls `WinHttpOpenRequest`, `WinHttpSendRequest`, `WinHttpReceiveResponse`, **`WinHttpWriteData`**, `CreateFileW` and `ReadFile`; likely a different data-transfer path from `14000e130`, although static imports alone cannot prove what is transmitted.
- `FUN_14000dbe0` calls `WinHttpQueryDataAvailable` and `WinHttpReadData` and has callers `14000e130` and `14000e920`.
- `FUN_14000e2b0` calls `WinHttpGetProxyForUrl` and `WinHttpSetOption`, also shared by both paths.
- `FUN_14000e080` calls `WinHttpOpen`/`WinHttpConnect`/`WinHttpCloseHandle` and is called by `FUN_14001cb60` upstream of CRT main.
- Another separate function `FUN_140013830` calls WinHTTP send/read APIs alongside `CreateFileW`/`WriteFile`, reached through `FUN_140013510` and `FUN_140014780`.

**Implication:** There are apparent distinct HTTP lifecycle, proxy configuration, request, response, and file-transfer components. No graph node has yet been proven to have a stable callable ABI, safe reentrant lifetime, or a documented relationship to a particular VirusTotal endpoint. Function addresses are **version-specific** and must not be blindly patched or exported in a shipping SDK. The script collects only function metadata and static edges, no strings, private request contents, tokens, or credentials.

## Decision 4 — profile-sensitive SHA-256 optimization (measured 28× in dev)

The first explicit online reputation test with the new pinned bridge returned **0/76** for the running Microsoft Windows Explorer process. In a debug/test build, the surrounding Rust process-image hash consumed a significant share of wall-clock time. An offline interleaved A/B test on `explorer.exe` (5,620,984 bytes, eight runs per mode) established:

| SHA-256 path | Unoptimized dev dependency | With `sha2` dependency optimized | Median ratio |
| --- | ---: | ---: | ---: |
| Windows target pinned, creation identity rechecked | 152.401 ms | **5.472 ms** | **27.9×** |
| Ordinary file hashing, creation identity rechecked | 144.974 ms | **4.976 ms** | **29.1×** |

The change is strictly `[profile.dev.package.sha2] opt-level = 3` in `src-tauri/Cargo.toml`. Rust release compilation already uses `opt-level = 3`, so these numbers **must not** be represented as a release-performance improvement. Recompiling the changed dependency profile required one cold build (~65 s), not a runtime cost.

The two modes produced identical SHA-256 values in each test iteration. There is no change to hash format, process identity rules, output privacy, or upstream credentials.

## Authorized live VirusTotal verification — successful

After two earlier Sigcheck Windows error-31 results, the same user-authorized workflow against Microsoft Windows Explorer succeeded **twice** with signed, unmodified Sigcheck 2.92 and genuine `VT detection: 0/76` output, bound to the independently computed executable SHA-256.

| Measurement | First successful call (unoptimized SHA-256) | Second successful call (optimized SHA-256) |
| --- | ---: | ---: |
| Sigcheck bridge verification/trust | 18.874 ms | 62.866 ms |
| Sigcheck CreateProcess | 2.148 ms | 4.683 ms |
| Sigcheck running/waiting | 880.568 ms | 1,368.285 ms |
| Bridge subtotal | 901.658 ms | 1,435.952 ms |
| End-to-end provider query | 1,077.78 ms | 1,449.68 ms |
| Target SHA-256 tracing | Not separately instrumented | 12.083 ms (path 0.134, pin open 0.066, hash/identity 11.883) |
| Returned verdict | 0/76, SHA-256 matched | 0/76, SHA-256 matched |

**Interpretation:** Startup was only 2–5 ms and does not justify an invasive persistent worker or binary patch on its own. The longer duration of the second successful call demonstrates large external/system-runtime variance; we **cannot** attribute all of Sigcheck's running time solely to network I/O without direct timing evidence. The optimized SHA-256 path demonstrably improves *local dev hashing* but does not guarantee improved total reputation latency. Two successes after two errors do not establish service reliability or explain Windows error 31.

Reproduction is opt-in and restricted to a known Windows system executable:

```powershell
$env:TASK_VT_LIVE='1'
$env:TASK_SIGCHECK_TRACE='1'
cargo test --lib integration_live_known_microsoft_explorer_only -- --ignored --nocapture
```

The command transmits a file hash through Sigcheck only when invoked deliberately. No executable content was uploaded, no Sigcheck credential was extracted or reused, and no remote queries were introduced into ordinary tests.

## Next practical gates

1. To diagnose intermittent Sigcheck provider Windows error 31, use observation-only diagnostics that record response stage, WinHTTP error codes and latency without capturing HTTP request bodies, headers, credentials or reusable authorization data. Avoid repeated uncontrolled VT queries.
2. We have now observed **two successful, user-authorized online lookups** returning a valid 0/76 report for a Microsoft Windows Explorer executable; see the validation section below. These support the bridge's functionality but do not establish sustained service reliability. Profile Sigcheck's active processing and remote latency before attempting an in-process SDK bridge.
3. For reliable performance claims, pair A/B trials on an idle machine, report sample count and distribution, include target-file sizes, and separate cold-start from warm-running results.
4. Maintain verified-Sigcheck compatibility behind the existing Task provider boundary; keep the native VirusTotal v3 transport for appropriately licensed user-provided credentials.

The work leaves the original Microsoft-signed Sigcheck executable unchanged.
