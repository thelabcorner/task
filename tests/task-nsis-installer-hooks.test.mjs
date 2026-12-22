import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const hooksPath = fileURLToPath(new URL("../src-tauri/installer-hooks.nsh", import.meta.url));
const hooksSource = readFileSync(hooksPath, "utf8");
const installerSource = readFileSync(new URL("../src-tauri/installer-template.nsi", import.meta.url), "utf8");

function stripComments(source) {
  return source
    .split(/\r?\n/)
    .map((line) => {
      const index = line.indexOf(";");
      return index >= 0 ? line.slice(0, index) : line;
    })
    .join("\n");
}

function macroBody(name, source = hooksSource) {
  const text = stripComments(source);
  const header = "!macro " + name;
  const start = text.indexOf(header);
  assert.notEqual(start, -1, "missing macro " + name);
  const afterHeader = text.indexOf("\n", start);
  assert.notEqual(afterHeader, -1, "malformed macro " + name);
  const end = text.indexOf("!macroend", afterHeader);
  assert.notEqual(end, -1, "unterminated macro " + name);
  return text.slice(afterHeader + 1, end);
}

test("PREUNINSTALL removes exactly-owned 64-bit Debugger without running installed EXEs as admin", () => {
  const shared = macroBody("TaskIfeoRemoveOwned");
  const reader = macroBody("TaskIfeoReadLiveDebugger");

  assert.match(reader, /SetRegView\s+64/);
  assert.match(reader, /RegOpenKeyExW/);
  assert.match(reader, /RegQueryValueExW/);
  assert.match(reader, /StrCmp\s+\$1\s+2\s+\S+_Absent/,
    "ERROR_FILE_NOT_FOUND is the only absent-key/value outcome");
  assert.match(reader, /IfErrors\s+\S+_Error/,
    "ReadRegStr failure after an open/query must remain an error");
  assert.match(reader, /StrCpy\s+\$R7\s+3/,
    "non-absence registry failures must be distinguishable from an empty value");
  assert.match(shared, /ClearErrors/);
  assert.match(shared, /StrCmp\s+\$R9.*TaskManagerBridge\.exe/);
  assert.match(shared, /DeleteRegValue\s+HKLM/);
  assert.match(shared, /IfErrors\s+\S+/);
  assert.doesNotMatch(shared, /ExecWait|ExecShell|nsExec|--remove-owned-ifeo|IfFileExists\s+"\$R9"/);
  const rechecks = shared.match(/!insertmacro\s+TaskIfeoCheckLiveOwned/g) || [];
  assert.equal(rechecks.length, 2, "ambiguous and concurrent-change paths must re-read IFEO");
  assert.ok((shared.match(/\bAbort\b/g) || []).length >= 1);
  assert.ok(shared.indexOf("!insertmacro TaskIfeoReadLiveDebugger") < shared.indexOf("DeleteRegValue"));
  assert.match(shared, /!insertmacro\s+TaskIfeoReadLiveDebugger\s+\S+_VerifyDelete/);
  assert.match(shared, /StrCmp\s+\$R7\s+0\s+\S+_Removed\s+\S+_DeleteFailed/);
});

test("owned detection is case-insensitive and covers extended path prefixes", () => {
  const live = macroBody("TaskIfeoCheckLiveOwned");
  const reader = macroBody("TaskIfeoReadLiveDebugger");
  const code = stripComments(hooksSource);

  assert.match(code, /Image File Execution Options\\taskmgr\.exe/);
  assert.match(reader, /SetRegView\s+64/);
  assert.match(reader, /ReadRegStr\s+\$R9\s+HKLM\s+"\$\{TASK_IFEO_KEY\}"\s+"Debugger"/);
  assert.match(reader, /SetRegView\s+lastused/);

  // Windows executable paths ignore case, but the Rust CLI flag does not.
  // First enforce the exact flag suffix, then compare the path ignoring case.
  assert.match(live, /StrCpy\s+\$R8\s+\$R9\s+19\s+-19/);
  assert.match(live, /StrCmpS\s+\$R8\s+" --task-ifeo-bridge"/);
  assert.match(live, /StrCmp\s+\$R9\s+.*TaskManagerBridge\.exe.*--task-ifeo-bridge/);

  // Conservative same-executable tail for \\?\ and other path spellings.
  assert.ok(live.includes('TaskManagerBridge.exe" --task-ifeo-bridge'));
  assert.match(live, /IntCmp\s+\$R3\s+\$R5/);
});

test("registry read errors fail closed while absent values remain removable-safe", () => {
  const reader = macroBody("TaskIfeoReadLiveDebugger");
  const cleanup = macroBody("TaskIfeoRemoveOwned");
  const preInstall = macroBody("NSIS_HOOK_PREINSTALL");

  assert.match(reader, /StrCmp\s+\$1\s+2\s+\S+_Absent/);
  assert.match(reader, /StrCmp\s+\$1\s+0\s+\S+_Opened/);
  assert.match(reader, /Goto\s+\S+_Error/);
  assert.match(cleanup, /StrCmp\s+\$R7\s+3\s+\S+_Ambiguous/,
    "uninstall must abort if it cannot inspect the Debugger value");
  assert.match(preInstall, /StrCmp\s+\$R7\s+3\s+TaskIfeoPreInstallReadFailed/,
    "an unreadable value must not be mistaken for absence before file copy");
  assert.match(preInstall, /TaskIfeoPreInstallReadFailed:[\s\S]*?Abort/);
});

test("PREINSTALL stays read-only but refuses a relocated Task debugger before copying files", () => {
  const preInstall = macroBody("NSIS_HOOK_PREINSTALL");
  assert.doesNotMatch(preInstall, /ExecWait|TaskIfeoRemoveOwned|--remove-owned-ifeo|--set-ifeo-enabled/);
  assert.doesNotMatch(preInstall, /DeleteReg|RegDelete|RegWrite|WriteReg/);
  assert.match(preInstall, /StrCmp\s+\$R9.*TaskManagerBridge\.exe/);
  assert.match(preInstall, /!insertmacro\s+TaskIfeoCheckLiveOwned/);
  assert.match(preInstall, /StrCmpS\s+\$R8\s+" --task-ifeo-bridge"/);
  assert.match(preInstall, /\bAbort\b/, "relocated owned value must abort before copying");
});

test("POSTINSTALL never re-enables and rejects missing files and a relocated owned pointer", () => {
  const postInstall = macroBody("NSIS_HOOK_POSTINSTALL");

  assert.doesNotMatch(postInstall, /--set-ifeo-enabled|--remove-owned-ifeo|ExecWait/);
  assert.doesNotMatch(postInstall, /DeleteReg|RegDelete|RegWrite|WriteReg/);
  assert.match(postInstall, /StrCmp\s+\$R9.*TaskManagerBridge\.exe/);
  assert.match(postInstall, /!insertmacro\s+TaskIfeoCheckLiveOwned/);
  assert.match(postInstall, /StrCmpS\s+\$R8\s+" --task-ifeo-bridge"/);
  assert.match(postInstall, /IfFileExists\s+"\$INSTDIR\\Task\.exe"\s+0\s+\S+/);
  assert.match(postInstall, /IfFileExists\s+"\$INSTDIR\\TaskManagerBridge\.exe"\s+0\s+\S+/);
  assert.match(postInstall, /\bAbort\b/);
  assert.match(postInstall, /TaskIfeoPostInstallMoved/);
});

test("PREUNINSTALL closes the app before mutating IFEO", () => {
  const preUninstall = macroBody("NSIS_HOOK_PREUNINSTALL");

  assert.match(preUninstall, /!ifmacrodef\s+CheckIfAppIsRunning/);
  const check = preUninstall.indexOf("!insertmacro CheckIfAppIsRunning");
  const remove = preUninstall.indexOf("!insertmacro TaskIfeoRemoveOwned");
  assert.ok(check >= 0 && remove > check, "app-running check must precede IFEO cleanup");
  for (const name of ["task-mcp.exe", "TaskManagerBridge.exe"]) {
    const pos = preUninstall.indexOf(name);
    assert.ok(pos >= 0 && pos < remove, name + " must be checked before IFEO cleanup");
  }
});

test("upgrade checks every shipped executable before copying and fails on payload errors", () => {
  const install = stripComments(installerSource).split("Section Install")[1].split("SectionEnd")[0];
  const copy = install.indexOf('File "${MAINBINARYSRCPATH}"');
  assert.ok(copy > 0);
  for (const name of ["task-mcp.exe", "TaskManagerBridge.exe"]) {
    const check = install.indexOf('CheckIfAppIsRunning "$INSTDIR\\' + name + '"');
    assert.ok(check >= 0 && check < copy, name + " must be checked before first copy");
    const probe = install.indexOf('TaskRequireReplaceable "$INSTDIR\\' + name + '"');
    assert.ok(probe > check && probe < copy, name + " must be probed before first copy");
  }
  assert.match(install, /SetOverwrite on\s+ClearErrors\s+File "\$\{MAINBINARYSRCPATH\}"\s+IfErrors TaskPayloadCopyFailed/);
  assert.match(install, /File \/a "\/oname=\{\{this\}\}".*\s+IfErrors TaskPayloadCopyFailed/);
  assert.match(install, /TaskPayloadCopyFailed:\s+SetErrorLevel 1[\s\S]*?TaskPayloadCopyAbort:\s+Abort/);
});

test("hooks allow exactly one narrowly scoped direct delete; no elevated installed EXE launches", () => {
  const code = stripComments(hooksSource);
  const deletions = code.match(/^\s*DeleteRegValue\s+.+$/gm) || [];
  assert.equal(deletions.length, 1, "only Debugger may be removed by installer");
  assert.match(deletions[0], /DeleteRegValue\s+HKLM\s+.+\s+"Debugger"/);
  assert.doesNotMatch(code, /DeleteRegKey|RegWrite|WriteReg(?:Str|Value|DWORD)|ExecWait|ExecShell|nsExec/i);
  assert.doesNotMatch(code, /Delete\s+"?\$INSTDIR/i);
});

test("uninstall enforces case-sensitive debugger flag before both ownership checks", () => {
  const code = macroBody("TaskIfeoRemoveOwned");
  assert.ok((code.match(/StrCpy\s+\$R8\s+\$R9\s+19\s+-19/g) || []).length >= 2);
  assert.ok((code.match(/StrCmpS\s+\$R8\s+" --task-ifeo-bridge"/g) || []).length >= 2);
  const beforeDelete = code.slice(0, code.indexOf("DeleteRegValue"));
  assert.match(beforeDelete, /StrCmpS\s+\$R8\s+" --task-ifeo-bridge"/);
});

test("silent installs and uninstalls do not block on a modal message", () => {
  const code = stripComments(hooksSource);
  const messages = code.match(/\bMessageBox\b/g) || [];
  const silentGuards = code.match(/\bIfSilent\b/g) || [];
  assert.ok(messages.length >= 1);
  assert.ok(silentGuards.length >= messages.length, "each MessageBox needs an IfSilent guard");
});

function findMakensis() {
  const candidates = [
    process.env.TASK_MAKENSIS,
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "tauri", "NSIS", "makensis.exe") : null,
    "C:\\Program Files (x86)\\NSIS\\makensis.exe",
    "C:\\Program Files\\NSIS\\makensis.exe",
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate)) || null;
}

const makensis = findMakensis();

function compileHarness(withAppCheck) {
  const directory = mkdtempSync(join(tmpdir(), "task-nsis-hooks-"));
  try {
    copyFileSync(hooksPath, join(directory, "installer-hooks.nsh"));
    const lines = [
      "Unicode true",
      'Name "TaskHookSyntax"',
      'OutFile "hook-syntax.exe"',
      'InstallDir "$TEMP\\TaskHookSyntax"',
    ];
    if (withAppCheck) {
      lines.push("!macro CheckIfAppIsRunning executablePath productName");
      lines.push("!macroend");
    }
    lines.push('!include "installer-hooks.nsh"');
    lines.push('Section "Install"');
    lines.push('  WriteUninstaller "$TEMP\\TaskHookSyntax-uninstall.exe"');
    lines.push("  !insertmacro NSIS_HOOK_PREINSTALL");
    lines.push('  !insertmacro TaskRequireReplaceable "$INSTDIR\\task-mcp.exe" TestPayload');
    lines.push("  !insertmacro NSIS_HOOK_POSTINSTALL");
    lines.push("SectionEnd");
    lines.push('Section "Uninstall"');
    lines.push("  !insertmacro NSIS_HOOK_PREUNINSTALL");
    lines.push("SectionEnd");
    lines.push("");
    writeFileSync(join(directory, "hook-syntax.nsi"), lines.join("\n"));

    const result = spawnSync(makensis, ["/V2", "hook-syntax.nsi"], {
      cwd: directory,
      encoding: "utf8",
      timeout: 60_000,
      windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, (result.stdout || "") + "\n" + (result.stderr || ""));
    assert.ok(existsSync(join(directory, "hook-syntax.exe")), "NSIS did not emit the harness installer");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("installer hooks compile with the local NSIS toolchain", {
  skip: makensis ? false : "makensis is not available on this host",
}, () => {
  compileHarness(false);
  compileHarness(true);
});

test("native NSIS payload preflight accepts absent/unlocked files and refuses a locked file without modifying it", {
  skip: process.platform === "win32" && makensis ? false : "Windows NSIS required",
}, () => {
  const directory = mkdtempSync(join(tmpdir(), "task-payload-lock-"));
  const payload = join(directory, "payload.bin");
  try {
    copyFileSync(hooksPath, join(directory, "installer-hooks.nsh"));
    for (const locked of [false, true]) {
      const name = locked ? "locked.exe" : "unlocked.exe";
      const lines = [
        "Unicode true", 'Name "TaskPayloadProbe"', 'OutFile "' + name + '"',
        "RequestExecutionLevel user", "SilentInstall silent",
        '!include "installer-hooks.nsh"', 'Section "Probe"',
      ];
      if (locked) {
        lines.push(
          '  System::Call \'kernel32::CreateFileW(w "$EXEDIR\\payload.bin", i 0x80000000, i 0, p 0, i 3, i 0x80, p 0) p .r8\'',
          '  StrCmp $8 -1 0 +3', '  SetErrorLevel 42', '  Abort',
        );
      }
      lines.push('  !insertmacro TaskRequireReplaceable "$EXEDIR\\payload.bin" Probe', "  SetErrorLevel 0", "SectionEnd");
      writeFileSync(join(directory, "probe.nsi"), lines.join("\n"));
      const compile = spawnSync(makensis, ["/V2", "probe.nsi"], {cwd: directory, encoding: "utf8", timeout: 60_000, windowsHide: true});
      assert.ifError(compile.error);
      assert.equal(compile.status, 0, compile.stdout + "\n" + compile.stderr);
      const run = () => {
        const result = spawnSync(join(directory, name), ["/S"], {cwd: directory, timeout: 30_000, windowsHide: true});
        assert.ifError(result.error);
        return result.status;
      };
      if (!locked) {
        assert.equal(run(), 0, "fresh installation must accept a missing payload");
        assert.equal(existsSync(payload), false, "preflight must not create a missing file");
        writeFileSync(payload, "previous payload");
        assert.equal(run(), 0, "existing unlocked payload must pass");
      } else {
        assert.equal(run(), 1, "locked payload must fail, not report successful installation");
      }
      assert.equal(readFileSync(payload, "utf8"), "previous payload");
    }
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});
