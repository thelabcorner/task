import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const port = Number(process.env.TASK_READINESS_PORT || 1435);
const url = process.env.TASK_PREVIEW_URL || `http://127.0.0.1:${port}`;
const server = process.env.TASK_PREVIEW_URL ? null : spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  "--host", "127.0.0.1", "--port", String(port), "--strictPort",
], { cwd: resolve("."), stdio: "ignore", windowsHide: true });

let browser;
try {
  let available = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(url);
      if (response.ok) { available = true; break; }
    } catch { /* wait for Vite */ }
    await new Promise(done => setTimeout(done, 100));
  }
  if (!available) throw new Error("Frontend dev server failed at " + url);

  const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edgePath = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  const browserPath = process.env.TASK_BROWSER_PATH || (existsSync(chromePath) ? chromePath : edgePath);
  browser = await chromium.launch({
    executablePath: browserPath,
    headless: true,
    args: ["--no-first-run", "--disable-extensions"],
  });

  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(30_000);
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    const rows = [{
      pid: 1800, parentPid: null, startedAt: 1760000000, creationTicks: "133700000000000000",
      name: "explorer.exe", executable: "C:\\Windows\\explorer.exe", cpu: 1.2,
      memory: 21_000_000, virtualMemory: 91_000_000, readBytesPerSec: 100,
      writtenBytesPerSec: 900, readBytesTotal: 0, writtenBytesTotal: 0,
    }];
    const snapshot = {
      sequence: 5, capturedAt: Date.now(), durationMs: 3, logicalCpus: 8,
      cpu: 8, totalMemory: 16 * 1024 ** 3, usedMemory: 4 * 1024 ** 3,
      processCount: rows.length, rows, readBytesPerSec: 500, writtenBytesPerSec: 250,
    };
    const emptyStart = new URLSearchParams(location.search).has("emptyStart");
    if (emptyStart) localStorage.setItem("task.workspace.v1", JSON.stringify({version:1, preferences:{view:"processes", intervalMs:5000}}));
    const state = { mode: emptyStart ? "empty" : "pending", pendingSnapshot: null, calls: [], polls: [] };
    window.__taskReadiness = state;
    window.__releaseTaskSnapshot = () => {
      state.mode = "ready";
      const resolveSnapshot = state.pendingSnapshot;
      state.pendingSnapshot = null;
      resolveSnapshot?.({ kind: "full", data: snapshot });
    };
    window.__failTaskSampler = () => { state.mode = "error"; };

    let nextCallback = 1000;
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => nextCallback++,
      invoke: async (command, args = {}) => {
        if (command === "notify_task_ready" || command === "notify_task_not_ready") {
          state.calls.push({ command, at: Date.now() });
          return true;
        }
        if (command === "plugin:event|listen") return nextCallback++;
        if (command === "plugin:event|unlisten") return null;
        switch (command) {
          case "get_process_snapshot_delta":
            state.polls.push(Date.now());
            if (state.mode === "empty") return null;
            if (state.mode === "pending") {
              return new Promise(resolveSnapshot => { state.pendingSnapshot = resolveSnapshot; });
            }
            if (state.mode === "error") throw new Error("mock native sampler unavailable");
            return { kind: "full", data: { ...snapshot, sequence: Math.max(snapshot.sequence, args.sequence || 0) + 1 } };
          case "get_snapshot_since":
            if (state.mode === "error") throw new Error("mock native sampler unavailable");
            return snapshot;
          case "get_task_manager_replacement_status":
            return { enabled: false, effective: false, broken: false, details: "Disabled" };
          case "get_graph_history_since":
          case "get_history_since":
          case "get_agent_activity":
            return [];
          case "list_ports":
            return { sequence: 1, capturedAt: Date.now(), durationMs: 1, error: null, entries: [], audit: null };
          case "get_archive_status":
            return { enabled: false, frames: 0, bytes: 0, sessions: 0, dropped: 0, path: null };
          case "get_agent_connection":
            return { enabled: false, pipeName: null, sessionToken: null, readOnly: true,
              persistentPairingAvailable: false, mcpExecutablePath: null };
          default:
            return null;
        }
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      registerListener: () => {},
      unregisterListener: () => {},
    };
  });

  await page.goto(url, { waitUntil: "commit", timeout: 30_000 });
  await page.getByRole("heading", { name: "Processes", exact: true }).waitFor();
  await page.waitForFunction(() => window.__taskReadiness.calls
    .some(call => call.command === "notify_task_not_ready"));
  assert.equal(await page.evaluate(() => window.__taskReadiness.calls
    .filter(call => call.command === "notify_task_ready").length), 0,
  "a painted shell without a native snapshot must not acknowledge readiness");

  await page.evaluate(() => window.__releaseTaskSnapshot());
  await page.locator(".process-row").first().waitFor();
  await page.waitForFunction(() => window.__taskReadiness.calls
    .filter(call => call.command === "notify_task_ready").length === 1, null, { timeout: 5_000 });
  await page.waitForFunction(() => window.__taskReadiness.calls
    .filter(call => call.command === "notify_task_ready").length >= 2, null, { timeout: 8_000 });

  await page.evaluate(() => window.__failTaskSampler());
  await page.waitForFunction(() => window.__taskReadiness.calls
    .filter(call => call.command === "notify_task_not_ready").length >= 2, null, { timeout: 5_000 });
  const readyCountAtFailure = await page.evaluate(() => window.__taskReadiness.calls
    .filter(call => call.command === "notify_task_ready").length);
  await page.waitForTimeout(6_000);
  const readyCountAfterFailure = await page.evaluate(() => window.__taskReadiness.calls
    .filter(call => call.command === "notify_task_ready").length);
  assert.equal(readyCountAfterFailure, readyCountAtFailure,
    "sampler failure must stop future ready heartbeats");
  assert.deepEqual(pageErrors, [], "readiness states must not break the renderer");

  const notReadyCalls = await page.evaluate(() => window.__taskReadiness.calls
    .filter(call => call.command === "notify_task_not_ready").length);
  // The real native API returns null until its first publication. Even with a
  // saved five-second refresh interval, this must not delay the first roster.
  await page.goto(url + "?emptyStart=1", {waitUntil:"commit"});
  await page.waitForFunction(() => window.__taskReadiness?.polls.length >= 2);
  const firstPollGapMs = await page.evaluate(() => window.__taskReadiness.polls[1] - window.__taskReadiness.polls[0]);
  assert(firstPollGapMs < 1000, `startup polling waited ${firstPollGapMs}ms`);
  await page.evaluate(() => window.__releaseTaskSnapshot());
  await page.locator(".process-row").first().waitFor({timeout:2000});
  await page.waitForFunction(() => window.__taskReadiness.calls.some(call => call.command === "notify_task_ready"), null, {timeout:2000});
  assert.deepEqual(pageErrors, [], "fast initial polling must not break the renderer");

  console.log(JSON.stringify({
    kind: "task-ui-readiness-renderer-test",
    passed: true,
    noSnapshotReadyCalls: 0,
    readyCallsBeforeFailure: readyCountAtFailure,
    notReadyCalls,
    firstPollGapMs,
    readyCallsAfterFailure: readyCountAfterFailure,
    pageErrors,
  }, null, 2));
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
}
