# README product preview

The four SVGs show Task's real Processes information architecture in a compact
window: the command bar and native window controls, primary sidebar, process
controls, five-column grid, right inspector, and status bars. The colors come
from Task Dark in `src/lib/theme-system.ts` and the final workstation tokens in
`src/desktop.css`; they do not follow an individual user's selected theme.
The SVG canvas is cropped to the rounded application window, with no page
backdrop outside it.

The desktop preview uses the medium 30px process density and the open inspector
empty state shown in the application. The compact variant follows Task's narrow
layout: toolbar labels collapse, the process controls wrap, and the inspector is
not shown. Toolbar, window chrome, sidebar, and the system process fallback use
the same Lucide shapes as Task. The order control is set to **Live Sort**, so
there is no contradictory Order held indicator.

Rows show Windows processes and recognizable software marks, including Bun,
Chrome, Edge, ChatGPT, Java, Docker, Illustrator, Node.js, Photoshop, T3 Code,
Voicemeeter, Explorer, and Task. Animated variants scroll through a seamless sample roster.
Every visible CPU and memory value and its heat cell changes on one shared
sample tick. CPU-sorted rows switch instantly between the current and next
rankings at that same boundary, making the **Live Sort** behavior visible.
The CPU header advances its history window by Task's fixed sample pitch, eases
the old points left on arrival, and plots the new endpoint against the observed
window's relative scale. Reduced-motion variants keep the initial rows and
readings still.
PIDs use the same ungrouped digit style as the process list. Process names,
PIDs, memory and CPU
readings, totals, and timestamps are illustrative; the visible
`Browser preview · simulated` label keeps that distinction clear. The
VirusTotal column is shown as unknown (`—`) in the sample.

## Brand icon sources

| Mark | Source |
|---|---|
| Google Chrome | [Google Chrome logo](https://www.google.com/chrome/static/images/chrome-logo.svg) |
| Adobe Illustrator | [Adobe product icon](https://main--cc--adobecom.aem.live/cc-shared/assets/img/product-icons/svg/illustrator.svg) |
| Adobe Photoshop | [Adobe product icon](https://main--cc--adobecom.aem.live/cc-shared/assets/img/product-icons/svg/photoshop.svg) |
| Docker | [Simple Icons](https://github.com/simple-icons/simple-icons/blob/develop/icons/docker.svg) |
| Node.js | [Devicon](https://github.com/devicons/devicon/blob/master/icons/nodejs/nodejs-original.svg) |
| Java | [Devicon](https://github.com/devicons/devicon/blob/master/icons/java/java-original.svg) |
| Bun | [Simple Icons](https://github.com/simple-icons/simple-icons/blob/develop/icons/bun.svg) |
| T3 Code | [Official application icon](https://github.com/pingdotgg/t3code/blob/main/assets/prod/t3-black-web-icon-192x192.png) |
| Microsoft Edge | [Dashboard Icons](https://github.com/homarr-labs/dashboard-icons/blob/main/png/microsoft-edge.png) |
| ChatGPT | [Dashboard Icons](https://github.com/homarr-labs/dashboard-icons/blob/main/png/chatgpt.png) |
| Windows Explorer | [Dashboard Icons](https://github.com/homarr-labs/dashboard-icons/blob/main/png/windows-explorer.png) |
| Voicemeeter | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Logo_Voicemeeter_128x109px.png), by Pat77WM, CC BY-SA 4.0; resized for the preview |
| Task | `src-tauri/icons/icon.png` |

Product marks belong to their respective owners and are used to identify the
sample processes. Task is not affiliated with those software publishers.
Vendor SVG sources and their local PNGs are kept under `assets/process-icons/`;
the generator embeds them to keep the README artwork portable. Shell controls
use the local Lucide 1.54.0 SVGs under `assets/ui-icons/` (ISC license) so the
generated preview stays offline. Windows system processes without a supplied
brand mark use Task's Lucide `FileCog` fallback. Icons are embedded at 64 px to
keep generated artwork small.

## Variants

| File | Use |
|---|---|
| `task-hero.svg` | Desktop, scrolling rows, synchronized Live Sort updates, and Activity-mark motion (1176 × 370) |
| `task-hero-still.svg` | Desktop, reduced-motion version (1176 × 370) |
| `task-hero-mobile.svg` | Compact workspace, scrolling rows and synchronized Live Sort updates (688 × 524) |
| `task-hero-mobile-still.svg` | Compact reduced-motion version (688 × 524) |

The README `<picture>` selects the compact layout on narrow screens and still
artwork when reduced motion is preferred. Each variant is generated from the
same palette and process data. Every SVG is scriptless, self-contained, and
within the 600 KB image budget.

## Regenerate and verify

From the repository root:

```sh
node scripts/generate-readme-hero.mjs
node scripts/verify-readme-hero.mjs
```

The verifier checks image budgets, embedded resources, sans-serif typography,
the animated list and sample updates, and the still variants. It uses installed
Chrome or Edge to compare animated and still images in `<img>` mode; set
`TASK_BROWSER_PATH` to override the executable. Review captures are written to
the ignored `artifacts/readme-hero/` directory.
