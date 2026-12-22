#!/usr/bin/env node
/**
 * Read-only release artifact certification for Task's Windows NSIS package.
 * Requires 7-Zip as a local inspector; never runs the installer or the app.
 * Certifies all embedded executables against fresh release outputs. The bridge
 * and MCP sidecar MUST match byte-for-byte. Tauri's NSIS bundler changes the
 * application's unique "__TAURI_BUNDLE_TYPE_VAR_UNK" marker to "NSS". The only
 * allowed main-executable difference is this precisely verified 3-byte patch;
 * all other bytes remain exact. Raw hashes and comparison modes are reported.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_RELEASE_NAME = "Task_0.1.0_x64-setup.exe";
const APPROVED_EMBEDDED = [
  { name: "task", embedded: "task.exe", fresh: "task.exe" },
  { name: "mcp", embedded: "task-mcp.exe", fresh: null },
  { name: "bridge", embedded: "TaskManagerBridge.exe", fresh: "TaskManagerBridge.exe" },
];

export const FRESHNESS_TOLERANCE_MS = 1_000;

export function parseArchivePaths(listing) {
  const blocks = listing.split(/\r?\n(?=Path = )/);
  const paths = [];
  for (const block of blocks) {
    const path = /^Path = ([^\r\n]+)$/m.exec(block)?.[1];
    const method = /^Method = ([^\r\n]+)$/m.exec(block)?.[1];
    if (path && method && !/^Type = Nsis$/m.test(block)) {
      paths.push(path.replaceAll("\\", "/"));
    }
  }
  return paths;
}

export function inspectEntries(paths) {
  const files = new Set(paths.map((path) => path.toLowerCase()));
  const diagnostics = [...files].filter((path) =>
    /(?:^|\/)task-[^/]*\.exe$/.test(path) && !/(?:^|\/)task-mcp\.exe$/.test(path) && !/(?:^|\/)taskmanagerbridge\.exe$/.test(path));
  const missing = ["task.exe", "task-mcp.exe", "taskmanagerbridge.exe"].filter((path) => !files.has(path));
  return {
    includesApplication: files.has("task.exe"),
    includesMcp: files.has("task-mcp.exe"),
    includesBridge: files.has("taskmanagerbridge.exe"),
    unexpectedDiagnostics: diagnostics.sort(),
    missing,
    passed: missing.length === 0 && diagnostics.length === 0,
  };
}

export function resolveEntry(paths, name) {
  return paths.find((path) => path.toLowerCase() === name.toLowerCase()) || null;
}

const TAURI_UNKNOWN_MARKER = Buffer.from("__TAURI_BUNDLE_TYPE_VAR_UNK", "ascii");
const TAURI_NSIS_MARKER = Buffer.from("__TAURI_BUNDLE_TYPE_VAR_NSS", "ascii");

/** A strictly bounded exception for Tauri's observed NSIS bundle-type patch.
 * Reject collisions, wrong source markers, missing bytes and any additional
 * binary delta. There is no exception for companion executables.
 */
export function verifyTauriNsisBundleMarker(embedded, fresh) {
  if (embedded.length !== fresh.length) return false;
  const offset = fresh.indexOf(TAURI_UNKNOWN_MARKER);
  if (offset < 0 || fresh.indexOf(TAURI_UNKNOWN_MARKER, offset + 1) >= 0) return false;
  if (embedded.indexOf(TAURI_NSIS_MARKER) !== offset ||
      embedded.indexOf(TAURI_NSIS_MARKER, offset + 1) >= 0) return false;
  const expected = Buffer.from(fresh);
  TAURI_NSIS_MARKER.copy(expected, offset);
  return expected.equals(embedded);
}

export function evaluateArtifactHash(embedded, fresh, { allowTauriNsisBundleMarker = false } = {}) {
  const embeddedSha256 = createHash("sha256").update(embedded).digest("hex");
  const freshSha256 = createHash("sha256").update(fresh).digest("hex");
  const rawHashMatches = embeddedSha256 === freshSha256;
  const verifiedBundlePatch = !rawHashMatches && allowTauriNsisBundleMarker &&
    verifyTauriNsisBundleMarker(embedded, fresh);
  return {
    embeddedBytes: embedded.length,
    embeddedSha256,
    freshSha256,
    rawHashMatches,
    // Historical field means proven content equivalence, not identical raw
    // digests when Tauri has patched the application bundle-type marker.
    hashMatches: rawHashMatches || verifiedBundlePatch,
    verificationMode: rawHashMatches ? "exact" :
      verifiedBundlePatch ? "tauri-nsis-bundle-type-3-byte-patch" : "mismatch",
  };
}

export function freshnessReport({ installerMtimeMs, sources, toleranceMs = FRESHNESS_TOLERANCE_MS }) {
  const stale = [];
  for (const source of sources) {
    if (!Number.isFinite(source.mtimeMs)) continue;
    if (source.mtimeMs - installerMtimeMs > toleranceMs) {
      stale.push({
        name: source.name,
        path: source.path,
        sourceMtimeMs: source.mtimeMs,
        installerMtimeMs,
      });
    }
  }
  return { fresh: stale.length === 0, toleranceMs, stale };
}

function main(argv = process.argv.slice(2)) {
  const args = argv;
  const allowedFlags = new Set(["--self-test", "--installer", "--target", "--seven-zip", "--release-dir"]);
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (!allowedFlags.has(key)) throw new Error("Unexpected argument: " + key);
    if (key !== "--self-test") {
      if (i + 1 >= args.length || args[i + 1].startsWith("--")) throw new Error("Missing value for " + key);
      i++;
    }
  }
  const option = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : fallback;
  };

  if (args.includes("--self-test")) {
    const listing = [
      "Path = example.exe\nType = Nsis\nMethod = LZMA:23",
      "Path = task.exe\nSize = 34\nMethod = LZMA:23",
      "Path = task-mcp.exe\nSize = 7\nMethod = LZMA:23",
      "Path = TaskManagerBridge.exe\nSize = 9\nMethod = LZMA:23",
    ].join("\n");
    const paths = parseArchivePaths(listing);
    assert.deepEqual(paths, ["task.exe", "task-mcp.exe", "TaskManagerBridge.exe"]);
    assert.equal(inspectEntries(paths).passed, true);
    assert.equal(inspectEntries(paths.filter((path) => path !== "TaskManagerBridge.exe")).passed, false);
    assert.deepEqual(inspectEntries([...paths, "task-metric-parity.exe"]).unexpectedDiagnostics, [
      "task-metric-parity.exe",
    ]);
    assert.equal(inspectEntries(["task.exe"]).passed, false);
    console.log(JSON.stringify({ kind: "task-nsis-inspector-selftest", passed: true, cases: 5 }));
    process.exit(0);
  }

  if (process.platform !== "win32") throw new Error("NSIS release inspection requires Windows.");
  const target = option("--target", "x86_64-pc-windows-msvc");
  if (target !== "x86_64-pc-windows-msvc") {
    throw new Error("Installer inspection currently supports the certified x64 Windows target only.");
  }
  const releaseDir = resolve(option("--release-dir", join(root, "src-tauri", "target", target, "release")));
  const installer = resolve(option("--installer", join(releaseDir, "bundle", "nsis", DEFAULT_RELEASE_NAME)));
  const sidecar = join(root, "src-tauri", "binaries", "task-mcp-" + target + ".exe");
  const freshPaths = {
    task: join(releaseDir, "task.exe"),
    mcp: sidecar,
    bridge: join(releaseDir, "TaskManagerBridge.exe"),
  };
  const sevenZipDefault = [
    "C:\\Program Files\\7-Zip\\7z.exe",
    // 7-Zip installs to Program Files (x86) for its 32-bit/x64-package layout on
    // many hosts, including this one. Probing both keeps the release gate runnable
    // without a manual --seven-zip flag, while still failing if neither exists.
    "C:\\Program Files (x86)\\7-Zip\\7z.exe",
  ].find(candidate => existsSync(candidate))
    || "C:\\Program Files\\7-Zip\\7z.exe";
  const sevenZip = option("--seven-zip", process.env.TASK_7ZIP || sevenZipDefault);
  if (!existsSync(installer)) throw new Error("NSIS installer is missing: " + installer);
  const missingFresh = Object.entries(freshPaths)
    .filter(([, path]) => !existsSync(path))
    .map(([name, path]) => name + ": " + path);
  if (missingFresh.length > 0) {
    throw new Error("Fresh release artifact(s) missing (build them before certifying): " + missingFresh.join(", "));
  }
  if (!existsSync(sevenZip)) throw new Error("7-Zip inspection executable unavailable: " + sevenZip);

  function run(zargs, binary = false) {
    const result = spawnSync(sevenZip, zargs, {
      encoding: binary ? null : "utf8",
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
      timeout: 30_000,
    });
    if (result.error || result.status !== 0) {
      throw new Error("7-Zip archive inspection failed: " + (result.error?.message || result.stderr?.toString() || result.status));
    }
    return result.stdout;
  }

  const contents = parseArchivePaths(run(["l", "-slt", installer]));
  const check = inspectEntries(contents);
  const artifacts = {};
  for (const approved of APPROVED_EMBEDDED) {
    const archivePath = resolveEntry(contents, approved.embedded);
    if (!archivePath) throw new Error("Approved executable missing from installer archive: " + approved.embedded);
    const freshPath = freshPaths[approved.name];
    const embedded = run(["e", "-so", installer, archivePath], true);
    artifacts[approved.name] = {
      archivePath,
      freshPath,
      ...evaluateArtifactHash(embedded, readFileSync(freshPath), {
        allowTauriNsisBundleMarker: approved.name === "task",
      }),
    };
  }

  const installerStat = statSync(installer);
  const freshness = freshnessReport({
    installerMtimeMs: installerStat.mtimeMs,
    sources: Object.entries(freshPaths).map(([name, path]) => ({
      name,
      path,
      mtimeMs: statSync(path).mtimeMs,
    })),
  });
  const hashMatches = Object.values(artifacts).every((artifact) => artifact.hashMatches);
  const report = {
    kind: "task-nsis-release-audit",
    passed: check.passed && hashMatches && freshness.fresh,
    artifact: installer,
    bytes: installerStat.size,
    releaseDir,
    taskExecutableIncluded: check.includesApplication,
    mcpExecutableIncluded: check.includesMcp,
    bridgeExecutableIncluded: check.includesBridge,
    artifacts,
    hashMatches,
    taskHashMatches: artifacts.task.hashMatches,
    mcpHashMatches: artifacts.mcp.hashMatches,
    bridgeHashMatches: artifacts.bridge.hashMatches,
    // Backwards-compatible MCP fields retained for existing release tooling.
    mcpEmbeddedBytes: artifacts.mcp.embeddedBytes,
    mcpSha256: artifacts.mcp.embeddedSha256,
    stagedMcpSha256: artifacts.mcp.freshSha256,
    taskSha256: artifacts.task.embeddedSha256,
    stagedTaskSha256: artifacts.task.freshSha256,
    bridgeSha256: artifacts.bridge.embeddedSha256,
    stagedBridgeSha256: artifacts.bridge.freshSha256,
    freshness,
    unexpectedDiagnostics: check.unexpectedDiagnostics,
    missing: check.missing,
  };
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) main();
