# Task — HWND AppUserModelID parity qualification (October 31, 2026)

## Scope / non-overlap

This is the **independent application-identity evidence lane**, extending `docs/task-desktop-app-ownership-2026-10-31.md`. The project is the canonical `C:\Users\slooshied\WebstormProjects\task` checkout. The change does **not** touch the native production sampler, frontend, Tauri GUI, MCP agent bridge, Windows Task Manager IFEO interception, or the NSIS installer lane. The new native module lives under `src-tauri/examples/app_ownership/window_identity.rs`, **not** a default production binary target.

## Why window identities are required

A process ancestry tree is **not** a Windows Task Manager application grouping contract. Windows may attach `System.AppUserModel.ID` (PKEY_AppUserModel_ID) directly to an HWND, overriding the process AppUserModelID for taskbar/application presentation. One PID can own multiple distinct AppUserModelIDs, and one ID can be shared by multiple PIDs. Those situations make grouping solely by PID or executable name incorrect.

Windows references:
- https://learn.microsoft.com/en-us/windows/win32/properties/props-system-appusermodel-id
- https://learn.microsoft.com/en-us/windows/win32/shell/appids
- https://learn.microsoft.com/en-us/windows/win32/api/shellapi/nf-shellapi-shgetpropertystoreforwindow

## Actual implementation

The standalone diagnostic now initializes a local COM STA, calls `SHGetPropertyStoreForWindow` and `IPropertyStore::GetValue` to read **only** PKEY_AppUserModel_ID, validates its PROPVARIANT/UTF-16 contents, and releases each COM object/allocated value. It never reads window title text or writes any Shell property. The process owner remains anchored to the same 64-bit Windows FILETIME birth identity across two native rosters and Win32 GetProcessTimes, and each HWND is rechecked for PID, owning thread, visibility, cloaking and eligibility **after** the property-store query.

Every stable HWND has one explicit outcome: `windowsWithExplicitAppModelId`, `windowsWithoutExplicitAppModelId` (confirmed missing/empty), or `windowPropertyStoreFailures` (query unavailable, not falsely called absent). The ID query can be disabled through `--skip-window-appids` to obtain a matched on-demand acquisition baseline. With disabled querying, unknown results are reported as failures/unavailable, never absence.

The output preserves *both* per-owner `windowExplicitAppModelGroups` and cross-owner `explicitWindowIdentityGroups`. Group owners are sorted, include exact PID + decimal FILETIME identity and window counts, and distinguish multiple IDs on one PID. The diagnostic expressly **does not** add full per-process CPU/memory metrics into multiple AppUserModelID groups, so there is no double-counted process resource value.

**Session isolation:** cross-owner groups are keyed by (explicit AppUserModelID, Windows logon session ID), never by AppUserModelID alone. The validator checks exact session-qualified owning PID and birth identity. This prevents merging user-session windows solely because they share an AppUserModelID.

The independent `scripts/validate-task-app-ownership.mjs` checks global and per-PID windows, verification status, three-way property outcomes, full-precision process/owner identity, unique process assignment, cross-owner grouped-ID reconciliation, ordering, and missing evidence. Unit tests include one PID with two IDs and a shared ID across multiple PIDs. Malformed or recycled anchor tokens fail closed.

## Live workstation evidence

The current artifact `artifacts/task-desktop-app-ownership-20261031.json` was generated on the actual Windows 11 workstation and independently qualified with `passed:true`. The final snapshot had:

| Observed fact | Result |
|---|---:|
| Native process roster | 706 |
| Eligible visible windows | 30 |
| Exact birth-verified window-owning PIDs | 18 |
| Candidate ancestry-associated processes | 266 |
| Windows with explicit AppUserModelID | 4 |
| Confirmed absent window AppUserModelID | 26 |
| Property-store query failures | 0 |
| Distinct explicit window identity groups | **3** |
| Window owners with multiple explicit IDs | **1** |
| Single debug-mode diagnostic observation | 90.00 ms |

The three actual Shell IDs were `Chrome`, `Chrome.DevToolsApp`, and `Chrome.openwrtchromeprofile.Default`. One Chrome process owned both `Chrome` and `Chrome.DevToolsApp` windows; the profile ID was observed on another Chrome process. These are actual Windows property-store results, **not** guessed mappings from executable names.

All values are *one desktop snapshot*, not global Windows Task Manager correctness rates.

The saved native artifact was regenerated after session isolation was introduced. All three observed explicit IDs were confined to Windows session 1. The independently qualified snapshot still had **zero property-query failures**, 30 eligible windows and one PID with multiple distinct window IDs.

## Opt-in cost experiment

`artifacts/task-app-window-aumid-ab-20261031.json` records eight alternating-order A/B cycles, each performing one queried and one skipped-HWND-ID diagnostic:

| Read-only mode | Samples | Median total duration | Observed min–max |
|---|---:|---:|---:|
| Skip window App IDs | 8 | 67.65 ms | 54.47–115.02 ms |
| Query window App IDs | 8 | 71.97 ms | 58.62–97.22 ms |

The within-cycle median queried-minus-skipped time was **+1.97 ms**. Every queried run found a multi-ID owner with zero property-store failures. This is debug-mode, uncontrolled-host, exploratory timing; it does **not** establish release p95 or a stable overhead improvement.

## Reproduction

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --example task-app-window-ownership
cargo check --manifest-path src-tauri/Cargo.toml --example task-app-window-ownership
cargo run --manifest-path src-tauri/Cargo.toml --example task-app-window-ownership -- --require-anchors --include-members
cargo run --manifest-path src-tauri/Cargo.toml --example task-app-window-ownership -- --require-anchors --include-members --skip-window-appids
node --test tests/app-window-ownership-validation.test.mjs
node scripts/validate-task-app-ownership.mjs artifacts/task-desktop-app-ownership-20261031.json
```

## Remaining acceptance work

Do **not** label these candidates as certified Microsoft Task Manager `Apps (N)` groups: Windows Task Manager may apply other package/frame/hosting rules. Further work needs direct Task Manager GUI or UIA comparisons, UWP/Desktop Bridge coverage, and explicit low-cadence native service integration owned by the existing GUI lane. Retain one canonical PID metric and avoid additive per-AppUserModelID CPU or memory figures when a single PID belongs to multiple IDs. Also, this diagnostic provides no authorization for IFEO activation or release distribution; those are separately owned and still gated.

## Final regression gate

- Existing native Rust library: **181 passed**, zero failures, 32 ignored.
- Diagnostic Rust example: **11 passed**, zero failures.
- Entire frontend: **386 passed**, zero failures, two skips (388 total).
- Independent window-evidence validator: **17 passing tests**.
- TypeScript and standalone example `cargo check`: both passed.
- Saved native Windows evidence: independent validator **passed:true**, zero errors; strict HWND, PID, session, group and window-property reconciliation.
- No changes to production native sampler, GUI, MCP bridge, IFEO ownership, registry state or installer; no Git staging/commit.
