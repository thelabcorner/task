import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Simulated-native browser acceptance. It proves the dialog's IPC contract and
// keyboard behaviour; it does NOT execute runas/UAC or start a real process.
const origin = "http://127.0.0.1:1487/";
const server = spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  "--host", "127.0.0.1", "--port", "1487", "--strictPort",
], { stdio: "ignore", windowsHide: true });
let browser;
try {
  let available = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(origin)).ok) { available = true; break; } } catch { /* warming up */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(available, "Run new task preview Vite failed to boot");
  const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser = await chromium.launch({
    executablePath: process.env.TASK_BROWSER_PATH || (existsSync(chrome) ? chrome : edge),
    headless: true,
    args: ["--disable-extensions", "--no-first-run"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    let callback = 0;
    window.__taskRunTask = { calls: [], legacyCalls: 0, failNext: false };
    const rows = [{
      pid: 3151, name: "alpha-test.exe", parentPid: null, startedAt: 1760000000,
      creationTicks: "134379700000000151", executable: "C:\\Tests\\alpha-test.exe",
      cpu: 4, cpuReady: true, cpuTimeMs: 2500, cycleCpu: null, memory: 8192,
      workingSet: 16384, virtualMemory: 1048576, readBytesPerSec: 0,
      writtenBytesPerSec: 0, readBytesTotal: 0, writtenBytesTotal: 0,
    }];
    const snapshot = {
      sequence: 25, capturedAt: Date.now(), durationMs: 1, totalMemory: 64e9,
      usedMemory: 20e9, cpu: 10, logicalCpus: 2, processCount: rows.length,
      readBytesPerSec: 0, writtenBytesPerSec: 0, cpuSampleSource: "nt-kernel", rows,
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => ++callback,
      unregisterCallback: () => {},
      convertFileSrc: path => path,
      invoke: async (command, args) => {
        if (command === "get_process_snapshot_delta") {
          return (args?.sequence ?? 0) < 25 ? { kind: "full", data: snapshot } : null;
        }
        if (command === "get_process_icons") return [];
        if (command === "get_graph_history_since") return [];
        if (command === "run_new_task") {
          window.__taskRunTask.legacyCalls++;
          throw new Error("legacy command must not be used by the new dialog");
        }
        if (command === "run_new_task_ex") {
          window.__taskRunTask.calls.push(structuredClone(args));
          if (window.__taskRunTask.failNext) {
            window.__taskRunTask.failNext = false;
            throw new Error("Elevation was cancelled; nothing was started.");
          }
          return { pid: 4321, elevated: Boolean(args?.request?.elevated) };
        }
        if (command.startsWith("plugin:")) return 0;
        return null;
      },
    };
  });
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Processes", exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".process-row").length > 0);
  const trigger = page.getByRole("button", { name: /Run new task/ });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Run new task" });
  await dialog.waitFor();
  const application = dialog.getByRole("combobox", { name: "Open" });
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector(
    '[aria-labelledby="run-task-title"] [role="combobox"]')), true,
    "Initial focus must be in Open");
  assert.equal(await page.evaluate(() => document.getElementById("root")?.hasAttribute("inert")),
    true, "Application background must be inert while the modal is open");
  assert.equal(await page.getByRole("button", { name: "Run", exact: true }).isDisabled(), true);

  // Cancel must not invoke native and must restore focus to the trigger.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await page.evaluate(() => window.__taskRunTask.calls.length)), 0,
    "Cancel must not launch anything");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.includes("Run new task")),
    true, "Focus must return to the Run new task trigger");

  // Keyboard trap and Escape are modal-local; no launch on Escape.
  await trigger.click();
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector(
    '[aria-labelledby="run-task-title"] [role="combobox"]')), true,
    "Tab from the last control must wrap to Open");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.includes("Cancel")),
    true, "Shift+Tab from the first control must wrap to the last control");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await page.evaluate(() => window.__taskRunTask.calls.length)), 0,
    "Escape must not launch anything");

  // Explicit elevation is user-selected and passed as a boolean, never inferred.
  await trigger.click();
  await application.fill("  notepad.exe  ");
  await dialog.getByRole("button", { name: /^Advanced/ }).click();
  await dialog.getByLabel("Arguments").fill('--flag "two words"');
  await dialog.getByLabel("Working directory").fill("  ");
  await dialog.getByLabel(/administrative privileges/).check();
  assert.equal(await dialog.getByRole("button", { name: "Run elevated" }).isVisible(), true);
  await dialog.getByRole("button", { name: "Run elevated" }).click();
  await dialog.waitFor({ state: "hidden" });
  const calls = await page.evaluate(() => structuredClone(window.__taskRunTask.calls));
  assert.deepEqual(calls, [{
    request: {
      executable: "notepad.exe",
      arguments: '--flag "two words"',
      workingDirectory: null,
      elevated: true,
    },
  }], "IPC payload must match the serde camelCase LaunchRequest contract");
  assert.equal(await page.evaluate(() => window.__taskRunTask.legacyCalls), 0,
    "The integrated dialog must use the explicit request command");
  await page.getByText("Elevated task started: notepad.exe · PID 4321").waitFor();

  // Declined UAC is a visible failure, keeps the dialog open and does not report success.
  await page.evaluate(() => { window.__taskRunTask.failNext = true; });
  await trigger.click();
  await application.fill("notepad.exe");
  await dialog.getByLabel(/administrative privileges/).check();
  await dialog.getByRole("button", { name: "Run elevated" }).click();
  await page.getByRole("alert").getByText("Elevation was cancelled; nothing was started.").waitFor();
  assert.equal(await dialog.isVisible(), true, "A cancelled elevation must leave the dialog open");
  assert.equal(await page.getByText(/Elevated task started: notepad.exe/).count(), 1,
    "The previous successful receipt must not be duplicated by a cancelled launch");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({
    passed: true,
    view: "Processes > Run new task",
    nativeCommand: "run_new_task_ex",
    legacyCommandCalls: 0,
    elevationInvocations: "simulated only; no UAC/runas executed",
    ipcPayloads: calls.length,
    cancelLaunches: 0,
    escapeLaunches: 0,
    declinedUacReported: true,
    browserErrors: 0,
  }, null, 2));
} finally {
  await browser?.close();
  server.kill();
}
