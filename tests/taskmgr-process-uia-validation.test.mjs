import {test} from "node:test";
import assert from "node:assert/strict";
import {qualifyTaskmgrUia} from "../scripts/validate-taskmgr-process-uia.mjs";
const b=s=>({pid:s,creationTicks:String(134379700000000000n+BigInt(s))});
test("concurrent user navigation means no ownership of the desktop state",()=>{
  const v=fixture();v.concurrentUserNavigationDetected=true;
  assert.equal(passes(v),false);
});
const fixture=()=>({
  type:"microsoftTaskManagerProcessUiaAudit",observedUnixMs:1793500000000,
  taskManagerPid:10944,taskManagerCreationTicks:"134379700000010944",
  initialMinimized:true,originalTab:"Performance",inspectedProcesses:true,
  originalTabRestored:true,minimizationRestored:true,
  concurrentUserNavigationDetected:false,
  rawUiTreeItems:7,processRowsWithPid:3,unparseableProcessRows:1,
  uniqueCandidateProcessPids:3,stableWin32RosterSize:3,
  matchedStableRowCount:2,
  uiPidSource:"Undocumented Taskmgr TreeItem AutomationId suffix; candidate only",
  processRows:[
    {pid:100,offscreen:false},{pid:101,offscreen:true},{pid:105,offscreen:true}
  ],
  stableWin32Processes:[b(100),b(101),b(102)],
  missingEligibleStablePids:[102],uiOnlyCandidatePids:[105],
  limitation:"PID-only, sequential, incomplete UIA grouping",durationMs:6120,
});
const passes=v=>qualifyTaskmgrUia(v).passed;
test("exact stable PID intersection is verified with churn, not faked into equality",()=>{
  const v=fixture();const r=qualifyTaskmgrUia(v);
  assert.equal(r.passed,true);
  assert.equal(r.summary.matchedStablePids,2);
  assert.equal(r.summary.coverageOfEligibleStable,2/3);
});
test("a minimized-window observation with no actual Processes inspection cannot pass",()=>{
  const v=fixture();v.inspectedProcesses=false;assert.equal(passes(v),false);
});
test("failure to restore the original Task Manager tab fails qualification",()=>{
  const v=fixture();v.originalTabRestored=false;assert.equal(passes(v),false);
  v.originalTabRestored=true;v.minimizationRestored=false;assert.equal(passes(v),false);
});
test("missing original birth token or imprecise numeric FILETIME is rejected",()=>{
  const v=fixture();v.taskManagerCreationTicks=134379700000010944;assert.equal(passes(v),false);
  v.taskManagerCreationTicks="134379700000010944";v.stableWin32Processes[0].creationTicks="garbage";
  assert.equal(passes(v),false);
});
test("duplicate UIA rows are not allowed to inflate the stable match count",()=>{
  const v=fixture();v.processRows[1].pid=100;assert.equal(passes(v),false);
});
test("wrong claimed intersection size fails even when roster sizes look plausible",()=>{
  const v=fixture();v.matchedStableRowCount=3;assert.equal(passes(v),false);
});
test("inconsistent missing and UIA-only PID sets fail closed",()=>{
  const v=fixture();v.missingEligibleStablePids=[];assert.equal(passes(v),false);
  v.missingEligibleStablePids=[102];v.uiOnlyCandidatePids=[106];assert.equal(passes(v),false);
});
test("UIA row count cannot exceed observed TreeItem count",()=>{
  const v=fixture();v.rawUiTreeItems=3;assert.equal(passes(v),false);
});
test("loss of documented uncertainty provenance fails",()=>{
  const v=fixture();v.uiPidSource="This is official PID mapping";assert.equal(passes(v),false);
});
test("live row with PID 0, system PID 4 or nonsensical offscreen state cannot qualify",()=>{
  const v=fixture();v.processRows[0].pid=4;assert.equal(passes(v),false);
  v.processRows[0].pid=100;v.processRows[0].offscreen="false";assert.equal(passes(v),false);
});
test("stable roster must be unique, creation identity checked, and totals reconciled",()=>{
  const v=fixture();v.stableWin32Processes[1].pid=100;assert.equal(passes(v),false);
  v.stableWin32Processes[1].pid=101;v.stableWin32RosterSize=9;assert.equal(passes(v),false);
});
