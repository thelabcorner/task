#!/usr/bin/env node
/**
 * Compare *candidate* Task ancestry/visible-HWND grouping to real Microsoft
 * Task Manager UIA displayed group nodes without conflating either with NT
 * parent PID or declaring consumer product parity.
 *
 * Evidence is bounded by native-before -> UIA -> native-after observations.
 * All compared PIDs must retain their exact 64-bit FILETIME in every source.
 * UIA TreeItem group IDs are opaque presentation identifiers, not PIDs.
 */
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {qualifyAppOwnership} from "./validate-task-app-ownership.mjs";
import {qualifyTaskmgrHierarchy} from "./validate-taskmgr-process-hierarchy.mjs";

const choose2=n=>n>1?n*(n-1)/2:0;
const key=(pid,birth)=>pid+":"+birth;
const mapMembers=doc=>new Map(doc.candidateMembers.map(m=>[key(m.pid,m.creationTicks),m]));
const stablePids=doc=>new Map(doc.stableWin32Processes.map(r=>[r.pid,r.creationTicks]));
export function measureCoassignment(candidates) {
  const nGroups=new Map(),uGroups=new Map(),both=new Map();
  const identities=new Set();
  for(const m of candidates){
    const id=key(m.pid,m.birth);
    if(identities.has(id))throw Error("Duplicate process identity in comparison");
    if(!Number.isSafeInteger(m.pid)||m.pid<=4 ||
       typeof m.birth!=="string" || !/^\d+$/.test(m.birth) ||
       typeof m.nativeGroup!=="string" || !m.nativeGroup ||
       typeof m.uiGroup!=="string" || !m.uiGroup)throw Error("Malformed group evidence");
    identities.add(id);
    nGroups.set(m.nativeGroup,(nGroups.get(m.nativeGroup)??0)+1);
    uGroups.set(m.uiGroup,(uGroups.get(m.uiGroup)??0)+1);
    const k=JSON.stringify([m.nativeGroup,m.uiGroup]);
    both.set(k,(both.get(k)??0)+1);
  }
  const nativePairs=[...nGroups.values()].reduce((s,n)=>s+choose2(n),0);
  const uiPairs=[...uGroups.values()].reduce((s,n)=>s+choose2(n),0);
  const matchingPairs=[...both.values()].reduce((s,n)=>s+choose2(n),0);
  return {
    comparableNativeCandidateGroups:nGroups.size,
    comparableUiPresentationGroups:uGroups.size,
    nativeSameGroupPairs:nativePairs,
    uiSameGroupPairs:uiPairs,
    matchingCoassignmentPairs:matchingPairs,
    pairCoassignmentPrecision:uiPairs?matchingPairs/uiPairs:null,
    pairCoassignmentRecall:nativePairs?matchingPairs/nativePairs:null,
  };
}
export function calculateAppGroupAgreement({before,uia,after}) {
  const failures=[];
  const b=qualifyAppOwnership(before),a=qualifyAppOwnership(after),
    u=qualifyTaskmgrHierarchy(uia);
  if(!b.passed)failures.push("Invalid native-before ownership evidence: "+b.errors.join("; "));
  if(!a.passed)failures.push("Invalid native-after ownership evidence: "+a.errors.join("; "));
  if(!u.passed)failures.push("Invalid Microsoft Task Manager UIA hierarchy: "+u.errors.join("; "));
  if(before.observedUnixMs>uia.observedUnixMs || uia.observedUnixMs>after.observedUnixMs)
    failures.push("Evidence timestamps not temporally bracketed");
  if(after.observedUnixMs-before.observedUnixMs>120000)
    failures.push("Acquisition interval exceeds 120-second bound");
  if(failures.length) return {passed:false,errors:failures};
  const as=mapMembers(after),win=stablePids(uia);
  const preAnchors=new Map(before.anchors.map(v=>[key(v.pid,v.creationTicks),v]));
  const postAnchors=new Map(after.anchors.map(v=>[key(v.pid,v.creationTicks),v]));
  const ui=new Map(uia.hierarchyRows.map(r=>[r.pid,r]));
  const candidates=[];
  const excluded={notStableInUi:0,missingOrChangedNativeMember:0,
    changedAnchor:0,unknownUiParent:0,multipleWindowIdentities:0,
    unanchoredOrMissing:0};
  for(const item of before.candidateMembers) {
    const ownPid=item.pid,birth=item.creationTicks;
    const processKey=key(ownPid,birth);
    const counterpart=as.get(processKey);
    if(!counterpart){excluded.missingOrChangedNativeMember++;continue;}
    if(win.get(ownPid)!==birth){excluded.notStableInUi++;continue;}
    const anchorKey=key(item.anchorPid,item.anchorCreationTicks);
    const afterAnchorKey=key(counterpart.anchorPid,counterpart.anchorCreationTicks);
    if(anchorKey!==afterAnchorKey || !preAnchors.has(anchorKey) || !postAnchors.has(anchorKey)) {
      excluded.changedAnchor++;continue;
    }
    if(preAnchors.get(anchorKey).hasDistinctWindowAppIds ||
       postAnchors.get(anchorKey).hasDistinctWindowAppIds) {
      excluded.multipleWindowIdentities++;continue;
    }
    const observed=ui.get(ownPid);
    if(!observed){excluded.unanchoredOrMissing++;continue;}
    if(observed.parentLookupStatus!=="observed"){
      excluded.unknownUiParent++;continue;
    }
    if(observed.treeAncestorCount>0 && !observed.nearestTreeParentAutomationId){
      excluded.unknownUiParent++;continue;
    }
    const uiGroup=observed.treeAncestorCount>0
      ?"uia:"+observed.nearestTreeParentAutomationId
      :"standalone:"+processKey;
    candidates.push({pid:ownPid,birth,nativeGroup:anchorKey,uiGroup});
  }
  const counts=measureCoassignment(candidates);
  // Attribute disagreement to specific stable, birth-pinned owner families
  // without implying which renderer or grouping policy is "correct".
  const nativeSegments=new Map(),uiSegments=new Map();
  for(const item of candidates) {
    if(!nativeSegments.has(item.nativeGroup))nativeSegments.set(item.nativeGroup,new Map());
    if(!uiSegments.has(item.uiGroup))uiSegments.set(item.uiGroup,new Map());
    const uiParts=nativeSegments.get(item.nativeGroup);
    uiParts.set(item.uiGroup,(uiParts.get(item.uiGroup)??0)+1);
    const nativeParts=uiSegments.get(item.uiGroup);
    nativeParts.set(item.nativeGroup,(nativeParts.get(item.nativeGroup)??0)+1);
  }
  const splitNativeGroups=[...nativeSegments].map(([owner,parts])=>{
    const sizes=[...parts.values()].sort((a,b)=>b-a);
    const missingPairs=choose2(sizes.reduce((a,b)=>a+b,0))-
      sizes.reduce((sum,n)=>sum+choose2(n),0);
    return {anchorProcessName:preAnchors.get(owner)?.processName??null,
      anchorPid:Number(owner.slice(0,owner.indexOf(":"))),
      eligibleProcesses:sizes.reduce((a,b)=>a+b,0),
      displayedUiGroupCount:sizes.length,
      displaySplitMemberCounts:sizes,
      nativePairsSeparatedInUi:missingPairs};
  }).filter(x=>x.nativePairsSeparatedInUi>0)
    .sort((a,b)=>b.nativePairsSeparatedInUi-a.nativePairsSeparatedInUi)
    .slice(0,12);
  const joinedUiGroups=[...uiSegments].map(([uiId,parts])=>{
    const sizes=[...parts.values()].sort((a,b)=>b-a);
    return {uiGroupId:uiId,eligibleProcesses:sizes.reduce((a,b)=>a+b,0),
      nativeCandidateGroupCount:sizes.length,
      uiPairsAcrossDifferentNativeOwners:choose2(sizes.reduce((a,b)=>a+b,0))-
        sizes.reduce((sum,n)=>sum+choose2(n),0)};
  }).filter(x=>x.uiPairsAcrossDifferentNativeOwners>0)
    .sort((a,b)=>b.uiPairsAcrossDifferentNativeOwners-a.uiPairsAcrossDifferentNativeOwners)
    .slice(0,12);
  // The following precision/recall characterize two *heuristic partitions*,
  // not universal Task Manager parity or precision of real app identities.
  return {passed:true,errors:[],summary:{
    beforeProcessCandidates:before.candidateMembers.length,
    afterProcessCandidates:after.candidateMembers.length,
    uiaProcessRows:uia.processRowsWithPid,
    comparableStableProcessPids:candidates.length,
    ...counts,
    largestNativeGroupsSplitByUi:splitNativeGroups,
    largestUiGroupsSpanningNativeOwners:joinedUiGroups,
    parentMissingUiRows:u.summary.parentUnavailableRows,
    completeUiHierarchy:u.summary.completeHierarchy,
    excluded,
    interpretation:"Observed candidate coassignment agreement only; differing Windows Task Manager group semantics, transient process state, or HWND/AUMID identities can cause differences. Not a certified Apps/Background/Windows-process parity score."
  }};
}
async function main(){
  if(process.argv.length!==5)throw Error("Usage: node compare-taskmgr-native-app-groups.mjs native-before.json uia.json native-after.json");
  const [before,uia,after]=await Promise.all(process.argv.slice(2).map(async p=>
    JSON.parse(await readFile(p,"utf8"))));
  const r=calculateAppGroupAgreement({before,uia,after});
  process.stdout.write(JSON.stringify(r,null,2)+"\n");
  if(!r.passed)process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(e=>{console.error(e.message);process.exitCode=1;});
