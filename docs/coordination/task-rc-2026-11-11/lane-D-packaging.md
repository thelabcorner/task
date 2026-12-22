# Lane D — release packaging & installer readiness — 2026-11-11

**Status: PARTIAL.** Every read-only validation that can run on this host was run and its exit code is
recorded below. No **source-bound** installer exists: the only installer on disk was produced
2026-11-01, predates the frozen revision, is unsigned, and **fails this repo's own archive allowlist**.
NSIS bundling is feasible and non-privileged on this host - no toolchain is missing - but producing
the installer is gated on the build owner's frozen artifact, not on tooling.

Owner: `lane-d-release` (T-11 / AC9). No install, no uninstall, no registry write, no signing, no
elevation, no `src/**` or `src-tauri/src/**` edit, no build inside another lane's target dir.

---

## 1. Read-only validations actually executed (exit codes as observed)

Run from the repo root with `node`, 2026-11-11 between 19:38Z and 19:44Z.

| # | Command | Exit | Observed output (verbatim substance) |
|---|---|---|---|
| 1 | `node scripts/assert-release-runtime.mjs` | **0** | `Validated production React runtime in 38 JavaScript chunks.` |
| 2 | `node scripts/verify-windows-mcp-installer.mjs --self-test` | **0** | `{"kind":"task-nsis-inspector-selftest","passed":true,"cases":4}` |
| 3 | `node scripts/verify-windows-mcp-installer.mjs` (default 7-Zip path) | **1** | `Error: 7-Zip inspection executable unavailable: C:\Program Files\7-Zip\7z.exe` |
| 4 | `node scripts/verify-windows-mcp-installer.mjs --seven-zip "C:\Program Files (x86)\7-Zip\7z.exe"` | **1** | Real audit ran; `passed:false` - see §2 |
| 5 | `node scripts/build-windows-mcp-release.mjs --dry-run` | **0** | Plan: target `x86_64-pc-windows-msvc`, `externalBin binaries/task-mcp`, `bundleFormat nsis`, `stageAlreadyExists:true` |
| 6 | `node scripts/build-windows-mcp-release.mjs --self-test` | **0** | `{"kind":"task-release-mcp-selftest","passed":true,"cases":4}` |
| 7 | `node scripts/build-windows-mcp-release.mjs --verify` | **0** | Staged sidecar validated as x64 PE; hash recorded (see §4) |
| 8 | `node scripts/ui-bundle-acceptance.mjs --existing-dist` | **NOT RUN** | Deliberately deferred: it spawns a `vite preview` server plus headless Chrome, and the host was serialised first for the native-runtime acceptance window and then for the build owner's footprint sweep. Running it would have contaminated both. Consequence: browser-level acceptance of the current static bundle is **unverified in this campaign's final state**; the 2026-11-03 campaign ran it green against the then-current dist, which is not the same bundle. |

Two deliberate non-runs, with reasons:

- `ui-bundle-acceptance.mjs` **default** mode is not run: it rewrites `dist/` (it runs `scripts/build.mjs`)
  during an active source freeze and would race the build owner's embedded-asset identity. Only the
  non-mutating `--existing-dist` mode is appropriate here.
- `build-windows-mcp-release.mjs --prepare/--bundle` are not run: they compile and bundle, which is the
  build owner's action against the frozen revision (see §3).

### Harness note on exit 3

The certification script hardcodes `C:\Program Files\7-Zip\7z.exe`. On this host 7-Zip is installed to
the **x86** directory, so the default run fails before inspection even though 7-Zip exists. That is a
harness default-path issue, not a missing dependency. It is worked around non-invasively with
`--seven-zip` (or `TASK_7ZIP`), which is the supported flag; no path was hardcoded into the repo.

## 2. The only installer artifact on disk, and why it fails

`src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/Task_0.1.0_x64-setup.exe`

- bytes: **4,628,000**
- last write: **2026-11-01T03:12:42.512Z** - i.e. before the 2026-11-03 build and 10 days before this
  campaign's frozen revision
- SHA-256: **`F60682573A415A3CFBC014EDC7FB283CB3E3B4FFD34E288BA3D462185F13E73D`**
- Authenticode (`Get-AuthenticodeSignature`): **`NotSigned`**

7-Zip archive audit (`--seven-zip`, exit **1**):

```json
{
  "passed": false,
  "taskExecutableIncluded": true,
  "mcpExecutableIncluded": true,
  "mcpEmbeddedBytes": 954368,
  "mcpSha256": "b49aba96f241def2458e99e412d8f8189ff0542ff27270951eaaac2337940c51",
  "stagedMcpSha256": "b49aba96f241def2458e99e412d8f8189ff0542ff27270951eaaac2337940c51",
  "hashMatches": true,
  "unexpectedDiagnostics": [
    "task-bench-sampler.exe",
    "task-metric-parity.exe",
    "task-rescue.exe",
    "task-system-cpu-parity.exe",
    "task-system-memory-parity.exe"
  ],
  "missing": []
}
```

Read carefully, because it passes on some axes and fails on one:

- **PASS** the MCP embedding contract: the `task-mcp.exe` bytes inside the installer are byte-identical
  to the staged sidecar (`b49aba96…` on both sides).
- **PASS** application presence: `task.exe` and `task-mcp.exe` are both in the archive, nothing missing.
- **FAIL** the executable allowlist: **five Cargo `src/bin` diagnostic executables are shipped inside the
  installer** - `task-bench-sampler.exe`, `task-metric-parity.exe`, `task-rescue.exe`,
  `task-system-cpu-parity.exe`, `task-system-memory-parity.exe`. The repo's own gate is designed to
  catch exactly this and does.

That is a real packaging defect in the artifact that exists, and it is unfixed because fixing it means
building a new installer from the frozen revision.

## 3. Can an NSIS bundle be produced on this host?

**Yes - the toolchain is present and bundling is non-privileged. Nothing is missing.**

| Requirement | State | Evidence |
|---|---|---|
| Tauri CLI | present, **2.12.1** | `node_modules/@tauri-apps/cli/tauri.js` exists; `node_modules/.bin/tauri.cmd` exists; `package.json` version field |
| NSIS + plugins | present, cached, offline-capable | `%LOCALAPPDATA%\tauri\NSIS` with `makensis.exe` (2,560 B launcher) and `Bin\makensis.exe` (468,992 B), plus `Plugins`, `Stubs`, `Include`, dated 2026-10-29 |
| Rust/cargo for the app build | present | `scripts/tauri.mjs` resolves `cargo.exe` from PATH or the known fallbacks; the release build completed 19:33Z-19:39Z |
| 7-Zip (post-bundle certification) | present, **x86 path only** | `C:\Program Files (x86)\7-Zip\7z.exe` exists; `C:\Program Files\7-Zip\7z.exe` does not |
| pnpm | present | `W:\ToolchainBin\pnpm.cmd` |
| WiX (only needed for `msi`) | **absent** | `%LOCALAPPDATA%\tauri` contains only `NSIS`, no `WixTools` |

Why the installer was nevertheless not produced by this lane:

1. **Source freeze + build ownership.** The only source-bound binary is
   `src-tauri/target/rc-20261111-final/release/task.exe` (11,149,824 B, SHA-256 `4DF41A3B…5D03`), built
   by the build owner under the OS cargo mutex. `rc-20261111-final/release/bundle` **does not exist**, so
   the bundling step was never run for the frozen artifact. Re-running `tauri build` from my lane would
   compete for the same mutex and could produce a second, differently-provenanced artifact.
2. **Constraint.** This lane may only write build outputs under an isolated target dir; a Tauri NSIS
   bundle requires a full native build, not a packaging-only step.
3. **Configuration trap worth recording:** the base `src-tauri/tauri.conf.json` has
   `bundle.targets: "all"`, which on Windows means **msi + nsis**. A release built from the *base*
   config would additionally require the WiX toolset (not installed). The release lane is only safe
   because `src-tauri/tauri.release.conf.json` pins `targets: ["nsis"]`. Do not run a release bundle
   from the base config on this host.

The precise command the build owner (or a later authorised lane) would run, unchanged from the repo's
own release script:

    node scripts/build-windows-mcp-release.mjs --bundle

which performs: `cargo build --manifest-path agent-mcp/Cargo.toml --release --target x86_64-pc-windows-msvc`
→ PE-arch + hash validation → atomic stage into `src-tauri/binaries/task-mcp-x86_64-pc-windows-msvc.exe`
→ `node scripts/build.mjs` → `tauri build --config tauri.release.conf.json --target x86_64-pc-windows-msvc --bundles nsis`
→ `verify-windows-mcp-installer.mjs`.

## 4. Staged MCP sidecar: not stale

The bundle's `externalBin` is `binaries/task-mcp`; the staged file is
`src-tauri/binaries/task-mcp-x86_64-pc-windows-msvc.exe`, 954,368 B, last write
`2026-11-01T03:02:01.584Z`, SHA-256 **`B49ABA96F241DEF2458E99E412D8F8189FF0542FF27270951EAAAC2337940C51`**,
validated as an x64 PE by `build-windows-mcp-release.mjs --verify` (exit 0).

Its only source file, `agent-mcp/src/main.rs`, has SHA-256
`1DA4A6C4A7018A05E32D5EA5ED9D95C59B4B3BE04E3548B0B17E962D964A001C` and was last modified
`2026-10-31T16:36:06Z` - **before** the staged binary. So the staged sidecar post-dates its source and
is not stale relative to `agent-mcp`. (It says nothing about the Tauri app binary, which is a separate
artifact.)

## 5. Code signing: external dependency, stated precisely

**No signing configuration exists.** `src-tauri/tauri.conf.json` has no `bundle.windows.certificateThumbprint`,
`certificateFile`, `digestAlgorithm`, `timestampUrl`, or `signCommand`; `tauri.release.conf.json` adds
none. The only installer on disk is `NotSigned`.

Signing **tooling** is available: `C:\Program Files (x86)\Windows Kits\10\bin\10.0.19041.0\x64\signtool.exe`.

What is actually required to sign, with nothing invented:

1. **An Authenticode code-signing certificate** issued by a publicly trusted CA (CA/Browser Forum
   programme). OV or EV. The **subject must be the legal publisher name that users will see in the UAC
   publisher field** - for example `CN=<exact legal entity>, O=<organisation>, C=<country>`. The exact
   subject string is a legal/operator input; it cannot be derived from the repository and must not be
   guessed.
2. **Private key material**, in one of: a PFX/PKCS#12 file plus its password; a certificate installed in
   the Windows certificate store referenced by thumbprint; or a cloud HSM signing service (acceptable
   only via a Tauri `signCommand`).
3. **An RFC 3161 timestamp URL** supplied by the CA (for example `http://timestamp.digicert.com`), so the
   signature remains valid after the certificate expires.
4. **CI secret names** (proposed placeholders - none exist in this repo today):
   `WINDOWS_CERT_PFX_BASE64`, `WINDOWS_CERT_PFX_PASSWORD` (or `WINDOWS_CERT_THUMBPRINT` if store-based),
   `TIMESTAMP_URL`.

Signing is **not** required to build an installer; it is required for a trusted deployment. SmartScreen
reputation is a separate, slower signal that cannot be measured on this host.

## 6. Packaging readiness

| Item | State | Evidence | Blocker |
|---|---|---|---|
| Production frontend bundle free of dev JSX runtime | **PASS** | `assert-release-runtime.mjs` exit 0, 38 chunks | none |
| Installed MCP sidecar staged & architecture-validated | **PASS** | `--verify` exit 0, x64 PE, `B49ABA96…` | none |
| NSIS toolchain available | **PASS (present)** | `%LOCALAPPDATA%\tauri\NSIS\Bin\makensis.exe` 468,992 B | none |
| Tauri CLI available | **PASS (present)** | `@tauri-apps/cli` 2.12.1 | none |
| 7-Zip certification runnable | **PASS with flag** | exit 0 with `--seven-zip` x86 path; default path fails | harness default path only |
| Installer archive allowlist | **FAIL (existing artifact)** | 5 diagnostic exes shipped; audit exit 1 | needs a fresh bundle from frozen revision |
| Installer is source-bound to the frozen revision | **NO** | only installer is 2026-11-01, `F6068257…E73D`; `rc-20261111-final/release/bundle` absent | build owner must run the bundle step |
| Installer signed | **NO** | `Get-AuthenticodeSignature` → `NotSigned` | external cert + secrets (§5) |
| Install / upgrade / uninstall exercised | **NOT TESTED** | out of bounds: mutates the host, no disposable VM | authorisation + VM |
| WiX/MSI path | **NOT APPLICABLE / RISKY** | `bundle.targets:"all"` in base config; no WiX cache | use the nsis overlay only |
| ui-bundle-acceptance (non-mutating mode) | **NOT RUN** | deferred: Chrome + preview server would contaminate the runtime window and the footprint sweep | host scheduling, not a defect |

## 7. What this does and does not prove

Proves: the release scripts themselves are sound and self-testing; the production bundle contains no
development React runtime; the staged sidecar is a valid x64 PE and is embedded byte-identically in the
installer that exists; the NSIS toolchain is installed and usable offline; the existing installer ships
five diagnostic executables and is unsigned and stale.

Does **not** prove: that a correct installer can be produced from the frozen revision (not attempted);
that it installs, upgrades or uninstalls correctly (never executed); that it is trusted by SmartScreen;
that the installed app behaves like the launched binary; or anything about MSI/WiX packaging.
