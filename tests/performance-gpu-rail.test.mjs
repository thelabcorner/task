import assert from "node:assert/strict";
import {test} from "node:test";
import {gpuRailReading} from "../src/lib/performance-gpu-rail.ts";
const windows=(engines=[])=>({id:"gpuA",engines:engines.map(utilizationPercent=>({utilizationPercent}))});
const vendor={index:2,utilizationPercent:91};
const histories={
  "wddm:overall-proxy:gpuA":[5,40],
  "time:wddm:gpuA":[1000,2500],
  "gpu:2":[40,91],
  "time:gpu:2":[1200,3200],
};
test("Windows WDDM scheduler load beats divergent NVIDIA vendor aggregate",()=>{
  const r=gpuRailReading(windows([5,40]),vendor,histories);
  assert.equal(r.value,40);
  assert.equal(r.source,"Windows WDDM");
  assert.deepEqual(r.values,[5,40]);
  assert.deepEqual(r.timestamps,[1000,2500]);
});
test("Busiest WDDM physical engine, not sum or average, defines Task Manager parity",()=>{
  assert.equal(gpuRailReading(windows([10,85,30]),vendor,histories).value,85);
  assert.equal(gpuRailReading(windows([10,0]),vendor,histories).value,10);
});
test("When WDDM genuinely unavailable, NVIDIA load is expressly labeled fallback",()=>{
  const r=gpuRailReading(windows([]),vendor,histories);
  assert.equal(r.value,91);
  assert.equal(r.source,"NVIDIA NVML fallback");
  assert.deepEqual(r.values,[40,91]);
});
test("Invalid WDDM and vendor readings remain unavailable, never 0",()=>{
  const r=gpuRailReading(windows([Number.NaN]),{index:2,utilizationPercent:null},histories);
  assert.equal(r.value,null);
  assert.equal(r.source,"unavailable");
  assert.deepEqual(r.values,[]);
});
test("WDDM zero is an observed idle reading and must not yield to NVIDIA activity",()=>{
  const r=gpuRailReading(windows([0]),vendor,histories);
  assert.equal(r.value,0);
  assert.equal(r.source,"Windows WDDM");
});
