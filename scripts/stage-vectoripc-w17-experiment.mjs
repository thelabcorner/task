#!/usr/bin/env node
/**
 * Build a deliberately NON-SHIPPING, content-addressed Task integration
 * snapshot from the reviewed v0.1.4 candidate plus Wave12 native
 * shared/exclusive pipe-handle lifetime hardening.
 *
 * Provenance is explicitly DIFFERENT from stage-vectoripc-candidate.mjs:
 * this patch is UNCOMMITTED and NOT an upstream tag. It must NEVER be
 * accepted by the official candidate parity preflight or Task vendor
 * promoter. The only output is a new isolated stage directory and receipt.
 *
 * Usage:
 * node scripts/stage-vectoripc-hardened-experiment.mjs --parent W:\Dev
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const taskRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourceRoot = "W:\\Dev\\vectoripc-w15-release-integration";
const sourceRelative = "src/platform/win/vipc_win_pipe.c";
const vendorRelative = "crates/vectoripc-sys/vendor/src/platform/win/vipc_win_pipe.c";
const oldDigest = "0ed3fb02dce683bf9f645dac5ca024a20a8af57ec7a31d2773f8a17048d49727";
const hardenedDigest = "f4bbbfe1682c7d6dd8ad4422aa9ef7568b15073e7968e2626ff038aa8867ce5a";
const upstreamRef = "ed040a3863985b13ce25989210472b4cab96bea7";
const sourceRef = "2589c9c7ffddbdcc2206b50d48a37abc0a2257d3";
const shippingDigest = "d387773a6ff510a866d5d4c3c1c768de4e7b19b359c67a8d161664aeb4def1ee";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
function requireThat(ok, msg) { if (!ok) throw new Error(msg); }

const args = process.argv.slice(2);
requireThat(args.length === 2 && args[0] === "--parent",
  "usage: node scripts/stage-vectoripc-hardened-experiment.mjs --parent <existing isolated stage parent>");
const parent = resolve(args[1]);
requireThat(existsSync(parent) && lstatSync(parent).isDirectory(),
  "stage parent must exist outside Task checkout");
requireThat(!parent.toLowerCase().startsWith(taskRoot.toLowerCase()),
  "never stage into Task checkout");
requireThat(existsSync(join(sourceRoot, sourceRelative)),
  "source detached hardening worktree unavailable");
const sourceBytes = readFileSync(join(sourceRoot, sourceRelative));
requireThat(sha(sourceBytes) === hardenedDigest,
  "hardening source changed: update independent review and source pin before staging");
const ref = execFileSync("git", ["-C", sourceRoot, "rev-parse", "HEAD"],
  {encoding:"utf8"}).trim();
requireThat(ref === sourceRef,
  "source branch HEAD changed from the reviewed W17 commit");
const vendorCurrent = readFileSync(join(taskRoot, vendorRelative));
requireThat(sha(vendorCurrent) === shippingDigest,
  "shipping Task native vendor changed since staging contract");
const generated = JSON.parse(execFileSync(process.execPath,
  [join(taskRoot,"scripts","stage-vectoripc-candidate.mjs"),"--parent",parent],
  {cwd:taskRoot,encoding:"utf8",maxBuffer:8*1024*1024}));
requireThat(generated.schema === "task-vectoripc-isolated-stage/1" &&
  generated.upstreamCommit === upstreamRef &&
  generated.shippingModified === false &&
  generated.version === "0.1.4" &&
  generated.blobs.length === 7,
  "underlying staged baseline receipt incompatible");
const stage = generated.stage;
const stagedNative = join(stage, vendorRelative);
requireThat(sha(readFileSync(stagedNative)) === oldDigest,
  "unexpected v0.1.4 baseline source in new isolated stage");
const manifestPath = join(stage, "crates/vectoripc-sys/vendor/MANIFEST.sha256");
const manifest = readFileSync(manifestPath,"utf8");
let replacementCount = 0;
const revised = manifest.split(/\r?\n/).map((line) => {
  if (line === oldDigest + "  " + sourceRelative) {
    replacementCount++;
    return hardenedDigest + "  " + sourceRelative;
  }
  return line;
}).join("\n");
requireThat(replacementCount === 1,
  "baseline manifest lacks exactly one old native source digest");
writeFileSync(stagedNative,sourceBytes);
writeFileSync(manifestPath,revised);
requireThat(sha(readFileSync(stagedNative)) === hardenedDigest,
  "new isolated C source is not content-addressed");
const currentManifest = readFileSync(join(taskRoot,"crates/vectoripc-sys/vendor/MANIFEST.sha256"),"utf8");
requireThat(currentManifest.includes(shippingDigest+"  "+sourceRelative),
  "shipping native manifest mutated during experimental stage");
const sourceDiff = generated.blobs.map((b) => ({
  rel:b.rel,
  sha256:b.rel===sourceRelative?hardenedDigest:b.sha256
}));
// The isolated Rust agent_bridge tests spawn the real MCP stdio protocol
// smoke helper through CARGO_MANIFEST_DIR/../scripts/test-task-mcp.mjs.
// Stage that exact source with a digest rather than silently failing the
// native integration test due an absent fixture helper.
const testHelperRel="scripts/test-task-mcp.mjs";
const testHelperBytes=readFileSync(join(taskRoot,testHelperRel));
const testHelperDest=join(stage,testHelperRel);
mkdirSync(dirname(testHelperDest),{recursive:true});
writeFileSync(testHelperDest,testHelperBytes);
const additionalTestInputs=[{rel:testHelperRel,sha256:sha(testHelperBytes)}];
// A full Task integration claim cannot pin only the native adapter: actual
// lifecycle, generation fencing and native health live in these additional
// integration entrypoints. Record exact snapshot bytes in the W17 receipt so
// future B4 evidence cannot silently substitute another AgentAccess version.
const lifecyclePaths=[
  "src-tauri/src/agent_bridge.rs",
  "src-tauri/src/vectoripc_server.rs",
  "src-tauri/src/vectoripc_server_adapter/health.rs",
];
const lifecycleInputs=lifecyclePaths.map(rel=>({
  rel,sha256:sha(readFileSync(join(stage,rel)))
}));
const hardenedReceipt = {
  schema:"task-vectoripc-isolated-hardening/1",
  stage,
  status:"EXPERIMENTAL_COMMITTED_BRANCH_NOT_RELEASE",
  sourceWorktree:sourceRoot,
  basedOnUpstreamCommit:upstreamRef,
  sourceKind:"committed-upstream-integration-branch",
  sourceCommit:sourceRef,
  hardeningKind:"W17_SETTLED_COMPLETION_FAIL_CLOSED",
  shippingVersion:"0.1.3",
  candidateBaseVersion:"0.1.4",
  shippingUnchanged:true,
  previousNativeSha256:oldDigest,
  hardenedNativeSha256:hardenedDigest,
  blobs:sourceDiff,
  taskInputs:[...generated.taskInputs,...lifecycleInputs],
  lifecycleInputs,
  lifecycleInputSchema:"task-vectoripc-w17-lifecycle-inputs/1",
  additionalTestInputs,
  blockedFromStandardCandidatePreflight:true,
  provenanceWarning:"NOT an official upstream tag, Task vendor pin, release or source snapshot suitable for shipping",
};
writeFileSync(join(stage,"original-candidate-stage.json"),
  JSON.stringify(generated,null,2)+"\n");
writeFileSync(join(stage,"candidate-stage.json"),
  JSON.stringify(hardenedReceipt,null,2)+"\n");
writeFileSync(join(stage,"hardening-derivation.json"),
  JSON.stringify(hardenedReceipt,null,2)+"\n");
console.log(JSON.stringify({
  stage,provenance:"non-shipping-committed-branch-without-release-tag",
  sourceCommit:sourceRef,baseVersion:"0.1.4",
  experimentalNativeSha256:hardenedDigest,
  shippingNativeSha256:shippingDigest,
  shippingModified:false,
  next:"cargo build --offline --locked in this isolated stage; no production binary run"
},null,2));
