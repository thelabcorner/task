import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * This is a source-bound release-attestation integration test, not a
 * simulation of Task IPC. Set TASK_VIPC_TEST_STAGE, _FROZEN, _LIVE to
 * artifacts obtained from an independently compiled isolated stage.
 * Without them these evidence-dependent tests SKIP, not invent passing
 * source identities. No process, network, app or vendor is modified.
 */
const root=resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tool=join(root,"scripts/audit-vectoripc-release-readiness.mjs");
const stage=process.env.TASK_VIPC_TEST_STAGE;
const frozen=process.env.TASK_VIPC_TEST_FROZEN;
const live=process.env.TASK_VIPC_TEST_LIVE;
const eligible=process.platform==="win32" && [stage,frozen,live].every(p=>p&&existsSync(p));
function withTemp(fn) {
  const dir=mkdtempSync(join(tmpdir(),"vipc-attestation-negative-"));
  try { return fn(dir); } finally { rmSync(dir,{recursive:true,force:true}); }
}
function run(stagePath,frozenPath,livePath,idlePath,outPath) {
  const proc=spawnSync(process.execPath,[
    tool,"--stage",stagePath,"--frozen",frozenPath,
    "--live",livePath,"--idle",idlePath,"--out",outPath,
  ],{cwd:root,encoding:"utf8",timeout:30000,windowsHide:true});
  assert.equal(proc.status,0,proc.stderr);
  return JSON.parse(readFileSync(outPath,"utf8"));
}
function gate(result,id){return result.gates.find(g=>g.id===id)}
test("immutable frozen source equality passes but unratified build never certified",{skip:!eligible},()=>{
  withTemp(dir=>{
    const result=run(stage,frozen,live,join(dir,"not-run-300s.json"),join(dir,"audit.json"));
    assert.equal(result.verdict,"NOT_RELEASE_CERTIFIED");
    assert.equal(result.readyForShipping,false);
    assert.equal(gate(result,"B6.exact-frozen-MCP-response-equality").status,"PASS");
    assert.equal(gate(result,"B1.canonical-upstream-tag-ratified").status,"BLOCKED");
    assert.equal(gate(result,"B6.application-engaged-300s-both-transports").status,"BLOCKED");
  });
});
test("altering a single frozen response digest fails exact parity despite boolean success",{skip:!eligible},()=>{
  withTemp(dir=>{
    const altered=JSON.parse(readFileSync(frozen,"utf8"));
    assert.equal(altered.crossTransportResponseEqualityVerified,true,
      "test requires genuine passing frozen source artifact");
    altered.runs[0].driverSampleDigests[0]="0".repeat(64);
    const forged=join(dir,"tampered-frozen.json");
    writeFileSync(forged,JSON.stringify(altered));
    const result=run(stage,forged,live,join(dir,"not-run.json"),join(dir,"audit.json"));
    assert.equal(gate(result,"B6.exact-frozen-MCP-response-equality").status,"BLOCKED");
    assert.equal(result.readyForShipping,false);
  });
});
test("a committed W16 branch cannot be mislabeled as its base commit",{skip:!eligible},t=>{
  const receipt=JSON.parse(readFileSync(join(stage,"candidate-stage.json"),"utf8"));
  if(!receipt.sourceCommit)return t.skip("candidate stage is not a separately committed source");
  withTemp(dir=>{
    const result=JSON.parse(readFileSync(frozen,"utf8"));
    const sourceContract=JSON.parse(readFileSync(result.contract.path,"utf8"));
    assert.equal(sourceContract.candidateProvenance.sourceCommit,receipt.sourceCommit,
      "positive input must already carry the actual committed source");
    sourceContract.candidateProvenance.sourceCommit=receipt.basedOnUpstreamCommit;
    const badContract=join(dir,"forged-base-commit.json");
    writeFileSync(badContract,JSON.stringify(sourceContract));
    result.contract.path=badContract;
    result.contract.sha256=createHash("sha256").update(readFileSync(badContract)).digest("hex");
    const badResult=join(dir,"forged-source-result.json");
    writeFileSync(badResult,JSON.stringify(result));
    const audit=run(stage,badResult,live,join(dir,"absent.json"),join(dir,"audit.json"));
    assert.equal(gate(audit,"B6.exact-frozen-MCP-response-equality").status,"BLOCKED");
    assert.equal(audit.readyForShipping,false);
  });
});

test("fabricated 300s flags without pinned per-sample data cannot qualify",{skip:!eligible},()=>{
  withTemp(dir=>{
    const fake={
      schema:"vectoripc-parity-performance/1",correctnessGatePass:true,
      crossTransportResponseEqualityVerified:true,failures:[],
      contract:{repetitions:1},
      idleResults:["legacy","vectoripc"].map(mode=>({
        mode,kind:"engaged-mcp",engagedAuthenticated:true,qualifying:true,
        requestedSeconds:300,wallMs:300100,successfulHeartbeats:61,
        heartbeatIntervalMs:5000,mcpClientCpuDeltaSec:1,
        serverCpuDeltaSec:1,proofReadFailures:0
      }))
    };
    const fakePath=join(dir,"fake-idle.json");
    writeFileSync(fakePath,JSON.stringify(fake));
    const result=run(stage,frozen,live,fakePath,join(dir,"audit.json"));
    assert.equal(gate(result,"B6.application-engaged-300s-both-transports").status,"BLOCKED");
    assert.equal(result.readyForShipping,false);
  });
});
test("300-second evidence from another native source cannot certify this stage",{skip:!eligible},t=>{
  const foreign=join(root,"docs/coordination/vectoripc/wave14-buffer-safe-300s-result.json");
  const foreignContract=join(root,"docs/coordination/vectoripc/wave14-buffer-safe-300s-contract.json");
  if(!existsSync(foreign)||!existsSync(foreignContract))return t.skip("archived W14 evidence unavailable");
  const foreignSha=JSON.parse(readFileSync(foreignContract,"utf8")).candidateProvenance.nativeSha256;
  const stageSha=JSON.parse(readFileSync(join(stage,"candidate-stage.json"),"utf8")).hardenedNativeSha256;
  if(foreignSha===stageSha)return t.skip("foreign hold matches this stage's source, not a negative test");
  withTemp(dir=>{
    const result=run(stage,frozen,live,foreign,join(dir,"audit.json"));
    assert.equal(gate(result,"B6.exact-frozen-MCP-response-equality").status,"PASS");
    assert.equal(gate(result,"B6.application-engaged-300s-both-transports").status,"BLOCKED");
    assert.equal(result.readyForShipping,false);
  });
});

test("live benchmark cannot falsely claim exact frozen parity",{skip:!eligible},()=>{
  withTemp(dir=>{
    const altered=JSON.parse(readFileSync(live,"utf8"));
    altered.crossTransportResponseEqualityVerified=true;
    const bad=join(dir,"live-false-exact.json");
    writeFileSync(bad,JSON.stringify(altered));
    const result=run(stage,frozen,bad,join(dir,"absent.json"),join(dir,"audit.json"));
    assert.equal(gate(result,"B6.real-live-workload-conformance").status,"BLOCKED");
    assert.equal(result.readyForShipping,false);
  });
});
