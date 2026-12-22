import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  FRESHNESS_TOLERANCE_MS,
  evaluateArtifactHash,
  freshnessReport,
  inspectEntries,
  parseArchivePaths,
  resolveEntry,
  verifyTauriNsisBundleMarker,
} from "../scripts/verify-windows-mcp-installer.mjs";

const script = fileURLToPath(new URL("../scripts/verify-windows-mcp-installer.mjs", import.meta.url));

test("supervisor self-test fixture still requires the bridge and reports five cases", () => {
  const result = spawnSync(process.execPath, [script, "--self-test"], {
    encoding: "utf8",
    timeout: 35_000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    kind: "task-nsis-inspector-selftest", passed: true, cases: 5,
  });
});

test("archive allowlist requires task.exe, task-mcp.exe and TaskManagerBridge.exe", () => {
  const paths = ["task.exe", "task-mcp.exe", "TaskManagerBridge.exe"];
  assert.equal(inspectEntries(paths).passed, true);
  assert.equal(inspectEntries(paths.filter((path) => path !== "TaskManagerBridge.exe")).passed, false);
  assert.deepEqual(inspectEntries([...paths, "task-metric-parity.exe"]).unexpectedDiagnostics, [
    "task-metric-parity.exe",
  ]);
});

test("archive entries resolve case-insensitively for extraction", () => {
  const paths = ["Task.exe", "TASK-MCP.EXE", "TaskManagerBridge.exe"];
  assert.equal(resolveEntry(paths, "task.exe"), "Task.exe");
  assert.equal(resolveEntry(paths, "taskmanagerbridge.exe"), "TaskManagerBridge.exe");
  assert.equal(resolveEntry(paths, "missing.exe"), null);
});

test("embedded artifact hash comparison requires byte identity", () => {
  const same = evaluateArtifactHash(Buffer.from("bridge"), Buffer.from("bridge"));
  assert.equal(same.hashMatches, true);
  assert.equal(same.rawHashMatches, true);
  assert.equal(same.verificationMode, "exact");
  assert.equal(same.embeddedBytes, 6);
  assert.equal(same.embeddedSha256, same.freshSha256);

  const different = evaluateArtifactHash(Buffer.from("bridge"), Buffer.from("Bridge"));
  assert.equal(different.hashMatches, false);
  assert.equal(different.verificationMode, "mismatch");
});

test("only main Task.exe can differ by Tauri's exact UNK to NSS bundle patch", () => {
  const prefix = Buffer.from("MZ fake PE header and immutable executable bytes.");
  const suffix = Buffer.from("another immutable tail for integrity comparison");
  const fresh = Buffer.concat([prefix, Buffer.from("__TAURI_BUNDLE_TYPE_VAR_UNK"), suffix]);
  const embedded = Buffer.from(fresh);
  embedded.write("NSS", prefix.length + "__TAURI_BUNDLE_TYPE_VAR_".length, "ascii");
  assert.equal(verifyTauriNsisBundleMarker(embedded, fresh), true);
  const task = evaluateArtifactHash(embedded, fresh, { allowTauriNsisBundleMarker: true });
  assert.equal(task.hashMatches, true);
  assert.equal(task.rawHashMatches, false);
  assert.equal(task.verificationMode, "tauri-nsis-bundle-type-3-byte-patch");
  assert.notEqual(task.embeddedSha256, task.freshSha256,
    "the audit must report the actual different raw SHA-256 digests");
  assert.equal(evaluateArtifactHash(embedded, fresh).hashMatches, false,
    "MCP and bridge require exact raw SHA-256");
});

test("Tauri marker exception refuses extra binary tampering and collisions", () => {
  const original = Buffer.from("header.__TAURI_BUNDLE_TYPE_VAR_UNK.trailer");
  const correct = Buffer.from("header.__TAURI_BUNDLE_TYPE_VAR_NSS.trailer");
  const tampered = Buffer.from(correct);
  tampered[1] ^= 1;
  assert.equal(verifyTauriNsisBundleMarker(correct, original), true);
  assert.equal(verifyTauriNsisBundleMarker(tampered, original), false);
  assert.equal(verifyTauriNsisBundleMarker(
    Buffer.from(correct.toString().replace("NSS", "MSI")), original,
  ), false);
  assert.equal(verifyTauriNsisBundleMarker(
    Buffer.concat([correct, correct]), Buffer.concat([original, original]),
  ), false, "duplicate bundle marker must be rejected");
  assert.equal(verifyTauriNsisBundleMarker(correct.subarray(0, -1), original), false);
  assert.equal(verifyTauriNsisBundleMarker(correct, Buffer.from("unrelated")), false);
  assert.equal(evaluateArtifactHash(tampered, original, {
    allowTauriNsisBundleMarker: true,
  }).hashMatches, false);
});

test("freshness reports an installer older than a fresh build artifact", () => {
  const sources = [
    { name: "task", path: "task.exe", mtimeMs: 2_000 },
    { name: "bridge", path: "TaskManagerBridge.exe", mtimeMs: 3_000 },
  ];
  const fresh = freshnessReport({ installerMtimeMs: 5_000, sources });
  assert.equal(fresh.fresh, true);
  assert.deepEqual(fresh.stale, []);

  const stale = freshnessReport({ installerMtimeMs: 1_000, sources: [
    { name: "task", path: "task.exe", mtimeMs: 2_500 },
    { name: "bridge", path: "TaskManagerBridge.exe", mtimeMs: 3_000 },
  ] });
  assert.equal(stale.fresh, false);
  assert.deepEqual(stale.stale.map((entry) => entry.name), ["task", "bridge"]);

  const tolerance = freshnessReport({
    installerMtimeMs: 2_000,
    sources: [{ name: "task", path: "task.exe", mtimeMs: 2_000 + FRESHNESS_TOLERANCE_MS }],
  });
  assert.equal(tolerance.fresh, true, "tolerance absorbs filesystem timestamp granularity");
});

test("archive listing parser ignores NSIS header blocks", () => {
  const listing = [
    "Path = example.exe\nType = Nsis\nMethod = LZMA:23",
    "Path = task.exe\nSize = 34\nMethod = LZMA:23",
    "Path = sub\\TaskManagerBridge.exe\nSize = 9\nMethod = LZMA:23",
  ].join("\n");
  assert.deepEqual(parseArchivePaths(listing), ["task.exe", "sub/TaskManagerBridge.exe"]);
});
