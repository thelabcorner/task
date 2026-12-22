# Task — independent WebView2 memory-retention qualification (2026-10-31)

## Ownership and boundaries

Canonical checkout: `C:\Users\slooshied\WebstormProjects\task`, working branch `main` (no HEAD commit; most source remains untracked). Other concurrent lanes own native MCP/Agent API, IFEO recovery and integration, and product UI/sampling changes. **This lane does not edit those files**, change registry state, alter windows, relaunch Task, terminate processes, attach a debugger, or install anything.

New engineering-only files:
- `scripts/audit-task-webview2-retention.ps1` — exact-birth Win32 Task-family read-only process and memory sampling; WebView2 subprocess metadata discovery outside the hot sampling interval; periodic observation with absolute cadence; failed/restarted run evidence is not marked complete.
- `scripts/analyze-task-webview2-retention.mjs` — deterministic pure-JS summarization of private-commit memory, unchanged process identities, process churn, per-role medians and Theil–Sen slopes.
- `tests/webview2-memory-retention.test.mjs` — Windows process-role checks, exact identity/53-bit precision, churn, invalid counters, missing roots, role coverage, incomplete-acquisition rejection.
- `artifacts/task-webview2-retention-20261031-pid106228.json` and `artifacts/task-webview2-retention-analysis-20261031-pid106228.json`: full 24-observation source and analyzed evidence.
- `artifacts/task-webview2-retention-20261031-verification.json` and `artifacts/task-webview2-retention-analysis-20261031-verification.json`: full 12-observation source and analyzed evidence.

The app's existing `task-footprint-native.cs` stays untouched. Microsoft's WebView2 multi-process model means renderer, GPU, browser, utilities and crashpad matter in addition to the native Tauri host. `PROCESS_MEMORY_COUNTERS_EX.PrivateUsage` is committed private memory; it is **not** equivalent to unique resident memory, not a full shared-page deduplicated working set, and not by itself proof of a leak.

## Critical accuracy fix discovered during integration

CIM `Win32_Process.CreationDate` rounded some process creation times to microsecond resolution: in the live case, differences from native FILETIME ranged from 0 to -8 ticks (one tick is 100 ns). Naively keying roles with CIM's FILETIME produced 5 unknown WebView2 classifications out of 6 despite command lines being available.

The role classifier now checks CIM time against `Get-Process.StartTime` at the **observed** microsecond quantization bound and keys the role using the **exact native FILETIME**, not CIM's rounded time. It never serializes 64-bit FILETIME as a JSON number: decimal strings preserve sub-microsecond PID-reuse identity correctly in JavaScript.

Raw command lines are used solely to classify a role (`renderer`, `gpu`, `browser`, `utility`, `crashpad`) and are never stored in measurement artifacts. Role discovery is done before/after sampling so slow CIM enumeration never contaminates per-sample collection time.

All role metadata remains conservative: missing/inaccessible/identity-conflicted process information is `unknown-webview2`, not guessed. Rejected native observations, interrupted acquisition, absent Task roots, duplicate identities, malformed totals and nonmonotonic timestamps fail validation or warn explicitly.

## Live measurements, October 31 Central

| Session | Root PID | Valid points | Duration | Collection p50 | Family private start/end phase medians | Interpretation |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Initial role investigation | 89888 | 16 | 11.24 s | 27.55 ms | 427.91 -> 434.32 MiB (+6.41 MiB) | Fixed missing role metadata; too short to infer retention |
| Role-corrected window | 106228 | 24 | 22.99 s | 29.04 ms | 372.24 -> 348.13 MiB (-24.11 MiB) | Seven identities stable; zero rejected; renderer released about 20.79 MiB |
| Longer attempted window | changed again | incomplete | interrupted | n/a | n/a | Correctly terminated on `ROOT_IDENTITY_LOST`; another lane restarted Task |
| Post-restart verification | 89916 | 12 | 8.25 s | 28.07 ms | 355.78 -> 371.76 MiB (+15.98 MiB) | Native host flat; renderer +13.04 MiB; Task uptime only 66 seconds — startup-sensitive |

The first 16-point window's role coverage was incomplete until native-versus-CIM FILETIME quantization was corrected. The role-corrected 24-point window showed these final-phase median private commitments: GPU 125.42 MiB, renderer 116.22 MiB, browser 42.08 MiB, Task host 37.18 MiB, utilities 24.30 MiB and crashpad 3.04 MiB. All seven process roles were classified and all seven identities remained stable.

The verification window's renderer emitted an *investigation signal* (13.04 MiB and 10.19% in a brief startup-sensitive window), **not** a confirmed leak. The alternating rising/falling results across restarts demonstrate why a single short window is an unsuitable release criterion. Never extrapolate minute-scale slopes from these samples to hourly leak rates.

The unrelated 48-sample attempt failed after Task's root exited. The sampler now preserves partial evidence with `completed=false` on such failures and exits nonzero; the analyzer rejects incomplete runs. This hardening was added after the observed interruption.

## Verification

- Windows-native PowerShell deterministic role-classification and CIM birth quantization checks: passed.
- Full frontend regression: **361/361 passed**, 0 failed (October 31, after implementation).
- TypeScript `tsc --noEmit`: passed.
- Live read-only Windows Task descendants: seven identities; no rejected samples in the two completed role-corrected runs.
- No real WebView2 user interactions, Rust build, product source changes, installer, IFEO interception, process control or native MCP mutation were performed in this lane.

## Reproduction

Run in the Task checkout, once Task is stable and preferably with a warmed release build:

```powershell
node --test tests/webview2-memory-retention.test.mjs
powershell -NoProfile -NonInteractive -File scripts/audit-task-webview2-retention.ps1 -SelfTest
powershell -NoProfile -NonInteractive -File scripts/audit-task-webview2-retention.ps1 -Samples 180 -IntervalMs 2000 -OutputPath artifacts/task-retention-release-visible.json
node scripts/analyze-task-webview2-retention.mjs artifacts/task-retention-release-visible.json artifacts/task-retention-release-visible-summary.json
```

For minimized testing, manually establish the same known state and do not compare a minimized Task window with foreground Task Manager. The sampler records minimized state at start only, does not change it, and does not imply a stable workload throughout. For a controlled release memory gate: warm at least two minutes, then independently sample 3 runs per condition (idle visible, idle minimized, controlled active navigation) against one pinned release build and OS/WebView2 runtime. Record initial/end medians, peaks, process churn and full raw traces; repeat if the root restarts. Longer saturation tests are needed to distinguish cache warmup, GC behavior and true unbounded retention.

## Remaining production release gates

1. Real release-build, repeatable workload-controlled native CPU and memory comparison with Windows Task Manager; account for the observer overhead, startup conditions, minimized state and sample duration.
2. Real WebView2 GUI/accessibility acceptance, visual comparison and responsiveness; browser synthetic UI tests alone do not certify the native window.
3. Verified CPU time vs Processor Utility semantics and cross-process/grouping parity.
4. Native agent mutation, per-client pairing, grants, approval, revocation, idempotency and receipts — **other lane**.
5. Reversible, VM-validated IFEO replacement, recovery controller and installer ownership — **other lane**.
6. Release packaging, Windows signing/upgrade/uninstall behavior, safe rollback and stable source baseline.

This document records one **implemented and measured independent instrumentation milestone**, not completion of the native Task Manager replacement.
