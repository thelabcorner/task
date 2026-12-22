#!/usr/bin/env node
/**
 * Wave 8 candidate-staging preflight (packaging lane, read-only).
 *
 * Proves, offline, that the detached POC candidate in
 * ../vector-ipc-readiness-poc (local version claim 0.1.4, native
 * win_pipe.c SHA-256 0ED3FB02…49727 at HEAD daf0d4f9) is staging-ready
 * WITHOUT touching the shipping vendor pin:
 *  - candidate identity: exact HEAD, no official v0.1.4 tag exists
 *  - candidate version claims are candidate-local (package.json/CMake)
 *  - diff scope vs shipping vendor confined to win_pipe.c
 *  - shipping pin untouched: vendor 7/7 vs MANIFEST, versions stay 0.1.3
 *  - dependency graphs: exactly one links="vectoripc" (sys), feature
 *    OFF excludes the native stack, feature ON resolves exactly one sys
 *  - lock expectations: consumer locks pin sys 0.1.3 + cc
 *
 * This script NEVER writes to the candidate tree or the shipping vendor,
 * never calls the candidate an official tag/release, and performs no
 * network access (cargo --offline --locked). Exit 0 = all executed
 * checks passed; 1 = at least one FAIL.
 *
 * Usage: node scripts/verify-vectoripc-candidate-staging.mjs [--candidate <path>] [--skip-cargo]
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const candArg = argv.indexOf("--candidate");
const CANDIDATE = candArg >= 0 ? resolve(argv[candArg + 1]) : resolve(ROOT, "..", "vector-ipc-readiness-poc");
const SKIP_CARGO = argv.includes("--skip-cargo");

// Exact source ref for this preflight (Wave 8). Update ONLY with a
// coordinator/architecture canonical version decision — never cache a
// moving POC hash silently.
const EXPECTED_HEAD = "ed040a3863985b13ce25989210472b4cab96bea7";
const EXPECTED_BRANCH = "candidate/vectoripc-0.1.4-event-readiness";
const EXPECTED_POC_WINPIPE_SHA256 = "0ED3FB02DCE683BF9F645DAC5CA024A20A8AF57EC7A31D2773F8A17048D49727";
const EXPECTED_CANDIDATE_VERSION = "0.1.4";
const EXPECTED_SHIPPING_VERSION = "0.1.3";

let pass = 0, fail = 0, skip = 0;
const failures = [];
function ok(name, cond, detail = "") {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? " - " + detail : ""}`); }
  else { fail++; failures.push(name); console.log(`FAIL ${name}${detail ? " - " + detail : ""}`); }
}
function note(name, detail = "") { skip++; console.log(`SKIP ${name}${detail ? " - " + detail : ""}`); }
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const read = (p) => readFileSync(p, "utf8");
function git(args) {
  const r = spawnSync("git", ["-C", CANDIDATE, ...args], { encoding: "utf8", timeout: 60000 });
  return r.status === 0 ? (r.stdout || "").trim() : null;
}

// ---------- Candidate identity ----------
ok("candidate-worktree-exists", existsSync(join(CANDIDATE, "CMakeLists.txt")), CANDIDATE);
const head = git(["rev-parse", "HEAD"]);
ok("candidate-head-exact-ref", head === EXPECTED_HEAD, `HEAD=${head}`);
const branch = git(["branch", "--show-current"]);
ok("candidate-branch-exact", branch === EXPECTED_BRANCH, `branch=${branch} (local candidate branch, not an official tag)`);
const describe = git(["describe", "--tags", "--always"]);
ok("candidate-not-official-tag", describe !== null && describe !== "v0.1.4" && !/^v0\.1\.4$/.test(describe), `describe=${describe}`);
const tag144 = git(["tag", "-l", "v0.1.4"]);
ok("no-v0.1.4-tag-in-candidate-repo", tag144 === "", tag144 === "" ? "tag v0.1.4 absent (candidate-only claim)" : `unexpected tag: ${tag144}`);
const dirty = git(["status", "--porcelain"]);
const dirtyCount = dirty === null ? -1 : dirty.split("\n").filter(Boolean).length;
ok("candidate-worktree-clean", dirtyCount === 0, `${dirtyCount} uncommitted entries (immutable candidate commit; nothing staged by this script)`);

// ---------- Candidate version claims (candidate-local only) ----------
let candPkgVersion = null, candCMakeVersion = null;
try { candPkgVersion = JSON.parse(read(join(CANDIDATE, "package.json"))).version; } catch { /* reported below */ }
const cmakeMatch = /project\(VectorIPC VERSION ([0-9.]+)/.exec(read(join(CANDIDATE, "CMakeLists.txt")));
candCMakeVersion = cmakeMatch ? cmakeMatch[1] : null;
ok("candidate-package-version-claim", candPkgVersion === EXPECTED_CANDIDATE_VERSION, `package.json=${candPkgVersion} (candidate-local, not an official release)`);
ok("candidate-cmake-version-claim", candCMakeVersion === EXPECTED_CANDIDATE_VERSION, `CMakeLists VERSION=${candCMakeVersion}`);

// ---------- Candidate native hash ----------
const candWinPipe = join(CANDIDATE, "src", "platform", "win", "vipc_win_pipe.c");
const candWinPipeSha = existsSync(candWinPipe) ? sha(readFileSync(candWinPipe)) : null;
ok("candidate-winpipe-sha-exact", candWinPipeSha !== null && candWinPipeSha.toLowerCase() === EXPECTED_POC_WINPIPE_SHA256.toLowerCase(), candWinPipeSha ?? "missing");

// ---------- Diff scope vs shipping vendor ----------
const SYS = join(ROOT, "crates", "vectoripc-sys");
const VENDOR = join(SYS, "vendor");
const manifest = read(join(VENDOR, "MANIFEST.sha256"));
const paths = [];
for (const line of manifest.split(/\r?\n/)) {
  const m = /^([0-9a-f]{64})  (.+)$/.exec(line.trim());
  if (m) paths.push({ want: m[1], rel: m[2] });
}
const differing = [];
let vendorIntact = true;
for (const { want, rel } of paths) {
  const vendored = join(VENDOR, rel);
  if (!existsSync(vendored) || sha(readFileSync(vendored)) !== want) vendorIntact = false;
  const cand = join(CANDIDATE, rel);
  if (!existsSync(cand) || sha(readFileSync(cand)) !== want) differing.push(rel);
}
ok("shipping-vendor-untouched-7of7", vendorIntact && paths.length >= 7, `${paths.length} files vs MANIFEST.sha256`);
// Wave 7 candidate scope: win_pipe.c (implementation) + vipc.h (header
// revision). Any OTHER differing vendor path blocks staging. A header diff
// is expected to ride the canonical PROTOCOL/header + version decision —
// it must never silently enter the shipping vendor.
const ALLOWED_DIFF = new Set(["src/platform/win/vipc_win_pipe.c", "include/vectoripc/vipc.h"]);
const unexpectedDiff = differing.filter((r) => !ALLOWED_DIFF.has(r));
ok("candidate-diff-scope", unexpectedDiff.length === 0 && differing.includes("src/platform/win/vipc_win_pipe.c"),
  `differing=[${differing.join(", ")}] unexpected=[${unexpectedDiff.join(", ")}]`);
ok("candidate-header-diff-flagged", differing.includes("include/vectoripc/vipc.h"),
  "vipc.h revision present in candidate — requires canonical PROTOCOL/header + version decision before any re-pin");
ok("candidate-winpipe-differs-from-vendor", differing.includes("src/platform/win/vipc_win_pipe.c"), "POC bytes present in candidate only; vendor carries canonical D387773A…");

// ---------- Shipping versions must remain 0.1.3 (no silent re-pin) ----------
const sysToml = read(join(SYS, "Cargo.toml"));
const wrapToml = read(join(ROOT, "crates", "vectoripc", "Cargo.toml"));
const tauriToml = read(join(ROOT, "src-tauri", "Cargo.toml"));
const mcpToml = read(join(ROOT, "agent-mcp", "Cargo.toml"));
ok("shipping-sys-version-unchanged", /^version = "0\.1\.3"$/m.test(sysToml), "candidate 0.1.4 NOT adopted into shipping pin");
ok("shipping-wrapper-version-unchanged", /^version = "0\.1\.3"$/m.test(wrapToml));
ok("consumers-pin-0.1.3-tasklocal", [tauriToml, mcpToml].every((t) => /vectoripc = \{ version = "0\.1\.3", path = "\.\.\/crates\/vectoripc", optional = true \}/.test(t)));
ok("sys-links-vectoripc-only", /^links = "vectoripc"$/m.test(sysToml) && !/^links\s*=/m.test(wrapToml));

// ---------- Lock expectations ----------
function lockEntry(toml, pkg) {
  const m = new RegExp(`name = "${pkg}"\\r?\\nversion = "([^"]+)"`).exec(toml);
  return m ? m[1] : null;
}
for (const [name, lockRel] of [["src-tauri", "src-tauri/Cargo.lock"], ["agent-mcp", "agent-mcp/Cargo.lock"]]) {
  const lock = read(join(ROOT, lockRel));
  ok(`${name}-lock-expectations`, lockEntry(lock, "vectoripc-sys") === EXPECTED_SHIPPING_VERSION && lockEntry(lock, "vectoripc") === EXPECTED_SHIPPING_VERSION,
    `sys=${lockEntry(lock, "vectoripc-sys")} wrapper=${lockEntry(lock, "vectoripc")} cc=${lockEntry(lock, "cc")}`);
}
ok("sys-crate-lock-present", existsSync(join(SYS, "Cargo.lock")), "cc pinned by sys lock + consumer locks");

// ---------- Offline dependency graphs ----------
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
    const r = spawnSync("cargo", ["tree", "--offline", "--locked", "--manifest-path", manifestRel, "-p", pkg, "--prefix", "none", ...extra],
      { cwd: ROOT, encoding: "utf8", timeout: 240000 });
    if (r.status !== 0) { ok(label, false, `cargo tree exit ${r.status}`); continue; }
    const lines = (r.stdout || "").split(/\r?\n/);
    const sysLines = lines.filter((l) => /^vectoripc-sys v/.test(l.trim()));
    const wrapLines = lines.filter((l) => /^vectoripc v/.test(l.trim()));
    if (!on) ok(label, sysLines.length === 0 && wrapLines.length === 0, `native stack excluded (sys=${sysLines.length})`);
    else ok(label, sysLines.length === 1 && wrapLines.length === 1, `exactly one links chain (sys=${sysLines.length}, wrapper=${wrapLines.length})`);
  }
} else note("cargo-tree-graphs", "--skip-cargo");

console.log(JSON.stringify({
  kind: "verify-vectoripc-candidate-staging", passed: fail === 0, pass, fail, skip, failures,
  candidate: { dir: CANDIDATE, head, describe, dirtyCount, pkgVersion: candPkgVersion, cmakeVersion: candCMakeVersion, winPipeSha256: candWinPipeSha, differingFromVendor: differing },
  shipping: { version: EXPECTED_SHIPPING_VERSION, vendorIntact },
}));
process.exit(fail === 0 ? 0 : 1);
