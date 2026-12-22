#!/usr/bin/env node
/**
 * Wave 11 stage-receipt verifier (packaging lane, read-only, offline).
 *
 * Independently proves the coordinator's isolated 0.1.4 candidate stage
 * (default W:\Dev\task-vipc-014-Ux5MQ4, source commit ed040a3863…)
 * without touching shipping vendor/release state:
 *  - receipt schema/commit/versions + stage path identity
 *  - candidate vendor blobs: hashes vs receipt; only win_pipe.c +
 *    vipc.h differ from the shipping manifest digests
 *  - staged Task input hashes vs receipt (immutability re-check)
 *  - staged fixture/MCP binaries exist OUTSIDE the repo, hashes recorded;
 *    installer inventory still exactly the 3 approved executables and
 *    the staged fixture exe is absent from the shipping release dir
 *  - shipping pin untouched at 0.1.3 (no 0.1.4 adoption anywhere)
 *  - dependency graphs: cargo tree OFF excludes native stack, ON
 *    resolves exactly one links="vectoripc" chain (shipping repo)
 *  - bounded secret scan of the receipt/filenames (no token material)
 *
 * Usage: node scripts/verify-vectoripc-stage-receipt.mjs [--stage <path>] [--skip-cargo]
 * Exit 0 = all executed checks passed; 1 = at least one FAIL.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectEntries } from "./verify-windows-mcp-installer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const stageArg = argv.indexOf("--stage");
const STAGE = stageArg >= 0 ? resolve(argv[stageArg + 1]) : "W:\\Dev\\task-vipc-014-Ux5MQ4";
const SKIP_CARGO = argv.includes("--skip-cargo");

const EXPECTED_COMMIT = "ed040a3863985b13ce25989210472b4cab96bea7";
const EXPECTED_WINPIPE = "0ed3fb02dce683bf9f645dac5ca024a20a8af57ec7a31d2773f8a17048d49727";
const EXPECTED_HEADER = "c89f57e50396eb5a594332e2a6db65545799a5e491a8e8d3f33e6cd51d437441";
const SHIPPING_WINPIPE = "d387773a6ff510a866d5d4c3c1c768de4e7b19b359c67a8d161664aeb4def1ee";

let pass = 0, fail = 0, skip = 0;
const failures = [];
function ok(name, cond, detail = "") {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? " - " + detail : ""}`); }
  else { fail++; failures.push(name); console.log(`FAIL ${name}${detail ? " - " + detail : ""}`); }
}
function note(name, detail = "") { skip++; console.log(`SKIP ${name}${detail ? " - " + detail : ""}`); }
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const read = (p) => readFileSync(p, "utf8");
const samePath = (a, b) => existsSync(a) && existsSync(b) && realpathSync(a).toLowerCase() === realpathSync(b).toLowerCase();

// ---------- Receipt identity ----------
const receiptPath = join(STAGE, "candidate-stage.json");
ok("stage-receipt-exists", existsSync(receiptPath), receiptPath);
let receipt = null;
try { receipt = JSON.parse(read(receiptPath)); } catch (e) { ok("stage-receipt-parse", false, String(e)); }
if (receipt) {
  ok("receipt-schema", receipt.schema === "task-vectoripc-isolated-stage/1", receipt.schema);
  ok("receipt-commit-exact", receipt.upstreamCommit === EXPECTED_COMMIT, receipt.upstreamCommit);
  ok("receipt-versions", receipt.version === "0.1.4" && receipt.shippingVersion === "0.1.3",
    `candidate=${receipt.version} (stage-local) shipping=${receipt.shippingVersion}`);
  ok("receipt-shipping-unmodified-flag", receipt.shippingModified === false);
  ok("receipt-stage-path-identity", samePath(STAGE, receipt.stage), receipt.stage);
  ok("stage-outside-repo", !realpathSync(STAGE).toLowerCase().startsWith(ROOT.toLowerCase() + "\\"),
    "isolated stage must not live inside the shipping Task tree");
}

// ---------- Shipping manifest digests (authority for unchanged blobs) ----------
const SYS = join(ROOT, "crates", "vectoripc-sys");
const shippingManifest = new Map();
for (const line of read(join(SYS, "vendor", "MANIFEST.sha256")).split(/\r?\n/)) {
  const m = /^([0-9a-f]{64})  (.+)$/.exec(line.trim());
  if (m) shippingManifest.set(m[2], m[1]);
}

// ---------- Candidate blobs in stage ----------
const blobs = receipt?.blobs ?? [];
ok("receipt-blobs-7", Array.isArray(blobs) && blobs.length === 7, `${blobs.length} blobs`);
const stagedVendor = join(STAGE, "crates", "vectoripc-sys", "vendor");
let blobsOk = true;
const differingFromShipping = [];
for (const b of blobs) {
  const p = join(stagedVendor, b.rel);
  if (!existsSync(p) || sha(readFileSync(p)) !== b.sha256) { blobsOk = false; console.log(`  blob mismatch: ${b.rel}`); }
  if (shippingManifest.get(b.rel) !== b.sha256) differingFromShipping.push(b.rel);
}
ok("staged-blobs-match-receipt", blobsOk);
const byRel = new Map(blobs.map((b) => [b.rel, b.sha256]));
ok("staged-winpipe-exact-candidate", byRel.get("src/platform/win/vipc_win_pipe.c") === EXPECTED_WINPIPE);
ok("staged-header-exact-candidate", byRel.get("include/vectoripc/vipc.h") === EXPECTED_HEADER);
ok("staged-diff-scope", JSON.stringify([...differingFromShipping].sort()) === JSON.stringify(["include/vectoripc/vipc.h", "src/platform/win/vipc_win_pipe.c"]),
  `differing=[${differingFromShipping.join(", ")}] (doc-only ABI-stable header per ss12.20 + win_pipe implementation)`);

// ---------- Staged Task inputs (immutability re-check) ----------
const inputs = receipt?.taskInputs ?? [];
let inputsOk = Array.isArray(inputs) && inputs.length >= 5;
for (const e of inputs) {
  const p = join(STAGE, e.rel);
  if (!existsSync(p) || sha(readFileSync(p)) !== e.sha256) { inputsOk = false; console.log(`  input drift: ${e.rel}`); }
}
ok("staged-task-inputs-immutable", inputsOk, `${inputs.length} receipted inputs re-hashed`);

// ---------- Staged binaries: exist, outside repo, hashed ----------
const fixtureExe = join(STAGE, "src-tauri", "target", "debug", "task-vectoripc-fixture.exe");
const mcpExe = join(STAGE, "agent-mcp", "target", "debug", "task-mcp.exe");
const binInfo = {};
for (const [name, p] of [["fixture", fixtureExe], ["mcp", mcpExe]]) {
  if (existsSync(p)) {
    const buf = readFileSync(p);
    binInfo[name] = { path: p, bytes: buf.length, sha256: sha(buf) };
    ok(`staged-${name}-binary-present`, true, `${buf.length} bytes sha256=${binInfo[name].sha256}`);
  } else ok(`staged-${name}-binary-present`, false, p);
}

// ---------- Shipping pin untouched (no 0.1.4 adoption) ----------
let shippingIntact = true;
for (const [rel, want] of shippingManifest) {
  const p = join(SYS, "vendor", rel);
  if (!existsSync(p) || sha(readFileSync(p)) !== want) shippingIntact = false;
}
ok("shipping-vendor-7of7-intact", shippingIntact && shippingManifest.size === 7);
ok("shipping-winpipe-still-canonical", shippingManifest.get("src/platform/win/vipc_win_pipe.c") === SHIPPING_WINPIPE);
const sysToml = read(join(SYS, "Cargo.toml"));
const wrapToml = read(join(ROOT, "crates", "vectoripc", "Cargo.toml"));
const tauriToml = read(join(ROOT, "src-tauri", "Cargo.toml"));
const mcpToml = read(join(ROOT, "agent-mcp", "Cargo.toml"));
ok("shipping-versions-still-0.1.3", /^version = "0\.1\.3"$/m.test(sysToml) && /^version = "0\.1\.3"$/m.test(wrapToml));
ok("no-0.1.4-in-shipping-manifests", ![sysToml, wrapToml, tauriToml, mcpToml].some((t) => /version = "0\.1\.4"/.test(t)));

// ---------- Installer inventory exclusions ----------
const relDir = join(ROOT, "src-tauri", "target", "x86_64-pc-windows-msvc", "release");
if (existsSync(relDir)) {
  const exes = readdirSync(relDir).filter((f) => f.toLowerCase().endsWith(".exe"));
  const inv = inspectEntries(exes);
  ok("release-dir-allowlist-exact", inv.passed, `exes=[${exes.join(", ")}]`);
  ok("staged-fixture-not-in-release-dir", !exes.some((f) => f.toLowerCase() === "task-vectoripc-fixture.exe"));
  const relMcp = join(relDir, "task-mcp.exe");
  if (existsSync(relMcp) && binInfo.mcp) {
    ok("staged-mcp-not-shipping-mcp", sha(readFileSync(relMcp)) !== binInfo.mcp.sha256,
      "stage debug build differs from shipping sidecar (distinct artifacts)");
  } else note("staged-mcp-not-shipping-mcp", "shipping task-mcp.exe absent");
} else note("release-dir-allowlist-exact", "no shipping release dir present");

// ---------- Bounded secret scan (receipt text + staged source filenames) ----------
const receiptText = existsSync(receiptPath) ? read(receiptPath) : "";
const secretHit = /(token|secret|password|api[_-]?key)\s*[:=]\s*"?[0-9a-f]{24,}/i.test(receiptText);
ok("no-secret-material-in-receipt", !secretHit);
const suspectNames = [];
function walkNames(dir, depth) {
  if (depth > 3 || !existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith("target") || e.name === "node_modules") continue;
    if (/(^|[._-])(token|secret|credential|\.env)([._-]|$)/i.test(e.name)) suspectNames.push(join(dir, e.name));
    if (e.isDirectory()) walkNames(join(dir, e.name), depth + 1);
  }
}
walkNames(join(STAGE, "crates"), 0);
walkNames(join(STAGE, "agent-mcp", "src"), 0);
walkNames(join(STAGE, "src-tauri", "src"), 0);
ok("no-secret-named-artifacts-in-stage-sources", suspectNames.length === 0, suspectNames.join(", ") || "bounded depth-3 filename scan clean");

// ---------- Dependency graphs (shipping repo, offline) ----------
if (!SKIP_CARGO) {
  for (const [name, manifestRel, pkg, extra] of [
    ["src-tauri", "src-tauri/Cargo.toml", "task", []],
    ["src-tauri", "src-tauri/Cargo.toml", "task", ["--features", "vectoripc"]],
    ["agent-mcp", "agent-mcp/Cargo.toml", "task-mcp", []],
    ["agent-mcp", "agent-mcp/Cargo.toml", "task-mcp", ["--features", "vectoripc"]],
  ]) {
    const on = extra.length > 0;
    const label = `${name}-tree-${on ? "ON" : "OFF"}`;
    const r = spawnSync("cargo", ["tree", "--offline", "--locked", "--manifest-path", manifestRel, "-p", pkg, "--prefix", "none", ...extra],
      { cwd: ROOT, encoding: "utf8", timeout: 240000 });
    if (r.status !== 0) { ok(label, false, `cargo tree exit ${r.status}`); continue; }
    const lines = (r.stdout || "").split(/\r?\n/);
    const sysLines = lines.filter((l) => /^vectoripc-sys v/.test(l.trim()));
    if (!on) ok(label, sysLines.length === 0, `no native linkage (sys=${sysLines.length})`);
    else ok(label, sysLines.length === 1, `exactly one links=vectoripc chain (sys=${sysLines.length})`);
  }
} else note("cargo-tree-graphs", "--skip-cargo");

console.log(JSON.stringify({
  kind: "verify-vectoripc-stage-receipt", passed: fail === 0, pass, fail, skip, failures,
  stage: STAGE, upstreamCommit: receipt?.upstreamCommit ?? null,
  candidateVersion: receipt?.version ?? null, shippingVersion: receipt?.shippingVersion ?? null,
  binaries: binInfo,
}));
process.exit(fail === 0 ? 0 : 1);
