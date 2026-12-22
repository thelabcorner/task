// Identity-qualified, read-only WDDM GPU Engine diagnostics for a test-owned
// WebView2 process family. Engine percentages are per scheduling engine.
// We report the largest *process engine* per observed phase, NOT additive
// device-wide GPU %, frame-present timing, or physical VRAM residency.
import assert from "node:assert/strict";

const luidPattern=/^0x[0-9a-f]{8}_0x[0-9a-f]{8}$/;
const birthPattern=/^(?:0|[1-9][0-9]*)$/;
const engineTypePattern=/^[a-z0-9_-]{1,64}$/;
const roleNames=["diagnostic-host","renderer","gpu-process","browser",
  "utility","crashpad","other-webview2","unknown-webview2","other-descendant"];
const quantiles=values=>{
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  if(!sorted.length)return {count:0};
  const at=p=>Math.round(sorted[Math.floor((sorted.length-1)*p)]*1000)/1000;
  return {count:sorted.length,p50:at(.5),p95:at(.95),p99:at(.99),max:at(1)};
};
function validateEngineCell(c){
  assert(Number.isInteger(c.pid)&&c.pid>0&&c.pid<=0xffffffff,
    "WDDM engine PID must be a valid positive u32");
  assert(typeof c.birthFiletime==="string"&&birthPattern.test(c.birthFiletime),
    "WDDM engine member needs exact unsigned birth");
  assert(typeof c.adapterLuid==="string"&&luidPattern.test(c.adapterLuid),
    "WDDM engine must carry exact two-part adapter LUID");
  for(const key of ["physicalIndex","engineIndex"])
    assert(Number.isSafeInteger(c[key])&&c[key]>=0&&c[key]<=0xffffffff,
      "WDDM engine "+key+" must be a valid nonnegative u32");
  assert(typeof c.engineType==="string"&&engineTypePattern.test(c.engineType),
    "WDDM engine type must be a normalized nonempty token");
  assert(Number.isFinite(c.utilizationPct)&&c.utilizationPct>=0&&
    c.utilizationPct<=100,"WDDM engine utilization must be 0–100% per engine");
}

export function summarizeGpuEnginePhase(samples,roles,stage){
  const start=Date.parse(stage.measuredStart);
  const end=Date.parse(stage.measuredEnd);
  assert(Number.isFinite(start)&&Number.isFinite(end)&&end>start,
    "WDDM engine phase boundaries missing or invalid");
  const byRole=new Map(roleNames.map(role=>[role,[]]));
  const byAdapter=new Map();
  const byEngineType=new Map();
  let pollCount=0,measuredPolls=0,unavailablePolls=0;
  let noFamilyCountersPolls=0,qualifiedCells=0;
  let duplicateEngineInstances=0,unqualifiedCounters=0,unknownRoleCells=0;
  for(const row of samples){
    const source=row.gpuEngine;
    if(source==null)continue;
    const at=Date.parse(source.timestampUtc);
    if(!Number.isFinite(at)||at<start||at>end)continue;
    pollCount++;
    assert(Number.isSafeInteger(source.duplicateEngineInstances)&&
      source.duplicateEngineInstances>=0);
    assert(Number.isSafeInteger(source.unqualifiedCounters)&&
      source.unqualifiedCounters>=0);
    duplicateEngineInstances+=source.duplicateEngineInstances;
    unqualifiedCounters+=source.unqualifiedCounters;
    assert(Array.isArray(source.cells),"GPU Engine source cells missing");
    if(source.state==="unavailable"){
      assert.equal(source.cells.length,0,"Unavailable source cannot contain measured engines");
      unavailablePolls++;continue;
    }
    if(source.state==="no-qualified-family-counters"){
      assert.equal(source.cells.length,0,
        "No-qualified-counter state cannot assert measured zeros");
      noFamilyCountersPolls++;continue;
    }
    assert.equal(source.state,"measured","Unrecognized WDDM engine source state");
    assert(source.cells.length>0,"Measured engine source contains no instances");
    const seen=new Set(),roleMax=new Map(),adapterMax=new Map(),engineTypeMax=new Map();
    for(const cell of source.cells){
      validateEngineCell(cell);
      const generation=String(cell.pid)+"/"+cell.birthFiletime;
      assert(roles.has(generation),
        "GPU engine counter references unverified/recycled process identity");
      const key=generation+"/"+cell.adapterLuid+"/"+cell.physicalIndex+
        "/"+cell.engineIndex+"/"+cell.engineType;
      assert(!seen.has(key),"Duplicate WDDM process-engine cell within one poll");
      seen.add(key);
      const role=roles.get(generation);
      assert(byRole.has(role),"Unrecognized WebView2 process role");
      if(role==="unknown-webview2")unknownRoleCells++;
      roleMax.set(role,Math.max(roleMax.get(role)??0,cell.utilizationPct));
      const adapterKey=cell.adapterLuid+"/phys_"+cell.physicalIndex;
      adapterMax.set(adapterKey,Math.max(
        adapterMax.get(adapterKey)??0,cell.utilizationPct));
      const engineKey=adapterKey+"/eng_"+cell.engineIndex+"/engtype_"+cell.engineType;
      engineTypeMax.set(engineKey,Math.max(
        engineTypeMax.get(engineKey)??0,cell.utilizationPct));
      qualifiedCells++;
    }
    measuredPolls++;
    for(const [role,pct] of roleMax)byRole.get(role).push(pct);
    for(const [key,pct] of adapterMax){
      if(!byAdapter.has(key))byAdapter.set(key,[]);
      byAdapter.get(key).push(pct);
    }
    for(const [key,pct] of engineTypeMax){
      if(!byEngineType.has(key))byEngineType.set(key,[]);
      byEngineType.get(key).push(pct);
    }
  }
  return {
    pollCount,measuredPolls,unavailablePolls,noFamilyCountersPolls,
    qualifiedCells,duplicateEngineInstances,unqualifiedCounters,unknownRoleCells,
    interpretation:"Maximum observed per-process engine % among qualified test-family instances, not aggregate GPU utilization",
    perRole:Object.fromEntries([...byRole].map(([key,values])=>[key,quantiles(values)])),
    perCounterAdapter:Object.fromEntries([...byAdapter]
      .map(([key,values])=>[key,quantiles(values)])),
    perEngine:Object.fromEntries([...byEngineType]
      .map(([key,values])=>[key,quantiles(values)])),
  };
}
