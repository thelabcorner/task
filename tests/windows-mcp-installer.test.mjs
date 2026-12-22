import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/verify-windows-mcp-installer.mjs", import.meta.url));
function run(args) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    timeout: 35_000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
}

test("NSIS inspection distinguishes main exe, MCP and unapproved diagnostics", () => {
  const result = run(["--self-test"]);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    kind: "task-nsis-inspector-selftest", passed: true, cases: 5,
  });
});

test("shipping release verifier rejects arbitrary sidecar override to prevent hash-target spoofing", {
  skip: process.platform !== "win32",
}, () => {
  const installer = "W:\\Dev\\task-vipc-never-created-nsis-installer.exe";
  const stagedMcp = "W:\\Dev\\task-vipc-014-KVmOJX\\src-tauri\\binaries\\task-mcp-x86_64-pc-windows-msvc.exe";
  const result = run(["--installer", installer, "--sidecar", stagedMcp]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unexpected argument: --sidecar/);
});

test("Windows release installer contains only approved executables and hashed sidecar", {
  skip: process.platform !== "win32" || process.env.TASK_RELEASE_INSTALLER_AUDIT !== "1",
}, () => {
  const result = run([]);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + "\n" + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.kind, "task-nsis-release-audit");
  assert.equal(report.passed, true);
  assert.equal(report.hashMatches, true);
  assert.equal(report.taskHashMatches, true);
  assert.equal(report.bridgeHashMatches, true);
  assert.equal(report.artifacts.mcp.verificationMode, "exact");
  assert.equal(report.artifacts.bridge.verificationMode, "exact");
  assert.ok(["exact", "tauri-nsis-bundle-type-3-byte-patch"].includes(
    report.artifacts.task.verificationMode,
  ));
  assert.equal(report.freshness.fresh, true);
  assert.deepEqual(report.freshness.stale, []);
  assert.deepEqual(report.unexpectedDiagnostics, []);
  assert.deepEqual(report.missing, []);
});
