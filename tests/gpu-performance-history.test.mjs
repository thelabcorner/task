import assert from "node:assert/strict";
import { test } from "node:test";
import { appendGpuHistory, gpuIdentity, GPU_HISTORY_LIMIT } from "../src/lib/gpu-performance-history.ts";
import { timeWindowPoints } from "../src/lib/performance-timeline.ts";
import { DEFAULT_WORKSPACE, sanitizeWorkspace } from "../src/lib/workspace-preferences.ts";

function device(index = 0, uuid = "gpu-a", override = {}) {
  return {
    index, name: "Test GPU", uuid,
    utilizationPercent: 12, memoryControllerPercent: 33, encoderPercent: 6,
    decoderPercent: 2, memoryUsedBytes: 1_234_567, memoryTotalBytes: 6_442_450_944,
    temperatureCelsius: 43, fanPercent: 30, powerWatts: 45,
    driverVersion: "616.56", graphicsClockMhz: 1185, memoryClockMhz: 7000,
    performanceState: 0,
    ...override,
  };
}
test("GPU instruments preserve distinct real counters, bytes and wall clock", () => {
  const out = appendGpuHistory({}, {capturedAt:60_000,devices:[device()]},new Map());
  assert.deepEqual(out["gpu:0"],[12]);
  assert.deepEqual(out["gpu:memory:0"],[33]);
  assert.deepEqual(out["gpu:encode:0"],[6]);
  assert.deepEqual(out["gpu:decode:0"],[2]);
  assert.deepEqual(out["gpu:used:0"],[1_234_567]);
  assert.deepEqual(out["time:gpu:0"],[60_000]);
});
test("unavailable counters create discontinuities rather than manufactured utilization zeros", () => {
  const gpu=device(), identities=new Map([[0,gpuIdentity(gpu)]]);
  let result=appendGpuHistory({},{capturedAt:1_000,devices:[gpu]},new Map());
  result=appendGpuHistory(result,{capturedAt:2_000,devices:[device(0,"gpu-a",{
    encoderPercent:null,memoryControllerPercent:null,memoryUsedBytes:null,
  })]},identities);
  result=appendGpuHistory(result,{capturedAt:3_000,devices:[gpu]},identities);
  assert.deepEqual(result["gpu:0"],[12,12,12]);
  assert(Number.isNaN(result["gpu:encode:0"][1]));
  assert(Number.isNaN(result["gpu:memory:0"][1]));
  assert(Number.isNaN(result["gpu:used:0"][1]));
  assert.deepEqual(timeWindowPoints(result["gpu:encode:0"],result["time:gpu:0"],600,60_000)
    .map(point=>point.startsSegment),[true,true]);
});
test("GPU adapter replacement or backwards clock resets attribution safely",()=>{
  const a=device(0,"old-adapter"), oldIds=new Map([[0,gpuIdentity(a)]]);
  const history=appendGpuHistory({},{capturedAt:10_000,devices:[a]},new Map());
  const b=device(0,"new-adapter",{utilizationPercent:75});
  const next=appendGpuHistory(history,{capturedAt:11_000,devices:[b]},oldIds);
  assert.deepEqual(next["gpu:0"],[75]);
  assert.deepEqual(next["time:gpu:0"],[11_000]);
  const rollback=appendGpuHistory(next,{capturedAt:9_000,devices:[b]},new Map([[0,gpuIdentity(b)]]));
  assert.deepEqual(rollback["gpu:0"],[75]);
  assert.deepEqual(rollback["time:gpu:0"],[9_000]);
});
test("removed devices are pruned without touching surviving GPU histories",()=>{
  const a=device(0,"a"),b=device(2,"b");
  const originals=appendGpuHistory({},{capturedAt:1_000,devices:[a,b]},new Map());
  const identities=new Map([[0,gpuIdentity(a)],[2,gpuIdentity(b)]]);
  const next=appendGpuHistory(originals,{capturedAt:2_000,devices:[b]},identities);
  assert(Object.keys(next).every(key=>!key.endsWith(":0")));
  assert.deepEqual(next["gpu:2"],[12,12]);
  assert.deepEqual(next["time:gpu:2"],[1_000,2_000]);
});
test("GPU history remains bounded over thousands of observations",()=>{
  const gpu=device(),identities=new Map([[0,gpuIdentity(gpu)]]);
  let current={};
  for(let n=0;n<2500;n++)current=appendGpuHistory(current,
    {capturedAt:1_000+n*1500,devices:[gpu]},identities);
  for(const [name,values] of Object.entries(current))assert.equal(values.length,GPU_HISTORY_LIMIT,name);
  assert.equal(current["time:gpu:0"].at(-1),1_000+2499*1500);
});
test("malformed timestamps cannot poison a GPU history time axis",()=>{
  const gpu=device();
  assert.deepEqual(appendGpuHistory({},{capturedAt:NaN,devices:[gpu]},new Map()),{});
  assert.deepEqual(appendGpuHistory({},{capturedAt:-123,devices:[gpu]},new Map()),{});
});
test("GPU engine graph preferences survive validation and reject malformed values",()=>{
  assert.deepEqual(DEFAULT_WORKSPACE.gpuGraphs,["utilization","memoryController","encoder","decoder"]);
  assert.deepEqual(sanitizeWorkspace({gpuGraphs:["decoder","encoder","utilization","memoryController"]}).gpuGraphs,
    ["decoder","encoder","utilization","memoryController"]);
  assert.deepEqual(sanitizeWorkspace({gpuGraphs:["decoder","constructor","utilization","x"]}).gpuGraphs,
    ["decoder","memoryController","utilization","decoder"]);
  assert.deepEqual(sanitizeWorkspace({gpuGraphs:["utilization"]}).gpuGraphs,DEFAULT_WORKSPACE.gpuGraphs);
});
