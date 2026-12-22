// Generate the README product-preview variants from the shipped Task UI:
//   task-hero.svg               full desktop Processes workspace
//   task-hero-still.svg         reduced-motion desktop workspace
//   task-hero-mobile.svg        compact Processes workspace
//   task-hero-mobile-still.svg  reduced-motion compact workspace
//
// The preview uses Task Dark, real process/product icons, and explicitly
// simulated values. Brand icon sources are embedded, so output is offline.
//
// Run: node scripts/generate-readme-hero.mjs
// Verify: node scripts/verify-readme-hero.mjs

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'assets');

// Task Dark, from src/lib/theme-system.ts and the final workstation tokens in
// src/desktop.css. The user's selected theme is intentionally not represented.
const C = {
  page: '#18181b',
  card: '#1b1b1f',
  sidebar: '#202024',
  header: '#222226',
  inset: '#242428',
  raised: '#29292e',
  border: '#34353c',
  grid: '#292a30',
  selected: '#2b3746',
  foreground: '#fafafa',
  muted: '#a1a1aa',
  quiet: '#71717a',
  accent: '#80b5ee',
  success: '#55c88a',
  heat: '60 136 179',
};

const FONT = "Inter, 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif";
const ACTIVITY =
  'M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2';

const embedded = (file, mime) =>
  `data:${mime};base64,${readFileSync(path.join(outDir, file)).toString('base64')}`;

const processIcons = {
  bun: embedded('process-icons/bun.svg', 'image/svg+xml'),
  java: embedded('process-icons/java.svg', 'image/svg+xml'),
  chrome: embedded('process-icons/google-chrome.png', 'image/png'),
  illustrator: embedded('process-icons/adobe-illustrator.png', 'image/png'),
  photoshop: embedded('process-icons/adobe-photoshop.png', 'image/png'),
  docker: embedded('process-icons/docker.png', 'image/png'),
  nodejs: embedded('process-icons/nodejs.png', 'image/png'),
  t3: embedded('process-icons/t3.png', 'image/png'),
  edge: embedded('process-icons/microsoft-edge.png', 'image/png'),
  explorer: embedded('process-icons/windows-explorer.png', 'image/png'),
  chatgpt: embedded('process-icons/chatgpt.png', 'image/png'),
  voicemeeter: embedded('process-icons/voicemeeter.png', 'image/png'),
  task: embedded('../src-tauri/icons/icon.png', 'image/png'),
};

// Use the exact Lucide SVG paths from Task's pinned lucide-react version.
const lucideIconFiles = {
  activity: 'activity', arrows: 'arrow-up-down', chevron: 'chevron-down',
  columns: 'columns-3', target: 'crosshair', tree: 'git-branch', globe: 'globe-2',
  drive: 'hard-drive', help: 'help-circle', history: 'history', dashboard: 'layout-dashboard',
  list: 'layout-list', minimize: 'minus', panelBottom: 'panel-bottom',
  panelClose: 'panel-right-close', panelOpen: 'panel-right-open', pause: 'pause',
  plus: 'plus', refresh: 'refresh-cw', rocket: 'rocket', search: 'search',
  services: 'server-cog', sliders: 'settings-2', performance: 'square-activity',
  square: 'square', sun: 'sun', commands: 'terminal-square', thermometer: 'thermometer',
  close: 'x', palette: 'palette', moon: 'moon', pointer: 'mouse-pointer-2',
  fileCog: 'file-cog',
};
const lucidePaths = Object.fromEntries(Object.entries(lucideIconFiles).map(([name, file]) => {
  const source = readFileSync(path.join(outDir, 'ui-icons', `${file}.svg`), 'utf8');
  const match = source.match(/<svg\b[^>]*>([\s\S]*?)<\/svg>/);
  if (!match) throw new Error(`Cannot read Lucide SVG: ${file}`);
  return [name, match[1].trim()];
}));

function esc(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function text(value, x, y, size = 12, fill = C.foreground, weight = 400, extra = '') {
  return `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" ${extra}>${esc(value)}</text>`;
}

function icon(kind, x, y, color = C.muted, size = 14, strokeWidth = 2) {
  const paths = lucidePaths[kind];
  if (!paths) throw new Error(`Missing Task icon mapping: ${kind}`);
  return `<svg x="${x - size / 2}" y="${y - size / 2}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

function brandMark(x, y, size, animated) {
  const active = animated
    ? `<path d="${ACTIVITY}" pathLength="100" stroke-dasharray="31 69"><animate attributeName="stroke-dashoffset" values="0;100" dur="1.45s" repeatCount="indefinite"/></path>`
    : `<path d="${ACTIVITY}" pathLength="100" stroke-dasharray="31 69" stroke-dashoffset="56"/>`;
  return `<g>
    <rect x="${x}" y="${y}" width="${size}" height="${size}" rx="5" fill="${C.header}" stroke="${C.border}"/>
    <g transform="translate(${x + (size - 17) / 2} ${y + (size - 17) / 2}) scale(${17 / 24})" fill="none" stroke="${C.accent}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="${ACTIVITY}" opacity=".24"/>${active}
    </g>
  </g>`;
}

function defs(windowWidth, windowHeight) {
  const images = Object.entries(processIcons).map(([name, href]) =>
    `<image id="process-icon-${name}" width="18" height="18" preserveAspectRatio="xMidYMid meet" href="${href}"/>`).join('\n');
  return `<defs>
    <clipPath id="task-window-clip"><rect x="0" y="0" width="${windowWidth}" height="${windowHeight}" rx="7"/></clipPath>
    ${images}
  </defs>`;
}

function processIcon(kind, x, y) {
  if (kind === 'system') {
    return icon('fileCog', x + 9, y + 9, '#8b9099', 15, 1.55);
  }
  return `<use href="#process-icon-${kind}" x="${x + 1}" y="${y + 1}" width="18" height="18"/>`;
}

function separator(x, y, height = 16) {
  return `<line x1="${x}" y1="${y - height / 2}" x2="${x}" y2="${y + height / 2}" stroke="${C.border}"/>`;
}

function heatFill(alpha) {
  const background = [0x1b, 0x1b, 0x1f];
  const source = [60, 136, 179];
  return '#' + source.map((channel, index) => {
    const value = Math.round(channel * alpha + background[index] * (1 - alpha));
    return value.toString(16).padStart(2, '0');
  }).join('');
}

function sampledText(value, nextValue, x, y, size, fill, weight, extra, animated) {
  if (!animated || value === nextValue) return text(value, x, y, size, fill, weight, extra);
  const oldCycle = '<animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;.46;.50;.96;1" dur="2.4s" repeatCount="indefinite"/>';
  const newCycle = '<animate attributeName="opacity" values="1;1;0;0;1" keyTimes="0;.46;.50;.96;1" dur="2.4s" repeatCount="indefinite"/>';
  return text(value, x, y, size, fill, weight, 'opacity="1" ' + extra).replace('</text>', oldCycle + '</text>')
    + text(nextValue, x, y, size, fill, weight, 'opacity="0" ' + extra).replace('</text>', newCycle + '</text>');
}

function toolbarButton({ x, top, kind, label, disabled = false, active = false, compact = false }) {
  const width = compact ? 28 : Math.ceil(14 + 6 + label.length * 6 + 16);
  const iconColor = disabled ? C.quiet : C.muted;
  const textColor = disabled ? C.quiet : C.foreground;
  const buttonFill = active ? C.raised : 'none';
  const drawLabel = !compact && label;
  return {
    width,
    svg: `<g opacity="${disabled ? '.42' : '1'}">
      <rect x="${x}" y="${top}" width="${width}" height="28" rx="4" fill="${buttonFill}"/>
      ${icon(kind, x + (drawLabel ? 15 : 14), top + 14, iconColor, 14)}
      ${drawLabel ? text(label, x + 28, top + 18.5, 11.5, textColor, 500) : ''}
    </g>`,
  };
}

function toolbar(appW, compact) {
  const actions = [
    { kind: 'plus', label: 'Run new task' },
    { kind: 'square', label: 'End task', disabled: true },
    { kind: 'history', label: 'Trace', disabled: true },
    { sep: true },
    { kind: 'target', label: 'Target window', compact: true },
    { kind: 'tree', label: 'Process tree' },
    { kind: 'panelClose', label: 'Inspector', active: true, compact: true },
    { kind: 'panelBottom', label: 'Activity drawer', compact: true },
    { sep: true },
    { kind: 'refresh', label: 'Refresh' },
    { kind: 'commands', label: 'Commands' },
    { kind: 'palette', label: 'Appearance', compact: true },
  ];
  const nativeWidth = compact ? 111 : 132;
  const gap = 4;
  let total = 0;
  for (const item of actions) total += item.sep ? 12 : (compact || item.compact ? 28 : Math.ceil(14 + 6 + item.label.length * 6 + 16));
  total += (actions.length - 1) * gap;
  let x = appW - nativeWidth - total - 4;
  const top = 6;
  const nativeX = appW - nativeWidth;
  const buttonSvg = [];
  for (const item of actions) {
    if (item.sep) {
      buttonSvg.push(separator(x + 6, 20.5, 16));
      x += 12 + gap;
      continue;
    }
    const rendered = toolbarButton({ ...item, x, top, compact: compact || item.compact });
    buttonSvg.push(rendered.svg);
    x += rendered.width + gap;
  }

  const buttonWidth = compact ? 37 : 44;
  const centers = [0, 1, 2].map(index => nativeX + buttonWidth * index + buttonWidth / 2);
  const captions = `<g>
    ${icon('minimize', centers[0], 20.5, C.muted, 15, 1.5)}
    ${icon('square', centers[1], 20.5, C.muted, 12, 1.45)}
    ${icon('close', centers[2], 20.5, C.muted, 16, 1.45)}
  </g>`;
  return `${buttonSvg.join('\n')}${captions}`;
}

function nav(appH, animated) {
  const items = [
    ['dashboard', 64], ['list', 95], ['performance', 126], ['history', 157],
    ['globe', 188], ['thermometer', 219], ['drive', 250], ['rocket', 281], ['services', 312],
  ];
  return `<rect x="0" y="0" width="46" height="${appH}" fill="${C.sidebar}"/>
    <line x1="46" y1="0" x2="46" y2="${appH}" stroke="${C.border}"/>
    ${brandMark(10, 8, 26, animated)}
    ${items.map(([kind, cy]) => kind === 'list'
      ? `<rect x="5" y="${cy - 15}" width="36" height="30" rx="5" fill="${C.raised}"/><rect x="0" y="${cy - 8}" width="2" height="16" rx="1" fill="${C.accent}"/>${icon(kind, 23, cy, C.accent, 17, 1.8)}`
      : icon(kind, 23, cy, C.quiet, 17, 1.8)).join('\n')}
    <line x1="6" y1="${appH - 37}" x2="40" y2="${appH - 37}" stroke="${C.border}"/>
    ${icon('sliders', 23, appH - 19, C.quiet, 17, 1.8)}`;
}

function paneControls(mainX, mainW, y, compact) {
  const searchW = Math.max(220, Math.min(460, Math.round(mainW * .35)));
  const colsW = compact ? 58 : 102;
  const liveSortW = 82;
  const rankW = 28;
  const densityW = 88;
  const sepW = 12;
  const widths = [searchW, sepW, colsW, sepW, liveSortW, rankW, sepW, densityW];
  const total = widths.reduce((sum, value) => sum + value, 0) + (widths.length - 1) * 4;
  let x = compact ? mainX + 10 : mainX + mainW - 10 - total;
  const top = y;
  let svg = '';

  svg += `<rect x="${x}" y="${top - 2}" width="${searchW}" height="28" rx="4" fill="${C.inset}" stroke="${C.border}"/>`;
  svg += icon('search', x + 22, top + 12, C.muted, 14);
  svg += text('Search processes', x + 42, top + 16, 11.5, C.muted, 400);
  if (!compact) {
    const kbdW = 46;
    const kbdX = x + searchW - 86;
    svg += `<rect x="${kbdX}" y="${top + 1}" width="${kbdW}" height="21" rx="3" fill="${C.raised}" stroke="${C.border}"/>`;
    svg += text('Ctrl K', kbdX + kbdW / 2, top + 15.5, 10, C.muted, 500, 'text-anchor="middle"');
  }
  svg += icon('help', x + searchW - 22, top + 12, C.muted, 13);
  x += searchW + 4;
  svg += separator(x + 6, top + 12, 16); x += sepW + 4;

  svg += `<rect x="${x}" y="${top}" width="${colsW}" height="24" rx="4" fill="none"/>`;
  svg += icon('columns', compact ? x + 14 : x + 15, top + 12, C.muted, 13);
  if (!compact) svg += text('Columns', x + 25, top + 16, 11, C.foreground, 500);
  const countX = compact ? x + 31 : x + 78;
  svg += `<rect x="${countX}" y="${top + 4}" width="20" height="16" rx="3" fill="${C.inset}" stroke="${C.border}"/>`;
  svg += text('5', countX + 10, top + 15.5, 10, C.muted, 500, 'text-anchor="middle" font-variant-numeric="tabular-nums"');
  x += colsW + 4;
  svg += separator(x + 6, top + 12, 16); x += sepW + 4;

  svg += `<rect x="${x}" y="${top}" width="${liveSortW}" height="24" rx="4" fill="${C.inset}" stroke="${C.border}"/>`;
  svg += text('Live Sort', x + 8, top + 16, 11, C.foreground, 500);
  svg += icon('chevron', x + liveSortW - 10, top + 12, C.muted, 11);
  x += liveSortW + 4;

  svg += `<rect x="${x}" y="${top}" width="${rankW}" height="24" rx="4" fill="none"/>`;
  svg += icon('arrows', x + 14, top + 12, C.muted, 13);
  x += rankW + 4;
  svg += separator(x + 6, top + 12, 16); x += sepW + 4;

  svg += `<rect x="${x}" y="${top}" width="${densityW}" height="24" rx="4" fill="${C.inset}" stroke="${C.border}"/>`;
  svg += text('Medium', x + 8, top + 16, 11, C.foreground, 500);
  svg += icon('chevron', x + densityW - 10, top + 12, C.muted, 11);
  return svg;
}

function paneHeader(mainX, mainW, y, compact) {
  const paneHeight = compact ? 58 : 32;
  const titleY = compact ? y + 20 : y + 21;
  const titleX = mainX + 10;
  let svg = `<rect x="${mainX}" y="${y}" width="${mainW}" height="${paneHeight}" fill="${C.card}"/>`;
  svg += `<line x1="${mainX}" y1="${y + paneHeight}" x2="${mainX + mainW}" y2="${y + paneHeight}" stroke="${C.border}"/>`;
  svg += text('Processes', titleX, titleY, 12.5, C.foreground, 600);
  svg += text('665', titleX + 68, titleY, 11, C.muted, 450, 'font-variant-numeric="tabular-nums"');
  if (!compact) {
    svg += paneControls(mainX, mainW, y + 5, false);
  } else {
    svg += paneControls(mainX, mainW, y + 32, true);
  }
  return { svg, height: paneHeight };
}

const ROWS = [
  { name: 'bun.exe', icon: 'bun', pid: '133552', cpu: '0.3%', nextCpu: '0.5%', memory: '461 MB', nextMemory: '463 MB', vt: '—', cpuHeat: .12, memHeat: .2 },
  { name: 'vmemWSL', icon: 'system', pid: '8284', cpu: '3.8%', nextCpu: '3.6%', memory: '4.0 GB', nextMemory: '4.1 GB', vt: '—', cpuHeat: .2, memHeat: .24 },
  { name: 'esbuild.exe', icon: 'system', pid: '119084', cpu: '0.0%', nextCpu: '0.1%', memory: '24.5 MB', nextMemory: '24.8 MB', vt: '—', cpuHeat: .04, memHeat: .07 },
  { name: 'System', icon: 'system', pid: '4', cpu: '2.9%', nextCpu: '2.7%', memory: '20.5 KB', nextMemory: '20.5 KB', vt: '—', cpuHeat: .19, memHeat: .04 },
  { name: 'java.exe', icon: 'java', pid: '122248', cpu: '1.3%', nextCpu: '1.6%', memory: '1.2 GB', nextMemory: '1.3 GB', vt: '—', cpuHeat: .16, memHeat: .24 },
  { name: 'chrome.exe', icon: 'chrome', pid: '132816', cpu: '1.1%', nextCpu: '1.4%', memory: '694 MB', nextMemory: '701 MB', vt: '—', cpuHeat: .15, memHeat: .21 },
  { name: 'com.docker.backend.exe', icon: 'docker', pid: '1220', cpu: '1.5%', nextCpu: '1.2%', memory: '334 MB', nextMemory: '338 MB', vt: '—', cpuHeat: .17, memHeat: .15 },
  { name: 'chrome.exe', icon: 'chrome', pid: '23140', cpu: '1.0%', nextCpu: '0.8%', memory: '436 MB', nextMemory: '439 MB', vt: '—', cpuHeat: .15, memHeat: .18 },
  { name: 'chrome.exe', icon: 'chrome', pid: '127816', cpu: '0.2%', nextCpu: '0.4%', memory: '269 MB', nextMemory: '273 MB', vt: '—', cpuHeat: .07, memHeat: .14 },
  { name: 'dwm.exe', icon: 'system', pid: '4016', cpu: '1.2%', nextCpu: '1.0%', memory: '48.7 MB', nextMemory: '49.1 MB', vt: '—', cpuHeat: .15, memHeat: .09 },
  { name: 'msedgewebview2.exe', icon: 'edge', pid: '56952', cpu: '0.7%', nextCpu: '0.8%', memory: '29.6 MB', nextMemory: '30.1 MB', vt: '—', cpuHeat: .11, memHeat: .07 },
  { name: 'svchost.exe', icon: 'system', pid: '12904', cpu: '1.4%', nextCpu: '1.1%', memory: '114 MB', nextMemory: '115 MB', vt: '—', cpuHeat: .16, memHeat: .1 },
  { name: 'voicemeeter8x64.exe', icon: 'voicemeeter', pid: '41544', cpu: '0.1%', nextCpu: '0.2%', memory: '6.4 MB', nextMemory: '6.5 MB', vt: '—', cpuHeat: .05, memHeat: .04 },
  { name: 'ChatGPT.exe', icon: 'chatgpt', pid: '122560', cpu: '0.4%', nextCpu: '0.5%', memory: '130 MB', nextMemory: '132 MB', vt: '—', cpuHeat: .09, memHeat: .1 },
  { name: 'T3 Code (Nightly).exe', icon: 't3', pid: '108632', cpu: '0.4%', nextCpu: '0.6%', memory: '451 MB', nextMemory: '459 MB', vt: '—', cpuHeat: .09, memHeat: .17 },
  { name: 'Illustrator.exe', icon: 'illustrator', pid: '65304', cpu: '0.3%', nextCpu: '0.7%', memory: '511 MB', nextMemory: '516 MB', vt: '—', cpuHeat: .08, memHeat: .16 },
  { name: 'node.exe', icon: 'nodejs', pid: '44632', cpu: '0.0%', nextCpu: '0.3%', memory: '2.0 GB', nextMemory: '2.1 GB', vt: '—', cpuHeat: .04, memHeat: .3 },
  { name: 'task.exe', icon: 'task', pid: '50292', cpu: '0.6%', nextCpu: '0.8%', memory: '85.3 MB', nextMemory: '86.0 MB', vt: '—', cpuHeat: .1, memHeat: .06 },
  { name: 'Photoshop.exe', icon: 'photoshop', pid: '49728', cpu: '0.8%', nextCpu: '0.5%', memory: '1.2 GB', nextMemory: '1.2 GB', vt: '—', cpuHeat: .1, memHeat: .25 },
  { name: 'explorer.exe', icon: 'explorer', pid: '12380', cpu: '0.0%', nextCpu: '0.2%', memory: '121 MB', nextMemory: '122 MB', vt: '—', cpuHeat: .04, memHeat: .08 },
];

function drawTable(mainX, mainW, y, rows, visibleRows, animated) {
  const pad = 9;
  const contentWidth = mainW - pad * 2;
  const compact = mainW < 700;
  const pidW = compact ? 58 : 62;
  const cpuW = compact ? 154 : 184;
  const memW = compact ? 112 : 136;
  const vtW = compact ? 78 : 94;
  const nameW = contentWidth - pidW - cpuW - memW - vtW;
  const widths = [nameW, pidW, cpuW, memW, vtW];
  const xs = [mainX + pad];
  for (let i = 0; i < widths.length; i += 1) xs.push(xs[i] + widths[i]);
  const totalW = contentWidth;
  const headerH = 36;
  const rowH = 30;
  const rowsTop = y + headerH;
  const footY = rowsTop + visibleRows * rowH;
  const chartX = xs[2] + 7;
  const chartW = Math.max(42, widths[2] - 83);
  // Task uses a fixed 3.25 px/sample header lane. Each new observation moves
  // the visible window left by one sample, holds the new endpoint at the right,
  // then eases the prior points into place over the app's 460 ms arrival.
  const sampleCycle = [43, 39, 46, 40, 51, 44, 59, 48, 55, 42, 47, 36, 51, 44, 57, 40, 48, 35,
    52, 41, 57, 46, 55, 38, 45, 34, 48, 37, 51, 42, 49, 36, 60, 45, 54, 39];
  const samplePitch = 3.25;
  const pointCount = Math.max(2, Math.min(31, Math.floor((chartW - 4) / samplePitch) + 1));
  const newestX = chartX + chartW - 2;
  const frameFor = offset => {
    const values = Array.from({ length: pointCount }, (_, index) => sampleCycle[(offset + index) % sampleCycle.length]);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const points = values.map((value, index) => ({
      x: newestX - (pointCount - 1 - index) * samplePitch,
      y: y + 4 + 28 * (.78 - .55 * (max > min ? (value - min) / (max - min) : .5)),
    }));
    const startPoints = points.map((point, index) => index === points.length - 1
      ? point : { ...point, x: point.x + samplePitch });
    const pathFor = set => set.map((point, index) =>
      `${index ? 'L' : 'M'}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ');
    const areaFor = set => `${pathFor(set)} L${newestX.toFixed(2)},${y + 33} L${set[0].x.toFixed(2)},${y + 33} Z`;
    return { path: pathFor(points), startPath: pathFor(startPoints),
      area: areaFor(points), startArea: areaFor(startPoints), latestY: points.at(-1).y };
  };
  const traceFrames = Array.from({ length: sampleCycle.length + 1 }, (_, index) => frameFor(index));
  const traceDuration = sampleCycle.length * 1.2;
  const traceInterval = 1.2;
  const traceArrival = .46;
  const tracePaths = [];
  const traceAreas = [];
  const traceTimes = [];
  const traceSplines = [];
  const traceDotYs = [];
  const traceDotOpacity = [];
  const traceRippleRadii = [];
  const traceRippleOpacity = [];
  const addTraceFrame = (frame, time, start, arrival = false) => {
    tracePaths.push(start ? frame.startPath : frame.path);
    traceAreas.push(start ? frame.startArea : frame.area);
    traceTimes.push((time / traceDuration).toFixed(6));
    traceDotYs.push(frame.latestY.toFixed(2));
    traceDotOpacity.push(start ? '0' : '0.95');
    traceRippleRadii.push(start ? '2.5' : '5.5');
    traceRippleOpacity.push(start ? '.24' : '0');
    if (tracePaths.length > 1) traceSplines.push(arrival ? '0.33 1 0.68 1' : '0 0 1 1');
  };
  addTraceFrame(traceFrames[1], 0, true);
  addTraceFrame(traceFrames[1], traceArrival, false, true);
  for (let sample = 2; sample <= sampleCycle.length; sample += 1) {
    const tick = (sample - 1) * traceInterval;
    const previous = traceFrames[sample - 1];
    addTraceFrame(previous, tick - .01, false);
    addTraceFrame(traceFrames[sample], tick, true);
    addTraceFrame(traceFrames[sample], tick + traceArrival, false, true);
  }
  addTraceFrame(traceFrames.at(-1), traceDuration, false);
  const traceKeyTimes = traceTimes.join(';');
  const traceKeySplines = traceSplines.join(';');
  const tracePathValues = tracePaths.join(';');
  const traceAreaValues = traceAreas.join(';');
  let svg = `<rect x="${mainX}" y="${y}" width="${mainW}" height="${headerH}" fill="${C.header}"/>`;
  svg += `<line x1="${mainX}" y1="${y + headerH}" x2="${mainX + mainW}" y2="${y + headerH}" stroke="${C.border}"/>`;
  for (let i = 0; i < widths.length - 1; i += 1) {
    svg += `<line x1="${xs[i + 1]}" y1="${y}" x2="${xs[i + 1]}" y2="${footY}" stroke="${C.grid}"/>`;
  }

  svg += text('Process name', xs[0] + 7, y + 26, 11, C.muted, 550);
  svg += text('PID', xs[1] + widths[1] - 8, y + 26, 11, C.muted, 550, 'text-anchor="end"');
  svg += `<line x1="${chartX}" y1="${y + 18}" x2="${newestX}" y2="${y + 18}" stroke="${C.accent}" stroke-width="1" opacity=".09"/>`;
  svg += `<path d="${traceFrames[1].startArea}" fill="${C.accent}" opacity=".15">${animated ? `<animate attributeName="d" values="${traceAreaValues}" keyTimes="${traceKeyTimes}" keySplines="${traceKeySplines}" dur="${traceDuration}s" repeatCount="indefinite" calcMode="spline"/>` : ''}</path>`;
  svg += `<path d="${traceFrames[1].startPath}" fill="none" stroke="${C.accent}" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">${animated ? `<animate attributeName="d" values="${tracePathValues}" keyTimes="${traceKeyTimes}" keySplines="${traceKeySplines}" dur="${traceDuration}s" repeatCount="indefinite" calcMode="spline"/>` : ''}</path>`;
  svg += `<circle cx="${newestX.toFixed(2)}" cy="${traceFrames[1].latestY.toFixed(2)}" r="1.7" fill="${C.accent}">${animated ? `<animate attributeName="cy" values="${traceDotYs.join(';')}" keyTimes="${traceKeyTimes}" keySplines="${traceKeySplines}" dur="${traceDuration}s" repeatCount="indefinite" calcMode="spline"/><animate attributeName="opacity" values="${traceDotOpacity.join(';')}" keyTimes="${traceKeyTimes}" keySplines="${traceKeySplines}" dur="${traceDuration}s" repeatCount="indefinite" calcMode="spline"/>` : ''}</circle>`;
  svg += `<circle cx="${newestX.toFixed(2)}" cy="${traceFrames[1].latestY.toFixed(2)}" r="2.5" fill="none" stroke="${C.accent}" stroke-width=".8" opacity="0">${animated ? `<animate attributeName="cy" values="${traceDotYs.join(';')}" keyTimes="${traceKeyTimes}" keySplines="${traceKeySplines}" dur="${traceDuration}s" repeatCount="indefinite" calcMode="spline"/><animate attributeName="r" values="${traceRippleRadii.join(';')}" keyTimes="${traceKeyTimes}" keySplines="${traceKeySplines}" dur="${traceDuration}s" repeatCount="indefinite" calcMode="spline"/><animate attributeName="opacity" values="${traceRippleOpacity.join(';')}" keyTimes="${traceKeyTimes}" keySplines="${traceKeySplines}" dur="${traceDuration}s" repeatCount="indefinite" calcMode="spline"/>` : ''}</circle>`;
  svg += sampledText('35.8%', '36.1%', xs[2] + widths[2] - 8, y + 15, 13, C.foreground, 600, 'text-anchor="end" font-variant-numeric="tabular-nums"', animated);
  svg += text('CPU (time)', xs[2] + widths[2] - 8, y + 30, 10.5, C.muted, 550, 'text-anchor="end"');
  svg += sampledText('68.7%', '68.8%', xs[3] + widths[3] - 8, y + 15, 13, C.foreground, 600, 'text-anchor="end" font-variant-numeric="tabular-nums"', animated);
  svg += text('Memory · 94.3 GB', xs[3] + widths[3] - 8, y + 30, 10.5, C.muted, 550, 'text-anchor="end"');
  svg += text('VirusTotal', xs[4] + widths[4] - 8, y + 26, 11, C.muted, 550, 'text-anchor="end"');

  // The CPU column is the active descending sort. The live view begins on the
  // next sample's rank, then switches the whole list to the current rank at
  // the same discrete boundary as the sampled values. This mirrors Task's
  // immediate Live Sort behavior instead of animating the ordering itself.
  const cpuValue = row => Number.parseFloat(row.cpu) || 0;
  const nextCpuValue = row => Number.parseFloat(row.nextCpu ?? row.cpu) || 0;
  const currentOrder = [...rows].sort((a, b) => cpuValue(b) - cpuValue(a));
  const nextOrder = [...rows].sort((a, b) => nextCpuValue(b) - nextCpuValue(a));
  const currentRank = new Map(currentOrder.map((row, index) => [row.pid, index]));
  const nextRank = new Map(nextOrder.map((row, index) => [row.pid, index]));
  const loopRows = animated ? [...nextOrder, ...nextOrder.slice(0, visibleRows)] : currentOrder.slice(0, visibleRows);
  const rowMarkup = loopRows.map((row, index) => {
    const rowY = rowsTop + index * rowH;
    const rankShift = ((currentRank.get(row.pid) ?? index) - (nextRank.get(row.pid) ?? index)) * rowH;
    const cpuOpacity = Math.min(.23, row.cpuHeat);
    const memOpacity = Math.min(.23, row.memHeat);
    const cpuAlt = row.nextCpu ?? row.cpu;
    const memAlt = row.nextMemory ?? row.memory;
    const cpuNextOpacity = Math.min(.23, Math.max(.035, cpuOpacity + Math.sign(Number.parseFloat(cpuAlt) - Number.parseFloat(row.cpu)) * .025));
    const memNextOpacity = Math.min(.23, Math.max(.035, memOpacity + Math.sign(Number.parseFloat(memAlt) - Number.parseFloat(row.memory)) * .02));
    const heatTransition = (from, to) => animated
      ? `<animate attributeName="fill" values="${to};${to};${from};${from};${to}" keyTimes="0;.46;.50;.96;1" calcMode="discrete" dur="2.4s" repeatCount="indefinite"/>`
      : '';
    const rankTransition = animated && rankShift !== 0
      ? `<animateTransform attributeName="transform" type="translate" values="0 0;0 0;0 ${rankShift};0 ${rankShift};0 0" keyTimes="0;.46;.50;.96;1" calcMode="discrete" dur="2.4s" repeatCount="indefinite"/>`
      : '';
    return `<g>${rankTransition}
      <rect x="${xs[0]}" y="${rowY}" width="${totalW}" height="${rowH}" fill="${C.card}"/>
      <rect x="${xs[2]}" y="${rowY}" width="${widths[2]}" height="${rowH}" fill="${heatFill(cpuOpacity)}">${heatTransition(heatFill(cpuOpacity), heatFill(cpuNextOpacity))}</rect>
      <rect x="${xs[3]}" y="${rowY}" width="${widths[3]}" height="${rowH}" fill="${heatFill(memOpacity)}">${heatTransition(heatFill(memOpacity), heatFill(memNextOpacity))}</rect>
      <line x1="${xs[0]}" y1="${rowY + rowH}" x2="${xs[0] + totalW}" y2="${rowY + rowH}" stroke="${C.border}" stroke-width=".8"/>
      ${processIcon(row.icon, xs[0] + 6, rowY + 6)}
      ${text(row.name, xs[0] + 33, rowY + 19, 12, C.foreground, 500)}
      ${text(row.pid, xs[1] + widths[1] - 8, rowY + 19, 11.5, C.muted, 450, 'text-anchor="end" font-variant-numeric="tabular-nums"')}
      ${sampledText(row.cpu, cpuAlt, xs[2] + widths[2] - 8, rowY + 19, 12, C.foreground, 550, 'text-anchor="end" font-variant-numeric="tabular-nums"', animated)}
      ${sampledText(row.memory, memAlt, xs[3] + widths[3] - 8, rowY + 19, 11.5, C.foreground, 500, 'text-anchor="end" font-variant-numeric="tabular-nums"', animated)}
      ${text(row.vt, xs[4] + widths[4] - 8, rowY + 19, 11.5, C.muted, 450, 'text-anchor="end"')}
    </g>`;
  }).join('');
  svg += `<defs><clipPath id="process-row-clip"><rect x="${xs[0]}" y="${rowsTop}" width="${totalW}" height="${visibleRows * rowH}"/></clipPath></defs>`;
  svg += `<g clip-path="url(#process-row-clip)">${animated
    ? `<g><animateTransform attributeName="transform" type="translate" values="0 0;0 -${rows.length * rowH}" dur="28s" repeatCount="indefinite" calcMode="linear"/>${rowMarkup}</g>`
    : rowMarkup}</g>`;

  for (let i = 0; i < widths.length - 1; i += 1) {
    svg += `<line x1="${xs[i + 1]}" y1="${y}" x2="${xs[i + 1]}" y2="${footY}" stroke="${C.grid}"/>`;
  }
  svg += `<rect x="${mainX}" y="${footY}" width="${mainW}" height="24" fill="${C.card}"/>`;
  svg += `<line x1="${mainX}" y1="${footY}" x2="${mainX + mainW}" y2="${footY}" stroke="${C.border}"/>`;
  svg += text('665 of 665 processes', mainX + 10, footY + 16, 10.5, C.muted, 450, 'font-variant-numeric="tabular-nums"');
  svg += text('Preview sample · 19 ms', mainX + mainW - 10, footY + 16, 10.5, C.muted, 450, 'text-anchor="end" font-variant-numeric="tabular-nums"');
  return { svg, height: headerH + visibleRows * rowH + 24 };
}

function shortcut(x, y, keyLabel, action) {
  const width = Math.max(30, Math.ceil(keyLabel.length * 5.3 + 20));
  return `<rect x="${x}" y="${y - 13}" width="${width}" height="18" rx="3" fill="${C.inset}" stroke="${C.border}"/>
    ${text(keyLabel, x + width / 2, y, 10.5, C.muted, 500, 'text-anchor="middle"')}
    ${text(action, x + width + 10, y, 11, C.muted, 450)}`;
}

function inspector(x, y, width, height) {
  let svg = `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${C.card}"/>
    <line x1="${x}" y1="${y}" x2="${x}" y2="${y + height}" stroke="${C.border}"/>`;
  svg += text('Inspector', x + 14, y + 24, 12.5, C.foreground, 600);
  svg += `<rect x="${x + width - 35}" y="${y + 8}" width="24" height="24" rx="4" fill="none"/>`;
  svg += icon('close', x + width - 23, y + 20, C.quiet, 14);
  svg += icon('pointer', x + 18, y + 65, C.quiet, 17);
  svg += text('No process selected', x + 14, y + 96, 12.5, C.foreground, 600);
  svg += text('Select a row to inspect its usage, image', x + 14, y + 117, 11.5, C.muted, 400);
  svg += text('and process tree.', x + 14, y + 134, 11.5, C.muted, 400);
  svg += shortcut(x + 14, y + 166, '↑ ↓', 'Move');
  svg += shortcut(x + 14, y + 190, 'Enter', 'Inspect');
  svg += shortcut(x + 14, y + 214, 'Del', 'End task');
  svg += shortcut(x + 14, y + 238, 'Ctrl B', 'Hide panel');
  return svg;
}

function statusbar(appW, appH, compact, animated) {
  const y = appH - 24;
  const right = appW - 10;
  const sidebarW = 46;
  let svg = `<rect x="${sidebarW}" y="${y}" width="${appW - sidebarW}" height="24" fill="${C.header}"/>
    <line x1="${sidebarW}" y1="${y}" x2="${appW}" y2="${y}" stroke="${C.border}"/>`;
  svg += `<circle cx="${sidebarW + 12}" cy="${y + 12}" r="3" fill="${C.success}"/>`;
  svg += text('Browser preview · simulated', sidebarW + 21, y + 16, 10.5, C.muted, 450);
  if (compact) {
    svg += sampledText('CPU 35.8%', 'CPU 36.1%', 215, y + 16, 10.5, C.muted, 450,
      'font-variant-numeric="tabular-nums"', animated);
    svg += sampledText('Memory 68.7%', 'Memory 68.8%', 305, y + 16, 10.5, C.muted, 450,
      'font-variant-numeric="tabular-nums"', animated);
  } else {
    svg += sampledText('CPU 35.8%', 'CPU 36.1%', appW - 450, y + 16, 10.5, C.muted, 450,
      'font-variant-numeric="tabular-nums"', animated);
    svg += sampledText('Memory 68.7% · 94.3 / 137 GB', 'Memory 68.8% · 94.4 / 137 GB',
      appW - 320, y + 16, 10.5, C.muted, 450, 'font-variant-numeric="tabular-nums"', animated);
  }
  svg += text('10:27:11', right, y + 16, 10.5, C.muted, 450, 'text-anchor="end" font-variant-numeric="tabular-nums"');
  return svg;
}

function appWindow({ x, y, width, height, compact, animated }) {
  const sidebarW = 46;
  const topH = 41;
  const statusH = 24;
  const inspectorW = compact ? 0 : 266;
  const mainX = sidebarW;
  const mainW = width - sidebarW - inspectorW;
  const centerY = topH;
  const centerH = height - topH - statusH;
  const pane = paneHeader(mainX, mainW, centerY, compact);
  const paneY = centerY + pane.height;
  const visibleRows = compact ? 11 : 7;
  const table = drawTable(mainX, mainW, paneY, ROWS, visibleRows, animated);
  const inspectorY = topH;
  const inspectorH = centerH;
  return `<g transform="translate(${x} ${y})">
    <rect x="0" y="0" width="${width}" height="${height}" rx="7" fill="${C.card}" stroke="${C.border}"/>
    <g clip-path="url(#task-window-clip)">
      ${nav(height, animated)}
      <rect x="${sidebarW}" y="0" width="${width - sidebarW}" height="${topH}" fill="${C.header}"/>
      <line x1="${sidebarW}" y1="${topH}" x2="${width}" y2="${topH}" stroke="${C.border}"/>
      ${text('Processes', sidebarW + 14, 26, 13, C.foreground, 600)}
      ${toolbar(width, compact)}
      ${pane.svg}
      ${table.svg}
      ${!compact ? inspector(width - inspectorW, inspectorY, inspectorW, inspectorH) : ''}
      ${statusbar(width, height, compact, animated)}
    </g>
    <rect x=".5" y=".5" width="${width - 1}" height="${height - 1}" rx="6.5" fill="none" stroke="${C.border}" pointer-events="none"/>
  </g>`;
}

function desktop(animated) {
  const width = 1176;
  const height = 370;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title description">
  <title id="title">Task — Processes</title>
  <desc id="description">A close product preview of Task's Processes workspace in the default Task Dark palette. Chrome, Edge, ChatGPT, Docker, Java, Illustrator, Node.js, Photoshop, T3 Code, Voicemeeter, Windows Explorer, and Task icons appear beside process rows. Rows without a supplied application mark use Task's FileCog fallback. Names, PIDs, usage values, and sample count are illustrative browser-preview data.${animated ? ' The CPU-sorted process viewport scrolls continuously. The Live Sort selection re-ranks rows at the same time CPU and memory samples update. The CPU header displays a recent history trace.' : ' This reduced-motion version keeps rows and values still. The CPU header displays a recent history trace.'}</desc>
  ${defs(width, height)}
  ${appWindow({ x: 0, y: 0, width, height, compact: false, animated })}
</svg>\n`;
}

function mobile(animated) {
  const width = 688;
  const height = 524;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title description">
  <title id="title">Task — Processes, compact view</title>
  <desc id="description">A compact Task Processes workspace in the default Task Dark palette, with a narrow command bar, process table, authentic software icons, and simulated sample readings.${animated ? ' The CPU-sorted process viewport scrolls and re-ranks rows in sync with CPU and memory sample updates.' : ' This reduced-motion version keeps rows and values still.'}</desc>
  ${defs(width, height)}
  ${appWindow({ x: 0, y: 0, width, height, compact: true, animated })}
</svg>\n`;
}

mkdirSync(outDir, { recursive: true });
const files = {
  'task-hero.svg': desktop(true),
  'task-hero-still.svg': desktop(false),
  'task-hero-mobile.svg': mobile(true),
  'task-hero-mobile-still.svg': mobile(false),
};

for (const [name, svg] of Object.entries(files)) {
  const file = path.join(outDir, name);
  const normalized = svg.replace(/^[\t ]+$/gm, '').trimEnd() + '\n';
  writeFileSync(file, normalized);
  console.log(`${name}  ${Buffer.byteLength(normalized)} bytes`);
}
