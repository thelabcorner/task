import {test} from "node:test";
import assert from "node:assert/strict";
import {qualifyAppOwnership} from "../scripts/validate-task-app-ownership.mjs";
const base=()=>({
  type:"desktopApplicationOwnership",completeWindowEnumeration:true,
  observedUnixMs:1793503210820,windowsExamined:9,unverifiedDwmWindows:0,
  visibleTopLevelWindows:2,initialVisibleTopLevelWindows:2,unstableWindowCount:0,
  uniqueWindowOwnerPids:2,identityVerifiedAnchorCount:2,
  unverifiedWindowOwnerPidCount:0,nativeRosterProcessCount:5,
  candidateAssociatedProcessCount:3,packageIdentifiedAnchorCount:1,
  appUserModelIdentifiedAnchorCount:1,windowAppModelQueryAvailable:true,
  windowAppModelQuerySkipped:false,
  windowsWithExplicitAppModelId:0,windowsWithoutExplicitAppModelId:2,
  windowPropertyStoreFailures:0,verifiedOwnersWithExplicitWindowId:0,
  verifiedOwnersWithDistinctWindowIds:0,explicitWindowIdentityGroups:[],
  firstNativeScanMs:2,secondNativeScanMs:2,windowEnumerationMs:1,totalDiagnosticMs:9,
  membersIncluded:true,
  anchors:[
    {pid:100,creationTicks:"134379767846185311",processName:"a.exe",
      observedTopLevelWindowCount:1,nearestVisibleOwnerCandidateProcessCount:2,sessionId:1,
      packageFamily:"Example.Package_123",applicationUserModelId:"Example.Package_123!App",
      windowExplicitAppUserModelIds:[],windowExplicitAppModelGroups:[],hasDistinctWindowAppIds:false},
    {pid:200,creationTicks:"134379767846185312",processName:"b.exe",
      observedTopLevelWindowCount:1,nearestVisibleOwnerCandidateProcessCount:1,sessionId:1,
      packageFamily:null,applicationUserModelId:null,
      windowExplicitAppUserModelIds:[],windowExplicitAppModelGroups:[],hasDistinctWindowAppIds:false},
  ],
  candidateMembers:[
    {pid:100,creationTicks:"134379767846185311",anchorPid:100,anchorCreationTicks:"134379767846185311",parentPid:4},
    {pid:101,creationTicks:"134379767846185313",anchorPid:100,anchorCreationTicks:"134379767846185311",parentPid:100},
    {pid:200,creationTicks:"134379767846185312",anchorPid:200,anchorCreationTicks:"134379767846185312",parentPid:4},
  ]
});
const valid=v=>qualifyAppOwnership(v).passed;
test("full identity-scoped window/ancestry fixture passes",()=>{
  assert.equal(valid(base()),true);
});
test("default candidate export omission never masquerades as strict evidence",()=>{
  const v=base();v.membersIncluded=false;v.candidateMembers=null;
  assert.equal(valid(v),false);
  assert.equal(qualifyAppOwnership(v,{requireMembers:false}).passed,true);
});
test("PID recycle of one anchor fails closed",()=>{
  const v=base();v.candidateMembers[1].anchorCreationTicks="134379767846185319";
  assert.equal(valid(v),false);
});
test("same process cannot be assigned twice",()=>{
  const v=base();v.candidateMembers[1].pid=100;
  assert.equal(valid(v),false);
});
test("unverified owner or window count mismatches fail closed",()=>{
  const v=base();v.uniqueWindowOwnerPids=3;assert.equal(valid(v),false);
  v.uniqueWindowOwnerPids=2;v.visibleTopLevelWindows=1;assert.equal(valid(v),false);
});
test("HWND disappearance or recycling must reconcile the initial and final sets",()=>{
  const v=base();v.initialVisibleTopLevelWindows=3;v.unstableWindowCount=0;
  assert.equal(valid(v),false);
  v.unstableWindowCount=1;assert.equal(valid(v),true);
});
test("exact 64-bit identity cannot be rounded or represented as a JS number",()=>{
  const v=base();v.candidateMembers[0].creationTicks=134379767846185311;
  assert.equal(valid(v),false);
});
test("candidate evidence must match the count for each owner",()=>{
  const v=base();v.anchors[0].nearestVisibleOwnerCandidateProcessCount=3;
  assert.equal(valid(v),false);
});
test("nonfinite or contradictory sampling durations are invalid",()=>{
  const v=base();v.totalDiagnosticMs=1;assert.equal(valid(v),false);
  v.totalDiagnosticMs=Infinity;assert.equal(valid(v),false);
});
test("optional identity coverage counts are verified",()=>{
  const v=base();v.packageIdentifiedAnchorCount=0;assert.equal(valid(v),false);
});
test("window-level overrides detect multiple identities for one PID without merging",()=>{
  const v=base();
  v.visibleTopLevelWindows=3;v.initialVisibleTopLevelWindows=3;
  v.anchors[0].observedTopLevelWindowCount=2;
  v.anchors[0].windowExplicitAppUserModelIds=["Chrome","Chrome.DevToolsApp"];
  v.anchors[0].windowExplicitAppModelGroups=[
    {id:"Chrome",windowCount:1},{id:"Chrome.DevToolsApp",windowCount:1}
  ];
  v.anchors[0].hasDistinctWindowAppIds=true;
  v.windowsWithExplicitAppModelId=2;
  v.windowsWithoutExplicitAppModelId=1;
  v.verifiedOwnersWithExplicitWindowId=1;
  v.verifiedOwnersWithDistinctWindowIds=1;
  v.explicitWindowIdentityGroups=[
    {id:"Chrome",sessionId:1,windowCount:1,owners:[{pid:100,creationTicks:"134379767846185311",windowCount:1}]},
    {id:"Chrome.DevToolsApp",sessionId:1,windowCount:1,owners:[{pid:100,creationTicks:"134379767846185311",windowCount:1}]}
  ];
  assert.equal(valid(v),true);
  v.verifiedOwnersWithDistinctWindowIds=0;
  assert.equal(valid(v),false);
  v.verifiedOwnersWithDistinctWindowIds=1;
  v.anchors[0].windowExplicitAppModelGroups[1].windowCount=2;
  assert.equal(valid(v),false);
});
test("property-store absence must never fabricate a window AppUserModelID",()=>{
  const v=base();v.windowAppModelQueryAvailable=false;
  v.windowsWithoutExplicitAppModelId=0;v.windowPropertyStoreFailures=2;
  assert.equal(valid(v),true);
  v.windowsWithExplicitAppModelId=1;
  assert.equal(valid(v),false);
});
test("explicit window IDs require unique, ordered, nonempty property-group strings",()=>{
  const v=base();
  v.anchors[0].windowExplicitAppUserModelIds=["Chrome"];
  v.anchors[0].windowExplicitAppModelGroups=[{id:"Chrome",windowCount:1}];
  v.windowsWithExplicitAppModelId=1;v.verifiedOwnersWithExplicitWindowId=1;
  v.windowsWithoutExplicitAppModelId=1;
  v.explicitWindowIdentityGroups=[
    {id:"Chrome",sessionId:1,windowCount:1,owners:[{pid:100,creationTicks:"134379767846185311",windowCount:1}]}
  ];
  assert.equal(valid(v),true);
  v.anchors[0].windowExplicitAppUserModelIds=[""];
  assert.equal(valid(v),false);
});
test("same window AppID can span multiple owner PIDs without attributing a process twice",()=>{
  const v=base();
  v.anchors[0].windowExplicitAppUserModelIds=["Shared.App"];
  v.anchors[0].windowExplicitAppModelGroups=[{id:"Shared.App",windowCount:1}];
  v.anchors[1].windowExplicitAppUserModelIds=["Shared.App"];
  v.anchors[1].windowExplicitAppModelGroups=[{id:"Shared.App",windowCount:1}];
  v.windowsWithExplicitAppModelId=2;v.verifiedOwnersWithExplicitWindowId=2;
  v.windowsWithoutExplicitAppModelId=0;
  v.explicitWindowIdentityGroups=[{id:"Shared.App",sessionId:1,windowCount:2,owners:[
    {pid:100,creationTicks:"134379767846185311",windowCount:1},
    {pid:200,creationTicks:"134379767846185312",windowCount:1}
  ]}];
  assert.equal(valid(v),true);
  v.explicitWindowIdentityGroups[0].owners[1].creationTicks="134379767846185399";
  assert.equal(valid(v),false);
});
test("window property-store errors are recorded separately from confirmed VT_EMPTY",()=>{
  const v=base();
  v.windowsWithoutExplicitAppModelId=1;
  v.windowPropertyStoreFailures=1;
  assert.equal(valid(v),true);
  v.windowPropertyStoreFailures=0;
  assert.equal(valid(v),false);
});
test("control-run skips property queries without falsely calling missing IDs absent",()=>{
  const v=base();
  v.windowAppModelQueryAvailable=false;
  v.windowAppModelQuerySkipped=true;
  v.windowsWithoutExplicitAppModelId=0;
  v.windowPropertyStoreFailures=2;
  assert.equal(valid(v),true);
  v.windowAppModelQueryAvailable=true;
  assert.equal(valid(v),false);
});
test("same explicit AppID never merges windows across distinct logon sessions",()=>{
  const v=base();
  v.anchors[0].windowExplicitAppUserModelIds=["Same.App"];
  v.anchors[0].windowExplicitAppModelGroups=[{id:"Same.App",windowCount:1}];
  v.anchors[1].sessionId=2;
  v.anchors[1].windowExplicitAppUserModelIds=["Same.App"];
  v.anchors[1].windowExplicitAppModelGroups=[{id:"Same.App",windowCount:1}];
  v.windowsWithExplicitAppModelId=2;
  v.windowsWithoutExplicitAppModelId=0;
  v.verifiedOwnersWithExplicitWindowId=2;
  v.explicitWindowIdentityGroups=[
    {id:"Same.App",sessionId:1,windowCount:1,owners:[
      {pid:100,creationTicks:"134379767846185311",windowCount:1}]},
    {id:"Same.App",sessionId:2,windowCount:1,owners:[
      {pid:200,creationTicks:"134379767846185312",windowCount:1}]}
  ];
  assert.equal(valid(v),true);
  v.explicitWindowIdentityGroups[1].sessionId=1;
  assert.equal(valid(v),false);
});
