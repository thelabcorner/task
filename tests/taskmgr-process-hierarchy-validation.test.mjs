import {test} from "node:test";
import assert from "node:assert/strict";
import {qualifyTaskmgrHierarchy} from "../scripts/validate-taskmgr-process-hierarchy.mjs";

const birth=n=>(134379700000000000n+BigInt(n)).toString();
function fixture(){
  return {
    type:"microsoftTaskManagerProcessUiaAudit",observedUnixMs:1793500000000,
    taskManagerPid:10944,taskManagerCreationTicks:birth(10944),
    initialMinimized:true,originalTab:"Performance",
    inspectedProcesses:true,originalTabRestored:true,
    minimizationRestored:true,concurrentUserNavigationDetected:false,
    rawUiTreeItems:7,processRowsWithPid:3,unparseableProcessRows:1,otherTreeItems:1,
    uniqueCandidateProcessPids:3,stableWin32RosterSize:3,matchedStableRowCount:2,
    uiPidSource:"Undocumented Taskmgr TreeItem AutomationId suffix",
    processRows:[{pid:100,offscreen:false},{pid:101,offscreen:true},{pid:105,offscreen:true}],
    stableWin32Processes:[{pid:100,creationTicks:birth(100)},{pid:101,creationTicks:birth(101)},{pid:102,creationTicks:birth(102)}],
    missingEligibleStablePids:[102],uiOnlyCandidatePids:[105],durationMs:6120,
    hierarchyRequested:true,
    hierarchyRows:[
      {pid:100,parentLookupStatus:"observed",treeAncestorCount:0,ancestorCandidatePids:[],parentKind:"ControlType.DataGrid",categoryHint:null,nearestTreeParentLabel:null,nearestTreeParentAutomationId:null},
      {pid:101,parentLookupStatus:"observed",treeAncestorCount:1,ancestorCandidatePids:[],parentKind:"ControlType.TreeItem",categoryHint:null,nearestTreeParentLabel:"Application: Example",nearestTreeParentAutomationId:"parent1"},
      {pid:105,parentLookupStatus:"observed",treeAncestorCount:1,ancestorCandidatePids:[100],parentKind:"ControlType.TreeItem",categoryHint:"Apps",nearestTreeParentLabel:"Apps (1)",nearestTreeParentAutomationId:"parent2"},
    ]
  };
}
const passes=x=>qualifyTaskmgrHierarchy(x).passed;
test("full qualified UIA hierarchy joins every candidate process row once",()=>{
  const q=qualifyTaskmgrHierarchy(fixture());
  assert.equal(q.passed,true,JSON.stringify(q.errors));
  assert.equal(q.summary.nestedUiTreeRows,2);
  assert.equal(q.summary.rowsWithUiParentPid,1);
});
test("a conventional PID roster cannot masquerade as UIA hierarchy evidence",()=>{
  const x=fixture();delete x.hierarchyRows;assert.equal(passes(x),false);
  x.hierarchyRows=[];assert.equal(passes(x),false);
});
test("UIA hierarchy row with unseen PID or duplicate identity fails",()=>{
  const x=fixture();x.hierarchyRows[1].pid=999;assert.equal(passes(x),false);
  x.hierarchyRows[1].pid=100;assert.equal(passes(x),false);
});
test("self-ancestor and repeated native PID ancestors cannot be accepted",()=>{
  const x=fixture();x.hierarchyRows[2].ancestorCandidatePids=[105];assert.equal(passes(x),false);
  x.hierarchyRows[2].ancestorCandidatePids=[100,100];x.hierarchyRows[2].treeAncestorCount=2;assert.equal(passes(x),false);
});
test("root row cannot fabricate a UIA group and nested row needs parent evidence",()=>{
  const x=fixture();x.hierarchyRows[0].nearestTreeParentLabel="Fake";assert.equal(passes(x),false);
  x.hierarchyRows[0].nearestTreeParentLabel=null;x.hierarchyRows[1].nearestTreeParentLabel=null;assert.equal(passes(x),false);
});
test("unsupported Windows Task Manager category text must not pass",()=>{
  const x=fixture();x.hierarchyRows[1].categoryHint="Applications";assert.equal(passes(x),false);
});
test("oversized, missing or malformed ancestor evidence fails",()=>{
  const x=fixture();x.hierarchyRows[1].treeAncestorCount=13;assert.equal(passes(x),false);
  x.hierarchyRows[1].treeAncestorCount=1;x.hierarchyRows[1].parentKind="";assert.equal(passes(x),false);
});
test("non-process UIA TreeItems cannot outnumber complete native observation",()=>{
  const x=fixture();x.otherTreeItems=8;assert.equal(passes(x),false);
});
test("a missing native screenshot/desktop rollback is rejected by the upstream validator",()=>{
  const x=fixture();x.minimizationRestored=false;assert.equal(passes(x),false);
});
test("unavailable UIA parent must remain unknown, not fabricated as a top-level group",()=>{
  const x=fixture();x.hierarchyRows[0].parentLookupStatus="unavailable";
  x.hierarchyRows[0].parentKind=null;
  const result=qualifyTaskmgrHierarchy(x);
  assert.equal(result.passed,true,JSON.stringify(result.errors));
  assert.equal(result.summary.parentUnavailableRows,1);
  assert.equal(result.summary.completeHierarchy,false);
  assert.equal(qualifyTaskmgrHierarchy(x,{requireComplete:true}).passed,false);
  x.hierarchyRows[0].nearestTreeParentLabel="Fake group";
  assert.equal(passes(x),false);
});
