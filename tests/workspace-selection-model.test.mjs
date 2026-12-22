import test from "node:test";
import assert from "node:assert/strict";
import {emptySelection,reduceWorkspaceSelection as select,reduceNodeSelection,reconcileSelection} from "../src/lib/workspace-selection-model.ts";
const keys=["a","b","c","d","e","f"];
const sorted=s=>[...s.ids].sort();

test("additive range retracts without losing unrelated selected identities",()=>{
 let s=select(emptySelection(),keys,"a","replace");
 s=select(s,keys,"c","toggle");
 s=select(s,keys,"f","addRange");
 assert.deepEqual(sorted(s),["a","c","d","e","f"]);
 s=select(s,keys,"d","addRange");
 assert.deepEqual(sorted(s),["a","c","d"]);
 s=select(s,keys,"b","addRange");
 assert.deepEqual(sorted(s),["a","b","c"]);
});
test("context and keyboard focus do not change the selected set",()=>{
 let s=select(emptySelection(),keys,"b","replace");
 s=select(s,keys,"d","toggle");
 const ids=s.ids;
 s=select(s,keys,"b","context");assert.equal(s.ids,ids);
 s=select(s,keys,"f","focus");assert.equal(s.ids,ids);assert.equal(s.focus,"f");
 s=select(s,keys,"f","context");assert.deepEqual(sorted(s),["f"]);
});
test("reconcile prunes range baseline; removed rows cannot be reintroduced",()=>{
 let s=select(emptySelection(),keys,"a","replace");
 s=select(s,keys,"c","toggle");
 s=select(s,keys,"f","addRange");
 const available=new Set(["c","d","e","f"]);
 s=reconcileSelection(s,available);
 assert.deepEqual([...s.rangeBase],["c"]);
 s=select(s,[...available],"d","addRange");
 assert.deepEqual(sorted(s),["c","d"]);
 assert.equal(reconcileSelection(s,available),s);
});
test("group ranges deduplicate overlap and retract against the same baseline",()=>{
 const nodes=[{key:"x",members:["x"]},{key:"g",members:["a","b"]},{key:"a",members:["a"]},{key:"b",members:["b"]},{key:"z",members:["z"]}];
 const pick=(s,k,m)=>reduceNodeSelection(s,nodes,k,m,n=>n.members);
 let s=pick(emptySelection(),"x","replace");
 s=pick(s,"a","toggle");
 s=pick(s,"z","addRange");assert.deepEqual(sorted(s),["a","b","x","z"]);
 s=pick(s,"a","addRange");assert.deepEqual(sorted(s),["a","x"]);
 s=pick(s,"g","context");assert.deepEqual(sorted(s),["a","x"]);
});
test("large selections retain a single ID per row",()=>{
 const items=Array.from({length:20_000},(_,i)=>String(i));
 let s=select(emptySelection(),items,"0","replace");
 s=select(s,items,"19999","range");assert.equal(s.ids.size,20_000);
 s=select(s,items,"9","range");assert.equal(s.ids.size,10);
});
