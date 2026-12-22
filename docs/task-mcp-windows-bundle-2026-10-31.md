# Task Windows installer MCP sidecar — isolated release lane (2026-10-31)

## Purpose

Task's existing native MCP adapter is a separate Rust crate, agent-mcp, producing task-mcp.exe. The October 31 default Tauri configuration did not package that executable, and the Integrations UI instructed users to compile it and provide a path. This prevented a self-contained release from supplying agent access even though the local native bridge worked in development.

This lane provides an **explicit Windows/NSIS release flavor** without changing the normal Tauri config, agent protocol, native sampler, integrations UI, IFEO registry work, or application launch behavior. It only builds and stages the existing agent-mcp crate and supplies the Tauri 2 externalBin bundle declaration.

## Files

- src-tauri/tauri.release.conf.json: opt-in Tauri configuration overlay with NSIS target, WebView2 bootstrapper policy, and externalBin = binaries/task-mcp.
- scripts/build-windows-mcp-release.mjs: no-op dry-run, architecture/header validation, Cargo build, integrity-verified sidecar staging, opt-in NSIS bundle command.
- tests/windows-mcp-release.test.mjs: five preflight and build-contract tests, including host-shim detection and invalid-target refusal.

Tauri 2 resolves external binaries from the src-tauri directory, expects a Rust target-triple suffix on the staged source file, and installs the executable using its unsuffixed name. For x64 Windows the script stages:

    src-tauri/binaries/task-mcp-x86_64-pc-windows-msvc.exe

The separate overlay avoids requiring a staged binary during ordinary pnpm tauri dev, which still uses the original configuration.

## Commands

Plan, without compilation or file writes:

    node scripts/build-windows-mcp-release.mjs --dry-run

Self-test in-memory PE architecture validation:

    node scripts/build-windows-mcp-release.mjs --self-test

Build the actual adapter in release mode and stage it (requires working Rust/MSVC):

    node scripts/build-windows-mcp-release.mjs --prepare

Verify an already-staged binary's PE architecture, byte size, and SHA-256:

    node scripts/build-windows-mcp-release.mjs --verify

Build a Windows NSIS installer using the isolated release flavor:

    node scripts/build-windows-mcp-release.mjs --bundle

If the previously staged executable differs from a newly compiled one, the build refuses to overwrite it unless explicitly passed --replace-staged. This protects concurrently created artifacts. Staging uses a temporary copy, file hash verification, and backup/rollback around an intentional replacement.

The script supports x86_64-pc-windows-msvc and aarch64-pc-windows-msvc; unsupported Rust targets fail closed. It validates the actual Windows PE machine type so an incorrectly named architecture cannot silently enter the installer. Windows hosts with rustc.cmd shims are resolved through the Windows command interpreter, with no hardcoded personal toolchain path.

## Verified

- Five focused Windows release preflight tests passed.
- Self-test passed four PE/config cases.
- Explicit x64 dry-run correctly selected the target-specific staging name, sidecar Cargo manifest, Tauri overlay, and NSIS build command.
- Automatic Rust host discovery resolved x86_64-pc-windows-msvc on this Windows workstation after adjusting for command shims.
- Prior dev build configuration, source files, IFEO registry, and native app code were unchanged.

## Actual compilation and installer inspection

The native x64 MCP adapter built successfully in optimized release mode (954,368 bytes). It was copied to src-tauri/binaries/task-mcp-x86_64-pc-windows-msvc.exe and inspected as a valid Windows x64 PE image. Its SHA-256 is b49aba96f241def2458e99e412d8f8189ff0542ff27270951eaaac2337940c51. Running scripts/test-task-mcp.mjs against that actual release executable passed MCP 2026-07-28 stateless discovery, seven-tool listing, invalid-argument rejection and fail-closed unavailable-bridge behavior.

The first two full installer attempts exposed Windows runner PATH problems: Tauri's beforeBuildCommand could not resolve either pnpm or cmd. The release-only overlay now sets build.beforeBuildCommand to null, and the release script explicitly runs the repository's existing production frontend builder through the current Node executable before Tauri. This preserves the default development config. The production frontend compiled 2,088 modules, and the production React-runtime assertion passed across 37 JavaScript chunks.

The optimized Tauri application then built successfully, and NSIS generated:

    src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/Task_0.1.0_x64-setup.exe

This is a real Windows installer artifact. Archive-level inspection with 7-Zip confirmed task.exe and task-mcp.exe are present. Extraction of the sidecar bytes from the installer produced exactly the same SHA-256 as the independently staged sidecar.

**Packaging certification is currently RED.** The actual installer also includes five unapproved native diagnostics: task-bench-sampler.exe, task-metric-parity.exe, task-rescue.exe, task-system-cpu-parity.exe and task-system-memory-parity.exe. A separate Tauri invocation with -- --bin task still bundled these files. This is an installer-payload selection behavior, not a failed compile, and removing the original Rust diagnostic source/binaries would violate other lanes. Do not distribute this candidate as a clean end-user installer.

Added scripts/verify-windows-mcp-installer.mjs to read and unpack the actual NSIS archive (without executing it), check task.exe and task-mcp.exe presence, compare embedded sidecar SHA-256, and reject extra Task diagnostic executables. It correctly reports passed:false for the current candidate. The isolated --bundle entrypoint now invokes this certification gate after building NSIS and returns a nonzero result for an unapproved payload. Added tests/windows-mcp-installer.test.mjs for deterministic archive parsing and opt-in installed-artifact certification.

The remaining **bounded release packaging fix** is to exclude extra Cargo src/bin diagnostic targets from the consumer installer using a dedicated release-only Tauri/NSIS packaging manifest or carefully scoped installer template. Do not modify the other lanes' canonical Cargo manifest or delete their diagnostic executables as a shortcut. After the payload gate passes, separately certify install, upgrades, uninstaller cleanup, app and MCP location resolution, signing and IFEO recovery behavior.

## Not yet certified

The staged MCP executable and installer archive have now been verified as described above. However, the current installer **fails** the mandatory executable-allowlist gate and must not be distributed as a consumer-ready package. No installation, uninstall, code signing, user-client auto-registration, or live installed-layout check has been executed.

The bundled companion does not run unless explicitly invoked by an MCP client. It uses Task's existing authenticated per-user pipe, avoiding an extra telemetry engine. The Integrations UX still needs to resolve the actual installed binary path instead of suggesting only a generic executable on PATH; that belongs to the MCP/UI ownership lane. Mutating MCP controls and IFEO takeover remain independently gated by permissions/recovery certification.

Latest full frontend verification after adding the artifact inspector: 371 tests, 369 passed, zero failed, two intentionally skipped (native GUI and installer integration must be opted into explicitly); TypeScript passed. Real application Task remained running. The current candidate's machine-readable red-gate report is artifacts/task-nsis-payload-audit-20261031.json. A separate Cargo build with --bin task did **not** exclude these five files, so the release fix must target the installer packaging metadata/template, not Cargo runner flags alone.

Documentation: https://v2.tauri.app/develop/sidecar/ and https://v2.tauri.app/reference/cli/ .
