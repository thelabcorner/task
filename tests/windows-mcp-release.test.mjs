import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/build-windows-mcp-release.mjs", import.meta.url));
const overlay = fileURLToPath(new URL("../src-tauri/tauri.release.conf.json", import.meta.url));

function exec(args) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    timeout: 15_000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
}

test("isolated Windows MCP release overlay stages the native sidecar and targets NSIS", () => {
  const config = JSON.parse(readFileSync(overlay, "utf8"));
  assert.deepEqual(config.bundle.externalBin, ["binaries/task-mcp"]);
  assert.deepEqual(config.bundle.targets, ["nsis"]);
  assert.equal(config.bundle.windows.webviewInstallMode.type, "downloadBootstrapper");
  assert.equal(config.build.beforeBuildCommand, null);
});

test("MCP release self-test validates x64 and ARM64 PE architecture", () => {
  const result = exec(["--self-test"]);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    kind: "task-release-mcp-selftest", passed: true, cases: 4,
  });
});

test("MCP release dry-run is nonmutating and plans a target-specific sidecar", () => {
  const first = exec(["--dry-run", "--target", "x86_64-pc-windows-msvc"]);
  assert.ifError(first.error);
  assert.equal(first.status, 0, first.stderr);
  const plan = JSON.parse(first.stdout);
  const existed = plan.stageAlreadyExists;
  assert.equal(plan.target, "x86_64-pc-windows-msvc");
  assert.equal(plan.mode, "dry-run");
  assert.equal(plan.bundleFormat, "nsis");
  assert.equal(plan.externalBin, "binaries/task-mcp");
  assert.match(plan.staged, /task-mcp-x86_64-pc-windows-msvc\.exe$/);
  assert.deepEqual(plan.bundleCommand.slice(-2), ["--bundles", "nsis"]);
  assert.equal(existsSync(plan.staged), existed);
  const again = exec(["--dry-run", "--target", "x86_64-pc-windows-msvc"]);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(JSON.parse(again.stdout).staged, plan.staged);
});

test("MCP release build refuses unsupported architectures before writing", () => {
  const result = exec(["--dry-run", "--target", "made-up-target"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unsupported Windows MSVC target/);
});

test("MCP release auto-detects the actual Windows rustc host through shim", {
  skip: process.platform !== "win32",
}, () => {
  const result = exec(["--dry-run"]);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.target, "x86_64-pc-windows-msvc");
});

test("Windows installer certification is mandatory in the bundle entrypoint", () => {
  const source = readFileSync(script, "utf8");
  assert.match(source, /verify-windows-mcp-installer\.mjs/);
  assert.match(source, /Certify NSIS executable allowlist and embedded MCP SHA-256/);
});
