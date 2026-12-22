# Task · Native-desktop information architecture campaign

Date: 2026-10-10  
Source: Windows Task Manager reference screenshots supplied by the project owner.  
Scope: Tauri/WebView2 frontend, desktop interaction structure and styling; no sampling/control change.

## Problem and governing product principles

The earlier UI had the *composition* of a web dashboard: breadcrumb, repeated page title/subtitle, four metric cards, rounded table card, separated inspector card, app branding and navigation section captions. Reducing padding alone could not fix this. A process monitor is a workstation utility; it should give the live process grid the vast majority of its available height.

Visual principles from the owner's earlier STYLE_GUIDE reviews:

- Use **offline-bundled Inter Variable**, typographic weights ~400–600, natural-case labels, predictable tabular numbers.
- Windows Task Manager's command/navigation/info architecture, JetBrains' docked tool windows and shortcuts, macOS's precise finish. No decorative gradients, glassmorphism, marketing hero, neon highlights, gratuitous rounded cards or badge spam.
- **Contextual density**: compact 30/36 px list rows, but larger and clearer safety confirmations.
- Surfaces should communicate *application state*, not features advertised by a webpage. Keep genuinely actionable buttons; do not add dummy App History, Services or Run Task screens before implementing the functions.
- Do not obscure technical differences: process I/O != disk I/O, and process heat is relative visual ranking, not physical memory percentage.

## Implemented structural changes

| Area | Before | Now |
| --- | --- | --- |
| Top | Breadcrumb plus standalone page heading and controls | 47 px desktop command bar with actual process actions |
| Navigation | Brand tile, Workspace/Application section headings, per-route subtitles, machine card | Compact desktop sidebar with Processes, Performance, Details; Settings pinned to the bottom |
| Font | Mixed OS/system fallback list | Locally bundled @fontsource-variable/inter with offline .woff2 |
| Process overview | Four dashboard summary cards above rounded list card | Continuous full-height grid; CPU & Memory system totals in column headers |
| Grid | 42 px comfortable / 32 px dense two-line rows with arbitrary first-letter badges | 36 px standard / 30 px compact single-line rows; neutral executable icon; numeric heat in CPU/Memory cells |
| Columns | Only label + sort icon | Stacked live aggregate in CPU and Memory headings; accessible sorting continues to work |
| Metrics heat | Text-only muted numeric columns | Solid translucent teal relative-to-largest-process cue, bounded; actual numbers remain unchanged |
| Inspection | Inspector open by default | Opt-in persistent, bounded resizable JetBrains-style pane with existing exact-token termination safety |
| Performance | Separate rounded CPU and Memory chart cards in a dashboard grid | Left CPU/Memory resource chooser, one primary chart with measured samples, specs and native history below |
| Details | Not exposed separately | Real Details navigation: full power columns, virtualized and searchable, supports inspector, right-click and termination |
| Settings | Cards with borders and padding | Flat desktop preference sections separated by hairline rules |
| Themes | Neutral low-contrast display | Restrained cyan selection/heat for CPU and violet memory charts on zinc light/dark work surfaces |

The persistent sort/scroll virtualization, keyboard interactions, 64-bit exact process-token validation, bounded data pipeline, and memory-performance behavior were not intentionally altered.

## Performance architecture

- No new polling loop, per-row IPC call, image extraction or external font service.
- UI memory and CPU heat normalization scans current visible-index rows once (O(n)) and applies computed style only to the virtualized rows; zero, non-finite values and zero peaks render no color.
- One performance chart is mounted at a time instead of two charts, reducing Canvas/ResizeObserver work when the Performance tab is open.
- Details reuses the existing ProcessTable virtualizer rather than forking a table subsystem.
- Inter uses Vite-emitted local assets, with browser Unicode ranges to load only necessary script subsets.
- Inspector position width persists; theme, density, tree and Power view preferences remain persisted. The first-run defaults now favor a familiar standard table and no docked inspector. Existing saved preferences are respected.

## Verified and unverified

- Production TypeScript + Vite build: passes, with Inter WOFF2 emitted. Cold-start JS gzip approximately 168.26 KiB; Vite still warns about >500 kB uncompressed initial chunk.
- Node unit suite: 27/27 tests, including the added bounded resource-heat conversion test.
- Hosted UI smoke script includes updated checks for the native layout, CPU/Memory resource selection and Details navigation; syntax checks pass. The workflow has **not** been executed, respecting the explicit no-local-browser-testing request.
- Native Windows Tauri build: the original executable location can be locked by a running previous instance. An alternative target is used to avoid closing or terminating the user's Task instance. Record actual success before claiming completion.
- None of these static checks certifies pixel-perfect alignment, DPI text appearance, font rendering, native WebView2 frame pacing, p99 latency or parity with actual Windows Task Manager.

## Follow-up engineering in priority order

1. Hosted Windows light/dark screenshot diff and review: 850/1050/1360/1440/4K widths, scale factors 100/125/150/200%, focus/hover, long exe paths, empty results and pane overlay. Do not run browser tests locally.
2. Genuine windowed-process grouping/foreground app attribution from native Windows APIs, rather than guessing Apps vs Background processes from names.
3. Native executable icons via a separately throttled/cacheable Windows service that does not block the sampler or WebView under load. Generic icon is honest until extraction is proven safe.
4. Resizeable/persisted grid column widths and native column selection when backed by real operator use. Keep the baseline simple.
5. ETW and driver/DPC resource diagnostics, separate rescue/sampler process, full-resolution identity at enumeration, and stressed WebView2 end-to-end measurements.
6. Consolidate desktop.css with base styles after visual certification; preserve theme tokens and responsive contracts rather than allowing indefinitely growing override layers.

Never claim that a green CSS build or screenshot proves improved native responsiveness.
