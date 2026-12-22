# Task · Process Explorer / native icon desktop campaign

**Date:** October 10, 2026  
**Checkout:** `C:\Users\slooshied\WebstormProjects\task`  
**Status:** Implemented and tested at Rust-library, TypeScript, and browser-interaction levels. The installed/running native executable has **not** been replaced because Windows denied overwriting an in-use `target\debug\task.exe`.

## Design mandate

Task is a dense **Windows Task Manager × Sysinternals Process Explorer × JetBrains/macOS/Adobe** workstation, **not a dashboard**. Default posture: zinc, Inter Variable, flat tool windows and compact geometry, real executable icons, strong table/inspection functionality, restrained accents, stable resource metrics, keyboard-first commands, sensible dark/light parity. Richness means information and functionality per pixel, not cards, gradients, inflated padding, or invented logos.

## Implemented

### Genuine Windows application icons

- `src-tauri/src/process_icons.rs`: Win32 `SHGetFileInfoW` → owned `HICON` → GDI top-down 32×32 BGRA `DIB` → straight-alpha RGBA → PNG → data URI. Legacy alpha/AND-mask fallback; destroy all acquired Win32/GDI resources.
- `get_process_icons`: accepts at most 48 executable paths; rejects UNC, device, relative, non-EXE, malformed, and remote-drive paths; runs off the sampler thread with one extraction permit; 512-entry bounded native LRU/negative cache. Inaccessible or absent icons return null. Does **not** invent logos.
- `src/lib/process-icons.ts`: virtualized row-demand API, at most 32 paths/request, 384 queued pending paths, one in-flight request, 768-entry bounded frontend cache. A native icon can appear when its row scrolls into view. This deliberately avoids shell enumeration over all processes.
- `src/components/process-icon.tsx`: actual icons in rows, selected inspector and context menu. Neutral file fallback in protected cases and in browser-only preview.
- `src-tauri/tauri.conf.json`: critically, `img-src` includes `data:` so Tauri CSP does not silently block backend-returned PNGs. No widening of scripts to `unsafe-eval`.
- Icon raster extraction was proven with a real installed Windows `explorer.exe` during Rust tests.

### Process Explorer-style hierarchy

- Tree mode enabled by default on first run, with persistent user preference overriding defaults.
- Visible rows show proper native icon space, expandable hierarchy, tree guide rails and direct-child counts.
- `TreeGuide` linked ancestry nodes prevent copying a depth-sized boolean array per process. Only visible DOM rows materialize at most 32 guide segments. This repairs a pathological 20,000-long chain regression.
- Semantic `treegrid` with row levels. Existing PID + start-time process identities, ancestor filtering and collapse behavior remain.

### On-demand native inspector

- `src-tauri/src/process_inspect.rs`: verifies selected process creation time with the opened Windows process HANDLE before collecting data; real `GetProcessHandleCount`, `GetPriorityClass`, ToolHelp thread snapshot and module snapshot. Caps 1,024 threads and 1,024 modules, with explicit truncation/permission-availability signals. Read-only.
- `get_process_diagnostics`: runs off sampler/renderer threads with at most two concurrent blocking inspector jobs.
- `src/components/process-inspector-tabs.tsx`: compact Overview, Threads and DLLs tool-window tabs showing thread IDs/base priorities, actual module paths/addresses/sizes, object counts and priority. Inaccessible information is marked unavailable; no fake system data.
- Selected inspector is on by default on first run; remains resizable and can be hidden.

### Desktop UI/UX

- Tightened persistent application chrome, understated zinc surfaces, 41px toolbar, 32px sidebar items, 47px process headers, 30px compact process rows, small Inter typography, precise separators, subtle heat, appropriate focus treatment. Dark and light modes retained.
- Fixed a real usability bug: a CSS `:has(> svg:only-child)` selector also matched **icon + text** buttons (text isn't an element), crushing labels such as *Power view* into 27px hit targets. Buttons now explicitly mark icon-only sizing.
- Keyboard/pointer-resizable process columns, persisted under `task.columns`; bounds, corrupt-preference rejection, Home reset, double-click reset and Shift-arrow accelerators. Sorting controls remain separate.
- No browser simulation is presented as native instrumentation.

## Verification ledger

| Gate | Result | Interpretation |
|---|---|---|
| Frontend tests | **32/32 passed** | Query, index, hierarchy, guide correctness, high process counts, settings, column persistence validation |
| Native Rust tests | **18/18 passed** | Includes real Explorer PNG extraction, Windows handle identity, read-only current-process diagnostic enumeration |
| Rust Clippy | **Passed**, `--all-targets -- -D warnings` | No warning suppressions necessary |
| Native Rust binary `cargo check --bin task` | **Passed** | Compiles main application without replacing in-use executable |
| Frontend `pnpm build` | **Passed** (rerun required after very final edits) | Local Inter and app bundle compile |
| Chrome browser UI smoke | **Passed**, 0 browser exceptions | Navigation, search, performance, state, inspector tabs, column keyboard resize, theme, context menu, narrow viewport |
| Mocked native-IPC UI smoke | **Passed**, 2 decoded PNGs + threads/DLLs | Proves frontend `invoke` batching, icons and native data rendering; **not** actual native WebView2 |
| Browser stress: 20,000 simulated processes | **~530 ms mount**, **33 mounted rows**, **~54 ms search** | One-off 1440×900 Chrome sample; not production p95/99 |
| Full Tauri binary relink | **Blocked: Access denied replacing `target\debug\task.exe`** | An instance is already running; it was not force-terminated |
| Native WebView2 visual acceptance | **Not executed** | Must restart native process and inspect actual icons, DPI scaling and UI responsiveness |

Other measured samples: 20,000-process ancestry + related snapshot workload ~27–49 ms after linked-guide conversion. Earlier array-copy prototype measured ~1.6 s on deep ancestry, which was rejected. These are local isolated runs, not statistically certified latency benchmarks.

Visual screenshot artifacts are created by `pnpm test:ui` at `artifacts/task-dark.png` and `artifacts/task-light.png`, showing mock preview content, not native Windows icon rasterization.

## Important boundaries / next release gates

1. Close the already-running `task.exe` normally and start `pnpm tauri dev` or rebuild the executable. Do **not** force-kill a task/process just to replace the binary. Inspect native Windows app icons, DLLs and threads in real WebView2.
2. Check first-run and saved-workspace variants at Windows DPI 100, 125, 150, 175, 200%, min-width and multi-monitor configurations. Explicit screenshot/a11y review of disabled commands and sticky headers.
3. Handle enumeration (Process Explorer lower handles pane), verified publisher/version metadata, Authenticode signatures, process environment and memory-mapped files remain **future collectors**. Avoid inventing values, unsafe handle closure, or unbounded enumeration.
4. Icons may be absent for protected processes, denied paths, UWP application hosts or mapped/reparse paths. Network paths are intentionally rejected; local reparse points can still incur Shell delay, isolated behind a single worker.
5. Actual CPU/IO/GPU/DPC high-contention stress and detached fail-safe control-plane certification are outstanding. No Task Manager superiority claim yet.
6. Main Vite JS bundle is above the 500 kB minified warning threshold (~172 kB gzip), still a future code-split target.
7. Browser UI native-IPC fixture is a protocol/render contract test; it does not replace a native screenshot of the compiled desktop process.

## Developer commands

```powershell
cd C:\Users\slooshied\WebstormProjects\task
pnpm test
pnpm test:ui
pnpm build
cd src-tauri
cargo fmt --all -- --check
cargo test --lib
cargo clippy --all-targets -- -D warnings
cargo check --bin task
```

The code is in the **existing checkout**. No commits were created, no unrelated worktrees were reset, and no running application process was terminated.
