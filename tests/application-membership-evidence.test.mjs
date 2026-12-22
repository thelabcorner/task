import {test} from "node:test";
import assert from "node:assert/strict";
import {reconcileApplicationMembershipEvidence as resolve}
  from "../src/lib/application-membership-evidence.ts";

const root="134379767846185311";
const child="134379767846185312";
const anchor=(pid,birth,sessionId,packageFamily,ids=[])=>({
  pid,creationTicks:birth,sessionId,packageFamily,
  windowExplicitAppUserModelIds:ids
});
const member=(pid,birth,anchorPid,anchorBirth,parentPid)=>({
  pid,creationTicks:birth,anchorPid,anchorCreationTicks:anchorBirth,parentPid
});
const pkg=(pid,birth,status,packageFamily=null,full=null)=>({
  pid,creationTicks:birth,status,packageFamily,packageFullName:full
});
const fixture=()=>({
  membersIncluded:true,processPackageEvidenceIncluded:true,
  anchors:[anchor(100,root,1,"Example.Package_123",["App.One"])],
  candidateMembers:[
    member(100,root,100,root,4),member(101,child,100,root,100),
  ],
  candidateProcessPackageEvidence:[
    pkg(100,root,"packaged","Example.Package_123","Example.Package_1.0_x64__123"),
    pkg(101,child,"packaged","Example.Package_123","Example.Package_1.0_x64__123"),
  ],
});
test("same Windows package is a package partition, never a certified Task Manager app",()=>{
  const r=resolve(fixture());
  assert.equal(r.processes.length,2);
  assert.equal(r.packagePartitions.length,1);
  assert.equal(r.packagePartitions[0].members.length,2);
  assert.equal(r.packagePartitions[0].certifiedTaskManagerGroup,false);
  assert.ok(r.processes.every(p=>p.appCategory==="unverified"&&p.packageRelationship==="same"));
});
test("only the owning process itself has directly observed explicit window attribution",()=>{
  const r=resolve(fixture());
  const byKey=new Map(r.processes.map(p=>[JSON.parse(p.processKey)[0],p]));
  assert.ok(byKey.get(100).singleWindowAppAttribution);
  assert.equal(byKey.get(101).singleWindowAppAttribution,null);
});
test("multiple window AppIDs cannot multiply a single PID's metrics",()=>{
  const d=fixture();d.anchors[0].windowExplicitAppUserModelIds=["A","B"];
  const r=resolve(d);
  assert.equal(r.ambiguousWindowCandidateProcesses,2);
  assert.equal(r.processes.filter(x=>x.singleWindowAppAttribution!==null).length,0);
  assert.equal(new Set(r.processes.map(x=>x.processKey)).size,2);
});
test("verified package discrepancy remains a conflict rather than fake sameness",()=>{
  const d=fixture();
  d.candidateProcessPackageEvidence[1]=pkg(101,child,"packaged",
    "Other.Package_999","Other.Package_1.0_x64__999");
  const r=resolve(d);
  assert.equal(r.packageConflicts,1);
  assert.equal(r.packagePartitions.length,2);
});
test("unpackaged children remain ancestry candidates, not invented package IDs",()=>{
  const d=fixture();
  d.candidateProcessPackageEvidence[1]=pkg(101,child,"unpackaged");
  const r=resolve(d);
  assert.equal(r.processes.find(x=>JSON.parse(x.processKey)[0]===101).packageRelationship,"unpackaged");
  assert.equal(r.packagePartitions[0].members.length,1);
});
test("unknown package never becomes a false unpackaged assertion",()=>{
  const d=fixture();
  d.candidateProcessPackageEvidence[1]=pkg(101,child,"unavailable");
  const r=resolve(d);
  assert.equal(r.unverifiedPackagePids,1);
  assert.equal(r.processes.find(x=>JSON.parse(x.processKey)[0]===101).packageStatus,"unavailable");
});
test("same package family in two Windows sessions stays separate",()=>{
  const d=fixture();
  d.anchors.push(anchor(200,"134379767846185320",2,"Example.Package_123"));
  d.candidateMembers.push(member(200,"134379767846185320",200,"134379767846185320",4));
  d.candidateProcessPackageEvidence.push(pkg(200,"134379767846185320","packaged",
    "Example.Package_123","Example.Package_1.0_x64__123"));
  assert.equal(resolve(d).packagePartitions.length,2);
});
test("stale, recycled or duplicate process identity fails rather than reassigning",()=>{
  const d=fixture();
  d.candidateProcessPackageEvidence[1].creationTicks="134379767846185999";
  assert.throws(()=>resolve(d),/Unmatched|recycled/);
  d.candidateProcessPackageEvidence[1].creationTicks=child;
  d.candidateMembers[1].pid=100;
  assert.throws(()=>resolve(d),/twice|Unmatched|recycled/);
});
test("empty or malformed owner/window evidence is rejected",()=>{
  const d=fixture();
  d.anchors[0].windowExplicitAppUserModelIds=["A","A"];
  assert.throws(()=>resolve(d),/Malformed|conflicting/);
  d.anchors[0].windowExplicitAppUserModelIds=["A"];
  d.anchors[0].creationTicks=Number(root);
  assert.throws(()=>resolve(d),/Malformed|conflicting/);
});
test("no opt-in package acquisition is not valid complete membership evidence",()=>{
  const d=fixture();d.processPackageEvidenceIncluded=false;
  assert.throws(()=>resolve(d),/Full identity/);
});
test("large input is iterative and processes are never doubly attributed",()=>{
  const d=fixture();
  const count=20_000;
  d.candidateMembers=[];
  d.candidateProcessPackageEvidence=[];
  for(let i=0;i<count;i++){
    const pid=100+i,birth=(134379767846185311n+BigInt(i)).toString();
    d.candidateMembers.push(member(pid,birth,100,root,i===0?4:pid-1));
    d.candidateProcessPackageEvidence.push(pkg(pid,birth,"unpackaged"));
  }
  const before=performance.now();
  const r=resolve(d);
  assert.equal(r.processes.length,count);
  assert.equal(new Set(r.processes.map(x=>x.processKey)).size,count);
  assert.equal(r.packagePartitions.length,0);
  assert.equal(r.visibleOwnerPartitions[0].members.length,count);
  assert.ok(performance.now()-before<6000,"unexpected quadratic time for 20,000 processes");
});
