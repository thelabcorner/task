// Renderer-level repro for the agent process-focus path (G-18).
//
// The existing ui-smoke mock implements `invoke` but not `transformCallback`, so
// `listen("task-agent-navigate")` rejects and the app's `.catch()` swallows it:
// no browser test has ever exercised the agent focus path. This harness supplies
// the missing event plumbing, dispatches a real `task-agent-navigate` focus
// payload, and records whether the renderer acknowledges it.
//
// It is a diagnosis/regression tool, not a substitute for the native MCP probe.
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const port = Number(process.env.TASK_FOCUS_PORT || 1433);
const url = process.env.TASK_PREVIEW_URL || `http://127.0.0.1:${port}`;
const server = process.env.TASK_PREVIEW_URL ? null : spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  "--host", "127.0.0.1", "--port", String(port), "--strictPort",
], { cwd: resolve("."), stdio: "ignore", windowsHide: true });

let available = false;
for (let attempt = 0; attempt < 100; attempt++) {
  try { const response = await fetch(url); if (response.ok) { available = true; break; } }
  catch { /* awaiting server */ }
  await new Promise(done => setTimeout(done, 100));
}
if (!available) { server?.kill(); throw new Error("Frontend dev server failed at " + url); }

const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const browserPath = process.env.TASK_BROWSER_PATH || (existsSync(chrome) ? chrome : edge);
const browser = await chromium.launch({
  executablePath: browserPath, headless: true,
  args: ["--no-first-run", "--disable-extensions"],
});

const TARGET_PID = 1800;
const TARGET_TICKS = "133700000000000000";
const TARGET_STARTED = 1760000000;
const REQUEST_ID = 424242;
const consoleLines = [];
let result = { ok: false };

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  page.on("console", message => consoleLines.push(message.type() + ": " + message.text()));
  page.on("pageerror", error => consoleLines.push("pageerror: " + error.message));

  await page.addInitScript(({ pid, ticks, started }) => {
    const rows = [
      { pid, name: "explorer.exe", parentPid: null, startedAt: started,
        creationTicks: ticks, executable: "C:\\Windows\\explorer.exe",
        cpu: 1.2, memory: 21_000_000, virtualMemory: 91_000_000,
        readBytesPerSec: 100, writtenBytesPerSec: 900 },
    ];
    const snapshot = {
      sequence: 5, capturedAt: Date.now(), durationMs: 3, logicalCpus: 24,
      cpu: 8, totalMemory: 128 * 1024 ** 3, usedMemory: 19 * 1024 ** 3,
      processCount: rows.length, rows, readBytesPerSec: 500, writtenBytesPerSec: 250,
    };
    window.__acks = [];
    window.__consoleDebug = [];
    // Frozen-pipe switch for Scenario C: while true, snapshot polls never
    // resolve, so the resolver effect can never re-run with new data.
    let pollsFrozen = false;
    window.__setPollFrozen = (value) => { pollsFrozen = Boolean(value); };
    const callbacksById = new Map();
    const handlersByEvent = new Map();
    let nextId = 1000;

    window.__TAURI_INTERNALS__ = {
      // The missing piece: `listen()` resolves its handler through this.
      transformCallback: (callback) => {
        const id = nextId++;
        callbacksById.set(id, callback);
        return id;
      },
      invoke: async (command, args = {}) => {
        if (command === "plugin:event|listen") {
          const handler = callbacksById.get(args.handler);
          if (handler) handlersByEvent.set(args.event, handler);
          return nextId++;
        }
        if (command === "plugin:event|unlisten") return null;
        if (command === "agent_ack_focus" || command === "agent_ack_view") {
          window.__acks.push({ command, args });
          return null;
        }
        switch (command) {
          case "get_process_snapshot_delta":
            if (pollsFrozen) return new Promise(() => {});
            return { kind: "full", data: { ...snapshot, sequence: Math.max(5, args.sequence || 0) + 1 } };
          case "get_snapshot_since":
            if (pollsFrozen) return new Promise(() => {});
            return { ...snapshot, sequence: Math.max(5, args.sequence || 0) + 1 }; 
          case "get_agent_connection":
            return { enabled: true, pipeName: "\\\\.\\pipe\\mock", sessionToken: null,
              readOnly: true, persistentPairingAvailable: false,
              mcpExecutablePath: "C:\\Program Files\\Task\\task-mcp.exe" };
          case "get_agent_activity": return [];
          case "list_ports": return { sequence: 1, capturedAt: Date.now(), durationMs: 1,
            error: null, entries: [], audit: null };
          case "get_archive_status":
            return { enabled: false, frames: 0, bytes: 0, sessions: 0, dropped: 0, path: null };
          default: return null;
        }
      },
    };

    // Dispatch exactly what `emit_to("main","task-agent-navigate", event)` delivers.
    window.__dispatchAgentFocus = (payload) => {
      const handler = handlersByEvent.get("task-agent-navigate");
      if (!handler) throw new Error("task-agent-navigate listener never registered");
      handler({ event: "task-agent-navigate", id: 1, payload });
      return true;
    };
  }, { pid: TARGET_PID, ticks: TARGET_TICKS, started: TARGET_STARTED });

  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => document.querySelectorAll(".process-row").length > 0, null, { timeout: 20000 });

  const listenerRegistered = await page.evaluate(() => {
    try {
      return window.__dispatchAgentFocus === typeof window.__dispatchAgentFocus;
    } catch { return false; }
  });

  const dispatched = await page.evaluate(({ requestId, pid, ticks }) => {
    try {
      return window.__dispatchAgentFocus({
        requestId, view: "processes",
        focus: { pid, creationTicks: ticks },
        minimumSequence: 1,
      });
    } catch (error) {
      return "ERROR: " + error.message;
    }
  }, { requestId: REQUEST_ID, pid: TARGET_PID, ticks: TARGET_TICKS });

  let ack = null;
  try {
    await page.waitForFunction(
      (id) => window.__acks.some(entry => entry.command === "agent_ack_focus" && entry.args.requestId === id),
      REQUEST_ID, { timeout: 6000 });
    ack = await page.evaluate((id) => window.__acks.find(
      entry => entry.command === "agent_ack_focus" && entry.args.requestId === id), REQUEST_ID);
  } catch { ack = null; }

  // Scenario B: the same focus payload WITHOUT `minimumSequence`.
  // The bridge always sends this field today, but the renderer previously
  // discarded an agent focus request entirely when it was absent - a silent
  // drop that leaves the request `pending` upstream with no rejection to see.
  const REQUEST_ID_NO_MIN = REQUEST_ID + 1;
  const dispatchedNoMin = await page.evaluate(({ requestId, pid, ticks }) => {
    try {
      return window.__dispatchAgentFocus({
        requestId, view: "processes",
        focus: { pid, creationTicks: ticks },
      });
    } catch (error) {
      return "ERROR: " + error.message;
    }
  }, { requestId: REQUEST_ID_NO_MIN, pid: TARGET_PID, ticks: TARGET_TICKS });

  let ackNoMin = null;
  try {
    await page.waitForFunction(
      (id) => window.__acks.some(entry => entry.command === "agent_ack_focus" && entry.args.requestId === id),
      REQUEST_ID_NO_MIN, { timeout: 6000 });
    ackNoMin = await page.evaluate((id) => window.__acks.find(
      entry => entry.command === "agent_ack_focus" && entry.args.requestId === id), REQUEST_ID_NO_MIN);
  } catch { ackNoMin = null; }

  // Scenario C: focus with an unreachable minimumSequence floor AND a frozen
  // snapshot pipe. The mock snapshot sits at a low sequence, and from here on
  // no poll resolves: `get_process_snapshot_delta` and `get_snapshot_since`
  // hang forever, so `snapshot` state can never advance and the resolver effect
  // can never re-run with new data. Without a wall-clock fallback the request
  // stays "waiting" forever - this is the INTERMITTENT-NO-ACK shape observed
  // in the native probe (suspended/minimized/unfocused poller). The bridge
  // sends the field today, but the failure mode is identical to dropping it.
  // Only a timer outside the snapshot dependency can terminate this request,
  // and it must fire exactly once.
  const REQUEST_ID_STALE = REQUEST_ID + 2;
  await page.evaluate(() => window.__setPollFrozen(true));
  const dispatchedStale = await page.evaluate(({ requestId, pid, ticks }) => {
    try {
      return window.__dispatchAgentFocus({
        requestId, view: "processes",
        focus: { pid, creationTicks: ticks },
        minimumSequence: 9007199254740991,
      });
    } catch (error) {
      return "ERROR: " + error.message;
    }
  }, { requestId: REQUEST_ID_STALE, pid: TARGET_PID, ticks: TARGET_TICKS });

  let ackStale = null;
  try {
    await page.waitForFunction(
      (id) => window.__acks.some(entry => entry.command === "agent_ack_focus" && entry.args.requestId === id),
      REQUEST_ID_STALE, { timeout: 6000 });
    ackStale = await page.evaluate((id) => window.__acks.find(
      entry => entry.command === "agent_ack_focus" && entry.args.requestId === id), REQUEST_ID_STALE);
  } catch { ackStale = null; }
  // Settle past any second fire, then count: the watchdog must ack exactly once.
  await new Promise(done => setTimeout(done, 2500));
  const ackStaleCount = await page.evaluate((id) => window.__acks.filter(
    entry => entry.command === "agent_ack_focus" && entry.args.requestId === id).length,
  REQUEST_ID_STALE);
  await page.evaluate(() => window.__setPollFrozen(false));

  const state = await page.evaluate(() => ({
    acks: window.__acks,
    rows: document.querySelectorAll(".process-row").length,
    selectedAria: document.querySelectorAll('.process-row[aria-selected="true"]').length,
    selectedClass: document.querySelectorAll(".process-row.selected, .process-row[data-selected='true']").length,
    queryValue: document.querySelector('input[type="search"], input[placeholder*="Search"], input[aria-label*="search" i]')?.value ?? null,
    inspectorOpen: Boolean(document.querySelector('[role="complementary"][aria-label="Selected process details"]')),
  }));

  result = {
    kind: "task-agent-focus-renderer-repro",
    target: { pid: TARGET_PID, creationTicks: TARGET_TICKS },
    dispatched,
    ackReceived: Boolean(ack),
    ack: ack?.args ?? null,
    dispatchedNoMinimumSequence: dispatchedNoMin,
    ackReceivedNoMinimumSequence: Boolean(ackNoMin),
    ackNoMinimumSequence: ackNoMin?.args ?? null,
    ackReceivedStaleSequence: Boolean(ackStale),
    ackStaleSequence: ackStale?.args ?? null,
    ackStaleCount,
    rendererState: state,
    console: consoleLines.slice(-40),
    verdict: (ack && ackNoMin && ackStale && ackStaleCount === 1) ? "ACK-FIRED" : "ACK-RESOLUTION-RESIDUAL",
  };
  result.ok = Boolean(ack) && Boolean(ackNoMin) && Boolean(ackStale) && ackStaleCount === 1;
} finally {
  await browser.close().catch(() => {});
  if (server) server.kill();
}

console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
