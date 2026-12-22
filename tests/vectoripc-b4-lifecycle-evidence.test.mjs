import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {verifyB4Evidence} from "../scripts/verify-vectoripc-b4-lifecycle-evidence.mjs";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const evidence=join(root,"docs/coordination/vectoripc/wave17-b4-lifecycle-with-raw-logs.json");
const oldStage=process.env.TASK_VIPC_B4_HISTORICAL_STAGE;
// The checked-in B4 bundle binds to a workstation-local W17 stage directory
// and test executables (absolute W:\Dev\task-vipc-014-* paths recorded in
// the evidence). Independent replay is only possible where that bundle is
// present; everywhere else these tests skip explicitly instead of failing
// on a missing drive or masquerading as verified.
function bundleAvailable(){
  try{
    const report=JSON.parse(readFileSync(evidence,"utf8"));
    return typeof report.stage==="string"&&existsSync(report.stage)&&
      Array.isArray(report.suites)&&report.suites.length>0&&
      report.suites.every(s=>typeof s.testExecutable==="string"&&existsSync(s.testExecutable));
  }catch{return false;}
}
const enabled=process.platform==="win32"&&existsSync(evidence)&&bundleAvailable();
const skipReason=enabled?false:"B4 source-bound stage bundle is not present on this machine; independent replay unavailable";
function withTemp(fn) {
  const dir=mkdtempSync(join(tmpdir(),"vectoripc-b4-verification-negative-"));
  try{return fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}
}
function replay(object,expectedError) {
  withTemp(dir=>{
    const file=join(dir,"tampered-evidence.json");
    writeFileSync(file,JSON.stringify(object));
    assert.throws(()=>verifyB4Evidence(file),expectedError);
  });
}
test("source-bound real Task B4 lifecycle evidence can be independently replay-verified",{
  skip:skipReason
},()=>{
  const result=verifyB4Evidence(evidence);
  assert.equal(result.totalPassed,118);
  assert.equal(result.totalIgnored,1);
  assert.equal(result.fullLogsReplayed,true);
  assert.equal(result.releaseCertified,false);
});
test("changing one byte of captured test stdout invalidates the B4 attestation",{
  skip:skipReason
},()=>{
  const copy=JSON.parse(readFileSync(evidence,"utf8"));
  copy.suites[0].capturedStdout+="FORGED PASS";
  replay(copy,/raw Cargo output missing or forged/);
});
test("changing executed test counts or names cannot be attested",{
  skip:skipReason
},()=>{
  const copy=JSON.parse(readFileSync(evidence,"utf8"));
  copy.suites[0].executedTests[0]="fabricated::test";
  replay(copy,/required executed test names missing or mismatched/);
});
test("a forged packaged-app release or upstream tag claim fails closed",{
  skip:skipReason
},()=>{
  const copy=JSON.parse(readFileSync(evidence,"utf8"));
  copy.releaseCertified=true;
  replay(copy,/incorrectly claims shipped or official certification/);
  const fake=JSON.parse(readFileSync(evidence,"utf8"));
  fake.upstreamTagVerified=true;
  replay(fake,/incorrectly claims shipped or official certification/);
});
test("a missing native test executable is not an acceptable source-bound attestation",{
  skip:skipReason
},()=>{
  const copy=JSON.parse(readFileSync(evidence,"utf8"));
  copy.suites[0].testExecutable="W:\\never-exists\\fake-test.exe";
  replay(copy,/test binary missing or tampered/);
});
test("historical native-only W17 stage cannot masquerade as fully source-bound Task B4",{
  skip:!(process.platform==="win32"&&oldStage&&existsSync(oldStage))
},()=>withTemp(dir=>{
  const p=spawnSync(process.execPath,[
    join(root,"scripts/qualify-vectoripc-b4-lifecycle.mjs"),
    "--stage",oldStage,"--target-dir",oldStage,
    "--out",join(dir,"cannot-be-minted.json")
  ],{cwd:root,encoding:"utf8",timeout:20000,windowsHide:true});
  assert.notEqual(p.status,0);
  assert.match(p.stderr,/lacks three independently pinned Task lifecycle entrypoints/);
  assert.equal(existsSync(join(dir,"cannot-be-minted.json")),false);
}));
