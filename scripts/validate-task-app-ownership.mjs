#!/usr/bin/env node
/** Independent, strict validator of Task's opt-in native app/window ownership evidence.
 * Candidate ancestry is NOT Windows Task Manager-certified application grouping.
 */
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
const nonnegative = v => Number.isSafeInteger(v) && v>=0;
const pid = v => Number.isSafeInteger(v) && v>4 && v<=0xffffffff;
const birth = v => typeof v==="string" && /^[1-9][0-9]{0,19}$/.test(v) &&
  BigInt(v)<=18446744073709551615n;
const duration = v => typeof v==="number" && Number.isFinite(v) && v>=0;
const identityKey = r => r.pid+":"+r.creationTicks;

export function qualifyAppOwnership(doc,{requireMembers=true}={}) {
  const errors=[];
  const fail = s => {errors.push(s);};
  if(!doc || typeof doc!=="object" || Array.isArray(doc))
    return {passed:false,errors:["Invalid JSON object"]};
  if(doc.type!=="desktopApplicationOwnership" || doc.completeWindowEnumeration!==true)
    fail("Incomplete desktop observation");
  for(const field of ["windowsExamined","unverifiedDwmWindows","visibleTopLevelWindows",
    "initialVisibleTopLevelWindows","unstableWindowCount",
    "uniqueWindowOwnerPids","identityVerifiedAnchorCount","unverifiedWindowOwnerPidCount",
    "nativeRosterProcessCount","candidateAssociatedProcessCount","packageIdentifiedAnchorCount",
    "appUserModelIdentifiedAnchorCount","windowsWithExplicitAppModelId",
    "windowsWithoutExplicitAppModelId","windowPropertyStoreFailures",
    "verifiedOwnersWithExplicitWindowId","verifiedOwnersWithDistinctWindowIds"])
    if(!nonnegative(doc[field])) fail("Invalid "+field);
  for(const field of ["firstNativeScanMs","secondNativeScanMs","windowEnumerationMs","totalDiagnosticMs"])
    if(!duration(doc[field])) fail("Invalid "+field);
  if(!nonnegative(doc.observedUnixMs) || !doc.observedUnixMs) fail("Missing capture time");
  if(doc.windowsExamined<doc.visibleTopLevelWindows) fail("Window count exceeds enumeration");
  if(doc.initialVisibleTopLevelWindows!==doc.visibleTopLevelWindows+doc.unstableWindowCount)
    fail("HWND revalidation does not reconcile");
  if(doc.initialVisibleTopLevelWindows>doc.windowsExamined)
    fail("Initial qualifying windows exceed enumerated HWNDs");
  if(doc.visibleTopLevelWindows<doc.uniqueWindowOwnerPids) fail("Window owner count exceeds windows");
  if(typeof doc.windowAppModelQueryAvailable!=="boolean") fail("Missing window property-store status");
  if(typeof doc.windowAppModelQuerySkipped!=="boolean") fail("Missing window-query selection flag");
  if(doc.windowAppModelQuerySkipped && doc.windowAppModelQueryAvailable)
    fail("Deliberately skipped window query cannot have completed");
  if(doc.windowsWithExplicitAppModelId>doc.visibleTopLevelWindows)
    fail("Explicit window IDs exceed qualifying windows");
  if(doc.windowsWithExplicitAppModelId+doc.windowsWithoutExplicitAppModelId+
      doc.windowPropertyStoreFailures!==doc.visibleTopLevelWindows)
    fail("Window property-store outcome counts do not reconcile");
  if(!doc.windowAppModelQueryAvailable && doc.windowsWithExplicitAppModelId!==0)
    fail("Window IDs claimed without a usable property-store query");
  if(!doc.windowAppModelQueryAvailable && doc.windowsWithoutExplicitAppModelId!==0)
    fail("Absent ID cannot be proven without available property-store API");
  if(doc.unverifiedDwmWindows>doc.windowsExamined) fail("Invalid DWM failure count");
  if(doc.identityVerifiedAnchorCount+doc.unverifiedWindowOwnerPidCount!==doc.uniqueWindowOwnerPids)
    fail("Unaccounted window owners");
  if(doc.candidateAssociatedProcessCount>doc.nativeRosterProcessCount)
    fail("More candidates than native processes");
  if(doc.totalDiagnosticMs+0.001 <
      doc.firstNativeScanMs+doc.secondNativeScanMs+doc.windowEnumerationMs)
    fail("Duration shorter than acquisition phases");
  const anchors=Array.isArray(doc.anchors)?doc.anchors:[];
  if(!Array.isArray(doc.anchors)) fail("Missing anchor array");
  if(anchors.length!==doc.identityVerifiedAnchorCount) fail("Anchor count mismatch");
  const byPid=new Map();
  let prev=0,windowCount=0,packages=0,appIds=0;
  let windowIdCount=0,ownersWithIds=0,ownersWithConflicts=0;
  for(const anchor of anchors){
    if(!anchor || !pid(anchor.pid) || !birth(anchor.creationTicks)){
      fail("Malformed anchor identity"); continue;
    }
    if(anchor.pid<=prev || byPid.has(anchor.pid)) fail("Duplicate or unordered anchors");
    prev=anchor.pid;byPid.set(anchor.pid,anchor);
    if(!nonnegative(anchor.observedTopLevelWindowCount) || !anchor.observedTopLevelWindowCount)
      fail("Anchor has no visible windows");
    else windowCount+=anchor.observedTopLevelWindowCount;
    if(!nonnegative(anchor.nearestVisibleOwnerCandidateProcessCount) ||
        !anchor.nearestVisibleOwnerCandidateProcessCount) fail("Anchor missing itself");
    if(!nonnegative(anchor.sessionId)) fail("Invalid session ID");
    for(const field of ["packageFamily","applicationUserModelId"])
      if(anchor[field]!==null &&
          (typeof anchor[field]!=="string" || anchor[field].length===0 || anchor[field].length>512))
        fail("Invalid "+field);
    if(anchor.packageFamily!=null)packages++;
    if(anchor.applicationUserModelId!=null)appIds++;
    const ids=anchor.windowExplicitAppUserModelIds;
    const groups=anchor.windowExplicitAppModelGroups;
    if(!Array.isArray(ids) || !Array.isArray(groups)){
      fail("Missing window AppUserModelID partition");continue;
    }
    if(ids.length!==groups.length) fail("Window AppUserModelID partition mismatch");
    if(anchor.hasDistinctWindowAppIds!==(ids.length>1)) fail("Window ID conflict flag mismatch");
    if(ids.length) ownersWithIds++;
    if(ids.length>1) ownersWithConflicts++;
    const seenWindowIds=new Set();
    let localWindowCount=0;
    for(let i=0;i<groups.length;i++){
      const group=groups[i],id=ids[i];
      if(typeof id!=="string" || !id || id.length>512 || seenWindowIds.has(id)
          || !group || group.id!==id || !nonnegative(group.windowCount) || !group.windowCount){
        fail("Invalid or duplicated explicit window identity group");
        continue;
      }
      seenWindowIds.add(id);
      if(i>0 && ids[i-1]>=id) fail("Unsorted explicit window identity groups");
      localWindowCount+=group.windowCount;
    }
    if(localWindowCount>anchor.observedTopLevelWindowCount)
      fail("Explicit IDs exceed this application's window count");
    windowIdCount+=localWindowCount;
  }
  if(windowCount>doc.visibleTopLevelWindows) fail("Verified owners exceed window count");
  if(doc.unverifiedWindowOwnerPidCount===0 && windowCount!==doc.visibleTopLevelWindows)
    fail("Window counts fail reconciliation");
  if(packages!==doc.packageIdentifiedAnchorCount || appIds!==doc.appUserModelIdentifiedAnchorCount)
    fail("App identity coverage mismatch");
  if(ownersWithIds!==doc.verifiedOwnersWithExplicitWindowId ||
      ownersWithConflicts!==doc.verifiedOwnersWithDistinctWindowIds)
    fail("Window identity owner counts mismatch");
  if(windowIdCount>doc.windowsWithExplicitAppModelId ||
      (doc.unverifiedWindowOwnerPidCount===0 && windowIdCount!==doc.windowsWithExplicitAppModelId))
    fail("Window identity population does not reconcile");
  // Reconstruct the independently serialized ID->PID mapping from each
  // anchor. An AppUserModelID may span owners; an owner may span IDs. The
  // mapping is for HWND properties only, NEVER duplicate process CPU/memory.
  const expectedGroups=new Map();
  for(const anchor of anchors){
    if(!Array.isArray(anchor.windowExplicitAppModelGroups))continue;
    for(const group of anchor.windowExplicitAppModelGroups){
      if(typeof group?.id==="string")
        expectedGroups.set(JSON.stringify([group.id,anchor.sessionId,anchor.pid]),{
          birth:anchor.creationTicks,count:group.windowCount,
        });
    }
  }
  if(!Array.isArray(doc.explicitWindowIdentityGroups)) fail("Missing cross-owner window ID groups");
  const grouped=Array.isArray(doc.explicitWindowIdentityGroups)?doc.explicitWindowIdentityGroups:[];
  const covered=new Set();
  let previousId=null,previousSession=0,allGroupedWindows=0;
  for(const group of grouped){
    if(!group || typeof group.id!=="string" || !group.id || group.id.length>512 ||
        !nonnegative(group.sessionId) ||
        (previousId!==null && (previousId>group.id ||
          previousId===group.id && previousSession>=group.sessionId)) ||
        !Array.isArray(group.owners))
      {fail("Invalid or unsorted cross-owner window ID group");continue;}
    previousId=group.id;
    previousSession=group.sessionId;
    let previousOwnerPid=0,groupWindowCount=0;
    if(!group.owners.length)fail("Window identity group lacks owners");
    for(const owner of group.owners){
      if(!owner || !pid(owner.pid) || !birth(owner.creationTicks) ||
          !nonnegative(owner.windowCount) || !owner.windowCount ||
          owner.pid<=previousOwnerPid){
        fail("Invalid or unsorted window ID owner");continue;
      }
      previousOwnerPid=owner.pid;
      const key=JSON.stringify([group.id,group.sessionId,owner.pid]);
      const expected=expectedGroups.get(key);
      if(covered.has(key))fail("Window ID owner contribution repeated");
      covered.add(key);
      if(!expected || expected.birth!==owner.creationTicks ||
          expected.count!==owner.windowCount)
        fail("Window ID owner identity/count mismatch");
      groupWindowCount+=owner.windowCount;
    }
    if(group.windowCount!==groupWindowCount)fail("Window ID group size mismatch");
    allGroupedWindows+=groupWindowCount;
  }
  if(covered.size!==expectedGroups.size || allGroupedWindows!==windowIdCount)
    fail("Cross-owner window ID groups do not reconcile");
  if(typeof doc.membersIncluded!=="boolean") fail("Missing membership mode flag");
  if(requireMembers && doc.membersIncluded!==true) fail("Full membership required");
  if(doc.membersIncluded!==Array.isArray(doc.candidateMembers))
    fail("Membership export flag mismatch");
  if(Array.isArray(doc.candidateMembers)){
    const members=doc.candidateMembers;
    if(members.length!==doc.candidateAssociatedProcessCount)fail("Membership count mismatch");
    let lastAnchor=0,lastPid=0;
    const seen=new Set(),byAnchor=new Map();
    for(const m of members) {
      if(!m || !pid(m.pid) || !birth(m.creationTicks) ||
        !nonnegative(m.parentPid) || !pid(m.anchorPid) || !birth(m.anchorCreationTicks)){
        fail("Malformed member identity");continue;
      }
      if(m.anchorPid<lastAnchor || m.anchorPid===lastAnchor && m.pid<=lastPid)
        fail("Members out of order");
      lastAnchor=m.anchorPid;lastPid=m.pid;
      const anchor=byPid.get(m.anchorPid);
      if(!anchor || anchor.creationTicks!==m.anchorCreationTicks)
        fail("Orphan or recycled anchor reference");
      const key=identityKey(m);
      if(seen.has(key))fail("Duplicate process assignment");
      seen.add(key);
      byAnchor.set(m.anchorPid,(byAnchor.get(m.anchorPid)??0)+1);
    }
    for(const anchor of anchors){
      if((byAnchor.get(anchor.pid)??0)!==anchor.nearestVisibleOwnerCandidateProcessCount)
        fail("Per-anchor member count mismatch");
      if(!seen.has(identityKey(anchor)))fail("Anchor missing its own membership");
    }
  }
  return {passed:errors.length===0,errors,summary:{
    anchors:anchors.length,candidates:doc.candidateAssociatedProcessCount,
    windows:doc.visibleTopLevelWindows,packageAnchors:packages,
    appModelAnchors:appIds,windowExplicitIds:doc.windowsWithExplicitAppModelId,
    propertyStoreFailures:doc.windowPropertyStoreFailures,
    distinctWindowIdentityOwners:ownersWithConflicts,
    explicitWindowGroups:grouped.length,
    elapsedMs:doc.totalDiagnosticMs,
    membershipChecked:Array.isArray(doc.candidateMembers)
  }};
}

async function main() {
  const file=process.argv[2];
  if(!file || process.argv.length!==3) throw Error("Specify JSON filename or '-' for stdin");
  const data=file==="-"?await new Promise((resolve,reject)=>{
    const chunks=[];
    process.stdin.on("data",chunk=>chunks.push(chunk));
    process.stdin.on("end",()=>resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error",reject);
  }):await readFile(file,"utf8");
  const result=qualifyAppOwnership(JSON.parse(data));
  process.stdout.write(JSON.stringify(result,null,2)+"\n");
  if(!result.passed)process.exitCode=1;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
