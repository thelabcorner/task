// Read-only correlation of WDDM process allocation counter LUIDs to DXGI
// GetDesc1 adapters. DXGI describes ADAPTER identity and advertised capacity;
// neither this join nor process allocation subtotals measure physical VRAM
// residency, physical WDDM node topology, or compositor GPU usage.
import assert from "node:assert/strict";

const luidPattern=/^0x[0-9a-f]{8}_0x[0-9a-f]{8}$/;
const decimal=/^(?:0|[1-9][0-9]*)$/;
const MAX_U64=(1n<<64n)-1n;
const numericFields=["vendorId","deviceId","subSystemId","revision","flags"];
const memoryFields=["dedicatedVideoCapacityBytes",
  "dedicatedSystemCapacityBytes","sharedSystemCapacityBytes"];

function checkCensus(census){
  assert.equal(census?.schema,"task-composition-dxgi-census-v1",
    "Missing native DXGI adapter provenance");
  assert.equal(census.source,
    "IDXGIFactory1::EnumAdapters1 / IDXGIAdapter1::GetDesc1",
    "Unrecognized DXGI identity source");
  assert(Number.isFinite(Date.parse(census.capturedUtc)),
    "DXGI identity has no valid capture time");
  assert(Array.isArray(census.adapters)&&census.adapters.length>0&&
    census.adapters.length<=64,"DXGI adapter census is empty or unbounded");
  const seen=new Set();
  return census.adapters.map((adapter,i)=>{
    assert.equal(adapter.dxgiOrdinal,i,
      "DXGI adapter ordinals must be sequential as enumerated");
    assert(typeof adapter.adapterLuid==="string"&&
      luidPattern.test(adapter.adapterLuid),
    "DXGI LUID must be the exact high/low unsigned 32-bit hex pair");
    assert(!seen.has(adapter.adapterLuid),"Duplicate DXGI adapter LUID");
    seen.add(adapter.adapterLuid);
    assert(typeof adapter.description==="string"&&
      adapter.description.trim()&&adapter.description.length<=256,
    "DXGI description must be present and bounded");
    for(const field of numericFields)
      assert(Number.isSafeInteger(adapter[field])&&
        adapter[field]>=0&&adapter[field]<=0xffffffff,
      "DXGI "+field+" is not an unsigned 32-bit number");
    for(const field of memoryFields){
      const value=adapter[field];
      assert(typeof value==="string"&&decimal.test(value)&&
        BigInt(value)<=MAX_U64,"DXGI "+field+" must be an exact u64 string");
    }
    return {...adapter};
  });
}

export function qualifyGpuDxgiMapping(before,after,phases,{counterSource="gpuMemory"}={}){
  assert(counterSource==="gpuMemory"||counterSource==="gpuEngine",
    "Unrecognized WDDM source kind cannot be qualified");
  const first=checkCensus(before);
  const last=checkCensus(after);
  assert.deepEqual(last,first,
    "DXGI adapter set or identity/capacity changed across diagnostic windows");
  assert(Array.isArray(phases)&&phases.length>0,
    "No measured GPU phases to join");
  const beforeTime=Date.parse(before.capturedUtc);
  const afterTime=Date.parse(after.capturedUtc);
  assert(afterTime>beforeTime,"DXGI census temporal order invalid");
  const earliest=Math.min(...phases.map(phase=>Date.parse(phase.measuredStart)));
  const latest=Math.max(...phases.map(phase=>Date.parse(phase.measuredEnd)));
  assert(Number.isFinite(earliest)&&Number.isFinite(latest)&&latest>earliest,
    "Measured GPU phase time boundaries are absent");
  assert(beforeTime<=earliest&&latest<=afterTime,
    "Adapter identity was not observed on both sides of all WDDM samples");
  const censusByLuid=new Map(first.map(adapter=>[adapter.adapterLuid,adapter]));
  const counterKeys=new Set();
  for(const phase of phases){
    const source=phase[counterSource];
    assert(source&&typeof source.perCounterAdapter==="object"&&
      source.measuredPolls>0,
    "GPU phase did not provide measured adapter-qualified WDDM counters");
    for(const key of Object.keys(source.perCounterAdapter))counterKeys.add(key);
  }
  assert(counterKeys.size>0,"No GPU process allocation adapter keys measured");
  const counterAdapters=[...counterKeys].sort().map(key=>{
    const match=/^(0x[0-9a-f]{8}_0x[0-9a-f]{8})\/phys_(0|[1-9][0-9]*)$/.exec(key);
    assert(match,"Counter adapter key lacks exact LUID and physical index");
    const physicalIndex=Number(match[2]);
    assert(Number.isSafeInteger(physicalIndex),
      "WDDM counter physical-index qualifier exceeds safe integer range");
    const adapter=censusByLuid.get(match[1]);
    assert(adapter, "WDDM allocation adapter LUID missing from both DXGI censuses: "+match[1]);
    return {
      counterKey:key,adapterLuid:match[1],counterPhysicalIndex:physicalIndex,
      dxgiOrdinal:adapter.dxgiOrdinal,
      dxgiDescription:adapter.description,
      vendorId:adapter.vendorId,deviceId:adapter.deviceId,
      dedicatedVideoCapacityBytes:adapter.dedicatedVideoCapacityBytes,
      sharedSystemCapacityBytes:adapter.sharedSystemCapacityBytes,
    };
  });
  return {
    qualification:"exact-DXGI-adapter-LUID-mapped",
    counterSource,
    source:"Independent DXGI GetDesc1 LUID census before and after live WDDM observation",
    beforeCapturedUtc:before.capturedUtc,
    afterCapturedUtc:after.capturedUtc,
    adapterCount:first.length,
    counterAdapterCount:counterAdapters.length,
    dxgiAdapters:first,
    matchedCounterAdapters:counterAdapters,
    limits:"Adapter identity only. phys_N is a counter qualifier, NOT proved DXGI ordinal or node mapping. DXGI capacity is not usage. WDDM memory counters are not physical VRAM residency; WDDM per-process engine utilization is not additive device utilization or GPU frame-present timing.",
  };
}
