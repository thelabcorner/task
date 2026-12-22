#!/usr/bin/env node
/** Strict independent qualification of Windows Task Manager UIA hierarchy
 * observations. Nested UIA TreeItem != NT parent PID and != Task Manager
 * Apps/Background process group without corroborating evidence.
 */
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {qualifyTaskmgrUia} from "./validate-taskmgr-process-uia.mjs";

const goodPid=id=>Number.isSafeInteger(id)&&id>4&&id<=0xffffffff;
const int=n=>Number.isSafeInteger(n)&&n>=0;
export function qualifyTaskmgrHierarchy(doc,{requireComplete=false}={}){
  const base=qualifyTaskmgrUia(doc);
  const errors=[...base.errors];
  const bad=message=>errors.push(message);
  if(!doc || doc.hierarchyRequested!==true || !Array.isArray(doc.hierarchyRows)){
    return {passed:false,errors:[...errors,"Missing explicit full hierarchy observation"]};
  }
  if(!int(doc.otherTreeItems)||doc.otherTreeItems>doc.rawUiTreeItems)
    bad("Invalid count of non-process UIA TreeItems");
  if(doc.hierarchyRows.length!==doc.processRowsWithPid)
    bad("Hierarchy coverage does not match observed process rows");
  if(doc.otherTreeItems+doc.hierarchyRows.length>doc.rawUiTreeItems)
    bad("Hierarchy plus other UIA nodes exceeds enumerated tree");
  const expected=new Set(doc.processRows.map(r=>r.pid));
  const seen=new Set();
  let nested=0,immediateTree=0,withPidAncestor=0,unclassified=0,unknown=0;
  const labelCounts=new Map();
  const categories=new Map();
  for(const row of doc.hierarchyRows){
    if(!row||!goodPid(row.pid)||!expected.has(row.pid)||seen.has(row.pid)){
      bad("Missing, repeated or invented hierarchy PID");
      continue;
    }
    seen.add(row.pid);
    if(!int(row.treeAncestorCount)||row.treeAncestorCount>12||
        !Array.isArray(row.ancestorCandidatePids))
      {bad("Invalid bounded ancestry");continue;}
    if(row.ancestorCandidatePids.length>row.treeAncestorCount)
      bad("More PID ancestors than ancestor tree rows");
    if(row.ancestorCandidatePids.some(p=>!goodPid(p)||p===row.pid)||
        new Set(row.ancestorCandidatePids).size!==row.ancestorCandidatePids.length)
      bad("Self, repeated or invalid UIA parent PID");
    if(row.parentLookupStatus==="unavailable"){
      if(row.parentKind!==null || row.treeAncestorCount!==0 ||
          row.nearestTreeParentLabel!==null || row.nearestTreeParentAutomationId!==null)
        bad("Unavailable UIA parent fabricated a hierarchy relationship");
      unknown++;
    }else if(row.parentLookupStatus==="observed") {
      if(typeof row.parentKind!=="string" || !row.parentKind.startsWith("ControlType."))
        bad("Missing immediate UIA parent type");
    }else {
      bad("Missing parent observation status");
    }
    if(![null,"Apps","Background processes","Windows processes"].includes(row.categoryHint))
      bad("Unsupported/uncorroborated category hint");
    const label=row.nearestTreeParentLabel;
    const automationId=row.nearestTreeParentAutomationId;
    if(row.treeAncestorCount===0){
      if(label!==null || automationId!==null)
        bad("Top-level UIA row claims nonexistent tree parent");
      if(row.parentLookupStatus==="observed")unclassified++;
    }else{
      nested++;
      if(typeof label!=="string" || label.length>120 ||
          typeof automationId!=="string")
        bad("Nearest tree parent missing or malformed");
      else {
        labelCounts.set(label,(labelCounts.get(label)??0)+1);
      }
    }
    if(row.parentKind==="ControlType.TreeItem")immediateTree++;
    if(row.ancestorCandidatePids.length)withPidAncestor++;
    if(row.categoryHint)categories.set(row.categoryHint,(categories.get(row.categoryHint)??0)+1);
  }
  if(seen.size!==expected.size)bad("Hierarchy omitted UIA process rows");
  if(requireComplete && unknown>0)bad("Complete hierarchy required but some UIA parents are unavailable");
  return {passed:errors.length===0,errors,summary:{
    qualifiedPidRows:seen.size,
    nestedUiTreeRows:nested,immediateTreeParentRows:immediateTree,
    topLevelOrUnclassifiedRows:unclassified,
    parentUnavailableRows:unknown,
    completeHierarchy:unknown===0,
    rowsWithUiParentPid:withPidAncestor,
    categoryHints:Object.fromEntries([...categories].sort()),
    distinctNearestTreeLabels:labelCounts.size,
    largestTreeParentLabelCount:[...labelCounts.values()].sort((a,b)=>b-a)[0]??0,
    invariant:"TreeItem parenthood is UI presentation, not proof of NT parent PID or application grouping",
  }};
}
async function main(){
  if(process.argv.length!==3)throw Error("Usage: node validate-taskmgr-process-hierarchy.mjs <evidence.json>");
  const doc=JSON.parse(await readFile(process.argv[2],"utf8"));
  const result=qualifyTaskmgrHierarchy(doc);
  process.stdout.write(JSON.stringify(result,null,2)+"\n");
  if(!result.passed)process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(e=>{console.error(e.message);process.exitCode=1;});
