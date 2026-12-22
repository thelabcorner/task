/**
 * Reproducible synthetic reported-name composition benchmark, no native process
 * enumeration, no ETW, no WebView2. Compares cold and cached projection at
 * equal process/image-name census and aligned source timestamps.
 * Usage: node scripts/bench-resource-composition-grouping.mjs [processes] [frames] [iterations]
 */
import {performance} from "node:perf_hooks";
import {createCompositionProjectionCache} from "../src/lib/resource-composition.ts";
import {
  createImageNameGroupingCache,projectImageNameComposition,
} from "../src/lib/resource-composition-grouping.ts";
const count=Number(process.argv[2])||2000;
const length=Number(process.argv[3])||360;
const iterations=Number(process.argv[4])||12;
if(!Number.isInteger(count)||count<1||count>4000 ||
   !Number.isInteger(length)||length<1||length>360 ||
   !Number.isInteger(iterations)||iterations<1||iterations>100)
  throw Error("Usage: node scripts/bench-resource-composition-grouping.mjs [1..4000 processes] [1..360 frames] [1..100 iterations]");
const started=1796148000000,MiB=1024*1024;
const identities=Object.fromEntries(Array.from({length:count},(_,i)=>[i+1,{
  id:i+1,pid:10000+i,name:(i%80===0?"Unknown":("Worker-"+i%80+".exe")),
  startedAt:1700000000+i,
  creationTicks:String(134000000000000000n+BigInt(i)),
  parentPid:null,
}]));
const makeFrame=(seq)=>({
  sequence:seq,capturedAt:started+seq*900,capturedMonoMs:seq*900,
  sampleIntervalMs:900,totalCpu:70,usedMemory:128*1024**3,
  totalMemory:256*1024**3,cpuSource:"nt-kernel",
  systemCpuSource:"nt-processor-time",memoryKind:"private",
  processes:Array.from({length:count},(_,i)=>[
    i+1,((i*7+seq*11)%50)/1200,
    ((i*17+seq*5)%250+10)*MiB,
    seq<2&&i%30===0?0:1,
  ]),
});
const frames=Array.from({length},(_,i)=>makeFrame(i+1));
const at=(metric,p,cache,groupCache,order)=>projectImageNameComposition(
  p,metric,length*900,null,9,[],order,"average",cache,groupCache,
);
const percentile=(a,p)=>{a.sort((x,y)=>x-y);return Number(a[Math.ceil(a.length*p)-1].toFixed(2));};
const result=[];
for(const metric of ["cpu","memory"]){
  let history={frames,identities,latestSequence:length,droppedHistory:0,truncated:false};
  const projectionCache=createCompositionProjectionCache();
  const groupCache=createImageNameGroupingCache();
  let prev=at(metric,history,projectionCache,groupCache,[]);
  const cold=[],hot=[];
  for(let i=0;i<iterations+4;i++){
    const seq=length+i+1;
    history={...history,
      frames:[...history.frames.slice(1),makeFrame(seq)],
      latestSequence:seq,
    };
    const order=prev.contributors.map(c=>c.id).filter(id=>typeof id==="string"&&id!=="other"&&id!=="unattributed");
    const t0=performance.now();
    const expected=at(metric,history,createCompositionProjectionCache(),createImageNameGroupingCache(),order);
    const t1=performance.now();
    const actual=at(metric,history,projectionCache,groupCache,order);
    const t2=performance.now();
    if(i>=4){cold.push(t1-t0);hot.push(t2-t1);}
    if(expected.points.length!==actual.points.length||
      expected.contributors.map(c=>c.id).join("|")!==actual.contributors.map(c=>c.id).join("|")||
      actual.points.some((p,j)=>p.values.some((v,k)=>
        Math.abs(v-expected.points[j].values[k])>1e-8)))
      throw Error("Grouped cached output differs from cold measurement at update "+i+" / "+metric);
    prev=actual;
  }
  result.push({metric,processes:count,frames:length,contributorCount:prev.contributors.length,
    cold_p50_ms:percentile(cold,.5),cached_p50_ms:percentile(hot,.5),
    cold_p95_ms:percentile(cold,.95),cached_p95_ms:percentile(hot,.95),
    incremental_updates:projectionCache.incrementalUpdates,
    groupFrameBuilds:groupCache.frameBuilds,
    nameDictionaryRebuilds:groupCache.rebuilds});
}
console.log(JSON.stringify({synthetic:true,result,
  note:"Node.js grouping and projection only; no native source collection or WebView2 GPU/paint time"},null,2));
