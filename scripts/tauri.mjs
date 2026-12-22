/**
 * Run Tauri with a discoverable *cargo.exe*. Windows toolchain shims often
 * expose only cargo.cmd; Rust's spawn("cargo") needs an executable on PATH.
 * Do not hardcode a machine-specific cargo path into application runtime.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { homedir, platform } from "node:os";

const cli = resolve("node_modules", "@tauri-apps", "cli", "tauri.js");
if (!existsSync(cli)) {
  console.error("Tauri CLI is unavailable. Run pnpm install first.");
  process.exit(1);
}

const env = { ...process.env };
if (platform() === "win32") {
  const binaries = [
    env.CARGO_HOME && join(env.CARGO_HOME, "bin", "cargo.exe"),
    join(homedir(), ".cargo", "bin", "cargo.exe"),
    "W:\\Toolchains\\Rust\\cargo\\bin\\cargo.exe",
    "W:\\Toolchains\\Rust\\rustup\\toolchains\\stable-x86_64-pc-windows-msvc\\bin\\cargo.exe",
  ].filter(Boolean);
  const present = env.PATH?.split(delimiter).some(directory =>
    existsSync(join(directory, "cargo.exe")));
  if (!present) {
    const found = binaries.find(existsSync);
    if (!found) {
      console.error("No cargo.exe found. Install the Rust MSVC toolchain or set CARGO_HOME.");
      process.exit(1);
    }
    env.PATH = dirname(found) + delimiter + (env.PATH || "");
  }
}
const args = process.argv.slice(2);
if (args[0] === "dev") {
  // Vite's React plugin injects this exact inline refresh preamble. The
  // production CSP blocks inline scripts, so the dev command merges a narrow
  // development-only hash and the local HMR WebSocket origin. Keep production
  // CSP unchanged; later explicit user configs can still override this overlay.
  args.splice(1, 0, "--config", resolve("src-tauri", "tauri.dev.conf.json"));
}
const child = spawn(process.execPath, [cli, ...args], {
  env, stdio: "inherit", windowsHide: false,
});
child.on("error", error => {
  console.error("Failed to launch Tauri:", error.message);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  if (signal) console.error("Tauri exited on signal", signal);
  process.exitCode = code ?? 1;
});
