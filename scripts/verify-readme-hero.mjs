// Verifies the README hero assets in assets/:
//   - all four variants exist and stay under a 600 KB per-image budget
//   - no <script> and no external resources (only the SVG xmlns URI)
//   - animated variants contain SMIL animation; stills contain none
//   - image-mode playback: in installed Chrome, an <img> of each animated
//     hero changes between two samples 1.6s apart, while each still is
//     identical across the same samples (reduced-motion contract)
//
// Screenshots are written to the ignored artifacts/readme-hero/ directory.
//
// Run: node scripts/verify-readme-hero.mjs
// Set TASK_BROWSER_PATH to override the Chrome/Edge executable used.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUDGET_BYTES = 600 * 1024;

const variants = [
  { file: 'task-hero.svg', animated: true, width: 1200, height: 400 },
  { file: 'task-hero-still.svg', animated: false, width: 1200, height: 400 },
  { file: 'task-hero-mobile.svg', animated: true, width: 720, height: 560 },
  { file: 'task-hero-mobile-still.svg', animated: false, width: 720, height: 560 },
];

for (const v of variants) {
  const filePath = resolve(root, 'assets', v.file);
  assert.ok(existsSync(filePath), `missing assets/${v.file}`);
  const svg = readFileSync(filePath, 'utf8');
  const bytes = Buffer.byteLength(svg);
  assert.ok(bytes <= BUDGET_BYTES, `${v.file} is ${bytes} bytes, over the 600 KB budget`);
  assert.ok(!/<script/i.test(svg), `${v.file} contains a script element`);
  const external = [...svg.matchAll(/https?:\/\/[^\s"'<>]+/g)].map(m => m[0]);
  assert.deepEqual(
    external.filter(u => u !== 'http://www.w3.org/2000/svg'),
    [],
    `${v.file} references external resources: ${external.join(', ')}`,
  );
  const animations = (svg.match(/<animate/g) ?? []).length;
  if (v.animated) assert.ok(animations > 0, `${v.file} has no SMIL animation`);
  else assert.equal(animations, 0, `${v.file} must be static but contains animation`);
  console.log(`ok ${v.file}  ${bytes} bytes  ${animations} animation elements`);
}

const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const browserPath = process.env.TASK_BROWSER_PATH || (existsSync(chrome) ? chrome : edge);
assert.ok(existsSync(browserPath), `no Chrome/Edge at ${browserPath}; set TASK_BROWSER_PATH`);

const outDir = resolve(root, 'artifacts', 'readme-hero');
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  executablePath: browserPath,
  headless: true,
  args: ['--no-first-run', '--disable-extensions'],
});
try {
  for (const v of variants) {
    // Load through a real file page: a file:// <img> subresource is blocked
    // from an about:blank (setContent) origin, which would freeze playback.
    const previewPath = resolve(outDir, `preview-${v.file.replace('.svg', '.html')}`);
    writeFileSync(
      previewPath,
      `<body style="margin:20px;background:#fff"><img src="../../assets/${v.file}">`,
    );
    const page = await browser.newPage({
      viewport: { width: v.width + 40, height: v.height + 40 },
    });
    await page.goto(pathToFileURL(previewPath).href);
    await page.waitForTimeout(300);
    const first = await page.screenshot();
    await page.waitForTimeout(1600);
    const second = await page.screenshot();
    await page.close();
    writeFileSync(resolve(outDir, v.file.replace('.svg', '.png')), second);
    if (v.animated) {
      assert.notDeepEqual(second, first, `${v.file} did not animate between samples in image mode`);
      console.log(`ok ${v.file} animates in image mode (samples differ)`);
    } else {
      assert.deepEqual(second, first, `${v.file} changed between samples; still variant must be static`);
      console.log(`ok ${v.file} is static across samples`);
    }
  }
} finally {
  await browser.close();
}
console.log('README hero verification passed.');
