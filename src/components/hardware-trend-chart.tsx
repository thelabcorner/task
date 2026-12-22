import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { HardwareSensor } from "../hooks/use-hardware-monitor";
import { hardwareAxisFromStats,hardwareStats,nearestHardwarePoint,hardwareContinuityGapMs, hardwareLiveStepMs, stableHardwareDomain, hardwareTracePoints, hardwareGapAt, type HardwarePoint } from "../lib/hardware-history";
import type { PerformanceTone } from "./performance-sparkline";
import { WarmingLabel } from "./ui/workbench";
import { isTaskSuspended, subscribeTaskActivity } from "../lib/window-activity";
import { telemetryTimeline, useTimeline, viewEnd } from "../lib/telemetry-timeline";
import { useTimelineGestures } from "../hooks/use-timeline-gestures";
import { pointTimeLabel } from "../lib/time-axis";
import { TimelineActions, TimelineStatus } from "./timeline-controls";
import { drawTimeAxis, drawTimeOverlays, readOverlayInk, timeGridXs, type TimeOverlays } from "./time-graph-paint";
import { liveCameraEnd, retargetLiveCamera, reduceTimedPoints, type LiveCamera } from "../lib/performance-timeline";
import { chartFrames } from "../lib/frame-scheduler";

type Props = {
  sensor: HardwareSensor;
  tone: PerformanceTone;
  /** Recorder history merged ahead of the live ring, oldest first. */
  points: readonly HardwarePoint[];
  grid: boolean;
  onGrid: () => void;
  formatValue: (value: number | null) => string;
  overlays?: TimeOverlays;
};

const preciseNumber=new Intl.NumberFormat("en-US",{maximumFractionDigits:2});
const axisNumber=new Intl.NumberFormat("en-US",{maximumFractionDigits:1});
const readable = (n: number) => Number.isFinite(n)?(Math.abs(n)<10?preciseNumber:axisNumber).format(n):"—";
// Plot insets inside the canvas: y labels on the right, time axis band below.
const LEFT = 10, RIGHT_GUTTER = 54, TOP = 13, AXIS_BAND = 24;

/** Nearest real point at or before `at`. */
function pointAsOf(points: readonly HardwarePoint[], at: number | undefined): HardwarePoint | undefined {
  if (at === undefined) return points.at(-1);
  let lo = 0, hi = points.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (points[mid].at <= at) lo = mid + 1; else hi = mid; }
  return lo > 0 ? points[lo - 1] : undefined;
}

/**
 * Hardware sensor history on the shared telemetry camera: drag, wheel and
 * keys scrub the same tape as the Performance tab, so a temperature spike
 * lines up with the CPU load that caused it. Retained paths use the same
 * short displacement-aware live camera as Performance; live auto-scales
 * use hysteresis so minor changes do not reproject the whole trace.
 */
export const HardwareTrendChart = memo(function HardwareTrendChart({
  sensor, tone, points, grid, onGrid, formatValue, overlays,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ point: HardwarePoint; x: number; y: number } | null>(null);
  const view = useTimeline();
  const endAt = viewEnd(view);
  const spanMs = view.spanMs;
  const last = points.at(-1)?.at ?? 0;
  const stats=useMemo(()=>hardwareStats(points,spanMs,endAt),[points,spanMs,endAt]);
  const hasReadings=stats.count>0;
  const domain=useMemo(()=>hardwareAxisFromStats(stats,sensor.kind),[stats,sensor.kind]);
  const gapMs = useMemo(() => hardwareContinuityGapMs(points, sensor.id), [points, sensor.id]);
  const shown = pointAsOf(points, endAt);
  const input={points,domain,stats,grid,gapMs,last,overlays,tone,sensorId:sensor.id,kind:sensor.kind};
  const latest=useRef(input);latest.current=input;
  const painted=useRef<{data:readonly HardwarePoint[];sensorId:string;start:number;end:number;width:number;gap:number;shifting:boolean}|null>(null);
  const repaint = useRef<() => void>(() => {});

  useEffect(() => {
    const canvas = canvasRef.current, plot = plotRef.current;
    if (!canvas || !plot) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    const profiling=new URLSearchParams(location.search).get("perf-bench")==="1";
    let frame = 0, w = 0, h = 0, dpr = 1;
    let camera: LiveCamera | null = null;
    let cameraKey = "", toneKey = "";
    let scale: {min:number;max:number}|null = null;
    let geometry: {
      data: readonly HardwarePoint[]; start:number; end:number; padding:number;
      width:number;height:number;dpr:number;gap:number;min:number;max:number;
      line:Path2D;dots:Path2D;hasDots:boolean;
    } | null = null;
    let background="Canvas",ink="Highlight",border="GrayText",muted="GrayText";
    let overlayInk=readOverlayInk(plot);
    const reduced=matchMedia("(prefers-reduced-motion: reduce)");
    const recolor=()=>{
      const style=getComputedStyle(plot);
      const get=(name:string,fallback:string)=>style.getPropertyValue(name).trim()||fallback;
      background=get("--card","Canvas");ink=get("--hardware-ink","Highlight");
      border=get("--border","GrayText");muted=get("--muted-foreground","GrayText");
      overlayInk=readOverlayInk(plot);toneKey=latest.current.tone;
    };
    const measure=()=>{
      const rect=plot.getBoundingClientRect();
      const nextW=rect.width,nextH=rect.height,nextDpr=Math.min(2,window.devicePixelRatio||1);
      if(nextW===w&&nextH===h&&nextDpr===dpr)return;
      w=nextW;h=nextH;dpr=nextDpr;
      camera=null;geometry=null;painted.current=null;
      if(w<60||h<60)return;
      const width=Math.round(w*dpr),height=Math.round(h*dpr);
      if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
      ctx.setTransform(width/w,0,0,height/h,0,0);
    };
    const render=()=>{
      frame=0;
      if(isTaskSuspended()||w<60||h<60)return;
      if(toneKey!==latest.current.tone)recolor();
      const started=profiling?performance.now():0;
      const {points:data,domain:range,stats:observed,grid:showGrid,gapMs:gap,last:newest,
        overlays:o,sensorId,kind}=latest.current;
      const viewport=telemetryTimeline.frame();
      const end=viewport.live?newest:viewport.endAt,span=viewport.spanMs,start=end-span;
      const left=LEFT,right=w-RIGHT_GUTTER,top=TOP,bottom=h-AXIS_BAND;
      const pw=Math.max(1,right-left),ph=Math.max(1,bottom-top);
      const key=JSON.stringify([sensorId,kind,viewport.live,span,pw,ph,dpr]);
      const same=key===cameraKey;
      const oldScale=scale;
      // Live y hysteresis prevents a tiny temperature/voltage change from
      // moving the entire historical trace. History uses its settled domain.
      scale=viewport.live&&same?stableHardwareDomain(scale,range,observed,kind):range;
      const scaleChanged=!!oldScale&&(oldScale.min!==scale.min||oldScale.max!==scale.max);
      const step=hardwareLiveStepMs(data,sensorId,gap);
      const consecutive=camera?.to===end||data.at(-2)?.at===camera?.to;
      const animate=viewport.live&&viewport.motion==="idle"&&same&&!!camera&&consecutive
        &&step>0&&!scaleChanged&&!reduced.matches;
      if(!same||camera?.to!==end||viewport.motion!=="idle")setHover(null);
      camera=retargetLiveCamera(camera,end,performance.now(),animate,pw,span,step);
      cameraKey=key;
      const visualEnd=liveCameraEnd(camera,performance.now());
      const shiftMs=Math.max(0,end-visualEnd);
      const padding=viewport.live?Math.max(0,end-camera.from):0;
      const visualWindow={start:visualEnd-span,end:visualEnd};
      const min=scale.min,max=scale.max,extent=Math.max(1e-9,max-min);
      if(!geometry||geometry.data!==data||geometry.start!==start||geometry.end!==end||
        geometry.padding!==padding||geometry.width!==pw||geometry.height!==ph||geometry.dpr!==dpr||
        geometry.gap!==gap||geometry.min!==min||geometry.max!==max){
        const samples=reduceTimedPoints(hardwareTracePoints(data,start,end,pw,gap,padding),pw,span,dpr);
        const line=new Path2D(),dots=new Path2D();
        const y=(value:number)=>ph-Math.max(-.02,Math.min(1.02,(value-min)/extent))*ph;
        let hasDots=false;
        for(let i=0;i<samples.length;){
          let j=i+1;
          while(j<samples.length&&!samples[j].startsSegment)j++;
          const first=samples[i],fy=y(first.value);
          if(j===i+1){
            dots.moveTo(first.x+1.9,fy);dots.arc(first.x,fy,1.9,0,Math.PI*2);hasDots=true;
          }else{
            line.moveTo(first.x,fy);
            for(let k=i+1;k<j;k++)line.lineTo(samples[k].x,y(samples[k].value));
          }
          i=j;
        }
        geometry={data,start,end,padding,width:pw,height:ph,dpr,gap,min,max,line,dots,hasDots};
      }
      ctx.globalAlpha=1;
      ctx.fillStyle=background;ctx.fillRect(0,0,w,h);
      ctx.font='10px Inter, "Segoe UI", sans-serif';
      ctx.textAlign="right";ctx.textBaseline="middle";
      if(showGrid){
        ctx.strokeStyle=border;ctx.lineWidth=1;ctx.globalAlpha=.34;ctx.beginPath();
        for(let row=0;row<=4;row++){
          const y=top+row*ph/4+.5;ctx.moveTo(left,y);ctx.lineTo(right,y);
        }
        ctx.stroke();ctx.globalAlpha=.22;ctx.beginPath();
        for(const offset of timeGridXs(visualWindow,pw,viewport.live,6)){
          const x=left+offset+.5;ctx.moveTo(x,top);ctx.lineTo(x,bottom);
        }
        ctx.stroke();ctx.globalAlpha=1;
      }
      ctx.fillStyle=muted;
      for(let row=0;row<=4;row++)ctx.fillText(readable(max-row*extent/4),w-7,top+row*ph/4);
      ctx.save();
      ctx.beginPath();ctx.rect(left,top,pw,ph);ctx.clip();
      drawTimeOverlays(ctx,{x:left,y:top,w:pw,h:ph},visualWindow,o,overlayInk,{labels:pw>220});
      ctx.translate(left+shiftMs*pw/span,top);
      ctx.strokeStyle=ink;ctx.lineWidth=1.7;ctx.lineJoin="round";ctx.lineCap="round";
      ctx.stroke(geometry.line);
      if(geometry.hasDots){ctx.fillStyle=ink;ctx.fill(geometry.dots);}
      ctx.restore();
      ctx.save();ctx.translate(0,bottom+7);
      drawTimeAxis(ctx,w,AXIS_BAND-7,left,pw,visualWindow,viewport.live,overlayInk,{clear:false});
      ctx.restore();
      painted.current={data,sensorId,start:visualWindow.start,end:visualEnd,width:pw,gap,shifting:shiftMs>0};
      if(profiling){
        const host=window as Window&{__taskHardwareDrawMs?:number[]};
        const times=host.__taskHardwareDrawMs??=[];times.push(performance.now()-started);
        if(times.length>600)times.shift();
      }
      if(shiftMs>0)schedule();
    };
    const schedule=()=>{if(!frame&&!isTaskSuspended())frame=chartFrames.request(render);};
    repaint.current=schedule;
    const resize=new ResizeObserver(()=>{measure();schedule();});
    resize.observe(plot);
    const theme=new MutationObserver(()=>{recolor();schedule();});
    theme.observe(document.documentElement,{attributes:true,attributeFilter:["data-theme","class"]});
    const visible=()=>{
      if(isTaskSuspended()){
        if(frame)chartFrames.cancel(frame);
        frame=0;camera=null;painted.current=null;setHover(null);
      }else{measure();schedule();}
    };
    const motionPreference=()=>{if(reduced.matches){camera=null;schedule();}};
    document.addEventListener("visibilitychange",visible);
    reduced.addEventListener("change",motionPreference);
    const unsubscribeActivity=subscribeTaskActivity(visible);
    const offFrame=telemetryTimeline.subscribeFrame(schedule);
    recolor();measure();schedule();
    return ()=>{
      resize.disconnect();theme.disconnect();offFrame();
      if(frame)chartFrames.cancel(frame);
      document.removeEventListener("visibilitychange",visible);
      reduced.removeEventListener("change",motionPreference);
      unsubscribeActivity();painted.current=null;
      repaint.current=()=>{};
    };
  }, []);
  useEffect(() => { repaint.current(); },
    [points, domain.min, domain.max, grid, gapMs, last, overlays, tone, sensor.id, view.version]);
  useEffect(() => {
    if (!overlays?.pending) return;
    const timer = window.setTimeout(() => repaint.current(), 160);
    return () => window.clearTimeout(timer);
  }, [overlays?.pendingSince]);

  useTimelineGestures(plotRef, {
    plot: () => {
      const rect = plotRef.current?.getBoundingClientRect();
      return rect ? { left: rect.left + LEFT, width: Math.max(1, rect.width - LEFT - RIGHT_GUTTER) } : null;
    },
    anchorAt: () => latest.current.last || undefined,
    heroWheel: true,
    onDrag: dragging => { if (dragging) setHover(null); },
  });

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const frame=painted.current;
    if(!frame||frame.sensorId!==sensor.id||frame.shifting||telemetryTimeline.frame().motion!=="idle"||event.buttons)return;
    const rect=event.currentTarget.getBoundingClientRect();
    const x=event.clientX-rect.left,y=event.clientY-rect.top;
    if(x<LEFT||x>LEFT+frame.width||y<TOP||y>rect.height-AXIS_BAND){setHover(null);return;}
    const at=frame.start+(x-LEFT)/frame.width*(frame.end-frame.start);
    if(hardwareGapAt(frame.data,at,frame.gap)){setHover(null);return;}
    const nearest=nearestHardwarePoint(frame.data,at,frame.start,frame.end);
    if (!nearest) { setHover(null); return; }
    setHover(previous => previous?.point === nearest ? previous :
      { point: nearest, x: Math.min(rect.width - 117, Math.max(8, x)), y: event.clientY - rect.top });
  };
  const valid=stats.count;

  return <section className="hardware-chart" aria-label={"History for " + sensor.name}>
    <div className="hardware-chart-head">
      <div className="hardware-chart-ident">
        <span className="hardware-chart-label" title={sensor.name + " · " + sensor.kind + " · " + (sensor.unit || "Unit not specified")}>
          {sensor.name}<span className="hardware-chart-unit">{sensor.kind}{sensor.unit ? " · " + sensor.unit : ""}</span>
        </span>
        <div className="timeline-reading-row">
          <strong className="hardware-chart-reading">
            {formatValue(endAt === undefined ? sensor.value : shown?.value ?? null)}</strong>
          {endAt !== undefined && <span className="timeline-as-of">as of {pointTimeLabel(endAt)}</span>}
        </div>
      </div>
      <div className="hardware-chart-controls">
        <TimelineStatus/>
        <TimelineActions grid={grid} onGrid={onGrid} anchorAt={() => latest.current.last || undefined}/>
      </div>
    </div>
    <div ref={plotRef} className="hardware-chart-plot timeline-surface" data-tone={tone}
      tabIndex={0} aria-keyshortcuts="ArrowLeft ArrowRight Home End PageUp PageDown"
      onPointerMove={onPointerMove} onPointerLeave={() => setHover(null)}>
      <canvas ref={canvasRef} role="img"
        aria-label={sensor.name + ": " + valid + " observed points in view · drag or scroll to view history, End returns to live"}/>
      {!hasReadings && <div className="hardware-chart-empty" role="status">
        {!last ? <WarmingLabel>Measuring first sensor reading</WarmingLabel>
          : endAt !== undefined ? "No recorded readings in this window" : "No measured readings in this window"}
      </div>}
      {hover && <div className="hardware-chart-tooltip" style={{
        left: Math.max(4, hover.x) + "px", top: Math.max(4, hover.y - 48) + "px",
      }} aria-hidden="true">
        <strong>{formatValue(hover.point.value)}</strong>
        <span>{pointTimeLabel(hover.point.at)}</span>
      </div>}
    </div>
    <div className="hardware-chart-foot">
      <span>{valid} valid observations · No interpolated samples</span>
      <span>{endAt !== undefined ? "Viewing " + pointTimeLabel(endAt)
        : last ? "Latest " + pointTimeLabel(last) : "No samples yet"}</span>
    </div>
  </section>;
});
