import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Component-level browser acceptance for the E-owned RunTaskDialog. It proves
// the dialog contract in a real browser with a mocked native command; it does
// NOT execute runas/UAC. The app-level test (ui-run-task.mjs) additionally
// proves F's integration wiring.
const origin = "http://127.0.0.1:1488/";
const server = spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  "--host", "127.0.0.1", "--port", "1488", "--strictPort",
], { stdio: "ignore", windowsHide: true });
let browser;
try {
  let available = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(origin)).ok) { available = true; break; } } catch { /* warming up */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(available, "RunTaskDialog harness Vite failed to boot");
  const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser = await chromium.launch({
    executablePath: process.env.TASK_BROWSER_PATH || (existsSync(chrome) ? chrome : edge),
    headless: true,
    args: ["--disable-extensions", "--no-first-run"],
  });
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin + "scripts/run-task-component-harness.html", { waitUntil: "domcontentloaded" });
  const trigger = page.locator("#open-run-task");
  await trigger.waitFor();
  const dialog = page.getByRole("dialog", { name: "Run new task" });

  await trigger.click();
  await dialog.waitFor();
  const application = dialog.getByRole("combobox", { name: "Open" });
  assert.equal(await page.evaluate(() => document.activeElement ===
    document.querySelector('[aria-labelledby="run-task-title"] [role="combobox"]')), true,
    "Initial focus must be in Open");
  assert.equal(await page.evaluate(() => document.getElementById("root")?.hasAttribute("inert")),
    true, "Application background must be inert while the modal is open");
  assert.equal(await dialog.getByRole("button", { name: "Run", exact: true }).isDisabled(), true,
    "Empty Open must not be launchable");

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.__runTaskHarness.calls.length), 0,
    "Cancel must not launch anything");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "open-run-task",
    "Focus must return to the trigger");
  assert.equal(await page.evaluate(() => document.getElementById("root")?.hasAttribute("inert")),
    false, "Closing must remove background inert");

  await trigger.click();
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement ===
    document.querySelector('[aria-labelledby="run-task-title"] [role="combobox"]')), true,
    "Tab from the last control must wrap to Open");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.includes("Cancel")),
    true, "Shift+Tab from the first control must wrap to the last control");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.__runTaskHarness.calls.length), 0,
    "Escape must not launch anything");

  await trigger.click();
  await application.fill("  notepad.exe  ");
  await dialog.getByRole("button", { name: /^Advanced/ }).click();
  await dialog.getByLabel("Arguments").fill('--flag "two words"');
  await dialog.getByLabel("Working directory").fill("  ");
  await dialog.getByLabel(/administrative privileges/).check();
  assert.equal(await dialog.getByRole("button", { name: "Run elevated" }).isVisible(), true);
  await dialog.getByRole("button", { name: "Run elevated" }).click();
  await dialog.waitFor({ state: "hidden" });
  const calls = await page.evaluate(() => structuredClone(window.__runTaskHarness.calls));
  assert.deepEqual(calls, [{
    request: {
      executable: "notepad.exe",
      arguments: '--flag "two words"',
      workingDirectory: null,
      elevated: true,
    },
  }], "IPC payload must match the serde camelCase LaunchRequest contract");
  assert.equal(await page.evaluate(() => window.__runTaskHarness.lastNotice),
    "Elevated task started: notepad.exe · PID 4321");

  await page.evaluate(() => { window.__runTaskHarness.failNext = true; });
  await trigger.click();
  await application.fill("notepad.exe");
  await dialog.getByLabel(/administrative privileges/).check();
  await dialog.getByRole("button", { name: "Run elevated" }).click();
  await page.getByRole("alert").getByText("Elevation was cancelled; nothing was started.").waitFor();
  assert.equal(await dialog.isVisible(), true, "Cancelled elevation must leave the dialog open");
  assert.equal(await page.evaluate(() => window.__runTaskHarness.lastNotice),
    "Elevated task started: notepad.exe · PID 4321",
    "A cancelled launch must not overwrite the last real receipt");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({
    passed: true,
    harness: "scripts/run-task-component-harness.html",
    nativeCommand: "run_new_task_ex",
    simulatedInvocations: calls.length,
    uacOrRunasExecuted: false,
    cancelLaunches: 0,
    escapeLaunches: 0,
    backgroundInert: true,
    focusRestored: true,
    declinedUacReported: true,
    browserErrors: 0,
  }, null, 2));
} finally {
  await browser?.close();
  server.kill();
}
