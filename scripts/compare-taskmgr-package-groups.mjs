#!/usr/bin/env node
/**
 * Compare *observed* Windows process package-family identity against the
 * native Task Manager UIA presentation clusters. Never infer that equal
 * package identity is a supported Task Manager app-group rule.
 *
 * Requires native-before -> native Taskmgr UIA -> native-after, strict
 * PID+FILETIME stability, Windows package identity availability, and
 * session-qualified anchor provenance.
 */
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { qualifyTaskPackageCensus } from "./validate-task-package-census.mjs";
import { qualifyTaskmgrHierarchy } from "./validate-taskmgr-process-hierarchy.mjs";
import { measureCoassignment } from "./compare-taskmgr-native-app-groups.mjs";

const key=(pid,birth)=>JSON.stringify([pid,birth]);
const pair=n=>n>1?n*(n-1)/2:0;
export function measurePackagePresentation(rows){
  const measured=measureCoassignment(rows.map(r=>({
    pid:r.pid,birth:r.birth,nativeGroup:r.packageGroup,uiGroup:r.uiGroup
  })));
  const packageGroups=new Map();
  for(const row of rows){
    const group=packageGroups.get(row.packageGroup)??{
      packageGroup:row.packageGroup,processCount:0,uiGroups:new Map(),
      visibleOwners:new Set()
    };
    group.processCount++;
    group.uiGroups.set(row.uiGroup,(group.uiGroups.get(row.uiGroup)??0)+1);
    group.visibleOwners.add(row.anchor);
    packageGroups.set(row.packageGroup,group);
  }
  const distribution=[...packageGroups.values()].map(g=>({
    packageGroup:g.packageGroup,processCount:g.processCount,
    uiPresentationGroupCount:g.uiGroups.size,
    distinctVerifiedVisibleOwners:g.visibleOwners.size,
    packagePairsSplitInUi:pair(g.processCount)-
      [...g.uiGroups.values()].reduce((sum,n)=>sum+pair(n),0),
    uiGroupSizes:[...g.uiGroups.values()].sort((a,b)=>b-a)
  })).sort((a,b)=>b.packagePairsSplitInUi-a.packagePairsSplitInUi||
    b.processCount-a.processCount||a.packageGroup.localeCompare(b.packageGroup));
  return {measured,distribution};
}
export function compareTaskmgrPackageGroups({before,uia,after}) {
  const errors=[];
  for(const [name,doc] of [["before",before],["after",after]]) {
    const v=qualifyTaskPackageCensus(doc);
    if(!v.passed)errors.push(name+" package evidence: "+v.errors.join("; "));
  }
  const uv=qualifyTaskmgrHierarchy(uia);
  if(!uv.passed)errors.push("Taskmgr UIA evidence: "+uv.errors.join("; "));
  if(!(before.observedUnixMs<=uia.observedUnixMs &&
       uia.observedUnixMs<=after.observedUnixMs &&
       after.observedUnixMs-before.observedUnixMs<=120000))
    errors.push("Evidence not temporally ordered or older than 120 seconds");
  if(errors.length)return {passed:false,errors};
  const packageAfter=new Map(after.candidateProcessPackageEvidence.map(r=>
    [key(r.pid,r.creationTicks),r]));
  const memberBefore=new Map(before.candidateMembers.map(r=>
    [key(r.pid,r.creationTicks),r]));
  const memberAfter=new Map(after.candidateMembers.map(r=>
    [key(r.pid,r.creationTicks),r]));
  const stableUi=new Map(uia.stableWin32Processes.map(r=>[r.pid,r.creationTicks]));
  const uiRows=new Map(uia.hierarchyRows.map(r=>[r.pid,r]));
  const anchorsBefore=new Map(before.anchors.map(r=>[key(r.pid,r.creationTicks),r]));
  const anchorsAfter=new Map(after.anchors.map(r=>[key(r.pid,r.creationTicks),r]));
  const excluded={unpackaged:0,unavailable:0,notStableInNative:0,
    packageChanged:0,notStableInUia:0,unknownUiParent:0,
    missingUiRow:0,changedVerifiedWindowOwner:0};
  const rows=[];
  for(const item of before.candidateProcessPackageEvidence){
    if(item.status==="unpackaged"){excluded.unpackaged++;continue;}
    if(item.status==="unavailable"){excluded.unavailable++;continue;}
    const own=key(item.pid,item.creationTicks);
    const post=packageAfter.get(own);
    const oldMember=memberBefore.get(own);
    const newMember=memberAfter.get(own);
    if(!post||!oldMember||!newMember){excluded.notStableInNative++;continue;}
    if(post.status!=="packaged" || post.packageFamily!==item.packageFamily ||
       post.packageFullName!==item.packageFullName) {
      excluded.packageChanged++;continue;
    }
    if(stableUi.get(item.pid)!==item.creationTicks){
      excluded.notStableInUia++;continue;
    }
    const oldAnchor=key(oldMember.anchorPid,oldMember.anchorCreationTicks);
    const newAnchor=key(newMember.anchorPid,newMember.anchorCreationTicks);
    const visible=anchorsBefore.get(oldAnchor);
    const endVisible=anchorsAfter.get(oldAnchor);
    if(oldAnchor!==newAnchor||!visible||!endVisible||
       endVisible.sessionId!==visible.sessionId){
      excluded.changedVerifiedWindowOwner++;continue;
    }
    const ui=uiRows.get(item.pid);
    if(!ui){excluded.missingUiRow++;continue;}
    if(ui.parentLookupStatus!=="observed"||
       (ui.treeAncestorCount>0&&!ui.nearestTreeParentAutomationId)){
      excluded.unknownUiParent++;continue;
    }
    const uiGroup=ui.treeAncestorCount>0?
      "tree:"+ui.nearestTreeParentAutomationId:
      "standalone:"+own;
    rows.push({
      pid:item.pid,birth:item.creationTicks,
      packageGroup:JSON.stringify([item.packageFamily,visible.sessionId]),
      uiGroup,anchor:oldAnchor
    });
  }
  const {measured,distribution}=measurePackagePresentation(rows);
  return {passed:true,errors:[],summary:{
    beforeCandidates:before.candidateAssociatedProcessCount,
    afterCandidates:after.candidateAssociatedProcessCount,
    beforeVerifiedPackaged:before.packagedCandidateCount,
    comparedStablePackaged:rows.length,
    packageGroups:distribution,
    ...measured,
    excluded,
    completeUiHierarchy:uv.summary.completeHierarchy,
    interpretation:"Only identity-stable Windows-packaged process candidates. A package family is not proof of a Microsoft Task Manager Processes-page group. Unpackaged/unavailable processes excluded."
  }};
}
async function main(){
  if(process.argv.length!==5)throw Error(
    "Usage: node compare-taskmgr-package-groups.mjs native-before.json uia.json native-after.json");
  const [before,uia,after]=await Promise.all(process.argv.slice(2).map(async path=>
    JSON.parse(await readFile(path,"utf8"))));
  const result=compareTaskmgrPackageGroups({before,uia,after});
  process.stdout.write(JSON.stringify(result,null,2)+"\n");
  if(!result.passed)process.exitCode=1;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(e=>{console.error(e.message);process.exitCode=1;});
