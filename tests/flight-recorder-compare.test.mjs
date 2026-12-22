import test from "node:test";
import assert from "node:assert/strict";
import {compareRecorderFrames} from "../src/lib/flight-recorder-compare.ts";
const frame=(sequence,values={})=>({
  sequence,capturedAt:sequence*1000,cpu:28,cpuUtilityPercent:null,
  totalMemory:1000,usedMemory:400,processCount:88,
  totalIoBytesPerSec:100_000, durationMs:5,topCpu:[],topIo:[],...values,
});
test("comparison distinguishes percentage points, I/O rates and unavailable PDH",()=>{
  const before=frame(1);
  const after=frame(2,{cpu:43,usedMemory:550,totalIoBytesPerSec:250_000,
    processCount:84,durationMs:7});
  const difference=compareRecorderFrames(before,after);
  assert(Math.abs(difference.find(v=>v.key==="cpu")?.delta-15)<1e-9);
  assert(Math.abs(difference.find(v=>v.key==="memory")?.delta-15)<1e-9);
  assert.equal(difference.find(v=>v.key==="io")?.delta,150000);
  assert.equal(difference.find(v=>v.key==="processes")?.delta,-4);
  assert.equal(difference.find(v=>v.key==="sampler")?.delta,2);
  assert.equal(difference.find(v=>v.key==="utility")?.delta,null);
  const invalid=compareRecorderFrames(frame(1,{totalMemory:0}),
    frame(2,{totalMemory:100}));
  assert.equal(invalid.find(v=>v.key==="memory")?.delta,null);
});
test("comparisons do not alter snapshot or fabricate precision",()=>{
  const base=Object.freeze(frame(1,{cpuUtilityPercent:33}));
  const after=Object.freeze(frame(3,{cpu:35,cpuUtilityPercent:32}));
  const fields=compareRecorderFrames(base,after);
  assert.equal(fields.find(v=>v.key==="utility")?.delta,-1);
  assert.equal(base.cpu,28);
  assert.equal(after.cpu,35);
});
