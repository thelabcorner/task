# Task — unified Processes parity correction

**Date:** October 31, 2026 (America/Chicago)
**Canonical checkout:** `C:\Users\slooshied\WebstormProjects\task`
**Product decision:** Task must **not** contain a separate Details tab/page. Its single rich Processes workspace owns both compact and advanced process diagnostics. Do not reintroduce an alternate process table to imitate Microsoft's navigation taxonomy.

## 1. Source-led investigation

Microsoft's Task Manager separates Processes and Details, but those are alternative presentations of the same process domain: application/group-oriented versus flat PID-oriented. Task intentionally takes the stronger model of Process Explorer: one process table with advanced configurable columns and a selection-driven inspector. This does not waive parity of individual fields or actions.
Task's original Processes already offered 28 named columns, tree-aware selection, precise creation identity, single/multi/bulk and guarded native actions, drag-resizable and keyboard-reorderable columns, query language, per-process inspect tabs for Overview, Threads, DLLs, Ports, Image and VirusTotal. The separate Details route from the previous continuation merely duplicated most of those features, lost valuable context, created duplicate preferences/sort behavior and complicated navigation.

Microsoft documentation: https://learn.microsoft.com/en-us/troubleshoot/windows-server/support-tools/support-tools-task-manager
Process Explorer's integrated process list and inspector: https://learn.microsoft.com/en-us/sysinternals/downloads/process-explorer

## 2. Actual removal and migration

- Removed the alternate `details` view from src/app.tsx route union, sidebar, toolbar title, lazy Details module, command dispatcher, command registry and workspace context menu.
- Removed its dedicated workspace-specific query/sort/visible-columns settings and support module dependency from src/lib/workspace-preferences.ts.
- Deleted only previously authored redundant files: src/lib/details-model.ts, src/components/details-workspace.tsx, src/details-workspace.css, tests/details-model.test.mjs, scripts/ui-details.mjs, scripts/ui-details-highload.mjs and the temporary browser screenshot artifact.
- Restored original assertion that there is **no** Details route; added strict no-regression test across app, command registry and menus.
- Existing persisted `view: "details"` now sanitizes to `processes`; unit test proves the user's original process search and configured columns remain intact, and obsolete Details state is not resurrected.
- Did not remove native recorder, monitoring, compact graph hydration, performance WDDM fixes, always-on-top preference, existing actual process inspector or Windows Task Manager reference diagnostics.

## 3. Added advanced metrics inside ONE Processes table

- Added optional `PROCESS_COLUMN_PRESETS.advanced` and a direct action `Show advanced process columns` within the existing header/toolbar Processes Columns menu. A companion action resets to four essential columns. No new sampler, route or inspector. Existing tree/selection, sorting, column resizing, horizontal scroll, window targeting, query syntax and per-process actions all apply.
- Default remains `name`, `pid`, `cpu`, `memory`; advanced layout exposes **19** columns: name, PID, parent PID, CPU Time %, CPU cycles %, accumulated CPU time, private memory, total working set, thread count, handle count, base priority, Windows session ID, executable path, creation/start time, I/O read and write rates, virtual memory, page faults and peak working set.
- Other already-available optional columns remain individually discoverable in categorized submenu groups, including total I/O, subtree totals, cumulative I/O bytes, memory percentage, uptime, peak virtual memory, and opt-in VirusTotal.
- Unknown counters display unavailable rather than fabricated zero. Windows Session ID is not a username. Process I/O is not identical to physical disk or network throughput. Subtree CPU/memory is not Windows Task Manager app grouping. Per-process CPU Time and CPU cycles are distinct metrics with separate provenance.

## 4. Genuine new feature: cumulative process CPU execution time

One field missing from original Processes was **CPU time accumulated over the process lifetime** (Task Manager's HH:MM:SS cumulative CPU Time). The native Windows NT process scanner already measures total user+kernel 100-ns process time without per-row OpenProcess calls. The current Rust Monitor now writes `cpu_time_ms = entry.cpu_time_100ns / 10_000` into each immutable ProcessRow. The fallback uses the existing `sysinfo::Process.accumulated_cpu_time()`, whose published API contract is CPU-milliseconds, not wall uptime. No additional OS polling.

TypeScript ProcessRow gains optional cpuTimeMs. The single process column system gains sortable `CPU time (total)` and a duration formatter that does **not** wrap past 24 hours; cumulative CPU can exceed elapsed process uptime on multicore workloads. Missing measurements sort last in both ascending and descending directions, distinguishing unknown from measured zero.

Native IPC sparse delta extended in a backward-compatible **schema v3**, appending `cpuTimeMs` at bit 17 while preserving the previous 17 field indices. TypeScript decoder supports legacy full 18-slot packets, v2 sparse 17-bit packets and v3 sparse 18-bit packets, rejects invalid/unrecognized masks and generation gaps. The full snapshot structural-sharing equality includes new cpuTimeMs, preventing stale React row data.

Files: src-tauri/src/monitor.rs, src-tauri/src/process_delta.rs, src-tauri/src/monitor_history.rs (only test fixtures), src-tauri/src/agent_api.rs (only test fixture); src/lib/processes.ts, process-columns.ts, process-delta.ts, snapshot-index.ts, process-cpu-time.ts; src/components/process-table.tsx, process-column-picker.tsx; relevant tests.

## 5. Evidence and checks (no separate UI collector)

- Full Rust library: **184 passed, 0 failed, 32 ignored**.
- Full frontend: **461 passed, 0 failed, 3 intentionally skipped**, TypeScript typecheck passed.
- Existing Processes headless Playwright acceptance passed including opening the advanced column preset, verifying 19 columns (with newly measured CPU time), reverting to essentials, horizontal scrolling, resize/reorder and selection.
- Workspace persistence headless browser acceptance passed, including surviving reload, custom column/search/appearance preferences and migration of old Details route.
- Separate native-style history fixture still shows 54 measured historical Performance samples on first visit and uses only compact history IPC (no forensic frames).
- Dedicated advanced Processes stress test `scripts/ui-processes-advanced-highload.mjs` passed on 20,000 synthetic process rows: **19 columns, only 31 initially rendered DOM rows, 37 after scrolling, ~4471ms first-ready inclusive of preview boot + layout switching, 0 browser exceptions**. This is one developer-host fixture, not release startup latency or a p99 SLA.
- New cumulative CPU time tests cover zero, 24h overflow, unavailable values, sorting, v3 delta change/zero/null, rejection of v3 fields in a v2 packet and bad schema masks; native producer test verifies precise bit-17 serialization.

## 6. Concurrency boundaries and remaining gaps

Preserved separate application-group coassignment and real Microsoft Task Manager UIA comparison lane; no changes to its native HWND AppUserModelID examples, captured evidence or algorithm. Likewise no IFEO registry changes, installer/signing actions, agent permission mutations or termination of existing Task/Taskmgr processes. No commit, stage, git reset or clean on the canonical unborn main checkout.

**November 1 continuation:** Exact-identity-verified Windows token User SID, optional account name, and UAC elevation can now be inspected on demand inside the existing Processes > Overview inspector. No bulk token sampler or separate Details page was added. The preexisting Image inspector already provides command line and file VERSIONINFO. Security and executable inspection now use the full native FILETIME identity, protecting against same-second PID reuse. See [process security parity continuation](task-process-security-parity-2026-11-01.md).

**November 1 scheduling continuation:** Process-specific native EcoQoS read/compare-and-set and single-processor-group CPU affinity read/compare-and-set now live inside the same Processes > Overview inspector, under explicit user review and confirmation. No background sampler, new workspace, or agent permission expansion. Multi-group affinity correctly refuses unsafe legacy mutations. See [process scheduling parity](task-process-scheduling-parity-2026-11-01.md).

**Further work still belongs inside Processes/its inspector**, not another Details destination: optionally cached per-process username columns (bounded token lookups), per-process WDDM GPU engine/VRAM, full multi-group CPU Sets affinity, Taskmgr-specific composite Efficiency Mode actions, wait chain, dump actions, app-aware graceful close and a rigorously validated app-group model. Each field/action requires native provenance, identity safeguards and actual Windows comparison; heavy inspections remain on demand.

Full release verification still requires a newly built and started native WebView2 executable, actual Microsoft Task Manager matched-OS counter comparisons, permission-bounded process action acceptance and installer/IFEO reversible recovery. Source tests and browser preview are not a release certificate.

**Permanent rule:** No stand-alone Details view, no second process roster, no duplicate sampling engine. Make the one Processes experience progressively more powerful and verifiably correct.
