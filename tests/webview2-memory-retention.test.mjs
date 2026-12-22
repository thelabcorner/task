import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { analyzeRetention } from "../scripts/analyze-task-webview2-retention.mjs";

const taskBirth = "134083998123456789";
const rendererBirth = "134083998123456791";
const gpuBirth = "134083998123456793";
const member = (pid, birthFiletime, image, privateMiB) => ({
  pid, birthFiletime, image, privateMiB, parentPid: 222,
});
function fixture(churn = false) {
  const samples = Array.from({ length: 16 }, (_, index) => {
    const currentBirth = churn && index >= 8 ? "134083998123456792" : rendererBirth;
    const members = [
      member(222, taskBirth, "task.exe", 40),
      member(333, currentBirth, "msedgewebview2.exe", 100 + index),
      member(444, gpuBirth, "msedgewebview2.exe", 120),
    ];
    return {
      index, elapsedSeconds: index + 0.1,
      enumerationMs: 2, rejected: 0, members,
      processCount: members.length,
      totalPrivateMiB: members.reduce((s, p) => s + p.privateMiB, 0),
    };
  });
  return {
    schema: "task-webview2-retention-v1",
    taskPid: 222,
    taskBirthFiletime: taskBirth,
    samples,
    discoveryWarnings: [],
    processRoles: [
      { pid: 222, birthFiletime: taskBirth, role: "native-host" },
      { pid: 333, birthFiletime: rendererBirth, role: "renderer" },
      { pid: 333, birthFiletime: "134083998123456792", role: "renderer" },
      { pid: 444, birthFiletime: gpuBirth, role: "gpu" },
    ],
  };
}

test("retention separates Task host, renderer, GPU and robust time trend", () => {
  const out = analyzeRetention(fixture());
  assert.equal(out.stableProcessCount, 3);
  assert.equal(out.churnedProcessCount, 0);
  assert.equal(out.family.medianDeltaMiB, 12);
  assert.equal(out.stableProcessFamily.medianDeltaMiB, 12);
  assert.equal(out.roles.find((r) => r.role === "renderer").medianDeltaMiB, 12);
  assert.equal(out.roles.find((r) => r.role === "renderer").trendMiBPerMinute, 60);
  assert.equal(out.roles.find((r) => r.role === "renderer").growthSignal, true);
  assert.equal(out.roles.find((r) => r.role === "gpu").medianDeltaMiB, 0);
});

test("PID reuse at adjacent sub-millisecond FILETIMEs cannot create false retention", () => {
  const out = analyzeRetention(fixture(true));
  assert.equal(out.stableProcessCount, 2);
  assert.equal(out.churnedProcessCount, 2);
  assert.equal(out.family.medianDeltaMiB, 12);
  assert.equal(out.stableProcessFamily.medianDeltaMiB, 0);
  assert.equal(out.roles.some((r) => r.role === "renderer"), false);
  assert.match(out.warnings.join(" "), /churn/i);
});

test("unclassified WebView2 subprocesses are not counted as role-resolved", () => {
  const raw = fixture();
  raw.processRoles.find((p) => p.pid === 444).role = "unknown-webview2";
  const out = analyzeRetention(raw);
  assert.equal(out.roleCoverage.stableKnown, 2);
  assert.equal(out.roleCoverage.stableUnknown, 1);
  assert.match(out.warnings.join(" "), /roles lack/i);
});

test("interrupted acquisition is never analyzed as successful retention", () => {
  const raw = fixture();
  raw.completed = false;
  raw.abortReason = "ROOT_IDENTITY_LOST";
  assert.throws(() => analyzeRetention(raw), /Incomplete acquisition/);
});

test("missing root, duplicate members, inconsistent totals and nonmonotonic times fail closed", () => {
  const missingRoot = fixture();
  missingRoot.samples[2].members.shift();
  missingRoot.samples[2].processCount = 2;
  missingRoot.samples[2].totalPrivateMiB = 222;
  assert.throws(() => analyzeRetention(missingRoot), /root identity/i);

  const duplicate = fixture();
  duplicate.samples[2].members.push({ ...duplicate.samples[2].members[0] });
  duplicate.samples[2].processCount = 4;
  duplicate.samples[2].totalPrivateMiB += 40;
  assert.throws(() => analyzeRetention(duplicate), /Duplicate member/);

  const mismatch = fixture();
  mismatch.samples[2].totalPrivateMiB += 80;
  assert.throws(() => analyzeRetention(mismatch), /inconsistent/);

  const badTime = fixture();
  badTime.samples[5].elapsedSeconds = badTime.samples[4].elapsedSeconds;
  assert.throws(() => analyzeRetention(badTime), /Invalid sample/);
});

test("Windows role discovery shell tests classify without inspecting/mutating user processes", {
  skip: process.platform !== "win32" ? "Windows PowerShell-only" : false,
}, () => {
  const script = fileURLToPath(new URL("../scripts/audit-task-webview2-retention.ps1", import.meta.url));
  const outcome = spawnSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-File", script, "-SelfTest",
  ], { encoding: "utf8", timeout: 30000, windowsHide: true });
  assert.ifError(outcome.error);
  assert.equal(outcome.status, 0, outcome.stderr || outcome.stdout);
  assert.match(outcome.stdout, /PASS WebView2 role classification: 7 cases/);
});
