import assert from "node:assert/strict";
import {emptyDashNative,reconcileDashNative} from "../src/lib/dash-native-history.ts";

const epoch=1_800_000_000_000;
const batch=patch=>({recordingSession:"bench",system:[],disk:[],network:[],wddm:[],nvml:[],ohm:[],...patch});
const system=(n,cores)=>({sequence:n,capturedAt:epoch+n*900,capturedMonoMs:n*900,cpu:n%100,
  usedMemory:1024+n,totalMemory:8192,committedBytes:2048+n,commitLimitBytes:16384,
  logicalCpuUsage:Array.from({length:cores},(_,i)=>(i+n)%100)});
const sample=(kind,n,data)=>({sequence:n,capturedAt:epoch+n*900,capturedMonoMs:n*900,expectedIntervalMs:900,data:{kind,...data}});
const delta=(n,cores)=>batch({system:[system(n,cores)],disk:[sample("disk",n,{active:n%100,throughput:n*10})],network:[sample("network",n,{value:n*20})]});
const median=xs=>xs.sort((a,b)=>a-b)[xs.length>>1];

for(const cores of [24,128,256]) {
  const frames=Array.from({length:1000},(_,i)=>delta(i+1,cores));
  const initial=batch({system:frames.flatMap(f=>f.system),disk:frames.flatMap(f=>f.disk),network:frames.flatMap(f=>f.network)});
  const previous=reconcileDashNative(emptyDashNative(),initial);
  const incoming=delta(1001,cores);
  // Identical source merge and retention work. Empty projection forces the
  // reference path to reproject all retained frames instead of reusing them.
  const reference={...previous,projection:emptyDashNative().projection};
  const full=()=>reconcileDashNative(reference,incoming);
  const incremental=()=>reconcileDashNative(previous,incoming);
  assert.deepEqual(incremental(),full());
  for(let i=0;i<150;i++){full();incremental();}
  const a=[],b=[];
  for(let trial=0;trial<9;trial++) {
    for(const [run,out] of trial%2?[[incremental,b],[full,a]]:[[full,a],[incremental,b]]) {
      const start=performance.now();
      for(let i=0;i<100;i++) run();
      out.push((performance.now()-start)/100);
    }
  }
  const baseline=median(a),optimized=median(b);
  console.log(JSON.stringify({cores,historyFrames:1000,fullMs:baseline,incrementalMs:optimized,speedup:baseline/optimized}));
}