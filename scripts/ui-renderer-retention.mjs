/**
 * Renderer-retention isolation probe (lane A, rc-2026-11-11).
 *
 * QUESTION: lane C measured the WebView2 renderer as private-commit contributor
 * #2 (+47.1 MiB for +400 processes, retained) and attributed it to "process list
 * retention". C's own static bound predicts only ~N x 0.3-0.5 KB for one parsed
 * snapshot (~0.7 MiB at 1400 rows), i.e. ~0.4% of that delta. Something has to
 * resolve the contradiction before anyone edits product code to "fix" it.
 *
 * This probe measures the app's OWN frontend retention as a function of process
 * count, inside the real app, with a forced-GC read of the V8 heap:
 *   - retained JS heap after two forced collections (what the frontend keeps),
 *   - DOM node count (virtualization means this should be flat),
 *   - rows per heap byte, to compare against C's implied 120 KB per process.
 *
 * It is NOT a substitute for C's private-commit procedure (different engine
 * build, JS heap only, no Blink paint/allocator pages). It is a mechanism
 * isolation experiment: if the frontend's retained data is ~1 KB/row, no
 * frontend edit can explain a 120 KB/row renderer delta, and the honest fix is
 * to correct the attribution rather than to churn src/**.
 *
 * USAGE: node scripts/ui-renderer-retention.mjs
 *        (TASK_PREVIEW_URL=http://127.0.0.1:PORT to reuse a server)
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const PORT = Number(process.env.TASK_RETENTION_PORT || 1501);
const url = process.env.TASK_PREVIEW_URL || `http://127.0.0.1:${PORT}`;
const server = process.env.TASK_PREVIEW_URL ? null : spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  "--host", "127.0.0.1", "--port", String(PORT), "--strictPort",
], { cwd: resolve("."), stdio: "ignore", windowsHide: true });

let available = false;
for (let attempt = 0; attempt < 120; attempt++) {
  try { const response = await fetch(url); if (response.ok) { available = true; break; } }
  catch { /* awaiting server startup */ }
  await new Promise(done => setTimeout(done, 100));
}
if (!available) { server?.kill(); throw new Error("Frontend dev server failed to start at " + url); }

const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const browserPath = process.env.TASK_BROWSER_PATH || (existsSync(chrome) ? chrome : edge);
const browser = await chromium.launch({
  executablePath: browserPath, headless: true,
  args: ["--no-first-run", "--disable-extensions", "--js-flags=--expose-gc"],
});

const counts = (process.env.TASK_RETENTION_COUNTS || "300,600,1400,3000")
  .split(",").map(value => Number(value.trim())).filter(Number.isFinite);
const samples = [];
try {
  for (const count of counts) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    await page.goto(`${url}/?processes=${count}`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll(".process-row").length > 0, null, { timeout: 20000 });
    // Let the 1 s sampler publish at least two generations so retained
    // structures include the steady-state (one roster + its derived indexes).
    await page.waitForTimeout(3500);
    const measured = await page.evaluate(() => {
      const memory = performance.memory;
      if (typeof window.gc === "function") { window.gc(); window.gc(); }
      return {
        usedJsHeap: memory?.usedJSHeapSize ?? null,
        totalJsHeap: memory?.totalJSHeapSize ?? null,
        domNodes: document.getElementsByTagName("*").length,
        mountedRows: document.querySelectorAll(".process-row").length,
        footer: document.querySelector(".data-panel-foot")?.textContent?.slice(0, 60) ?? null,
      };
    });
    // Second read after another collection, to prove the number is retained,
    // not just allocated-and-pending.
    await page.waitForTimeout(600);
    const retained = await page.evaluate(() => {
      if (typeof window.gc === "function") { window.gc(); window.gc(); }
      const memory = performance.memory;
      return { usedJsHeap: memory?.usedJSHeapSize ?? null, domNodes: document.getElementsByTagName("*").length };
    });
    samples.push({ count, ...measured, retainedUsedJsHeap: retained.usedJsHeap, retainedDomNodes: retained.domNodes });
    await page.close();
  }
} finally {
  await browser.close();
  server?.kill();
}

const base = samples[0];
const rows = samples.map(sample => ({
  count: sample.count,
  retainedJsMiB: Number((sample.retainedUsedJsHeap / 1048576).toFixed(2)),
  domNodes: sample.retainedDomNodes,
  mountedRows: sample.mountedRows,
  bytesPerProcess: Number(((sample.retainedUsedJsHeap - (base?.retainedUsedJsHeap ?? 0))
    / Math.max(1, sample.count - (base?.count ?? 0))).toFixed(1)),
}));
console.log(JSON.stringify({
  probe: "frontend renderer retention vs process count",
  caveat: "V8 JS heap only (Chrome/Blink), forced GC; not WebView2 private commit and not Blink paint/allocator pages",
  samples: rows,
}, null, 2));
