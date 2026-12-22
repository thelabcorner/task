import { memo, useMemo, useState } from "react";
import type { WddmAdapter } from "../hooks/use-wddm-gpu-monitor";
import type { NvidiaGpu } from "../hooks/use-nvidia-monitor";
import { GpuPlot } from "./gpu-performance-dashboard";
import { GpuEngineMatrix } from "./gpu-engine-matrix";
import { ContextMenu, type MenuEntry } from "./context-menu";
import { useWorkspacePreference } from "../lib/workspace-preferences";
import { WDDM_ENGINE_KINDS, engineUtilization, engineNodeInventory, busiestGpuEngine } from "../lib/wddm-gpu-history";
import { bytes, percent } from "../lib/processes";
import { formatTemperature, useUnits } from "../lib/unit-preferences";
import { PerformanceGraphActions, PerformanceHeading } from "./performance-chrome";
import { GroupHeader, WarmingLabel } from "./ui/workbench";
import { TimelineFoot, newestTime, timelineMenuEntries } from "./timeline-secondary";
import type { TimeOverlays } from "./time-graph-paint";

const EMPTY: readonly number[] = [];
const present = (reading: number | null | undefined, unit = "%"): string =>
  reading === null || reading === undefined || !Number.isFinite(reading)
    ? "Unavailable" : reading.toLocaleString(undefined, {maximumFractionDigits:1}) + unit;
const kindsLabel = (kind: string) => ({
  VideoEncode: "Video encode", VideoDecode: "Video decode",
  VideoProcessing: "Video processing", "3D": "3D",
  Copy: "Copy", Compute: "Compute", Compute_0: "Compute 0",
})[kind as "3D" | "Copy" | "VideoEncode" | "VideoDecode" | "VideoProcessing" | "Compute" | "Compute_0"] ?? kind;
type Series = Readonly<Record<string, readonly number[]>>;

function exportHistory(kind: string, id: string, series: Series) {
  const time = series["time:wddm:" + id] ?? EMPTY;
  const values = series["wddm:" + kind + ":" + id] ?? EMPTY;
  const rows = ["captured_at_ms,utilization_percent"];
  for (let i=0; i<Math.min(time.length,values.length);i++) {
    if (Number.isFinite(time[i]) && Number.isFinite(values[i]))
      rows.push(time[i] + "," + values[i]);
  }
  const blob = new Blob([rows.join("\n")], { type:"text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href=url;
  a.download="task-wddm-"+kind.toLowerCase().replace(/[^a-z0-9]/g,"-")+"-history.csv";
  document.body.append(a);a.click();a.remove();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}

/** Native Windows adapter instrumentation, not derived from NVIDIA global utilization. */
export const WddmGpuDashboard = memo(function WddmGpuDashboard({
  adapter, resourceName, nvidia, series, grid, onGrid, providerWarning,onInspectTime,overlays,
 }: {
   adapter: WddmAdapter;
   resourceName: string;
   nvidia?: NvidiaGpu | null;
   providerWarning?: string | null;
   onInspectTime?:(at:number)=>void;
   overlays?: TimeOverlays;
  series: Series;
  grid: boolean;
  onGrid: () => void;
}) {
  const [graphs,setGraphs]=useWorkspacePreference("gpuWddmGraphs");
  const [layout,setLayout]=useWorkspacePreference("gpuWddmLayout");
  const [context,setContext]=useState<{x:number;y:number;slot:number;at:number|null}|null>(null);
  // Pause is the shared timeline detaching at now; history stays scrubbable.
  const displayed=series;
  const engines=useMemo(()=>engineNodeInventory(adapter,displayed),[adapter,displayed]);
  const focusKind=(kind:string)=>{
    setGraphs(previous=>[kind,previous[1],previous[2],previous[3]]);
    setLayout("four");
  };
  const timestamp=displayed["time:wddm:"+adapter.id] ?? EMPTY;
  const anchorAt=()=>newestTime(timestamp);
  const vendorValues=nvidia ? displayed["gpu:"+nvidia.index] ?? EMPTY : EMPTY;
  const vendorTimes=nvidia ? displayed["time:gpu:"+nvidia.index] ?? EMPTY : EMPTY;
  const vendorAvailable=Number.isFinite(vendorValues.at(-1))
    && vendorTimes.length===vendorValues.length
    && !!vendorTimes.length
    && Math.abs((vendorTimes.at(-1)??0)-(timestamp.at(-1)??0))<=5000;
  const overallValues=vendorAvailable?vendorValues:
    displayed["wddm:overall-proxy:"+adapter.id] ?? EMPTY;
  const overallTimes=vendorAvailable?vendorTimes:timestamp;
  const overallTitle=vendorAvailable?"Overall GPU execution":"Busiest physical engine";
  const overallDescription=vendorAvailable?
    "NVIDIA NVML device-wide GPU execution utilization; not the sum of Windows engines":
    "Windows WDDM busiest physical engine node (maximum, not sum); a proxy, not exact overall GPU occupancy";
  const dedicated=displayed["wddm:dedicated:"+adapter.id] ?? EMPTY;
  const shared=displayed["wddm:shared:"+adapter.id] ?? EMPTY;
  const dedicatedMax=adapter.dedicatedCapacityBytes ?? nvidia?.memoryTotalBytes ?? null;
  const sharedMax=adapter.sharedCapacityBytes;
  const adaptiveMax=(values:readonly number[])=>{
    const valid=values.filter(v=>Number.isFinite(v)&&v>=0);
    return valid.length?Math.max(1,...valid)*1.1:null;
  };
  const units=useUnits();
  const last=(values:readonly number[])=>values.at(-1);
  const lastBytes=(value:number|null|undefined)=>value===null||value===undefined
    ||!Number.isFinite(value)?"Unavailable":bytes(value);
  const options=[...new Set([...WDDM_ENGINE_KINDS,...adapter.engines.map(item=>item.kind)])]
    .filter(kind=>/^(?:3D|[A-Za-z][A-Za-z0-9 _-]{0,48})$/.test(kind));
  const overviewContext=context!==null&&context.slot<0;
  const activeKind=context===null||context.slot<0?graphs[0]:graphs[context.slot];
  const inspectionEntry:MenuEntry={
    id:"inspect-flight-recorder",label:"Inspect this time in Flight Recorder",
    disabled:context?.at===null||context?.at===undefined||!onInspectTime,
    onSelect:()=>{if(context?.at!==null&&context?.at!==undefined)onInspectTime?.(context.at);},
  };
  const controls:MenuEntry[]=[
    {type:"separator",id:"mode"},
    {id:"grid",label:"Show grid",checked:grid,onSelect:onGrid},
    ...timelineMenuEntries(anchorAt),
  ];
  const entries:MenuEntry[]=overviewContext?[
    inspectionEntry,...controls,
  ]:[
    {id:"layout",label:"Graph layout",submenu:[
      {id:"overall",label:"Overall GPU",checked:layout==="overall",onSelect:()=>setLayout("overall")},
      {id:"four",label:"Four configurable graphs",checked:layout==="four",onSelect:()=>setLayout("four")},
      {id:"all",label:"All physical GPU engines",checked:layout==="all",onSelect:()=>setLayout("all")},
    ]},
    {type:"separator",id:"engine-type"},
    ...options.map(kind=>({id:kind,label:kindsLabel(kind),checked:kind===activeKind,
      onSelect:()=>{if(context&&context.slot>=0)setGraphs(previous=>previous.map((v,i)=>
        context.slot===i?kind:v) as typeof previous);}})),
    inspectionEntry,
    ...controls,
    {type:"separator",id:"copy"},
    {id:"copyReading",label:"Copy engine reading",onSelect:()=>{
      const value=last(displayed["wddm:"+activeKind+":"+adapter.id]??EMPTY);
      void navigator.clipboard?.writeText((adapter.name??adapter.id)+
        " · "+activeKind+": "+present(value));
    }},
    {id:"csv",label:"Export measured history as CSV",
      onSelect:()=>exportHistory(activeKind,adapter.id,displayed)},
    {id:"reset",label:"Reset graph choices",onSelect:()=>setGraphs([...WDDM_ENGINE_KINDS])},
  ];
  const maxEngine=busiestGpuEngine(adapter);
  const fields:readonly [string,string][]=[
    ["Overall GPU (NVML)",nvidia?present(nvidia.utilizationPercent):"Unavailable"],
    ["Busiest WDDM engine",present(maxEngine)],
    ["Physical GPU engine nodes",String(engines.length)],
    ["Dedicated GPU memory",lastBytes(adapter.dedicatedUsedBytes)+
      (dedicatedMax!==null?" / "+lastBytes(dedicatedMax):"")],
    ["Shared GPU memory",lastBytes(adapter.sharedUsedBytes)+
      (sharedMax!==null&&sharedMax>0?" / "+lastBytes(sharedMax):"")],
    ["Total GPU commitment",lastBytes(adapter.committedBytes)],
    ["GPU temperature",nvidia?
      formatTemperature(nvidia.temperatureCelsius,units.temperature):"Unavailable"],
    ["GPU clock",nvidia?present(nvidia.graphicsClockMhz," MHz"):"Unavailable"],
    ["Memory clock",nvidia?present(nvidia.memoryClockMhz," MHz"):"Unavailable"],
    ["Power draw",nvidia?present(nvidia.powerWatts," W"):"Unavailable"],
    ["Fan duty cycle",nvidia?present(nvidia.fanPercent):"Unavailable"],
    ["Video encode",present(engineUtilization(adapter,"VideoEncode"))],
    ["Video decode",present(engineUtilization(adapter,"VideoDecode"))],
    ["Driver version",nvidia?.driverVersion??"Unavailable"],
    ["Driver date","Unavailable"],
    ["DirectX feature level","Unavailable"],
    ["WDDM driver model","Unavailable"],
    ["Hardware-reserved memory","Unavailable"],
    ["PCI bus location","Unavailable"],
    ["Adapter LUID",adapter.luid],
    ["Physical node",String(adapter.physicalIndex)],
  ];
  return <section className="gpu-dashboard" aria-label={(adapter.name??adapter.id)+" performance"}>
    <PerformanceHeading name={resourceName} subtitle={adapter.name??adapter.id}/>
    <div className="gpu-dashboard-toolbar">
      <div className="gpu-layout-segment" role="group" aria-label="GPU graph layout">
        <button type="button" className={layout==="overall"?"active":""}
          aria-pressed={layout==="overall"} onClick={()=>setLayout("overall")}>Overall</button>
        <button type="button" className={layout==="four"?"active":""}
          aria-pressed={layout==="four"} onClick={()=>setLayout("four")}>Four graphs</button>
        <button type="button" className={layout==="all"?"active":""}
          aria-pressed={layout==="all"} onClick={()=>setLayout("all")}>
          All engines <span>{engines.length}</span>
        </button>
      </div>
      <PerformanceGraphActions grid={grid} onGrid={onGrid} anchorAt={anchorAt}/>
    </div>
    {layout==="overall" && <div className="gpu-overall-plot">
       <GpuPlot title={overallTitle} description={overallDescription}
         values={overallValues} timestamps={overallTimes}
         overlays={overlays}
         grid={grid} max={100} format={percent}
         onOpenMenu={(x,y,at)=>setContext({slot:-1,x,y,at})}/>
      <TimelineFoot note={vendorAvailable?"NVIDIA NVML":"WDDM utilization proxy"}/>
    </div>}
    {layout==="all" && engines.length===0 && <div className="gpu-matrix-empty" role="status">
      <WarmingLabel>
        Waiting for WDDM to publish physical GPU engine instances. Windows reports adapter
        memory separately from GPU engine utilization; the matrix populates as engines appear.</WarmingLabel>
    </div>}
    {layout==="all" && engines.length>0 ? <GpuEngineMatrix id={adapter.id} engines={engines}
      series={displayed} timestamps={timestamp} grid={grid}
      onFocusKind={focusKind} onGrid={onGrid} onInspectTime={onInspectTime}/> : layout==="four" ? <div className="gpu-engine-grid">
      {graphs.map((kind,slot)=><GpuPlot key={slot} title={kindsLabel(kind)}
        liveOnly
        description={"Windows WDDM engine utilization · "+kind}
        values={displayed["wddm:"+kind+":"+adapter.id]??EMPTY}
        timestamps={timestamp} grid={grid} max={100} format={percent}
         onChoose={event=>{const rect=event.currentTarget.getBoundingClientRect();
           setContext({slot,x:rect.left,y:rect.bottom,at:null});}}
         onOpenMenu={(x,y,at)=>setContext({slot,x,y,at})}/>)}
    </div> : null}
    {layout==="four" && <TimelineFoot note={timestamp.length+" measured samples · per-engine history is live-only"}/>}
    {providerWarning && <p className="gpu-source-warning" role="status" title={providerWarning}>
      Windows GPU counter diagnostic: {providerWarning}</p>}
    <GroupHeader label="GPU memory"/>
    <div className="gpu-memory-grid">
      <GpuPlot title="Dedicated GPU memory" description="Windows WDDM per-adapter dedicated usage"
        liveOnly
        values={dedicated} timestamps={timestamp} grid={grid}
         max={dedicatedMax??adaptiveMax(dedicated)} format={bytes} compact
         onOpenMenu={(x,y,at)=>setContext({slot:-2,x,y,at})}/>
      <GpuPlot title="Shared GPU memory" description="Windows WDDM per-adapter shared memory usage"
        liveOnly
        values={shared} timestamps={timestamp} grid={grid}
         max={sharedMax??adaptiveMax(shared)} format={bytes} compact
         onOpenMenu={(x,y,at)=>setContext({slot:-3,x,y,at})}/>
    </div>
    <TimelineFoot note={sharedMax!==null&&sharedMax>0
        ?"DXGI shared system-memory capacity · Windows WDDM usage"
        :"Shared usage shown on observed scale · capacity unavailable"}/>
    <GroupHeader label="GPU details"/>
    <div className="gpu-dashboard-stats">
      {fields.map(([name,value])=><div className="gpu-dashboard-stat" key={name}>
        <span>{name}</span><strong title={value}>{value}</strong>
      </div>)}
    </div>
    <details className="performance-counter-note"><summary>About Windows GPU counters</summary><p>
      Overall uses directly measured NVIDIA execution activity when this adapter
      has an unambiguously matched NVML device; otherwise it shows the busiest
      WDDM physical engine node as an explicitly labeled proxy. Engine percentages
      must never be summed or averaged into an invented device utilization.
      Windows aggregates each process's utilization into the corresponding physical engine node.
      Four graphs shows the busiest node of each selected engine type; All engines shows every
      engine node observed within the current history window. Engines never exposed by the Windows
      provider cannot be inferred. WDDM adapter memory is not the
      same as NVIDIA NVML framebuffer memory. Temperature, power and clocks come from NVML only
      when the adapter name resolves uniquely; otherwise they remain unavailable.
    </p></details>
    {context&&<ContextMenu label="GPU performance" position={{x:context.x,y:context.y}}
      entries={entries} onClose={()=>setContext(null)}/>}
  </section>;
});
