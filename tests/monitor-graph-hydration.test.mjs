import assert from "node:assert/strict";
import {test} from "node:test";
import { EMPTY_MONITOR_GRAPH_HISTORY as EMPTY, mergeMonitorGraphHistory as merge } from "../src/lib/monitor-graph-hydration.ts";
const frame=(sequence,props={})=>({
  sequence,capturedAt:1_790_000_000_000+sequence*1000,
  cpu:sequence*2,usedMemory:40,totalMemory:100,
  readBytesPerSec:sequence*100,writtenBytesPerSec:sequence*50,
  logicalCpuUsage:[sequence,sequence+1],...props,
});
test("Opening Performance replays already observed native samples, including per-core",()=>{
  const result=merge(EMPTY,[frame(1),frame(2),frame(3)]);
  assert.deepEqual(result.sequences,[1,2,3]);
  assert.deepEqual(result.cpu,[2,4,6]);
  assert.deepEqual(result.memory,[40,40,40]);
  assert.deepEqual(result.logicalCpu,[[1,2,3],[2,3,4]]);
  assert.equal(result.capturedAt.length,3);
});
test("Delayed history IPC merges with concurrently delivered live generation without duplicates",()=>{
  const live=merge(EMPTY,[frame(9),frame(10)]);
  const replay=merge(live,[frame(7),frame(8),frame(9)]);
  assert.deepEqual(replay.sequences,[7,8,9,10]);
  assert.deepEqual(replay.cpu,[14,16,18,20]);
  assert.equal(replay.capturedAt.length,new Set(replay.capturedAt).size);
});
test("When native recorder lacks per-core, retain live per-core data and expose historical gaps",()=>{
  const live=merge(EMPTY,[frame(3)]);
  const replay=merge(live,[frame(1,{logicalCpuUsage:undefined}),
    frame(2,{logicalCpuUsage:undefined}),frame(3,{logicalCpuUsage:undefined})]);
  assert.deepEqual(replay.sequences,[1,2,3]);
  assert(Number.isNaN(replay.logicalCpu[0][0]));
  assert(Number.isNaN(replay.logicalCpu[1][1]));
  assert.equal(replay.logicalCpu[0][2],3);
});
test("Repeated resumption cannot duplicate a generation or manufacture zero-time samples",()=>{
  let history=merge(EMPTY,[frame(1),frame(2)]);
  for(let x=0;x<5;x++) history=merge(history,[frame(1),frame(2)]);
  assert.deepEqual(history.sequences,[1,2]);
  assert.deepEqual(history.logicalCpu,[[1,2],[2,3]]);
});
test("Ring is bounded, ordered by native sequence, not a delayed network response order",()=>{
  const result=merge(EMPTY,Array.from({length:180},(_,i)=>frame(180-i)));
  assert.equal(result.sequences.length,90);
  assert.equal(result.sequences[0],91);
  assert.equal(result.sequences.at(-1),180);
  assert.equal(result.logicalCpu[0].length,90);
});
test("Invalid or absent native metrics are skipped, not portrayed as 0 percent",()=>{
  const result=merge(EMPTY,[
    frame(1,{cpu:Number.NaN}),frame(2,{totalMemory:0}),
    frame(3,{usedMemory:101}),frame(4,{capturedAt:0}),
    frame(5,{readBytesPerSec:-1}),frame(6,{sequence:0}),
    frame(7,{logicalCpuUsage:[null,Infinity,-3,42]}),
  ]);
  assert.deepEqual(result.sequences,[7]);
  assert(Number.isNaN(result.logicalCpu[0][0]));
  assert(Number.isNaN(result.logicalCpu[1][0]));
  assert(Number.isNaN(result.logicalCpu[2][0]));
  assert.equal(result.logicalCpu[3][0],42);
});
test("Missing new logical CPU creates an explicit gap in a previous core history",()=>{
  const result=merge(EMPTY,[frame(1,{logicalCpuUsage:[1]}),frame(2,{logicalCpuUsage:[2,3]})]);
  assert.equal(result.logicalCpu.length,2);
  assert(Number.isNaN(result.logicalCpu[1][0]));
  assert.equal(result.logicalCpu[1][1],3);
});

// The second invalid frame forces the historical Map/sort path, producing an
// exact same-output oracle without duplicating the old implementation.
const fullMerge=(history,next,capacity)=>merge(history,[next,{sequence:-1}],capacity);
const equalWithNaNGaps=(a,b)=>{
  assert.deepEqual(Object.keys(a).sort(),Object.keys(b).sort());
  for(const key of Object.keys(a))assert.deepEqual(a[key],b[key],key);
};
test("single-sample fast path preserves full-map semantics across 256 cores and ring eviction",()=>{
  for(const cores of [0,1,24,128,256]){
    let optimized=EMPTY;
    let reference=EMPTY;
    for(let sequence=1;sequence<=112;sequence++){
      const logical=Array.from({length:sequence%17===0?Math.floor(cores/2):cores},
        (_,index)=>index%21===0?Number.NaN:(index+sequence)%99);
      const sample=frame(sequence,{
        logicalCpuUsage:logical,
        cpuUtilityPercent:sequence%8?sequence/2:null,
        capturedMonoMs:100_000+sequence*900,
        reducedCadence:sequence%11===0,
      });
      optimized=merge(optimized,[sample]);
      reference=fullMerge(reference,sample);
      equalWithNaNGaps(optimized,reference);
    }
    assert.equal(optimized.sequences.length,90);
  }
});
test("fast path does not hide old-source utility, missing source values, or inconsistent prior shapes",()=>{
  let previous=merge(EMPTY,[frame(1,{
    logicalCpuUsage:[1,2],
    cpuUtilityPercent:17,
    capturedMonoMs:123456,
    reducedCadence:true,
  })]);
  const next=frame(2,{logicalCpuUsage:[],cpuUtilityPercent:null});
  equalWithNaNGaps(merge(previous,[next]),fullMerge(previous,next));
  previous=merge(EMPTY,[frame(1,{logicalCpuUsage:[1]})]);
  const corrupted={...previous,logicalCpu:[[1,2]]};
  equalWithNaNGaps(merge(corrupted,[frame(2)]),fullMerge(corrupted,frame(2)));
  const duplicateSequences={...merge(EMPTY,[frame(1),frame(2)]),sequences:[1,1]};
  equalWithNaNGaps(merge(duplicateSequences,[frame(3)]),
    fullMerge(duplicateSequences,frame(3)));
  const oneFrame=merge(EMPTY,[frame(1)],1);
  const appended=merge(oneFrame,[frame(2,{logicalCpuUsage:[8,9,10]})],1);
  const fallback=fullMerge(oneFrame,frame(2,{logicalCpuUsage:[8,9,10]}),1);
  equalWithNaNGaps(appended,fallback);
  assert.deepEqual(appended.sequences,[2]);
});
test("utility observation metadata survives fast, full, live+replay and out-of-order merges",()=>{
  const observation={observedAt:1_790_000_000_900,observedMonoMs:900,intervalMs:900};
  const boosted={observedAt:1_790_000_002_900,observedMonoMs:2900,intervalMs:2000};
  let history=merge(EMPTY,[frame(2,{cpuUtilityPercent:124,cpuUtilityObservation:observation})]);
  history=merge(history,[frame(1,{cpuUtilityPercent:124,cpuUtilityObservation:observation}),
    frame(3,{cpuUtilityPercent:124,cpuUtilityObservation:boosted})]);
  assert.deepEqual(history.sequences,[1,2,3]);
  assert.deepEqual(history.cpuUtilityObservations,[observation,observation,boosted]);
  assert.deepEqual(history.cpuUtility,[124,124,124]);
  // Fast append and forced full-map merge agree when the observation is enriched.
  const next=frame(4,{cpuUtilityPercent:0,cpuUtilityObservation:{observedAt:1_790_000_003_900,observedMonoMs:3900,intervalMs:1000}});
  equalWithNaNGaps(merge(history,[next]),fullMerge(history,next));
});
test("same-sequence live and replay retain one utility observation in either order",()=>{
  const observation={observedAt:1_790_000_004_900,observedMonoMs:4900,intervalMs:900};
  const live=merge(EMPTY,[frame(5,{cpuUtilityPercent:0})]);
  const enriched=merge(live,[frame(5,{cpuUtilityPercent:0,cpuUtilityObservation:observation})]);
  assert.deepEqual(enriched.cpuUtilityObservations,[observation]);
  assert.equal(enriched.cpuUtility[0],0);
  const replayFirst=merge(EMPTY,[frame(5,{cpuUtilityPercent:0,cpuUtilityObservation:observation})]);
  const retained=merge(replayFirst,[frame(5,{cpuUtilityPercent:0})]);
  assert.deepEqual(retained.cpuUtilityObservations,[observation]);
  assert.equal(retained.cpuUtility[0],0);
});
test("invalid or legacy utility observations remain explicitly unknown",()=>{
  const history=merge(EMPTY,[
    frame(1,{cpuUtilityPercent:Number.NaN,cpuUtilityObservation:{observedAt:1000,observedMonoMs:1,intervalMs:1}}),
    frame(2,{cpuUtilityPercent:42,cpuUtilityObservation:{observedAt:0,observedMonoMs:1,intervalMs:900}}),
    frame(3,{cpuUtilityPercent:43}),
  ]);
  assert.deepEqual(history.cpuUtilityObservations,[null,null,null]);
  assert.deepEqual(history.cpuUtility.map(Number.isFinite),[false,true,true]);
});
test("delayed replay, older generation, same-sequence duplicate and no-op continue on full-map path",()=>{
  let history=merge(EMPTY,[frame(3),frame(4)]);
  history=merge(history,[frame(5)]);
  const old=merge(history,[frame(2)]);
  assert.deepEqual(old.sequences,[2,3,4,5]);
  const duplicate=merge(old,[frame(5,{cpuUtilityPercent:88,logicalCpuUsage:[]})]);
  assert.deepEqual(duplicate.sequences,[2,3,4,5]);
  assert.deepEqual(duplicate.logicalCpu[0],[2,3,4,5]);
  assert.equal(duplicate.cpuUtility.at(-1),88,
    "A replay lacking per-core data must still contribute its measured Utility: the merge is per-field, not whole-point");
  equalWithNaNGaps(duplicate,merge(old,[frame(5,{cpuUtilityPercent:88,logicalCpuUsage:[]}),{sequence:-1}]));
  const withCores=merge(old,[frame(5,{cpuUtilityPercent:88})]);
  assert.equal(withCores.cpuUtility.at(-1),88);
});
