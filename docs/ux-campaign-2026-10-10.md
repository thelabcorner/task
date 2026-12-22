# Task · UX engineering campaign

Date: 2026-10-10  
Project: `WebstormProjects/task`  
Status: implemented and statically validated; remote/browser visual certification is pending.

## Product taste, expressed as measurable interface constraints

Task should resemble a developer tool window, not a SaaS dashboard or a mobile app stretched to desktop.

- **shadcn-zinc, New York dense.** Muted monochrome work surfaces, crisp hairline dividers, restrained rounding. Use semantic alert colors sparingly. No gradients, glassmorphism, neon, decorative glows, oversized marketing headers, pill spam, or vague ornament.
- **JetBrains/OpenCode interaction grammar.** Stable pane widths, discoverable keyboard shortcuts, right-click actions, persistent tool-window state, on-demand deep controls and keyboard-operable menus. A process row must not jump while a user is trying to select it.
- **Density is contextual, not compression at all costs.** Work surfaces fit as much useful information as possible; destructive confirmation gets more deliberate spacing. No space-hogging help panels by default; show search examples only on request.
- **Precision is a visual principle.** Label process I/O honestly, display 1024-byte conversions in KiB/MiB/GiB, do not conflate OS reported used memory with active memory, and indicate when data is simulated versus collected live.
- **Low allocation overhead.** New UX components do not fetch process metadata or add per-row async work. Keyboard handling and local popovers are synchronous. Inspector drag mutates the shell CSS variable directly while dragging, committing and persisting only once on release.

## Concrete changes

| Area | Change | User-facing consequence |
|---|---|---|
| Shell | 44px toolbar, ~48px work heading, ~82px metric band, reduced sidebar gaps and statusbar | More usable list height on the same monitor; fewer competing labels |
| First run | Dark-first zinc appearance; light mode remains persisted | No accidental default-light chrome when launching the desktop tool |
| Runtime label | Distinguish synthetic browser demo from actual native Windows telemetry | Never claims demo numbers came from the local machine |
| Inspector | Persistent 266px default width (218–460px bounds), drag-to-resize, arrow key/Shift movement, Home/double-click reset, persisted width | Selecting a row no longer resizes table; flexible power-user layout |
| Narrow windows | Inspector becomes a closable overlay when a process is selected | Process table remains usable |
| Search | On-demand help with executable, correct filters and examples | Easy to learn without permanently allocating interface height |
| Ordering | Custom keyboard-accessible stable/5-second/live menu with saved preference | No stock Windows dropdown; less disruptive ordering |
| Settings | Custom accessible switches and dropdowns | Consistent desktop styling in both themes |
| Process grid | Proper ARIA grid/columnheader sort semantics, active-descendant focus, Enter/double-click to inspect, Shift+F10/Menu key context actions | Familiar keyboard workflow; assistive semantics match actual behavior |
| Context actions | Focus-managed 236px menu; Inspect, Copy PID, Copy path, Copy details, End; arrows/Home/End/Escape | Productive rather than generic right-click menu |
| Destructive confirmation | Tab loop, exact-identity verification state, Escape does not dismiss an in-flight operation | Safer, predictable keyboard handling |
| Shortcuts | Ctrl K works across view transitions; Ctrl B inspector; F5 refresh; Escape prioritizes open layers | No lost focus when navigating back from Performance or Preferences |
| Diagnostics | Lazy-loaded Performance charts and history; representative stable controls | No extra process query/render loop from the new UX |
| Empty states | Distinct initial loading, invalid query, disconnected, no matches, and no-process states | More accurate feedback, fewer misleading error conditions |
| Memory metrics | Binary units correctly labeled; I/O headings clarify all-process I/O | Avoids visually polished but technically false numbers |

## Verified here

- `pnpm test`: 26 frontend unit tests passing, including tree identity, PID reuse, stable ordering, snapshot sharing, freshness semantics, pane sizing and corrupted preference recovery.
- `pnpm build`: TypeScript and production Vite build successful. Initial application JS remains roughly 168.5 KiB gzip; code splitting and bundle warning remain to be measured in context.
- `node --check scripts/ui-smoke.mjs`: remote/browser test syntax verified; this **does not execute browser interactions**.
- `pnpm tauri build --debug --no-bundle` rebuilt the complete Tauri Windows debug application successfully after the UX changes. The build did not launch WebView2 or execute interactive browser tests.
- `cargo test --lib` succeeded with 12/12 tests, including process-control identity comparison and native history backpressure checks.
- `cargo test --all-targets`: success, including 12 Rust library unit tests and compilation/testing of the GUI/rescue targets.
- `cargo clippy --all-targets -- -D warnings`: success (no Rust lint warnings).

## Hosted browser certification

The user has explicitly requested that browser testing and benchmarking **not execute locally**. `.github/workflows/ui.yml` configures Windows-hosted GitHub Actions to build, run the UI smoke workflow, upload dark/light screenshots and exercise:

- first-run theme and preference toggles,
- search examples and structured filtering,
- custom sorting selector, process tree and virtualization,
- resizable inspector separator keyboard control,
- context menu focus and Escape behavior,
- Ctrl K search focus after switching views,
- responsive layout and 20,000-process stress fixture.

**The Task Git repository has no configured remote at this time.** The workflow exists in the checkout but **has not run on GitHub Actions**. Screenshots and interaction/pixel certification remain pending; no unsupported p99 or visual perfection claims should be made.

## Further work (prioritized)

1. Validate dark/light screenshot pairs on hosted Windows Chrome and native WebView2; visually review content truncation, focus rings, table/body column alignment, popup overlap, pane resize behavior and 800/1050/1440/4K layouts. Inspect screenshot artifacts rather than assuming a CSS change is correct.
2. Add native process icon extraction and caching only after benchmarking extraction overhead. Use deterministic fallback monograms today.
3. Measure end-to-end input-to-paint latency under CPU/memory/IO load with Windows ETW/WPA. Browser-preview fixture latency does not prove native response under system stress.
4. Evaluate column resize/persistence and optionally saved filter presets if real use shows demand; avoid features that consume space, introduce permanent chrome, or make Task harder to understand.
5. Improve destructive process provenance beyond the current second-resolution sampler identity so the selected row can be proven to refer to the exact FILETIME object without an intermediate ambiguity.
