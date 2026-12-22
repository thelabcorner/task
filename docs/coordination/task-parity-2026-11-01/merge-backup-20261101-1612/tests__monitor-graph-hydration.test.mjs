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
