import {test} from "node:test";
import assert from "node:assert/strict";
import {summarizeGpuEnginePhase} from "../scripts/composition-gpu-engines.mjs";
import {qualifyGpuDxgiMapping} from "../scripts/composition-gpu-adapter-mapping.mjs";

const A="0x00000000_0x00012441";
const B="0x00000000_0x0001c475";
const stage={measuredStart:"2026-12-01T12:00:00.000Z",
  measuredEnd:"2026-12-01T12:00:30.000Z"};
const roles=new Map([["17/123456","renderer"],["19/654321","gpu-process"],
  ["20/777777","unknown-webview2"]]);
const cell=(pid,birthFiletime,engineIndex,utilizationPct,
  adapterLuid=A,engineType="3d",physicalIndex=0)=>({
    pid,birthFiletime,engineIndex,utilizationPct,adapterLuid,engineType,
    physicalIndex,
});
const poll=(state,cells,at="2026-12-01T12:00:04.000Z")=>({
  gpuEngine:{state,cells,timestampUtc:at,duplicateEngineInstances:0,
    unqualifiedCounters:0},
});
const adapter=(adapterLuid,dxgiOrdinal)=>({
  adapterLuid,dxgiOrdinal,description:"NVIDIA GeForce RTX 2060",
  vendorId:4318,deviceId:7944,subSystemId:928322658,
  revision:161,flags:0,dedicatedVideoCapacityBytes:"6244270080",
  dedicatedSystemCapacityBytes:"0",sharedSystemCapacityBytes:"68666814464",
});
const census=time=>({
  schema:"task-composition-dxgi-census-v1",
  source:"IDXGIFactory1::EnumAdapters1 / IDXGIAdapter1::GetDesc1",
  capturedUtc:time,adapters:[adapter(A,0),adapter(B,1)],
});

test("GPU Engine analysis uses busiest process-engine, not sum across engines or processes",()=>{
  const phase=summarizeGpuEnginePhase([
    poll("measured",[cell(17,"123456",0,60),cell(17,"123456",1,40),
      cell(19,"654321",0,70)]),
    poll("measured",[cell(17,"123456",0,20),cell(19,"654321",0,80)],
      "2026-12-01T12:00:08.000Z"),
  ],roles,stage);
  assert.equal(phase.pollCount,2);
  assert.equal(phase.measuredPolls,2);
  assert.equal(phase.qualifiedCells,5);
  assert.equal(phase.perRole.renderer.p50,20);
  assert.equal(phase.perRole["gpu-process"].p50,70);
  assert.equal(phase.perCounterAdapter[A+"/phys_0"].p50,70);
  assert.equal(phase.perCounterAdapter[A+"/phys_0"].max,80);
  assert.match(phase.interpretation,/not aggregate GPU/);
});

test("no-process GPU engine counter is unknown, real qualified 0 is measured zero",()=>{
  const phase=summarizeGpuEnginePhase([
    {gpuEngine:null},
    poll("unavailable",[]),
    poll("no-qualified-family-counters",[],"2026-12-01T12:00:06.000Z"),
    poll("measured",[cell(19,"654321",0,0)],"2026-12-01T12:00:10.000Z"),
  ],roles,stage);
  assert.equal(phase.pollCount,3);
  assert.equal(phase.measuredPolls,1);
  assert.equal(phase.unavailablePolls,1);
  assert.equal(phase.noFamilyCountersPolls,1);
  assert.equal(phase.perRole["gpu-process"].p50,0);
  assert.equal(phase.perRole.renderer.count,0);
});

test("recycled PID with different FILETIME never joins GPU evidence",()=>{
  assert.throws(()=>summarizeGpuEnginePhase([
    poll("measured",[cell(19,"999999",0,10)]),
  ],roles,stage),/unverified\/recycled/);
});

test("multiple GPU adapters of the same model remain distinct by LUID",()=>{
  const summary=summarizeGpuEnginePhase([poll("measured",[
    cell(19,"654321",0,15,A,"3d"),
    cell(19,"654321",0,50,B,"3d"),
  ])],roles,stage);
  assert.equal(Object.keys(summary.perCounterAdapter).length,2);
  assert.equal(summary.perRole["gpu-process"].max,50);
  const joined=qualifyGpuDxgiMapping(
    census("2026-12-01T11:59:50.000Z"),
    census("2026-12-01T12:01:00.000Z"),
    [{...stage,gpuEngine:summary}],{counterSource:"gpuEngine"});
  assert.equal(joined.counterSource,"gpuEngine");
  assert.equal(joined.matchedCounterAdapters[0].adapterLuid,A);
  assert.equal(joined.matchedCounterAdapters[1].adapterLuid,B);
  assert.equal(joined.matchedCounterAdapters[1].dxgiOrdinal,1);
});

test("unknown renderer role is reported, never misclassified as GPU process",()=>{
  const phase=summarizeGpuEnginePhase([
    poll("measured",[cell(20,"777777",2,45)]),
  ],roles,stage);
  assert.equal(phase.unknownRoleCells,1);
  assert.equal(phase.perRole["unknown-webview2"].p50,45);
  assert.equal(phase.perRole["gpu-process"].count,0);
});

test("per-poll duplicate GPU engine identity is rejected instead of summed",()=>{
  assert.throws(()=>summarizeGpuEnginePhase([
    poll("measured",[cell(17,"123456",0,10),cell(17,"123456",0,20)]),
  ],roles,stage),/Duplicate WDDM process-engine/);
  const p=poll("measured",[cell(17,"123456",0,10)]);
  p.gpuEngine.duplicateEngineInstances=1;
  assert.equal(summarizeGpuEnginePhase([p],roles,stage).duplicateEngineInstances,1);
});

test("invalid engine source values or unsafe identities fail closed",()=>{
  for(const percent of [-0.1,100.1,NaN,Infinity,"10"]){
    assert.throws(()=>summarizeGpuEnginePhase(
      [poll("measured",[cell(17,"123456",0,percent)])],
      roles,stage),/utilization/);
  }
  for(const changed of [
    {...cell(17,"123456",0,10),engineIndex:-1},
    {...cell(17,"123456",0,10),adapterLuid:"0x0_0x0123"},
    {...cell(17,"123456",0,10),engineType:""},
  ])assert.throws(()=>summarizeGpuEnginePhase(
    [poll("measured",[changed])],roles,stage));
});

test("GPU Engine absence and unavailable states reject fabricated measured data",()=>{
  assert.throws(()=>summarizeGpuEnginePhase(
    [poll("unavailable",[cell(19,"654321",0,0)])],roles,stage),
    /Unavailable source/);
  assert.throws(()=>summarizeGpuEnginePhase(
    [poll("no-qualified-family-counters",[cell(19,"654321",0,0)])],
    roles,stage),/No-qualified-counter/);
});

test("time alignment excludes stale WDDM polls and missing sources",()=>{
  const phase=summarizeGpuEnginePhase([
    poll("measured",[cell(19,"654321",0,95)],"2026-12-01T12:01:00.000Z"),
    poll("measured",[cell(19,"654321",0,25)],"2026-12-01T12:00:10.000Z"),
    {gpuEngine:null},
  ],roles,stage);
  assert.equal(phase.pollCount,1);
  assert.equal(phase.perRole["gpu-process"].p50,25);
});

test("unknown LUID from engine counter cannot be attributed to available DXGI adapters",()=>{
  const summary=summarizeGpuEnginePhase([
    poll("measured",[cell(19,"654321",0,12,"0x00000000_0x12345678")]),
  ],roles,stage);
  assert.throws(()=>qualifyGpuDxgiMapping(
    census("2026-12-01T11:59:50.000Z"),census("2026-12-01T12:01:00.000Z"),
    [{...stage,gpuEngine:summary}],{counterSource:"gpuEngine"}),
  /missing from both DXGI/);
});

test("GPU Engine count cannot be substituted with GPU memory data or unknown source",()=>{
  assert.throws(()=>qualifyGpuDxgiMapping(
    census("2026-12-01T11:59:50.000Z"),census("2026-12-01T12:01:00.000Z"),
    [{...stage,gpuMemory:{measuredPolls:5,perCounterAdapter:{[A+"/phys_0"]:{}}}}],
    {counterSource:"gpuEngine"}),/measured adapter-qualified/);
  assert.throws(()=>qualifyGpuDxgiMapping(
    census("2026-12-01T11:59:50.000Z"),census("2026-12-01T12:01:00.000Z"),
    [{...stage,gpuEngine:{measuredPolls:5,perCounterAdapter:{[A+"/phys_0"]:{}}}}],
    {counterSource:"what"}),/Unrecognized WDDM/);
});
