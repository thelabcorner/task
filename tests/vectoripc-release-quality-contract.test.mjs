import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const stage=process.env.TASK_VIPC_TEST_STAGE;
const enabled=process.platform==="win32" && !!stage && existsSync(stage);
test("W17 release-quality generator never presents missing or debug binaries as production",{
  skip:!enabled
},()=>{
  const tmp=mkdtempSync(join(tmpdir(),"task-vipc-release-count-"));
  try {
    const out=join(tmp,"release-contract.json");
    const fixture=join(stage,"src-tauri/target/release/task-vectoripc-fixture.exe");
    const mcp=join(stage,"agent-mcp/target/release/task-mcp.exe");
    const result=spawnSync(process.execPath,[
      join(root,"scripts/prepare-vectoripc-w17-release-quality-parity.mjs"),
      "--stage",stage,"--out",out
    ],{cwd:root,encoding:"utf8",windowsHide:true,timeout:120000});
    if(!existsSync(fixture)||!existsSync(mcp)){
      assert.notEqual(result.status,0,"release contract generated without both binaries");
      assert.equal(existsSync(out),false,"no output artifact may be written on failure");
      assert.match(result.stderr,/missing RELEASE binary/);
    } else {
      assert.equal(result.status,0,result.stderr);
      const c=JSON.parse(readFileSync(out,"utf8"));
      assert.equal(c.candidateProvenance.releaseBuildIndependentlyAttested,false);
      assert.equal(c.performancePlan.targetSamplesPerModePerWorkload,1000);
      assert.equal(c.performancePlan.minimumRepetitions,5);
      for(const op of c.workloads){
        assert.equal(op.count,100);
        assert.equal(op.params.benchExpectedDigests.length,100);
        assert.equal(new Set(op.params.benchExpectedDigests).size,1);
      }
      assert.equal(c.candidateProvenance.sourceCommit,
        "2589c9c7ffddbdcc2206b50d48a37abc0a2257d3");
    }
  }finally{rmSync(tmp,{recursive:true,force:true});}
});
