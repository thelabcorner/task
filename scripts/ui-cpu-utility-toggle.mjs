import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Bounded browser proof for the CPU Time / Utility graph source switch.
// - Time stays the default and keeps the per-core CPU-time matrix.
// - Utility is machine-wide, may exceed 100%, and never shows a per-core label.
// - Sparse Utility history counts only real samples and keeps its gaps.
// - Switching while paused rebinds the frozen snapshot to the selected source.
// - Selecting another resource hides the CPU-only source switch.
// - A history without Utility disables the option instead of selecting NaN/0.
const origin = "http://127.0.0.1:1493/";
const server = spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  "--host", "127.0.0.1", "--port", "1493", "--strictPort",
], {stdio: "ignore", windowsHide: true});

const BASE = 1_793_600_000_000;
const utilityValues = [120, 142.5, null, undefined, 99, 130];

function historyFixture(withUtility) {
  return utilityValues.map((utility, index) => ({
    sequence: index + 1,
    capturedAt: BASE + (index + 1) * 1000,
    cpu: 10 + index * 10,
    usedMemory: 30e9,
    totalMemory: 64e9,
    readBytesPerSec: index * 200,
    writtenBytesPerSec: index * 100,
    logicalCpuUsage: [20 + index, 30 + index],
    capturedMonoMs: (index + 1) * 900,
    reducedCadence: index === 2,
    ...(withUtility && typeof utility === "number"
      ? {cpuUtilityPercent: utility} : {}),
  }));
}

function snapshotFixture(withUtility) {
  return {
    sequence: 6,
    capturedAt: BASE + 6000,
    capturedMonoMs: 5400,
    durationMs: 900,
    reducedCadence: false,
    totalMemory: 64e9,
    usedMemory: 31e9,
    cpu: 60,
    logicalCpus: 2,
    logicalCpuUsage: [30, 45],
    cpuUtilityPercent: withUtility ? 130 : null,
    processCount: 1,
    reportedCpuMhz: 4200,
    cpuBrand: "Simulated toggle fixture CPU",
    cpuSampleSource: "nt-kernel",
    cpuSampleIntervalMs: 900,
    readBytesPerSec: 1000,
    writtenBytesPerSec: 400,
    rows: [{
      pid: 3000, parentPid: null, startedAt: 1760000000,
      creationTicks: "134379700000000000", name: "fixture.exe",
      executable: "C:\\fixture.exe", cpu: 1, cpuReady: true, memory: 1024,
      workingSet: 2048, virtualMemory: 4096, readBytesPerSec: 0,
      writtenBytesPerSec: 0, readBytesTotal: 0, writtenBytesTotal: 0,
    }],
  };
}

async function installFixture(page, withUtility) {
  await page.addInitScript(({history, snapshot}) => {
    let callback = 0;
    window.__cpuToggleCalls = {compact: 0, forensic: 0, delta: 0};
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener: () => {}};
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => ++callback,
      unregisterCallback: () => {},
      convertFileSrc: path => path,
      invoke: async (command, args) => {
        if (command === "get_graph_history_since") {
          window.__cpuToggleCalls.compact++;
          return history;
        }
        if (command === "get_history_since") {
          window.__cpuToggleCalls.forensic++;
          return [];
        }
        if (command === "get_process_snapshot_delta") {
          window.__cpuToggleCalls.delta++;
          return (args?.sequence ?? 0) < history.length
            ? {kind: "full", data: snapshot} : null;
        }
        if (command.startsWith("plugin:")) return 0;
        if (command === "get_process_icons") return [];
        return null;
      },
    };
  }, {history: historyFixture(withUtility), snapshot: snapshotFixture(withUtility)});
}

async function openPerformance(browser, withUtility) {
  const page = await browser.newPage({viewport: {width: 1400, height: 900}});
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await installFixture(page, withUtility);
  await page.goto(origin, {waitUntil: "domcontentloaded"});
  await page.waitForFunction(() => window.__cpuToggleCalls?.compact >= 1, null, {timeout: 10_000});
  await page.getByRole("button", {name: "Performance", exact: true}).click();
  await page.locator("canvas.performance-canvas").waitFor({timeout: 10_000});
  await page.waitForFunction(() =>
    document.querySelector(".performance-graph-axis-foot")?.textContent?.includes("samples"),
    null, {timeout: 10_000});
  return {page, errors};
}

const graph = page => page.locator(".performance-graph");
const heading = page => page.locator(".performance-graph-identity h3");
const axisHead = page => page.locator(".performance-graph-axis-head");
const axisFoot = page => page.locator(".performance-graph-axis-foot");
const timeButton = page => page.getByRole("button", {name: /Show CPU time history/});
const utilityButton = page => page.getByRole("button", {name: /Show CPU utility \(PDH\) history/});
const unavailableUtilityButton = page =>
  page.getByRole("button", {name: /CPU utility \(PDH\) unavailable/});

let browser;
try {
  let available = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if ((await fetch(origin)).ok) { available = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(available, "CPU toggle fixture Vite failed to boot");
  const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser = await chromium.launch({
    executablePath: existsSync(chrome) ? chrome : edge,
    headless: true,
    args: ["--disable-extensions", "--no-first-run"],
  });

  // ---------------------------------------------------------------------
  // Measured Utility exists: >100, sparse, reduced cadence, current value.
  // ---------------------------------------------------------------------
  const {page, errors} = await openPerformance(browser, true);
  assert.equal(await heading(page).innerText(), "CPU utilization");
  assert.equal(await graph(page).getAttribute("data-percent-max"), "100");
  assert.equal(await timeButton(page).getAttribute("aria-pressed"), "true");
  assert.equal(await utilityButton(page).isEnabled(), true,
    "measured Utility samples must enable the source");

  await utilityButton(page).click();
  assert.equal(await heading(page).innerText(), "CPU utility (PDH)");
  assert.equal(await graph(page).getAttribute("data-percent-max"), "143",
    "142.5% Utility must expand the percent ceiling instead of flattening at 100");
  assert.match(await axisHead(page).innerText(), /Peak 143%/);
  assert.match(await axisHead(page).innerText(), /machine-wide; not per logical CPU/);
  assert.match(await axisHead(page).innerText(), /1 reduced-cadence samples/);
  assert.match(await axisFoot(page).innerText(), /4 measured samples/,
    "only the four real Utility readings may be counted");
  assert.equal(await graph(page).getAttribute("data-mode"), "overall");
  assert.equal(await page.locator(".performance-canvas").getAttribute("data-tiles"), "1");

  // Time + per-core focus, then Utility: the machine-wide graph must not keep
  // the "selected logical processor" annotation or a per-core series.
  await timeButton(page).click();
  assert.equal(await heading(page).innerText(), "CPU utilization");
  await page.getByRole("button", {name: /Inspect CPU 0 \(/}).click();
  await page.locator(".performance-graph[data-cpu-focus='0']").waitFor();
  assert.equal(await heading(page).innerText(), "Logical CPU 0");
  await utilityButton(page).click();
  assert.equal(await heading(page).innerText(), "CPU utility (PDH)");
  assert.doesNotMatch(await axisHead(page).innerText(), /selected logical processor/);
  assert.equal(await graph(page).getAttribute("data-mode"), "overall");
  assert.equal(await page.locator(".performance-canvas").getAttribute("data-tiles"), "1");
  // Inspecting a core while Utility is shown returns to measured CPU time.
  await page.getByRole("button", {name: /Inspect CPU 1 \(/}).click();
  await page.locator(".performance-graph[data-cpu-focus='1']").waitFor();
  assert.equal(await heading(page).innerText(), "Logical CPU 1");
  assert.equal(await timeButton(page).getAttribute("aria-pressed"), "true");

  // Pause, then switch sources. The frozen snapshot must rebind; otherwise the
  // Time ceiling (100) would remain under the Utility label (143).
  await page.getByRole("button", {name: "Overall utilization", exact: true}).click();
  await page.locator(".performance-graph[data-mode='overall']:not([data-cpu-focus])").waitFor();
  assert.equal(await heading(page).innerText(), "CPU utilization");
  await page.getByRole("button", {name: "Pause history", exact: true}).click();
  await utilityButton(page).click();
  assert.equal(await heading(page).innerText(), "CPU utility (PDH)");
  assert.equal(await graph(page).getAttribute("data-percent-max"), "143",
    "paused Utility must freeze Utility values, not the previous Time series");
  assert.match(await axisFoot(page).innerText(), /Paused/);
  await timeButton(page).click();
  assert.equal(await heading(page).innerText(), "CPU utilization");
  assert.equal(await graph(page).getAttribute("data-percent-max"), "100",
    "paused Time must freeze Time values when switching back");
  assert.match(await axisFoot(page).innerText(), /Paused/);
  await page.getByRole("button", {name: "Resume history", exact: true}).click();

  // Resource selection: the source switch and Utility series are CPU-only.
  await utilityButton(page).click();
  assert.equal(await heading(page).innerText(), "CPU utility (PDH)");
  await page.locator(".resource-item[title^='Memory']").click();
  assert.equal(await heading(page).innerText(), "Memory utilization");
  assert.equal(await page.getByRole("group", {name: "CPU graph source"}).count(), 0,
    "the CPU source switch must not render for Memory");
  await page.locator(".resource-item[title^='CPU']").click();
  assert.equal(await heading(page).innerText(), "CPU utility (PDH)");
  assert.equal(await utilityButton(page).getAttribute("aria-pressed"), "true",
    "CPU source selection must survive a resource round trip");

  // Unlike a local component state variable, the chosen source survives a
  // complete workspace unmount, the same durability contract as graph layout.
  assert.equal(await page.evaluate(() => JSON.parse(
    localStorage.getItem("task.workspace.v1") || "{}").preferences?.performanceCpuMetric),
    "utility", "the source choice must be committed to workspace preferences");
  await page.getByRole("button", {name: "Processes", exact: true}).first().click();
  await page.getByRole("button", {name: "Performance", exact: true}).first().click();
  await heading(page).waitFor();
  assert.equal(await heading(page).innerText(), "CPU utility (PDH)",
    "source preference must survive unmounting and reopening Performance");
  assert.equal(await utilityButton(page).getAttribute("aria-pressed"), "true");

  assert.equal(errors.length, 0, "Browser errors: " + errors.join("; "));
  await page.close();

  // ---------------------------------------------------------------------
  // No measured Utility channel: the option is disabled, Time remains active.
  // ---------------------------------------------------------------------
  const missing = await openPerformance(browser, false);
  assert.equal(await heading(missing.page).innerText(), "CPU utilization");
  assert.equal(await unavailableUtilityButton(missing.page).isDisabled(), true,
    "missing Utility must not be selectable");
  assert.match(await unavailableUtilityButton(missing.page).getAttribute("title"),
    /No measured Windows PDH % Processor Utility samples yet/);
  assert.equal(await timeButton(missing.page).getAttribute("aria-pressed"), "true");
  assert.equal(await graph(missing.page).getAttribute("data-percent-max"), "100");
  assert.doesNotMatch(await axisHead(missing.page).innerText(), /machine-wide/);
  assert.equal(missing.errors.length, 0, "Browser errors: " + missing.errors.join("; "));
  await missing.page.close();

  console.log(JSON.stringify({
    result: "PASS",
    utilitySamples: utilityValues.filter(value => typeof value === "number").length,
    percentCeiling: 143,
    timeCeiling: 100,
    machineWide: true,
    pauseRebind: true,
    perCoreReturnsToTime: true,
    resourceScoped: true,
    sourcePreferencePersisted: true,
    missingUtilityDisabled: true,
    errors: 0,
  }));
} finally {
  await browser?.close();
  server.kill();
}
