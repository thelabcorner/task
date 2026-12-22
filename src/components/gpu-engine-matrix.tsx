import {memo, useEffect, useRef, useState} from "react";
import {ScrollView} from "./scroll-view";
import {ContextMenu, type MenuEntry} from "./context-menu";
import {cpuTileCornerRadius, cpuTileLayout, cpuTileRect, hitCpuTile, type CpuTileLayout} from "../lib/cpu-tile-layout";
import {closestTimedPoint, timeWindowPoints, timedGapAt, type TimedPoint} from "../lib/performance-timeline";
import {elapsedSampleLabel} from "../lib/performance-elapsed";
import {engineNodeHistoryKey} from "../lib/wddm-gpu-history";
import type {WddmEngine} from "../hooks/use-wddm-gpu-monitor";
import {isTaskSuspended, subscribeTaskActivity} from "../lib/window-activity";
import {TimelineFoot, newestTime, timelineMenuEntries, timelineWindow, useSecondaryTimeline, useTimelineRepaint, valueAsOf} from "./timeline-secondary";

type Engine = Pick<WddmEngine, "index"|"kind">;
type Series = Readonly<Record<string, readonly number[]>>;
type Trace = {points:TimedPoint[];last:number|null;x:number;y:number;width:number;height:number};
type MatrixProps = {
  id:string;
  engines:readonly Engine[];
  series:Series;
  timestamps:readonly number[];
  grid:boolean;
  onFocusKind:(kind:string)=>void;
   onGrid:()=>void;
   onInspectTime?:(at:number)=>void;
};
const displayKind=(kind:string)=>kind.replace(/([a-z])([A-Z])/g,"$1 $2").replace(/_/g," ");
const isFiniteValue=(value:number|undefined):value is number=>value!==undefined&&Number.isFinite(value);
const EMPTY:readonly number[]=[];
function exportNodeHistory(
  id:string, engines:readonly Engine[], series:Series, times:readonly number[],
  selected?:Engine,
){
  const columns=selected?[selected]:engines;
  const rows=["captured_at_ms,"+columns.map(engine=>
    JSON.stringify(displayKind(engine.kind)+" "+engine.index+" (%)")).join(",")];
  for(let i=0;i<times.length;i++){
    if(!Number.isFinite(times[i]))continue;
    rows.push([String(times[i]),...columns.map(engine=>{
      const value=series[engineNodeHistoryKey(id,engine)]?.[i];
      return isFiniteValue(value)?String(value):"";
    })].join(","));
  }
  const url=URL.createObjectURL(new Blob([rows.join("\n")],{type:"text/csv;charset=utf-8"}));
  const anchor=document.createElement("a");
  anchor.href=url;
  anchor.download=selected?"task-gpu-engine-"+selected.index+"-history.csv"
    :"task-gpu-all-engines-history.csv";
  document.body.append(anchor);anchor.click();anchor.remove();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}

/** One viewport-sized Canvas, one batched rAF, one ResizeObserver.
 * Tiles share CPU's exact dynamic NxN geometry and only visible rows repaint.
 * In particular, GPU engine instances are *physical nodes*, never aliases of
 * an entire engine type. A counter omission is a gap, not synthetic 0%. */
export const GpuEngineMatrix=memo(function GpuEngineMatrix(props:MatrixProps){
  const canvasRef=useRef<HTMLCanvasElement>(null);
  const viewportRef=useRef<HTMLDivElement>(null);
  const tooltipRef=useRef<HTMLDivElement>(null);
   const layoutRef=useRef<CpuTileLayout|null>(null);
   const tracesRef=useRef<Trace[]>([]);
   const current=useRef(props);
  current.current=props;
  const [height,setHeight]=useState(0);
   const [menu,setMenu]=useState<{x:number;y:number;index:number;at:number|null}|null>(null);

  useEffect(()=>{
    const canvas=canvasRef.current,viewport=viewportRef.current,tooltip=tooltipRef.current;
    if(!canvas||!viewport||!tooltip)return;
    const ctx=canvas.getContext("2d",{alpha:false});
    if(!ctx)return;
    let width=0,viewHeight=0,dpr=1,scrollTop=0,visible=true;
    let layout:CpuTileLayout|null=null, traces:Trace[]=[];
    let hovered=-1,selected=-1,frame=0,resizeFrame=0;
    let surface="#161616",tileColor="#212121",border="#3c3c3c";
    let ink="#a287ce",muted="#999",foreground="#eee",gridInk="#333";
    const profiling=new URLSearchParams(location.search).get("perf-bench")==="1";
    const hideTooltip=()=>{tooltip.hidden=true;};
    const loadColors=()=>{
      const css=getComputedStyle(canvas);
      const get=(name:string,fallback:string)=>css.getPropertyValue(name).trim()||fallback;
      // Same frameless surface as the CPU logical-processor matrix.
      surface=get("--performance-matrix-surface",get("--card","#161616"));
      tileColor=surface;
      border=get("--process-grid-divider",get("--border","#3c3c3c"));
      ink=get("--perf-gpu","#a287ce");
      muted=get("--muted-foreground","#999");
      foreground=get("--foreground","#eee");
      gridInk=get("--task-grid",border);
    };
    const build=()=>{
      const win=timelineWindow();
      const p=current.current;
      if(!width||!viewHeight)return;
      layout=cpuTileLayout(p.engines.length,width,viewHeight,4,0);
      layoutRef.current=layout;
      setHeight(previous=>Math.abs(previous-layout!.height)<.5?previous:layout!.height);
      traces=p.engines.map((engine,i)=>{
        const rect=cpuTileRect(layout!,i);
        const narrow=rect.width<90||rect.height<80;
        const pad=narrow?4:8,header=narrow?18:24;
        const x=rect.x+pad,y=rect.y+header;
        const graphWidth=Math.max(1,rect.width-pad*2);
        const graphHeight=Math.max(1,rect.height-header-5);
        const values=p.series[engineNodeHistoryKey(p.id,engine)]??EMPTY;
        const reading=valueAsOf(values,p.timestamps,win.endAt);
        return {
          x,y,width:graphWidth,height:graphHeight,
          points:timeWindowPoints(values,p.timestamps,graphWidth,win.spanMs,false,win.endAt),
          last:isFiniteValue(reading)?reading:null,
         };
       });
       tracesRef.current=traces;
     };
     const paint=()=>{
      frame=0;
      if(!visible||isTaskSuspended()||!layout||!width||!viewHeight)return;
      const started=profiling?performance.now():0;
      const p=current.current;
      ctx.setTransform(dpr,0,0,dpr,0,0);
      ctx.fillStyle=surface;
      ctx.fillRect(0,0,width,viewHeight);
      const step=layout.cellHeight+layout.gap;
      const from=Math.max(0,Math.floor((scrollTop-layout.inset)/step)-1);
      const to=Math.min(layout.rows-1,Math.floor((scrollTop+viewHeight-layout.inset)/step)+1);
      ctx.lineWidth=1;
      for(let row=from;row<=to;row++){
        for(let column=0;column<layout.columns;column++){
          const i=row*layout.columns+column;
          if(i>=p.engines.length)continue; // no fictional engines in spare square-matrix cells
          const rect=cpuTileRect(layout,i);
          const y=rect.y-scrollTop;
          const compact=rect.width<94||rect.height<80;
          const tiny=rect.width<66;
          ctx.beginPath();
          ctx.roundRect(rect.x+.5,y+.5,Math.max(0,rect.width-1),Math.max(0,rect.height-1),
            cpuTileCornerRadius(rect.width-1,rect.height-1));
          ctx.fillStyle=tileColor;ctx.fill();
          ctx.strokeStyle=(hovered===i||selected===i)?muted:border;
          ctx.stroke();
          const engine=p.engines[i];
          const trace=traces[i];
          if(!trace)continue;
          const label=displayKind(engine.kind)+" "+engine.index;
          const textX=rect.x+(compact?4:8);
          ctx.font=(tiny?8:compact?9:10.5)+"px Inter, Segoe UI, system-ui, sans-serif";
          ctx.textBaseline="middle";ctx.textAlign="left";ctx.fillStyle=muted;
          ctx.fillText(label,textX,y+(compact?9:13),Math.max(1,rect.width*(tiny?.90:.66)));
          if(!tiny){
            ctx.textAlign="right";ctx.fillStyle=foreground;
            ctx.fillText(trace.last===null?"—":trace.last.toFixed(1)+"%",
              rect.x+rect.width-(compact?4:8),y+(compact?9:13),Math.max(1,rect.width*.36));
          }
          ctx.save();
          const py=trace.y-scrollTop;
          ctx.beginPath();ctx.rect(trace.x,py,trace.width,trace.height);ctx.clip();
          if(p.grid&&!tiny){
            ctx.strokeStyle=gridInk;ctx.globalAlpha=.24;ctx.beginPath();
            for(let n=1;n<4;n++){
              const gy=py+trace.height*n/4+.5;
              ctx.moveTo(trace.x,gy);ctx.lineTo(trace.x+trace.width,gy);
              const gx=trace.x+trace.width*n/4+.5;
              ctx.moveTo(gx,py);ctx.lineTo(gx,py+trace.height);
            }
            ctx.stroke();ctx.globalAlpha=1;
          }
          const points=trace.points;
          const valY=(value:number)=>py+trace.height-2-
            Math.max(0,Math.min(100,value))/100*Math.max(1,trace.height-4);
          for(let a=0;a<points.length;){
            let b=a+1;
            while(b<points.length&&!points[b].startsSegment)b++;
            const first=points[a],last=points[b-1];
            if(b>a+1){
              ctx.beginPath();ctx.moveTo(trace.x+first.x,py+trace.height);
              for(let j=a;j<b;j++)ctx.lineTo(trace.x+points[j].x,valY(points[j].value));
              ctx.lineTo(trace.x+last.x,py+trace.height);ctx.closePath();
              ctx.globalAlpha=.13;ctx.fillStyle=ink;ctx.fill();ctx.globalAlpha=1;
            }
            ctx.strokeStyle=ink;ctx.lineWidth=1.15;ctx.beginPath();
            ctx.moveTo(trace.x+first.x,valY(first.value));
            for(let j=a+1;j<b;j++)ctx.lineTo(trace.x+points[j].x,valY(points[j].value));
            if(b>a+1)ctx.stroke();
            else{
              ctx.fillStyle=ink;ctx.beginPath();
              ctx.arc(trace.x+first.x,valY(first.value),1.35,0,2*Math.PI);ctx.fill();
            }
            a=b;
          }
          ctx.restore();
        }
      }
      if(profiling){
        const host=window as Window&{__taskGpuMatrixDrawMs?:number[]};
        const samples=host.__taskGpuMatrixDrawMs??(host.__taskGpuMatrixDrawMs=[]);
        samples.push(performance.now()-started);
        if(samples.length>600)samples.shift();
      }
    };
    const schedule=()=>{
      if(frame||isTaskSuspended())return;
      frame=requestAnimationFrame(paint);
    };
    const measure=()=>{
      const rect=canvas.getBoundingClientRect();
      if(rect.width<=0||rect.height<=0)return;
      width=rect.width;viewHeight=rect.height;dpr=Math.min(2,devicePixelRatio||1);
      const pxw=Math.round(width*dpr),pxh=Math.round(viewHeight*dpr);
      if(canvas.width!==pxw||canvas.height!==pxh){
        canvas.width=pxw;canvas.height=pxh;
      }
      scrollTop=viewport.scrollTop;
      loadColors();build();schedule();
    };
    const hoverAt=(x:number,y:number)=>{
      if(!layout)return null;
      const hit=hitCpuTile(layout,x,y+scrollTop,current.current.engines.length);
      if(!hit)return null;
      const trace=traces[hit.index];
      if(!trace)return null;
      return {index:hit.index,trace};
    };
    const setTooltip=(index:number,x:number,y:number,keyboard=false)=>{
      const p=current.current,trace=traces[index];
      if(!trace){hideTooltip();return;}
      const engine=p.engines[index];
      const nearest=closestTimedPoint(trace.points,x-trace.x);
      const gap=timedGapAt(trace.points,x-trace.x);
      const prefix=displayKind(engine.kind)+" "+engine.index+" · ";
      tooltip.textContent=gap?prefix+"No measurement ("+(gap.durationMs/1000).toFixed(1)+"s gap)"
        :nearest?prefix+nearest.value.toFixed(1)+"% · "+elapsedSampleLabel(nearest.time,Date.now())
        :prefix+"No measured samples";
      tooltip.style.left=Math.max(4,Math.min(width-220,keyboard?trace.x+8:x+12))+"px";
      tooltip.style.top=Math.max(4,Math.min(viewHeight-30,keyboard?trace.y-scrollTop+12:y-32))+"px";
      tooltip.hidden=false;
    };
    const move=(event:PointerEvent)=>{
      const rect=canvas.getBoundingClientRect();
      const x=event.clientX-rect.left,y=event.clientY-rect.top;
      const hit=hoverAt(x,y);
      if(!hit){if(hovered!==-1){hovered=-1;hideTooltip();schedule();}return;}
      if(hovered!==hit.index){hovered=hit.index;schedule();}
      const trace=hit.trace;
      if(x>=trace.x&&x<=trace.x+trace.width&&y>=trace.y-scrollTop&&
          y<=trace.y-scrollTop+trace.height)setTooltip(hit.index,x,y);
      else hideTooltip();
    };
    const leave=()=>{hovered=-1;hideTooltip();schedule();};
    const scroll=()=>{
      scrollTop=viewport.scrollTop;
      hideTooltip();
      schedule();
    };
    const keydown=(event:KeyboardEvent)=>{
      if(event.shiftKey||event.altKey||event.ctrlKey||event.metaKey)return;
      const p=current.current;
      if(!p.engines.length)return;
      const columns=layout?.columns??1;
      let next=selected<0?0:selected;
      if(event.key==="ArrowRight")next=Math.min(p.engines.length-1,next+1);
      else if(event.key==="ArrowLeft")next=Math.max(0,next-1);
      else if(event.key==="ArrowDown")next=Math.min(p.engines.length-1,next+columns);
      else if(event.key==="ArrowUp")next=Math.max(0,next-columns);
      else if(event.key==="Home")next=0;
      else if(event.key==="Enter"&&selected>=0){
        event.preventDefault();p.onFocusKind(p.engines[selected].kind);return;
      }else return;
      event.preventDefault();
      selected=next;
      if(layout){
        const tile=cpuTileRect(layout,selected);
        if(tile.y<viewport.scrollTop)viewport.scrollTop=tile.y;
        else if(tile.y+tile.height>viewport.scrollTop+viewHeight)
          viewport.scrollTop=tile.y+tile.height-viewHeight;
        scrollTop=viewport.scrollTop;
        setTooltip(selected,traces[selected]?.x??0,0,true);
      }
      schedule();
    };
    const resize=new ResizeObserver(()=>{
      if(!resizeFrame&&!isTaskSuspended())
        resizeFrame=requestAnimationFrame(()=>{resizeFrame=0;measure();});
    });
    resize.observe(canvas);
    const theme=new MutationObserver(measure);
    theme.observe(document.documentElement,{attributes:true,attributeFilter:["data-theme"]});
    const intersection=new IntersectionObserver(entries=>{
      visible=!!entries[0]?.isIntersecting;
      if(visible){measure();schedule();}
    });
    intersection.observe(canvas);
    canvas.addEventListener("pointermove",move,{passive:true});
    canvas.addEventListener("pointerleave",leave);
    canvas.addEventListener("keydown",keydown);
    viewport.addEventListener("scroll",scroll,{passive:true});
    const visibility=()=>{
      if(isTaskSuspended()){
        cancelAnimationFrame(frame);frame=0;
        cancelAnimationFrame(resizeFrame);resizeFrame=0;
        hideTooltip();
      }else measure();
    };
    document.addEventListener("visibilitychange",visibility);
    const unsubscribeActivity=subscribeTaskActivity(visibility);
    const redraw=()=>{build();schedule();};
    redrawRef.current=redraw;
    measure();
    return ()=>{
      resize.disconnect();intersection.disconnect();theme.disconnect();
      canvas.removeEventListener("pointermove",move);
      canvas.removeEventListener("pointerleave",leave);
      canvas.removeEventListener("keydown",keydown);
      viewport.removeEventListener("scroll",scroll);
      document.removeEventListener("visibilitychange",visibility);
      unsubscribeActivity();
      cancelAnimationFrame(frame);cancelAnimationFrame(resizeFrame);
      layoutRef.current=null;redrawRef.current=()=>{};
    };
  },[]);
  const redrawRef=useRef<()=>void>(()=>{});
  useEffect(()=>redrawRef.current(),
    [props.engines,props.series,props.timestamps,props.grid]);
  // Follows the shared camera; the matrix keeps arrow keys for tile navigation.
  useTimelineRepaint(()=>redrawRef.current());
  useSecondaryTimeline(canvasRef,()=>newestTime(current.current.timestamps),{
    ownsKey:event=>!event.shiftKey && ["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home"].includes(event.key),
  });

  const choose=menu&&props.engines[menu.index];
  const menuEntries:MenuEntry[]=[
     ...(choose?[{id:"focus",label:"Show type in four graphs",onSelect:()=>props.onFocusKind(choose.kind)}]:[]),
     {id:"inspect-flight-recorder",label:"Inspect this time in Flight Recorder",
       disabled:menu?.at===null||menu?.at===undefined||!props.onInspectTime,
       onSelect:()=>{if(menu?.at!==null&&menu?.at!==undefined)props.onInspectTime?.(menu.at);}},
     {type:"separator",id:"controls"},
    {id:"grid",label:"Show grid",checked:props.grid,onSelect:props.onGrid},
    ...timelineMenuEntries(()=>newestTime(props.timestamps)),
    ...(choose?[
      {type:"separator" as const,id:"copy"},
      {id:"copy-reading",label:"Copy engine reading",onSelect:()=>{
        const latest=props.series[engineNodeHistoryKey(props.id,choose)]?.at(-1);
        void navigator.clipboard?.writeText(displayKind(choose.kind)+" "+choose.index+": "+
          (isFiniteValue(latest)?latest.toFixed(1)+"%":"Unavailable"));
      }},
      {id:"export-node",label:"Export engine history as CSV",onSelect:()=>
        exportNodeHistory(props.id,props.engines,props.series,props.timestamps,choose)},
    ]:[]),
    {id:"export-all",label:"Export all engine histories as CSV",onSelect:()=>
      exportNodeHistory(props.id,props.engines,props.series,props.timestamps)},
  ];
  return <div className="gpu-matrix" aria-label="All GPU physical engines">
    <div className="gpu-matrix-caption">
      <span>{props.engines.length} physical engine nodes · {Math.ceil(Math.sqrt(Math.max(1,props.engines.length)))} × {Math.ceil(Math.sqrt(Math.max(1,props.engines.length)))} matrix</span>
      <span>Drag to pan · Ctrl+wheel to zoom · Arrow keys navigate</span>
    </div>
    <div className="gpu-matrix-frame">
      <ScrollView className="gpu-matrix-scroll" viewportClassName="gpu-matrix-viewport"
        viewportRef={viewportRef} viewportTabIndex={0} label="Scroll all GPU engines"
        contentSizeKey={height}>
        <div className="gpu-matrix-content" style={height?{height:Math.max(1,height)+"px"}:undefined}>
          <canvas ref={canvasRef} className="gpu-matrix-canvas timeline-surface" tabIndex={0} role="img"
            aria-label={props.engines.length+" individually measured GPU engine nodes, " +
              "square matrix. Use arrow keys to navigate and Enter to focus a type."}
            data-engines={props.engines.length}
            onContextMenu={event=>{
              event.preventDefault();
              const rect=event.currentTarget.getBoundingClientRect();
               const localX=event.clientX-rect.left;
               const localY=event.clientY-rect.top+(viewportRef.current?.scrollTop??0);
               const hit=layoutRef.current&&hitCpuTile(layoutRef.current,
                 localX,localY,props.engines.length);
               const trace=hit?tracesRef.current[hit.index]:undefined;
               const point=trace&&localX>=trace.x&&localX<=trace.x+trace.width&&
                 localY>=trace.y&&localY<=trace.y+trace.height
                   ?closestTimedPoint(trace.points,localX-trace.x):null;
               setMenu({x:event.clientX,y:event.clientY,index:hit?.index??-1,
                 at:point?.time??null});
            }}/>
        </div>
      </ScrollView>
      <div className="gpu-matrix-tooltip" ref={tooltipRef} hidden/>
    </div>
    <TimelineFoot note={props.timestamps.length+" measured samples · per-engine history is live-only"}/>
    <table className="gpu-matrix-accessible">
      <caption>Measured GPU engines</caption>
      <thead><tr><th>Engine</th><th>Utilization</th></tr></thead>
      <tbody>{props.engines.map(engine=>{
        const value=props.series[engineNodeHistoryKey(props.id,engine)]?.at(-1);
        return <tr key={engine.index+":"+engine.kind}>
          <th>{displayKind(engine.kind)} {engine.index}</th>
          <td>{isFiniteValue(value)?value.toFixed(1)+"%":"Unavailable"}</td>
        </tr>;
      })}</tbody>
    </table>
    {menu&&<ContextMenu label="Physical GPU engine" position={{x:menu.x,y:menu.y}}
      entries={menuEntries} onClose={()=>setMenu(null)}/>}
  </div>;
});
