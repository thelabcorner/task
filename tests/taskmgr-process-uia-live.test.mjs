import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";
import {qualifyTaskmgrUia} from "../scripts/validate-taskmgr-process-uia.mjs";

const allowed=process.platform==="win32" && process.env.TASK_TASKMGR_UIA_LIVE==="1";
const repo=resolve(fileURLToPath(new URL("..",import.meta.url)));

test("opt-in live Microsoft Task Manager UIA PID coverage and automatic desktop restoration",{
  skip:!allowed && "Requires TASK_TASKMGR_UIA_LIVE=1 on Windows with Taskmgr running",
  timeout:40000,
},()=>{
  const directory=mkdtempSync(join(tmpdir(),"taskmgr-uia-parity-"));
  try{
    const evidence=join(directory,"captured.json");
    const command=spawnSync("powershell.exe",[
      "-NoProfile","-NonInteractive","-File",
      join(repo,"scripts","audit-taskmgr-process-uia.ps1"),
      "-InspectProcesses","-TemporarilyRestore",
      "-OutputPath",evidence,
    ],{cwd:repo,encoding:"utf8",timeout:35000,maxBuffer:1024*1024});
    assert.equal(command.error,undefined,command.error?.message);
    assert.equal(command.status,0,
      "Native Task Manager acceptance failed:\n"+command.stderr+"\n"+command.stdout);
    const observation=JSON.parse(readFileSync(evidence,"utf8"));
    const result=qualifyTaskmgrUia(observation);
    assert.deepEqual(result.errors,[]);
    assert.equal(result.passed,true);
    assert.equal(observation.originalTabRestored,true);
    assert.equal(observation.minimizationRestored,true);
    assert.ok(result.summary.uiProcessRows>=50,"Microsoft Processes UIA absent");
    assert.ok(result.summary.coverageOfEligibleStable>=0.95,
      "Insufficient stable Windows-process coverage: "+result.summary.coverageOfEligibleStable);
  }finally{
    rmSync(directory,{recursive:true,force:true});
  }
});
