# Sigcheck interoperability bridge — Task prototype (2026-10-11)

## Objective

Investigate whether exposing reusable, measurable functionality around Microsoft Sysinternals Sigcheck can lower Task's per-lookup overhead without relying on undocumented internal offsets, mutable unsigned patches, or another party's VirusTotal credentials. This is a **working Rust wrapper**, not a patched Sigcheck EXE or a private Sigcheck API/SDK.

The starting point is [the previous signed-binary Ghidra/import investigation](sigcheck-ghidra-native-research-2026-10-11.md). That work established Sigcheck 2.92's WINHTTP, CRYPT32 and file-IO imports, but **did not** map a stable internal ABI or identify a transferable VT authorization mechanism. This bridge makes no such assumptions.

## Architecture and integration

- `src-tauri/src/sigcheck_bridge.rs`: Windows-only, reusable subprocess boundary. Invokes official CLI switches via `Command::new`, **never** `cmd.exe` or PowerShell. The production mode is `-nobanner -accepteula -vt -v -h <file>`; the `-h` output is checked against Task's independently pinned SHA-256 before attributing a score. Tests additionally support offline `-h` mode; the production surface intentionally cannot submit files.
- `src-tauri/src/sigcheck_provider.rs`: Native process identity, content-addressed SHA-256 cache, install-with-consent, and output parsing remain at the service layer. The provider now delegates launching, bounded pipe readers, OS waiting and structured timings to the bridge.
- Trust callback executes **after opening** a file handle denying new write/delete sharing and **before** CreateProcess; verifies native Authenticode and the matching Microsoft signer **for every launch**. A repeated full-file SHA-256 trust cache was removed after benchmarks showed the native verifier is faster. The signed image handle stays open until CreateProcess succeeds.
- Stdout/stderr drain on separate threads while Sigcheck executes. Each output stream has a 128 KiB allocation bound. Child wait is capped at 20 seconds, with kill/reap on timeout or wait error; joins both output readers.
- Replaced `try_wait() + sleep(40 ms)` with `WaitForSingleObject` on the child process handle; eliminates the extra scheduler quantization after completion.
- Timing phases: trust (includes pinned handle open and verification), spawn (command construction and CreateProcess), running (spawn completion to process termination), collect (pipe join and result handling), total. Set `TASK_SIGCHECK_TRACE=1` to print timing values, child CPU/aggregate I/O counters, and stderr byte count for **explicit** VirusTotal requests. No file paths, hashes, API keys, or raw vendor output are printed.
- Production retains exact-creation-time process verification, SHA-256-keyed **reputation** cache (separate from the removed trust cache), explicit user click/consent, and unknown-versus-error distinction. The previously observed Sigcheck VT error 31 is still treated as a provider failure when it occurs; later lookups have also succeeded. For Sigcheck lookups specifically, Task now pins the **target executable** before hashing and holds it through Sigcheck inspection, preventing ordinary newly acquired write/delete access or replacement during that interval (not privileged modifications or previously writable mappings).

## Reproducible measurements (Windows 11, Sigcheck 2.92)

All test invocations use the installed **unmodified, Microsoft-signed** Sigcheck 2.92 against Windows `%WINDIR%\System32\notepad.exe`, **offline** with `-h`. These benchmarks make **zero VirusTotal network requests** and do not upload executables.

Command from `task/src-tauri`:

```powershell
cargo test --lib benchmark_unmodified_sigcheck_offline_bridge -- --ignored --nocapture
cargo test --lib benchmark_kernel_wait_vs_original_polling -- --ignored --nocapture
```

### Phase measurement — 11 runs

| Phase | Median |
| --- | ---: |
| Trust verification (cached full SHA-256) | 12.958 ms |
| Command construction + CreateProcess | 2.157 ms |
| Child execution / Windows wait | 51.744 ms |
| Full wrapper call | **65.366 ms** |
| Highest observed elapsed time (11 samples) | **403.805 ms** |

Note: with 11 samples, the last-row value is the maximum observed duration, not a statistically stable percentile. The benchmark labels it `TOTAL_MAX_MS`.

### Alternating A/B comparison — 9 executions per wait strategy

| Approach | Median full wrapper time | Slowest observed |
| --- | ---: | ---: |
| `WaitForSingleObject` native kernel wait | **55.156 ms** | 97.774 ms |
| Original `try_wait + sleep(40 ms)` loop | **93.665 ms** | 96.138 ms |

Difference in observed medians: **38.509 ms (41.1% reduction)**; ratio **1.70×** (polling time / kernel-wait time). This is one small, *offline* sample with interleaved modes. It does not establish a universal startup speedup or imply any improvement to the remote VirusTotal service. OS scheduling, caches and antivirus can shift these measurements materially.

The test-only 40 ms polling path is retained solely for repeatable A/B study. Release builds always use the kernel wait.

## What the bridge does **not** establish

- No exposed Sigcheck internal function pointers, stable ABI, DLL export, injected module, or binary patch.
- No persistent Sigcheck session: Sigcheck is a CLI executable with no supported long-lived request protocol. A permanent worker requires evidence of a safe, supported mechanism, not a speculative patch.
- Initial authorized VirusTotal attempts returned Windows error 31. **Subsequent continuation testing produced two successful 0/76 Explorer reports** using the same signed Sigcheck 2.92. Intermittent failure remains unexplained. See [continuation](sigcheck-interoperability-continuation-2026-10-11.md).
- No extraction or reuse of Microsoft's or VirusTotal's third-party service credentials.
- No production support for offline hashing via Sigcheck: Task already hashes process images natively in Rust. The `-h` test mode exists only to isolate subprocess overhead.

## Next decision gate

Before investing in Ghidra-discovered function trampolines or runtime hooks, measure a **working authorized** VT lookup to determine whether network latency dominates launch overhead. If the network is dominant, further optimizing startup cannot meaningfully improve end-to-end cold lookup time. If local overhead is material, investigate isolated WinHTTP function-level timing, first with observation-only instrumentation against the unmodified binary, and consider an SDK bridge only after verifying a stable function ABI, initialization model, lifetime ownership and publisher update strategy.

For Task's independently implemented native API v3 route, the user supplies their own authorized VirusTotal credential and Task bypasses Sigcheck entirely.
