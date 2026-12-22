# Task — Windows desktop application ownership (2026-10-31)

## Purpose

Task already has an exact-identity, protected-PID, ancestry-aware process tree. **A process ancestry tree is not the same as Windows Task Manager's "Apps (N)" grouping**. The next correct step is to discover visible desktop windows and their actual native process owners before deciding which descendant processes belong to a user-facing application.

This is a *new, independently owned, on-demand read-only diagnostic*, not the yet-unverified final production grouping engine:

`src-tauri/examples/task-app-window-ownership.rs`

The file deliberately lives under Cargo's `examples/`, **not `src/bin/`**: the parallel release lane recently discovered that extra `src/bin` executables were accidentally bundled in its NSIS installer. Cargo metadata verified this executable's target kind as `example`. Default Tauri application builds do **not** include it as a default binary target. No existing Tauri config, packaging script, MCP API, production sampler, GUI, IFEO code, registry state, running Task process, or Windows settings were changed by this lane.

## Native discovery

1. Take a bulk NT process roster with `NativeScanner::snapshot()`.
2. Call Windows `EnumWindows` once. Consider only *top-level, visible, unowned, titled, nontool, DWM-uncloaked* HWNDs. Use `GetWindowTextLengthW` to check title presence without **ever reading, storing or logging window titles**, which may contain private text. Fail closed if DWM cloaking state cannot be queried. Bound the enumeration to 8,192 HWNDs.
3. Take a second bulk NT process roster. Before accepting the window, **revalidate the HWND's continuing existence, owning thread ID, PID, visibility, owner/tool state, nonempty title, and DWM cloaking state**. A vanished or changed window is counted as unstable and cannot become an anchor. Pin each stable candidate HWND owner to the **same 64-bit FILETIME creation timestamp** in both rosters. Open one ephemeral `PROCESS_QUERY_LIMITED_INFORMATION` handle per unique candidate owner and check `GetProcessTimes` creation FILETIME. PIDs that cannot be verified never qualify as anchors.
4. On the **same verified handle**, query optional Windows `GetPackageFamilyName` and `GetApplicationUserModelId`. Treat missing identity as missing; the process's AppUserModelID is not necessarily the window's property-store AppUserModelID. Bound UTF-16 output to 512 code units. See [GetPackageFamilyName](https://learn.microsoft.com/en-us/windows/win32/api/appmodel/nf-appmodel-getpackagefamilyname) and [GetApplicationUserModelId](https://learn.microsoft.com/en-us/windows/win32/api/appmodel/nf-appmodel-getapplicationusermodelid).
5. Create only a **candidate associated-process family**: for each native process, find its nearest identity-verified visible-window ancestor using the same-roster parent PID, parent birth no later than child's birth, and **matching Windows session ID**. Missing parent, recycled PID, different session or cycle cannot assign an unrelated process. Child-visible-window anchors create their own candidate family. Every process receives at most one such candidate assignment.

This algorithm is iterative O(P+W) expected time after two native snapshots (P = process count; W = visible HWND count) with O(P) memory. An array of generation-tagged ancestry visits and one reused stack avoid allocating a separate HashSet per process, and 20,000-process linear ancestry tests ensure no recursion/stack overflow. It never opens a per-PID handle on Task's production monitoring loop: on-demand owner handle checks are deliberately isolated to this CLI.

## Reproduction

From the Task repository:

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --example task-app-window-ownership
cargo check --manifest-path src-tauri/Cargo.toml --example task-app-window-ownership
cargo run --manifest-path src-tauri/Cargo.toml --example task-app-window-ownership -- --require-anchors
cargo run --manifest-path src-tauri/Cargo.toml --example task-app-window-ownership -- --require-anchors --include-members
node --test tests/app-window-ownership-validation.test.mjs
node scripts/validate-task-app-ownership.mjs artifacts/task-desktop-app-ownership-20261031.json
```

The optional `--require-anchors` flag returns nonzero if no exact-identity verified visible application owner exists; otherwise the executable reports a machine-readable JSON object containing observations and explicit limitations. Unknown arguments are refused. Ordinary invocation without the flag is a read-only exploratory query and can legitimately return an empty result. The `--include-members` flag explicitly enables process-to-owner candidate evidence, carrying both full-precision process and owner FILETIME identities. The default output does not include membership-level process data.

## Live Windows evidence

Observed on the actual Windows 11 23H2 machine (24 logical processors), from the existing Task checkout:

| Metric | Initial live scan | AppModel follow-up | Final DWM-validated run |
|---|---:|---:|---:|
| Windows examined | 962 | 962 | 962 |
| Qualifying top-level windows | 30 | 30 | 30 |
| Exact identity verified owner PIDs | 18 | 18 | 18 |
| Unverified candidate owners | 0 | 0 | 0 |
| Native process roster | 706 | 687 | 698 |
| Candidate associated processes | 269 | 252 | 264 |
| Owners with process-scoped package family | Not queried | 2 | 2 |
| Owners with process-scoped AppUserModelID | Not queried | 2 | 2 |
| DWM query failures in qualifying window pass | Not recorded | Not recorded | 0 |

The packaged application identities were Microsoft Windows Terminal and ChatGPT. Multiple independent desktop Chrome process owners were discovered and kept separate instead of blindly joining processes with equal executable names. Windows Task Manager itself was independently observed as a real visible application. This is **not** a machine-wide percentage of Task Manager groups proven correct.

Final single on-demand debug run measured **66.1 ms** total, including two native roster queries, HWND enumeration and exact process identity checks. An additional *eight independent read-only executions* (before the last DWM fail-closed reporting change) had **18 verified anchors in every run, zero invalid owner identities, median 113.55 ms and maximum 173.85 ms**. Other processes and load varied, so these numbers are not a production release p95 or a validated speedup. No new permanent worker is introduced.

## Validation

Native targeted suite: **7/7 passed**, covering:

- Nearest visible owner along exact-creation/ordered parentage
- Same-PID recycled parent refusal
- Cross-session parent refusal
- Missing parent and corrupt cycles
- Stable identity assignment under reversed input order
- Iterative 20,000-process deep ancestry without stack overflow
- Explicit membership export opt-in and invalid-argument refusal

The example compiles and runs with the Task crate and Windows-native API layer. `cargo metadata --no-deps` confirms target kind **example**, rather than another default production `bin`, to avoid regressing the separately owned installer payload gate.

### Cross-language qualification gate

The standalone `scripts/validate-task-app-ownership.mjs` provides a strict evidence validator, usable as a library or CLI. It verifies capture completeness; nonnegative, finite acquisition durations; window-owner accounting; **initial-to-reverified HWND reconciliation**; package/AUMID coverage; exact unsigned 64-bit FILETIME **decimal strings**; monotonically sorted owners and members; identity-pinned anchor references; uniqueness of each assigned process; per-anchor and global count reconciliation; and inclusion of each anchor in its own family. Missing membership is rejected by default. Its ten deterministic tests cover malformed and recycled identities, duplicate assignments, missing owners, invalid counters, HWND churn and opt-in behavior.

On the current Windows workstation, the latest native execution with `--require-anchors --include-members` was written to `artifacts/task-desktop-app-ownership-20261031.json` (45,335 UTF-8 bytes) and independently qualified with **passed:true**:

| Saved run | Result |
|---|---:|
| Verified anchor identities | 18 |
| Full candidate membership identities | 253 |
| Qualifying top-level windows | 30 |
| Initially qualifying HWNDs | 30 |
| Window identity/eligibility changes on revalidation | 0 |
| Windows with unverifiable DWM cloak state | 0 |
| Missing or recycled anchors referenced by candidate members | 0 |
| Duplicate candidate assignments | 0 |
| On-demand read-only observation duration | 51.28 ms |

These numbers are a single live snapshot and are **not** proven Task Manager application groups. No executable paths, document titles, or application window titles are saved.

### Final independent regression and preservation check

- Cargo example tests: **7 passed, 0 failed**; example `cargo check`: passed.
- Evidence validator tests: **10 passed, 0 failed**.
- Full frontend suite: **381 total, 379 passed, 0 failed, 2 intentionally skipped**.
- Existing Rust library suite: **181 passed, 0 failed, 32 ignored**.
- `pnpm exec tsc --noEmit`: passed.
- Actual native `--include-members` artifact: validator `passed:true`, no unverified/unstable qualifying windows; no duplicate, orphaned or recycled member anchor.
- `cargo metadata`: diagnostic classified as an **example**, not a default `bin`. Separate IFEO branch remained `task-ifeo-isolated`, canonical checkout remained `main`, and Task remained running.
- No staging, Git commit, system registry modification, installer build, process action, or production GUI/monitor/agent change was performed.

## Strict limitations and next production integration

**Subsequent completed qualification:** `docs/task-hwnd-appmodel-parity-2026-10-31.md` supersedes this document's older 18-owner/253-process observation with actual HWND AppUserModelID property-store readings, session-qualified cross-process explicit ID groups, three-state property outcomes, a 17-test independent evidence validator, and updated live Windows measurements. The process counts in this historical report were transient observations, not current global application-group counts.

- An HWND-verified application owner is a *strong starting anchor*, but a candidate descendant association is **not** Task Manager's exact Apps/Background-process membership. Windows may use shell/UWP package identity, application grouping information, and out-of-process hosting beyond parent-PID relationships.
- The process-scoped AUMID is not proof of a corresponding window's property-store AUMID. Native application frames and protected/untitled/owned/tool windows can be conservatively missed.
- Moving this into Task's Processes UI needs a source-owned, low-cadence **on-demand service with explicit freshness, serialized epoch/identity rejection**, optional AppUserModelID/property-store verification, and a separate grouping mode. It should never be presented as exact Task Manager app groups until independently certified.
- Source-of-truth policy: keep normal PID ancestry and its subtree totals separate from app-group sums. No double-counting; no CPU/memory aggregate may be labeled complete if a member measurement is missing.
- Verify actual Task Manager grouping on stable app exemplars and UWP/packaged windows by capture or UIA. No such screenshot/UIA comparison is claimed in this lane.
- Current NSIS installer remains **RED** under the other lane's extra-executable allowlist gate, independent of this example. Do not distribute it as consumer ready or change the other owner's packaging sources without coordination.
