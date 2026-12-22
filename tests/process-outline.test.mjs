import assert from "node:assert/strict";
import {test} from "node:test";
import {reconcileProcessOutline} from "../src/lib/process-outline.ts";
import {flattenProcessTree} from "../src/lib/process-tree.ts";
import {processKey} from "../src/lib/processes.ts";
const row=(pid,parentPid=null)=>({pid,parentPid,startedAt:100,creationTicks:String(10000+pid),name:`p${pid}`,cpu:0,memory:100});

test("metric refresh preserves guide, key, and index identities without retaining stale measurements",()=>{
  const source=[row(1),row(2,1),row(3,2),row(4,1),row(5)];
  const collapsed=new Set();const a=reconcileProcessOutline(source,collapsed,true);
  const next=source.map((r,i)=>i%2?{...r,cpu:99}:r);
  const b=reconcileProcessOutline(next,collapsed,true,a);
  assert.deepEqual(b.rows,flattenProcessTree(next,collapsed));
  assert.equal(b.keys,a.keys);assert.equal(b.indexByKey,a.indexByKey);assert.equal(b.sourceIndices,a.sourceIndices);
  for(let i=0;i<a.rows.length;i++){
    assert.equal(b.rows[i].guides,a.rows[i].guides);
    assert.equal(b.rows[i].row,next[b.sourceIndices[i]]);
    if(a.rows[i].row===b.rows[i].row)assert.equal(a.rows[i],b.rows[i]);
  }
  assert.equal(reconcileProcessOutline(next,collapsed,true,b),b);
});

test("collapse, search/order changes, reparenting, recycled identities and cycles rebuild exactly",()=>{
  let source=[row(1),row(2,1),row(3,2),row(4,1),row(5)];let collapsed=new Set(),prior;
  const check=(treeMode=true)=>{
    const actual=reconcileProcessOutline(source,collapsed,treeMode,prior);
    const expected=treeMode?flattenProcessTree(source,collapsed):source.map(row=>({row,depth:0,hasChildren:false,expanded:true}));
    assert.deepEqual(actual.rows,expected);assert.deepEqual(actual.keys,expected.map(x=>processKey(x.row)));
    actual.keys.forEach((key,i)=>assert.equal(actual.indexByKey.get(key),i));prior=actual;
  };
  check();collapsed=new Set([processKey(source[0])]);check();collapsed=new Set();check();
  source=[...source].reverse();check();source=source.map(r=>r.pid===3?{...r,parentPid:5}:r);check();
  source=source.map(r=>r.pid===2?{...r,creationTicks:"20002"}:r);check();
  source=source.filter(r=>r.pid!==5);check();check(false);check(true);
  source=[row(1,2),{...row(2,1),creationTicks:"10001"}];check();
});