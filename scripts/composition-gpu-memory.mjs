// Read-only interpretation of opt-in WDDM GPU Process Memory diagnostics.
// These are per-PID, per-adapter allocation usage counters, NOT a direct
// physical-VRAM-residency or compositor-cost measurement. Process counters
// can overlap because memory shared between processes can be double-counted.
import assert from "node:assert/strict";
import {stats} from "./composition-retention-cycles.mjs";

const MIB=1024**2;
const birthPattern=/^(?:0|[1-9]\d*)$/;
const adapterPattern=/^0x[0-9a-f]+_0x[0-9a-f]+$/;
const roleNames=["diagnostic-host","renderer","gpu-process","browser",
  "utility","crashpad","other-webview2","unknown-webview2","other-descendant"];
const series=()=>({dedicated:[],shared:[]});
const finish=values=>({
  dedicatedUsageMiB:stats(values.dedicated),
  sharedUsageMiB:stats(values.shared),
});
const ensureCell=cell=>{
  assert(Number.isInteger(cell.pid)&&cell.pid>0&&cell.pid<=0xffffffff,
    "GPU counter PID must be a positive Win32 PID");
  assert(typeof cell.birthFiletime==="string"&&birthPattern.test(cell.birthFiletime),
    "GPU counter must carry an exact unsigned process birth token");
  assert(typeof cell.adapterLuid==="string"&&adapterPattern.test(cell.adapterLuid),
    "GPU adapter LUID must preserve both counter-supplied parts");
  assert(Number.isInteger(cell.physicalIndex)&&cell.physicalIndex>=0,
    "GPU counter physical index must be a nonnegative integer");
  for(const metric of ["dedicatedBytes","sharedBytes"])
    assert(Number.isSafeInteger(cell[metric])&&cell[metric]>=0,
      "GPU counter bytes must be finite, nonnegative, exact integers");
  assert.equal(cell.duplicateCounters,0,
    "GPU counters must never sum duplicated process/adapter/metric instances");
};

export function summarizeGpuMemoryPhase(samples,roles,stage){
  const start=Date.parse(stage.measuredStart),end=Date.parse(stage.measuredEnd);
  assert(Number.isFinite(start)&&Number.isFinite(end)&&end>start);
  const byRole=new Map(roleNames.map(role=>[role,series()]));
  const family=series(),byAdapter=new Map();
  let attemptedPolls=0,measuredPolls=0,unavailablePolls=0;
  let noFamilyCountersPolls=0,incompleteCells=0,unqualifiedCounters=0;
  let qualifiedCells=0,unknownRoleCells=0;
  for(const row of samples){
    const gpu=row.gpuMemory;
    if(gpu===null||gpu===undefined)continue;
    const time=Date.parse(gpu.timestampUtc);
    if(!Number.isFinite(time)||time<start||time>end)continue;
    attemptedPolls++;
    incompleteCells+=gpu.incompleteCells??0;
    unqualifiedCounters+=gpu.unqualifiedCounters??0;
    if(gpu.state==="unavailable"){unavailablePolls++;continue}
    assert(gpu.state==="measured"||gpu.state==="no-qualified-family-counters",
      "Unrecognized GPU counter coverage state");
    assert(Array.isArray(gpu.cells));
    if(gpu.state==="no-qualified-family-counters"){
      assert.equal(gpu.cells.length,0,"Unavailable GPU counters cannot imply measured zero");
      noFamilyCountersPolls++;continue;
    }
    assert(gpu.cells.length>0,"Measured GPU poll must contain qualified instances");
    const seen=new Set(),rolePoints=new Map(),adapterPoints=new Map();
    let dedicated=0,shared=0;
    for(const cell of gpu.cells){
      ensureCell(cell);
      const processKey=String(cell.pid)+"/"+cell.birthFiletime;
      assert(roles.has(processKey),"GPU counter references an unqualified PID generation");
      const identity=processKey+"/"+cell.adapterLuid+"/"+cell.physicalIndex;
      assert(!seen.has(identity),"Duplicate qualified WDDM instance in a single poll");
      seen.add(identity);
      const role=roles.get(processKey);
      if(!byRole.has(role)){unknownRoleCells++;continue}
      const rolePoint=rolePoints.get(role)??{dedicated:0,shared:0};
      rolePoint.dedicated+=cell.dedicatedBytes/MIB;
      rolePoint.shared+=cell.sharedBytes/MIB;
      rolePoints.set(role,rolePoint);
      const adapterKey=cell.adapterLuid+"/phys_"+cell.physicalIndex;
      const adapterPoint=adapterPoints.get(adapterKey)??{dedicated:0,shared:0};
      adapterPoint.dedicated+=cell.dedicatedBytes/MIB;
      adapterPoint.shared+=cell.sharedBytes/MIB;
      adapterPoints.set(adapterKey,adapterPoint);
      dedicated+=cell.dedicatedBytes/MIB;
      shared+=cell.sharedBytes/MIB;
      qualifiedCells++;
    }
    if(rolePoints.size===0){noFamilyCountersPolls++;continue}
    measuredPolls++;
    family.dedicated.push(dedicated);
    family.shared.push(shared);
    for(const [role,point] of rolePoints){
      byRole.get(role).dedicated.push(point.dedicated);
      byRole.get(role).shared.push(point.shared);
    }
    for(const [adapter,point] of adapterPoints){
      const data=byAdapter.get(adapter)??series();
      data.dedicated.push(point.dedicated);
      data.shared.push(point.shared);
      byAdapter.set(adapter,data);
    }
  }
  return {
    pollCount:attemptedPolls,measuredPolls,unavailablePolls,
    noFamilyCountersPolls,incompleteCells,unqualifiedCounters,
    qualifiedCells,unknownRoleCells,
    // These are arithmetic sums of REPORTED per-process allocations.
    // WDDM shared allocations can appear in multiple processes: do not
    // interpret totals as measured physical adapter capacity or residency.
    reportedProcessAllocationSubtotalMiB:finish(family),
    perRole:Object.fromEntries([...byRole].map(([role,values])=>[role,finish(values)])),
    perCounterAdapter:Object.fromEntries([...byAdapter]
      .map(([adapter,values])=>[adapter,finish(values)])),
  };
}
