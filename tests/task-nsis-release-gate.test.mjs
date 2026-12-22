import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  fingerprintReleaseInputs,
  unexpectedReleaseExecutables,
  validateGeneratedNsisInstaller,
} from "../scripts/build-windows-mcp-release.mjs";

const scriptPath = fileURLToPath(new URL("../scripts/build-windows-mcp-release.mjs", import.meta.url));
const templatePath = fileURLToPath(new URL("../src-tauri/installer-template.nsi", import.meta.url));
const templateSource = readFileSync(templatePath, "utf8");
const releaseOverlay = JSON.parse(readFileSync(new URL("../src-tauri/tauri.release.conf.json", import.meta.url), "utf8"));

test("release-dir gate lists every unexpected executable without touching the filesystem", () => {
  const entries = [
    "task.exe",
    "TaskManagerBridge.exe",
    "task-mcp.exe",
    "task-metric-parity.exe",
    "task-rescue.exe",
    "readme.txt",
  ];
  assert.deepEqual(unexpectedReleaseExecutables(entries), [
    "task-metric-parity.exe",
    "task-rescue.exe",
  ]);
  assert.deepEqual(unexpectedReleaseExecutables([]), []);
  assert.deepEqual(unexpectedReleaseExecutables(["TASK.EXE", "TaskManagerBridge.EXE", "TASK-MCP.EXE"]), []);
});

test("bundle refuses unexpected executables instead of deleting pre-existing work", () => {
  const source = readFileSync(scriptPath, "utf8");
  assert.match(source, /Refusing to bundle: unapproved executable\(s\) already exist/);
  assert.doesNotMatch(source, /Removed unapproved executable/);

  const gateStart = source.indexOf("const unexpected =");
  const gateEnd = source.indexOf("// The bundler embeds the sidecar");
  assert.ok(gateStart >= 0 && gateEnd > gateStart, "expected a distinct pre-bundle gate");
  const gate = source.slice(gateStart, gateEnd);
  assert.doesNotMatch(gate, /unlinkSync/, "the negative gate must not delete artifacts");
  assert.match(gate, /unexpectedReleaseExecutables/);
  assert.match(gate, /Refusing to bundle/);
});

test("source freeze detects edited bytes and added or removed files", () => {
  const root = mkdtempSync(join(tmpdir(), "task-source-fingerprint-"));
  try {
    const directory = join(root, "src", "components");
    mkdirSync(directory, { recursive: true });
    const file = join(directory, "task.tsx");
    writeFileSync(file, "const text = 'before';\n");
    const first = fingerprintReleaseInputs(root);
    assert.equal(first.fileCount, 1);
    assert.deepEqual(fingerprintReleaseInputs(root), first);
    writeFileSync(file, "const text = 'after';\n");
    const changed = fingerprintReleaseInputs(root);
    assert.notEqual(changed.sha256, first.sha256);
    const added = join(directory, "second.tsx");
    writeFileSync(added, "export const ok = true;\n");
    assert.equal(fingerprintReleaseInputs(root).fileCount, 2);
    rmSync(added);
    assert.deepEqual(fingerprintReleaseInputs(root), changed);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("custom Tauri NSIS template is bound into release provenance", () => {
  const root = mkdtempSync(join(tmpdir(), "task-nsis-template-fingerprint-"));
  try {
    const tauriDir = join(root, "src-tauri");
    mkdirSync(tauriDir, { recursive: true });
    const template = join(tauriDir, "installer-template.nsi");
    writeFileSync(template, "safe template\n");
    const first = fingerprintReleaseInputs(root);
    assert.equal(first.fileCount, 1);
    writeFileSync(template, "changed template\n");
    assert.notEqual(fingerprintReleaseInputs(root).sha256, first.sha256);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("generated NSIS gate rejects an executable prior UninstallString", () => {
  const safe = [
    "Function PageLeaveReinstall",
    "  Goto reinst_done",
    "  reinst_uninstall:",
    `    MessageBox MB_ICONSTOP|MB_OK "Task setup refuses to launch a previous installation's uninstaller elevated"`,
    "    Abort",
    "  reinst_done:",
    "FunctionEnd",
    "Section Install",
    "  !insertmacro NSIS_HOOK_PREINSTALL",
    "SectionEnd",
  ].join("\n");
  assert.deepEqual(validateGeneratedNsisInstaller(safe), {
    passed: true,
    priorUninstallerExecution: "refused",
    preinstallHookAfterReinstallPage: true,
  });
  assert.throws(
    () => validateGeneratedNsisInstaller(safe.replace("    Abort", "    ExecWait '$R1' $0")),
    /executes a prior UninstallString/,
  );
});

test("Task's configured Tauri template blocks prior uninstaller execution on every reinstall path", () => {
  assert.equal(releaseOverlay.bundle.windows.nsis.template, "installer-template.nsi");
  assert.deepEqual(validateGeneratedNsisInstaller(templateSource), {
    passed: true,
    priorUninstallerExecution: "refused",
    preinstallHookAfterReinstallPage: true,
  });
  const pageStart = templateSource.indexOf("Function PageLeaveReinstall");
  const pageEnd = templateSource.indexOf("FunctionEnd", pageStart);
  const page = templateSource.slice(pageStart, pageEnd);
  assert.ok(page.indexOf("$WixMode") < page.indexOf("$UpdateMode"),
    "WiX migration cannot bypass the prior-uninstaller refusal through update mode");
  assert.match(page, /\$PassiveMode\s*=\s*1[\s\S]*?Goto reinst_done/,
    "passive upgrades proceed in place rather than launching an old uninstaller");
  assert.match(page, /ElseIf\}\s+\$R0\s*=\s*1[\s\S]*?Goto reinst_uninstall/,
    "the legacy uninstall choice is explicitly gated for upgrades");
  const defaultStart = templateSource.indexOf("; On upgrades and allowed downgrades");
  const defaultEnd = templateSource.indexOf("${NSD_SetFocus}", defaultStart);
  const defaultSelection = templateSource.slice(defaultStart, defaultEnd);
  assert.match(defaultSelection, /ElseIf\}\s+\$R0\s*=\s*-1/);
  assert.match(defaultSelection, /!if "\$\{ALLOWDOWNGRADES\}" == "true"[\s\S]*?SendMessage \$R3[\s\S]*?!else\s+SendMessage \$R2/,
    "a disallowed downgrade cannot fall through the in-place-upgrade selection");
});

test("bridge rebuild and source freeze are mandatory before release certification", () => {
  const source = readFileSync(scriptPath, "utf8");
  assert.match(source, /Build TaskManagerBridge from current Rust source/);
  assert.match(source, /source files changed during the build/);
  assert.match(source, /const targetDirOverride = process\.env\.CARGO_TARGET_DIR/);
  assert.match(source, /const mcpTargetDir = targetDirOverride \?\? join\(ROOT, "agent-mcp", "target"\)/);
  assert.match(source, /const built = join\(mcpTargetDir, target, "release", "task-mcp\.exe"\)/);
  assert.match(source, /const tauriTargetDir = targetDirOverride \?\? join\(ROOT, "src-tauri", "target"\)/);
  const bridge = source.indexOf("Build TaskManagerBridge from current Rust source");
  const bundle = source.indexOf("Build VectorIPC-enabled Task NSIS installer containing matched MCP sidecar");
  const verify = source.indexOf("Certify NSIS executable allowlist and embedded MCP SHA-256");
  const fingerprint = source.indexOf("const sourceAfter = fingerprintReleaseInputs(ROOT)");
  assert.ok(bridge > 0 && bundle > bridge && verify > bundle && fingerprint > verify);
});
