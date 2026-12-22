import {test} from "node:test";
import assert from "node:assert/strict";
import {qualifyGpuDxgiMapping} from "../scripts/composition-gpu-adapter-mapping.mjs";

const A="0x00000000_0x00012441";
const B="0x00000000_0x0001c475";
const MB="6244270080";
const makeAdapter=(adapterLuid,dxgiOrdinal,description="NVIDIA GeForce RTX 2060")=>({
  adapterLuid,dxgiOrdinal,description,
  vendorId:4318,deviceId:7944,subSystemId:928322658,revision:161,
  flags:0,dedicatedVideoCapacityBytes:MB,dedicatedSystemCapacityBytes:"0",
  sharedSystemCapacityBytes:"68666814464",
});
const adapters=[makeAdapter(A,0),makeAdapter(B,1)];
const census=(capturedUtc,items=adapters)=>({
  schema:"task-composition-dxgi-census-v1",
  source:"IDXGIFactory1::EnumAdapters1 / IDXGIAdapter1::GetDesc1",
  capturedUtc,adapters:items,
});
const before=()=>census("2026-12-01T12:00:00.000Z");
const after=()=>census("2026-12-01T12:01:00.000Z");
const phase=(keys=[A+"/phys_0"])=>({
  measuredStart:"2026-12-01T12:00:10.000Z",
  measuredEnd:"2026-12-01T12:00:40.000Z",
  gpuMemory:{measuredPolls:12,perCounterAdapter:Object.fromEntries(
    keys.map(key=>[key,{dedicatedUsageMiB:{count:12,p50:180}}]))},
});

test("exact LUID mapping distinguishes two identical-model graphics adapters",()=>{
  const joined=qualifyGpuDxgiMapping(before(),after(),[phase([A+"/phys_0",B+"/phys_1"])]);
  assert.equal(joined.qualification,"exact-DXGI-adapter-LUID-mapped");
  assert.equal(joined.adapterCount,2);
  assert.equal(joined.counterAdapterCount,2);
  assert.equal(joined.matchedCounterAdapters[0].dxgiOrdinal,0);
  assert.equal(joined.matchedCounterAdapters[1].dxgiOrdinal,1);
  assert.equal(joined.matchedCounterAdapters[0].dxgiDescription,
    joined.matchedCounterAdapters[1].dxgiDescription);
  assert.equal(joined.matchedCounterAdapters[1].counterPhysicalIndex,1);
  assert.equal(joined.matchedCounterAdapters[1].dedicatedVideoCapacityBytes,MB);
});

test("DXGI adapter may have no GPU process counter; absence does not imply zero",()=>{
  const joined=qualifyGpuDxgiMapping(before(),after(),[phase()]);
  assert.equal(joined.adapterCount,2);
  assert.equal(joined.counterAdapterCount,1);
  assert.equal(joined.matchedCounterAdapters[0].counterKey,A+"/phys_0");
});

test("WDDM LUID missing from DXGI census is never attributed to a similar model",()=>{
  assert.throws(()=>qualifyGpuDxgiMapping(before(),after(),
    [phase(["0x00000000_0x12345678/phys_0"])]),/missing from both DXGI/);
});

test("two bookend DXGI scans must agree on exact LUID and device identity",()=>{
  assert.throws(()=>qualifyGpuDxgiMapping(before(),census("2026-12-01T12:01:00.000Z",
    [makeAdapter(A,0),makeAdapter("0x00000000_0x99999999",1)]),[phase()]),/changed/);
  assert.throws(()=>qualifyGpuDxgiMapping(before(),census("2026-12-01T12:01:00.000Z",
    [makeAdapter(A,0),makeAdapter(B,1,"Different device")]),[phase()]),/changed/);
});

test("invalid duplicate LUID, malformed LUID and skipped ordinals fail closed",()=>{
  assert.throws(()=>qualifyGpuDxgiMapping(
    census(before().capturedUtc,[makeAdapter(A,0),makeAdapter(A,1)]),after(),[phase()]),
  /Duplicate DXGI/);
  assert.throws(()=>qualifyGpuDxgiMapping(
    census(before().capturedUtc,[makeAdapter("0x0_0x1",0)]),after(),[phase()]),
  /exact high\/low/);
  assert.throws(()=>qualifyGpuDxgiMapping(
    census(before().capturedUtc,[makeAdapter(A,2)]),after(),[phase()]),
  /sequential/);
});

test("capacity preserves lossless unsigned 64-bit byte strings",()=>{
  const overSafe=makeAdapter(A,0);
  overSafe.dedicatedVideoCapacityBytes="18446744073709551615";
  const cBefore=census(before().capturedUtc,[overSafe]);
  const cAfter=census(after().capturedUtc,[overSafe]);
  assert.equal(qualifyGpuDxgiMapping(cBefore,cAfter,[phase()])
    .matchedCounterAdapters[0].dedicatedVideoCapacityBytes,
  "18446744073709551615");
  for(const bad of ["-1","12.5","01","18446744073709551616",1.23]){
    const invalid={...overSafe,dedicatedVideoCapacityBytes:bad};
    assert.throws(()=>qualifyGpuDxgiMapping(census(before().capturedUtc,[invalid]),
      cAfter,[phase()]),/exact u64 string/);
  }
});

test("both DXGI censuses must bracket all measured GPU windows",()=>{
  assert.throws(()=>qualifyGpuDxgiMapping(
    census("2026-12-01T12:00:20.000Z"),after(),[phase()]),/both sides/);
  assert.throws(()=>qualifyGpuDxgiMapping(
    before(),census("2026-12-01T12:00:39.000Z"),[phase()]),/both sides/);
});

test("counter physical index is retained without conflating it with DXGI ordinal",()=>{
  const joined=qualifyGpuDxgiMapping(before(),after(),[phase([B+"/phys_0"])]);
  assert.equal(joined.matchedCounterAdapters[0].dxgiOrdinal,1);
  assert.equal(joined.matchedCounterAdapters[0].counterPhysicalIndex,0);
  assert.match(joined.limits,/NOT proved DXGI ordinal/);
});

test("invalid or unavailable WDDM evidence cannot become a verified mapping",()=>{
  assert.throws(()=>qualifyGpuDxgiMapping(before(),after(),
    [{...phase(),gpuMemory:{measuredPolls:0,perCounterAdapter:{}}}]),/measured adapter-qualified/);
  assert.throws(()=>qualifyGpuDxgiMapping(before(),after(),[phase([A+"/phys_-1"])]),
    /exact LUID and physical index/);
});
