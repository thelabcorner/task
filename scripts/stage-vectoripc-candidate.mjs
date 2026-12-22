#!/usr/bin/env node
// Materialize an isolated Task source snapshot with a content-addressed VectorIPC
// candidate. Never alter the shipping vendor, target directories or live Task.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const candidate = resolve(root, "..", "vector-ipc-readiness-poc");
const ref = "ed040a3863985b13ce25989210472b4cab96bea7";
const expected = new Map([
  ["src/platform/win/vipc_win_pipe.c", "0ed3fb02dce683bf9f645dac5ca024a20a8af57ec7a31d2773f8a17048d49727"],
  ["include/vectoripc/vipc.h", "c89f57e50396eb5a594332e2a6db65545799a5e491a8e8d3f33e6cd51d437441"],
]);
const sha = b => createHash("sha256").update(b).digest("hex");
const git = args => execFileSync("git", ["-C", candidate, ...args], {maxBuffer: 32 * 1024 * 1024});
const assert = (v, message) => { if (!v) throw new Error(message); };
const read = p => readFileSync(p, "utf8");
const args = process.argv.slice(2);
assert(args.length === 2 && args[0] === "--parent", "usage: node scripts/stage-vectoripc-candidate.mjs --parent <existing isolated build parent>");
const parent = resolve(args[1]);
assert(existsSync(parent) && lstatSync(parent).isDirectory(), "stage parent must already exist");
assert(git(["rev-parse", ref + "^{commit}"]).toString().trim() === ref, "candidate identity mismatch");

const shipping = join(root, "crates", "vectoripc-sys", "vendor");
const manifest = read(join(shipping, "MANIFEST.sha256"));
const entries = manifest.split(/\r?\n/).map(l => /^([a-f0-9]{64})  (.+)$/.exec(l)).filter(Boolean);
assert(entries.length === 7 && new Set(entries.map(m => m[2])).size === 7, "unexpected shipping manifest inventory");
const blobs = entries.map(([, hash, rel]) => {
  assert(!rel.split("/").some(s => !s || s === "." || s === "..") && !rel.includes("\\") && !rel.includes(":"), "unsafe vendor path");
  assert(sha(readFileSync(join(shipping, rel))) === hash, "shipping vendor drift: " + rel);
  const bytes = git(["show", ref + ":" + rel]);
  const digest = sha(bytes);
  assert(digest === (expected.get(rel) ?? hash), "candidate blob drift: " + rel);
  return {rel, bytes, digest};
});
const dest = mkdtempSync(join(parent, "task-vipc-014-"));
const exclude = new Set(["target", "node_modules", ".git", ".gitignore", "artifacts"]);
const snapshot = ["crates/vectoripc-sys", "crates/vectoripc", "crates/task-ipc-contract", "agent-mcp", "src-tauri", "tests/vectoripc-server-adapter-fixture", "dist"];
for (const rel of snapshot) {
  const source = join(root, rel);
  assert(existsSync(source), "source snapshot missing: " + rel);
  const to = join(dest, rel);
  mkdirSync(dirname(to), {recursive:true});
  cpSync(source, to, {recursive:true, errorOnExist:true, force:false,
    filter: p => !exclude.has(basename(p)) && !lstatSync(p).isSymbolicLink()});
}
const vendor = join(dest, "crates", "vectoripc-sys", "vendor");
for (const b of blobs) writeFileSync(join(vendor, b.rel), b.bytes);
writeFileSync(join(vendor, "MANIFEST.sha256"), [
  "# ISOLATED CANDIDATE ONLY — not a shipping pin or release tag",
  "# upstream-repository: https://github.com/thelabcorner/vector-ipc",
  "# upstream-commit: " + ref,
  ...blobs.map(b => b.digest + "  " + b.rel), ""
].join("\n"));
for (const rel of ["crates/vectoripc-sys", "crates/vectoripc", "agent-mcp", "src-tauri", "tests/vectoripc-server-adapter-fixture"]) {
  const path = join(dest, rel, "Cargo.toml");
  let toml = read(path);
  if (rel.startsWith("crates/")) toml = toml.replace(/^version = "0\.1\.3"$/m, 'version = "0.1.4"');
  toml = toml.replace(/(vectoripc(?:-sys)? = \{ version = ")0\.1\.3(")/g, (_, a, b) => a + "0.1.4" + b);
  assert(!/vectoripc(?:-sys)? = \{ version = "0\.1\.3"/.test(toml), "stale dependency version " + rel);
  writeFileSync(path, toml);
  const lock = join(dest, rel, "Cargo.lock");
  if (existsSync(lock)) writeFileSync(lock, read(lock).replace(/(name = "vectoripc(?:-sys)?"\r?\nversion = ")0\.1\.3(")/g, (_, a, b) => a + "0.1.4" + b));
}
const raw = join(dest, "crates/vectoripc-sys/src/raw.rs");
const rawText = read(raw).replace("VIPC_VERSION_PATCH: u32 = 3;", "VIPC_VERSION_PATCH: u32 = 4;").replace('b"0.1.3\\0"', 'b"0.1.4\\0"');
assert(rawText.includes("VIPC_VERSION_PATCH: u32 = 4;") && rawText.includes('b"0.1.4\\0"'), "raw binding version drift");
writeFileSync(raw, rawText);
for (const b of blobs) assert(sha(readFileSync(join(vendor, b.rel))) === b.digest, "staged digest mismatch");
assert(read(join(shipping, "MANIFEST.sha256")) === manifest, "shipping manifest mutated");
const identityPaths = [
  "src-tauri/src/bin/task_vectoripc_fixture.rs",
  "src-tauri/src/vectoripc_server_adapter.rs",
  "agent-mcp/src/vector_ipc_client.rs",
  "agent-mcp/src/vector_ipc_native_link.rs",
  "src-tauri/Cargo.lock", "agent-mcp/Cargo.lock",
  "tests/vectoripc-server-adapter-fixture/Cargo.lock",
];
const taskInputs = identityPaths.map(rel => ({rel,sha256:sha(readFileSync(join(dest,rel)))}));
const receipt = {schema:"task-vectoripc-isolated-stage/1",stage:dest,upstreamCommit:ref,version:"0.1.4",shippingVersion:"0.1.3",shippingModified:false,blobs:blobs.map(({rel,digest})=>({rel,sha256:digest})),taskInputs};
writeFileSync(join(dest, "candidate-stage.json"), JSON.stringify(receipt,null,2)+"\n");
console.log(JSON.stringify(receipt,null,2));
