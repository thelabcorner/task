#!/usr/bin/env node
/**
 * Windows-only, explicit opt-in NSIS integration harness.
 *
 * Make a private COPY of the production hooks, replace ONLY HKLM -> HKCU and
 * the IFEO path with a fresh uniquely named test key under HKCU\SOFTWARE.
 * Compile a minimal NSIS installer and execute it unelevated in silent mode.
 *
 * This does NOT install Task, touch the real IFEO key, request UAC, or launch
 * TaskManagerBridge.exe. The test-created HKCU key is removed in finally.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync, mkdirSync, readFileSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.argv.length !== 3 || process.argv[2] !== "--run") {
  throw new Error("Explicit --run required. This temporarily changes a unique test-only HKCU key.");
}
if (process.platform !== "win32") {
  throw new Error("Windows-only NSIS HKCU lifecycle harness");
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const hookPath = join(root, "src-tauri", "installer-hooks.nsh");
const makensis = [
  process.env.TASK_MAKENSIS,
  process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "tauri", "NSIS", "makensis.exe"),
  "C:\\Program Files (x86)\\NSIS\\makensis.exe",
  "C:\\Program Files\\NSIS\\makensis.exe",
].filter(Boolean).find(existsSync);
if (!makensis) throw new Error("No NSIS compiler installed");

const uuid = randomUUID().replaceAll("-", "");
const dir = join(root, "artifacts", "nsis-hkcu-lifecycle-" + uuid);
mkdirSync(dir, { recursive: false });
const keySuffix = "SOFTWARE\\Task-Nsis-Test-" + uuid + "\\Taskmgr-test.exe";
const regKey = "HKCU\\" + keySuffix;
const dummyInstall = "C:\\TaskIfeoHarness";
const exact = '"' + dummyInstall + "\\TaskManagerBridge.exe" + '" --task-ifeo-bridge';
const copySource = readFileSync(hookPath, "utf8");
assert.match(copySource, /!define TASK_IFEO_KEY/);
assert.match(copySource, /DeleteRegValue HKLM/);
assert.doesNotMatch(copySource, /ExecWait.*TaskManagerBridge/);
const copy = copySource
  .replace(/(!define TASK_IFEO_KEY )"[^"]+"/, '$1"' + keySuffix + '"')
  .replace(/(!define TASK_IFEO_ROOT_HANDLE )0x80000002/, (_match, prefix) => prefix + "0x80000001")
  .replace(/\bHKLM\b/g, "HKCU");
assert.ok(copy.includes('!define TASK_IFEO_KEY "' + keySuffix + '"'));
assert.ok(copy.includes("!define TASK_IFEO_ROOT_HANDLE 0x80000001"));
assert.doesNotMatch(copy, /\bHKLM\b/);
writeFileSync(join(dir, "test-hooks.nsh"), copy, "utf8");
const nsi = [
  "Unicode true",
  'Name "TaskNsisScopedHKCUIntegration"',
  'OutFile "task-hkcu-harness.exe"',
  "RequestExecutionLevel user",
  "SilentInstall silent",
  "AutoCloseWindow true",
  'InstallDir "C:\\TaskIfeoHarness"',
  '!include "test-hooks.nsh"',
  'Section "Run"',
  '  StrCpy $INSTDIR "C:\\TaskIfeoHarness"',
  "  !insertmacro TaskIfeoRemoveOwned Harness",
  "SectionEnd",
  "",
].join("\r\n");
writeFileSync(join(dir, "test.nsi"), nsi, "utf8");

function run(command, args, allowFailure = false) {
  const child = spawnSync(command, args, {
    cwd: dir, encoding: "utf8", windowsHide: true,
    timeout: 30000, maxBuffer: 4 * 1024 * 1024,
  });
  if (child.error || (!allowFailure && child.status !== 0)) {
    throw new Error(
      "Command failed: " + command + " exit " + child.status + " " +
      String(child.error?.message || child.stderr || child.stdout)
    );
  }
  return child;
}
function reg(args, allowFailure = false) {
  return run("reg.exe", [...args, "/reg:64"], allowFailure);
}
function readDebugger() {
  const probe = reg(["QUERY", regKey, "/v", "Debugger"], true);
  if (probe.status !== 0) return null;
  return probe.stdout;
}
function seedDebugger(value) {
  reg(["ADD", regKey, "/v", "PreserveThisValue", "/t", "REG_SZ", "/d", "preserved", "/f"]);
  reg(["DELETE", regKey, "/v", "Debugger", "/f"], true);
  if (value !== null) {
    reg(["ADD", regKey, "/v", "Debugger", "/t", "REG_SZ", "/d", value, "/f"]);
    const saved = readDebugger();
    assert.ok(saved?.includes(value), "test debugger value was not seeded exactly");
  }
}

function compileReadErrorHarness() {
  const errorHooks = copySource.replace(
    /(!define TASK_IFEO_ROOT_HANDLE )0x80000002/,
    (_match, prefix) => prefix + "0xDEADBEEF",
  );
  assert.ok(errorHooks.includes("!define TASK_IFEO_ROOT_HANDLE 0xDEADBEEF"));
  writeFileSync(join(dir, "read-error-hooks.nsh"), errorHooks, "utf8");
  const source = [
    "Unicode true",
    'Name "TaskNsisRegistryReadFailure"',
    'OutFile "task-read-error-harness.exe"',
    "RequestExecutionLevel user",
    "SilentInstall silent",
    'InstallDir "$TEMP\\TaskIfeoReadError"',
    '!include "read-error-hooks.nsh"',
    'Section "Run"',
    '  StrCpy $INSTDIR "$TEMP\\TaskIfeoReadError"',
    "  !insertmacro TaskIfeoRemoveOwned ReadError",
    '  FileOpen $0 "continued.marker" w',
    '  FileWrite $0 "cleanup continued after registry read error"',
    "  FileClose $0",
    "SectionEnd",
    "",
  ].join("\r\n");
  writeFileSync(join(dir, "read-error-test.nsi"), source, "utf8");
  run(makensis, ["/V2", "read-error-test.nsi"]);
  const installer = join(dir, "task-read-error-harness.exe");
  assert.ok(existsSync(installer), "read-error harness installer was not emitted");
  run(installer, ["/S"], true);
  assert.equal(existsSync(join(dir, "continued.marker")), false,
    "an unreadable IFEO key must abort before cleanup continues");
  return true;
}

const cases = [
  { name: "absent", value: null, shouldRemove: false },
  { name: "exact-current-install", value: exact, shouldRemove: true },
  { name: "case-insensitive-path", value: '"c:\\TASKIFEOHARNESS\\TASKMANAGERBRIDGE.EXE" --task-ifeo-bridge', shouldRemove: true },
  { name: "foreign-case-changed-flag", value: '"C:\\TaskIfeoHarness\\TaskManagerBridge.exe" --TASK-IFEO-BRIDGE', shouldRemove: false },
  { name: "foreign-executable", value: '"C:\\OtherApp\\debugger.exe" --trace', shouldRemove: false },
  { name: "same-name-different-install", value: '"C:\\OtherTask\\TaskManagerBridge.exe" --task-ifeo-bridge', shouldRemove: false },
  { name: "malformed-unquoted", value: 'C:\\TaskIfeoHarness\\TaskManagerBridge.exe --task-ifeo-bridge', shouldRemove: false },
];
const report = {
  kind: "task-nsis-hkcu-lifecycle-integration",
  passed: false,
  testRegistryKey: regKey,
  compiled: false,
  actualIfeoUntouched: true,
  readErrorAbortedBeforeCleanup: false,
  results: [],
  artifactDirectory: dir,
};
try {
  const compile = run(makensis, ["/V2", "test.nsi"]);
  assert.ok(existsSync(join(dir, "task-hkcu-harness.exe")));
  report.compiled = compile.status === 0;
  for (const entry of cases) {
    seedDebugger(entry.value);
    const exec = run(join(dir, "task-hkcu-harness.exe"), ["/S"], true);
    const after = readDebugger();
    const valuePresent = after !== null;
    const other = reg(["QUERY", regKey, "/v", "PreserveThisValue"]);
    const persistedUnchanged = !valuePresent || after.includes(entry.value);
    const expectedPresent = entry.value !== null && !entry.shouldRemove;
    const passed = valuePresent === expectedPresent &&
      persistedUnchanged && other.stdout.includes("preserved");
    report.results.push({
      scenario: entry.name,
      passed,
      expectedDebuggerPresent: expectedPresent,
      debuggerPresent: valuePresent,
      otherValuePreserved: other.stdout.includes("preserved"),
      harnessExit: exec.status,
    });
    if (!passed) throw new Error("NSIS HKCU scenario failed: " + entry.name);
  }
  report.readErrorAbortedBeforeCleanup = compileReadErrorHarness();
  report.passed = report.results.length === cases.length &&
    report.results.every((entry) => entry.passed);
} finally {
  // ONLY this unique HKCU test root, never HKLM or any real IFEO location.
  const safeRoot = "HKCU\\SOFTWARE\\Task-Nsis-Test-" + uuid;
  const cleanup = reg(["DELETE", safeRoot, "/f"], true);
  report.testRegistryKeyDeleted = cleanup.status === 0;
  if (!report.testRegistryKeyDeleted) report.passed = false;
  console.log(JSON.stringify(report, null, 2));
}
if (!report.passed) process.exitCode = 1;