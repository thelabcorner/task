// Read-only/fail-closed candidate provenance preflight regressions.
// No Cargo build, no fixture launch, no release or vendor edits.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, mkdirSync, existsSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {resolve, join} from "node:path";
import {spawnSync} from "node:child_process";

const root=resolve(import.meta.dirname,"..");
const tool=join(root,"scripts","prepare-vectoripc-candidate-parity.mjs");
function run(stage,output) {
  return spawnSync(process.execPath,[tool,"--stage",stage,"--out",output],
    {cwd:root,encoding:"utf8",timeout:10000,windowsHide:true});
}
function withSandbox(callback) {
  const dir=mkdtempSync(join(tmpdir(),"task-vipc-stage-contract-"));
  try { return callback(dir); } finally { rmSync(dir,{recursive:true,force:true}); }
}
test("missing candidate stage refuses to materialize parity contract",()=>{
  withSandbox(dir=>{
    const output=join(dir,"out.json");
    const result=run(join(dir,"absent"),output);
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/existing isolated source snapshot/);
    assert.equal(existsSync(output),false);
  });
});
test("production Task checkout can never be supplied as candidate stage",()=>{
  withSandbox(dir=>{
    const output=join(dir,"out.json");
    const result=run(root,output);
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/shipping Task source cannot be candidate/);
    assert.equal(existsSync(output),false);
  });
});
test("unverified candidate manifest refuses to materialize parity contract",()=>{
  withSandbox(dir=>{
    const stage=join(dir,"candidate");
    mkdirSync(stage);
    writeFileSync(join(stage,"candidate-stage.json"),JSON.stringify({
      schema:"task-vectoripc-isolated-stage/1",stage,upstreamCommit:"untrusted",
      version:"0.1.4",shippingVersion:"0.1.3",shippingModified:false,blobs:[]
    }));
    const output=join(dir,"out.json");
    const result=run(stage,output);
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/stage source identity\/version mismatch/);
    assert.equal(existsSync(output),false);
  });
});
