import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";

// A-lane bounded browser proof for first-visit Performance hydration:
// - native compact history is read before Performance is ever visited
// - 8s minimized cadence keeps its real wall-clock gaps (8 honest samples in
//   the 60s window, not 54 uniformly spaced fabricated samples)
// - the bounded 54-frame history is retained across a hidden/visible cycle
// - no forensic history IPC and no invented Utility zeros are involved.
const origin = "http://127.0.0.1:1484/";
const server = spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  "--host", "127.0.0.1", "--port", "1484", "--strictPort",
], {stdio: "ignore", windowsHide: true});

const BASE = 1_793_524_000_000;
// 44 one-second native frames followed by 10 intentionally 8s-spaced frames.
// The newest frame is BASE + 44_000 + 80_000; the 60s window therefore keeps
// only the last 8 reduced-cadence frames. That is the honest count.
const timestamps = [];
for (let index = 0; index < 44; index++) timestamps.push(BASE + (index + 1) * 1000);
for (let index = 0; index < 10; index++) timestamps.push(BASE + 44_000 + (index + 1) * 8000);
const expectedInWindow = timestamps.filter(time => time >= timestamps.at(-1) - 60_000).length;

let browser;
try {
  let available = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if ((await fetch(origin)).ok) { available = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(available, "A CPU history fixture Vite failed to boot");
  const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser = await chromium.launch({
    executablePath: existsSync(chrome) ? chrome : edge,
    headless: true,
    args: ["--disable-extensions", "--no-first-run"],
  });
  const page = await browser.newPage({viewport: {width: 1400, height: 900}});
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(({timestamps}) => {
    let callback = 0;
    window.__aHistoryCalls = {compact: 0, forensic: 0, delta: 0};
    const history = timestamps.map((capturedAt, index) => {
      const reduced = index >= 44;
      return {
        sequence: index + 1,
        capturedAt,
        cpu: 10 + (index % 11),
        usedMemory: 30e9 + index * 1e7,
        totalMemory: 64e9,
        readBytesPerSec: index * 200,
        writtenBytesPerSec: index * 100,
        logicalCpuUsage: [index % 34, (index * 3) % 69],
        // Utility is deliberately absent on every second measurement to prove
        // that unmeasured history is a gap, not an invented 0%.
        ...(index % 2 === 0 && !reduced ? {cpuUtilityPercent: 20 + index % 40} : {}),
        capturedMonoMs: capturedAt - timestamps[0],
        ...(reduced ? {reducedCadence: true} : {}),
      };
    });
    const newest = timestamps.at(-1);
    const snapshot = {
      sequence: history.length,
      capturedAt: newest,
      capturedMonoMs: newest - timestamps[0],
      durationMs: 8,
      reducedCadence: true,
      totalMemory: 64e9,
      usedMemory: 31e9,
      cpu: 20,
      logicalCpus: 2,
      logicalCpuUsage: [25, 38],
      cpuUtilityPercent: null,
      processCount: 1,
      reportedCpuMhz: 3000,
      cpuBrand: "Simulated A fixture CPU",
      cpuSampleSource: "nt-kernel",
      cpuSampleIntervalMs: 8000,
      readBytesPerSec: 1000,
      writtenBytesPerSec: 400,
      rows: [{
        pid: 2000, parentPid: null, startedAt: 1760000000,
        creationTicks: "134379700000000000", name: "fixture.exe",
        executable: "C:\\fixture.exe", cpu: 1, cpuReady: true, memory: 1024,
        workingSet: 2048, virtualMemory: 4096, readBytesPerSec: 0,
        writtenBytesPerSec: 0, readBytesTotal: 0, writtenBytesTotal: 0,
      }],
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener: () => {}};
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => ++callback,
      unregisterCallback: () => {},
      convertFileSrc: path => path,
      invoke: async (command, args) => {
        if (command === "get_graph_history_since") {
          window.__aHistoryCalls.compact++;
          return history;
        }
        if (command === "get_history_since") {
          window.__aHistoryCalls.forensic++;
          return [];
        }
        if (command === "get_process_snapshot_delta") {
          window.__aHistoryCalls.delta++;
          return (args?.sequence ?? 0) < history.length
            ? {kind: "full", data: snapshot} : null;
        }
        if (command.startsWith("plugin:")) return 0;
        if (command === "get_process_icons") return [];
        return null;
      },
    };
  }, {timestamps});

  await page.goto(origin, {waitUntil: "domcontentloaded"});
  // Hydration must already happen while Processes is the active workspace.
  await page.waitForFunction(() => window.__aHistoryCalls?.compact >= 1, null, {timeout: 10_000});
  const processes = page.getByRole("button", {name: "Processes", exact: true});
  if (await processes.count()) {
    assert.equal(await processes.getAttribute("aria-current"), "page");
  }
  const before = await page.evaluate(() => ({...window.__aHistoryCalls}));
  assert.equal(before.forensic, 0, "first-visit hydration used forensic IPC");

  await page.getByRole("button", {name: "Performance", exact: true}).click();
  await page.locator("canvas.performance-canvas").waitFor({timeout: 10_000});
  await page.waitForFunction(expected => {
    const text = document.querySelector(".performance-graph-axis-foot")?.textContent ?? "";
    return text.includes(expected + " measured samples");
  }, expectedInWindow, {timeout: 10_000});

  const axis = await page.locator(".performance-graph-axis-foot").innerText();
  const stats = await page.locator(".cpu-system-stats").innerText();
  // The bounded buffer retains all 54 measured native frames...
  assert.match(stats, /CPU samples\s*54/);
  // ...while the 60s plot honestly shows only the 8 frames inside that window.
  assert.match(axis, new RegExp(expectedInWindow + " measured samples"));
  assert.match(axis, /60 seconds/);

  // Hidden/visible cycle: the app may suspend polling, then must rehydrate the
  // same native ring without duplicating generations or growing fake samples.
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {configurable: true, get: () => true});
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {configurable: true, get: () => false});
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForFunction(() => window.__aHistoryCalls?.compact >= 2, null, {timeout: 10_000});
  const after = await page.evaluate(() => ({...window.__aHistoryCalls}));
  assert.equal(after.forensic, 0, "restore must not request forensic history");
  const restoredAxis = await page.locator(".performance-graph-axis-foot").innerText();
  assert.match(restoredAxis, new RegExp(expectedInWindow + " measured samples"));
  assert.equal(errors.length, 0, "Browser errors: " + errors.join("; "));
  console.log(JSON.stringify({
    result: "PASS",
    previsitCompactReads: before.compact,
    forensicReads: before.forensic + after.forensic,
    framesRetained: 54,
    reducedCadenceFrames: 10,
    expectedInWindow,
    axis: restoredAxis.replace(/\n/g, " | "),
    errors: errors.length,
  }));
} finally {
  await browser?.close();
  server.kill();
}
