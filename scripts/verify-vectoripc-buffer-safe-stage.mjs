#!/usr/bin/env node
/**
 * Read-only B3 validation for the isolated uncommitted native handle-lifetime
 * experiment. Never accepts an ordinary staged candidate as this derivation,
 * never mutates Task's shipping vendor and NEVER certifies a release.
 *
 * node scripts/verify-vectoripc-hardened-stage.mjs --stage W:\Dev\task-vipc-014-XXXX
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const oldSha = "0ed3fb02dce683bf9f645dac5ca024a20a8af57ec7a31d2773f8a17048d49727";
const hardenedSha = "34971616ec93c03b888fa8c45da083d5f7a6d2e46da44c4bbbfed41bc528dc51";
const shippingSha = "d387773a6ff510a866d5d4c3c1c768de4e7b19b359c67a8d161664aeb4def1ee";
const originalCommit = "ed040a3863985b13ce25989210472b4cab96bea7";
const args = process.argv.slice(2);
const i = args.indexOf("--stage");
if (i < 0 || !args[i + 1]) throw Error("--stage <isolated Task stage> required");
const stage = resolve(args[i + 1]);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const assert = (cond, message) => { if (!cond) throw Error(message); };
function isFile(path) { return existsSync(path) && lstatSync(path).isFile(); }
function safeRel(r) {
  return typeof r === "string" && !isAbsolute(r) && !r.includes("\\") &&
    !r.includes(":") && r.split("/").every(s => s && s !== "." && s !== "..");
}
function json(path) { return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")); }
const tests = [];
function pass(name, condition) { assert(condition, name + " FAIL"); tests.push(name); }
pass("isolated-dir",existsSync(stage) && lstatSync(stage).isDirectory() &&
  realpathSync(stage).toLowerCase() !== realpathSync(root).toLowerCase());
const receipt = json(join(stage, "candidate-stage.json"));
const original = json(join(stage, "original-candidate-stage.json"));
const hardening = json(join(stage, "hardening-derivation.json"));
pass("nonshipping-derivative",receipt.schema === "task-vectoripc-isolated-hardening/1" &&
  receipt.hardeningKind === "W14_CHANNEL_OWNED_IO_STAGING_AND_POST_BUSY_POISON_GATES" &&
  receipt.blockedFromStandardCandidatePreflight === true &&
  receipt.status === "EXPERIMENTAL_UNCOMMITTED_NOT_UPSTREAM_RELEASE" &&
  hardening.hardenedNativeSha256 === receipt.hardenedNativeSha256);
pass("parent-source-identities",receipt.basedOnUpstreamCommit === originalCommit &&
  receipt.shippingVersion === "0.1.3" && receipt.candidateBaseVersion === "0.1.4" &&
  receipt.shippingUnchanged === true && original.schema === "task-vectoripc-isolated-stage/1" &&
  original.upstreamCommit === originalCommit && original.version === "0.1.4" &&
  original.shippingModified === false);
pass("exact-stage-location",realpathSync(stage).toLowerCase() ===
  realpathSync(receipt.stage).toLowerCase());
pass("exact-reviewed-native-digest",receipt.previousNativeSha256 === oldSha &&
  receipt.hardenedNativeSha256 === hardenedSha);
pass("exact-vendor-inventory",Array.isArray(receipt.blobs) &&
  receipt.blobs.length === 7 && new Set(receipt.blobs.map(b=>b.rel)).size === 7);
const manifestPath = join(stage, "crates/vectoripc-sys/vendor/MANIFEST.sha256");
const manifest = readFileSync(manifestPath, "utf8");
for (const blob of receipt.blobs) {
  assert(safeRel(blob.rel), "unsafe source inventory");
  const path = join(stage,"crates/vectoripc-sys/vendor",blob.rel);
  pass("source-sha:"+blob.rel,isFile(path) &&
    sha(readFileSync(path)) === blob.sha256 &&
    manifest.includes(blob.sha256+"  "+blob.rel));
}
pass("native-is-hardened",receipt.blobs.some(b =>
  b.rel === "src/platform/win/vipc_win_pipe.c" && b.sha256 === hardenedSha));
pass("original-stage-unchanged",original.blobs.some(b =>
  b.rel === "src/platform/win/vipc_win_pipe.c" && b.sha256 === oldSha));
pass("locked-task-inputs",Array.isArray(receipt.taskInputs) &&
  receipt.taskInputs.length >= 7);
for (const input of receipt.taskInputs) {
  assert(safeRel(input.rel), "unsafe Task input");
  pass("task-input-sha:"+input.rel,
    isFile(join(stage,input.rel)) &&
    sha(readFileSync(join(stage,input.rel))) === input.sha256);
}
const expectedTestInput="scripts/test-task-mcp.mjs";
pass("isolated-real-MCP-test-helper-receipt",
  Array.isArray(receipt.additionalTestInputs) &&
  receipt.additionalTestInputs.length===1 &&
  receipt.additionalTestInputs[0].rel===expectedTestInput);
for (const helper of receipt.additionalTestInputs ?? []) {
  assert(safeRel(helper.rel),"unsafe test-helper path");
  const stagedPath=join(stage,helper.rel),sourcePath=join(root,helper.rel);
  pass("test-helper-sha:"+helper.rel,isFile(stagedPath)&&isFile(sourcePath) &&
    sha(readFileSync(stagedPath))===helper.sha256 &&
    sha(readFileSync(sourcePath))===helper.sha256);
}
const taskShipping = join(root,"crates/vectoripc-sys/vendor");
const originalManifest=readFileSync(join(taskShipping,"MANIFEST.sha256"),"utf8");
pass("shipping-vendor-unchanged",originalManifest.includes(
  shippingSha+"  src/platform/win/vipc_win_pipe.c") &&
  sha(readFileSync(join(taskShipping,"src/platform/win/vipc_win_pipe.c"))) === shippingSha);
pass("candidate-never-silently-shipping",/^version = "0\.1\.3"$/m.test(
  readFileSync(join(root,"crates/vectoripc-sys/Cargo.toml"),"utf8")) &&
  /^version = "0\.1\.4"$/m.test(
  readFileSync(join(stage,"crates/vectoripc-sys/Cargo.toml"),"utf8")));
const lock = readFileSync(join(stage,"src-tauri/Cargo.lock"),"utf8");
pass("stage-cargo-locked-version",/name = "vectoripc-sys"\r?\nversion = "0\.1\.4"/.test(lock));
pass("stage-artifacts-not-part-of-shipping",!realpathSync(stage).toLowerCase()
  .startsWith(realpathSync(root).toLowerCase()));
console.log(JSON.stringify({
  schema:"task-vectoripc-hardening-stage-validation/1",
  releaseCertified:false,
  verdict:"ISOLATED_EXPERIMENT_VALIDATED_FOR_TEST_BUILDS_ONLY",
  stage,
  candidateBaseCommit:originalCommit,
  hardenedNativeSha256:hardenedSha,
  shippingNativeSha256:shippingSha,
  checksPassed:tests.length,
  checksFailed:0,
  tests
},null,2));
