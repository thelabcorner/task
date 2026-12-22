import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ArrowDownWideNarrow, ChevronDown, ChevronRight, Download, History, Layers3, Pin, RotateCcw, SkipForward, ZoomIn, ZoomOut } from "lucide-react";
import { bytes } from "../lib/processes";
import { panCompositionTime, zoomCompositionTime } from "../lib/resource-composition-time";
import { useProcessAttribution } from "../hooks/use-process-attribution";
import { continuousCompositionObservation, coverLowerPaintSeam, prepareCompositionPaint } from "../lib/resource-composition-render";
import { assignCompositionColors, createCompositionColorState } from "../lib/resource-composition-colors";
import {
  COMPOSITION_WARMING_ISSUE, compareCompositionInterval, reconcileCpuComposition,
  createCompositionProjectionCache, projectComposition,
  type CompositionProjectionCache, type AttributionHistory, type CompositionMetric,
  type CompositionMode, type CompositionPoint, type CompositionRank,
} from "../lib/resource-composition";
import { inspectRecorderProcessAt } from "../lib/flight-recorder-process-focus";
import { changeWorkspace } from "../lib/workspace-preferences";
import { isTaskSuspended, subscribeTaskActivity } from "../lib/window-activity";
import { PerformanceGraphActions } from "./performance-chrome";
import { ContextMenu, type MenuEntry } from "./context-menu";
import { CompactSelect } from "./compact-select";
import { IconButton, SearchField, WbButton, WarmingLabel } from "./ui/workbench";
import {
  createImageNameGroupingCache, groupingCompatibleSelection, projectImageNameComposition,
  type CompositionGrouping, type CompositionContributorKey,
} from "../lib/resource-composition-grouping";
import {
  createRosterTreeCache, parseExactProcessBirth,
  projectRosterTreeComposition, rosterTreeForProcessAt,
} from "../lib/resource-composition-tree";

type Props = {
  history: AttributionHistory;
  metric: CompositionMetric;
  mode: Exclude<CompositionMode, "total">;
  grouping: CompositionGrouping;
  onGrouping: (grouping: CompositionGrouping) => void;
  rank: CompositionRank;
  onRank: (rank: CompositionRank) => void;
  span: 60 | 90;
  grid: boolean;
  onSpan: (span: 60 | 90) => void;
  onGrid: () => void;
  paused: boolean;
  onPause: () => void;
  onResume: () => void;
  onWindowChange?: (windowMs: number) => void;
  error: string | null;
  pending: boolean;
  /** CPU tile's independently published native snapshot; compare only when
   * its observation timestamp is exactly the composition frame timestamp. */
  snapshotCpu?: number | null;
  snapshotCapturedAt?: number | null;
  /** Leading controls of the single 28px toolbar row (visualization switch + hint). */
  toolbar?: ReactNode;
};
type Plot = { left: number; right: number; top: number; bottom: number };
type Drag = { pointer: number; x: number; end: number; span: number; type: "pan" | "select"; moved: boolean };
type SavedView = {
  windowMs:number;endAt:number|null;selected:CompositionContributorKey|null;
  pinned:CompositionContributorKey[];interval:[number,number]|null;pauseAnchor:number|null;
};
/** Session-scoped view choices only; native measurement history never lives here. */
const savedViews = new Map<string,SavedView>();
// The source ring has 360 frames, slightly longer than the five-minute
// display horizon at the usual 900ms cadence. Historical reentry must
// recover all available source frames, not just the live viewport.
const FULL_NATIVE_HISTORY_MS=360*900;

type SurfaceProps = Omit<Props,"history"|"error"|"pending"|"onWindowChange">;

/** The active composition surface owns the heavy client history. Total,
 * unsupported resources and workspace exit unmount it; CPU/memory and
 * grouping switches share the same subscription while composition is active.
 * Only the small camera/selection preferences survive in savedViews. */
export function ResourceCompositionSurface(props:SurfaceProps){
  const key=props.metric+":"+props.grouping;
  const saved=savedViews.get(key);
  const [request,setRequest]=useState<{key:string;windowMs:number}|null>(null);
  const initialWindow=saved?.endAt!=null?FULL_NATIVE_HISTORY_MS:
    saved?.windowMs??props.span*1000;
  const requestedWindow=request?.key===key?request.windowMs:initialWindow;
  const attribution=useProcessAttribution(true,requestedWindow);
  const changeWindow=useCallback((windowMs:number)=>{
    setRequest(previous=>previous?.key===key&&previous.windowMs===windowMs
      ?previous:{key,windowMs});
  },[key]);
  return <ResourceCompositionChart {...props} key={key}
    history={attribution.history} error={attribution.error} pending={attribution.pending}
    onWindowChange={changeWindow}/>;
}
const PLOT: Plot = {left: 51, right: 12, top: 13, bottom: 27};
const COLORS = 12;
const readableTime = (time: number) => new Date(time).toLocaleTimeString(undefined, {
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const formatValue = (metric: CompositionMetric, value: number | null) =>
  value === null ? "—" : metric === "cpu" ? value.toFixed(2) + "%" :
    value < 0 ? "−" + bytes(-value * 1024 ** 3) : bytes(value * 1024 ** 3);
const formatDelta = (metric: CompositionMetric, value: number | null) =>
  value === null ? "—" : (value > 0 ? "+" : "") + formatValue(metric, value);
const frameAt = (points: readonly CompositionPoint[], time: number) => {
  if (!points.length) return null;
  let lo = 0, hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(points[lo-1].time-time) < Math.abs(points[lo].time-time)) lo--;
  return points[lo];
};
const colorToken = (index:number) => index===-1?"--composition-other":
  index===-2?"--composition-unattributed":"--composition-series-"+(index%COLORS+1);
const colorFallback = (index:number) => index===-1?"#777d8b":
  index===-2?"#555963":"#8792b7";
const colorAt = (style: CSSStyleDeclaration, index: number) =>
  style.getPropertyValue(colorToken(index)).trim()||colorFallback(index);
const colorCss = (index:number) => "var("+colorToken(index)+","+colorFallback(index)+")";

/** Immutable chart projection, imperative Canvas paint, and TASK-native controls.
 * The graph does not own native sampling, process handles, or a permanent RAF. */
export function ResourceCompositionChart({
  history, metric, mode, grouping, onGrouping, rank, onRank, span, grid, paused, onPause, onResume,
  onSpan, onGrid, onWindowChange, error, pending, snapshotCpu, snapshotCapturedAt, toolbar,
}: Props) {
  const viewKey=metric+":"+grouping;
  const [windowMs, setWindowMs] = useState<number>(()=>savedViews.get(viewKey)?.windowMs??span*1000);
  const [endAt, setEndAt] = useState<number | null>(()=>savedViews.get(viewKey)?.endAt??null);
  const [selected, setSelected] = useState<CompositionContributorKey | null>(()=>savedViews.get(viewKey)?.selected??null);
  const [pinned, setPinned] = useState<CompositionContributorKey[]>(()=>savedViews.get(viewKey)?.pinned??[]);
  const [interval, setInterval] = useState<[number, number] | null>(()=>savedViews.get(viewKey)?.interval??null);
  const pauseAnchor = useRef<number|null>(savedViews.get(viewKey)?.pauseAnchor??null);
  const [query, setQuery] = useState("");
  const [showLegend, setShowLegend] = useState(true);
  const [expandedGroup,setExpandedGroup]=useState<string|null>(null);
  const [menu, setMenu] = useState<{x:number;y:number}|null>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const raf = useRef(0);
  const paint = useRef<() => void>(() => {});
  const drag = useRef<Drag | null>(null);
  const pendingSelection = useRef<[number, number] | null>(null);
  const hover = useRef<{x:number;time:number;layer:number|null}|null>(null);
  const storedOrder = useRef<CompositionContributorKey[]>([]);
  const colorAssignment = useRef(createCompositionColorState());
  // Derived, bounded visible-window data only. A cache belongs to the
  // mounted chart and disappears on tab leave; native sampling stays separate.
  const projectionCache=useRef<CompositionProjectionCache|null>(null);
  projectionCache.current ??= createCompositionProjectionCache();
  const imageCache=useRef(createImageNameGroupingCache());
  const treeCache=useRef(createRosterTreeCache());

  // A standard 60/90s toggle restores that exact window, unlike an independent
  // scale slider which could silently override the selected existing preset.
  const priorSpan=useRef(span);
  useEffect(() => {
    if(priorSpan.current===span)return;
    priorSpan.current=span;setWindowMs(span*1000);
  }, [span]);
  useEffect(()=>{
    savedViews.set(viewKey,{windowMs,endAt,selected,pinned,interval,pauseAnchor:pauseAnchor.current});
  },[viewKey,windowMs,endAt,selected,pinned,interval,paused]);
  // Fetch the full bounded horizon for a restored detached camera, or if
  // a detached range reaches older-than-loaded history. An ordinary pause
  // in an already loaded viewport must not cause a multi-megabyte backfill.
  // Latch for this detached inspection to avoid repeatedly fetching an
  // expired range as the native ring advances.
  const detachedBackfill=useRef(savedViews.get(viewKey)?.endAt!=null);
  if(endAt===null)detachedBackfill.current=false;
  else if(!history.frames.length ||
    history.truncated&&history.frames[0].capturedAt>endAt-windowMs)
    detachedBackfill.current=true;
  const requestedWindowMs=endAt!==null&&detachedBackfill.current
    ?FULL_NATIVE_HISTORY_MS:windowMs;
  useEffect(() => { onWindowChange?.(requestedWindowMs); }, [requestedWindowMs, onWindowChange]);
  const projection = useMemo(() => grouping==="tree"
    ? projectRosterTreeComposition(
      history,metric,windowMs,endAt,9,
      pinned.filter((id):id is string=>typeof id==="string"),
      storedOrder.current.filter((id):id is string=>typeof id==="string"),
      rank,projectionCache.current??undefined,treeCache.current)
    : grouping==="name" ? projectImageNameComposition(
      history,metric,windowMs,endAt,9,
      pinned.filter((id):id is string=>typeof id==="string"),
      storedOrder.current.filter((id):id is string=>typeof id==="string"),
      rank,projectionCache.current??undefined,imageCache.current)
    : projectComposition(
      history,metric,windowMs,endAt,9,
      pinned.filter((id):id is number=>typeof id==="number"),
      storedOrder.current.filter((id):id is number=>typeof id==="number"),
      rank,projectionCache.current??undefined),
  [history, metric, grouping, windowMs, endAt, pinned, rank]);
  const contributors = useMemo(() => assignCompositionColors(
    projection.contributors,colorAssignment.current,
  ),[projection.contributors]);
  // Calculate cumulative stack boundaries once, rather than allocating and
  // summing a layer prefix for every trapezoid in every Canvas repaint.
  const paintGeometry = useMemo(() => prepareCompositionPaint(
    projection.points, projection.range, contributors.length,
    Math.max(6000, windowMs/100), mode==="relative",
  ), [projection, windowMs, mode]);
  const comparison = useMemo(() => interval ?
    compareCompositionInterval(projection,interval) : null,[projection,interval]);
  const order = contributors.map(c=>c.id)
    .filter(id=>id!=="other"&&id!=="unattributed");
  useEffect(() => { storedOrder.current = order; }, [order.join(",")]);
  const atLive = endAt === null;
  const cpuAccounting=metric==="cpu"?reconcileCpuComposition(
    projection.points.at(-1)??null,
    snapshotCpu!=null && snapshotCapturedAt!=null
      ? {cpu:snapshotCpu,capturedAt:snapshotCapturedAt}:null,
    !atLive,
  ):null;
  const latest = history.frames.at(-1)?.capturedAt ?? 0;
  useEffect(()=>{
    if(paused && pauseAnchor.current===null && endAt===null && latest>0){
      pauseAnchor.current=latest;
      setEndAt(latest);
    }else if(!paused && pauseAnchor.current!==null){
      if(endAt===pauseAnchor.current)setEndAt(null);
      pauseAnchor.current=null;
    }
  },[paused,endAt,latest]);
  const earliest = history.frames[0]?.capturedAt ?? latest;
  const expired = endAt !== null && history.frames.length>0 && endAt<earliest;
  const fullRange = Math.max(1, latest - earliest);
  const valueMax = useMemo(() => Math.max(projection.totalScale,
    ...projection.points.map(point => point.values.reduce((sum,v)=>sum+v,0))), [projection]);
  const palette = useCallback(() => {
    const style = host.current ? getComputedStyle(host.current) : null;
    return contributors.map(c=>style?colorAt(style,c.colorIndex):"#8792b7");
  }, [contributors]);
  const valueAt = useCallback((point:CompositionPoint, index:number):number => {
    if (mode === "composition") return point.values[index] ?? 0;
    const denom = point.attributed;
    if (index === contributors.length - 1) return 0; // unknown is not attributed
    return denom > 0 ? 100*(point.values[index]??0)/denom : 0;
  }, [mode, contributors.length]);
  const scaleMax = mode === "relative" ? 100 : valueMax;
  const xOf = (time:number, left:number, width:number) => left + (time-projection.range[0])*
    width / Math.max(1, projection.range[1]-projection.range[0]);
  const timeAt = useCallback((x:number,width:number) =>
    projection.range[0] + clamp((x-PLOT.left)/Math.max(1,width-PLOT.left-PLOT.right),0,1)
      *(projection.range[1]-projection.range[0]),[projection.range]);
  const visibleTime = (time:number) => time >= projection.range[0] && time <= projection.range[1];

  paint.current = () => {
    const element=canvas.current, wrapper=host.current;
    if (!element || !wrapper) return;
    const rect=element.getBoundingClientRect();
    const w=rect.width,h=rect.height;
    if (w <= 0 || h <= 0) return;
    const ctx=element.getContext("2d", {alpha:false});
    if (!ctx) return;
    // Bound canvas backing memory even on very large/high-DPI monitors.
    // 6M pixels require at most 24 MiB for one RGBA8 render target.
    const dpr=Math.max(.1,Math.min(
      2.5,window.devicePixelRatio || 1,Math.sqrt(6_000_000/Math.max(1,w*h)),
    ));
    const dw=Math.max(1,Math.ceil(w*dpr)), dh=Math.max(1,Math.ceil(h*dpr));
    if (element.width!==dw||element.height!==dh) {element.width=dw;element.height=dh;}
    ctx.setTransform(dpr,0,0,dpr,0,0);
    const style=getComputedStyle(wrapper);
    const ink=style.getPropertyValue("--foreground").trim()||"#eee";
    const muted=style.getPropertyValue("--muted-foreground").trim()||"#999";
    const background=style.getPropertyValue("--card").trim()||"#202024";
    const lines=style.getPropertyValue("--task-grid").trim()||"#34363a";
    const reference=style.getPropertyValue(metric==="cpu"?"--chart-cpu":"--chart-memory").trim()||ink;
    ctx.fillStyle=background;ctx.fillRect(0,0,w,h);
    const width=Math.max(1,w-PLOT.left-PLOT.right);
    const height=Math.max(1,h-PLOT.top-PLOT.bottom);
    const top=PLOT.top, bottom=top+height, left=PLOT.left;
    const yOf=(v:number)=>bottom-clamp(v/Math.max(.001,scaleMax),0,1)*height;
    ctx.font="10px Inter, Segoe UI, sans-serif";
    ctx.textBaseline="middle";
    ctx.fillStyle=muted;
    for(let t=0;t<=4;t++){
      const fraction=t/4, y=bottom-fraction*height;
      if(grid){ctx.strokeStyle=lines;ctx.lineWidth=.7;ctx.beginPath();ctx.moveTo(left,y);ctx.lineTo(left+width,y);ctx.stroke();}
      const v=fraction*scaleMax;
      const label=mode==="relative"||metric==="cpu"?v.toFixed(0)+"%":v.toFixed(0);
      ctx.textAlign="right";ctx.fillText(label,left-8,y);
    }
    for(let t=0;t<=4;t++){
      const x=left+t*width/4;
      if(grid){ctx.strokeStyle=lines;ctx.lineWidth=.6;ctx.beginPath();ctx.moveTo(x,top);ctx.lineTo(x,bottom);ctx.stroke();}
      ctx.textAlign=t===0?"left":t===4?"right":"center";
      ctx.fillStyle=muted;
      ctx.fillText(t===4&&atLive?"Now":readableTime(projection.range[0]+t*
        (projection.range[1]-projection.range[0])/4),x,t===0?h-11:h-11);
    }
    const points=projection.points.filter(p=>visibleTime(p.time));
    const colors=palette();
    // Each contributor is painted at its own observed CPU readiness, not
    // blanked because an unrelated process started without a baseline.
    // Unknown selected CPU layers break independently while measured peers
    // and the system/unattributed residual remain visible.
    const paintLayer=(layer:number,fill:string)=>{
      if(mode==="relative"&&layer===contributors.length-1)return;
      ctx.fillStyle=fill;
      const lower=paintGeometry.lowers[layer],upper=paintGeometry.uppers[layer];
      // Adjacent opaque paths can still expose antialiased background pixels
      // along their shared subpixel edge. Paint bottom-up and let each upper
      // band cover at most one backing-store pixel of the band below. This is
      // raster seam coverage only; hit-testing, values and exports stay exact.
      const seamOverlap=layer===0?0:Math.max(.35,1/dpr);
      const lowerY=(i:number)=>coverLowerPaintSeam(yOf(lower[i]),yOf(upper[i]),seamOverlap);
      for(const run of paintGeometry.runsByLayer[layer]){
        ctx.beginPath();
        const firstX=xOf(paintGeometry.times[run.first],left,width);
        ctx.moveTo(firstX,lowerY(run.first));
        for(let i=run.first;i<=run.last;i++)
          ctx.lineTo(xOf(paintGeometry.times[i],left,width),yOf(upper[i]));
        for(let i=run.last;i>=run.first;i--)
          ctx.lineTo(xOf(paintGeometry.times[i],left,width),lowerY(i));
        ctx.closePath();ctx.fill();
      }
    };
    // Shared stack boundaries are rasterized by separate Canvas paths. The
    // one-device-pixel overlap in paintLayer covers antialias seams without
    // changing any native boundary used by interaction or export.
    ctx.globalAlpha=1;
    for(let layer=0;layer<contributors.length;layer++)
      paintLayer(layer,colors[layer]);
    // Keep the existing focus treatment while preserving a completely painted
    // base stack: dim nonselected bands toward the chart surface in a second
    // pass instead of leaving their edges translucent against the canvas.
    if(selected!==null){
      ctx.globalAlpha=.82;
      for(let layer=0;layer<contributors.length;layer++)
        if(contributors[layer].id!==selected)paintLayer(layer,background);
    }
    ctx.globalAlpha=1;
    if(metric==="cpu"){
      // An unready process is not an observed zero. Keep its exact adjacent-
      // sample wedge visibly filled as unassigned, using a soft theme-aware
      // tint and sparse hatch rather than a dark wash that resembles a hole.
      // Never extend this mark across a missing native sequence.
      const qualityPath=new Path2D();
      let hasQuality=false;
      for(let layer=0;layer<contributors.length;layer++){
        if(mode==="relative"&&layer===contributors.length-1)continue;
        const lower=paintGeometry.lowers[layer],upper=paintGeometry.uppers[layer];
        for(const edge of paintGeometry.qualityEdgesByLayer[layer]){
          const x0=xOf(paintGeometry.times[edge.first],left,width);
          const x1=xOf(paintGeometry.times[edge.last],left,width);
          qualityPath.moveTo(x0,yOf(lower[edge.first]));
          qualityPath.lineTo(x0,yOf(upper[edge.first]));
          qualityPath.lineTo(x1,yOf(upper[edge.last]));
          qualityPath.lineTo(x1,yOf(lower[edge.last]));
          qualityPath.closePath();
          hasQuality=true;
        }
      }
      if(hasQuality){
        const qualityFill=style.getPropertyValue("--composition-partial-fill").trim()||
          "rgba(125,142,164,.10)";
        const qualityHatch=style.getPropertyValue("--composition-partial-hatch").trim()||
          "rgba(65,81,104,.34)";
        ctx.save();
        ctx.globalAlpha=1;
        ctx.fillStyle=qualityFill;
        ctx.fill(qualityPath);
        ctx.clip(qualityPath);
        // Wide, fine hatches preserve the contributor colors underneath. A
        // repeated dark outline made these small uncertainty triangles read
        // as black voids, especially in the light palette.
        ctx.strokeStyle=qualityHatch;ctx.lineWidth=.55;ctx.beginPath();
        for(let x=left-height;x<left+width;x+=12){
          ctx.moveTo(x,bottom);ctx.lineTo(x+height,top);
        }
        ctx.stroke();
        ctx.restore();
      }
      // Short quality ticks mark partial-roster samples at the top edge too.
      // The hatched band itself remains the primary local visual cue.
      ctx.fillStyle=muted;ctx.globalAlpha=.48;
      for(const point of points){
        if(point.coverage>=1)continue;
        ctx.fillRect(xOf(point.time,left,width)-.65,top,1.3,4);
      }
      ctx.globalAlpha=1;
    }
    // Reference line is intentionally independent of the stack when source
    // accounting is partial or incompatible. Never force-fit contributors.
    if(mode==="composition"&&points.length){
      ctx.beginPath();let last:CompositionPoint|null=null;
      for(const p of points){
        if(last===null||!continuousCompositionObservation(last,p,Math.max(6000,windowMs/100)))
          ctx.moveTo(xOf(p.time,left,width),yOf(p.total));
        else ctx.lineTo(xOf(p.time,left,width),yOf(p.total));
        last=p;
      }
      ctx.strokeStyle=reference;ctx.lineWidth=1.15;ctx.stroke();
    }
    const marks= pendingSelection.current ?? interval;
    if(marks){
      const x0=clamp(xOf(Math.min(...marks),left,width),left,left+width);
      const x1=clamp(xOf(Math.max(...marks),left,width),left,left+width);
      ctx.fillStyle=ink;ctx.globalAlpha=.09;
      ctx.fillRect(x0,top,Math.max(1,x1-x0),height);
      ctx.globalAlpha=.65;ctx.strokeStyle=ink;
      ctx.setLineDash([3,3]);
      for(const x of [x0,x1]){ctx.beginPath();ctx.moveTo(x,top);ctx.lineTo(x,bottom);ctx.stroke();}
      ctx.setLineDash([]);ctx.globalAlpha=1;
    }
    const pointer=hover.current;
    if(pointer&&pointer.time>=projection.range[0]&&pointer.time<=projection.range[1]){
      const x=xOf(pointer.time,left,width);
      ctx.strokeStyle=ink;ctx.lineWidth=.8;ctx.globalAlpha=.65;
      ctx.beginPath();ctx.moveTo(x,top);ctx.lineTo(x,bottom);ctx.stroke();ctx.globalAlpha=1;
    }
  };
  const draw = useCallback(() => {
    if(raf.current){cancelAnimationFrame(raf.current);raf.current=0;}
    if(isTaskSuspended())return;
    raf.current=requestAnimationFrame(()=>{
      raf.current=0;
      if(!isTaskSuspended())paint.current();
    });
  },[]);
  useEffect(()=>{draw();},[draw,projection,selected,mode,grid,interval]);
  useEffect(()=>{
    const wrapper=host.current;if(!wrapper)return;
    const ro=new ResizeObserver(()=>draw());ro.observe(wrapper);
    // Canvas pixels do not automatically inherit CSS/theme changes.
    // Observe built-in and custom theme changes independently of data ticks.
    const theme=new MutationObserver(draw);
    theme.observe(document.documentElement,{attributes:true,
      attributeFilter:["data-theme","data-theme-id","style"]});
    const unsubscribe=subscribeTaskActivity(()=>{
      if(isTaskSuspended()){
        if(raf.current){cancelAnimationFrame(raf.current);raf.current=0;}
        hover.current=null;
        if(tooltip.current)tooltip.current.hidden=true;
      }else draw();
    });
    return()=>{ro.disconnect();theme.disconnect();unsubscribe();
      if(raf.current){cancelAnimationFrame(raf.current);raf.current=0;}};
  },[draw]);
  const camera = useRef<(delta:number,x:number,width:number)=>void>(()=>{});
  camera.current=(delta,x,width)=>{
    const fraction=clamp((x-PLOT.left)/Math.max(1,width-PLOT.left-PLOT.right),0,1);
    const next=zoomCompositionTime({spanMs:windowMs,endAt},earliest,latest,fraction,delta);
    setWindowMs(next.spanMs);setEndAt(next.endAt);
  };
  useEffect(()=>{
    const element=canvas.current;if(!element)return;
    const wheel=(e:WheelEvent)=>{
      if(!e.ctrlKey)return;
      e.preventDefault();e.stopPropagation();
      const b=element.getBoundingClientRect();
      camera.current(e.deltaY,e.clientX-b.left,b.width);
    };
    element.addEventListener("wheel",wheel,{passive:false});
    return()=>element.removeEventListener("wheel",wheel);
  },[]);
  const coordinates=(event: ReactPointerEvent<HTMLCanvasElement>)=>{
    const r=event.currentTarget.getBoundingClientRect();
    return {x:event.clientX-r.left,y:event.clientY-r.top,width:r.width,height:r.height};
  };
  const layerAt=(point:CompositionPoint,y:number,h:number):number|null=>{
    const yvalue=clamp((h-PLOT.bottom-y)/Math.max(1,h-PLOT.bottom-PLOT.top),0,1)*scaleMax;
    let sum=0;
    for(let i=0;i<contributors.length;i++){
      const value=valueAt(point,i);
      sum+=value;
      if(value>0 && point.knownLayers?.[i]!==false && yvalue<=sum && yvalue>=sum-value)return i;
    }
    return null;
  };
  const qualityAt=(time:number,y:number,h:number):boolean=>{
    if(metric!=="cpu")return false;
    const yvalue=clamp((h-PLOT.bottom-y)/Math.max(1,h-PLOT.bottom-PLOT.top),0,1)*scaleMax;
    for(let layer=0;layer<contributors.length;layer++){
      if(mode==="relative"&&layer===contributors.length-1)continue;
      const lower=paintGeometry.lowers[layer],upper=paintGeometry.uppers[layer];
      for(const edge of paintGeometry.qualityEdgesByLayer[layer]){
        const t0=paintGeometry.times[edge.first],t1=paintGeometry.times[edge.last];
        if(time<t0||time>t1||t1<=t0)continue;
        const fraction=(time-t0)/(t1-t0);
        const lo=lower[edge.first]+(lower[edge.last]-lower[edge.first])*fraction;
        const hi=upper[edge.first]+(upper[edge.last]-upper[edge.first])*fraction;
        if(yvalue>=Math.min(lo,hi)&&yvalue<=Math.max(lo,hi))return true;
      }
    }
    return false;
  };
  const onMove=(event:ReactPointerEvent<HTMLCanvasElement>)=>{
    const {x,y,width,height}=coordinates(event);
    const active=drag.current;
    if(active&&active.pointer===event.pointerId){
      if(Math.abs(x-active.x)>4)active.moved=true;
      if(active.type==="pan"&&active.moved){
        const next=panCompositionTime(
          {spanMs:active.span,endAt:active.end},earliest,latest,
          x-active.x,width-PLOT.left-PLOT.right,
        );
        setEndAt(next.endAt);
      }else if(active.type==="select"&&active.moved){
        pendingSelection.current=[timeAt(active.x,width),timeAt(x,width)];draw();
      }
      return;
    }
    const time=timeAt(x,width),nearest=frameAt(projection.points,time);
    if(!nearest){hover.current=null;if(tooltip.current)tooltip.current.hidden=true;draw();return;}
    const layer=layerAt(nearest,y,height);
    const partialQuality=qualityAt(time,y,height);
    hover.current={x,time:nearest.time,layer};
    // Tooltip values belong to a measured sample; don't bridge a gap.
    const near=Math.abs(nearest.time-time)<=Math.max(3000,windowMs/100);
    if(tooltip.current){
      if(near && partialQuality && metric==="cpu"){
        tooltip.current.textContent=readableTime(nearest.time)+" · Unassigned CPU · Partial process coverage";
        tooltip.current.style.left=clamp(x+10,4,Math.max(4,width-220))+"px";
        tooltip.current.style.top=clamp(y-30,4,Math.max(4,height-30))+"px";
        tooltip.current.hidden=false;
      }else if(near && layer!==null){
        const contributor=contributors[layer];
        const value=valueAt(nearest,layer);
        tooltip.current.textContent=readableTime(nearest.time)+" · "+contributor.name+
          " · "+(mode==="relative"?value.toFixed(1)+"%":formatValue(metric,value))+
          (nearest.mismatch?" · Accounting mismatch":"")+
          (nearest.coverage<1?" · Partial process coverage":"");
        tooltip.current.style.left=clamp(x+10,4,Math.max(4,width-tooltip.current.offsetWidth-4))+"px";
        tooltip.current.style.top=clamp(y-30,4,Math.max(4,height-30))+"px";
        tooltip.current.hidden=false;
      }else{
        tooltip.current.textContent=near?"No attributable layer at this value":"No measured observation at this time";
        tooltip.current.hidden=false;
        tooltip.current.style.left=clamp(x+10,4,Math.max(4,width-220))+"px";
        tooltip.current.style.top=clamp(y-30,4,Math.max(4,height-30))+"px";
      }
    }
    draw();
  };
  const onDown=(event:ReactPointerEvent<HTMLCanvasElement>)=>{
    if(event.button!==0&&event.button!==1)return;
    const {x}=coordinates(event);
    const end=endAt??latest;
    drag.current={pointer:event.pointerId,x,end,span:windowMs,
      type:event.button===1||spaceHeld.current?"pan":"select",moved:false};
    // Space held during pointer down is not reliably reported as a modifier;
    // keyboard tracking below explicitly controls the native pan grammar.
    if(spaceHeld.current&&drag.current)drag.current.type="pan";
    event.currentTarget.setPointerCapture(event.pointerId);
    if(event.button===1)event.preventDefault();
    pendingSelection.current=null;
  };
  const spaceHeld=useRef(false);
  const onUp=(event:ReactPointerEvent<HTMLCanvasElement>)=>{
    const active=drag.current;
    if(!active||active.pointer!==event.pointerId)return;
    const {x,y,width,height}=coordinates(event);
    if(active.type==="select"){
      if(active.moved){
        const a=timeAt(active.x,width),b=timeAt(x,width);
        if(Math.abs(a-b)>=150)setInterval([Math.min(a,b),Math.max(a,b)]);
      }else{
        const time=timeAt(x,width),point=frameAt(projection.points,time);
        const layer=point&&Math.abs(point.time-time)<=Math.max(3000,windowMs/100)
          ?layerAt(point,y,height):null;
        const key=layer===null?null:contributors[layer].id;
        setSelected(key!==null&&key!=="other"&&key!=="unattributed"
          ?(selected===key?null:key):null);
      }
    }
    pendingSelection.current=null;drag.current=null;draw();
    if(event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const leave=()=>{
    if(drag.current)return;
    hover.current=null;
    if(tooltip.current)tooltip.current.hidden=true;
    draw();
  };
  const reset=()=>{
    pauseAnchor.current=null;
    onResume();
    setWindowMs(span*1000);setEndAt(null);setInterval(null);
    pendingSelection.current=null;hover.current=null;draw();
  };
  const switchGrouping=(next:CompositionGrouping)=>{
    if(next===grouping)return;
    const destination=metric+":"+next;
    const prior=savedViews.get(destination);
    // Process -> name is unambiguous. Process -> parent tree is allowed only
    // with actual same-frame evidence; name/tree -> process cannot guess one
    // exact generation among a possible many.
    const selectionTime=interval?.[1]??hover.current?.time??projection.points.at(-1)?.time;
    const nearest=selectionTime!==undefined?frameAt(projection.points,selectionTime):null;
    const qualifiedFrame=nearest&&Math.abs(nearest.time-(selectionTime??nearest.time))
      <=Math.max(3000,windowMs/100)?nearest:null;
    const compatibleSelection=next==="tree"&&typeof selected==="number"
      ? rosterTreeForProcessAt(history,selected,qualifiedFrame?.sequence??0,treeCache.current)
      : groupingCompatibleSelection(selected,next,history);
    savedViews.set(destination,{
      windowMs,endAt,interval,pauseAnchor:pauseAnchor.current,
      selected:compatibleSelection,pinned:prior?.pinned??[],
    });
    onGrouping(next);
  };
  const inspectRecorded=(id:number)=>{
    const identity=history.identities[id];
    if(!identity||parseExactProcessBirth(identity.creationTicks)===null)return;
    const at=interval?.[1]??hover.current?.time??projection.points.at(-1)?.time;
    const point=at?frameAt(projection.points,at):null;
    inspectRecorderProcessAt({
      pid:identity.pid,creationTicks:identity.creationTicks,
      startedAt:identity.startedAt,name:identity.name,
    },point?.sequence,point?.time);
    changeWorkspace("view","recorder");
  };
  const exportSelection=()=>{
    const rows=projection.points.filter(p=>!interval ||
      (p.time>=interval[0]&&p.time<=interval[1]));
    const escape=(v:string)=>'"'+v.replaceAll('"','""')+'"';
    const names=contributors.map(c=>grouping!=="process"&&c.id!=="other"&&c.id!=="unattributed"
      ?(grouping==="name"?"reported-name:":"in-frame-parent-tree:")+c.id+" ("+c.name+")":c.name);
    const header=["captured_at_ms","sequence","grouping","system_total","attributed","mismatch",
      "observed_coverage",...names];
    const csv=[header.map(escape).join(","),
      ...rows.map(p=>[String(p.time),String(p.sequence),grouping,String(p.total),
        String(p.attributed),String(p.mismatch),String(p.coverage),
        ...p.values.map((v,i)=>p.knownLayers?.[i]===false?"":String(v))].map(escape).join(","))].join("\n");
    const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
    const a=document.createElement("a");a.href=url;
    a.download="task-"+metric+"-"+grouping+"-composition.csv";document.body.append(a);a.click();a.remove();
    window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  const filtered=contributors.filter(c=>c.id==="other"||c.id==="unattributed"
    ||c.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const contextEntries:MenuEntry[]=[
    {id:"live",label:"Return to live",checked:atLive,onSelect:reset},
    {id:"interval",label:"Clear time selection",disabled:!interval,
      onSelect:()=>setInterval(null)},
    {type:"separator",id:"selection"},
    {id:"inspect",label:"Inspect selected process in Flight Recorder",
      disabled:typeof selected!=="number"||
        parseExactProcessBirth(typeof selected==="number"
          ?history.identities[selected]?.creationTicks??null:null)===null,onSelect:()=>{
        if(typeof selected==="number")inspectRecorded(selected);
      }},
    {id:"pin",label:selected!==null&&pinned.includes(selected)?"Unpin selected contributor":"Pin selected contributor",
      disabled:selected===null,onSelect:()=>{
        if(selected!==null)setPinned(values=>values.includes(selected)
          ?values.filter(id=>id!==selected):[...values,selected]);
      }},
    {id:"clear",label:"Clear selected contributor",disabled:selected===null,
      onSelect:()=>setSelected(null)},
    {type:"separator",id:"display"},
    {id:"grid",label:"Show graph grid",checked:grid,onSelect:onGrid},
    {id:"csv",label:"Export measured history as CSV",
      disabled:!projection.points.length,onSelect:exportSelection},
  ];
  const visibleCount=projection.points.length;
  const warming=!error&&!visibleCount&&(projection.issue===COMPOSITION_WARMING_ISSUE||(pending&&!projection.issue));
  // Native "truncated" includes intentionally omitting *older* frames from
  // a bounded 60-second query. Don't paint a misleading warning if all of the
  // currently requested interval is actually present.
  const missingRequestedStart=history.truncated&&visibleCount>0&&
    projection.points[0].time>projection.range[0]+Math.max(6000,windowMs/100);
  return <section className="performance-composition" aria-label={metric==="cpu"?"CPU resource composition":"Memory resource composition"}>
    <div className="performance-toolbar">
      {toolbar}
      <span className="wb-spacer"/>
      <PerformanceGraphActions span={span} grid={grid} paused={paused}
        onPause={onPause}
        onSpan={next=>{onSpan(next);if(!paused)setEndAt(null);}}
        onGrid={onGrid}/>
      <IconButton className="performance-graph-icon" label="Zoom in on time"
        onClick={()=>camera.current(-450, (canvas.current?.clientWidth??300)/2,canvas.current?.clientWidth??300)}>
        <ZoomIn aria-hidden="true"/>
      </IconButton>
      <IconButton className="performance-graph-icon" label="Zoom out on time"
        onClick={()=>camera.current(450,(canvas.current?.clientWidth??300)/2,canvas.current?.clientWidth??300)}>
        <ZoomOut aria-hidden="true"/>
      </IconButton>
      <IconButton className="performance-graph-icon" label="Reset time window"
        onClick={reset}><RotateCcw aria-hidden="true"/></IconButton>
      <IconButton className="performance-graph-icon" label="Export observed composition history as CSV"
        disabled={!projection.points.length} onClick={exportSelection}><Download aria-hidden="true"/></IconButton>
      {!atLive && <WbButton variant="outline" size="sm" className="performance-composition-live" onClick={reset}>
        <SkipForward aria-hidden="true"/> Return to live
      </WbButton>}
    </div>
    <div className="performance-graph-head">
      <div className="performance-graph-identity">
        <h3>{metric==="cpu"?"CPU time":"Private resident memory"} by {
          grouping==="name"?"reported name":grouping==="tree"?"in-roster parent tree":"process"}</h3>
        <strong className="performance-chart-reading">{formatValue(metric,projection.points.at(-1)?.total??null)}</strong>
      </div>
    </div>
    <div className="performance-composition-source">
       <span>{mode==="relative"?"Share of measured process usage":metric==="cpu"?"% of logical CPU capacity":"GiB · private resident working set"}
          {grouping==="name"?" · matched name only (not verified application)":
           grouping==="tree"?" · Windows-reported parent links, not process creator":""}</span>
        <span>{visibleCount} measured observations · {windowMs>=60_000?Math.round(windowMs/60_000)+"m":Math.round(windowMs/1000)+"s"}
          {atLive?" · Live":" · Inspecting history"}</span>
        {cpuAccounting&&<span title="Unassigned is the gap between the measured system CPU total and processes with valid CPU-time baselines. This does not measure the Windows System process.">
          {readableTime(cpuAccounting.capturedAt)} · Total {cpuAccounting.total.toFixed(1)}%
          {" · "}Assigned {cpuAccounting.assigned.toFixed(1)}%
          {" · "}Unassigned {cpuAccounting.unassigned.toFixed(1)}%
        </span>}
        {cpuAccounting?.status==="different-sample"&&cpuAccounting.referenceAt!==null &&
          <span title="The CPU tile and composition history update independently; compare percentages only at the same captured sample timestamp.">
            CPU tile {cpuAccounting.referenceCpu?.toFixed(1)}% at {readableTime(cpuAccounting.referenceAt)} (different sample)
          </span>}
        {cpuAccounting?.status==="inconsistent"&&<span role="status">
          CPU source/accounting disagreement at sample time; do not interpret the attribution as reconciled
        </span>}
       {grouping==="tree"&&projection.parentRosterEvidence&&
         <span title="Last visible measured roster. Only an observed parent PID with an exact, earlier creation FILETIME is linked. Unmatched references remain separate; this does not prove the actual creator.">
           {projection.parentRosterEvidence.verifiedLinks} qualified parent links · {" "}
           {projection.parentRosterEvidence.separatedReferences} unmatched references
         </span>}
    </div>
    <div className="performance-composition-plot" ref={host}>
      <canvas ref={canvas} className="performance-composition-canvas"
        role="region" tabIndex={0}
        aria-label={"Resource composition timeline. Ctrl plus wheel to zoom; drag to select an interval, Space plus drag or middle drag to pan. Arrow keys navigate samples; End returns to live."}
        onPointerMove={onMove} onPointerLeave={leave} onPointerDown={onDown}
        onPointerUp={onUp} onPointerCancel={event=>{drag.current=null;pendingSelection.current=null;
          if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);draw();}}
        onContextMenu={event=>{event.preventDefault();setMenu({x:event.clientX,y:event.clientY});}}
        onAuxClick={event=>{if(event.button===1)event.preventDefault();}}
        onKeyDown={event=>{
          if(event.code==="Space"){spaceHeld.current=true;event.preventDefault();return;}
          if(event.key==="End"){event.preventDefault();reset();return;}
          if(event.key==="Home"){event.preventDefault();setWindowMs(Math.min(5*60_000,Math.max(60_000,fullRange)));setEndAt(null);return;}
          if(event.key==="Escape"){setInterval(null);setSelected(null);return;}
          if(event.key==="ContextMenu"||(event.shiftKey&&event.key==="F10")){
            event.preventDefault();
            const bounds=event.currentTarget.getBoundingClientRect();
            setMenu({x:bounds.left+14,y:bounds.top+14});
            return;
          }
          if(event.key==="+"||event.key==="="||event.key==="-"){
            event.preventDefault();camera.current(event.key==="-"?450:-450,
              (canvas.current?.clientWidth??300)/2,canvas.current?.clientWidth??300);return;
          }
          if(event.key==="ArrowLeft"||event.key==="ArrowRight"){
            event.preventDefault();
            const next=clamp(focusIndex+(event.key==="ArrowRight"?1:-1),0,Math.max(0,visibleCount-1));
            setFocusIndex(next);
            const point=projection.points[next];if(point){hover.current={x:0,time:point.time,layer:0};draw();}
          }
        }}
        onKeyUp={event=>{if(event.code==="Space")spaceHeld.current=false;}}
        onBlur={()=>{spaceHeld.current=false;}}
      />
      <div className="performance-plot-tooltip" ref={tooltip} hidden/>
      {!visibleCount && <div className="performance-plot-empty" role="status">
        {error??(warming?<WarmingLabel>{pending?"Reading measured process history":"Measuring process history"}</WarmingLabel>
          :projection.issue??<WarmingLabel>Measuring native observations</WarmingLabel>)}
      </div>}
    </div>
    {menu&&<ContextMenu label="Resource composition" position={menu}
      entries={contextEntries} onClose={()=>setMenu(null)}/>}
    {(error||(projection.issue&&!warming)||expired||missingRequestedStart||projection.droppedHistory>0)&&<div className="performance-composition-status"
      role="status">{[
        error,warming?null:projection.issue,expired?"This historical interval is no longer retained; return to live":null,
        missingRequestedStart?"The requested interval contains older history that was not retained":null,
        projection.droppedHistory?"Recorder dropped "+projection.droppedHistory+" frame(s) under backpressure":null,
      ].filter(Boolean).join(" · ")}</div>}
    {interval&&<div className="performance-composition-interval">
      <span>Selected {readableTime(interval[0])} – {readableTime(interval[1])}
        {" · "+((interval[1]-interval[0])/1000).toFixed(1)+"s"}
        {comparison ? " · Measured system change "+formatDelta(metric,comparison.totalChange) :
          " · Need two complete measured endpoints"}</span>
      <WbButton variant="outline" size="sm" onClick={()=>setInterval(null)}>Clear interval</WbButton>
    </div>}
    <div className="performance-composition-contributors-head">
      <button type="button" className="performance-composition-collapse"
        aria-expanded={showLegend} onClick={()=>setShowLegend(v=>!v)}>
        Contributors <span>{contributors.length}</span>
      </button>
       <CompactSelect<CompositionGrouping|"application">
        className="performance-composition-group"
        ariaLabel="Group resource composition contributors"
        value={grouping}
        triggerIcon={<><Layers3 size={12} aria-hidden="true"/>
           <span>{grouping==="process"?"Processes":
             grouping==="name"?"Reported name":"Parent trees"}</span></>}
        options={[
          {value:"process",label:"Processes",description:"Exact native PID and process creation identity"},
          {value:"name",label:"Reported name",description:"Groups identical reported names only; not the same application or file path"},
          {value:"tree",label:"Parent trees",
            description:"Windows-reported parent PID with both exact creation identities in each measured roster; absent parents split off"},
          {value:"application",label:"Applications",disabled:true,
            description:"Unavailable: capture-time HWND, package and process-owner evidence is not recorded"},
        ]}
        onChange={value=>{
          if(value==="process"||value==="name"||value==="tree")switchGrouping(value);
        }}/>
      <CompactSelect<CompositionRank>
        className="performance-composition-rank"
        ariaLabel={"Rank "+(metric==="cpu"?"CPU":"memory")+" contributors"}
        value={rank}
        triggerIcon={<><ArrowDownWideNarrow size={12} aria-hidden="true"/>
          <span>{rank==="average"?"Average":rank==="peak"?"Peak":
            rank==="current"?"Current":rank==="growth"?"Growth":"CPU time"}</span></>}
        options={[
          {value:"average",label:"Average",description:"Measured interval average with transient peak preservation"},
          {value:"peak",label:"Peak",description:"Largest value observed in a single sample"},
          {value:"current",label:"Current",description:"Latest observed sample; exited processes do not count as current"},
          ...(metric==="memory"
            ? [{value:"growth" as const,label:"Growth",description:"Positive change between measured memory endpoints"}]
            : [{value:"cumulative" as const,label:"CPU time",description:"Integrated measured CPU utilization over time"}]),
        ]} onChange={onRank}/>
      <SearchField className="performance-composition-search" value={query} onChange={setQuery}
        placeholder={grouping==="name"?"Filter names":grouping==="tree"?"Filter roots":"Filter processes"}
        label="Filter contributing processes, reported names or parent roots"
        suggestions={offer => filtered.forEach(c => offer(c.name, "Contributor"))}/>
    </div>
    {showLegend&&<div className="performance-composition-table-wrap">
      <table className="performance-composition-table">
        <thead><tr><th>{grouping==="name"?"Reported name":grouping==="tree"?"Parent tree root":"Process"}</th><th title="Latest observed measurement in the selected composition time window">Current</th><th title="Maximum observed during this history window, not live CPU usage">Peak (history)</th>
          <th>{interval?"Δ interval":"Change"}</th><th aria-label="Process actions"/></tr></thead>
        <tbody>{filtered.map(contributor=>{
          const process=typeof contributor.id==="number";
          const aggregate=grouping!=="process" && typeof contributor.id==="string"
            && contributor.id!=="other" && contributor.id!=="unattributed";
          const selectable=process||aggregate;
          const members=contributor.memberIds??[];
          const expanded=aggregate&&expandedGroup===contributor.id;
          const chosen=selected===contributor.id;
          const color=colorCss(contributor.colorIndex);
          const isPinned=selectable&&pinned.includes(contributor.id);
          return <Fragment key={contributor.id}>
          <tr data-selected={chosen||undefined}>
            <td><button className="performance-composition-contributor"
              type="button" aria-pressed={chosen}
              onClick={()=>setSelected(selectable?(chosen?null:contributor.id):null)}
              onDoubleClick={()=>{
                 if(process)inspectRecorded(contributor.id as number);
                else if(aggregate)setExpandedGroup(expanded?null:contributor.id as string);
              }}
              title={process?contributor.name+" · Double-click to inspect in Flight Recorder":
                aggregate?contributor.name+(grouping==="tree"
                  ?" · Captured-roster parent links, not full lifetime or application ownership"
                  :" · Matched reported name; not verified application ownership"):contributor.name}>
              <span className="performance-composition-swatch" style={{backgroundColor:color}}/>
              <span>{contributor.name}{aggregate&&<small className="performance-composition-member-count">
                {" · "+(contributor.memberCount??0)+" at last sample"}
              </small>}</span>
            </button></td>
            <td>{formatValue(metric,contributor.current)}</td>
            <td title={contributor.peakAt!=null
              ?"Historical maximum observed at "+readableTime(contributor.peakAt)+"; not the current CPU reading"
              :"Maximum observed within the selected composition window, not current usage"}>{formatValue(metric,contributor.peak)}</td>
            <td>{formatDelta(metric,comparison?.byContributor[contributors.indexOf(contributor)] ??
              (interval?null:contributor.change))}</td>
            <td><div className="performance-composition-row-actions">{process&&
               <IconButton size="sm" className="performance-composition-pin"
                 label={"Inspect "+contributor.name+" in Flight Recorder"}
                 disabled={parseExactProcessBirth(history.identities[contributor.id as number]?.creationTicks??null)===null}
                 title="Inspect in Flight Recorder" onClick={()=>inspectRecorded(contributor.id as number)}>
                <History aria-hidden="true"/>
              </IconButton>
              }
              {aggregate&&<IconButton size="sm" className="performance-composition-pin"
                label={(expanded?"Hide ":"Show ")+"measured process members for "+contributor.name}
                aria-expanded={expanded} title="List exact processes at the last visible measured sample"
                onClick={()=>setExpandedGroup(expanded?null:contributor.id as string)}>
                {expanded?<ChevronDown aria-hidden="true"/>:<ChevronRight aria-hidden="true"/>}
              </IconButton>}
              {selectable&&<IconButton size="sm" className="performance-composition-pin"
              label={(isPinned?"Unpin ":"Pin ")+contributor.name} aria-pressed={isPinned}
              onClick={()=>setPinned(values=>isPinned?values.filter(id=>id!==contributor.id):
                [...values,contributor.id])}>
                <Pin aria-hidden="true" fill={isPinned?"currentColor":"none"}/>
              </IconButton>}</div></td>
          </tr>
          {aggregate&&expanded&&<tr className="performance-composition-members-row"><td colSpan={5}>
            <div className="performance-composition-members">
               <p>{members.length} process generation(s) {
                 grouping==="tree"?"linked by recorded parent PID and exact older birth tokens within the last visible roster":
                   "with this reported name at the last visible sample"}.
                 {grouping==="tree"?" Missing parents separate into new roots; this does not verify a complete process lifetime or application.":
                   " This does not establish a shared application or executable path."}</p>
              {members.length===0
                ? <p>No matching process is present at the last visible measured sample.</p>
                : <ul>{members.slice(0,24).map(id=>{
                  const identity=history.identities[id];
                  if(!identity)return null;
                   const hasExactBirth=parseExactProcessBirth(identity.creationTicks)!==null;
                  return <li key={id}>
                    <span>{identity.name} · PID {identity.pid}</span>
                    <button type="button"
                      aria-label={"Inspect "+identity.name+" PID "+identity.pid+" in Flight Recorder"}
                      disabled={!hasExactBirth}
                      title={hasExactBirth?"Inspect exact PID and creation FILETIME":"Exact process creation FILETIME unavailable"}
                      onClick={()=>inspectRecorded(id)}>Inspect</button>
                  </li>;
                })}</ul>}
              {members.length>24&&<p>Showing 24 of {members.length} observed members.
                Switch to Processes to inspect individual remaining contributions.</p>}
            </div>
          </td></tr>}
          </Fragment>;
        })}</tbody>
      </table>
    </div>}
    <p className="performance-composition-footnote">
      {metric==="cpu"?"CPU time is machine-normalized; first process observations may be unmeasured. Unassigned CPU is not the Windows System process; historical peaks may exceed current CPU usage.":
        "Private resident memory excludes shared and system allocations. The residual is not attributable to an individual process."}
      {grouping==="name"?" Groups match reported names only; they do not certify common application or executable ownership.":
       grouping==="tree"?" Parent trees link only same-frame reported PIDs with exact, strictly ordered creation tokens. An absent, recycled or unverified parent separates its children; Windows can designate another process as the reported parent, so this is not creator or application proof.":""}
      {" "}Scroll normally to navigate the page; Ctrl+wheel zooms time.
    </p>
  </section>;
}
