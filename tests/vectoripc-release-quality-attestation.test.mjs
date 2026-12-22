import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyW17ReleasePerformance } from "../scripts/verify-vectoripc-w17-release-performance.mjs";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const stage=process.env.TASK_VIPC_TEST_STAGE;
const contractPath=join(root,"docs/coordination/vectoripc/wave17-release-1000-contract.json");
const resultPath=join(root,"docs/coordination/vectoripc/wave17-release-1000-result.json");
const eligible=process.platform==="win32" && !!stage &&
  [stage,contractPath,resultPath].every(existsSync);
function temp(fn) {
  const dir=mkdtempSync(join(tmpdir(),"w17-release-attestation-negative-"));
  try {return fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}
}
function invoke(out,contract,result) {
  return spawnSync(process.execPath,[
    join(root,"scripts/verify-vectoripc-w17-release-performance.mjs"),
    "--stage",stage,"--contract",contract,"--result",result,"--out",out
  ],{cwd:root,encoding:"utf8",timeout:120000,windowsHide:true});
}
test("real W17 release binaries and 8,000 responses are source-bound without being certified",{
  skip:!eligible
},()=>{
  const result=verifyW17ReleasePerformance({stage,contractPath,resultPath});
  assert.equal(result.exactSamplesVerified,8000);
  assert.equal(result.sourceBound,true);
  assert.equal(result.performance.provisionalPass,true);
  assert.equal(result.performance.enoughSamples,true);
  assert.equal(result.performance.cycleStable,true);
  assert.equal(result.releaseCertified,false);
  assert.equal(result.upstreamReleaseRatified,false);
});
test("a forged single W17 response digest blocks attestation and writes no output",{
  skip:!eligible
},()=>temp(dir=>{
  const r=JSON.parse(readFileSync(resultPath,"utf8"));
  r.runs[0].driverSampleDigests[0]="0".repeat(64);
  const forged=join(dir,"forged.json"),out=join(dir,"must-not-exist.json");
  writeFileSync(forged,JSON.stringify(r));
  const p=invoke(out,contractPath,forged);
  assert.notEqual(p.status,0,p.stdout);
  assert.match(p.stderr,/incomplete or forged exact frozen response samples/);
  assert.equal(existsSync(out),false);
}));
test("fake W17 release executable hash in contract is rejected before validation",{
  skip:!eligible
},()=>temp(dir=>{
  const c=JSON.parse(readFileSync(contractPath,"utf8"));
  c.candidateProvenance.fixtureExeSha256="0".repeat(64);
  const forged=join(dir,"forged-contract.json"),out=join(dir,"must-not-exist.json");
  writeFileSync(forged,JSON.stringify(c));
  const p=invoke(out,forged,resultPath);
  assert.notEqual(p.status,0,p.stdout);
  assert.match(p.stderr,/release executable or benchmark source SHA256/);
  assert.equal(existsSync(out),false);
}));
test("unknown source metadata cannot self-declare release certification",{
  skip:!eligible
},()=>temp(dir=>{
  const c=JSON.parse(readFileSync(contractPath,"utf8"));
  c.candidateProvenance.releaseBuildIndependentlyAttested=true;
  const forged=join(dir,"certified-claim-contract.json"),out=join(dir,"must-not-exist.json");
  writeFileSync(forged,JSON.stringify(c));
  const p=invoke(out,forged,resultPath);
  assert.notEqual(p.status,0,p.stdout);
  assert.equal(existsSync(out),false);
}));
