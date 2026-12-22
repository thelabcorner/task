import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(new URL("../scripts/repair-taskmgr-ifeo.ps1", import.meta.url));
const scriptSource = readFileSync(scriptPath, "utf8");

const isWindows = process.platform === "win32";
const powershell = process.env.TASK_POWERSHELL || "powershell.exe";
const probe = isWindows
  ? spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", "exit 0"], {
    windowsHide: true,
    timeout: 15000,
  })
  : null;
const canRun = isWindows && probe && !probe.error && probe.status === 0;
const skip = canRun ? false : "Windows PowerShell 5.1 is unavailable";

function runScript(args) {
  return spawnSync(powershell, [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    scriptPath,
    ...args,
  ], {
    encoding: "utf8",
    timeout: 30000,
    windowsHide: true,
  });
}

function parseJson(result) {
  assert.ifError(result.error);
  const stdout = (result.stdout || "").replace(/^\uFEFF/, "").trim();
  assert.ok(stdout.length > 0, "script produced no stdout\nstderr: " + (result.stderr || ""));
  return JSON.parse(stdout);
}

function errorsText(report) {
  const errors = report.errors;
  return Array.isArray(errors) ? errors.join(" ") : String(errors || "");
}

function classify(value, installDir) {
  const encoded = Buffer.from(value, "utf8").toString("base64");
  const result = runScript([
    "-ClassifyDebuggerValueBase64",
    encoded,
    "-ExpectedInstallDir",
    installDir,
  ]);
  const report = parseJson(result);
  assert.equal(result.status, 0, JSON.stringify(report));
  assert.equal(report.mode, "classify");
  return report;
}

test("classification accepts exact owned values, case variants, verbatim prefixes and slashes", { skip }, () => {
  const install = "C:\\Program Files\\Task";
  const values = [
    '"C:\\Program Files\\Task\\TaskManagerBridge.exe" --task-ifeo-bridge',
    '"c:\\program files\\task\\taskmanagerbridge.exe" --task-ifeo-bridge',
    '"\\\\?\\C:\\Program Files\\Task\\TaskManagerBridge.exe" --task-ifeo-bridge',
    '"C:/Program Files/Task/TaskManagerBridge.exe" --task-ifeo-bridge',
  ];

  for (const value of values) {
    const report = classify(value, install);
    assert.equal(report.classification, "owned", value);
    assert.equal(report.ok, true, value);
    assert.equal(report.expectedInstallDir, install, value);
    assert.equal(report.expectedBridgePath, "C:\\Program Files\\Task\\TaskManagerBridge.exe", value);
  }
});

test("classification accepts a user-installed path outside Program Files for recovery only", { skip }, () => {
  const install = "C:\\Users\\me\\AppData\\Local\\Programs\\Task";
  const value = '"' + install + '\\TaskManagerBridge.exe" --task-ifeo-bridge';
  const report = classify(value, install);

  assert.equal(report.classification, "owned");
  assert.equal(report.ok, true);
  assert.equal(report.expectedBridgePath, install + "\\TaskManagerBridge.exe");
});

test("classification preserves Unicode install paths and backup escaping", { skip }, () => {
  const install = "C:\\Users\\m\u00e9\\\u4efb\u52a1\\Task";
  const value = '"' + install + '\\TaskManagerBridge.exe" --task-ifeo-bridge';
  const report = classify(value, install);

  assert.equal(report.classification, "owned");
  assert.ok(report.regValueLine.includes("m\u00e9"));
  assert.ok(report.regValueLine.includes("\u4efb\u52a1"));
  assert.ok(report.regValueLine.includes("\\\\TaskManagerBridge.exe"));
});

test("classification never adopts foreign, empty, malformed, or traversal values", { skip }, () => {
  const install = "C:\\Program Files\\Task";
  const values = [
    "",
    "   ",
    "C:\\Program Files\\Task\\TaskManagerBridge.exe --task-ifeo-bridge",
    '"C:\\Program Files\\Elsewhere\\TaskManagerBridge.exe" --task-ifeo-bridge',
    '"\\\\?\\C:\\Program Files\\Elsewhere\\TaskManagerBridge.exe" --task-ifeo-bridge',
    '"C:\\Program Files\\Task\\Other.exe" --task-ifeo-bridge',
    '"C:\\Program Files\\Task\\TaskManagerBridge.exe" --task-ifeo-bridge %1',
    '"C:\\Program Files\\Task\\TaskManagerBridge.exe" --TASK-IFEO-BRIDGE',
    '"C:\\Program Files\\Task\\TaskManagerBridge.exe" --task-ifeo-bridge --extra',
    '"C:\\Program Files\\Task\\TaskManagerBridge.exe\\" --task-ifeo-bridge',
    '"C:\\Program Files\\Task\\..\\Task\\TaskManagerBridge.exe" --task-ifeo-bridge',
    '"C:\\Program Files\\Task\\TaskManagerBridge.exe"  --task-ifeo-bridge',
    '"C:\\Program Files\\Task\\TaskManagerBridge.exe" --task-ifeo-bridge\n',
    '  "C:\\Program Files\\Task\\TaskManagerBridge.exe" --task-ifeo-bridge',
    '"C:\\Program Files\\Task\\TaskManagerBridge.exe" --task-ifeo-bridge  ',
    '"" --task-ifeo-bridge',
    '"C:\\Program Files\\Task\\TaskManagerBridge.exe" --task-ifeo-bridge"',
  ];

  for (const value of values) {
    const report = classify(value, install);
    assert.equal(report.classification, "foreign", JSON.stringify(value));
    assert.equal(report.ok, true, JSON.stringify(value));
    assert.equal(report.regValueLine, null, JSON.stringify(value));
  }
});

test("classification produces an escaped Unicode .reg value line for backup", { skip }, () => {
  const install = "C:\\Program Files\\Task";
  const value = '"C:\\Program Files\\Task\\TaskManagerBridge.exe" --task-ifeo-bridge';
  const report = classify(value, install);

  assert.equal(report.classification, "owned");
  assert.equal(
    report.regValueLine,
    String.raw`"Debugger"="\"C:\\Program Files\\Task\\TaskManagerBridge.exe\" --task-ifeo-bridge"`,
  );
});

test("default inspection is read-only and does not need an expected install dir", { skip }, () => {
  const result = runScript([]);
  const report = parseJson(result);

  assert.equal(result.status, 0, JSON.stringify(report));
  assert.equal(report.kind, "task-taskmgr-ifeo-repair");
  assert.equal(report.mode, "inspect");
  assert.equal(report.action, "none");
  assert.equal(report.removed, false);
  assert.equal(report.backupPath, null);
  assert.equal(typeof report.elevated, "boolean");
  assert.equal(report.registryView, "Registry64");
  assert.equal(
    report.registryPath,
    "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\taskmgr.exe",
  );
  assert.ok(["absent", "foreign", "unassessed", "owned", "unreadable"].includes(report.classification));
});

test("inspection with an expected install dir remains read-only", { skip }, () => {
  const install = "C:\\__task_ifeo_recovery_inspect_only__\\Task";
  const result = runScript(["-Inspect", "-ExpectedInstallDir", install]);
  const report = parseJson(result);

  assert.equal(result.status, 0, JSON.stringify(report));
  assert.equal(report.mode, "inspect");
  assert.equal(report.expectedInstallDir, install);
  assert.equal(report.action, "none");
  assert.equal(report.removed, false);
  assert.equal(report.backupPath, null);
  assert.ok(["absent", "foreign", "owned", "unreadable"].includes(report.classification));
});

test("classification requires an explicit expected install dir", { skip }, () => {
  const result = runScript(["-ClassifyDebuggerValue", "x"]);
  const report = parseJson(result);

  assert.equal(result.status, 1);
  assert.equal(report.ok, false);
  assert.match(errorsText(report), /ExpectedInstallDir/i);
});

test("relative and traversal expected install dirs are refused", { skip }, () => {
  const bad = [
    "Task",
    "C:Task",
    "C:\\..\\Task",
    "C:\\Task\\..\\Other",
    "\\\\server\\share",
  ];

  for (const install of bad) {
    const result = runScript(["-ClassifyDebuggerValue", "x", "-ExpectedInstallDir", install]);
    const report = parseJson(result);
    assert.equal(result.status, 1, install);
    assert.equal(report.ok, false, install);
    assert.match(errorsText(report), /ExpectedInstallDir/i, install);
  }
});

test("ambiguous or invalid base64 classification inputs are refused", { skip }, () => {
  const ambiguous = runScript([
    "-ClassifyDebuggerValue",
    "x",
    "-ClassifyDebuggerValueBase64",
    "eA==",
    "-ExpectedInstallDir",
    "C:\\Task",
  ]);
  const ambiguousReport = parseJson(ambiguous);
  assert.equal(ambiguous.status, 1);
  assert.equal(ambiguousReport.ok, false);

  const invalid = runScript([
    "-ClassifyDebuggerValueBase64",
    "not base64!!",
    "-ExpectedInstallDir",
    "C:\\Task",
  ]);
  const invalidReport = parseJson(invalid);
  assert.equal(invalid.status, 1);
  assert.equal(invalidReport.ok, false);

  const conflict = runScript([
    "-ClassifyDebuggerValue",
    "x",
    "-ExpectedInstallDir",
    "C:\\Task",
    "-Inspect",
  ]);
  const conflictReport = parseJson(conflict);
  assert.equal(conflict.status, 1);
  assert.equal(conflictReport.ok, false);
});

test("source keeps the removal path gated, backed up, revalidated, and never enables IFEO", () => {
  assert.match(scriptSource, /SupportsShouldProcess\s*=\s*\$true/);
  assert.match(scriptSource, /ConfirmImpact\s*=\s*'High'/);
  assert.match(scriptSource, /\$PSCmdlet\.ShouldProcess\(/);
  assert.match(scriptSource, /RegistryView\]::Registry64/);
  assert.match(scriptSource, /OpenBaseKey/);
  assert.match(scriptSource, /DeleteValue\(/);
  assert.match(scriptSource, /preDeleteRevalidation/);
  assert.match(scriptSource, /retainedOwned/);
  assert.match(scriptSource, /Windows Registry Editor Version 5\.00/);
  assert.match(scriptSource, /CommonApplicationData/);
  assert.match(scriptSource, /Task-IFEO-Recovery/);
  assert.match(scriptSource, /CreateNew/);
  assert.match(scriptSource, /ReadAllText/);
  assert.match(scriptSource, /BridgeFlag = ' --task-ifeo-bridge'/);
  assert.match(scriptSource, /ExpectedInstallDir is required with -RemoveOwned/);
  assert.match(scriptSource, /WindowsBuiltInRole\]::Administrator/);
  assert.match(scriptSource, /Administrator rights are required/);

  assert.doesNotMatch(scriptSource, /DeleteSubKey/);
  assert.doesNotMatch(scriptSource, /--remove-owned-ifeo|--open-oem/);
  assert.doesNotMatch(scriptSource, /SetValue|RegSetValue|RegWrite|New-ItemProperty|Set-ItemProperty/i);
  assert.doesNotMatch(scriptSource, /Start-Process|Invoke-Expression|Invoke-Item|runas|ShellExecute|--set-ifeo-enabled/i);
  assert.doesNotMatch(scriptSource, /\breg(?:\.exe)?\s+(?:add|delete|import)\b/i);
  assert.doesNotMatch(scriptSource, /Remove-Item/);
  assert.doesNotMatch(scriptSource, /Get-ChildItem/);
});
