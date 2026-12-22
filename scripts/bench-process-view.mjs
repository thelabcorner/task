import assert from "node:assert/strict";
import {performance} from "node:perf_hooks";
import {ProcessViewIndex} from "../src/lib/process-view.ts";
import {compareRows} from "../src/lib/processes.ts";
import {flattenProcessTree} from "../src/lib/process-tree.ts";
import {reconcileProcessOutline} from "../src/lib/process-outline.ts";

const options={query:"",sortKey:"cpu",descending:true,reorder:"stable",intervalMs:5000,now:1000,hold:false};
const keyFor=row=>({pid:row.pid,startedAt:row.startedAt,creationTicks:row.creationTicks??null});
const matches=(id,row)=>id.pid===row.pid&&id.startedAt===row.startedAt&&id.creationTicks===(row.creationTicks??null);
// Reference: previous held-order reconciliation (same query, no rerank).
function previousReconcile(order,sample){
  const lookup=new Map();for(const row of sample)lookup.set(row.pid,row);
  const kept=[],known=new Set();
  for(const id of order){const candidate=lookup.get(id.pid);if(!candidate||!matches(id,candidate))continue;kept.push(id);known.add(id.pid);}
  const newcomers=[];
  for(const [pid,row] of lookup)if(!known.has(pid))newcomers.push(row);
  if(newcomers.length){newcomers.sort((a,b)=>compareRows(a,b,options.sortKey,options.descending));for(const row of newcomers)kept.push(keyFor(row));}
  const rows=[];for(const id of kept){const candidate=lookup.get(id.pid);if(candidate&&matches(id,candidate))rows.push(candidate);}
  return rows;
}
function measure(before,after,iterations){
  for(let i=0;i<100;i++){before();after();}
  const a=[],b=[];
  for(let trial=0;trial<9;trial++)for(const [run,output] of trial%2?[[after,b],[before,a]]:[[before,a],[after,b]]){
    const start=performance.now();for(let i=0;i<iterations;i++)run();output.push((performance.now()-start)/iterations);
  }
  a.sort((x,y)=>x-y);b.sort((x,y)=>x-y);return {beforeMs:a[4],afterMs:b[4],speedup:a[4]/b[4]};
}
for(const n of [750,5000,20000]){
  const initial=Array.from({length:n},(_,i)=>({pid:i+1,parentPid:i%5===0?null:Math.floor(i/5)*5+1,startedAt:100,
    creationTicks:String(100000+i),name:"p"+i,cpu:i%100,memory:i*4096}));
  const a=initial.map((r,i)=>i%3?{...r,cpu:99-r.cpu}:r),b=a.map((r,i)=>i%3?{...r,cpu:100-r.cpu}:r);
  const collapsed=new Set();let prior=reconcileProcessOutline(initial,collapsed,true),flip=false;
  const index=new ProcessViewIndex(),order=index.update(initial,options).rows.map(keyFor);let flipView=false;
  assert.deepEqual(index.update(a,options).rows,previousReconcile(order,a));
  assert.deepEqual(reconcileProcessOutline(a,collapsed,true,prior).rows,flattenProcessTree(a,collapsed));
  const iterations=n===20000?30:80;
  const tree=measure(()=>flattenProcessTree(a,collapsed),()=>{flip=!flip;return prior=reconcileProcessOutline(flip?a:b,collapsed,true,prior);},iterations);
  const heldOrder=measure(()=>previousReconcile(order,a),()=>{flipView=!flipView;return index.update(flipView?a:b,options);},iterations);
  console.log(JSON.stringify({processes:n,tree,heldOrder}));
}