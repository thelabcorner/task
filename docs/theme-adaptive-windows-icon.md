# Theme-adaptive Windows icon

The sidebar product mark is the source of truth: its Lucide path and computed foreground, background and border colors are sampled after applying the theme. The Windows icon has transparent corners and optical sizing at 16–24 px, but preserves the mark's geometry and palette. No separate theme palette is maintained.

## Runtime contract

- The renderer schedules changes only from the theme application boundary. Preview drags are debounced, duplicate palettes are suppressed, and IPC updates are serialized.
- Nine PNG frames (16, 20, 24, 32, 40, 48, 64, 128, 256 px) form one ICO. The Rust command validates sizes and bounds, then installs independent small and large HICONs on the main thread. The backend serializes commands; PNG decoding and cache I/O run off the window thread.
- The committed icon is stored atomically at `app_local_data_dir()/task-theme.ico`. Draft previews never overwrite that file. Startup reads the cache asynchronously and validates every frame; absent or corrupt cache is nonfatal. A newer live-renderer update supersedes cache restoration.
- DPI changes reselect the appropriate cached PNG frames without rerasterizing, touching storage, or round-tripping through the WebView. Replaced HICONs are released, never shared class or framework icons.
- The embedded executable and initial window use the checked-in default Task Dark icon. Explorer, pinned shortcuts, and installer shortcuts may retain this static icon when Task is closed; Windows controls their shell caches. Task does not rewrite signed executables, edit user shortcuts, or flush Explorer's global icon cache.

## Verification and maintenance

`pnpm test:icon` verifies raster dimensions, transparent corners, theme-color fidelity, coalescing, duplicate suppression and preview rollback using Chromium with mocked native IPC.

`cargo test --offline --manifest-path src-tauri/Cargo.toml --lib task_window_icon::tests` verifies ICO round trips, malformed data rejection, cache replacement, creation of native HICONs and WM_GETICON readback on a real HWND across multiple scales.

`pnpm icons:windows` regenerates the bundled ICO and matching PNG fallbacks from the rendered Task Dark mark. Run after changing the product mark's artwork or default palette; the ordinary application build uses the committed assets and requires no browser icon-generation step.

The HWND test verifies Windows messages and ownership, not Explorer's taskbar presentation. Full visual certification requires launching a freshly built isolated Task instance and changing its themes on a real Windows desktop.
