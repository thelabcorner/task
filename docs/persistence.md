# Task workspace persistence

Task restores **user intent** rather than a snapshot of live operating-system state.

## Durable preferences

The application persists navigation (the active primary tab), light/dark appearance, process-list density, visible column arrangement and sorting, query, tree mode, reordering strategy, sampling interval, inspector state/size/subtab, and activity drawer state and event-type filter.

Secondary workspaces retain:
- Performance: selected CPU/memory/disk/network/GPU resource, logical-versus-overall CPU display, chart time span, grid.
- Ports: category and search.
- Hardware: sensor category and search.
- Devices: disk/network/GPU category, search and physical-disk sorting.
- Startup apps and Services: independent searches/reverse order; Services also retains its status filter.

Unit selection (`task.units.v1`), process column widths (`task.columns`), and activity drawer height (`task.drawerHeight`) continue to use their existing validated storage implementations. Tauri's native window-state plugin retains the window's restored physical position, size and maximized state independently of browser preferences.

## Storage contract and migration

Browser workspace preferences use `localStorage["task.workspace.v1"]`, a versioned envelope of the form:

```json
{"version":1,"preferences":{"view":"processes","theme":"dark"}}
```

All fields are whitelisted, length-bounded or enum-validated on read; absent or invalid fields are replaced with conservative defaults. Legacy preferences (`task.theme`, `task.visibleColumns`, `task.interval`, `task.dense`, `task.tree`, `task.reorder`, `task.inspector`, `task.inspectorWidth`, `task.drawer`, `task.perf.resource`, `task.perf.cpu.layout`, `task.perf.span`) migrate when no versioned state exists, without clearing the original keys.

Discrete choices write synchronously, while text-search changes are coalesced for 180 ms. Pending updates flush on `pagehide`, `beforeunload` and the Tauri close-request hook. A forced kill in the middle of that 180 ms typing window may lose only the most recent query keystrokes. An unavailable or denied browser storage API degrades to an in-memory session without preventing startup.

## Deliberately transient

Task **does not** persist process IDs, selected process identity, PID-dependent expanded tree nodes, termination confirmations, process launch form inputs, live sampler data, historical chart measurements, activity events, temporary dialogs, credential inputs, VirusTotal lookups, or paused/frozen graph snapshots. Those cannot safely represent current system state after a restart and must be freshly sampled.

## Verification

- `pnpm build`: TypeScript and production frontend build.
- `cargo check --manifest-path src-tauri/Cargo.toml -q`: native Rust and window-state plugin compilation.
- `node --test tests/workspace-persistence.test.mjs`: migration, rehydration, invalid data, storage-denial, schema safety.
- `pnpm test:persistence:ui`: isolated Chrome preview with actual reloads across navigation, device subtab and search, appearance and process query.

The browser reload check covers frontend persistence, **not** native Windows WebView2 shutdown/restart. The native window restore still requires a physical Tauri executable close/reopen check on Windows, ideally after changing monitors or display scaling.
