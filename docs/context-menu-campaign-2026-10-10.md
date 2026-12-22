# Task · Premium desktop context-menu system

**Project:** `C:\Users\slooshied\WebstormProjects\task`  
**Date:** October 10, 2026  
**Status:** Implemented; browser smoke, frontend tests and native library tests completed (see final verification run for current totals).

## Product specification

Task should feel like a purpose-built Windows developer tool (Task Manager × Process Explorer), interpreted through OpenFork's **New York–dense shadcn-zinc**, JetBrains, Adobe and macOS precision. Never a generic webpage or decorative dashboard.

- Compact **23px single-line standard rows**; disabled explanations are accessible descriptions, not variable-height secondary text. No large per-item padding.
- **6px outside corners / 3px row corners**, 19px icon gutter, tight 3px divider margins, Inter, restrained accents, and subtle elevation. No glass effects, oversized pills or sharp Windows XP menu corners.
- Per-row graphical icons, low-contrast shortcuts, submenu chevrons, selected/checked indicators, native-accurate process identity and purpose-specific headers.
- Groups ordered around **Inspect**, **Copy**, and separated destructive actions; tooltips explain unavailable options.
- Context menus have consistent positioning and keyboard behavior at screen edges, on high DPI displays, and when nested submenu placement must flip.
- No menu instance per virtualized row. **One ephemeral menu portal per invoked surface**; no native collectors are invoked by simply opening a menu.
- User actions always call the existing verified controller. No new unverified terminate/service-change authority.

## Implementation

### Shared system

- `src/components/desktop-context-menu.tsx` — one shared renderer with layout-measured placement, outside-click dismissal, viewport collision correction, submenu hover intent, return-focus on Escape, typeahead, Arrow/Home/End, accessible roles and disabled states. Current close callbacks are held in a ref so process snapshot updates do not repeatedly reinstall global listeners.
- `src/lib/desktop-menu.ts` — pure, testable geometry and keyboard operations.
- `src/desktop-context-menu.css` — canonical menu surface/style. No competing menu stylesheet. Native-density default: 23px actions, 19px icon gutter, 2px outer padding, 3px separator margins, and a 196px minimum root width.
- `src/components/context-menu.tsx` — narrow adapter for feature modules to use the same renderer without duplicating markup, focus control or keyboard navigation.
- Legacy `.floating-menu`, `.floating-divider`, and `.context-menu-heading` styles have been removed. A document-bubble fallback prevents the WebView browser menu on noneditable content not claimed by a component (including modal overlays and portal surroundings). Native text editing actions are deliberately retained for input/textarea/contenteditable controls; operating-system window chrome is separate from WebView content.

### All working right-click surfaces

1. **Processes / Details:** app icon and PID/current CPU, inspect, listening-port navigation, nested Copy (PID, name, executable path and summary), plus End process through existing full-precision Windows process-handle identity verification and an explicit confirmation dialog. Protected/inaccessible commands stay disabled.
2. **Ports / Port Garden:** inspect owning process, open identity-verified HTTP/HTML service (only if eligible), copy port, PID, address, URL or executable path. Never infer ownership after PID reuse.
3. **Startup Apps:** select, copy application name, command and registry/startup location; no fabricated “disabled” management command.
4. **Windows Services:** inspect owning PID, copy names, PID/state/start mode/description/executable; no service mutation without a transactional permission-and-rollback design.
5. **Hardware / OHM sensors:** inspect reading, copy rendered units, raw measurement, sensor ID/type/device path; read-only.
6. **Devices:** disk, network and GPU readings with semantic copy-property submenus and units from current user preference; read-only.
7. **Empty/background workspace:** refresh, command menu, Navigate flyout, Layout and display flyout, Settings. Editable input controls keep native text-edit context operations instead of being intercepted.

### Performance decisions

- No per-process-row menu observers or persistent menu DOM, only one mounted menu when opened.
- Fixed arrays of generally fewer than 12 high-value actions; no searching the entire process list from menu code.
- Viewport placement is calculated from the actual DOM size at opening, not hardcoded theoretical menu dimensions. Escape restores focus; outside click closes without stealing focus.
- Non-destructive disabled items are explicit, avoiding confusing silent action failures.
- No shell/WMI/CPU/GPU polling is tied to menu open/close or animations.

## Test and certification boundaries

`pnpm test` and `pnpm test:ui` exercise shared keyboard helpers, viewport corners, typeahead/disabled navigation, Process and Workspace nested submenus and Exit restoration, native mock IPC right-click behavior for Ports, Startup Apps, Services, Devices and Sensors. Browser UI tests also stress the normal virtualized 20,000-row table to check menu additions do not mount additional rows.

`cargo test --lib` validates the Rust side, including bounded inventory, PID identity and native Windows Shell icon extraction.

**Outstanding:** Hosted/browser smoke for the revised 23px density has not yet run; native Windows WebView2 manual visual tests for 100–200% DPI, high-contrast themes, mixed-monitor submenu collision, Windows screen-reader announcements, IME behavior, and p95/p99 latency for context menus while the CPU or disk is under overload. Browser smoke is a correctness check, *not* a guaranteed 60 FPS certification.

**Known broader project gaps:** Direct GPU telemetry and physical disk I/O per volume remain unavailable, with reasons surfaced in the existing device view. OHM WMI readings are optional cached values, not a replacement for direct native GPU sensors. Startup WMI enumerates common Run/Startup entries, not every packaged app or scheduled task. Those features must not be described as already complete.
