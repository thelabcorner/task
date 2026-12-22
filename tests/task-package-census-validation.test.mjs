import {test} from "node:test";
import assert from "node:assert/strict";
import {qualifyTaskPackageCensus} from "../scripts/validate-task-package-census.mjs";
const born=["134379767846185311","134379767846185313","134379767846185312"];
const a=(pid,birth,windows,members,packageFamily=null)=>({
  pid,creationTicks:birth,processName:"fixture.exe",sessionId:1,
  observedTopLevelWindowCount:windows,nearestVisibleOwnerCandidateProcessCount:members,
  packageFamily,applicationUserModelId:packageFamily?"Example.Package_123!App":null,
  windowExplicitAppUserModelIds:[],windowExplicitAppModelGroups:[],
  hasDistinctWindowAppIds:false
});
const member=(pid,birth,owner,ownerBirth,parentPid)=>({
  pid,creationTicks:birth,anchorPid:owner,anchorCreationTicks:ownerBirth,parentPid
});
const pkg=(pid,birth,status,packageFamily=null,packageFullName=null,
  applicationUserModelId=null)=>({
  pid,creationTicks:birth,status,
  unavailableReason:status==="unavailable"?"open_process_failed":null,
  packageFamily,packageFullName,applicationUserModelId
});
const fixture=()=>({
  type:"desktopApplicationOwnership",completeWindowEnumeration:true,
  observedUnixMs:1793503210820,windowsExamined:9,unverifiedDwmWindows:0,
  initialVisibleTopLevelWindows:2,visibleTopLevelWindows:2,unstableWindowCount:0,
  uniqueWindowOwnerPids:2,identityVerifiedAnchorCount:2,
  unverifiedWindowOwnerPidCount:0,nativeRosterProcessCount:5,
  candidateAssociatedProcessCount:3,packageIdentifiedAnchorCount:1,
  appUserModelIdentifiedAnchorCount:1,windowAppModelQueryAvailable:true,
  windowAppModelQuerySkipped:false,windowsWithExplicitAppModelId:0,
  windowsWithoutExplicitAppModelId:2,windowPropertyStoreFailures:0,
  verifiedOwnersWithExplicitWindowId:0,verifiedOwnersWithDistinctWindowIds:0,
  explicitWindowIdentityGroups:[],
  firstNativeScanMs:2,secondNativeScanMs:2,windowEnumerationMs:1,totalDiagnosticMs:9,
  membersIncluded:true,
  anchors:[a(100,born[0],1,2,"Example.Package_123"),a(200,born[2],1,1)],
  candidateMembers:[
    member(100,born[0],100,born[0],4),
    member(101,born[1],100,born[0],100),
    member(200,born[2],200,born[2],4)
  ],
  processPackageEvidenceIncluded:true,
  candidateProcessPackageEvidence:[
    pkg(100,born[0],"packaged","Example.Package_123",
      "Example.Package_1.0.0.0_x64__123","Example.Package_123!App"),
    pkg(101,born[1],"unavailable"),
    pkg(200,born[2],"unpackaged")
  ],
  packagedCandidateCount:1,unpackagedCandidateCount:1,
  unavailableCandidatePackageCount:1,
  candidatePackageQueryMs:3,
});
const valid=d=>qualifyTaskPackageCensus(d).passed;
test("complete, exact-identity Windows package census qualifies",()=>{
  const r=qualifyTaskPackageCensus(fixture());
  assert.equal(r.passed,true,r.errors.join("; "));
  assert.equal(r.summary.distinctPackageFamilies,1);
  assert.equal(r.summary.packaged,1);
  assert.equal(r.summary.unavailable,1);
});
test("missing opt-in cannot masquerade as completed package census",()=>{
  const d=fixture();d.processPackageEvidenceIncluded=false;
  assert.equal(valid(d),false);
});
test("stale PID recycle birth token fails closed",()=>{
  const d=fixture();d.candidateProcessPackageEvidence[1].creationTicks="134379767846185399";
  assert.equal(valid(d),false);
});
test("unavailable status never falsely certifies an unpackaged process",()=>{
  const d=fixture();d.candidateProcessPackageEvidence[1].packageFamily="Example.Package_123";
  assert.equal(valid(d),false);
});
test("Windows no-package identity requires both API results to agree",()=>{
  const d=fixture();d.candidateProcessPackageEvidence[2].packageFullName="Example.Package_1.0_x64__123";
  assert.equal(valid(d),false);
});
test("family/full name publisher mismatch is never accepted as OS identity",()=>{
  const d=fixture();d.candidateProcessPackageEvidence[0].packageFullName="Example.Package_1.0_x64__999";
  assert.equal(valid(d),false);
});
test("unavailable/packaged status totals must reconcile with unique PID evidence",()=>{
  const d=fixture();d.unavailableCandidatePackageCount=0;
  assert.equal(valid(d),false);
});
test("duplicates or unverified package provenance cannot inflate packaged count",()=>{
  const d=fixture();d.candidateProcessPackageEvidence[2].pid=100;
  assert.equal(valid(d),false);
});
test("known packages require both non-empty names and exact 64-bit FILETIME string",()=>{
  const d=fixture();d.candidateProcessPackageEvidence[0].packageFamily=null;
  assert.equal(valid(d),false);
  d.candidateProcessPackageEvidence[0].packageFamily="Example.Package_123";
  d.candidateProcessPackageEvidence[0].creationTicks=134379767846185311;
  assert.equal(valid(d),false);
});
test("package census enumeration must include every ancestry candidate",()=>{
  const d=fixture();d.candidateProcessPackageEvidence.pop();
  assert.equal(valid(d),false);
});
test("missing failure reason or impossible acquisition duration fails closed",()=>{
  const d=fixture();d.candidateProcessPackageEvidence[1].unavailableReason=null;
  assert.equal(valid(d),false);
  d.candidateProcessPackageEvidence[1].unavailableReason="open_process_failed";
  d.candidatePackageQueryMs=1000;
  assert.equal(valid(d),false);
});
