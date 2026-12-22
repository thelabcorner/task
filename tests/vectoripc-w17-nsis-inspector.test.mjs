import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync} from "node:fs";
import {dirname,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const script=join(root,"scripts/inspect-vectoripc-w17-nsis-stage.mjs");
const stage=process.env.TASK_VIPC_B4_STAGE||"W:\\Dev\\task-vipc-014-KVmOJX";
// Stage K uses the host-default MSVC release target. Testing a nonexistent
// explicit-target directory silently skipped the real NSIS artifact and
// asserted the wrong diagnostic, hiding packaging regressions.
const packagePath=join(stage,"src-tauri/target/release/bundle/nsis/Task_0.1.0_x64-setup.exe");
function run(args) {
  return spawnSync(process.execPath,[script,...args],{
    cwd:root,encoding:"utf8",timeout:120000,windowsHide:true,
    maxBuffer:4*1024*1024});
}
test("W17 candidate inspector rejects the canonical shipping checkout",()=>{
  const r=run(["--stage",root]);
  assert.notEqual(r.status,0);
  assert.match(r.stderr,/cannot inspect experimental NSIS against shipping Task checkout/);
});
test("W17 candidate inspector does not support arbitrary --sidecar override",()=>{
  const r=run(["--stage",stage,"--sidecar","C:\\Windows\\explorer.exe"]);
  assert.notEqual(r.status,0);
  assert.match(r.stderr,/unknown, duplicated, or missing W17 NSIS inspector argument: --sidecar/);
});
test("W17 candidate inspector fails closed without a real NSIS archive, and stays non-certifying otherwise",{
  skip:!(process.platform==="win32"&&existsSync(stage))
},()=>{
  const r=run(["--stage",stage,"--installer",
    existsSync(packagePath)?packagePath:"W:\\Dev\\__no-w17-nsis-package__.exe"]);
  if(existsSync(packagePath)){
    assert.equal(r.status,0,r.stderr);
    const o=JSON.parse(r.stdout);
    assert.equal(o.releaseCertified,false);
    assert.equal(o.installed,false);
    assert.equal(o.comparisons.mcp.verificationMode,"exact");
    assert.equal(o.comparisons.bridge.verificationMode,"exact");
    assert.equal(o.allowedExecutableInventory.passed,true);
  }else{
    assert.notEqual(r.status,0);
    assert.match(r.stderr,/isolated W17 NSIS package not produced/);
  }
});
