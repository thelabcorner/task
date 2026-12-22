/** Reproducible, synthetic CPU/memory composition projection microbenchmark.
 * No OS-wide process enumeration, no tool-owned process mutation, no UI browser.
 * Run: node scripts/bench-resource-composition.mjs */
import {performance} from "node:perf_hooks";
import {createCompositionProjectionCache,projectComposition} from "../src/lib/resource-composition.ts";
import {prepareCompositionPaint} from "../src/lib/resource-composition-render.ts";
const MiB=1024**2;
const count=Number(process.argv[2])||533;
const framesWanted=Number(process.argv[3])||360;
const iterations=Number(process.argv[4])||12;
if(!Number.isInteger(count)||count<1||count>4000 ||
  !Number.isInteger(framesWanted)||framesWanted<1||framesWanted>360 ||
  !Number.isInteger(iterations)||iterations<1||iterations>100)
  throw new Error("Usage: node scripts/bench-resource-composition.mjs [1..4000 processes] [1..360 frames] [1..100 iterations]");
const start=1796148000000;
const ids=Object.fromEntries(Array.from({length:count},(_,i)=>[i+1,{
  id:i+1,pid:10000+i,startedAt:1700000000+i,creationTicks:String(134000000000000000n+BigInt(i)),
  name:"bench-"+i+".exe",parentPid:null,
}]));
const frames=Array.from({length:framesWanted},(_,frame)=>({
  sequence:frame+1,capturedAt:start+frame*900,capturedMonoMs:frame*900,
  sampleIntervalMs:900,totalCpu:45,usedMemory:100*1024**3,totalMemory:128*1024**3,
  cpuSource:"nt-kernel",systemCpuSource:"nt-processor-time",memoryKind:"private",
  processes:Array.from({length:count},(_,i)=>[i+1,
    ((i+frame)%30)/750,((i*7+frame)%450+20)*MiB,1]),
}));
const history={frames,identities:ids,latestSequence:framesWanted,droppedHistory:0,truncated:false};
const output=[];
const drawing=[];
const rolling=[];
for(const metric of ["cpu","memory"]){
  const measurements=[];
  // Warm up the JIT. The baseline always recomputes the entire full-res window,
  // making this a worst-case upper bound for the current React memo projection.
  for(let i=0;i<4+iterations;i++){
    const t=performance.now();
    const result=projectComposition(history,metric,framesWanted*900);
    const elapsed=performance.now()-t;
    if(i>=4)measurements.push(elapsed);
    if(result.points.length!==framesWanted)throw new Error("Projection count mismatch");
  }
  measurements.sort((a,b)=>a-b);
  const percentile=(p)=>measurements[Math.min(measurements.length-1,Math.ceil(measurements.length*p)-1)];
  output.push({metric,processes:count,frames:framesWanted,observations:count*framesWanted,
    p50_ms:percentile(.5).toFixed(2),p95_ms:percentile(.95).toFixed(2),
    p100_ms:percentile(1).toFixed(2)});
  // Realistic live update: one immutable native frame enters; one exits.
  // Time/counter semantics remain identical for cached and cold projections.
  // Compare against cold on EVERY step, not only the start and end.
  const cache=createCompositionProjectionCache();
  const observedWindowMs=framesWanted*900;
  let rollingHistory=history;
  let order=[];
  let initial=projectComposition(rollingHistory,metric,observedWindowMs,
    null,9,[],order,"average",cache);
  order=initial.contributors.filter(c=>typeof c.id==="number").map(c=>c.id);
  const coldTimings=[],warmTimings=[];
  for(let i=0;i<4+iterations;i++){
    const oldLast=rollingHistory.frames.at(-1);
    const template=frames[i%framesWanted];
    const next={
      ...template,sequence:oldLast.sequence+1,
      capturedAt:oldLast.capturedAt+900,capturedMonoMs:oldLast.capturedMonoMs+900,
    };
    rollingHistory={...rollingHistory,frames:[...rollingHistory.frames.slice(1),next],
      latestSequence:next.sequence};
    const t0=performance.now();
    const cold=projectComposition(rollingHistory,metric,observedWindowMs,
      null,9,[],order,"average");
    const t1=performance.now();
    const warm=projectComposition(rollingHistory,metric,observedWindowMs,
      null,9,[],order,"average",cache);
    const t2=performance.now();
    if(i>=4){coldTimings.push(t1-t0);warmTimings.push(t2-t1);}
    const difference=warm.points.findIndex((point,index)=>point.values.some((v,j)=>
      Math.abs(v-cold.points[index].values[j])>1e-8));
    if(warm.points.length!==cold.points.length ||
      warm.contributors.map(c=>c.id).join(",")!==cold.contributors.map(c=>c.id).join(",") ||
      warm.issue!==cold.issue ||
      difference>=0)
      throw new Error("Rolling cache differs from full measured projection"+
        JSON.stringify({metric,step:i,point:difference,
          cold: difference>=0?cold.points[difference]:null,
          warm: difference>=0?warm.points[difference]:null,
          coldOrder:cold.contributors.map(c=>c.id),
          warmOrder:warm.contributors.map(c=>c.id),coldIssue:cold.issue,
          warmIssue:warm.issue,
          updates:cache.incrementalUpdates,fullRebuilds:cache.fullRebuilds}));
    order=warm.contributors.filter(c=>typeof c.id==="number").map(c=>c.id);
  }
  const percentileMs=(arr,p)=>{
    arr.sort((a,b)=>a-b);
    return arr[Math.min(arr.length-1,Math.ceil(arr.length*p)-1)].toFixed(2);
  };
  rolling.push({metric,processes:count,frames:framesWanted,
    cold_p50_ms:percentileMs(coldTimings,.5),cached_p50_ms:percentileMs(warmTimings,.5),
    cold_p95_ms:percentileMs(coldTimings,.95),cached_p95_ms:percentileMs(warmTimings,.95),
    incremental_updates:cache.incrementalUpdates,full_rebuilds:cache.fullRebuilds});
  const projected=projectComposition(history,metric,framesWanted*900);
  for(const relative of [false,true]){
    const timings=[];
    let oldFillCount=0,newFillCount=0;
    for(let i=0;i<4+iterations;i++){
      const t=performance.now();
      const geometry=prepareCompositionPaint(
        projected.points,projected.range,projected.contributors.length,
        Math.max(6000,framesWanted*900/100),relative,
      );
      const elapsed=performance.now()-t;
      const countLayers=projected.contributors.length-(relative?1:0);
      newFillCount=geometry.runs.length*countLayers;
      oldFillCount=geometry.runs.reduce((sum,run)=>sum+run.last-run.first,0)*countLayers;
      if(i>=4)timings.push(elapsed);
    }
    timings.sort((a,b)=>a-b);
    drawing.push({metric,mode:relative?"relative":"composition",
      paintGeometry_p50_ms:timings[Math.ceil(timings.length*.5)-1].toFixed(3),
      paintGeometry_p95_ms:timings[Math.ceil(timings.length*.95)-1].toFixed(3),
      old_fill_calls:oldFillCount,new_fill_calls:newFillCount});
  }
}
console.log(JSON.stringify({synthetic:true,output,rolling,drawing,
  note:"Node.js cold/incremental projections and Canvas geometry only; no WebView2 Canvas/GPU timing implied",
  heapUsedMiB:(process.memoryUsage().heapUsed/MiB).toFixed(1)},null,2));
