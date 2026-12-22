import assert from "node:assert/strict";
import {test} from "node:test";
import {appendWddmHistory, engineNodeHistoryKey, engineNodeInventory, engineUtilization} from "../src/lib/wddm-gpu-history.ts";
import {cpuTileLayout, cpuTileRect} from "../src/lib/cpu-tile-layout.ts";
import {DEFAULT_WORKSPACE, sanitizeWorkspace} from "../src/lib/workspace-preferences.ts";

const gpu=(engines, id="luid_0x00000000_0x000130CB_phys_0")=>({
  id,luid:"0x00000000_0x000130CB",physicalIndex:0,
  name:"NVIDIA GeForce RTX 2060",engines,
  dedicatedUsedBytes:1000,sharedUsedBytes:500,committedBytes:2000,
  dedicatedCapacityBytes:6000,sharedCapacityBytes:64000,
});
const sample=(old,time,device,limit)=>appendWddmHistory(old,
  {capturedAt:time,adapters:[device]},limit);
test("all physical GPU nodes remain separate, including independently indexed Copy engines",()=>{
  const engines=[
    {kind:"Copy",index:9,utilizationPercent:18},
    {kind:"Copy",index:3,utilizationPercent:2},
    {kind:"3D",index:0,utilizationPercent:21},
    {kind:"VideoDecode",index:2,utilizationPercent:5},
  ];
  const adapter=gpu(engines),history=sample({},1000,adapter);
  const nodes=engineNodeInventory(adapter,history);
  assert.deepEqual(nodes.map(n=>n.index),[0,2,3,9]);
  assert.deepEqual(history[engineNodeHistoryKey(adapter.id,engines[0])],[18]);
  assert.deepEqual(history[engineNodeHistoryKey(adapter.id,engines[1])],[2]);
  assert.equal(engineUtilization(adapter,"Copy"),18,"Four graphs remains busiest-node mode");
  assert.notEqual(engineNodeHistoryKey(adapter.id,engines[0]),
    engineNodeHistoryKey(adapter.id,engines[1]));
});
test("intermittently missing GPU nodes create gaps, not zeroes or jumping tiles",()=>{
  const engine={kind:"Copy",index:9,utilizationPercent:25};
  const adapter=gpu([engine]),key=engineNodeHistoryKey(adapter.id,engine);
  let history=sample({},1000,adapter);
  history=sample(history,2500,gpu([]));
  assert.deepEqual(history["time:wddm:"+adapter.id],[1000,2500]);
  assert.equal(history[key][0],25);
  assert(Number.isNaN(history[key][1]));
  assert.deepEqual(engineNodeInventory(gpu([]),history),[{index:9,kind:"Copy"}]);
  history=sample(history,4000,gpu([{...engine,utilizationPercent:0}]));
  assert.deepEqual(history[key].map(n=>Number.isNaN(n)?"gap":n),[25,"gap",0]);
});
test("new GPU engines pad prior timestamps; absent engines expire after history limit",()=>{
  const first={kind:"3D",index:0,utilizationPercent:20};
  const next={kind:"Security_1",index:13,utilizationPercent:7};
  let history=sample({},1000,gpu([first]),4);
  history=sample(history,2500,gpu([first]),4);
  history=sample(history,4000,gpu([next]),4);
  const key=engineNodeHistoryKey(gpu([]).id,next);
  assert.deepEqual(history[key].map(v=>Number.isNaN(v)?"gap":v),["gap","gap",7]);
  history=sample(history,5500,gpu([]),4);
  assert.deepEqual(engineNodeInventory(gpu([]),history).map(e=>e.index),[0,13]);
  history=sample(history,7000,gpu([]),4);
  history=sample(history,8500,gpu([]),4);
  assert(!engineNodeInventory(gpu([]),history).some(e=>e.index===0));
  history=sample(history,10000,gpu([]),4);
  assert.deepEqual(engineNodeInventory(gpu([]),history),[]);
});
test("GPU LUID replacement prunes old node histories, not only the type graphs",()=>{
  const first=gpu([{kind:"Copy",index:9,utilizationPercent:12}]);
  const second=gpu([{kind:"3D",index:0,utilizationPercent:2}],
    "luid_0x00000000_0x00099999_phys_0");
  let history=sample({},1000,first);
  history=sample(history,2500,second);
  assert(!Object.keys(history).some(key=>key.endsWith(":"+first.id)));
  assert.deepEqual(engineNodeInventory(second,history),[{index:0,kind:"3D"}]);
});
test("GPU engine inventory rejects malformed keys and preserves chronological identity",()=>{
  const adapter=gpu([{kind:"Copy",index:7,utilizationPercent:0}]);
  const history={
    [engineNodeHistoryKey(adapter.id,{index:2,kind:"VideoDecode"})]:[3],
    ["wddm:node:constructor:Bad:"+adapter.id]:[20],
    ["wddm:node:-1:Copy:"+adapter.id]:[20],
    ["wddm:node:07:Copy:"+adapter.id]:[20],
    ["wddm:node:2:<script>:"+adapter.id]:[20],
  };
  assert.deepEqual(engineNodeInventory(adapter,history),[
    {index:2,kind:"VideoDecode"},{index:7,kind:"Copy"},
  ]);
});
test("GPU all-engines matrix uses identical independent X/Y layout as logical CPUs",()=>{
  for(const count of [1,3,14,25,64,128]){
    const grid=cpuTileLayout(count,1060,560);
    assert.equal(grid.rows,Math.ceil(Math.sqrt(count)));
    assert.equal(grid.columns,grid.rows);
    assert(Math.abs(grid.width-1060)<1e-6);
    for(let i=0;i<count;i++){
      const rect=cpuTileRect(grid,i);
      assert(rect.x>=0&&rect.x+rect.width<=1060);
    }
  }
});
test("clock rollback resets physical engine timelines instead of leaving ghost nodes",()=>{
  const oldNode=gpu([{kind:"Copy",index:9,utilizationPercent:40}]);
  const fresh=gpu([{kind:"3D",index:0,utilizationPercent:2}]);
  let history=sample({},5000,oldNode);
  history=sample(history,6500,oldNode);
  history=sample(history,3000,fresh);
  assert.deepEqual(history["time:wddm:"+fresh.id],[3000]);
  assert.deepEqual(engineNodeInventory(fresh,history),[{index:0,kind:"3D"}]);
});
test("four-graph historical types remain timestamp aligned when a type arrives late",()=>{
  const first=gpu([{kind:"3D",index:0,utilizationPercent:7}]);
  const later=gpu([{kind:"VR",index:8,utilizationPercent:15}]);
  let history=sample({},1000,first);
  history=sample(history,2500,first);
  history=sample(history,4000,later);
  const typeKey="wddm:VR:"+first.id;
  assert.deepEqual(history[typeKey].map(v=>Number.isNaN(v)?"gap":v),["gap","gap",15]);
  history=sample(history,5500,first);
  assert(Number.isNaN(history[typeKey][3]));
});
test("persistent all-engines choice does not alter the CPU layout",()=>{
  assert.equal(DEFAULT_WORKSPACE.gpuWddmLayout,"overall");
  const parsed=sanitizeWorkspace({gpuWddmLayout:"all",performanceMode:"logical"});
  assert.equal(parsed.gpuWddmLayout,"all");
  assert.equal(parsed.performanceMode,"logical");
  assert.equal(sanitizeWorkspace({gpuWddmLayout:"unknown"}).gpuWddmLayout,"overall");
});
