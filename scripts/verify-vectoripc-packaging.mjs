#!/usr/bin/env node
/**
 * Packaging-lane verifier for the Stage B Task-local VectorIPC pin.
 * Read-only except for Cargo's own target dir (isolated via env).
 * Checks: vendor manifest hashes vs vendored files AND canonical
 * vector-ipc copies; single links="vectoripc"; both consumer manifests
 * (src-tauri, agent-mcp) pin the same wrapper version behind one
 * default-OFF opt-in feature; module gating (incl. health.rs under the
 * gated adapter); lockfile presence of the sys crate + cc; offline
 * cargo tree graphs (feature OFF excludes native stack, feature ON
 * resolves exactly one vectoripc-sys); sys-crate tests offline;
 * installer inventory vs the approved executable allowlist.
 * Exit 0 = all executed checks passed; 1 = at least one FAIL.
 * Usage: node scripts/verify-vectoripc-packaging.mjs [--skip-tests] [--skip-cargo]
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectEntries } from "./verify-windows-mcp-installer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CANON = resolve(ROOT, "..", "vector-ipc");
const args = process.argv.slice(2);
const SKIP_TESTS = args.includes("--skip-tests");
const SKIP_CARGO = args.includes("--skip-cargo");

let pass = 0, fail = 0, skip = 0;
const failures = [];
function ok(name, cond, detail = "") {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? " - " + detail : ""}`); }
  else { fail++; failures.push(name); console.log(`FAIL ${name}${detail ? " - " + detail : ""}`); }
}
function note(name, detail = "") { skip++; console.log(`SKIP ${name}${detail ? " - " + detail : ""}`); }
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const read = (p) => readFileSync(p, "utf8");

// ---------- 1. Vendor manifest vs vendored files vs canonical ----------
const SYS = join(ROOT, "crates", "vectoripc-sys");
const VENDOR = join(SYS, "vendor");
const manifest = read(join(VENDOR, "MANIFEST.sha256"));
let checked = 0, manifestOk = true, canonOk = true, canonChecked = 0;
for (const line of manifest.split(/\r?\n/)) {
  const m = /^([0-9a-f]{64})  (.+)$/.exec(line.trim());
  if (!m) continue;
  const [, want, rel] = m;
  const vendored = join(VENDOR, rel);
  if (!existsSync(vendored) || sha(readFileSync(vendored)) !== want) { manifestOk = false; console.log(`  digest mismatch: vendor/${rel}`); }
  checked++;
  const canon = join(CANON, rel);
  if (existsSync(canon)) {
    canonChecked++;
    if (sha(readFileSync(canon)) !== want) { canonOk = false; console.log(`  canonical mismatch: ${rel}`); }
  }
}
ok("vendor-manifest-digests", manifestOk && checked >= 7, `${checked} files verified against MANIFEST.sha256`);
if (existsSync(CANON)) ok("vendor-vs-canonical-vector-ipc", canonOk && canonChecked === checked, `${canonChecked}/${checked} byte-identical to canonical tree`);
else note("vendor-vs-canonical-vector-ipc", "canonical sibling vector-ipc/ not present");

// ---------- 2. Manifest structure ----------
const sysToml = read(join(SYS, "Cargo.toml"));
const wrapToml = read(join(ROOT, "crates", "vectoripc", "Cargo.toml"));
const tauriToml = read(join(ROOT, "src-tauri", "Cargo.toml"));
const mcpToml = read(join(ROOT, "agent-mcp", "Cargo.toml"));

ok("sys-version-0.1.3", /^version = "0\.1\.3"$/m.test(sysToml));
ok("sys-links-vectoripc", /^links = "vectoripc"$/m.test(sysToml));
ok("wrapper-no-links-key", !/^links\s*=/m.test(wrapToml), "only sys crate declares links");
ok("wrapper-dep-sys-tasklocal", /vectoripc-sys = \{ version = "0\.1\.3", path = "\.\.\/vectoripc-sys" \}/.test(wrapToml));
ok("wrapper-not-sibling-vectoripc-rust", !/path\s*=\s*"[^"]*vector-ipc\/rust/.test(wrapToml) && !/path\s*=\s*"[^"]*vector-ipc\/rust/.test(tauriToml) && !/path\s*=\s*"[^"]*vector-ipc\/rust/.test(mcpToml), "no Stage A sibling path dep in Task manifests (comment mentions excluded)");

for (const [name, toml] of [["src-tauri", tauriToml], ["agent-mcp", mcpToml]]) {
  ok(`${name}-vectoripc-dep-optional-0.1.3-path`, /vectoripc = \{ version = "0\.1\.3", path = "\.\.\/crates\/vectoripc", optional = true \}/.test(toml));
  const def = /^\[features\][^\[]*^default\s*=\s*\[([^\]]*)\]/m.exec(toml);
  ok(`${name}-feature-default-off`, !def || !def[1].includes("vectoripc"), def ? `default=[${def[1].trim()}]` : "no default feature list (implicit empty)");
}
ok("src-tauri-feature-pulls-vectoripc+contract", /vectoripc = \["dep:vectoripc", "dep:task-ipc-contract"\]/.test(tauriToml));
// The headless test fixture must require BOTH flags: the optional IPC
// implementation and diagnostics-only fake Monitor injection. The previous
// check expected only ["vectoripc"] and falsely rejected the safer manifest.
const fixtureBin = tauriToml.split(/^\[\[bin\]\]$/m)
  .find(block => /^\s*name = "task-vectoripc-fixture"\s*$/m.test(block));
const fixtureFeatureList = /^\s*required-features\s*=\s*\[([^\]]*)\]/m.exec(fixtureBin ?? "")?.[1];
const fixtureFeatures = fixtureFeatureList?.match(/"[^"]+"/g)?.map(s => s.slice(1,-1)) ?? [];
ok("fixture-bin-feature-gated", Boolean(fixtureBin) && fixtureFeatures.length === 2 &&
   fixtureFeatures.includes("vectoripc") && fixtureFeatures.includes("diagnostics"),
   `required-features=[${fixtureFeatures.join(",")}]`);

for (const [name, toml] of [["src-tauri", tauriToml], ["agent-mcp", mcpToml], ["wrapper", wrapToml], ["sys", sysToml]]) {
  ok(`${name}-no-absolute-paths`, !/[A-Za-z]:\\/.test(toml));
}

// ---------- 3. Module gating ----------
const libRs = read(join(ROOT, "src-tauri", "src", "lib.rs"));
ok("lib.rs-adapter-cfg-gated", /#\[cfg\(feature = "vectoripc"\)\]\s*\nmod vectoripc_server_adapter;/.test(libRs));
const adapterPath = join(ROOT, "src-tauri", "src", "vectoripc_server_adapter.rs");
const healthPath = join(ROOT, "src-tauri", "src", "vectoripc_server_adapter", "health.rs");
ok("health.rs-bundled-under-adapter", existsSync(adapterPath) && existsSync(healthPath) && /mod health;/.test(read(adapterPath)), "crate module tree src/vectoripc_server_adapter/health.rs");

// ---------- 4. Lockfiles ----------
function lockEntry(toml, pkg) {
  const m = new RegExp(`name = "${pkg}"\\r?\\nversion = "([^"]+)"`).exec(toml);
  return m ? m[1] : null;
}
for (const [name, lockRel] of [["src-tauri", "src-tauri/Cargo.lock"], ["agent-mcp", "agent-mcp/Cargo.lock"]]) {
  const lock = read(join(ROOT, lockRel));
  ok(`${name}-lock-sys-0.1.3`, lockEntry(lock, "vectoripc-sys") === "0.1.3", `cc=${lockEntry(lock, "cc") ?? "absent"}`);
}
for (const rel of ["crates/vectoripc-sys/Cargo.lock", "crates/vectoripc/Cargo.lock"]) {
  if (existsSync(join(ROOT, rel))) ok(`lock-exists-${rel}`, true);
  else note(`lock-exists-${rel}`, "absent (consumer lockfiles above are the pin authority)");
}
const ccFloor = /^cc = "([^"]+)"/m.exec(sysToml)?.[1];
ok("sys-cc-floor-declared", !!ccFloor, ccFloor ? `cc = "${ccFloor}"` : "");

// ---------- 5. Offline cargo graphs (feature OFF/ON) ----------
function cargoTree(manifestRel, pkg, extraArgs) {
  const r = spawnSync("cargo", ["tree", "--offline", "--locked", "--manifest-path", manifestRel, "-p", pkg, "--prefix", "none", ...extraArgs],
    { cwd: ROOT, encoding: "utf8", timeout: 240000 });
  return r;
}
if (!SKIP_CARGO) {
  const cases = [
    ["src-tauri", "src-tauri/Cargo.toml", "task", []],
    ["src-tauri", "src-tauri/Cargo.toml", "task", ["--features", "vectoripc"]],
    ["agent-mcp", "agent-mcp/Cargo.toml", "task-mcp", []],
    ["agent-mcp", "agent-mcp/Cargo.toml", "task-mcp", ["--features", "vectoripc"]],
  ];
  for (const [name, manifestRel, pkg, extra] of cases) {
    const on = extra.length > 0;
    const label = `${name}-tree-${on ? "ON" : "OFF"}`;
    const r = cargoTree(manifestRel, pkg, extra);
    if (r.status !== 0) { ok(label, false, `cargo tree exit ${r.status}: ${(r.stderr || "").split(/\r?\n/).slice(0, 3).join(" | ")}`); continue; }
    const lines = (r.stdout || "").split(/\r?\n/);
    const sysLines = lines.filter((l) => /^vectoripc-sys v/.test(l.trim()));
    const wrapLines = lines.filter((l) => /^vectoripc v/.test(l.trim()));
    if (!on) ok(label, sysLines.length === 0 && wrapLines.length === 0, `native stack absent (sys=${sysLines.length}, wrapper=${wrapLines.length})`);
    else ok(label, sysLines.length === 1 && wrapLines.length === 1, `exactly one sys (sys=${sysLines.length}, wrapper=${wrapLines.length})`);
  }
} else note("cargo-tree-graphs", "--skip-cargo");

// ---------- 6. Sys crate tests offline (isolated target) ----------
if (!SKIP_TESTS && !SKIP_CARGO) {
  // The sys crate intentionally carries no Cargo.lock (consumer locks are
  // the pin authority), so --locked cannot run in-place. Test an isolated
  // temp copy instead; never write a lock into the peer-owned crate dir.
  const iso = join(tmpdir(), "task-packaging-verify-syscrate");
  cpSync(SYS, iso, { recursive: true });
  const r = spawnSync("cargo", ["test", "--offline", "--manifest-path", join(iso, "Cargo.toml")],
    { cwd: iso, encoding: "utf8", timeout: 600000 });
  const passed = /test result: ok\. (\d+) passed/.test(r.stdout || "");
  ok("sys-crate-tests-offline", r.status === 0 && passed, `exit=${r.status} ${(r.stdout || "").match(/test result: ok\. \d+ passed[^\n]*/)?.[0] ?? (r.stderr || "").split(/\r?\n/).slice(-2).join(" | ")}`);
} else note("sys-crate-tests-offline", SKIP_TESTS ? "--skip-tests" : "--skip-cargo");

// ---------- 7. Installer inventory (current release dir) ----------
const relDir = join(ROOT, "src-tauri", "target", "x86_64-pc-windows-msvc", "release");
if (existsSync(relDir)) {
  const exes = readdirSync(relDir).filter((f) => f.toLowerCase().endsWith(".exe"));
  const inv = inspectEntries(exes);
  ok("release-dir-allowlist", inv.passed, `exes=[${exes.join(", ")}] missing=[${inv.missing.join(",")}] diagnostics=[${inv.unexpectedDiagnostics.join(",")}]`);
} else note("release-dir-allowlist", "no release dir present");

console.log(JSON.stringify({ kind: "verify-vectoripc-packaging", passed: fail === 0, pass, fail, skip, failures }));
process.exit(fail === 0 ? 0 : 1);
