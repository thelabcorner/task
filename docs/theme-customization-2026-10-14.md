# Task · Customizable themes

## Product

Settings → Customize is the integrated theme workspace: a searchable collection of 43 built-in palettes, including the exact preexisting Task Dark and Task Light, plus user-created themes. A miniaturized Task interface previews each palette. Filters show All, Dark, Light, and Custom themes.

Select a theme to apply it. **Fork** is now explicit throughout the experience: the Settings header says **Fork selected theme**, each palette card offers **Fork** on hover/focus (always shown on non-hover devices), and the inspector has a prominent **Make this theme your own → Fork [name]** explanation and action. Forking creates and selects an independent custom copy, switches the gallery to Custom, and preserves the immutable original. An existing custom theme can also be forked. The inspector offers a bespoke HSV and hex color picker, optional app-wide preview for unsaved colors, and Save/Discard. Switching themes while a custom draft has unsaved changes asks for confirmation. Exports produce versioned .task-theme.json documents. The import dialog accepts pasted version 1 JSON and drag-and-drop JSON files.

## Architecture

- src/lib/theme-system.ts: immutable built-in catalog, derived semantic tokens, hexadecimal-only validation, bounded custom theme persistence, WCAG foreground/background contrast ratio, explicit role-pair audit, optional contrast improvement for custom drafts, and diff-based CSS custom-property application on the document root.
- src/components/theme-customizer.tsx and src/theme-customizer.css: lazily loaded gallery, editor, dialog, color popover and previews, kept outside process-telemetry components.
- src/app.tsx: General and Customize Settings tabs; Light/Dark quick-switch behavior preserved and extended to open Customize for other selections.
- src/lib/workspace-preferences.ts: existing workspace storage envelope (version 1) now stores a safe theme ID while migrating legacy light/dark strings.
- src/performance.css: performance disk/network/GPU ink can reference customizable theme tokens, preserving fallback colors for original themes.
- tests/theme-system.test.mjs: catalog, malicious JSON rejection, storage/edit API, preferences migration, contrast calculation and CSS cascade restoration tests.

The palette touches surfaces, text, controls, focus, row hover/selection, tree lines, chart ink, success/warning/destructive semantics, and the common context menu. Palette updates diff token values and only write changed root CSS variables; successive identical applications do zero `setProperty` writes. Gallery preview components are memoized to avoid repainting other theme SVGs while editing one color. This avoids subscriptions per process row and reduces main-thread work when dragging a color picker. Task Dark and Task Light clear all inline palette overrides so that the original CSS files remain visually authoritative. User colors never execute CSS, HTML or JavaScript.

## Storage, validation, and limits

- Existing selection is under task.workspace.v1, unchanged envelope version.
- Local custom library is task.custom-themes.v1, JSON version 1.
- Maximum 48 custom themes and approximately 128 KiB of JSON.
- Max imported JSON length 32 KiB.
- Imported themes must have safe bounded names and IDs, *exactly* the supported semantic tokens, and six-digit hexadecimal colors only.
- Import assigns a fresh custom ID; built-ins cannot be overwritten or deleted.
- Storage errors are caught and reported without interfering with monitoring.

No account or network connection is required. The editor UI bundle and CSS load on demand, not on the cold process-monitoring path.

## UX and accessibility

Compact New York/zinc surfaces, Inter typography, restrained hairline borders, grouped token controls, and styled swatches maintain Task's design language. The color picker uses purpose-specific hue and saturation gradients, not decorative page treatments. No native HTML color picker or select is used.

The 41 alternative built-in themes now pass a systematic set of semantic adjacency checks in tests. This covers normal text and muted text on nine common surfaces, text in buttons and menus, focus rings and menu checks, key chart strokes (CPU/memory/disk/network/GPU), accent marks, and status colors. Minimums are 4.5:1 for text and text-like statuses, 3:1 for essential non-text indicators in these specific contexts. Thresholds are checked without rounding. The less coherent purple, orange, green, and blue presets have been rebalanced to quieter and more legible surfaces, while retaining their recognizable palette identities. They are Task adaptations, not a claim of pixel-perfect upstream theme reproductions.

The inspector shows the count and specific ratios of failing checked pairs, and a **Improve contrast automatically** action for editable themes. This action adjusts the relevant ink without changing the custom theme's underlying surfaces or saving automatically. It detects the opposite-ink case, e.g. dark-mode theme with white primary buttons that need dark text. Users remain free to create or import deliberately lower-contrast themes; issues are reported, not silently overwritten.

The custom HSV control is keyboard-operable: saturation/brightness via arrow keys, hue via arrows/Home/End (Shift for larger increments), and hex text entry. Closing the popover from the keyboard restores the triggering swatch's focus. Fork actions and theme cards are separate accessible buttons, selected vs active states are distinguishable in text, preview uses a semantic switch, dialogs retain keyboard focus handling, and Customize uses high-contrast solid focus outlines. Custom/curated themes also get solid, non-translucent focus outlines in the wider application: the old global 40%-opacity focus shadow could not satisfy the audited ink ratio. Original Task Light/Dark preserve the legacy stylesheet and are not counted as *fully verified* by the palette-level audit; their inspector previews may differ from some old CSS overrides.

**Scope is deliberately limited:** a passing theme color-pair matrix is not full WCAG conformance. Remaining review includes actual adjacent colors in every screen, chart legibility for people with color-vision differences (not color alone), keyboard/focus order, 200% zoom/reflow, high-contrast Windows mode, screen-reader narration, and Win32/WebView2 interaction behavior. See W3C [WCAG 2.2 SC 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html), [SC 1.4.11](https://www.w3.org/WAI/WCAG22/understanding/non-text-contrast.html), and [SC 1.4.1](https://www.w3.org/WAI/WCAG22/understanding/use-of-color.html).

## Validation contract and remaining work

Run pnpm build and pnpm test after frontend changes; changes to native Rust require Rust checks too. Do not run local browser automation, per Task's established constraint. Browser and WebView2 visual parity need testing through the approved hosted Windows UI workflow.

Further hardening: a native file-browse alternative to JSON paste/file drop; rendered contrast/keyboard audit throughout every page; chart repaint checks and semantic tokens for any remaining locally hard-coded colors. These are follow-up checks, not features already verified to be complete.
