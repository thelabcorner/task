# Contributing to Task

Thanks for your interest in Task, a Windows task-manager-style developer tool
built with Tauri 2, Rust, WebView2, and React.

## Prerequisites

On Windows you will need:

- Rust with the MSVC toolchain
- WebView2 Runtime
- Node.js 24
- pnpm

## Run it

```powershell
pnpm install
pnpm tauri dev
```

`pnpm tauri` uses a small launcher (`scripts/tauri.mjs`) that resolves a real
`cargo.exe` on Windows, including workstations with a redirected Rust
toolchain. It does not alter your system PATH.

For browser-only development with simulated data:

```powershell
pnpm dev
```

The standalone rescue CLI (no WebView2) is built from `src-tauri`:

```powershell
cd src-tauri
cargo build --bin task-rescue
.\target\debug\task-rescue.exe list 40
```

## Validate changes

Before opening a pull request, run the checks for the area you touched:

```powershell
pnpm test
pnpm build
```

```powershell
cd src-tauri
cargo test --all-targets
cargo clippy --all-targets -- -D warnings
```

The hosted Windows workflows (`.github/workflows/`) run the frontend suite,
the production bundle, browser UX smoke tests, and native transport checks on
GitHub Actions runners.

## Guidelines

- Follow the product and engineering contracts in
  [`STYLE_GUIDE.md`](STYLE_GUIDE.md) and the relevant notes under `docs/`.
- Keep changes focused; describe what changed and how you verified it.
- Do not commit build output (`dist/`, `**/target/`, `artifacts/`,
  `node_modules/`), logs, staged sidecar binaries, or secrets. See
  `.gitignore`.
- Process termination is safety-critical: GUI and CLI termination require an
  exact Windows FILETIME identity token, not a PID alone. Please do not weaken
  that check.
- Do not test termination against live system-critical processes.

## Reporting bugs

Please open an issue with your Windows version, steps to reproduce, and the
expected versus actual behavior. For security issues, see
[`SECURITY.md`](SECURITY.md) instead of opening a public issue.
