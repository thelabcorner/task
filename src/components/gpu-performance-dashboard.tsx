import { memo, useEffect, useRef, useState } from "react";
import type { NvidiaGpu } from "../hooks/use-nvidia-monitor";
import type { GpuGraphMetric } from "../lib/workspace-preferences";
import { useWorkspacePreference } from "../lib/workspace-preferences";
import { closestTimedPoint, timeWindowPoints, type TimedPoint } from "../lib/performance-timeline";
import { bytes, percent } from "../lib/processes";
import { ContextMenu, type MenuEntry } from "./context-menu";
import { isTaskSuspended, subscribeTaskActivity } from "../lib/window-activity";
import { PerformanceGraphActions, PerformanceHeading } from "./performance-chrome";
import { BusyLabel, GroupHeader } from "./ui/workbench";
import { useTimeline, viewEnd } from "../lib/telemetry-timeline";
import { drawTimeOverlays, readOverlayInk, timeGridXs, type TimeOverlays } from "./time-graph-paint";
import {
  TimelineFoot, newestTime, timelineMenuEntries, timelineWindow, useSecondaryTimeline, useTimelineRepaint, valueAsOf,
} from "./timeline-secondary";

const METRICS: readonly { id: GpuGraphMetric; label: string; description: string }[] = [
  { id: "utilization", label: "GPU compute", description: "NVML overall GPU execution utilization; not WDDM 3D" },
  { id: "memoryController", label: "Memory controller", description: "GPU memory read/write activity; not VRAM capacity" },
  { id: "encoder", label: "Video encode", description: "NVML dedicated video-encoder utilization" },
  { id: "decoder", label: "Video decode", description: "NVML dedicated video-decoder utilization" },
];
const EMPTY: readonly number[] = [];
type Series = Readonly<Record<string, readonly number[]>>;

function metricKey(metric: GpuGraphMetric, index: number): string {
  if (metric === "utilization") return "gpu:" + index;
  return "gpu:" + (metric === "memoryController" ? "memory" :
    metric === "encoder" ? "encode" : "decode") + ":" + index;
}
function present(value: number | null | undefined): string {
  return value === null || value === undefined ? "Unavailable" : percent(value);
}
function hardwareValue(value: number | null | undefined, unit: string): string {
  return value === null || value === undefined ? "Unavailable" : value.toLocaleString() + " " + unit;
}
function exportGpuHistory(metric: string, values: readonly number[], times: readonly number[]) {
  const rows = ["captured_at_ms,value"];
  for (let i = 0; i < Math.min(values.length, times.length); i++) {
    const value = values[i];
    if (!Number.isFinite(times[i]) || !Number.isFinite(value)) continue;
    rows.push(times[i] + "," + value);
  }
  const url = URL.createObjectURL(new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "task-gpu-" + metric + "-history.csv";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type PlotProps = {
  title: string;
  description: string;
  values: readonly number[];
  timestamps: readonly number[];
  grid: boolean;
  max: number | null;
  format: (value: number) => string;
  metric?: GpuGraphMetric;
  onChoose?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onOpenMenu?: (x: number, y: number, at: number | null) => void;
  compact?: boolean;
  tone?: "gpu" | "disk";
  overlays?: TimeOverlays;
  liveOnly?: boolean;
};

export const GpuPlot = memo(function GpuPlot(props: PlotProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const hoverPointRef=useRef<TimedPoint|null>(null);
  const repaint = useRef<() => void>(() => {});
  const current = useRef(props);
  current.current = props;
  // The header reads the viewed time: the newest sample live, the sample at
  // the camera's right edge in history. Never an interpolated value.
  const view = useTimeline();
  const latest = valueAsOf(props.values, props.timestamps, viewEnd(view));
  useTimelineRepaint(() => repaint.current());
  useSecondaryTimeline(canvasRef, () => newestTime(current.current.timestamps));
  const missing = !Number.isFinite(props.max) || !props.max ||
    !props.values.some(Number.isFinite);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) return;
    let width = 0, height = 0, pixelRatio = 1;
    let visible = true, hoverX: number | null = null, hoverPoint: TimedPoint | null = null;
    let points: TimedPoint[] = [], frame = 0;
    const profiling = new URLSearchParams(location.search).get("perf-bench") === "1";
    const draw = () => {
      if (!width || !height || !visible || isTaskSuspended()) return;
      const started = profiling ? performance.now() : 0;
      const p = current.current;
      const css = getComputedStyle(canvas);
      const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
       const ink = color("--perf-" + (p.tone??"gpu"),
         p.tone==="disk"?"#56b0a4":"#a287ce");
      const background = color("--card", "#171717");
      const border = color("--task-grid", color("--border", "#3b3b3b"));
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      context.clearRect(0, 0, width, height);
      context.fillStyle = background;
      context.fillRect(0, 0, width, height);
      const left = 1, right = width - 1, top = 1, bottom = height - 1;
      const usableWidth = Math.max(1, right - left);
      const usableHeight = Math.max(1, bottom - top);
      const win = timelineWindow();
      const endAt = win.endAt ?? newestTime(p.timestamps) ?? Date.now();
      const timeWindow = { start: endAt - win.spanMs, end: endAt };
      if (p.grid) {
        context.beginPath();
        for (let n = 1; n < 4; n++) {
          const y = Math.round(top + usableHeight * n / 4) + .5;
          context.moveTo(left, y);
          context.lineTo(right, y);
        }
        for (const offset of timeGridXs(timeWindow, usableWidth, win.endAt === undefined, 10)) {
          const x = Math.round(left + offset) + .5;
          context.moveTo(x, top);
          context.lineTo(x, bottom);
        }
        context.strokeStyle = border;
        context.lineWidth = 1;
        context.stroke();
      }
      const domain = p.max && Number.isFinite(p.max) && p.max > 0 ? p.max : null;
      if (win.moving) hoverX = null;
      points = domain ? timeWindowPoints(p.values, p.timestamps, usableWidth, win.spanMs, false, win.endAt) : [];
      const y = (value: number) => bottom - Math.max(0, Math.min(1, value / domain!)) * usableHeight;
      // Only known live-only counters may claim an unarchived interval before
      // a recorder reply. Archive-backed counters use the coverage ledger.
      const firstAt = p.liveOnly ? p.timestamps.find((t,i) => Number.isFinite(t) && t > 0 && Number.isFinite(p.values[i])) : undefined;
      const overlay = p.overlays ?? (p.liveOnly ? { notRecorded: true, liveOldestAt: firstAt ?? null } : undefined);
      context.save();
      context.beginPath(); context.rect(left, top, usableWidth, usableHeight); context.clip();
      drawTimeOverlays(context, {x:left,y:top,w:usableWidth,h:usableHeight}, timeWindow, overlay, readOverlayInk(canvas), {labels:usableWidth>180});
      context.restore();
      for (let start = 0; start < points.length;) {
        let end = start + 1;
        while (end < points.length && !points[end].startsSegment) end++;
        context.beginPath();
        context.moveTo(left + points[start].x, y(points[start].value));
        for (let i = start + 1; i < end; i++) context.lineTo(left + points[i].x, y(points[i].value));
        if (end - start > 1) {
          context.lineTo(left + points[end - 1].x, bottom);
          context.lineTo(left + points[start].x, bottom);
          context.closePath();
          context.fillStyle = ink;
          context.globalAlpha = .17;
          context.fill();
          context.globalAlpha = 1;
        }
        context.beginPath();
        context.moveTo(left + points[start].x, y(points[start].value));
        for (let i = start + 1; i < end; i++) context.lineTo(left + points[i].x, y(points[i].value));
        context.lineWidth = 1.35;
        context.strokeStyle = ink;
        context.stroke();
        if (end === start + 1) {
          context.beginPath();
          context.arc(left + points[start].x, y(points[start].value), 1.5, 0, Math.PI * 2);
          context.fillStyle = ink;
          context.fill();
        }
        start = end;
      }
      if (hoverX !== null && points.length) {
        hoverPoint = closestTimedPoint(points, hoverX - left);
        if (hoverPoint) {
          const x = left + hoverPoint.x;
          context.strokeStyle = color("--muted-foreground", "#999");
          context.lineWidth = 1;
          context.beginPath();
          context.moveTo(Math.round(x) + .5, top);
          context.lineTo(Math.round(x) + .5, bottom);
          context.stroke();
          context.beginPath();
          context.arc(x, y(hoverPoint.value), 3, 0, Math.PI * 2);
          context.fillStyle = ink;
          context.fill();
          if (tooltipRef.current) {
            const instant = new Date(hoverPoint.time).toLocaleTimeString();
            tooltipRef.current.textContent = p.title + ": " + p.format(hoverPoint.value) + " · " + instant;
            tooltipRef.current.style.left = Math.max(4, Math.min(width - 170, x + 10)) + "px";
            tooltipRef.current.hidden = false;
          }
        }
       } else if (tooltipRef.current) tooltipRef.current.hidden = true;
       hoverPointRef.current=hoverPoint;
       if (profiling) {
        const host = window as Window & {
          __taskGpuDrawMs?: {metric: string; milliseconds: number; points: number}[];
        };
        const samples = host.__taskGpuDrawMs ?? (host.__taskGpuDrawMs = []);
        samples.push({metric: p.title, milliseconds: performance.now() - started, points: points.length});
        if (samples.length > 600) samples.shift();
      }
    };
    const schedule = () => {
      if (frame || isTaskSuspended()) return;
      frame = requestAnimationFrame(() => { frame = 0; draw(); });
    };
    const measure = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      width = rect.width;
      height = rect.height;
      pixelRatio = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.round(width * pixelRatio), h = Math.round(height * pixelRatio);
      if (w !== canvas.width || h !== canvas.height) {
        canvas.width = w;
        canvas.height = h;
      }
      schedule();
    };
     const move = (event: PointerEvent) => {
       hoverX = event.clientX - canvas.getBoundingClientRect().left;
       hoverPoint=points.length?closestTimedPoint(points,hoverX-1):null;
       hoverPointRef.current=hoverPoint;
       schedule();
     };
    const leave = () => {
      hoverX = null;
      hoverPoint = null;
      hoverPointRef.current=null;
      if (tooltipRef.current) tooltipRef.current.hidden = true;
      schedule();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    const intersection = new IntersectionObserver(entries => {
      visible = entries[0]?.isIntersecting ?? true;
      if (visible) schedule();
    });
    intersection.observe(canvas);
    const theme = new MutationObserver(schedule);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const visibility = () => {
      if(isTaskSuspended()){
        cancelAnimationFrame(frame);frame=0;
      } else measure();
    };
    document.addEventListener("visibilitychange", visibility);
    const unsubscribeActivity=subscribeTaskActivity(visibility);
    canvas.addEventListener("pointermove", move, { passive: true });
    canvas.addEventListener("pointerleave", leave);
    repaint.current = schedule;
    measure();
    return () => {
      observer.disconnect();
      intersection.disconnect();
      theme.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      unsubscribeActivity();
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerleave", leave);
      cancelAnimationFrame(frame);
      repaint.current = () => {};
    };
  }, []);
  useEffect(() => { repaint.current(); }, [props.values, props.timestamps, props.grid, props.max, props.overlays, props.liveOnly, view.spanMs, view.endAt]);
  useEffect(() => {
    if (!props.overlays?.pending) return;
    const timer = window.setTimeout(() => repaint.current(), 160);
    return () => window.clearTimeout(timer);
  }, [props.overlays?.pendingSince]);

  return <article className={"gpu-plot" + (props.compact ? " gpu-plot-memory" : "")}
    data-tone={props.tone??"gpu"}
    data-gpu-metric={props.metric ?? props.title}
    onContextMenu={event => {
      if (!props.onOpenMenu) return;
      event.preventDefault();
      const point=event.target===canvasRef.current?hoverPointRef.current:null;
      props.onOpenMenu(event.clientX,event.clientY,point?.time??null);
    }}>
    <header className="gpu-plot-head">
      {props.onChoose ?
        <button className="gpu-plot-select" type="button" title={props.description}
          aria-label={"Choose GPU metric for " + props.title}
          onClick={props.onChoose}>{props.title}<span aria-hidden="true">⌄</span></button> :
        <span className="gpu-plot-title" title={props.description}>{props.title}</span>}
      <strong>{latest === undefined || !Number.isFinite(latest) || missing
        ? "Unavailable" : props.format(latest)}</strong>
    </header>
    <div className="gpu-plot-body timeline-surface">
       <canvas ref={canvasRef} role="img" tabIndex={0}
         aria-label={props.title + ": " + (missing ? "counter unavailable" : "observed history. Drag or use arrow keys to move through time")}
         data-samples={props.values.length}
         onKeyDown={event=>{
           if(event.key!=="ContextMenu"&&!(event.shiftKey&&event.key==="F10"))return;
           event.preventDefault();
           const rect=event.currentTarget.getBoundingClientRect();
           const at=hoverPointRef.current?.time??props.timestamps.at(-1)??null;
           props.onOpenMenu?.(rect.left+12,rect.top+12,at);
         }}/>
      {missing && !props.overlays?.pending && <span className="gpu-plot-unavailable">{props.description}</span>}
      <div className="gpu-plot-tooltip" ref={tooltipRef} hidden/>
    </div>
  </article>;
});

export const GpuPerformanceDashboard = memo(function GpuPerformanceDashboard({
  gpu, series, grid, onGrid,
  temperature, windowsGpu,onInspectTime,overlays,
}: {
  gpu: NvidiaGpu;
  series: Series;
  grid: boolean;
  onGrid: () => void;
  onInspectTime?:(at:number)=>void;
  overlays?: TimeOverlays;
  temperature: string;
  /** Status of the independent WDDM source of shared GPU usage. */
  windowsGpu: {status: "initializing" | "ready" | "unavailable"; message: string | null};
}) {
  const [graphs, setGraphs] = useWorkspacePreference("gpuGraphs");
  const [layout,setLayout] = useWorkspacePreference("gpuNvmlLayout");
  const [menu, setMenu] = useState<{ slot: number; x: number; y: number; at:number|null } | null>(null);
  // Pause is the shared timeline detaching at now; history stays scrubbable.
  const shown = series;
  const times = shown["time:gpu:" + gpu.index] ?? EMPTY;
  const dedicated = shown["gpu:used:" + gpu.index] ?? EMPTY;
  const sharedState = windowsGpu.status === "ready"
    ? "Windows GPU counters are ready, but this NVIDIA adapter could not be matched unambiguously. Select its WDDM entry in the resource list to inspect shared memory."
    : windowsGpu.status === "unavailable"
      ? "Windows GPU counters are unavailable. The background collector retries automatically; shared usage cannot be derived from NVIDIA framebuffer usage."
      : "Reading the Windows GPU memory collector. Shared usage will appear once the adapter is identified.";
  const select = (slot: number, metric: GpuGraphMetric) =>
    setGraphs(current => current.map((item, i) => i === slot ? metric : item) as typeof current);
  const menuMetric=menu===null||layout==="overall"||menu.slot<0
    ?"utilization":graphs[menu.slot];
  const menuSeries=shown[metricKey(menuMetric,gpu.index)]??EMPTY;
  const menuReading=menuSeries.at(-1);
  const anchorAt=()=>newestTime(times);
  const inspectionEntry:MenuEntry={
    id:"inspect-flight-recorder",label:"Inspect this time in Flight Recorder",
    disabled:menu?.at===null||menu?.at===undefined||!onInspectTime,
    onSelect:()=>{if(menu?.at!==null&&menu?.at!==undefined)onInspectTime?.(menu.at);},
  };
  const controls:MenuEntry[]=[
    {type:"separator",id:"presentation"},
    {id:"grid",label:"Show grid",checked:grid,onSelect:onGrid},
    ...timelineMenuEntries(anchorAt),
  ];
  const entries:MenuEntry[]=menu?.slot===-1
    ?[inspectionEntry,...controls]
    :[
      ...METRICS.map(item=>({
        id:item.id,label:item.label,checked:menuMetric===item.id,
        description:item.description,
        onSelect:()=>{if(menu&&menu.slot>=0)select(menu.slot,item.id);},
      })),
      ...controls,
      inspectionEntry,
      {type:"separator",id:"share"},
      {id:"copy",label:"Copy GPU reading",onSelect:()=>{
        const label=METRICS.find(item=>item.id===menuMetric)!.label;
        void navigator.clipboard?.writeText(gpu.name+" · "+label+": "+
          (menuReading===undefined||!Number.isFinite(menuReading)?"Unavailable":percent(menuReading)));
      }},
      {id:"export",label:"Export measured graph CSV",onSelect:()=>
        exportGpuHistory(menuMetric,menuSeries,times)},
      {id:"reset",label:"Reset graph choices",onSelect:()=>
        setGraphs(["utilization","memoryController","encoder","decoder"])},
    ];
  const fields: readonly [string, string][] = [
    ["GPU utilization", present(gpu.utilizationPercent)],
    ["Dedicated GPU memory", gpu.memoryUsedBytes === null || gpu.memoryTotalBytes === null ?
      "Unavailable" : bytes(gpu.memoryUsedBytes) + " / " + bytes(gpu.memoryTotalBytes)],
    ["Memory controller", present(gpu.memoryControllerPercent)],
    ["Video encoder", present(gpu.encoderPercent)],
    ["Video decoder", present(gpu.decoderPercent)],
    ["Temperature", temperature],
    ["Fan speed", hardwareValue(gpu.fanPercent, "%")],
    ["Power draw", gpu.powerWatts === null ? "Unavailable" : gpu.powerWatts.toFixed(1) + " W"],
    ["Graphics clock", hardwareValue(gpu.graphicsClockMhz, "MHz")],
    ["Memory clock", hardwareValue(gpu.memoryClockMhz, "MHz")],
    ["Performance state", gpu.performanceState === null ? "Unavailable" : "P" + gpu.performanceState],
    ["Driver version", gpu.driverVersion ?? "Unavailable"],
    ["Adapter", gpu.uuid ?? "GPU " + gpu.index],
  ];
  return <section className="gpu-dashboard" aria-label={"GPU " + gpu.index + " performance"}>
    <PerformanceHeading name={"GPU "+gpu.index} subtitle={gpu.name}/>
    <div className="gpu-dashboard-toolbar">
      <div className="gpu-layout-segment" role="group" aria-label="GPU graph layout">
        <button type="button" className={layout==="overall"?"active":""}
          aria-pressed={layout==="overall"} onClick={()=>setLayout("overall")}>Overall</button>
        <button type="button" className={layout==="engines"?"active":""}
          aria-pressed={layout==="engines"} onClick={()=>setLayout("engines")}>Engines</button>
      </div>
      <PerformanceGraphActions grid={grid} onGrid={onGrid} anchorAt={anchorAt}/>
    </div>
    {layout==="overall" && <div className="gpu-overall-plot">
       <GpuPlot title="Overall GPU execution" description="NVIDIA NVML device-wide utilization (not a sum of engine percentages)"
         values={shown["gpu:"+gpu.index]??EMPTY} timestamps={times}
         overlays={overlays}
         grid={grid} max={100} format={percent}
         onOpenMenu={(x,y,at)=>setMenu({slot:0,x,y,at})}/>
    </div>}
    {layout==="engines" && <div className="gpu-engine-grid">
      {graphs.map((metric, slot) => {
        const description = METRICS.find(item => item.id === metric)!;
        return <GpuPlot key={slot} metric={metric} title={description.label}
          description={description.description}
          values={shown[metricKey(metric, gpu.index)] ?? EMPTY} timestamps={times}
          overlays={metric==="utilization"?overlays:undefined} liveOnly={metric!=="utilization"}
          grid={grid} max={100} format={percent}
          onChoose={event => {
            const r = event.currentTarget.getBoundingClientRect();
            setMenu({ slot, x: r.left, y: r.bottom, at:null });
          }}
          onOpenMenu={(x,y,at)=>setMenu({slot,x,y,at})}/>
      })}
    </div>}
    <TimelineFoot note={times.length+" measured samples"}/>
    <GroupHeader label="GPU memory"/>
    <div className="gpu-memory-grid">
      <GpuPlot title="Dedicated GPU memory" description="Observed framebuffer allocation (NVML)"
        liveOnly
        values={dedicated} timestamps={times} grid={grid}
         max={gpu.memoryTotalBytes} format={bytes} compact
          onOpenMenu={(x,y,at)=>setMenu({slot:-1,x,y,at})}/>
      <div className="gpu-memory-source-status" role="status">
        <span>Shared GPU memory</span>
        {windowsGpu.status === "initializing"
          ? <strong><BusyLabel reveal>Connecting to Windows GPU counters</BusyLabel></strong>
          : <strong>Counter unavailable</strong>}
        <p>{sharedState}</p>
        {windowsGpu.message && <small title={windowsGpu.message}>Windows diagnostic: {windowsGpu.message}</small>}
      </div>
    </div>
    <TimelineFoot note="NVML device memory, not WDDM process commitment"/>
    <GroupHeader label="GPU details"/>
    <div className="gpu-dashboard-stats" aria-label="GPU measurements">
      {fields.map(([label, value]) => <div className="gpu-dashboard-stat" key={label}>
        <span>{label}</span><strong title={value}>{value}</strong>
      </div>)}
    </div>
    <details className="performance-counter-note"><summary>About NVIDIA NVML counters</summary>
      <p>NVML overall GPU execution is not the Windows 3D engine counter, and memory-controller
      activity is not the Copy engine. WDDM 3D, Copy, shared budget and hardware-reserved memory
      need separate Windows adapter counters. Unsupported values are shown as unavailable.</p>
    </details>
     {menu && <ContextMenu label="GPU performance" position={{ x: menu.x, y: menu.y }}
      entries={entries} onClose={() => setMenu(null)}/>}
  </section>;
});
