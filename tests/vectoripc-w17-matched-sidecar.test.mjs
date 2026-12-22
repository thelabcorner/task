import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync,readFileSync} from "node:fs";
import {dirname,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const stage=process.env.TASK_VIPC_B4_STAGE||"W:\\Dev\\task-vipc-014-KVmOJX";
const stageScript=join(root,"scripts/stage-vectoripc-w17-matched-sidecar.mjs");
const verifier=join(root,"scripts/verify-vectoripc-w17-sidecar-staging.mjs");
function run(script,path){
  return spawnSync(process.execPath,[script,"--stage",path],
    {cwd:root,windowsHide:true,encoding:"utf8",timeout:120000});
}
test("cannot stage experimental W17 executable into canonical shipping Task checkout",()=>{
  const p=run(stageScript,root);
  assert.notEqual(p.status,0);
  assert.match(p.stderr,/refusing to stage an experimental sidecar into the shipping Task checkout/);
});
test("read-only W17 sidecar verifier rejects missing or unsigned evidence claims",{
  skip:!(process.platform==="win32"&&existsSync(stage))
},()=>{
  const receipt=join(stage,"vectoripc-matched-release-sidecar.json");
  const p=run(verifier,stage);
  if(!existsSync(receipt)){
    assert.notEqual(p.status,0);
    assert.match(p.stderr,/source-matched sidecar receipt absent/);
  }else {
    assert.equal(p.status,0,p.stderr);
    const result=JSON.parse(p.stdout);
    assert.equal(result.releaseCertified,false);
    assert.equal(result.exactStagedSidecarEquality,true);
    assert.equal(JSON.parse(readFileSync(receipt,"utf8")).packedInstallerVerified,false);
  }
});
test("staging helper refuses duplicate evidence and missing source/build inputs",{
  skip:!(process.platform==="win32"&&existsSync(stage))
},()=>{
  const p=run(stageScript,stage);
  const receipt=join(stage,"vectoripc-matched-release-sidecar.json");
  if(existsSync(receipt)){
    assert.notEqual(p.status,0);
    assert.match(p.stderr,/refuse overwrite of existing release-sidecar staging attestation/);
  }else {
    assert.notEqual(p.status,0);
    assert.match(p.stderr,/required ordinary stage-only executable absent/);
  }
});
