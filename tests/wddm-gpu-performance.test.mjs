import assert from "node:assert/strict";
import {test} from "node:test";
import {engineUtilization,appendWddmHistory,wddmResourceId,engineNodeHistoryKey,engineNodeInventory} from "../src/lib/wddm-gpu-history.ts";
import {resolveGpuAdapters} from "../src/lib/gpu-adapter-resolver.ts";
import {sanitizeWorkspace,DEFAULT_WORKSPACE} from "../src/lib/workspace-preferences.ts";

const win=(id="luid_0x00000000_0x00012345_phys_0",name="NVIDIA GeForce RTX 2060",engines=[
  {kind:"3D",index:0,utilizationPercent:10},
  {kind:"3D",index:1,utilizationPercent:35},
  {kind:"Copy",index:2,utilizationPercent:5},
])=>({id,luid:"0x00000000_0x00012345",physicalIndex:0,
  name,engines,dedicatedUsedBytes:1_500_000,sharedUsedBytes:250_000,committedBytes:1_750_000,
  dedicatedCapacityBytes:6_000_000,sharedCapacityBytes:64_000_000});
const nvml=(index=0,name="NVIDIA GeForce RTX 2060")=>({index,
  name,uuid:"gpu-"+index,utilizationPercent:40,memoryUsedBytes:2_000_000});
test("WDDM engine type reports busiest distinct physical engine, not sum across nodes",()=>{
  const adapter=win();
  assert.equal(engineUtilization(adapter,"3D"),35);
  assert.equal(engineUtilization(adapter,"copy"),5);
  assert.equal(engineUtilization(adapter,"VideoDecode"),null);
  assert.equal(engineUtilization(win("x","x",[{kind:"Video Decode",index:0,utilizationPercent:3}]),"VideoDecode"),3);
});
test("WDDM and NVIDIA adapters are joined only for unique exact descriptions",()=>{
  let pairs=resolveGpuAdapters([win()],[nvml()]);
  assert.equal(pairs.resolved[0].nvidia?.uuid,"gpu-0");
  assert.equal(pairs.unmatchedNvidia.length,0);
  pairs=resolveGpuAdapters([win("a"),win("b")],[nvml()]);
  assert.equal(pairs.resolved[0].nvidia,null);
  assert.equal(pairs.resolved[1].nvidia,null);
  assert.equal(pairs.unmatchedNvidia.length,1);
  pairs=resolveGpuAdapters([win("a",null)],[nvml()]);
  assert.equal(pairs.resolved[0].nvidia,null);
  pairs=resolveGpuAdapters([win("a","AMD Radeon")],[nvml()]);
  assert.equal(pairs.resolved[0].nvidia,null);
});
test("WDDM engine and dedicated/shared GPU memory use independent aligned timestamps",()=>{
  const adapter=win();
  let history=appendWddmHistory({}, {capturedAt:10_000,adapters:[adapter]});
  history=appendWddmHistory(history,{capturedAt:11_000,adapters:[{...adapter,
    engines:[{kind:"Copy",index:0,utilizationPercent:40}],
    dedicatedUsedBytes:null,sharedUsedBytes:900_000}]});
  const id=adapter.id;
  assert.deepEqual(history["time:wddm:"+id],[10_000,11_000]);
  assert.deepEqual(history["wddm:Copy:"+id],[5,40]);
  assert(Number.isNaN(history["wddm:3D:"+id][1]));
  assert(Number.isNaN(history["wddm:dedicated:"+id][1]));
  assert.deepEqual(history["wddm:shared:"+id],[250_000,900_000]);
});
test("WDDM device history rolls over and removes missing LUID generations",()=>{
  const original=win();
  let history=appendWddmHistory({},{capturedAt:10_000,adapters:[original]});
  history=appendWddmHistory(history,{capturedAt:11_000,adapters:[win("different")]});
  assert(!Object.keys(history).some(k=>k.endsWith(original.id)));
  assert(Object.keys(history).some(k=>k.endsWith("different")));
  assert.equal(wddmResourceId(original),"gpu:wddm:"+original.id);
});
test("zero shared usage remains an observed measurement with an independent DXGI capacity",()=>{
  const adapter={...win(),sharedUsedBytes:0};
  const history=appendWddmHistory({},{capturedAt:5_000,adapters:[adapter]});
  assert.deepEqual(history["wddm:shared:"+adapter.id],[0]);
  assert.equal(adapter.sharedCapacityBytes,64_000_000);
});
test("WDDM engine choices are durable but strict against malformed input",()=>{
  assert.deepEqual(DEFAULT_WORKSPACE.gpuWddmGraphs,["3D","Copy","VideoEncode","VideoDecode"]);
  assert.deepEqual(sanitizeWorkspace({gpuWddmGraphs:["Copy","VideoProcessing","3D","GDI Render"]}).gpuWddmGraphs,
    ["Copy","VideoProcessing","3D","GDI Render"]);
  assert.deepEqual(sanitizeWorkspace({gpuWddmGraphs:["<script>","","3D","bad\nengine"]}).gpuWddmGraphs,
    ["3D","Copy","3D","VideoDecode"]);
});
