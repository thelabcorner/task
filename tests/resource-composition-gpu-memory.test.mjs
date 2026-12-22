import {test} from "node:test";
import assert from "node:assert/strict";
import {summarizeGpuMemoryPhase} from "../scripts/composition-gpu-memory.mjs";

const MB=1024*1024;
const stage={measuredStart:"2026-12-01T12:00:00.000Z",
  measuredEnd:"2026-12-01T12:00:30.000Z"};
const roles=new Map([["17/123456","renderer"],["19/654321","gpu-process"],
  ["20/777777","unknown-webview2"]]);
const cell=(pid,birthFiletime,dedicatedBytes,sharedBytes,adapterLuid="0x00000000_0x00001234")=>({
  pid,birthFiletime,adapterLuid,physicalIndex:0,
  dedicatedBytes,sharedBytes,duplicateCounters:0,
});
const observation=(state,cells,time="2026-12-01T12:00:04.000Z")=>({
  gpuMemory:{state,cells,timestampUtc:time,incompleteCells:0,unqualifiedCounters:0},
});

test("qualified GPU per-role data is adapter-qualified and not Win32 private commit",()=>{
  const summary=summarizeGpuMemoryPhase([
    observation("measured",[cell(17,"123456",10*MB,6*MB),
      cell(19,"654321",30*MB,5*MB)]),
    observation("measured",[cell(17,"123456",12*MB,6*MB),
      cell(19,"654321",30*MB,5*MB)]),
  ],roles,stage);
  assert.equal(summary.pollCount,2);
  assert.equal(summary.measuredPolls,2);
  assert.equal(summary.qualifiedCells,4);
  assert.equal(summary.perRole.renderer.dedicatedUsageMiB.p50,10);
  assert.equal(summary.perRole["gpu-process"].dedicatedUsageMiB.p50,30);
  assert.equal(summary.reportedProcessAllocationSubtotalMiB.dedicatedUsageMiB.p50,40);
  assert.equal(summary.perCounterAdapter["0x00000000_0x00001234/phys_0"].dedicatedUsageMiB.count,2);
});

test("absent, inaccessible and unmeasured counter instances never become measured zero",()=>{
  const summary=summarizeGpuMemoryPhase([
    {gpuMemory:null},
    observation("unavailable",[]),
    observation("no-qualified-family-counters",[],"2026-12-01T12:00:06.000Z"),
    observation("measured",[cell(17,"123456",0,0)],"2026-12-01T12:00:08.000Z"),
    observation("measured",[cell(17,"123456",100,0)],"2026-12-01T12:01:00.000Z"),
  ],roles,stage);
  assert.equal(summary.pollCount,3);
  assert.equal(summary.measuredPolls,1);
  assert.equal(summary.unavailablePolls,1);
  assert.equal(summary.noFamilyCountersPolls,1);
  assert.equal(summary.perRole.renderer.dedicatedUsageMiB.p50,0);
  assert.equal(summary.perRole["gpu-process"].dedicatedUsageMiB.count,0);
});

test("recycled PID or missing exact-birth role is rejected",()=>{
  assert.throws(()=>summarizeGpuMemoryPhase([
    observation("measured",[cell(17,"999999",10*MB,0)]),
  ],roles,stage),/unqualified PID generation/);
});

test("duplicate instance and duplicate metric may not be added to a sum",()=>{
  assert.throws(()=>summarizeGpuMemoryPhase([
    observation("measured",[cell(17,"123456",1,0),cell(17,"123456",1,0)]),
  ],roles,stage),/Duplicate qualified WDDM instance/);
  assert.throws(()=>summarizeGpuMemoryPhase([
    observation("measured",[{...cell(17,"123456",1,0),duplicateCounters:1}]),
  ],roles,stage),/duplicated process/);
});

test("invalid negative, fractional or unsafe WDDM measurements fail closed",()=>{
  for(const value of [-1,0.5,Number.MAX_SAFE_INTEGER+1,Infinity,NaN]){
    assert.throws(()=>summarizeGpuMemoryPhase([
      observation("measured",[cell(17,"123456",value,0)]),
    ],roles,stage),/exact integers/);
  }
});

test("unknown WebView2 process role is retained separately, never assigned to GPU renderer",()=>{
  const summary=summarizeGpuMemoryPhase([
    observation("measured",[cell(20,"777777",7*MB,1*MB)]),
  ],roles,stage);
  assert.equal(summary.perRole["unknown-webview2"].dedicatedUsageMiB.p50,7);
  assert.equal(summary.perRole.renderer.dedicatedUsageMiB.count,0);
  assert.equal(summary.perRole["gpu-process"].dedicatedUsageMiB.count,0);
});

test("distinct counter adapter LUIDs cannot be silently merged into one adapter",()=>{
  const summary=summarizeGpuMemoryPhase([
    observation("measured",[cell(17,"123456",2*MB,0,"0x00000000_0x00001234"),
      cell(17,"123456",3*MB,0,"0x00000000_0x00005678")]),
  ],roles,stage);
  assert.equal(Object.keys(summary.perCounterAdapter).length,2);
  assert.equal(summary.reportedProcessAllocationSubtotalMiB.dedicatedUsageMiB.p50,5);
});
