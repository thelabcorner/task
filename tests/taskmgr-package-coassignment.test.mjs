import {test} from "node:test";
import assert from "node:assert/strict";
import {measurePackagePresentation}
  from "../scripts/compare-taskmgr-package-groups.mjs";
const row=(pid,packageGroup,uiGroup,anchor="100:birth")=>({
  pid,birth:(134379767846185000n+BigInt(pid)).toString(),
  packageGroup,uiGroup,anchor
});
test("one package partition and matching UIA group is exact conditional agreement",()=>{
  const r=measurePackagePresentation([
    row(101,"package:1","uia:1"),row(102,"package:1","uia:1"),
    row(103,"package:1","uia:1")
  ]);
  assert.equal(r.measured.nativeSameGroupPairs,3);
  assert.equal(r.measured.matchingCoassignmentPairs,3);
  assert.equal(r.measured.pairCoassignmentRecall,1);
  assert.equal(r.distribution[0].uiPresentationGroupCount,1);
});
test("Windows package can contain separate app presentations without fabricated equality",()=>{
  const r=measurePackagePresentation([
    row(101,"package:1","uia:A"),row(102,"package:1","uia:B")
  ]);
  assert.equal(r.distribution[0].packagePairsSplitInUi,1);
  assert.equal(r.measured.nativeSameGroupPairs,1);
  assert.equal(r.measured.uiSameGroupPairs,0);
  assert.equal(r.measured.pairCoassignmentRecall,0);
  assert.equal(r.measured.pairCoassignmentPrecision,null);
});
test("one UIA presentation can include distinct package family groups",()=>{
  const r=measurePackagePresentation([
    row(101,"package:1","uia:A"),row(102,"package:2","uia:A")
  ]);
  assert.equal(r.measured.nativeSameGroupPairs,0);
  assert.equal(r.measured.uiSameGroupPairs,1);
  assert.equal(r.measured.pairCoassignmentPrecision,0);
  assert.equal(r.measured.pairCoassignmentRecall,null);
});
test("one package with multiple visible owners remains one package cohort",()=>{
  const r=measurePackagePresentation([
    row(101,"package:1","uia:A","101"),
    row(102,"package:1","uia:A","102")
  ]);
  assert.equal(r.distribution[0].distinctVerifiedVisibleOwners,2);
  assert.equal(r.distribution[0].processCount,2);
});
test("cross-session packages cannot be joined if the key includes the Windows session",()=>{
  const r=measurePackagePresentation([
    row(101,JSON.stringify(["package",1]),"uia:A"),
    row(102,JSON.stringify(["package",2]),"uia:B")
  ]);
  assert.equal(r.distribution.length,2);
  assert.equal(r.measured.nativeSameGroupPairs,0);
});
test("undefined pair denominators remain null, never a fake perfect score",()=>{
  const r=measurePackagePresentation([row(101,"package:1","uia:A")]);
  assert.equal(r.measured.pairCoassignmentPrecision,null);
  assert.equal(r.measured.pairCoassignmentRecall,null);
});
test("same exact process cannot artificially inflate package agreement",()=>{
  assert.throws(()=>measurePackagePresentation([
    row(101,"package:1","uia:A"),row(101,"package:1","uia:A")
  ]),/Duplicate process identity/);
});
