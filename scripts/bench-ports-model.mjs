import assert from "node:assert/strict";
import {performance} from "node:perf_hooks";
import {reconcilePortView,filterPortItems,reconcilePorts} from "../src/lib/ports-model.ts";
const median=xs=>xs.sort((a,b)=>a-b)[xs.length>>1];
function bench(before,after,n=100){
  for(let i=0;i<40;i++){before();after();}
  const a=[],b=[];
  for(let j=0;j<7;j++)for(const [f,out] of j%2?[[after,b],[before,a]]:[[before,a],[after,b]]){
    const start=performance.now();for(let i=0;i<n;i++)f();out.push((performance.now()-start)/n);
  }
  const oldMs=median(a),newMs=median(b);return {oldMs,newMs,speedup:oldMs/newMs};
}
for(const n of [100,1000,12000]){
  const processes=Array.from({length:1000},(_,i)=>({pid:i+1,startedAt:10,creationTicks:String(i+1),name:"App "+(i+1),executable:"C:/apps/app-"+(i+1)+".exe",cpu:10}));
  const next=processes.map(p=>({...p,cpu:99}));
  const entries=Array.from({length:n},(_,i)=>({pid:i%100+1,port:1000+i,startedAt:10,bindings:["127.0.0.1","::1"],http:{state:i%2?"html":"http",url:"http://127.0.0.1:"+(1000+i)+"/",status:200,title:"Example "+i,contentType:"text/html"}}));
  const view=reconcilePortView(entries,processes);
  function oldView(rows){
    const index=new Map(rows.map(p=>[p.pid,p]));
    return entries.map(entry=>{const p=index.get(entry.pid);return {entry,process:p&&entry.startedAt===p.startedAt?p:null};});
  }
  const baseline=oldView(next);
  function oldSearch(items,q){return items.filter(({entry,process})=>[String(entry.port),String(entry.pid),process?.name??"",process?.executable??"",entry.http?.title??"",entry.http?.contentType??"",...entry.bindings].some(s=>s.toLowerCase().includes(q)));}
  assert.equal(reconcilePortView(entries,next,view),view);
  assert.deepEqual(filterPortItems(view.items,"example 9","all",null).map(i=>i.entry),oldSearch(baseline,"example 9").map(i=>i.entry));
  assert.equal(reconcilePorts(entries,structuredClone(entries)),entries);
  const ticks=bench(()=>oldView(next),()=>reconcilePortView(entries,next,view),n===12000?100:300);
  const search=bench(()=>oldSearch(baseline,"example 9"),()=>filterPortItems(view.items,"example 9","all",null),n===12000?50:150);
  const full={sequence:2,contentSequence:1,capturedAt:1800000000000,durationMs:4,entries,error:null};
  const metadata={...full,entries:null};
  const fullBytes=Buffer.byteLength(JSON.stringify(full)),metadataBytes=Buffer.byteLength(JSON.stringify(metadata));
  console.log(JSON.stringify({endpoints:n,processes:processes.length,ticks,search,fullBytes,metadataBytes}));
}
