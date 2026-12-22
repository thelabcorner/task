import {test} from "node:test";
import assert from "node:assert/strict";
import {measureCoassignment} from "../scripts/compare-taskmgr-native-app-groups.mjs";
const row=(pid,nativeGroup,uiGroup)=>({pid,birth:String(134379700000000000n+BigInt(pid)),nativeGroup,uiGroup});
test("identical partitions give exact observed coassignment",()=>{
 const r=measureCoassignment([
  row(101,"N1","U1"),row(102,"N1","U1"),
  row(103,"N2","U2"),row(104,"N2","U2")]);
 assert.equal(r.nativeSameGroupPairs,2);
 assert.equal(r.matchingCoassignmentPairs,2);
 assert.equal(r.pairCoassignmentPrecision,1);
 assert.equal(r.pairCoassignmentRecall,1);
});
test("one UIA presentation cluster split across native ownership lowers precision",()=>{
 const r=measureCoassignment([row(101,"N1","U1"),row(102,"N2","U1")]);
 assert.equal(r.nativeSameGroupPairs,0);
 assert.equal(r.uiSameGroupPairs,1);
 assert.equal(r.matchingCoassignmentPairs,0);
 assert.equal(r.pairCoassignmentPrecision,0);
 assert.equal(r.pairCoassignmentRecall,null);
});
test("native family split across multiple UIA groups lowers recall",()=>{
 const r=measureCoassignment([row(101,"N1","U1"),row(102,"N1","U2")]);
 assert.equal(r.nativeSameGroupPairs,1);
 assert.equal(r.uiSameGroupPairs,0);
 assert.equal(r.pairCoassignmentPrecision,null);
 assert.equal(r.pairCoassignmentRecall,0);
});
test("same PID in two groups cannot double count through duplicate input",()=>{
 const input=[row(101,"N1","U1"),row(101,"N2","U2")];
 assert.throws(()=>measureCoassignment(input),/Duplicate process identity/);
});
test("a synthetic UIA-only process without exact creation identity fails",()=>{
 assert.throws(()=>measureCoassignment([{pid:101,birth:null,nativeGroup:"N1",uiGroup:"U1"}]),/Malformed/);
});
test("singletons produce no invented perfect percentage",()=>{
 const r=measureCoassignment([row(101,"N1","U1")]);
 assert.equal(r.pairCoassignmentPrecision,null);
 assert.equal(r.pairCoassignmentRecall,null);
});
