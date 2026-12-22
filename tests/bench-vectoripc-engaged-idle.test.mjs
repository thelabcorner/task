// Regression tests for Task's B6 native parity *contract* gating.
// These spawn PowerShell's -DryRun parser only: no Task, native fixture,
// sampler, MCP process, credentials, or benchmark is started.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

const isWin = process.platform === "win32";
const root = resolve(import.meta.dirname, "..");
const harness = join(root, "scripts", "bench-vectoripc-native-parity.ps1");
const fixture = join(root, "docs", "coordination", "vectoripc",
  "performance-fixture-contract.live-smoke.json");

function withContract(change, action) {
  const folder = mkdtempSync(join(tmpdir(), "task-vipc-hold-"));
  try {
    const contract = JSON.parse(readFileSync(fixture, "utf8"));
    // The test moves only the JSON, not the adjacent real MCP holder script.
    // Resolve fixture-local script references before copying the contract.
    for (const mode of ["legacy", "vectoripc"]) {
      contract.idle.hold[mode].argv[1] = resolve(dirname(fixture), contract.idle.hold[mode].argv[1]);
    }
    change(contract);
    const path = join(folder, "fixture.json");
    writeFileSync(path, JSON.stringify(contract), "utf8");
    return action(path);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
function checkContract(contractPath, seconds) {
  const args = [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-File", harness, "-ContractJson", contractPath,
    "-Repetitions", "1", "-IdleSeconds", String(seconds), "-DryRun",
  ];
  const out = spawnSync("powershell.exe", args, {
    cwd: root, encoding: "utf8", timeout: 15000,
    windowsHide: true,
  });
  assert.equal(out.error, undefined, out.error?.message);
  return { code: out.status, stdout: out.stdout, stderr: out.stderr };
}

test("qualifying 300s contract requires real authenticated engaged client", { skip: !isWin }, () => {
  withContract(() => {}, (p) => {
    const result = checkContract(p, 300);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /canQualify=True/);
    assert.match(result.stdout, /kinds=legacy=engaged-mcp vectoripc=engaged-mcp/);
    assert.match(result.stdout, /VALID \(no process was started\)/);
  });
});

test("300s parked listener cannot be called engaged-idle qualification", { skip: !isWin }, () => {
  withContract((c) => {
    c.idle.hold.legacy = {
      argv: ["powershell.exe", "-NoProfile", "-Command", "Start-Sleep -Seconds 3600"],
    };
  }, (p) => {
    const result = checkContract(p, 300);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr + result.stdout, /REQUIRES engaged-mcp hold/);
  });
});

test("engaged client proof file placeholder cannot be omitted", { skip: !isWin }, () => {
  withContract((c) => {
    c.idle.hold.vectoripc.argv = c.idle.hold.vectoripc.argv.filter(
      (a) => a !== "{proofFile}",
    );
  }, (p) => {
    const result = checkContract(p, 300);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr + result.stdout, /must include \{proofFile\}/);
  });
});

test("30s-or-longer engaged heartbeat interval is rejected up-front", { skip: !isWin }, () => {
  withContract((c) => {
    c.idle.hold.vectoripc.intervalMs = 30000;
  }, (p) => {
    const result = checkContract(p, 300);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr + result.stdout, /requires intervalMs in 250\.\.20000/);
  });
});

test("300s spoofed proof writer is rejected even when declared engaged", { skip: !isWin }, () => {
  withContract((c) => {
    c.idle.hold.vectoripc.argv[1] = c.idle.hold.vectoripc.argv[1].replace(
      "bench-vectoripc-engaged-hold.mjs", "malicious-proof-writer.mjs",
    );
  }, (p) => {
    const result = checkContract(p, 300);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr + result.stdout, /MUST use the canonical Task MCP holder/);
  });
});

test("300s holder interval arg cannot diverge from verified heartbeat interval", { skip: !isWin }, () => {
  withContract((c) => {
    c.idle.hold.vectoripc.argv[6] = "20000";
  }, (p) => {
    const result = checkContract(p, 300);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr + result.stdout, /matching interval arguments/);
  });
});

test("short parked-listener probe remains valid but NOT qualifying", { skip: !isWin }, () => {
  withContract((c) => {
    for (const mode of ["legacy", "vectoripc"]) {
      c.idle.hold[mode] = {
        argv: ["powershell.exe", "-NoProfile", "-Command", "Start-Sleep -Seconds 10"],
      };
    }
  }, (p) => {
    const result = checkContract(p, 5);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /canQualify=False/);
  });
});
