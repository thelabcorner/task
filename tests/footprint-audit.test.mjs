import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/audit-task-footprint.ps1", import.meta.url));

test("Windows Task footprint audit validates lineage, identity-bound CPU and quantiles offline", {
  skip: process.platform !== "win32" ? "Windows process accounting only" : false,
}, () => {
  const result = spawnSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-File", script, "-SelfTest",
  ], { encoding: "utf8", timeout: 30_000, windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const lines = result.stdout.trim().split(/\r?\n/);
  const output = JSON.parse(lines.at(-1));
  assert.deepEqual(output, {
    schema: "task-footprint-selftest-v1",
    passed: true,
    checks: 4,
  });
});
