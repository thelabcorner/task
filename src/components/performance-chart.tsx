import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import type { PerformanceTone } from "./performance-sparkline";
import { ContextMenu, type MenuEntry } from "./context-menu";
import { ScrollView } from "./scroll-view";
import { PerformanceGraphActions } from "./performance-chrome";
import { TimelineStatus } from "./timeline-controls";
import { cpuTileCornerRadius, cpuTileLayout, cpuTileRect, hitCpuTile, type CpuTileLayout } from "../lib/cpu-tile-layout";
import { closestTimedPoint, joinsObservedArea, timedGapAt, timeWindowPoints, liveCameraEnd, retargetLiveCamera, reduceTimedPoints, type LiveCamera, type TimedPoint } from "../lib/performance-timeline";
import { elapsedSampleLabel } from "../lib/performance-elapsed";
import { isTaskSuspended, subscribeTaskActivity } from "../lib/window-activity";
import { inspectionPointForSample, type PerformanceInspectionPoint } from "../lib/performance-recorder-handoff";
import { WarmingLabel } from "./ui/workbench";
import { telemetryTimeline, useTimeline } from "../lib/telemetry-timeline";
import { SPAN_PRESETS_MS, formatSpan } from "../lib/time-viewport";
import { pointTimeLabel } from "../lib/time-axis";
import { useTimelineGestures } from "../hooks/use-timeline-gestures";
import { drawTimeAxis, drawTimeOverlays, readOverlayInk, timeGridXs, type OverlayInk, type TimeOverlays } from "./time-graph-paint";

type Graph = {
  values: readonly number[];
  timestamps?: readonly number[];
  sequences?: readonly number[];
  recordingSessions?: readonly (string | null)[];
  frameCapturedAt?: readonly number[];
  logical?: readonly (readonly number[])[];
  tone: PerformanceTone;
  /** Unit contract for graph scale, tooltip and the upper-axis label. */
  percent: boolean;
  /** Measured percent ceiling; PDH Utility may exceed 100 without flattening. */
  percentCeiling?: number;
  label: string;
  subtitle?: string;
  deviceName?: string;
  current: string;
  sampleCount: number;
  mode: "overall" | "logical";
  grid: boolean;
  focusedLogicalCpu?: number | null;
  onFocus?: (index:number|null)=>void;
  onInspectTime?: (point:PerformanceInspectionPoint)=>void;
  onMode: (mode: "overall" | "logical") => void;
  onGrid: () => void;
  /** Leading controls of the single 28px toolbar row (visualization switch + hint). */
  toolbar?: ReactNode;
  /** Time-navigation honesty overlays (recorder coverage, retention, sessions). */
  overlays?: TimeOverlays;
};
type Plot = { x:number; y:number; width:number; height:number };
type TracePaths = { area:Path2D; line:Path2D; gaps:Path2D; dots:Path2D; hasGaps:boolean; hasDots:boolean };
type Trace = { points: TimedPoint[]; plot:Plot; latest:number|null; boundaries:number[]; paths:TracePaths };
type TimeWindow = { start:number; end:number; live:boolean };
type Cursor = {cpu:number; point:TimedPoint};
type MenuState = {x:number;y:number;point:PerformanceInspectionPoint|null};
const clamp = (value:number, max=100) =>
  Number.isFinite(value) ? Math.max(0,Math.min(max,value)) : 0;
const percentScaleMax = (p:Graph):number => {
  if(!p.percent)return 100;
  const ceiling=p.percentCeiling;
  return typeof ceiling==="number"&&Number.isFinite(ceiling)
    ? Math.max(100,Math.ceil(ceiling)) : 100;
};

/** Compile plot-local geometry once per data/viewport revision, not per paint. */
function compileTrace(points:readonly TimedPoint[],max:number,h:number):TracePaths{
  const area=new Path2D(),line=new Path2D(),gaps=new Path2D(),dots=new Path2D();
  let hasGaps=false,hasDots=false;
  const yOf=(value:number)=>h-2-clamp(value,max)/max*(h-4);
  for(let begin=0;begin<points.length;){
    let end=begin+1;
    while(end<points.length&&joinsObservedArea(points[end]))end++;
    const first=points[begin],last=points[end-1];
    if(end-begin===1){
      const y=yOf(first.value);
      dots.moveTo(first.x+1.4,y);dots.arc(first.x,y,1.4,0,Math.PI*2);
      hasDots=true;
    }else{
      area.moveTo(first.x,h);
      line.moveTo(first.x,yOf(first.value));
      for(let j=begin;j<end;j++){
        const p=points[j],y=yOf(p.value);
        area.lineTo(p.x,y);
        if(j===begin)continue;
        if(p.gapBefore==="time"){
          const previous=points[j-1];
          gaps.moveTo(previous.x,yOf(previous.value));gaps.lineTo(p.x,y);
          line.moveTo(p.x,y);hasGaps=true;
        }else line.lineTo(p.x,y);
      }
      area.lineTo(last.x,h);area.closePath();
    }
    begin=end;
  }
  return {area,line,gaps,dots,hasGaps,hasDots};
}

function fallbackPoints(values:readonly number[],width:number,span:number):TimedPoint[]{
  const first=Math.max(0,values.length-span);
  const points:TimedPoint[]=[];
  for(let i=first;i<values.length;i++){
    if(!Number.isFinite(values[i]))continue;
    points.push({index:i,time:NaN,value:values[i],
      x:width-(values.length-1-i)*width/(span-1),
      startsSegment:!points.length||points.at(-1)!.index!==i-1});
  }
  return points;
}
function observedPoints(values:readonly number[],times:readonly number[]|undefined,
  width:number,spanMs:number,endAt?:number):TimedPoint[]{
  if(times && times.length>=values.length){
    // No per-frame copy when the arrays are already aligned (the common case).
    const clipped=times.length===values.length?times:times.slice(-values.length);
    const timed=timeWindowPoints(values,clipped,width,spanMs,true,endAt);
    // Bad timestamps must fail closed, not silently look like true wall-clock data.
    if(timed.length||!values.length)return timed;
    return [];
  }
  return fallbackPoints(values,width,Math.max(2,Math.round(spanMs/1000)));
}
/** A recorder restart is a hard boundary: never join paths across sessions. */
function breakAtSessions(points:TimedPoint[],sessions:readonly (string|null)[]|undefined):number[]{
  const boundaries:number[]=[];
  if(!sessions?.length)return boundaries;
  for(let i=1;i<points.length;i++){
    const a=sessions[points[i-1].index],b=sessions[points[i].index];
    if(a&&b&&a!==b){
      points[i]={...points[i],startsSegment:true,gapBefore:"missing"};
      boundaries.push((points[i-1].time+points[i].time)/2);
    }
  }
  return boundaries;
}
function copyHistory(props:Graph){
  const list=[props.values,...(props.tone==="cpu" ? props.logical??[]:[])];
  const rows=["captured_at_ms,"+["overall",...list.slice(1).map((_,i)=>"cpu_"+i)].join(",")];
  for(let i=0;i<props.values.length;i++){
    const age=props.values.length-1-i;
    const timestamp=props.timestamps?.[props.timestamps.length-1-age];
    rows.push([timestamp??"",...list.map(s=>s[s.length-1-age]??"")].join(","));
  }
  const url=URL.createObjectURL(new Blob([rows.join("\n")],{type:"text/csv;charset=utf-8"}));
  const a=document.createElement("a");
  a.href=url;a.download="task-"+props.tone+"-history.csv";
  document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

/**
 * One bounded Canvas and one RAF for the entire performance visualization.
 * Logical mode uses a strictly NxN processor matrix with compact rectangular
 * graphs, the same table chrome and typography as Processes. No cards.
 * The native ScrollView owns scrolling; only visible tile rows are painted.
 */
export const PerformanceChart = memo(function PerformanceChart(props:Graph){
  const canvasRef=useRef<HTMLCanvasElement>(null);
  const axisRef=useRef<HTMLCanvasElement>(null);
  const viewportRef=useRef<HTMLDivElement>(null);
  const plotRef=useRef<{x:number;width:number}>({x:2,width:1});
  const hideHoverRef=useRef<()=>void>(()=>{});
  const pendingSince=useRef(0);
  const view=useTimeline();
  const hoverRef=useRef<HTMLDivElement>(null);
  const [menu,setMenu]=useState<MenuState|null>(null);
  const hoveredInspection=useRef<PerformanceInspectionPoint|null>(null);
  const [totalHeight,setTotalHeight]=useState(0);
  const frame=useRef(0);
  const drawRef=useRef<()=>void>(()=>{});
  const rebuildRef=useRef<()=>void>(()=>{});
  const current=useRef(props);
  current.current=props;
  const focusedCore=props.tone==="cpu" ? props.focusedLogicalCpu : null;
  const hasFocus=focusedCore!==null && focusedCore!==undefined &&
    Number.isInteger(focusedCore) && focusedCore>=0 &&
    focusedCore<(props.logical?.length??0);
  const logicalMode=props.mode==="logical"&&props.tone==="cpu"&&!hasFocus&&!!props.logical?.length;
  const logicalRef=useRef(logicalMode);
  logicalRef.current=logicalMode;
  const newestSample=()=>{
    const times=current.current.timestamps;
    const last=times?.[times.length-1];
    return typeof last==="number"&&Number.isFinite(last)?last:undefined;
  };
  useTimelineGestures(canvasRef,{
    plot:()=>{
      const canvas=canvasRef.current;
      if(!canvas)return null;
      return {left:canvas.getBoundingClientRect().left+plotRef.current.x,width:plotRef.current.width};
    },
    anchorAt:newestSample,
    heroWheel:true,
    ownsVerticalWheel:()=>logicalRef.current,
    onDrag:dragging=>{if(dragging)hideHoverRef.current();},
  });
  // Skeleton reveal: a range request younger than 150 ms never flashes.
  const pending=props.overlays?.pending;
  useEffect(()=>{
    if(!pending){pendingSince.current=0;return;}
    pendingSince.current=performance.now();
    const timer=window.setTimeout(()=>drawRef.current(),160);
    return()=>window.clearTimeout(timer);
  },[pending?.[0],pending?.[1]]);

  useEffect(()=>{
    const canvas=canvasRef.current;
    const viewport=viewportRef.current;
    if(!canvas||!viewport)return;
    const ctx=canvas.getContext("2d",{alpha:false});
    if(!ctx)return;
    let width=0,height=0,dpr=1,scrollTop=0;
    let layout:CpuTileLayout|null=null;
    let traces:Trace[]=[];
    let win:TimeWindow={start:0,end:0,live:true};
    let camera:LiveCamera|null=null;
    let cameraKey="",inkKey="",axisKey="";
    let paintedShiftMs=0,requiredHeight=0;
    let overlayInk:OverlayInk|null=null;
    const axis=axisRef.current;
    const axisCtx=axis?.getContext("2d")??null;
    let axisWidth=0,axisHeight=0;
    let cursor:Cursor|null=null;
    let tooltipTimer=0;
    let surface="#161616",panel="#202024",border="#3b3b3b";
    let gridInk="#353535",muted="#999",ink="#45a4c6",foreground="#ededed";
    const profiling=new URLSearchParams(location.search).get("perf-bench")==="1";

    const plotOf=(index:number):Plot=>{
      if(!layout)return{x:2,y:2,width:Math.max(1,width-4),height:Math.max(1,height-4)};
      const tile=cpuTileRect(layout,index);
      const compact=tile.width<92||tile.height<78;
      const micro=tile.width<64;
      const pad=micro?2:compact?4:7;
      const header=micro?16:compact?18:22;
      return{x:tile.x+pad,y:tile.y+header,
        width:Math.max(1,tile.width-pad*2),
        height:Math.max(1,tile.height-header-(micro?2:4))};
    };
    const reloadColors=()=>{
      inkKey=current.current.tone+":"+current.current.mode+":"+current.current.focusedLogicalCpu;
      axisKey="";
      const css=getComputedStyle(canvas);
      const value=(key:string,fallback:string)=>css.getPropertyValue(key).trim()||fallback;
      // The logical-CPU matrix is a single unframed plotting surface, not
      // a collection of cards nested inside a second chart card.
      const chartSurface=value("--card","#171717");
      const matrixSurface=value("--performance-matrix-surface",chartSurface);
      surface=current.current.mode==="logical" && current.current.tone==="cpu"
        && current.current.focusedLogicalCpu==null
        ? matrixSurface : chartSurface;
      panel=matrixSurface;
      border=value("--process-grid-divider",value("--border","#393939"));
      muted=value("--muted-foreground","#969696");
      foreground=value("--foreground","#ededed");
      ink=value("--perf-"+current.current.tone,value("--chart-cpu","#43a6c4"));
      gridInk=value("--task-grid",border);
      overlayInk=readOverlayInk(canvas);
    };
    const rebuild=()=>{
      if(!width||!height)return;
      const p=current.current;
      const focus=p.tone==="cpu"&&p.focusedLogicalCpu!=null
        && p.logical?.[p.focusedLogicalCpu] ? p.focusedLogicalCpu : null;
      const cores=focus===null&&p.mode==="logical"&&p.tone==="cpu"&&p.logical?.length
        ? p.logical:null;
      const count=cores?.length??1;
      // Fit the full NxN processor matrix to the measured Canvas viewport in
      // BOTH axes. Scroll only if the vertical cells become unreadably short.
      layout=cores?cpuTileLayout(count,width,height,4,0):null;
      const required=layout?.height??0;
      if(Math.abs(requiredHeight-required)>=.5){
        requiredHeight=required;
        setTotalHeight(required);
      }
      const histories=cores??[focus!==null?p.logical![focus]:p.values];
      // The shared time camera: live anchors at this series' newest sample;
      // history uses one absolute right edge for every chart.
      const frame=telemetryTimeline.frame();
      const endAt=frame.live?undefined:frame.endAt;
      const times=p.timestamps;
      const newest=times?.length?times[times.length-1]:NaN;
      const windowEnd=endAt??(Number.isFinite(newest)?newest:Date.now());
      const first=plotOf(0);
      const key=JSON.stringify([p.tone,p.deviceName,p.label,p.mode,focus,frame.spanMs,
        percentScaleMax(p),first.width,first.height]);
      const animate=frame.live&&win.live&&frame.motion==="idle"&&p.percent
        &&Number.isFinite(newest)&&cameraKey===key&&!!camera
        &&!isTaskSuspended()&&!matchMedia("(prefers-reduced-motion: reduce)").matches;
      if(windowEnd!==win.end||cameraKey!==key||frame.live!==win.live)hideTooltip();
      camera=retargetLiveCamera(camera,windowEnd,performance.now(),animate,first.width,frame.spanMs);
      cameraKey=key;
      win={start:windowEnd-frame.spanMs,end:windowEnd,live:frame.live};
      // Keep the departing part of the previous viewport during catch-up.
      const padding=frame.live?Math.max(0,windowEnd-camera.from):0;
      plotRef.current={x:first.x,width:first.width};
      traces=histories.map((history,index)=>{
        const plot=plotOf(index);
        const timed=!!times?.length&&times.length>=history.length&&Number.isFinite(newest);
        const points=observedPoints(history,p.timestamps,plot.width,
          frame.spanMs+(timed?padding:0),timed?windowEnd:endAt);
        if(timed&&padding>0)for(const point of points)
          point.x=(point.time-win.start)*plot.width/frame.spanMs;
        const boundaries=breakAtSessions(points,p.recordingSessions);
        // Percent graphs normally top out at 100%, but PDH Processor Utility
        // may legitimately exceed it on boost. Use the measured ceiling for
        // that source; do not silently flatten 130% to the 100% line. The
        // non-percent branch remains the only per-point max scan.
        let max=p.percent ? percentScaleMax(p) : 1;
        if(!p.percent){
          for(const point of points)if(!Number.isFinite(point.time)||point.time>=win.start&&point.time<=win.end)
            max=Math.max(max,point.value);
          max*=1.08;
        }
        let latest:number|null=Number.isFinite(history.at(-1))?history.at(-1)!:null;
        if(endAt!==undefined){
          // Tile reading in history: the nearest real sample at the right edge.
          latest=null;
          for(let j=points.length-1;j>=0;j--)if(points[j].time<=endAt){latest=points[j].value;break;}
        }
        const paths=compileTrace(reduceTimedPoints(points,plot.width,frame.spanMs,dpr),max,plot.height);
        return {plot,points,latest,boundaries,paths};
      });
    };
    const redraw=()=>{
      if(width<=0||height<=0||isTaskSuspended())return;
      const begin=profiling?performance.now():0;
      const p=current.current;
      const visualEnd=camera?liveCameraEnd(camera,performance.now()):win.end;
      paintedShiftMs=win.end-visualEnd;
      const paintWin={start:win.start-paintedShiftMs,end:visualEnd,live:win.live};
      ctx.globalAlpha=1;
      ctx.fillStyle=surface;
      ctx.fillRect(0,0,width,height);
      const visibleTop=scrollTop,visibleBottom=scrollTop+height;
      const slots=layout?layout.rows*layout.columns:traces.length;
      for(let index=0;index<slots;index++){
        const trace=traces[index];
        const tile=layout?cpuTileRect(layout,index):null;
        if(tile&&(tile.y+tile.height<visibleTop||tile.y>visibleBottom))continue;
        const tileX=tile?.x??0;
        const tileY=(tile?.y??0)-scrollTop;
        if(tile){
          // Each logical CPU is a restrained New York instrument, not a
          // rectangle outlined on one continuous sheet. The physical rounded
          // path is painted here: CSS border-radius cannot clip Canvas paths.
          // Insets keep hairlines inside the Canvas device-pixel boundary.
          ctx.fillStyle=panel;
          const tileWidth=Math.max(0,tile.width-1);
          const tileHeight=Math.max(0,tile.height-1);
          const corner=cpuTileCornerRadius(tileWidth,tileHeight);
          ctx.beginPath();
          ctx.roundRect(tileX+.5,tileY+.5,tileWidth,tileHeight,corner);
          ctx.fill();
          ctx.strokeStyle=cursor?.cpu===index?muted:border;
          ctx.globalAlpha=index>=traces.length?.45:1;
          ctx.lineWidth=1;
          ctx.stroke();
          ctx.globalAlpha=1;
          if(index>=traces.length)continue;
          const micro=tile.width<64;
          const compact=tile.width<92||tile.height<78;
          ctx.font=(micro?"8":compact?"9":"10.5")+"px Inter, Segoe UI, system-ui, sans-serif";
          ctx.textBaseline="middle";
          ctx.textAlign="left";
          ctx.fillStyle=muted;
          ctx.fillText("CPU "+index,tileX+(micro?2:compact?4:7),tileY+(micro?8:compact?9:12),
            Math.max(1,tile.width*(micro?.91:compact?.60:.59)));
          if(!micro){
            ctx.textAlign="right";
            ctx.fillStyle=foreground;
            const last=trace.latest;
            ctx.fillText(last===null?"—":Math.round(clamp(last))+"%",
              tileX+tile.width-(compact?4:7),tileY+(compact?9:12),
              Math.max(1,tile.width*.37));
          }
          ctx.textAlign="left";ctx.textBaseline="alphabetic";
        }
        if(!trace)continue;
        const plot=trace.plot;
        const px=plot.x,py=plot.y-scrollTop;
        const w=plot.width,h=plot.height;
        const traceX=px+paintedShiftMs*w/Math.max(1,win.end-win.start);
        ctx.save();
        ctx.beginPath();
        ctx.rect(px,py,w,h);
        ctx.clip();
        if(p.grid){
          ctx.strokeStyle=gridInk;
          ctx.lineWidth=1;
          ctx.globalAlpha=tile?.23:.42;
          ctx.beginPath();
          const hRows=4;
          const vCols=tile?4:6;
          for(let n=1;n<hRows;n++){
            const y=py+(n/hRows)*h+.5;
            ctx.moveTo(px,y);ctx.lineTo(px+w,y);
          }
          // Live keeps equal divisions; history uses wall-clock ticks that
          // scroll with the data, matching the footer axis labels.
          for(const gx of timeGridXs(paintWin,w,paintWin.live,vCols)){
            const x=px+Math.round(gx)+.5;
            ctx.moveTo(x,py);ctx.lineTo(x,py+h);
          }
          ctx.stroke();ctx.globalAlpha=1;
        }
        if(overlayInk)drawTimeOverlays(ctx,{x:px,y:py,w,h},paintWin,
          p.overlays?{...p.overlays,pendingSince:pendingSince.current}:undefined,overlayInk,
          {labels:!tile,sessionBoundaries:trace.boundaries});
        if(trace.points.length){
          const paths=trace.paths;
          ctx.save();
          ctx.translate(traceX,py);
          ctx.fillStyle=ink;ctx.globalAlpha=tile?.09:.13;
          ctx.fill(paths.area);
          ctx.globalAlpha=1;ctx.strokeStyle=ink;
          ctx.lineWidth=tile?1.1:1.5;ctx.lineJoin="round";
          ctx.stroke(paths.line);
          if(paths.hasGaps){
            ctx.globalAlpha=.42;ctx.setLineDash([2.5,3]);
            ctx.stroke(paths.gaps);
            ctx.globalAlpha=1;ctx.setLineDash([]);
          }
          if(paths.hasDots)ctx.fill(paths.dots);
          ctx.restore();
        }
        if(cursor?.cpu===index){
          const x=traceX+cursor.point.x;
          ctx.globalAlpha=.75;
          ctx.strokeStyle=muted;ctx.lineWidth=1;
          ctx.beginPath();ctx.moveTo(x+.5,py);ctx.lineTo(x+.5,py+h);
          ctx.stroke();ctx.globalAlpha=1;
        }
        ctx.restore();
      }
      drawAxis(paintWin);
      if(paintedShiftMs>0)schedulePaint();
      if(profiling){
        const host=window as Window&{__taskPerformanceDrawMs?:number[]};
        const draws=host.__taskPerformanceDrawMs??=[];
        draws.push(performance.now()-begin);
        if(draws.length>600)draws.shift();
      }
    };
    const schedulePaint=()=>{
      if(!frame.current&&!isTaskSuspended())frame.current=requestAnimationFrame(()=>{
        frame.current=0;redraw();
      });
    };
    function drawAxis(paintWin:TimeWindow){
      if(!axis||!axisCtx||!overlayInk||axisWidth<=0)return;
      const key=[axisWidth,axisHeight,dpr,plotRef.current.x,plotRef.current.width,paintWin.end-paintWin.start,paintWin.live?0:paintWin.end,!!layout].join(":");
      if(key===axisKey)return;
      axisKey=key;
      axisCtx.setTransform(dpr,0,0,dpr,0,0);
      drawTimeAxis(axisCtx,axisWidth,axisHeight,plotRef.current.x,
        layout?Math.max(1,axisWidth-4):plotRef.current.width,paintWin,paintWin.live,overlayInk);
    }
    const measure=()=>{
      if(axis){
        // Measure the axis box, never the canvas: an unsized canvas reports its
        // backing store, which would feed devicePixelRatio back into layout.
        const box=(axis.parentElement??axis).getBoundingClientRect();
        axisWidth=box.width;axisHeight=box.height;
        const aw=Math.round(axisWidth*Math.min(2,devicePixelRatio||1));
        const ah=Math.round(axisHeight*Math.min(2,devicePixelRatio||1));
        if(axis.width!==aw||axis.height!==ah){axis.width=aw;axis.height=ah;}
      }
      const rect=canvas.getBoundingClientRect();
      if(rect.width<=0||rect.height<=0)return;
      width=rect.width;height=rect.height;
      dpr=Math.min(2,devicePixelRatio||1);
      const pixelW=Math.round(width*dpr),pixelH=Math.round(height*dpr);
      if(canvas.width!==pixelW||canvas.height!==pixelH){
        canvas.width=pixelW;canvas.height=pixelH;
      }
      ctx.setTransform(dpr,0,0,dpr,0,0);
      scrollTop=viewport.scrollTop;
      reloadColors();rebuild();redraw();
    };
    rebuildRef.current=()=>{
      if(isTaskSuspended())return;
      const p=current.current;
      if(inkKey!==p.tone+":"+p.mode+":"+p.focusedLogicalCpu)reloadColors();
      rebuild();redraw();
    };
    drawRef.current=schedulePaint;
    // Panning, inertia and glides redraw straight from the viewport, once per
    // animation frame, with no React render.
    const offFrame=telemetryTimeline.subscribeFrame(frame=>{
      if(frame.motion!=="idle")hideTooltip();
      rebuild();redraw();
    });
    const hideTooltip=()=>{
      cursor=null;
      hoveredInspection.current=null;
      if(hoverRef.current) {
        hoverRef.current.hidden=true;
        delete hoverRef.current.dataset.gap;
      }
      window.clearInterval(tooltipTimer);
      tooltipTimer=0;
    };
    const updateTooltip=()=>{
      if(!cursor||!hoverRef.current)return;
      const p=current.current;
      const {cpu,point}=cursor;
      const reading=p.percent ? point.value.toFixed(1)+"%"
        :point.value.toLocaleString(undefined,{maximumFractionDigits:1})+" B/s";
      const logical=p.mode==="logical"&&p.tone==="cpu"&&p.focusedLogicalCpu==null&&!!p.logical?.length;
      hoverRef.current.textContent=(logical?"CPU "+cpu+" · ":
        p.tone==="cpu"&&p.focusedLogicalCpu!=null?"CPU "+p.focusedLogicalCpu+" · ":"")+reading+" · "+
        (!win.live&&Number.isFinite(point.time)?pointTimeLabel(point.time):
          elapsedSampleLabel(Number.isFinite(point.time)?point.time:undefined,Date.now()));
    };
    const onScroll=()=>{
      scrollTop=viewport.scrollTop;
      hideTooltip();
      schedulePaint();
    };
    hideHoverRef.current=()=>{hideTooltip();schedulePaint();};
    const onPointer=(event:PointerEvent)=>{
      if(canvas.dataset.dragging||telemetryTimeline.frame().motion!=="idle")return;
      const p=current.current;
      const rect=canvas.getBoundingClientRect();
      const x=event.clientX-rect.left;
      const y=event.clientY-rect.top;
      const logical=p.mode==="logical"&&p.tone==="cpu"
        &&p.focusedLogicalCpu==null&&!!p.logical?.length;
      const hit=logical&&layout?hitCpuTile(layout,x,y+scrollTop,traces.length):null;
      const cpu=logical?(hit?.index??-1):0;
      const trace=traces[cpu];
      const label=hoverRef.current;
      if(!trace||!label){
        hideTooltip();schedulePaint();return;
      }
      const px=trace.plot.x,py=trace.plot.y-scrollTop;
      if(x<px||x>px+trace.plot.width||y<py||y>py+trace.plot.height){
        hideTooltip();schedulePaint();return;
      }
      const shift=paintedShiftMs*trace.plot.width/Math.max(1,win.end-win.start);
      const gap=timedGapAt(trace.points,x-px-shift);
      if(gap){
        const id=cpu+":"+gap.start.index+":"+gap.end.index;
        if(label.dataset.gap===id)return;
        hideTooltip();
        label.dataset.gap=id;
        label.textContent=(logical?"CPU "+cpu+" · ":"")+
          "No measurement · "+(gap.durationMs/1000).toFixed(1)+"s sampling gap";
        label.style.left=Math.max(4,Math.min(width-230,x+12))+"px";
        label.style.top=Math.max(4,y-36)+"px";
        label.hidden=false;
        schedulePaint();
        return;
      }
      delete label.dataset.gap;
      const nearest=closestTimedPoint(trace.points,x-px-shift,-shift,trace.plot.width-shift);
      if(!nearest||!Number.isFinite(nearest.value)){
        hideTooltip();schedulePaint();return;
      }
      if(Number.isFinite(nearest.time)){
        hoveredInspection.current=inspectionPointForSample(nearest.index,nearest.time,
          p.frameCapturedAt,p.sequences,p.recordingSessions);
      }else hoveredInspection.current=null;
      if(cursor?.cpu===cpu&&cursor.point.index===nearest.index)return;
      cursor={cpu,point:nearest};
      updateTooltip();
      label.style.left=Math.max(4,Math.min(width-190,x+12))+"px";
      label.style.top=Math.max(4,y-36)+"px";
      label.hidden=false;
      // A tiny 1Hz update exists only while inspecting a reading. No global
      // timer or React render is needed to keep elapsed labels truthful.
      if(!tooltipTimer)tooltipTimer=window.setInterval(updateTooltip,1000);
      schedulePaint();
    };
    const offPointer=()=>{
      hideTooltip();
      schedulePaint();
    };
    const onClick=(event:MouseEvent)=>{
      const p=current.current;
      if(p.mode!=="logical"||p.tone!=="cpu"||p.focusedLogicalCpu!=null
        ||!layout||!p.onFocus)return;
      const bounds=canvas.getBoundingClientRect();
      const hit=hitCpuTile(layout,event.clientX-bounds.left,
        event.clientY-bounds.top+viewport.scrollTop,traces.length);
      if(hit)p.onFocus(hit.index);
    };
    canvas.addEventListener("pointermove",onPointer,{passive:true});
    canvas.addEventListener("pointerleave",offPointer);
    canvas.addEventListener("click",onClick);
    viewport.addEventListener("scroll",onScroll,{passive:true});
    const resize=new ResizeObserver(measure);
    resize.observe(canvas);
    const theme=new MutationObserver(measure);
    theme.observe(document.documentElement,
      {attributes:true,attributeFilter:["data-theme"]});
    const visibility=()=>{
      if(isTaskSuspended()) {
        cancelAnimationFrame(frame.current);
        frame.current=0;
        camera=null;
        hideTooltip();
      } else measure();
    };
    document.addEventListener("visibilitychange",visibility);
    const unsubscribeActivity=subscribeTaskActivity(visibility);
    measure();
    return()=>{
      resize.disconnect();theme.disconnect();
      document.removeEventListener("visibilitychange",visibility);
      unsubscribeActivity();
      canvas.removeEventListener("pointermove",onPointer);
      canvas.removeEventListener("pointerleave",offPointer);
      canvas.removeEventListener("click",onClick);
      viewport.removeEventListener("scroll",onScroll);
      cancelAnimationFrame(frame.current);
      frame.current=0;
      hideTooltip();
      offFrame();
      rebuildRef.current=()=>{};
      drawRef.current=()=>{};
      hideHoverRef.current=()=>{};
    };
  },[]);

  useEffect(()=>rebuildRef.current(),
    [props.values,props.timestamps,props.logical,props.recordingSessions,props.percent,props.percentCeiling,
      props.mode,props.grid,props.tone,props.focusedLogicalCpu,props.overlays,view.spanMs,view.live]);

  const percentMax=percentScaleMax(props);
  const menuEntries:MenuEntry[]=[
    {id:"overall",label:"Overall utilization",checked:props.mode==="overall"&&!hasFocus,
      onSelect:()=>props.onMode("overall")},
    ...(hasFocus?[{id:"focus",label:"Clear logical CPU "+focusedCore+" focus",checked:true,
      onSelect:()=>props.onFocus?.(null)}] as MenuEntry[]:[]),
    ...(props.tone==="cpu"&&props.logical?.length?[{
      id:"logical",label:"Logical processors",checked:props.mode==="logical"&&!hasFocus,
      onSelect:()=>props.onMode("logical"),
    }] as MenuEntry[]:[]),
    {type:"separator",id:"display"},
    {id:"grid",label:"Show grid",checked:props.grid,onSelect:props.onGrid},
    view.live
      ?{id:"pause",label:"Pause at now",onSelect:()=>telemetryTimeline.pause({widthPx:600,anchorAt:newestSample()})}
      :{id:"live",label:"Return to live",shortcut:"End",onSelect:()=>telemetryTimeline.goLive()},
    {id:"timespan",label:"Time span",submenu:(SPAN_PRESETS_MS as readonly number[]).map(ms=>({
      id:String(ms),label:formatSpan(ms),checked:view.spanMs===ms,
      onSelect:()=>telemetryTimeline.setSpan(ms)}))},
    {type:"separator",id:"output"},
    {id:"copy",label:"Copy graph reading",onSelect:()=>{
      void navigator.clipboard?.writeText(props.label+": "+props.current+
        (props.deviceName?" · "+props.deviceName:""));
    }},
    {id:"csv",label:"Export observed history as CSV",onSelect:()=>copyHistory(props)},
    {type:"separator",id:"flight-recorder"},
    {id:"inspect-recorder",label:"Inspect this time in Flight Recorder",
      description:menu?.point?.recordingSession&&menu.point.sequence
        ?"Match the exact native sample where retained"
        :"Find a nearby retained sample by time",
      disabled:!menu?.point||!props.onInspectTime,
      onSelect:()=>{if(menu?.point)props.onInspectTime?.(menu.point);}},
    ...(!view.live&&view.endAt&&props.onInspectTime?[{id:"inspect-edge",
      label:"Inspect viewed time in Flight Recorder",
      description:"The right edge of the viewed window, "+pointTimeLabel(view.endAt),
      onSelect:()=>props.onInspectTime?.({capturedAt:Math.round(view.endAt!)})}] as MenuEntry[]:[]),
  ];

  return <section className="performance-graph"
    data-mode={logicalMode?"logical":"overall"} data-cpu-focus={hasFocus?focusedCore:undefined}
    data-percent-max={props.percent?percentMax:undefined}>
    <div className="performance-toolbar">
      {props.toolbar}
      <TimelineStatus/>
      <span className="wb-spacer"/>
      {!!props.logical?.length &&
        <div role="group" aria-label="Graph layout" className="gpu-layout-segment">
          <button type="button" aria-pressed={props.mode==="overall"&&!hasFocus}
            aria-label="Overall utilization" onClick={()=>props.onMode("overall")}>Overall</button>
          <button type="button" aria-pressed={props.mode==="logical"&&!hasFocus}
            onClick={()=>props.onMode("logical")}>Logical processors</button>
          {hasFocus&&<button type="button" aria-pressed="true" aria-label={`Clear logical CPU ${focusedCore} focus`}
            onClick={()=>props.onFocus?.(null)}>CPU {focusedCore} <span aria-hidden="true">×</span></button>}
        </div>}
      <PerformanceGraphActions grid={props.grid} onGrid={props.onGrid} anchorAt={newestSample}/>
    </div>
    <div className="performance-graph-head">
      <div className="performance-graph-identity" title={props.subtitle}>
        <h3>{props.label}</h3>
        <div className="timeline-reading-row">
          <strong className="performance-chart-reading"
            title={props.current==="—"?(view.live?"Latest reading unavailable":"No reading at the viewed time"):undefined}>{props.current}</strong>
          {!view.live&&view.endAt&&<span className="timeline-as-of">as of {pointTimeLabel(view.endAt)}</span>}
        </div>
      </div>
    </div>
    <div className="performance-graph-axis-head">
      <span>{logicalMode?(props.logical?.length??0)+" logical processors":
        props.tone==="cpu"?props.subtitle:undefined}</span>
      <span title={props.percent&&percentMax>100
        ? "Percent scale expands for measured values above 100%" : undefined}>
        {logicalMode?"":props.percent?(percentMax>100?"Peak "+percentMax+"%":"100%"):"Auto scale"}</span>
    </div>
    <div className="performance-plot-wrap">
      <ScrollView className="performance-plot-scroll"
        viewportClassName="performance-plot-viewport"
        viewportRef={viewportRef} viewportTabIndex={logicalMode?0:-1}
        label="Scroll logical processor graphs"
        contentSizeKey={logicalMode?totalHeight:0}>
        <div className="performance-plot-scroll-space"
          style={logicalMode?{height:Math.max(1,totalHeight)+"px"}:undefined}>
           <canvas ref={canvasRef} className="performance-canvas timeline-surface" tabIndex={0}
             role="img" aria-roledescription="time graph"
             aria-label={props.label+" "+(logicalMode?"logical":hasFocus?"selected processor":"overall")+" measured history"+
               (logicalMode?" · click a logical CPU tile to inspect its history":"")+
               " · "+props.sampleCount+" measured samples · drag or scroll to view history, End returns to live"}
             aria-keyshortcuts="ArrowLeft ArrowRight Home End PageUp PageDown"
            data-tiles={logicalMode?props.logical?.length:1}
            onKeyDown={event=>{
              if (event.key!=="ContextMenu" && !(event.shiftKey && event.key==="F10")) return;
              event.preventDefault();
               const {left,top}=event.currentTarget.getBoundingClientRect();
               setMenu({x:left+12,y:top+12,point:hoveredInspection.current});
            }}
             onContextMenu={event=>{
               event.preventDefault();setMenu({x:event.clientX,y:event.clientY,
                 point:hoveredInspection.current});
             }}/>
        </div>
      </ScrollView>
      {!props.sampleCount && !logicalMode &&
        <div className="performance-plot-empty" role="status">{props.timestamps?.length
          ? "No readings in this window"
          : <WarmingLabel>Measuring first sample</WarmingLabel>}</div>}
      <div className="performance-plot-tooltip" ref={hoverRef} hidden/>
    </div>
    <div className="performance-graph-axis-foot timeline-axis"
      title={props.sampleCount+" measured "+(props.sampleCount===1?"sample":"samples")+" in this window"}>
      <canvas ref={axisRef} className="timeline-axis-canvas" aria-hidden="true"/>
    </div>
    {menu&&<ContextMenu label="Performance graph" position={menu}
      entries={menuEntries} onClose={()=>setMenu(null)}/>}
  </section>;
});
