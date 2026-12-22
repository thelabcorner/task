import test from "node:test";
import assert from "node:assert/strict";
import {recorderOffsetMs,recorderWallClockDriftMs,detectRecorderEvents} from "../src/lib/flight-recorder-model.ts";
import {correlateRecordedFrame} from "../src/lib/flight-recorder-correlation.ts";
import {compareRecorderEvidence} from "../src/lib/flight-recorder-compare.ts";
import {makeRecorderExport} from "../src/lib/flight-recorder-export.ts";
const base=(sequence,at,mono,evidence=[])=>({
 sequence,capturedAt:at,capturedMonoMs:mono,cpu:42,
 usedMemory:500,totalMemory:1000,processCount:3,durationMs:4,
 totalIoBytesPerSec:200,topCpu:[],topIo:[],evidence,
});
test("native independent monotonic timestamps retain evidence through manual wall-clock jumps",()=>{
 const frame=base(44,2_000_000,120_000,[{
  id:"net:Ethernet",name:"Ethernet",group:"Network",unit:"B/s",
  value:16000,at:1_910_000,monoAtMs:119_600,sourceSequence:19,
  source:"Windows network counters",
 }]);
 const reading=frame.evidence[0];
 assert.equal(recorderOffsetMs(frame,reading),-400);
 assert.equal(recorderWallClockDriftMs(frame,reading),-89_600);
 const result=correlateRecordedFrame(frame,{},{});
 assert.equal(result.length,1);
 assert.equal(result[0].offsetMs,-400);
 assert.equal(result[0].sourceSequence,19);
 // A 90-second wall difference is not a 90-second sample misalignment.
 assert.equal(correlateRecordedFrame(base(44,2_000_000,120_000,
   [{...reading,monoAtMs:110_000}]),{},{}).length,0);
});
test("monotonic evidence threshold crossings are keyed by actual source generations",()=>{
 const make=(sequence,wall,mono,generation,reading)=>base(sequence,wall,mono,[{
  id:"disk:0",name:"Disk 0 · Active",group:"Disk",unit:"%",
  value:reading,at:wall+999_000,monoAtMs:mono-200,
  source:"Windows PDH",sourceSequence:generation,
 }]);
 const signals=detectRecorderEvents([
  make(1,1000,10_000,20,80),make(2,2000,11_000,20,80),
  make(3,3000,12_000,21,99),make(4,4000,13_000,21,99),
 ]);
 assert.deepEqual(signals.filter(x=>x.kind==="disk").map(x=>x.sequence),[3]);
});
test("same-resource before/after preserves monotonic source time and does not infer missing evidence",()=>{
 const a=base(1,2_000_000,10_000,[{
  id:"gpu:A",name:"GPU A · GPU load",group:"GPU",
  value:22,unit:"%",source:"NVIDIA NVML",at:4_000_000,
  monoAtMs:9900,sourceSequence:9,
 }]);
 const b=base(2,1_000_000,12_000,[{
  ...a.evidence[0],value:72,at:500,monoAtMs:12_100,sourceSequence:10,
 }]);
 const compared=compareRecorderEvidence(a,b);
 assert.equal(compared.length,1);
 assert.equal(compared[0].delta,50);
 assert.equal(compared[0].beforeOffsetMs,-100);
 assert.equal(compared[0].afterOffsetMs,100);
 const report=makeRecorderExport([a,b],b,[],correlateRecordedFrame(b,{},{}),"incident");
 assert.equal(report.frames.length,2);
 assert.equal(report.frames[0].evidence[0].sourceSequence,9);
});
