#!/usr/bin/env node
/**
 * Explicit Windows release lane for Task's lazy MCP stdio companion.
 * Nothing is installed, registered, launched, or elevated by this script.
 * The ordinary Tauri development config remains untouched.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readSync,
  readFileSync, readdirSync, renameSync, statSync, unlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OVERLAY = join(ROOT, "src-tauri", "tauri.release.conf.json");
const targetDirOverride = process.env.CARGO_TARGET_DIR
  ? resolve(process.env.CARGO_TARGET_DIR)
  : null;
const mcpTargetDir = targetDirOverride ?? join(ROOT, "agent-mcp", "target");
const tauriTargetDir = targetDirOverride ?? join(ROOT, "src-tauri", "target");
const ALLOWED = {
  "x86_64-pc-windows-msvc": 0x8664,
  "aarch64-pc-windows-msvc": 0xaa64,
};
const APPROVED_RELEASE_EXECUTABLES = ["task.exe", "task-mcp.exe", "taskmanagerbridge.exe"];

// Git does not yet contain commits for this workspace. Preserve source
// provenance by requiring the exact input bytes AND file inventory to remain
// unchanged throughout the multistage Windows build. Otherwise a Rust/React
// edit while Cargo is compiling could result in an old binary in a new NSIS
// archive that nevertheless passes a binary-to-archive hash comparison.
const RELEASE_INPUT_DIRS = [
  "src", "src-tauri/src", "agent-mcp/src",
  // Exact merged native source and safe Rust wrappers are part of the release
  // integrity boundary. Prior builds omitted these inputs and could silently
  // mix native code from one checkout with binaries from another.
  "crates/vectoripc/src", "crates/vectoripc-sys/src",
  "crates/vectoripc-sys/vendor",
  // Installed layout and WebView2 entitlements are release inputs too.
  // Do NOT hash generated target/, gen/, or staged binaries/ directories:
  // those intentionally change during the build.
  "src-tauri/icons", "src-tauri/capabilities",
  "src-tauri/resources", "src-tauri/.cargo",
];
const RELEASE_INPUT_FILES = [
  "index.html", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
  "tsconfig.json", "tsconfig.app.json", "tsconfig.node.json",
  "vite.config.ts", "postcss.config.js", "postcss.config.cjs",
  "postcss.config.mjs", "tailwind.config.ts",
  "src-tauri/Cargo.toml", "src-tauri/Cargo.lock", "src-tauri/build.rs",
  "crates/vectoripc/Cargo.toml", "crates/vectoripc-sys/Cargo.toml",
  "crates/vectoripc-sys/build.rs",
  "src-tauri/tauri.conf.json", "src-tauri/tauri.release.conf.json",
  "src-tauri/installer-hooks.nsh", "src-tauri/installer-template.nsi", "agent-mcp/Cargo.toml",
  "agent-mcp/Cargo.lock", "scripts/build.mjs", "scripts/tauri.mjs",
  "scripts/build-windows-mcp-release.mjs", "scripts/verify-windows-mcp-installer.mjs",
];

export function fingerprintReleaseInputs(root = ROOT) {
  const files = [];
  function visit(relativeDir) {
    const absoluteDir = join(root, relativeDir);
    if (!existsSync(absoluteDir)) return;
    for (const entry of readdirSync(absoluteDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) {
        throw new Error("Refusing release source symlink: " + join(relativeDir, entry.name));
      }
      const relativePath = relativeDir + "/" + entry.name;
      if (entry.isDirectory()) visit(relativePath);
      else if (entry.isFile()) files.push(relativePath);
    }
  }
  for (const relativeDir of RELEASE_INPUT_DIRS) visit(relativeDir);
  for (const relativeFile of RELEASE_INPUT_FILES) {
    const absoluteFile = join(root, relativeFile);
    if (!existsSync(absoluteFile)) continue;
    const item = lstatSync(absoluteFile);
    if (!item.isFile() || item.isSymbolicLink()) {
      throw new Error("Refusing unexpected release source type: " + relativeFile);
    }
    files.push(relativeFile);
  }
  files.sort();
  const hash = createHash("sha256");
  for (const relativeFile of files) {
    const content = readFileSync(join(root, relativeFile));
    hash.update(relativeFile).update("\0");
    hash.update(String(content.length)).update("\0");
    hash.update(content).update("\0");
  }
  return { sha256: hash.digest("hex"), fileCount: files.length };
}

export function unexpectedReleaseExecutables(entries, approved = APPROVED_RELEASE_EXECUTABLES) {
  const approvedSet = new Set(approved.map((name) => name.toLowerCase()));
  return entries
    .filter((name) => name.toLowerCase().endsWith(".exe") && !approvedSet.has(name.toLowerCase()))
    .sort();
}

/** Certify the rendered Tauri template doesn't execute a prior UninstallString elevated. */
export function validateGeneratedNsisInstaller(source) {
  const pageStart = source.indexOf("Function PageLeaveReinstall");
  const pageEnd = source.indexOf("FunctionEnd", pageStart);
  if (pageStart < 0 || pageEnd < 0) {
    throw new Error("Generated NSIS script is missing PageLeaveReinstall");
  }
  const page = source.slice(pageStart, pageEnd);
  if (/\bExecWait\s+['`]?\$R1\b/i.test(page)) {
    throw new Error("Generated NSIS reinstall path executes a prior UninstallString");
  }
  if (!page.includes("Task setup refuses to launch a previous installation's uninstaller elevated")) {
    throw new Error("Generated NSIS reinstall path is missing the prior-uninstaller refusal");
  }
  const installSection = source.indexOf("Section Install", pageEnd);
  const preinstallHook = source.indexOf("!insertmacro NSIS_HOOK_PREINSTALL", installSection);
  if (installSection < 0 || preinstallHook < installSection) {
    throw new Error("Generated NSIS script is missing the post-reinstall PREINSTALL hook");
  }
  return {
    passed: true,
    priorUninstallerExecution: "refused",
    preinstallHookAfterReinstallPage: true,
  };
}

function main() {
const options = process.argv.slice(2);
const selected = ["--dry-run", "--self-test", "--prepare", "--verify", "--bundle"]
  .filter((flag) => options.includes(flag));
if (selected.length > 1) {
  throw new Error("Choose only one of --dry-run, --self-test, --prepare, --verify, --bundle.");
}
const mode = (selected[0] || "--dry-run").slice(2);
const targetArg = options.indexOf("--target");
if (targetArg >= 0 && !options[targetArg + 1]) throw new Error("--target needs a Rust target triple.");
const suppliedTarget = targetArg >= 0 ? options[targetArg + 1] : null;
const replaceStage = options.includes("--replace-staged");
const known = new Set([...selected, "--target", "--replace-staged"]);
for (let i = 0; i < options.length; i++) {
  if (options[i] === "--target") { i++; continue; }
  if (!known.has(options[i])) throw new Error("Unexpected option: " + options[i]);
}

function peMachineFromBuffer(bytes) {
  if (bytes.length < 0x40 || bytes.toString("ascii", 0, 2) !== "MZ") throw new Error("Not a Windows PE executable (MZ).");
  const peOffset = bytes.readUInt32LE(0x3c);
  if (peOffset < 0x40 || peOffset + 6 > bytes.length ||
      bytes.toString("ascii", peOffset, peOffset + 4) !== "PE\u0000\u0000") {
    throw new Error("Missing or invalid PE signature.");
  }
  return bytes.readUInt16LE(peOffset + 4);
}

function peMachineFromFile(file) {
  const descriptor = openSync(file, "r");
  try {
    const initial = Buffer.alloc(64);
    if (readSync(descriptor, initial, 0, 64, 0) !== 64) throw new Error("Executable too short.");
    if (initial.toString("ascii", 0, 2) !== "MZ") throw new Error("Not a Windows MZ executable.");
    const offset = initial.readUInt32LE(0x3c);
    const size = statSync(file).size;
    if (offset < 64 || offset + 6 > size || offset > 1024 * 1024) {
      throw new Error("Invalid PE header offset.");
    }
    const header = Buffer.alloc(6);
    if (readSync(descriptor, header, 0, 6, offset) !== 6 ||
        header.toString("ascii", 0, 4) !== "PE\u0000\u0000") {
      throw new Error("Invalid PE signature.");
    }
    return header.readUInt16LE(4);
  } finally { closeSync(descriptor); }
}

function hashFile(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function getHostTarget() {
  // On some Windows installations rustc is available only through a .cmd
  // shim; direct Node spawn("rustc") fails while cmd/PowerShell can resolve it.
  const cmd = process.platform === "win32" ? "cmd.exe" : "rustc";
  const args = process.platform === "win32" ? ["/d", "/s", "/c", "rustc", "-vV"] : ["-vV"];
  const result = spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8", windowsHide: true });
  if (result.error || result.status !== 0) {
    throw new Error("Rust host target unavailable; pass --target explicitly. " + (result.error?.message || result.stderr));
  }
  const match = /^host:\s*(\S+)\s*$/m.exec(result.stdout);
  if (!match) throw new Error("rustc -vV did not report a host triple.");
  return match[1];
}

function run(command, args, label) {
  console.error("[release] " + label);
  const result = spawnSync(command, args, { cwd: ROOT, stdio: "inherit", windowsHide: false });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(label + " failed: exit " + result.status);
}

function validateOverlay() {
  const config = JSON.parse(readFileSync(OVERLAY, "utf8"));
  assert.deepEqual(config.bundle?.externalBin, ["binaries/task-mcp"]);
  assert.deepEqual(config.bundle?.targets, ["nsis"]);
  assert.equal(config.bundle?.windows?.nsis?.template, "installer-template.nsi");
  return config;
}

function validatePeFile(path, target) {
  if (!existsSync(path)) throw new Error("Missing sidecar: " + path);
  const machine = peMachineFromFile(path);
  if (machine !== ALLOWED[target]) {
    throw new Error("Incorrect PE architecture in " + path + ": machine 0x" + machine.toString(16));
  }
  return { bytes: statSync(path).size, sha256: hashFile(path) };
}

function stage(source, destination, replace) {
  const sourceHash = hashFile(source);
  mkdirSync(dirname(destination), { recursive: true });
  if (existsSync(destination) && hashFile(destination) === sourceHash) return "unchanged";
  if (existsSync(destination) && !replace) {
    throw new Error("Staged sidecar differs; rerun with --replace-staged to explicitly replace it.");
  }
  const temp = destination + ".staging-" + process.pid;
  const backup = destination + ".previous-" + process.pid;
  try {
    copyFileSync(source, temp);
    if (hashFile(temp) !== sourceHash) throw new Error("Sidecar stage-copy integrity mismatch.");
    const hadPrevious = existsSync(destination);
    if (hadPrevious) renameSync(destination, backup);
    try {
      renameSync(temp, destination);
    } catch (error) {
      if (hadPrevious) renameSync(backup, destination);
      throw error;
    }
    if (hadPrevious) unlinkSync(backup);
    return hadPrevious ? "replaced" : "created";
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

if (mode === "self-test") {
  const fixture = Buffer.alloc(256);
  fixture.write("MZ", 0, "ascii");
  fixture.writeUInt32LE(128, 0x3c);
  fixture.write("PE\u0000\u0000", 128, "ascii");
  fixture.writeUInt16LE(0x8664, 132);
  assert.equal(peMachineFromBuffer(fixture), ALLOWED["x86_64-pc-windows-msvc"]);
  fixture.writeUInt16LE(0xaa64, 132);
  assert.equal(peMachineFromBuffer(fixture), ALLOWED["aarch64-pc-windows-msvc"]);
  fixture.write("XX", 0, "ascii");
  assert.throws(() => peMachineFromBuffer(fixture), /MZ/);
  validateOverlay();
  console.log(JSON.stringify({ kind: "task-release-mcp-selftest", passed: true, cases: 4 }));
  process.exit(0);
}

const target = suppliedTarget || getHostTarget();
if (!(target in ALLOWED)) throw new Error("Unsupported Windows MSVC target: " + target);
const manifest = join(ROOT, "agent-mcp", "Cargo.toml");
const built = join(mcpTargetDir, target, "release", "task-mcp.exe");
const staged = join(ROOT, "src-tauri", "binaries", "task-mcp-" + target + ".exe");
const cli = join(ROOT, "scripts", "tauri.mjs");
validateOverlay();
if (!existsSync(manifest)) throw new Error("Missing agent-mcp crate manifest.");
const plan = {
  kind: "task-windows-mcp-release",
  mode,
  target,
  manifest,
  built,
  staged,
  overlay: OVERLAY,
  externalBin: "binaries/task-mcp",
  bundleFormat: "nsis",
  stageAlreadyExists: existsSync(staged),
  vectoripc: {required:true,upstreamCommit:"fab6e9397ddcdb63b2faa5a30742a42bb5514d67",nativeCrateVersion:"0.1.4"},
  buildCommand: ["cargo", "build", "--manifest-path", manifest, "--features", "vectoripc", "--release", "--target", target],
  bundleCommand: [process.execPath, cli, "build", "--features", "vectoripc", "--config", OVERLAY, "--target", target, "--bundles", "nsis"],
};
if (mode === "dry-run") {
  console.log(JSON.stringify(plan, null, 2));
  process.exit(0);
}
if (process.platform !== "win32") throw new Error("Preparing and bundling require a Windows host.");
if (mode === "verify") {
  console.log(JSON.stringify({ ...plan, stage: validatePeFile(staged, target) }, null, 2));
  process.exit(0);
}
run("cmd.exe", ["/d", "/s", "/c", "cargo", "build", "--manifest-path", manifest,
  "--features", "vectoripc", "--release", "--target", target], "Build VectorIPC-enabled MCP release executable");
const source = validatePeFile(built, target);
const stageResult = stage(built, staged, replaceStage);
const verified = validatePeFile(staged, target);
if (source.sha256 !== verified.sha256) throw new Error("Staged MCP executable hash mismatch.");
console.log(JSON.stringify({ ...plan, stageResult, releaseMcp: verified }, null, 2));
if (mode === "bundle") {
  const sourceBaseline = fingerprintReleaseInputs(ROOT);
  // Tauri hook commands on some Windows hosts are launched under a shell that
  // cannot resolve even cmd/pnpm shims. Use the known Node executable to run
  // Task's existing production frontend build before handing assets to Tauri.
  run(process.execPath, [join(ROOT, "scripts", "build.mjs")], "Build production React/Vite frontend");
  // Tauri's main-application build may not rebuild all standalone [[bin]]
  // targets from current Rust sources. Build the IFEO bridge explicitly before
  // bundling, rather than trusting a stale executable in the release folder.
  run("cmd.exe", ["/d", "/s", "/c", "cargo", "build", "--manifest-path",
    join(ROOT, "src-tauri", "Cargo.toml"), "--release", "--target", target,
    "--features", "vectoripc", "--bin", "TaskManagerBridge"], "Build TaskManagerBridge from current Rust source");
  // A stale release directory is the actual leak vector: Cargo does not delete
  // outputs from a previous build, and Tauri's NSIS bundler emits a `File /a`
  // line for EVERY executable it finds there. Bin targets are gated behind
  // `--features diagnostics`, but a pre-existing binary from an older build
  // would still be bundled. Fail closed with the exact list instead of deleting
  // pre-existing work; an operator can quarantine those files or use an
  // isolated CARGO_TARGET_DIR.
  const releaseDir = join(tauriTargetDir, target, "release");
  const unexpected = existsSync(releaseDir)
    ? unexpectedReleaseExecutables(readdirSync(releaseDir))
    : [];
  if (unexpected.length > 0) {
    throw new Error(
      "Refusing to bundle: unapproved executable(s) already exist in the release directory. "
      + "This script will not delete them. Move/quarantine them or use an isolated CARGO_TARGET_DIR: "
      + unexpected.map((name) => join(releaseDir, name)).join(", "),
    );
  }
  // The bundler embeds the sidecar from the release directory. Place it
  // explicitly so a cleaned release directory can never omit the MCP surface.
  mkdirSync(releaseDir, { recursive: true });
  copyFileSync(staged, join(releaseDir, "task-mcp.exe"));
  console.log("[release] Placed MCP sidecar in release dir: task-mcp.exe");
  run(process.execPath, [cli, "build", "--features", "vectoripc", "--config", OVERLAY, "--target", target, "--bundles", "nsis"],
    "Build VectorIPC-enabled Task NSIS installer containing matched MCP sidecar");
  const nsisArchitecture = target === "aarch64-pc-windows-msvc" ? "arm64" : "x64";
  const generatedNsisScript = join(releaseDir, "nsis", nsisArchitecture, "installer.nsi");
  if (!existsSync(generatedNsisScript)) {
    throw new Error("Tauri did not leave its generated NSIS script for lifecycle verification: " + generatedNsisScript);
  }
  validateGeneratedNsisInstaller(readFileSync(generatedNsisScript, "utf8"));
  console.log("[release] Verified generated NSIS refuses prior-uninstaller execution before PREINSTALL");
  // A successful NSIS compilation is not sufficient: Cargo src/bin diagnostic
  // executables can leak into the installer even with --bin task. Fail closed
  // unless the REAL archive contains only approved application executables.
  // Certify the installer this run produced, not whatever happens to sit in the
  // default target directory: with CARGO_TARGET_DIR set, the verifier's default
  // path resolves to a different (possibly stale) artifact entirely.
  const bundleDir = join(releaseDir, "bundle", "nsis");
  const producedInstaller = existsSync(bundleDir)
    ? readdirSync(bundleDir).filter(name => /setup\.exe$/i.test(name))
        .map(name => join(bundleDir, name))
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
    : undefined;
  if (!producedInstaller) throw new Error("NSIS bundling reported success but produced no installer in " + bundleDir);
  console.log("[release] Certifying produced installer: " + producedInstaller);
  run(process.execPath, [join(ROOT, "scripts", "verify-windows-mcp-installer.mjs"),
    "--target", target, "--installer", producedInstaller, "--release-dir", releaseDir],
    "Certify NSIS executable allowlist and embedded MCP SHA-256");
  const sourceAfter = fingerprintReleaseInputs(ROOT);
  if (sourceBaseline.sha256 !== sourceAfter.sha256 ||
      sourceBaseline.fileCount !== sourceAfter.fileCount) {
    throw new Error(
      "Release certification refused: source files changed during the build. " +
      "Do not distribute this artifact; rebuild from a stable source snapshot."
    );
  }
  console.log(JSON.stringify({
    kind: "task-release-source-freeze",
    passed: true,
    sourceFileCount: sourceAfter.fileCount,
    sourceSha256: sourceAfter.sha256,
    installer: producedInstaller,
    installerBytes: statSync(producedInstaller).size,
    installerSha256: hashFile(producedInstaller),
  }, null, 2));
  }
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) main();
