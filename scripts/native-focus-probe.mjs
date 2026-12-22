// Native G-18 root-cause probe.
//
// Launches the source-bound Task exe with a remote-debugging port on an isolated
// profile, attaches over CDP, wraps the Tauri `invoke` bridge to record every
// acknowledgement result (including rejections), enables agent access through the
// app's own command, then drives the real MCP sidecar to issue `task_focus_process`.
//
// This captures the *renterer-side* rejection reason that console.warn now emits,
// which is what the bridge's four confirm_focus guard conditions must be compared
// against. Read-only on the product. No elevation, no installer, no registry.
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const EXE = process.argv[2] ?? "src-tauri/target/rc-20261111-final/release/task.exe";
const OUT = process.argv[3] ?? "artifacts/rc-2026-11-11/native-focus-probe.json";
const PORT = Number(process.env.TASK_CDP_PORT ?? 9229);
const MCP_EXE = resolve("src-tauri/binaries/task-mcp-x86_64-pc-windows-msvc.exe");

const webviewDir = mkdtempSync(join(tmpdir(), "task-focus-probe-"));
const child = spawn(resolve(EXE), [], {
  env: {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: webviewDir,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
  },
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});

const stderrChunks = [];
child.stderr.on("data", chunk => stderrChunks.push(String(chunk)));

const sleep = ms => new Promise(done => setTimeout(done, ms));

async function waitForCdp(timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (response.ok) return await response.json();
    } catch { /* not up yet */ }
    await sleep(300);
  }
  return null;
}

let browser = null;
let report = { kind: "native-focus-probe", startedAt: new Date().toISOString() };
try {
  const version = await waitForCdp();
  if (!version) throw new Error("WebView2 remote-debugging endpoint never came up");

  browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  const context = browser.contexts()[0];
  let page = null;
  for (const candidate of context.pages()) {
    if (!candidate.url().startsWith("devtools://")) { page = candidate; break; }
  }
  if (!page) throw new Error("no application page in the WebView2 context");

  const consoleLines = [];
  page.on("console", message => consoleLines.push(`${message.type()}: ${message.text()}`));

  // Wait for the app to have rendered a process row.
  await page.waitForFunction(() => document.querySelectorAll(".process-row").length > 0,
    null, { timeout: 30000 }).catch(() => {});

  // Wrap the IPC bridge before any acknowledgement can happen. This records the
  // exact result of every agent_ack_* command, including rejections, which is the
  // data the bridge's guard conditions must be checked against.
  await page.evaluate(() => {
    window.__ackLog = [];
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || internals.__wrapped) return;
    const original = internals.invoke;
    internals.invoke = async (command, args) => {
      try {
        const result = await original(command, args);
        if (typeof command === "string" && command.startsWith("agent_")) {
          window.__ackLog.push({ command, args, ok: true, result: result ?? null });
        }
        return result;
      } catch (error) {
        if (typeof command === "string" && command.startsWith("agent_")) {
          window.__ackLog.push({ command, args, ok: false, error: String(error) });
        }
        throw error;
      }
    };
    internals.__wrapped = true;
  });

  // Enable agent access through the app's own command (no UIA needed).
  const connection = await page.evaluate(async () => {
    await window.__TAURI_INTERNALS__.invoke("set_agent_connection", { enabled: true });
    return window.__TAURI_INTERNALS__.invoke("get_agent_connection");
  });

  report.connection = {
    enabled: connection?.enabled ?? null,
    pipeName: connection?.pipeName ?? null,
    hasToken: typeof connection?.sessionToken === "string" && connection.sessionToken.length > 0,
  };

  if (!connection?.pipeName || !connection?.sessionToken) {
    throw new Error("agent access did not enable: " + JSON.stringify(report.connection));
  }

  // Drive the real MCP sidecar so `task_focus_process` is issued by the shipped
  // agent surface, not by a synthetic call.
  const sampleOut = OUT.replace(/\.json$/, "-mcp.json");
  const sampler = spawn(process.execPath, [resolve("scripts/lane-d-mcp-sample.mjs"), sampleOut], {
    env: {
      ...process.env,
      TASK_MCP_EXE: MCP_EXE,
      TASK_MCP_PIPE: connection.pipeName,
      TASK_MCP_TOKEN: connection.sessionToken,
      LANE_D_GAP_MS: "3000",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let samplerOut = "";
  sampler.stdout.on("data", chunk => { samplerOut += String(chunk); });
  sampler.stderr.on("data", chunk => { samplerOut += String(chunk); });
  await new Promise(done => sampler.on("exit", done));

  await sleep(1500);
  const ackLog = await page.evaluate(() => window.__ackLog ?? []);
  const domState = await page.evaluate(() => ({
    selectedAria: document.querySelectorAll('.process-row[aria-selected="true"]').length,
    searchValue: document.querySelector('input[type="search"], input[placeholder*="Search"]')?.value ?? null,
  }));

  report.ackLog = ackLog;
  report.rejections = ackLog.filter(entry => !entry.ok);
  report.domState = domState;
  report.console = consoleLines.filter(line => /agent|ack|focus/i.test(line)).slice(-30);
  report.samplerOutputTail = samplerOut.split(/\r?\n/).filter(Boolean).slice(-8);
  report.stderrTail = stderrChunks.join("").split(/\r?\n/).filter(Boolean).slice(-10);
  report.verdict = report.rejections.length
    ? "ACK-REJECTED"
    : (ackLog.some(entry => entry.command === "agent_ack_focus") ? "ACK-ACCEPTED" : "NO-ACK-EMITTED");
} catch (error) {
  report.error = String(error);
  report.verdict = report.verdict ?? "PROBE-FAILED";
} finally {
  try { await browser?.close(); } catch { /* already gone */ }
  try { child.kill(); } catch { /* already gone */ }
  writeFileSync(OUT, JSON.stringify(report, null, 2));
}

console.log(JSON.stringify(report, null, 2));
process.exit(report.verdict === "PROBE-FAILED" ? 1 : 0);
