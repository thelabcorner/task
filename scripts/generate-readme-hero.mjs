// Generates the four README hero variants in assets/ from one scene:
//   task-hero.svg               desktop, animated (SMIL)
//   task-hero-still.svg         desktop, static (prefers-reduced-motion)
//   task-hero-mobile.svg        mobile, animated (SMIL)
//   task-hero-mobile-still.svg  mobile, static (prefers-reduced-motion)
//
// Provenance: the boot tile and Activity glyph geometry, the 1.45s
// signal-chase timing, and the dash pattern are copied from the production
// boot screen (index.html). The wide telemetry traces extend the
// signal-chase study and the scan beam reuses the oscilloscope study from
// docs/task-loader-motion-studies/. Colors are the boot palettes
// (tile #222226, ink #53bbda). Animation is scriptless SMIL so it plays
// inside an <img> element with no playback runtime, matching the approach
// used by the Phasor and Decarboxulator heroes.
//
// Run: node scripts/generate-readme-hero.mjs
// Verify: node scripts/verify-readme-hero.mjs

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'assets');

const ACTIVITY =
  'M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2';
const INK = '#53bbda';
const FONT =
  "font-family=\"'Segoe UI', system-ui, -apple-system, sans-serif\"";
const MONO =
  'font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"';

// Boot tile generalized from the 64-unit boot geometry in index.html:
// outer tile inset 2.88, inner border inset 4.045, glyph group
// translate(12.1984 12.1984) scale(1.6501333) with stroke-width 1.8.
function bootTile(x, y, size, animated) {
  const s = size / 64;
  const gx = x + 12.1984 * s;
  const gy = y + 12.1984 * s;
  const halo = animated
    ? `<rect x="${x - 10}" y="${y - 10}" width="${size + 20}" height="${size + 20}" rx="${15.65 * s + 6}" fill="none" stroke="${INK}" stroke-width="2.5" opacity="0"><animate attributeName="opacity" values="0;0.45;0" keyTimes="0;0.16;1" calcMode="linear" dur="3.8s" repeatCount="indefinite"/></rect>`
    : `<rect x="${x - 10}" y="${y - 10}" width="${size + 20}" height="${size + 20}" rx="${15.65 * s + 6}" fill="none" stroke="${INK}" stroke-width="2.5" opacity="0.3"/>`;
  const chase = animated
    ? `<path d="${ACTIVITY}" pathLength="100" stroke-dasharray="31 69"><animate attributeName="stroke-dashoffset" values="0;100" dur="1.45s" repeatCount="indefinite"/></path>`
    : `<path d="${ACTIVITY}" pathLength="100" stroke-dasharray="31 69" stroke-dashoffset="58"/>`;
  return [
    halo,
    `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${11.65 * s}" fill="#222226"/>`,
    `<rect x="${x + 1.165 * s}" y="${y + 1.165 * s}" width="${55.91 * s}" height="${55.91 * s}" rx="${10.48 * s}" fill="none" stroke="#fafafa" stroke-opacity="0.12" stroke-width="${2.33 * s}"/>`,
    `<g transform="translate(${gx} ${gy}) scale(${1.6501333 * s})" fill="none" stroke="${INK}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${ACTIVITY}" opacity="0.23"/>${chase}</g>`,
  ].join('\n    ');
}

function packet(d, stroke, width, dash, dur, begin, stillOffset, animated) {
  const anim = animated
    ? `<animate attributeName="stroke-dashoffset" values="0;-100" dur="${dur}" begin="${begin}" repeatCount="indefinite"/>`
    : '';
  const still = animated ? '' : ` stroke-dashoffset="${stillOffset}"`;
  return `<path d="${d}" stroke="${stroke}" stroke-width="${width}" pathLength="100" stroke-dasharray="${dash}"${still}>${anim}</path>`;
}

function node(cx, cy, dur, begin, animated) {
  const anim = animated
    ? `<animate attributeName="opacity" values="0.3;1;0.3" dur="${dur}" begin="${begin}" repeatCount="indefinite"/>`
    : '';
  const still = animated ? '' : ' opacity="0.85"';
  return `<circle cx="${cx}" cy="${cy}" r="5.5" fill="${INK}"${still}>${anim}</circle>`;
}

function beam(height, y, travel, stillX, animated, maskId) {
  const rect = `<rect x="0" y="${y}" width="150" height="${height}" fill="url(#beamGrad)"/>`;
  const open = animated
    ? `<g mask="url(#${maskId})"><animateTransform attributeName="transform" type="translate" values="-220 0;${travel} 0" dur="6.5s" repeatCount="indefinite"/>`
    : `<g mask="url(#${maskId})" transform="translate(${stillX} 0)">`;
  return `${open}${rect}</g>`;
}

function beamMask(id, y, height) {
  return `<mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="${y}" width="1200" height="${height}"><rect x="0" y="${y}" width="1200" height="${height}" fill="url(#${id}Grad)"/><linearGradient id="${id}Grad" gradientUnits="userSpaceOnUse" x1="0" y1="${y}" x2="0" y2="${y + height}"><stop offset="0" stop-color="#000"/><stop offset="0.3" stop-color="#fff"/><stop offset="0.7" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient></mask>`;
}

function defs() {
  return `<defs>
    <pattern id="dots" width="26" height="26" patternUnits="userSpaceOnUse"><circle cx="1.6" cy="1.6" r="1.6" fill="#ffffff" opacity="0.05"/></pattern>
    <linearGradient id="beamGrad" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ffffff" stop-opacity="0"/><stop offset="0.5" stop-color="#ffffff" stop-opacity="0.09"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></linearGradient>
    <linearGradient id="fade" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${INK}" stop-opacity="0"/><stop offset="0.08" stop-color="${INK}" stop-opacity="1"/><stop offset="0.92" stop-color="${INK}" stop-opacity="1"/><stop offset="1" stop-color="${INK}" stop-opacity="0"/></linearGradient>
    <clipPath id="panelClip"><rect x="8" y="8" width="1184" height="384" rx="24"/></clipPath>
    <clipPath id="panelClipM"><rect x="8" y="8" width="704" height="544" rx="24"/></clipPath>
  </defs>`;
}

const DESC =
  'Animated hero derived from the Task boot mark in index.html: the Lucide Activity pulse on its rounded tile runs the canonical 1.45s signal-chase, extended into telemetry traces with travelling packets and an oscilloscope scan beam (see docs/task-loader-motion-studies/). Scriptless SMIL animation; plays inside an img element.';

function desktop(animated) {
  const main =
    'M64 318 H296 L314 304 L344 352 L382 264 L416 308 L438 298 L452 318 H700 L718 304 L748 352 L786 264 L820 308 L842 298 L856 318 H1136';
  const mem =
    'M64 332 H240 L262 318 L288 346 L318 310 L340 334 H620 L644 320 L670 348 L700 312 L724 336 H1136';
  const io =
    'M64 306 H420 L444 296 L470 322 L500 288 L524 312 H900 L924 300 L950 326 L980 292 L1004 314 H1136';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 400" role="img" aria-label="Task. Task Manager for developers. The Task boot mark, an activity pulse on a rounded tile, beside its name, above three telemetry traces with packets of light travelling along them and an oscilloscope scan beam sweeping across.">
  <title>Task — Task Manager for developers</title>
  <desc>${DESC}</desc>
  ${defs()}
  <rect x="8" y="8" width="1184" height="384" rx="24" fill="#18181b"/>
  <rect x="8" y="8" width="1184" height="384" rx="24" fill="url(#dots)"/>
  <rect x="8" y="8" width="1184" height="384" rx="24" fill="none" stroke="#27272a" stroke-width="2"/>
  <g clip-path="url(#panelClip)">
    <text x="1136" y="52" text-anchor="end" ${MONO} font-size="14" letter-spacing="2.5" fill="#71717a">v0.1.0 · WINDOWS</text>
    ${bootTile(64, 88, 168, animated)}
    <text x="284" y="172" ${FONT} font-size="88" font-weight="700" letter-spacing="16" fill="#fafafa">TASK</text>
    <text x="288" y="210" ${FONT} font-size="21" font-weight="600" letter-spacing="6" fill="${INK}">TASK MANAGER FOR DEVELOPERS</text>

    <g fill="none" stroke-linecap="round" stroke-linejoin="round">
      <path d="${io}" stroke="#584a72" stroke-width="2.5" opacity="0.55"/>
      ${packet(io, '#9d8cc4', 3, '10 90', '5.8s', '-2.6s', -12, animated)}
      <path d="${mem}" stroke="#33566e" stroke-width="2.5" opacity="0.6"/>
      ${packet(mem, '#6fb3d8', 3, '12 88', '4.6s', '-1.2s', -55, animated)}
      <path d="${main}" stroke="#2c4a5c" stroke-width="3" opacity="0.9"/>
      <path d="${main}" stroke="url(#fade)" stroke-width="4.5"/>
      ${packet(main, '#a8e3f5', 4.5, '16 84', '3.4s', '0s', -30, animated)}
    </g>
    ${node(382, 264, '2.3s', '0s', animated)}
    ${node(786, 264, '2.3s', '-1.15s', animated)}
    <text x="382" y="246" text-anchor="middle" ${MONO} font-size="13" letter-spacing="2.5" fill="${INK}">CPU</text>
    <text x="300" y="292" text-anchor="middle" ${MONO} font-size="12" letter-spacing="2.5" fill="#6fb3d8">MEMORY</text>
    <text x="64" y="376" ${MONO} font-size="13" letter-spacing="3" fill="#8b929c">TAURI 2 · RUST · WEBVIEW2 · REACT 19</text>
    <text x="500" y="272" text-anchor="middle" ${MONO} font-size="12" letter-spacing="2.5" fill="#9d8cc4">I/O</text>
    ${beamMask('beamMask', 224, 160)}
    ${beam(160, 224, 1280, 742, animated, 'beamMask')}
  </g>
</svg>
`;
}

function mobile(animated) {
  const main =
    'M56 448 H240 L256 436 L282 474 L312 406 L340 440 L356 432 L368 448 H470 L484 436 L508 472 L536 408 L562 440 L578 432 L590 448 H664';
  const faint =
    'M56 428 H300 L322 414 L348 440 L378 404 L404 430 H560 L582 418 L606 444 L632 410 L652 432 H664';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 560" role="img" aria-label="Task. Task Manager for developers. The Task boot mark above its name, with telemetry traces below.">
  <title>Task — Task Manager for developers</title>
  <desc>${DESC}</desc>
  ${defs()}
  <rect x="8" y="8" width="704" height="544" rx="24" fill="#18181b"/>
  <rect x="8" y="8" width="704" height="544" rx="24" fill="url(#dots)"/>
  <rect x="8" y="8" width="704" height="544" rx="24" fill="none" stroke="#27272a" stroke-width="2"/>
  <g clip-path="url(#panelClipM)">
    <text x="664" y="52" text-anchor="end" ${MONO} font-size="14" letter-spacing="2.5" fill="#71717a">v0.1.0 · WINDOWS</text>
    ${bootTile(56, 64, 140, animated)}
    <text x="224" y="140" ${FONT} font-size="80" font-weight="700" letter-spacing="12" fill="#fafafa">TASK</text>
    <text x="228" y="176" ${FONT} font-size="17" font-weight="600" letter-spacing="4" fill="${INK}">TASK MANAGER</text>
    <text x="228" y="202" ${FONT} font-size="17" font-weight="600" letter-spacing="4" fill="${INK}">FOR DEVELOPERS</text>
    <text x="60" y="272" ${MONO} font-size="15" letter-spacing="3" fill="#8b929c">TAURI 2 · RUST · WEBVIEW2 · REACT 19</text>
    <g fill="none" stroke-linecap="round" stroke-linejoin="round">
      <path d="${faint}" stroke="#33566e" stroke-width="2.5" opacity="0.6"/>
      ${packet(faint, '#6fb3d8', 3, '12 88', '4.6s', '-1.2s', -48, animated)}
      <path d="${main}" stroke="#2c4a5c" stroke-width="3" opacity="0.9"/>
      <path d="${main}" stroke="url(#fade)" stroke-width="4.5"/>
      ${packet(main, '#a8e3f5', 4.5, '16 84', '3.4s', '0s', -30, animated)}
    </g>
    ${node(312, 406, '2.3s', '0s', animated)}
    ${node(536, 408, '2.3s', '-1.15s', animated)}
    <text x="312" y="388" text-anchor="middle" ${MONO} font-size="13" letter-spacing="2.5" fill="${INK}">CPU</text>
    <text x="378" y="390" text-anchor="middle" ${MONO} font-size="12" letter-spacing="2.5" fill="#6fb3d8">MEMORY</text>
    ${beamMask('beamMaskM', 360, 160)}
    ${beam(160, 360, 840, 430, animated, 'beamMaskM')}
    <text x="60" y="518" ${MONO} font-size="13" letter-spacing="2" fill="#5b636e">NATIVE SAMPLING · FLIGHT RECORDER · LOCAL MCP</text>
  </g>
</svg>
`;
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
  writeFileSync(file, svg);
  console.log(`${name}  ${Buffer.byteLength(svg)} bytes`);
}
