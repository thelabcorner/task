// Verifies the README hero assets in assets/:
//   - all four variants exist and stay under a 600 KB per-image budget
//   - no <script> or external resources; no effects in Task's outer UI markup
//     (embedded product logos retain their source artwork)
//   - no monospaced typography
//   - animated variants scroll/update in image mode; stills have no motion
//   - image-mode playback changes the animated variants but not the stills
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
  { file: 'task-hero.svg', animated: true, width: 1176, height: 370 },
  { file: 'task-hero-still.svg', animated: false, width: 1176, height: 370 },
  { file: 'task-hero-mobile.svg', animated: true, width: 688, height: 524 },
  { file: 'task-hero-mobile-still.svg', animated: false, width: 688, height: 524 },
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
  assert.ok(!/<(?:linearGradient|radialGradient|pattern|filter)\b/i.test(svg),
    `${v.file} contains decorative SVG effects`);
  assert.ok(!/(?:ui-)?monospace|SFMono-Regular|Consolas|Menlo/i.test(svg),
    `${v.file} contains monospaced typography`);
  assert.match(svg, /Browser preview · simulated/,
    `${v.file} must identify its sample data as simulated`);
  assert.match(svg, /Live Sort/, `${v.file} must show the selected Live Sort mode`);
  assert.doesNotMatch(svg, /Order held|>Stable</,
    `${v.file} must not show a held-order state while Live Sort is selected`);
  const valueAnimations = (svg.match(/<animate(?=\s)/g) ?? []).length;
  const scrollAnimations = (svg.match(/<animateTransform\b/g) ?? []).length;
  if (v.animated) {
    assert.ok(valueAnimations > 2, `${v.file} must animate sampled values`);
    assert.match(svg, /<animateTransform[^>]*attributeName="transform"[^>]*type="translate"/,
      `${v.file} must move the process viewport`);
    assert.match(svg, /dur="28s"/, `${v.file} must use a slow, readable list cadence`);
    assert.match(svg, /attributeName="d" values="M[^"]+;M[^"]+"[^>]*keyTimes=/,
      `${v.file} must animate the CPU history line itself`);
    assert.match(svg, /attributeName="d" values="M[^"]+;M[^"]+"[^>]*dur="43\.2s"/,
      `${v.file} must use a sampled rolling CPU history`);
    assert.match(svg, /attributeName="opacity"[^>]*dur="2\.4s"/,
      `${v.file} must share a common sample cadence across readings`);
    assert.match(svg, /<animateTransform[^>]*attributeName="transform"[^>]*type="translate"[^>]*keyTimes="0;\.46;\.50;\.96;1"[^>]*calcMode="discrete"[^>]*dur="2\.4s"/,
      `${v.file} must switch row ranks instantly with the sampled values`);
  } else {
    assert.equal(valueAnimations, 0, `${v.file} must not animate sample values`);
    assert.equal(scrollAnimations, 0, `${v.file} must not scroll`);
  }
  console.log(`ok ${v.file}  ${bytes} bytes  ${valueAnimations + scrollAnimations} animation elements`);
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
