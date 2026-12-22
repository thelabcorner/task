import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/ui-native-webview2.ps1", import.meta.url));
const powershell = process.env.TASK_POWERSHELL || "powershell.exe";

function invoke(args) {
  const run = spawnSync(powershell, [
    "-NoProfile", "-NonInteractive", "-File", script, ...args,
  ], {
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr || run.stdout || "exit " + run.status);
  return JSON.parse(run.stdout);
}

test("native UI Automation harness rejects recycled PIDs and replaced windows", {
  skip: process.platform !== "win32",
}, () => {
  const report = invoke(["-SelfTest"]);
  assert.equal(report.kind, "task-native-uia-selftest");
  assert.equal(report.passed, true);
  assert.equal(report.tests.length, 4);
  assert(report.tests.every((item) => item.pass));
});

test("native WebView2 UIA navigates five real workspaces and restores Processes", {
  skip: process.platform !== "win32" || process.env.TASK_NATIVE_UIA_LIVE !== "1",
}, () => {
  const report = invoke(["-Navigate"]);
  assert.equal(report.kind, "task-native-webview2-uia");
  assert.equal(report.passed, true);
  assert.equal(report.summary.appDocumentRoots, 1);
  assert(report.summary.controlViewButtons > 0, "Windows Control View must expose buttons");
  assert.deepEqual(report.navigation.visits.map((entry) => entry.workspace), [
    "Performance", "Flight Recorder", "Services", "Startup apps", "Settings",
  ]);
  assert(report.navigation.visits.every((entry) => entry.visible));
  assert.equal(report.navigation.restoredProcesses, true);
  assert.equal(report.summary.providerErrors, 0);
});
