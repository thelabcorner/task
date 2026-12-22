/**
 * Synthetic, side-effect-free TASK in-roster parent-tree composition benchmark.
 * Uses immutable 900ms native-shaped frames and lossless Windows FILETIME.
 * Does not start ETW, enumerate processes, install binaries, or time WebView2.
 *
 * node scripts/bench-resource-composition-tree.mjs [processes] [frames] [samples]
 */
import {performance} from "node:perf_hooks";
import {createCompositionProjectionCache} from "../src/lib/resource-composition.ts";
import {
  createRosterTreeCache,projectRosterTreeComposition,
} from "../src/lib/resource-composition-tree.ts";

const n=Number(process.argv[2]??2000);
const framesWanted=Number(process.argv[3]??360);
const samples=Number(process.argv[4]??12);
if(!Number.isSafeInteger(n)||n<1||n>10000||
  !Number.isSafeInteger(framesWanted)||framesWanted<1||framesWanted>360||
  !Number.isSafeInteger(samples)||samples<1||samples>50)
  throw Error("Usage: bench-resource-composition-tree.mjs [1..10000] [1..360] [1..50]");
const t0=1796148000000;
const MiB=1024*1024;
const identities=Object.fromEntries(Array.from({length:n},(_,i)=>[i+1,{
  id:i+1,pid:1000+i,parentPid:i%13===0?null:1000+i-1,
  startedAt:1700000000+i,
  creationTicks:String(134000000000000000n+BigInt(i)*10000n),
  name:"worker-"+(i%13)+".exe",
}]));
const frame=(seq)=>({
  sequence:seq,capturedAt:t0+seq*900,capturedMonoMs:seq*900,
  sampleIntervalMs:900,
  totalCpu:80,usedMemory:256*1024**3,totalMemory:512*1024**3,
  cpuSource:"nt-kernel",systemCpuSource:"nt-processor-time",
  memoryKind:"private",
  processes:Array.from({length:n},(_,i)=>[
    i+1,((i*7+seq*3)%100)/2000,
    ((i*17+seq*11)%200+1)*MiB,
    i%40===0&&seq%13===0?0:1,
  ]),
});
const historyBase={
  frames:Array.from({length:framesWanted},(_,i)=>frame(i+1)),
  identities,latestSequence:framesWanted,droppedHistory:0,truncated:false,
};
const compare=(a,b,metric,seq)=>{
  if(a.issue!==b.issue||a.points.length!==b.points.length ||
     a.contributors.map(x=>x.id).join("|")!==b.contributors.map(x=>x.id).join("|") ||
     a.points.some((point,i)=>point.coverage!==b.points[i].coverage||
        point.values.some((v,k)=>Math.abs(v-b.points[i].values[k])>1e-8)))
    throw Error("Cold/tree-cache mismatch at "+metric+"/"+seq);
};
const percentile=(sorted,p)=>Number(sorted[Math.max(0,Math.ceil(p*sorted.length)-1)].toFixed(2));
const answer=[];
for(const metric of ["cpu","memory"]){
  let history=historyBase;
  const projectionCache=createCompositionProjectionCache();
  const treeCache=createRosterTreeCache();
  const project=(h,pCache,tCache,order)=>projectRosterTreeComposition(
    h,metric,framesWanted*900,null,9,[],order,"average",pCache,tCache);
  let previous=project(history,projectionCache,treeCache,[]);
  let order=previous.contributors.filter(c=>typeof c.id==="string"&&c.id.startsWith("tree:"))
    .map(c=>c.id);
  const cold=[],hot=[];
  for(let step=0;step<samples+4;step++){
    const nextSeq=framesWanted+step+1;
    history={...history,
      frames:[...history.frames.slice(1),frame(nextSeq)],
      latestSequence:nextSeq,
    };
    const before=performance.now();
    const expected=project(history,createCompositionProjectionCache(),createRosterTreeCache(),order);
    const between=performance.now();
    const actual=project(history,projectionCache,treeCache,order);
    const after=performance.now();
    compare(expected,actual,metric,nextSeq);
    if(step>=4){cold.push(between-before);hot.push(after-between);}
    previous=actual;
    order=previous.contributors.filter(c=>typeof c.id==="string"&&c.id.startsWith("tree:"))
      .map(c=>c.id);
  }
  cold.sort((a,b)=>a-b);hot.sort((a,b)=>a-b);
  answer.push({
    metric,processes:n,frames:framesWanted,
    tree_contributors:previous.contributors.length,
    cold_p50_ms:percentile(cold,.5),cached_p50_ms:percentile(hot,.5),
    cold_p95_ms:percentile(cold,.95),cached_p95_ms:percentile(hot,.95),
    full_rebuilds:projectionCache.fullRebuilds,
    incremental_updates:projectionCache.incrementalUpdates,
    tree_frame_builds:treeCache.frameBuilds,
    tree_dictionary_rebuilds:treeCache.rebuilds,
  });
}
console.log(JSON.stringify({
  synthetic:true,answer,
  note:"JS-only cold/cached parent-identity grouping. No WebView2, GPU, native process collection, or ETW measurements.",
},null,2));
