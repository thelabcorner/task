import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "../resource-composition.css";
import type { Snapshot } from "../lib/processes";
import type { MonitorHistory } from "../hooks/use-monitor";
import { nativeRuntime } from "../hooks/use-monitor";
import { bytes, percent, rate, systemCpuValue } from "../lib/processes";
import { formatTemperature, useUnits } from "../lib/unit-preferences";
import { useWorkspacePreference } from "../lib/workspace-preferences";
import { PerformanceChart } from "./performance-chart";
import { ResourceCompositionSurface } from "./resource-composition-chart";
import { PerformanceGraphActions, PerformanceHeading } from "./performance-chrome";
import {createPerformanceRecorderInspection,type PerformanceInspectionPoint,
  type PerformanceRecorderInspection,type PerformanceReturnContext} from "../lib/performance-recorder-handoff";
import { GpuPerformanceDashboard } from "./gpu-performance-dashboard";
import { WddmGpuDashboard } from "./wddm-gpu-dashboard";
import { gpuResourceId } from "../lib/gpu-performance-history";
import { gpuRailReading } from "../lib/performance-gpu-rail";
import { wddmResourceId } from "../lib/wddm-gpu-history";
import { resolveGpuAdapters } from "../lib/gpu-adapter-resolver";
import { PerformanceResourceRail, type PerformanceResource } from "./performance-resource-rail";
import { ScrollView } from "./scroll-view";
import { DiskTransferChart } from "./disk-transfer-chart";
import { DiskVolumeDashboard } from "./disk-volume-dashboard";
import { diskTitle, diskMediaLabel, diskModelLabel, matchingMountedVolumes } from "../lib/disk-display";
import { usePerformanceTelemetry } from "../lib/performance-telemetry-store";
import { usePerformanceScroll } from "../lib/performance-scroll-session";
import { ListFilter } from "lucide-react";
import { Chip, GroupHeader, Meter, SearchField, Segmented } from "./ui/workbench";
import { CompactSelect } from "./compact-select";
import { NetworkDetails, formatLinkBits } from "./network-details";
import { observedStats } from "../lib/performance-observed-stats";
import { loadedSpans, telemetryTimeline, useRecorderRange, useTimeline, useTimelineBounds, viewEnd,
  type RangeSpec } from "../lib/telemetry-timeline";
import { mergeDeviceHistories, mergeRecordedHistory, recordedDeviceColumns } from "../lib/recorder-graph-merge";
import type { TimeOverlays } from "./time-graph-paint";
import { CpuDiagnostics } from "./cpu-diagnostics";
import { MemoryTaxonomyPanel } from "./memory-taxonomy-panel";
import { CPU_HISTORY_SOURCES, cpuHistoryProvenance, cpuHistorySeries, type CpuHistoryMetric } from "../lib/a-cpu-history";
function DataField({ name, value }: {name:string;value:string | number}) {
  return <div className="performance-data-field"><span title={name}>{name}</span><strong title={String(value)}>{value}</strong></div>;
}
/** Min / Avg / Max cell of the history summary (wb-stat grammar, no StatStrip: the
 * summary keeps its `aria-label="History summary"` group contract). */
function SummaryStat({name,value}:{name:string;value:string|number}){
  return <div className="wb-stat"><span className="wb-stat-label">{name}</span>
    <strong className="wb-stat-value" title={String(value)}>{value}</strong></div>;
}
function uptime(seconds: number | undefined): string {
  if (!seconds || !Number.isFinite(seconds)) return "—";
  const days = Math.floor(seconds / 86400);
  const hrs = Math.floor(seconds / 3600) % 24;
  const mins = Math.floor(seconds / 60) % 60;
  const secs = Math.floor(seconds) % 60;
  return days + ":" + [hrs, mins, secs].map(part => String(part).padStart(2, "0")).join(":");
}

const RESOURCE_CATEGORIES = [
  {value:"all",label:"All resources"}, {value:"cpu",label:"CPU"},
  {value:"memory",label:"Memory"}, {value:"disk",label:"Storage"},
  {value:"network",label:"Network"}, {value:"gpu",label:"Graphics"},
] as const;

/** Recorder evidence that is not archived for every device: only the
 * top disks/adapters/GPUs are kept, so a series with no recorded rows inside
 * answered coverage is "not recorded" rather than "no activity". */
function seriesNotRecorded(timeKey:string|undefined,
  recorded:Readonly<Record<string,readonly number[]>>,answered:boolean):boolean{
  return answered&&timeKey!==undefined&&!(recorded[timeKey]?.length);
}
const NO_SENSORS:readonly string[]=[];

export function PerformanceWorkspace({snapshot,history:liveHistory,onInspectInFlightRecorder,restore,onRestoreApplied}: {
  snapshot: Snapshot | null; history: MonitorHistory;
  onInspectInFlightRecorder?:(request:PerformanceRecorderInspection)=>void;
  restore?:PerformanceReturnContext|null;
  onRestoreApplied?:(requestId:number)=>void;
}) {
  const [query,setQuery] = useState("");
  const [category,setCategory] = useState<PerformanceResource["tone"] | "all">("all");
  const searchInput = useRef<HTMLInputElement>(null);
  const [selected,setSelected] = useWorkspacePreference("performanceResource");
  const [mode,setMode] = useWorkspacePreference("performanceMode");
  const [visualization,setVisualization] = useWorkspacePreference("performanceVisualization");
  const [compositionGroup,setCompositionGroup] = useWorkspacePreference("performanceCompositionGroup");
  const [cpuCompositionRank,setCpuCompositionRank] = useWorkspacePreference("performanceCompositionRankCpu");
  const [memoryCompositionRank,setMemoryCompositionRank] = useWorkspacePreference("performanceCompositionRankMemory");
  const [cpuFocus,setCpuFocus] = useWorkspacePreference("performanceCpuFocus");
  // Legacy 60|90 s span: only the per-process Composition surface still uses
  // it. Every telemetry graph reads the shared timeline camera instead.
  const [span,setSpan] = useWorkspacePreference("performanceSpan");
  const [grid,setGrid] = useWorkspacePreference("performanceGrid");
  const [diskLayout,setDiskLayout] = useWorkspacePreference("diskLayout");
  const [diskVolumeMetric,setDiskVolumeMetric] = useWorkspacePreference("diskVolumeMetric");
  // Composition-only pause; telemetry graphs pause by detaching the timeline.
  const [paused,setPaused] = useState(false);
  const [restoreStatus,setRestoreStatus]=useState<string|null>(null);
  const [cpuMetric,setCpuMetric] = useWorkspacePreference("performanceCpuMetric");
  const appliedRestore=useRef<number|null>(null);
  const detailViewport = useRef<HTMLDivElement>(null);
  const timeline = useTimeline();
  const endAt = viewEnd(timeline);
  useEffect(()=>{
    if(!restore||appliedRestore.current===restore.requestId)return;
    appliedRestore.current=restore.requestId;
    setSelected(restore.resourceId);
     if(restore.cpuMetric)setCpuMetric(restore.cpuMetric);
     if(restore.cpuMode)setMode(restore.cpuMode);
     if(restore.cpuFocus!==undefined)setCpuFocus(restore.cpuFocus);
    // Return to the inspected moment on the shared camera: the sample sits at
    // the centre of the window, history to its left and right stays scrubbable.
    const spanMs=Number.isFinite(restore.span)&&restore.span>0?restore.span*1000:timeline.spanMs;
    telemetryTimeline.setSpan(spanMs,"right");
    telemetryTimeline.goToObservation(restore.capturedAt);
    setRestoreStatus("Viewing "+new Date(restore.capturedAt).toLocaleTimeString()+
      " from Flight Recorder. Press End or Live to follow new samples.");
    onRestoreApplied?.(restore.requestId);
  },[restore?.requestId,setSelected,setCpuMetric,setMode,setCpuFocus,onRestoreApplied]);
  useEffect(()=>{ if(telemetryTimeline.isLive())setRestoreStatus(null); },[timeline.live]);
  // Recorder-backed history: the live ring is the right edge of one tape; the
  // Flight Recorder fills anything older that the viewed window needs.
  const liveOldestAt = liveHistory.capturedAt.length ? liveHistory.capturedAt[0] : null;
  const liveNewestAt = liveHistory.capturedAt.length ? liveHistory.capturedAt[liveHistory.capturedAt.length-1] : null;
  useTimelineBounds(liveOldestAt, liveNewestAt);
  const wantsLogical = selected==="cpu" && (mode==="logical" || cpuFocus!==null);
  const rangeSpec:RangeSpec = useMemo(()=>({includeSystem:true,includeLogical:wantsLogical,
    includeEvidence:true,hardwareSensorIds:NO_SENSORS}),[wantsLogical]);
  const range = useRecorderRange(rangeSpec, liveOldestAt, nativeRuntime);
  const needsRecorded = !timeline.live || liveOldestAt === null || (liveNewestAt ?? Date.now()) - timeline.spanMs < liveOldestAt;
  const history: MonitorHistory = useMemo(
    () => needsRecorded ? mergeRecordedHistory(range.frames, liveHistory) : liveHistory,
    [range.frames, liveHistory, needsRecorded]);
  usePerformanceScroll("detail",detailViewport);
  const units = useUnits();
  const cpuProvenance = useMemo(() => cpuHistoryProvenance(history), [history]);
  const cpuTimeHistory = useMemo(() => cpuHistorySeries(history, "time"), [history]);
  const cpuUtilityHistory = useMemo(() => cpuHistorySeries(history, "utility"), [history]);
  // A selected Utility source must recover when the measured channel disappears
  // (recorder reset, older persisted history, or every reading invalid). Keep
  // the stored choice so Utility returns when real samples return.
  const effectiveCpuMetric: CpuHistoryMetric = cpuMetric === "utility" &&
    !cpuUtilityHistory.available ? "time" : cpuMetric;
  const cpuGraphHistory = effectiveCpuMetric === "utility"
    ? cpuUtilityHistory : cpuTimeHistory;
  const selectResource = useCallback((id: string) => {
    setSelected(id); setPaused(false);
    if (detailViewport.current) detailViewport.current.scrollTop = 0;
  }, [setSelected]);
  const inspectCpu = useCallback((id:number|null)=>{
    // Per-logical-CPU history is measured CPU time. Inspecting a processor
    // while Utility is shown returns to Time instead of relabelling the
    // machine-wide PDH series as a per-core reading.
    if(id!==null && effectiveCpuMetric==="utility")setCpuMetric("time");
    setCpuFocus(id);
    if(id!==null && detailViewport.current)detailViewport.current.scrollTop=0;
  },[effectiveCpuMetric,setCpuFocus]);
  const {devices,disks,nvidia,wddm,histories:liveHistories}=usePerformanceTelemetry();
  const gpuIndexByUuid = useMemo(() => new Map((nvidia.snapshot?.devices ?? [])
    .filter(device => !!device.uuid).map(device => [device.uuid!, device.index] as const)),
    [nvidia.snapshot]);
  const recordedDevices = useMemo(() => recordedDeviceColumns(range.frames, gpuIndexByUuid),
    [range.frames, gpuIndexByUuid]);
  const histories = useMemo(() => mergeDeviceHistories(liveHistories, recordedDevices),
    [liveHistories, recordedDevices]);
  const gpuAdapters = useMemo(() => resolveGpuAdapters(
    wddm.snapshot?.status === "ready" ? wddm.snapshot.adapters : [],
    nvidia.snapshot?.status === "ready" ? nvidia.snapshot.devices : [],
  ), [wddm.snapshot, nvidia.snapshot]);
  const resources: PerformanceResource[] = useMemo(() => {
    const items: PerformanceResource[] = [
      {id:"cpu",tone:"cpu",name:"CPU",detail:snapshot ? (effectiveCpuMetric==="utility"
        ? (Number.isFinite(snapshot.cpuUtilityPercent) ? percent(snapshot.cpuUtilityPercent!) : "Utility unavailable")
        : percent(systemCpuValue(snapshot))) +
        (snapshot.reportedCpuMhz ? " · " + (snapshot.reportedCpuMhz / 1000).toFixed(2) + " GHz" : "") : "Measuring",warming:!snapshot,
         values:cpuGraphHistory.values,timestamps:cpuGraphHistory.timestamps,
         frameCapturedAt:cpuGraphHistory.sourceIndices.map(i=>history.capturedAt[i]),
         sequences:history.sequences && cpuGraphHistory.sourceIndices.map(i=>history.sequences![i]),
         recordingSessions:history.recordingSessions && cpuGraphHistory.sourceIndices.map(i=>history.recordingSessions![i]),
        percent:true,available:!!snapshot || cpuGraphHistory.available},
      {id:"memory",tone:"memory",name:"Memory",detail:snapshot && snapshot.totalMemory
        ? Math.round(snapshot.usedMemory / snapshot.totalMemory * 100) + "% · " +
          bytes(snapshot.usedMemory) + " / " + bytes(snapshot.totalMemory)
        : "Measuring",warming:!snapshot || !snapshot.totalMemory,values:history.memory,timestamps:history.capturedAt,
        sequences:history.sequences,recordingSessions:history.recordingSessions,
        percent:true,available:!!snapshot},
    ];
    for (const disk of disks.snapshot?.disks ?? []) {
      const active = disk.activePercent !== null && Number.isFinite(disk.activePercent)
        && disk.activePercent >= 0 && disk.activePercent <= 100;
      // One missing direction is NOT zero throughput. A combined rate is only
      // meaningful when both counters were measured in the same generation.
      const bothDirections = disk.readBytesPerSec !== null && disk.writeBytesPerSec !== null;
      const throughput = bothDirections ? disk.readBytesPerSec! + disk.writeBytesPerSec! : null;
      items.push({id:"disk:" + disk.instance,tone:"disk",name:diskTitle(disk),
         detail:(active ? percent(disk.activePercent!)
          : disk.readBytesPerSec !== null || disk.writeBytesPerSec !== null
            ? "Active time unavailable · " + (throughput !== null
                ? rate(throughput) + " throughput"
                : "partial throughput (one direction)")
             : "Active time unavailable")+" · "+diskMediaLabel(disk),
        values:histories["disk:" + disk.instance] ?? [],
        timestamps:histories["time:disk:" + disk.instance] ?? [],timeKey:"time:disk:" + disk.instance,
        percent:true,available:active ||
        disk.readBytesPerSec !== null || disk.writeBytesPerSec !== null});
    }
    for (const adapter of devices.snapshot?.networkAdapters ?? []) {
       items.push({id:"net:" + adapter.name,tone:"network",
         name:adapter.details?.friendlyName||adapter.name,
        detail:adapter.receiveBytesPerSec !== null || adapter.transmitBytesPerSec !== null
          ? "S: " + (adapter.transmitBytesPerSec === null ? "—" : rate(adapter.transmitBytesPerSec))
            + " · R: " + (adapter.receiveBytesPerSec === null ? "—" : rate(adapter.receiveBytesPerSec))
          : "Throughput unavailable",
        values:histories["net:" + adapter.name] ?? [],
        timestamps:histories["time:net:" + adapter.name] ?? [],timeKey:"time:net:" + adapter.name,percent:false,
        available:adapter.receiveBytesPerSec !== null || adapter.transmitBytesPerSec !== null});
    }
    for (const {wddm:adapter,nvidia:match} of gpuAdapters.resolved) {
      const reading=gpuRailReading(adapter,match,histories);
      items.push({id:match ? gpuResourceId(match) : wddmResourceId(adapter),
        tone:"gpu",name:"GPU " + (match?.index ?? items.filter(item => item.tone === "gpu").length),
        detail:(reading.value === null ? "Load unavailable" : percent(reading.value)) +
          " · " + (adapter.name || "GPU") + " · " + reading.source,
        values:reading.values, timestamps:reading.timestamps, percent:true,
        timeKey:reading.source==="Windows WDDM" ? "time:wddm:" + adapter.id
          : reading.source==="NVIDIA NVML fallback" && match ? "time:gpu:" + match.index : undefined,
        available:reading.value !== null});
    }
    for (const gpu of gpuAdapters.unmatchedNvidia) {
      items.push({id:gpuResourceId(gpu),tone:"gpu",name:"GPU " + gpu.index,
        detail:(gpu.utilizationPercent === null ? "Load unavailable" : percent(gpu.utilizationPercent)) +
          (gpu.temperatureCelsius === null ? "" : " · " + formatTemperature(gpu.temperatureCelsius,units.temperature)),
        values:histories["gpu:" + gpu.index] ?? [],
        timestamps:histories["time:gpu:" + gpu.index] ?? [],timeKey:"time:gpu:" + gpu.index,percent:true,
        available:gpu.utilizationPercent !== null});
    }
    return items;
  },[snapshot,history,disks.snapshot,devices.snapshot,gpuAdapters,histories,units.temperature,cpuGraphHistory,effectiveCpuMetric]);
  const visibleResources = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    return resources.filter(resource => (category === "all" || resource.tone === category) &&
      (!search || `${resource.name} ${resource.detail}`.toLocaleLowerCase().includes(search)));
  }, [resources, category, query]);
  const legacyGpu = /^gpu:\d+$/.test(selected)
    ? nvidia.snapshot?.devices.find(device => selected === "gpu:" + device.index)
    : undefined;
  const stableSelection = legacyGpu ? gpuResourceId(legacyGpu) : selected;
  const target = resources.find(resource => resource.id === stableSelection) ?? resources[0];
  useEffect(() => {
    if (legacyGpu && stableSelection !== selected) setSelected(stableSelection);
  }, [legacyGpu, stableSelection, selected, setSelected]);
  const logical = history.logicalCpu;
  const graph = target;
  const processorGraphs = logical;
  const activeGpu = nvidia.snapshot?.devices.find(item => gpuResourceId(item) === target.id);
  const activeWddm = gpuAdapters.resolved.find(item =>
    (item.nvidia ? gpuResourceId(item.nvidia) : wddmResourceId(item.wddm)) === target.id)?.wddm;
  // When an adapter hot-unplugs, the rail falls back to CPU without retaining
  // the vanished resource's stale detail mode. Preserve the user's stored
  // preference so a briefly unavailable VPN can return to its prior selection.
  const activeDisk = disks.snapshot?.disks.find(item => target.id === "disk:" + item.instance);
  const activeNetwork = devices.snapshot?.networkAdapters.find(item => target.id === "net:" + item.name);
  const mountedDiskVolumes = activeDisk ? matchingMountedVolumes(activeDisk,devices.snapshot?.disks ?? []) : [];
  const deviceLabel = target.id === "cpu" ? snapshot?.cpuBrand
    : activeDisk ? diskModelLabel(activeDisk)
    : activeNetwork?.details?.description || activeNetwork?.name;
  const cpu = target.id === "cpu";
  const memory = target.id === "memory";
  const focusedCore=cpu && cpuFocus!==null &&
    cpuFocus>=0 && cpuFocus<(snapshot?.logicalCpuUsage?.length??0)
    && !!history.logicalCpu[cpuFocus] ? cpuFocus : null;
  // PDH Utility is machine-wide; Task measures no per-logical-CPU Utility.
  // Selecting Utility therefore shows the overall series, never a CPU-time
  // per-core graph relabelled as Utility.
  const graphFocus = cpu && effectiveCpuMetric==="utility" ? null : focusedCore;
  const inspectInFlightRecorder=useCallback((point:PerformanceInspectionPoint)=>{
    if(!onInspectInFlightRecorder)return;
    onInspectInFlightRecorder(createPerformanceRecorderInspection({
       point,resourceId:target.id,resourceName:target.name,span:timeline.spanMs/1000,
       cpuMetric,cpuMode:mode,cpuFocus,
    }));
   },[onInspectInFlightRecorder,target.id,target.name,timeline.spanMs,cpuMetric,mode,cpuFocus]);
   const inspectInFlightTime=useCallback((capturedAt:number)=>
     inspectInFlightRecorder({capturedAt}),[inspectInFlightRecorder]);
   const compositionSupported = memory ||
    (cpu && effectiveCpuMetric==="time" && graphFocus===null && mode==="overall");
  const compositionActive = compositionSupported && visualization!=="total";
  const visibleGraphValues=graphFocus!==null?processorGraphs[graphFocus]:graph.values;
  const cpuPercentCeiling = useMemo(() => {
    let peak = 100;
    if (!cpu) return peak;
    for (const value of visibleGraphValues) {
      if (Number.isFinite(value)) peak = Math.max(peak, value);
    }
    return peak;
  }, [cpu, visibleGraphValues]);
  // KPIs describe the viewed window: live = the newest span, detached = the
  // window ending at the camera's right edge (updated on settle, not per frame).
  const observed=useMemo(()=>observedStats(visibleGraphValues,graph.timestamps,timeline.spanMs,true,endAt),
    [visibleGraphValues,graph.timestamps,timeline.spanMs,endAt]);
  // Device families keep their own live ring; the recorder serves older time.
  const seriesLiveOldest = graph.timeKey ? liveHistories[graph.timeKey]?.[0] ?? null : liveOldestAt;
  const overlays:TimeOverlays = useMemo(()=>({
    loaded:loadedSpans(range,seriesLiveOldest),pending:range.pending,pendingSince:range.pendingSince,loadError:range.error,
    oldestAt:telemetryTimeline.bounds().oldestAt,newestAt:liveNewestAt,liveOldestAt:seriesLiveOldest,
    notRecorded:seriesNotRecorded(graph.timeKey,recordedDevices,range.coverage.length>0),
  }),[range,seriesLiveOldest,liveNewestAt,graph.timeKey,recordedDevices]);
  const formatGraphValue=(value:number|null)=>value===null?"—":
    graph.percent?percent(value):rate(value);
  const categoryLabel = RESOURCE_CATEGORIES.find(option => option.value===category)!.label;
  const availability = nativeRuntime ? [
    disks.snapshot?.status==="unavailable" ? "Disk counters unavailable" : null,
    devices.error ? "Adapter counters unavailable" : null,
    nvidia.snapshot?.status==="unavailable" && wddm.snapshot?.status==="unavailable"
      ? "GPU counters unavailable" : null,
  ].filter(note => note!==null) : [];
  const matchingCategory = category==="all" || resources.some(resource=>resource.tone===category);
  const detectingCategory =
    (category==="disk" && (!disks.snapshot || disks.snapshot.status==="initializing")) ||
    (category==="network" && !devices.snapshot && !devices.error) ||
    (category==="gpu" && [wddm.snapshot?.status,nvidia.snapshot?.status]
      .some(status=>!status || status==="initializing"));
  const emptyMessage = matchingCategory
    ? "No matching resources"
    : !nativeRuntime ? categoryLabel+" requires the Windows sampler"
    : detectingCategory ? "Detecting resources…"
    : "No "+categoryLabel.toLowerCase()+" resources available";
  const cpuSource = cpu && <div className="gpu-layout-segment" role="group" aria-label="CPU graph source">
    <button type="button" aria-pressed={effectiveCpuMetric==="time"}
      aria-label={"Show CPU time history, "+cpuProvenance.timeMeasured+" measured samples"}
      title={CPU_HISTORY_SOURCES.time.detail}
      onClick={()=>setCpuMetric("time")}>Time</button>
    <button type="button" aria-pressed={effectiveCpuMetric==="utility"}
      disabled={!cpuUtilityHistory.available}
      aria-label={cpuUtilityHistory.available
        ? "Show CPU utility (PDH) history, "+cpuProvenance.utilityMeasured+" measured samples, machine-wide"
        : "CPU utility (PDH) unavailable: no measured samples yet"}
      title={cpuUtilityHistory.available ? CPU_HISTORY_SOURCES.utility.detail
        : "No measured Windows PDH % Processor Utility samples yet"}
      onClick={()=>setCpuMetric("utility")}>Utility</button>
    {cpuMetric==="utility" && effectiveCpuMetric!=="utility" &&
      <span className="gpu-matrix-accessible" role="status">
        Utility history is unavailable; showing measured CPU time.
      </span>}
  </div>;
  // The visualization switch lives in the chart's single 28px toolbar row.
  const vizToolbar = <>
    <Segmented label="Performance visualization" value={compositionActive ? visualization : "total"}
      onChange={setVisualization} options={[
        {value:"total",label:"Total"},
        {value:"composition",label:"Composition",disabled:!compositionSupported,
          title:!compositionSupported ? cpu ? "Composition requires overall CPU Time; select Time and Overall first"
            : "Physical disk and interface attribution require a verified native provider" : "Absolute per-process resource composition"},
        {value:"relative",label:"Relative",disabled:!compositionSupported,
          title:!compositionSupported ? "No compatible per-process measurements for this source"
            : "Percentage of measured process usage, not overall system capacity"},
      ]}/>
    {!compositionSupported && visualization!=="total" &&
      <span className="performance-composition-hint" role="status">
        {cpu ? "Composition requires overall CPU Time" :
          "Per-process physical device attribution is not yet available"}
      </span>}
  </>;
  return <section className="performance-workspace" aria-label="Performance telemetry">
    <PerformanceResourceRail resources={visibleResources}
      totalCount={resources.length}
      filterKey={`${category}:${query}`} selected={target.id}
      onSelect={selectResource} availability={availability} emptyMessage={emptyMessage}
      onReset={()=>{setQuery("");setCategory("all");searchInput.current?.focus();}}
      controls={<>
        <SearchField className="performance-resource-search" inputRef={searchInput}
          label="Filter performance resources"
        suggestions={offer => visibleResources.forEach(r => {
          offer(r.name, "Resource", r.detail);
          offer(r.detail, "Resource", r.name);
        })} placeholder="Find a resource"
          value={query} onChange={setQuery}/>
        <CompactSelect ariaLabel="Resource category" value={category}
          className={"performance-category"+(category==="all"?"":" is-filtered")}
          title={"Filter by category · "+categoryLabel} triggerIcon={<ListFilter size={14} aria-hidden="true"/>}
          options={RESOURCE_CATEGORIES} onChange={setCategory}/>
      </>}/>
    <div className="performance-detail">
    <ScrollView className="performance-detail-scroll"
      viewportClassName="performance-content" viewportRef={detailViewport}
      viewportTabIndex={0} label="Scroll performance details">
      <div className="performance-content-body">
       {restoreStatus&&!timeline.live&&<p className="performance-composition-hint" role="status">{target.id!==stableSelection ? "Waiting for the restored resource to become available; showing CPU temporarily." : restoreStatus}</p>}
       {!activeGpu && !activeWddm && <PerformanceHeading name={target.name} subtitle={deviceLabel}
         actions={activeDisk ? <div className="gpu-layout-segment" role="group" aria-label="Disk graph layout">
           <button type="button" aria-pressed={diskLayout==="overall"}
             onClick={()=>setDiskLayout("overall")}>Overall</button>
           <button type="button" aria-pressed={diskLayout==="volumes"}
             onClick={()=>setDiskLayout("volumes")}>Volumes</button>
         </div> : cpuSource}/>}
       {activeNetwork&&<nav className="perf-network-nav" aria-label="Network inspection sections">
         {([
           ["perf-network-traffic","Traffic"],
           ["perf-network-addresses","IP & DNS"],
           ["perf-network-adapter","Adapter"],
           ["perf-network-packets","Packets"],
           ["perf-network-egress","Public address"],
         ] as const).map(([id,label])=><button key={id} type="button"
           onClick={()=>document.getElementById(id)?.scrollIntoView({
             behavior:"auto",block:"start",
           })}>{label}</button>)}
       </nav>}
       {activeNetwork&&<div id="perf-network-traffic" className="perf-network-anchor"/>}
       {activeDisk && diskLayout==="volumes" &&
          <DiskVolumeDashboard disk={activeDisk} mounted={devices.snapshot?.disks??[]}
            series={histories} grid={grid}
            metric={diskVolumeMetric} onMetric={setDiskVolumeMetric}
            onInspectTime={nativeRuntime?inspectInFlightTime:undefined}
            actions={<PerformanceGraphActions grid={grid} onGrid={()=>setGrid(v=>!v)}/>}/>}
       {compositionActive &&
          <p className="performance-composition-hint">Process composition has an independent, short-term attribution history. Switch to Total for the shared Flight Recorder timeline.</p>}
       {compositionActive &&
            <ResourceCompositionSurface metric={cpu?"cpu":"memory"}
             snapshotCpu={cpu&&Number.isFinite(systemCpuValue(snapshot))?systemCpuValue(snapshot):null}
             snapshotCapturedAt={cpu?snapshot?.capturedAt:null}
            grouping={compositionGroup} onGrouping={setCompositionGroup}
            mode={visualization==="relative"?"relative":"composition"}
            rank={cpu?cpuCompositionRank:memoryCompositionRank}
            onRank={next=>{
              if(cpu&&next!=="growth")setCpuCompositionRank(next);
              else if(!cpu&&next!=="cumulative")setMemoryCompositionRank(next);
            }}
            span={span} grid={grid} onSpan={setSpan} toolbar={vizToolbar}
            paused={paused} onPause={()=>setPaused(v=>!v)} onResume={()=>setPaused(false)}
             onGrid={()=>setGrid(v=>!v)}/>}
       {!compositionActive && !activeGpu && !activeWddm && (!activeDisk || diskLayout==="overall") &&
           <PerformanceChart label={cpu ? effectiveCpuMetric==="utility" ? "CPU utility (PDH)" : focusedCore!==null?"Logical CPU "+focusedCore:
            "CPU utilization" : memory ? "Memory utilization" :
           graph.tone==="network"?"Network throughput":"Disk active time"}
          subtitle={cpu ? cpuGraphHistory.source +
            (effectiveCpuMetric==="utility" ? " · machine-wide; not per logical CPU"
              : focusedCore!==null?" · selected logical processor":"") +
            (cpuMetric==="utility" && effectiveCpuMetric!=="utility"
              ? " · Utility history unavailable; showing measured CPU time" : "") +
            (cpuProvenance.reducedCadencePoints?" · "+cpuProvenance.reducedCadencePoints+" reduced-cadence samples":"") :
            memory ? undefined :
          graph.tone === "network" ? "Available receive + transmit counters" :
          graph.tone === "disk" ? "Physical disk active time" : undefined}
         deviceName={cpu?undefined:deviceLabel} current={formatGraphValue(observed.current)}
         sampleCount={observed.count}
         tone={graph.tone} percent={graph.percent} percentCeiling={cpu ? cpuPercentCeiling : undefined}
         values={graph.values} timestamps={graph.timestamps}
          sequences={graph.sequences} recordingSessions={graph.recordingSessions}
          frameCapturedAt={graph.frameCapturedAt}
          onInspectTime={nativeRuntime?inspectInFlightRecorder:undefined}
          logical={cpu && effectiveCpuMetric!=="utility" ? processorGraphs : undefined}
          overlays={overlays}
         mode={cpu && effectiveCpuMetric!=="utility" ? mode : "overall"} grid={grid}
         focusedLogicalCpu={cpu && effectiveCpuMetric!=="utility" ? graphFocus : null}
         onFocus={inspectCpu}
         onMode={next=>{setCpuFocus(null);setMode(next);}}
         onGrid={() => setGrid(v=>!v)} toolbar={vizToolbar}/>}
       {!activeGpu && !activeWddm && (!activeDisk || diskLayout==="overall") && <div
         className="wb-stats performance-kpi-strip" role="group" aria-label="History summary">
         <SummaryStat name="Minimum" value={formatGraphValue(observed.min)}/>
         <SummaryStat name="Average" value={formatGraphValue(observed.avg)}/>
         <SummaryStat name="Maximum" value={formatGraphValue(observed.max)}/>
       </div>}
       {activeWddm && <WddmGpuDashboard key={activeWddm.id} adapter={activeWddm} resourceName={target.name}
        overlays={overlays}
        nvidia={activeGpu} providerWarning={wddm.error??wddm.snapshot?.message}
         series={histories} grid={grid}
         onGrid={() => setGrid(v=>!v)}
         onInspectTime={nativeRuntime?inspectInFlightTime:undefined}/>}
      {activeGpu && !activeWddm && <GpuPerformanceDashboard key={activeGpu.uuid ?? String(activeGpu.index)}
         overlays={overlays}
         gpu={activeGpu} series={histories} grid={grid}
         onGrid={() => setGrid(v=>!v)}
         onInspectTime={nativeRuntime?inspectInFlightTime:undefined}
         windowsGpu={{status:wddm.snapshot?.status??"initializing",
          message:wddm.error??wddm.snapshot?.message??null}}
        temperature={activeGpu.temperatureCelsius === null
          ? "Unavailable" : formatTemperature(activeGpu.temperatureCelsius,units.temperature)}/>}
        {cpu && <GroupHeader label="Processor activity"/>}
        {cpu && <div className="performance-stats cpu-system-stats">
           <DataField name="CPU time" value={percent(systemCpuValue(snapshot))}/>
             <DataField name="CPU utility (PDH)" value={Number.isFinite(snapshot?.cpuUtilityPercent)
               ? percent(snapshot!.cpuUtilityPercent!) : "Unavailable"}/>
            <DataField name="Utility interval" value={snapshot?.cpuUtilityObservation
              ? snapshot.cpuUtilityObservation.intervalMs + " ms" : "Unqualified"}/>
            <DataField name="Utility observed" value={snapshot?.cpuUtilityObservation
              ? new Date(snapshot.cpuUtilityObservation.observedAt).toLocaleTimeString() : "Unknown"}/>
          <DataField name="Reported frequency" value={snapshot?.reportedCpuMhz
            ? (snapshot.reportedCpuMhz / 1000).toFixed(2) + " GHz" : "Unavailable"}/>
          <DataField name="Processes" value={snapshot?.processCount ?? "—"}/>
          <DataField name="Threads" value={snapshot?.threadCount?.toLocaleString() ?? "Unavailable"}/>
          <DataField name="Handles" value={snapshot?.handleCount?.toLocaleString() ?? "Unavailable"}/>
          <DataField name="Uptime" value={uptime(snapshot?.uptimeSeconds)}/>
           <DataField name="CPU samples" value={history.cpu.length}/>
            <DataField name="Utility samples" value={cpuProvenance.utilityMeasured}/>
            {cpuProvenance.utilityLegacyUnqualified>0 &&
              <DataField name="Legacy utility samples" value={cpuProvenance.utilityLegacyUnqualified}/>}
           <DataField name="Last sample" value={snapshot?.capturedAt ? new Date(snapshot.capturedAt).toLocaleTimeString() : "—"}/>
       </div>}
       {cpu && <CpuDiagnostics snapshot={snapshot} focusedCore={focusedCore}
         onFocus={inspectCpu}/>}
        {memory && <MemoryTaxonomyPanel snapshot={snapshot}/>}
      {activeDisk && <>
        {diskLayout==="overall" && <DiskTransferChart
          read={histories["disk:read:" + activeDisk.instance] ?? []}
          write={histories["disk:write:" + activeDisk.instance] ?? []}
           timestamps={histories["time:disk:" + activeDisk.instance] ?? []}
           grid={grid}
           onInspectTime={nativeRuntime?inspectInFlightTime:undefined}/>}
         <GroupHeader label="Disk details"/>
         <div className="performance-stats performance-disk-stats">
          <DataField name="Active time" value={activeDisk.activePercent !== null ? percent(activeDisk.activePercent) : "Unavailable"}/>
          <DataField name="Average response time" value={activeDisk.averageResponseMs != null ? activeDisk.averageResponseMs.toFixed(1)+" ms" : "Unavailable"}/>
          <DataField name="Read speed" value={activeDisk.readBytesPerSec !== null ? rate(activeDisk.readBytesPerSec) : "Unavailable"}/>
          <DataField name="Write speed" value={activeDisk.writeBytesPerSec !== null ? rate(activeDisk.writeBytesPerSec) : "Unavailable"}/>
          <DataField name="Read operations" value={activeDisk.readOperationsPerSec != null ? activeDisk.readOperationsPerSec.toFixed(1)+"/s" : "Unavailable"}/>
          <DataField name="Write operations" value={activeDisk.writeOperationsPerSec != null ? activeDisk.writeOperationsPerSec.toFixed(1)+"/s" : "Unavailable"}/>
          <DataField name="Queue length (avg)" value={activeDisk.averageQueueLength?.toFixed(2) ?? "Unavailable"}/>
          <DataField name="Physical capacity" value={activeDisk.capacityBytes != null ? bytes(activeDisk.capacityBytes) : "Unavailable"}/>
          <DataField name="Media type" value={activeDisk.mediaType ?? "Unknown"}/>
          <DataField name="Bus / interface" value={activeDisk.busType ?? "Unknown"}/>
          <DataField name="Volumes" value={activeDisk.volumeLetters?.length ? activeDisk.volumeLetters.join(" · ") : "None assigned"}/>
          <DataField name="Device model" value={activeDisk.model ?? "Unavailable"}/>
        </div>
        <section className="performance-volume-section" aria-label="Volumes on selected physical disk">
          <GroupHeader label="Volume capacity" count={mountedDiskVolumes.length||undefined}/>
          {mountedDiskVolumes.length ? <div className="performance-volumes">
            {mountedDiskVolumes.map(volume=><div className="performance-volume-row" key={volume.mountPoint}>
              <Chip>{volume.mountPoint.slice(0,2).toUpperCase()}</Chip>
              <span className="performance-volume-name" title={volume.name}>{volume.name || "Local volume"} · {volume.fileSystem}</span>
              <span className="performance-volume-used">{bytes(volume.usedBytes)} / {bytes(volume.totalBytes)}</span>
              {volume.totalBytes>0
                ? <Meter value={volume.usedBytes} max={volume.totalBytes} width={72} tone="disk"/>
                : <span aria-hidden="true"/>}
            </div>)}
          </div> : <p className="performance-volume-empty">
            No accessible mounted-volume capacity information for this physical disk.
          </p>}
          {activeDisk.volumeMappingSource==="pdh-instance" &&
            <small className="performance-volume-source">Drive letters from Windows performance-counter names; direct volume mapping unavailable.</small>}
        </section>
      </>}
       {activeNetwork && <DiskTransferChart
         read={histories["net:receive:"+activeNetwork.name]??[]}
         write={histories["net:send:"+activeNetwork.name]??[]}
         timestamps={histories["time:net:"+activeNetwork.name]??[]}
         title="Traffic by direction"
         primaryLabel="Receive" secondaryLabel="Send"
          tone="network"
          grid={grid}
          onInspectTime={nativeRuntime?inspectInFlightTime:undefined}/>}
       {activeNetwork && <GroupHeader label="Link details"/>}
       {activeNetwork && <div className="performance-stats">
         <DataField name="Send" value={activeNetwork.transmitBytesPerSec !== null ? rate(activeNetwork.transmitBytesPerSec) : "Unavailable"}/>
         <DataField name="Receive" value={activeNetwork.receiveBytesPerSec !== null ? rate(activeNetwork.receiveBytesPerSec) : "Unavailable"}/>
         <DataField name="Total sent" value={bytes(activeNetwork.totalTransmitBytes)}/>
         <DataField name="Total received" value={bytes(activeNetwork.totalReceiveBytes)}/>
         <DataField name="Receive link speed" value={formatLinkBits(activeNetwork.details?.receiveLinkBps)}/>
         <DataField name="Transmit link speed" value={formatLinkBits(activeNetwork.details?.transmitLinkBps)}/>
         <DataField name="Receive link usage (approx.)" value={
           activeNetwork.receiveBytesPerSec!=null && (activeNetwork.details?.receiveLinkBps??0)>0
             ?percent(activeNetwork.receiveBytesPerSec*8/activeNetwork.details!.receiveLinkBps!*100):"Unavailable"}/>
         <DataField name="Transmit link usage (approx.)" value={
           activeNetwork.transmitBytesPerSec!=null && (activeNetwork.details?.transmitLinkBps??0)>0
             ?percent(activeNetwork.transmitBytesPerSec*8/activeNetwork.details!.transmitLinkBps!*100):"Unavailable"}/>
       </div>}
       {activeNetwork&&<NetworkDetails key={activeNetwork.name} adapter={activeNetwork}
         sampleCapturedAt={devices.snapshot?.capturedAt}/>}

      </div>
    </ScrollView>
    </div>
  </section>;
}
