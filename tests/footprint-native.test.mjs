import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/audit-task-footprint-native.ps1", import.meta.url));

test("native Windows footprint reader validates PID birth, stale ancestry and CPU math", {
  skip: process.platform !== "win32" ? "Win32-only process accounting" : false,
}, () => {
  const result = spawnSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-File", script, "-SelfTest",
  ], { encoding: "utf8", timeout: 30_000, windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /PASS native footprint checks:/);
  assert.match(result.stdout, /live Win32 process identity/);
});
