import { memo, useMemo, useState } from "react";
import { ArrowUpRight, Gauge } from "lucide-react";
import type { Snapshot } from "../lib/processes";
import { bytes, percent } from "../lib/processes";
import { coreDistribution, busiestProcesses } from "../lib/cpu-insights";
import { useWorkspacePreference } from "../lib/workspace-preferences";
import { CpuHardwareSensors } from "./cpu-hardware-sensors";
import { GroupHeader, Skeleton, WbButton, WarmingLabel } from "./ui/workbench";

type Props={
  snapshot:Snapshot|null;
  focusedCore:number|null;
  onFocus:(index:number|null)=>void;
};
const measured=(value:number|null)=>value===null?"—":percent(value);
const MAX_VISIBLE=32;
export const CpuDiagnostics=memo(function CpuDiagnostics({snapshot,focusedCore,onFocus}:Props){
  const [showAll,setShowAll]=useState(false);
  const [order,setOrder]=useState<"index"|"load">("index");
  const [,setView]=useWorkspacePreference("view");
  const [,setQuery]=useWorkspacePreference("processQuery");
  const distribution=useMemo(()=>coreDistribution(snapshot?.logicalCpuUsage),[snapshot?.logicalCpuUsage]);
  const activeCores=useMemo(()=>{
    const ordered=[...distribution.cores];
    if(order==="load")ordered.sort((a,b)=>b.utilization-a.utilization||a.index-b.index);
    return showAll?ordered:ordered.slice(0,MAX_VISIBLE);
  },[distribution,order,showAll]);
  const leaders=useMemo(()=>busiestProcesses(snapshot?.rows??[],5),[snapshot?.rows]);
  const reported=snapshot?.logicalCpus??0;
  const actual=distribution.measured;
  const missing=Math.max(0,reported-actual);
  const hasCpu=distribution.measured>0;
  return <div className="cpu-diagnostics">
    <CpuHardwareSensors/>
    <section className="cpu-topology" aria-label="Processor topology">
      <GroupHeader label="CPU topology" count="Windows-reported"/>
      <div className="cpu-topology-grid">
        <div><span>Physical cores</span><strong>{snapshot?.physicalCores??"—"}</strong></div>
        <div><span>Logical processors</span><strong>{snapshot?.logicalCpus??"—"}</strong></div>
        <div><span>Sockets</span><strong>{snapshot?.socketCount??"—"}</strong></div>
        <div><span>NUMA nodes</span><strong>{snapshot?.numaNodes??"—"}</strong></div>
        <div><span>L1 cache</span><strong>{snapshot?.l1CacheBytes!=null?bytes(snapshot.l1CacheBytes):"—"}</strong></div>
        <div><span>L2 cache</span><strong>{snapshot?.l2CacheBytes!=null?bytes(snapshot.l2CacheBytes):"—"}</strong></div>
        <div><span>L3 cache</span><strong>{snapshot?.l3CacheBytes!=null?bytes(snapshot.l3CacheBytes):"—"}</strong></div>
        <div><span>Virtualization</span><strong>{snapshot?.virtualizationAvailable==null?"Unknown":
          snapshot.virtualizationAvailable?"Exposed":"Not exposed"}</strong></div>
      </div>
    </section>
    <section className="cpu-distribution" aria-label="Logical processor utilization">
      <GroupHeader label="Logical processors"
        count={hasCpu?actual+" measured"+(missing?" · "+missing+" unavailable":""):
          <WarmingLabel live>Measuring per-logical samples</WarmingLabel>}/>
      <div className="cpu-distribution-summary" aria-label="Per-processor summary">
        <div><span>Average</span><strong>{measured(distribution.average)}</strong></div>
        <div><span>Hottest</span><strong>{distribution.hottest
          ? "CPU "+distribution.hottest.index+" · "+percent(distribution.hottest.utilization):"—"}</strong></div>
        <div><span>Coolest</span><strong>{distribution.coolest
          ? "CPU "+distribution.coolest.index+" · "+percent(distribution.coolest.utilization):"—"}</strong></div>
        <div><span>Load spread</span><strong>{measured(distribution.spread)}</strong></div>
        <div><span>≥80% loaded</span><strong>{hasCpu?distribution.above80+" / "+actual:"—"}</strong></div>
      </div>
      {!hasCpu&&reported>0&&<div className="cpu-core-grid is-placeholder wb-reveal" aria-busy="true" aria-hidden="true">
        {Array.from({length:Math.min(reported,16)},(_,index)=><div key={index} className="cpu-core-tile-skel">
          <Skeleton width={36} height={8}/><Skeleton width={26} height={10}/>
          <span className="cpu-core-track"/>
        </div>)}
      </div>}
      {hasCpu&&<>
        <div className="cpu-core-actions">
          <div className="gpu-layout-segment" role="group" aria-label="Logical processor order">
            <button type="button" aria-pressed={order==="index"}
              onClick={()=>setOrder("index")}>Processor order</button>
            <button type="button" aria-pressed={order==="load"}
              onClick={()=>setOrder("load")}>Busiest first</button>
          </div>
          <div className="cpu-core-actions-right">
            {focusedCore!==null&&<WbButton variant="outline" size="sm"
              onClick={()=>onFocus(null)}>Clear core focus</WbButton>}
            {actual>MAX_VISIBLE&&<WbButton variant="outline" size="sm"
              aria-expanded={showAll} onClick={()=>setShowAll(old=>!old)}>
              {showAll?"Show first 32":"Show all "+actual}
            </WbButton>}
          </div>
        </div>
        <div className="cpu-core-grid" role="group" aria-label="Choose logical processor to inspect">
          {activeCores.map(core=><button key={core.index} type="button"
            aria-label={"Inspect CPU "+core.index+" ("+percent(core.utilization)+")"}
            aria-pressed={focusedCore===core.index}
            title={"Logical CPU "+core.index+": "+percent(core.utilization)+" — inspect its measured history"}
            onClick={()=>onFocus(focusedCore===core.index?null:core.index)}>
            <span>CPU {core.index}</span><strong>{percent(core.utilization)}</strong>
            <span className="cpu-core-track" aria-hidden="true">
              <span style={{width:core.utilization+"%"}}/>
            </span>
          </button>)}
        </div>
        <div className="cpu-core-foot">
          <span>Independent logical CPU time, not physical core affinity</span>
          <span>Click a processor to inspect its history above</span>
        </div>
      </>}
    </section>
    <section className="cpu-top-processes" aria-label="Leading processes by CPU">
      <GroupHeader label="Highest CPU processes" count="System-normalized · independently sampled"/>
      <div className="cpu-process-head">
        <span>Process</span><span>CPU</span><span>Private memory</span>
      </div>
      {leaders.length?leaders.map(row=><button className="cpu-process-row"
        key={row.pid+":"+(row.creationTicks??row.startedAt)}
        onClick={()=>{setQuery(String(row.pid));setView("processes");}}
        title={"Filter Processes by PID "+row.pid}
        type="button">
        <span><strong>{row.name}</strong><small>PID {row.pid}</small></span>
        <strong>{percent(row.cpu)}</strong>
        <span>{bytes(row.memory)}<ArrowUpRight size={12}/></span>
      </button>):<div className="cpu-empty">No measured process CPU deltas available yet.</div>}
      <div className="cpu-process-foot">
        <span>System CPU includes kernel, idle accounting and activity that may not appear in this top-five list.</span>
        <WbButton size="sm" onClick={()=>setView("processes")}>
          All processes <ArrowUpRight aria-hidden="true"/>
        </WbButton>
      </div>
    </section>
    <footer className="cpu-source-note">
      <Gauge size={12}/>
      <span>System CPU time: {snapshot?.systemCpuSource==="nt-processor-time"
        ?"Windows NT kernel":snapshot?.systemCpuSource==="sysinfo"
          ?"sysinfo fallback":"source unavailable"} · Utility: {Number.isFinite(snapshot?.cpuUtilityPercent)
            ?"Windows PDH · machine-wide":"unavailable"} · Per-core readings describe logical-processor CPU time,
        not per-core Utility, application affinity, or physical core assignment.</span>
    </footer>
  </div>;
});
