import {memo,useEffect,useMemo,useRef,useState} from "react";
import type {PointerEvent,KeyboardEvent} from "react";
import {Bookmark,PanelBottom,PanelBottomClose} from "lucide-react";
import type {RecorderFrame,RecorderEvent} from "../lib/flight-recorder-model";
import {recorderTimelineAt} from "../lib/flight-recorder-navigation";
import {nearestRecorderFrame,recordedValue,recorderSourcePoint,recorderTrackDomain,recorderTrackStats,type RecorderPlotTrack,type RecorderPlotModel} from "../lib/flight-recorder-plot";
import {composeRecorderTracks,type RecorderChannelMode} from "../lib/recorder-hardware-channels";
import {closestRecordedHardware,type RecordedHardwareIndex} from "../lib/recorded-hardware-history";
import {bytes,percent,rate} from "../lib/processes";
import {isTaskSuspended} from "../lib/window-activity";

const INKS=["--chart-cpu","--chart-memory","--recorder-process-io",
  "--perf-disk","--perf-network","--perf-gpu"] as const;
const FALLBACK=["#59bcd8","#9597f1","#bd9c70","#56b0a4","#ce88ab","#a287ce"];

function inkIndex(track:RecorderPlotTrack){
  if(track.metric!=="hardware")return ["cpu","memory","io","disk","network","gpu"].indexOf(track.metric);
  const sensor=track.hardwareSeries;
  const identity=(sensor?.parent??"")+" "+(sensor?.source??"");
  if(/gpu|nvml|nvidia|radeon/i.test(identity))return 5;
  if(/cpu|processor|amdcpu|intelcpu/i.test(identity))return 0;
  if(/disk|drive|storage|nvme/i.test(identity))return 3;
  if(/memory|ram/i.test(identity))return 1;
  let hash=0;
  for(const char of track.key??track.label)hash=(Math.imul(hash,31)+char.charCodeAt(0))>>>0;
  return hash%INKS.length;
}
function trackInk(track:RecorderPlotTrack){
  const i=inkIndex(track);
  return "var("+INKS[i]+","+FALLBACK[i]+")";
}
function formatted(value:number,kind:string){
  if(!Number.isFinite(value))return "—";
  return kind==="io"||kind==="network"?rate(value):percent(value);
}
const clockFormat=new Intl.DateTimeFormat(undefined,{hour:"2-digit",minute:"2-digit",second:"2-digit"});
const axisNumber=new Intl.NumberFormat(undefined,{maximumFractionDigits:4});
const readingNumber=new Intl.NumberFormat(undefined,{maximumFractionDigits:2});
function clock(at:number){return Number.isFinite(at)?clockFormat.format(at):"—";}
function trackValue(track:RecorderPlotTrack,value:number,axis=false){
  if(!Number.isFinite(value))return "—";
  if(track.unit==="B/s")return rate(value);
  if(track.unit==="%"||track.unit==="% active")return (axis?Number(value.toFixed(2)).toString():value.toFixed(1))+"%";
  return (axis?axisNumber:readingNumber).format(value)+(track.unit?" "+track.unit:"");
}
function reading(track:RecorderPlotTrack,frame:RecorderFrame|null,plot:RecorderPlotModel){
  if(!frame)return null;
  if(track.metric==="hardware"){
    const point=track.hardwareSeries&&closestRecordedHardware(track.hardwareSeries,frame,3500,plot.mono);
    if(!point||point.value===null||!Number.isFinite(point.value))return null;
    return {value:point.value,at:point.at,time:plot.mono?point.monoAtMs??NaN:point.at,source:track.hardwareSeries?.source??""};
  }
  const device=recorderSourcePoint(frame,track.metric);
  const value=recordedValue(frame,track.metric);
  if(!Number.isFinite(value)||value<0)return null;
  return {value,at:device?.at??frame.capturedAt,
    time:device?(plot.mono?device.monoAtMs??NaN:device.at):recorderTimelineAt(frame,plot.mono),
    source:device?device.name+" · "+device.source+(/WDDM/i.test(device.source)?" (engine proxy)":""):""};
}
const valueFraction=(track:RecorderPlotTrack,value:number)=>
  Math.max(0,Math.min(1,(value-(track.min??0))/Math.max(1e-12,track.max-(track.min??0))));
const observedFraction=(time:number,plot:RecorderPlotModel)=>
  Number.isFinite(time)&&time>=plot.start&&time<=plot.end?(time-plot.start)/Math.max(1,plot.end-plot.start):null;

/** Configurable plots, one Canvas backing store, and compositor-only hover cursors.
 * Pointer motion is imperative and RAF-coalesced. React selection updates
 * only for a different *actual frame* while dragging, never for hover. */
export const RecorderTimeline = memo(function RecorderTimeline({frames,selected,events,
  onPick,showProcesses,onToggleProcesses,onPinReference,hasReference,
  mode,hardwareIndex,hardwareKeys,onMode,onChannels,systemPlot}:{
  frames:readonly RecorderFrame[];selected:RecorderFrame|null;
  events:readonly RecorderEvent[];onPick:(sequence:number)=>void;
  showProcesses:boolean;onToggleProcesses:()=>void;
  onPinReference:()=>void;hasReference:boolean;
  mode:RecorderChannelMode;hardwareIndex?:RecordedHardwareIndex;hardwareKeys:readonly string[];
  onMode:(mode:RecorderChannelMode)=>void;onChannels:()=>void;
  systemPlot:RecorderPlotModel;
}){
  const canvasRef=useRef<HTMLCanvasElement>(null);
  const widthRef=useRef(1);
  const heightRef=useRef(1);
  const traceRef=useRef<HTMLDivElement>(null);
  const hoverRef=useRef<HTMLDivElement>(null);
  const hoverTimeRef=useRef<HTMLTimeElement>(null);
  const hoverTipRef=useRef<HTMLDivElement>(null);
  const hoverValueRef=useRef<HTMLSpanElement>(null);
  const hoverLabelRef=useRef<HTMLSpanElement>(null);
  const hoverSourceRef=useRef<HTMLSpanElement>(null);
  const hoverDotRef=useRef<HTMLDivElement>(null);
  const hoverLane=useRef(0);
  const selectedRef=useRef<HTMLDivElement>(null);
  const [detailScale,setDetailScale]=useState(false);
  const model=useMemo(()=>{
    const plot=composeRecorderTracks(systemPlot,hardwareIndex,mode,hardwareKeys);
    if(!detailScale)return plot;
    return {...plot,tracks:plot.tracks.map(track=>{
      if(track.unit!=="%"&&track.unit!=="% active")return track;
      const stats=recorderTrackStats(track.points);
      const [min,max]=recorderTrackDomain(stats.min,stats.max,track.unit,true);
      return {...track,min,max};
    })};
  },[systemPlot,hardwareIndex,mode,hardwareKeys,detailScale]);
  const stats=useMemo(()=>model.tracks.map(track=>recorderTrackStats(track.points)),[model]);
  const selectedReadings=useMemo(()=>model.tracks.map(track=>reading(track,selected,model)),[model,selected]);
  const modelRef=useRef(model);
  const propsRef=useRef({frames,selected,onPick,model});
  const eventsRef=useRef(events);
  propsRef.current={frames,selected,onPick,model};
  eventsRef.current=events;
  modelRef.current=model;
  const pending=useRef<number|null>(null);
  const hovered=useRef(false);
  const lastPicked=useRef<number|null>(null);
  const paintFrame=useRef(0);
  const cursorFrame=useRef(0);
  const seekFrame=useRef(0);
  const drawRef=useRef<()=>void>(()=>{});

  const showCursor=(target:HTMLDivElement|null,position:number|null)=>{
    if(!target)return;
    if(position===null||!Number.isFinite(position)){
      target.style.visibility="hidden";
      return;
    }
    target.style.visibility="visible";
    target.style.transform="translate3d("+Math.round(Math.max(0,Math.min(1,position))*
      widthRef.current)+"px,0,0)";
  };
  useEffect(()=>{
    const {selected:sample,frames:history}=propsRef.current;
    const {mono,start,end}=modelRef.current;
    const at=sample?recorderTimelineAt(sample,mono):NaN;
    showCursor(selectedRef.current,history.length&&Number.isFinite(at)&&
      at>=start&&at<=end?(at-start)/Math.max(1,end-start):null);
  },[selected,model]);
  useEffect(()=>{
    const canvas=canvasRef.current;
    const box=traceRef.current;
    if(!canvas||!box)return;
    const ctx=canvas.getContext("2d",{alpha:false});
    if(!ctx)return;
    let width=0,height=0;
    let background="#191b1e",grid="#363a40",muted="#92969d";
    let colors=[...FALLBACK];
    const measureColors=()=>{
      const probe=document.createElement("span");
      probe.style.cssText="position:absolute;visibility:hidden;pointer-events:none";
      box.appendChild(probe);
      const read=(variable:string,otherwise:string)=>{
        probe.style.color="var("+variable+","+otherwise+")";
        return getComputedStyle(probe).color||otherwise;
      };
      background=read("--card",background);
      grid=read("--task-grid",read("--border",grid));
      muted=read("--muted-foreground",muted);
      colors=INKS.map((ink,index)=>read(ink,FALLBACK[index]));
      probe.remove();
    };
    const draw=()=>{
      if(!width||!height||isTaskSuspended())return;
      const plot=modelRef.current;
      const lane=height/Math.max(1,plot.tracks.length);
      ctx.fillStyle=background;
      ctx.fillRect(0,0,width,height);
      // One continuous Task instrument, with process-grid dividers.
      ctx.save();
      ctx.lineWidth=1;
      ctx.strokeStyle=grid;
      ctx.globalAlpha=.55;
      ctx.beginPath();
      for(let i=1;i<plot.tracks.length;i++){
        const y=Math.round(i*lane)+.5;
        ctx.moveTo(0,y);ctx.lineTo(width,y);
      }
      ctx.stroke();
      ctx.globalAlpha=.48;
      ctx.setLineDash([2,5]);
      ctx.beginPath();
      for(let i=0;i<plot.tracks.length;i++){
        const y=Math.round((i+.5)*lane)+.5;
        ctx.moveTo(0,y);ctx.lineTo(width,y);
      }
      for(let xIndex=1;xIndex<=4;xIndex++){
        const x=Math.round(xIndex*width/5)+.5;
        ctx.moveTo(x,0);ctx.lineTo(x,height);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      // Event ink is faint, entirely behind the plotted measurements.
      const bySequence=new Map(propsRef.current.frames.map(f=>[f.sequence,f]));
      const domain=Math.max(1,plot.end-plot.start);
      ctx.strokeStyle=muted;ctx.globalAlpha=.22;
      ctx.beginPath();
      for(const event of eventsRef.current){
        const frame=bySequence.get(event.sequence);
        if(!frame)continue;
        const x=(recorderTimelineAt(frame,plot.mono)-plot.start)/domain*width;
        if(!Number.isFinite(x))continue;
        ctx.moveTo(x,0);ctx.lineTo(x,height);
      }
      ctx.stroke();
      ctx.restore();
      // No path smoothing: only measured values are joined; gaps stay empty.
      plot.tracks.forEach((track,index)=>{
        const top=index*lane;
        const padding=Math.min(9,lane*.16);
        const available=Math.max(1,lane-2*padding);
        const color=colors[inkIndex(track)];
        ctx.strokeStyle=color;ctx.fillStyle=color;
        ctx.lineWidth=1.6;
        ctx.lineCap="round";ctx.lineJoin="round";
        const bottom=top+lane-padding;
        const y=(value:number)=>bottom-valueFraction(track,value)*available;
        ctx.save();
        ctx.beginPath();ctx.rect(0,top,width,lane);ctx.clip();
        const points=track.points;
        for(let start=0;start<points.length;){
          let end=start+1;
          while(end<points.length&&!points[end].startsSegment)end++;
          const first=points[start],last=points[end-1];
          if(end-start===1){
            ctx.globalAlpha=1;ctx.beginPath();ctx.arc(first.x*width,y(first.value),1.6,0,Math.PI*2);ctx.fill();
          }else{
            ctx.globalAlpha=.11;ctx.beginPath();ctx.moveTo(first.x*width,bottom);
            for(let i=start;i<end;i++)ctx.lineTo(points[i].x*width,y(points[i].value));
            ctx.lineTo(last.x*width,bottom);ctx.closePath();ctx.fill();
            ctx.globalAlpha=1;ctx.beginPath();ctx.moveTo(first.x*width,y(first.value));
            for(let i=start+1;i<end;i++)ctx.lineTo(points[i].x*width,y(points[i].value));
            ctx.stroke();
          }
          start=end;
        }
        if(!points.length){
          ctx.globalAlpha=.85;ctx.fillStyle=muted;ctx.font="10px "+getComputedStyle(canvas).fontFamily;
          ctx.textBaseline="middle";ctx.fillText("No recorded observations",10,top+lane/2);
        }
        ctx.restore();
      });
    };
    const measure=()=>{
      const rect=box.getBoundingClientRect();
      const w=Math.round(rect.width),h=Math.round(rect.height);
      if(w<1||h<1)return;
      width=w;height=h;widthRef.current=w;heightRef.current=h;
      const ratio=Math.min(2,window.devicePixelRatio||1);
      const pixelW=Math.round(w*ratio),pixelH=Math.round(h*ratio);
      if(canvas.width!==pixelW||canvas.height!==pixelH){
        canvas.width=pixelW;canvas.height=pixelH;
      }
      ctx.setTransform(ratio,0,0,ratio,0,0);
      measureColors();draw();
      const sample=propsRef.current.selected;
      const plot=modelRef.current;
      const at=sample?recorderTimelineAt(sample,plot.mono):NaN;
      showCursor(selectedRef.current,Number.isFinite(at)&&at>=plot.start&&at<=plot.end?
        (at-plot.start)/Math.max(1,plot.end-plot.start):null);
    };
    drawRef.current=()=>{
      cancelAnimationFrame(paintFrame.current);
      paintFrame.current=requestAnimationFrame(draw);
    };
    const resize=new ResizeObserver(measure);
    resize.observe(box);
    const observer=new MutationObserver(()=>{measureColors();drawRef.current();});
    // Custom themes can change inherited inline CSS variables without
    // toggling dark/light mode; repaint once per RAF after either change.
    observer.observe(document.documentElement,{attributes:true,
      attributeFilter:["data-theme","data-theme-id","style"]});
    const resume=()=>{
      if(!isTaskSuspended())measure();
    };
    document.addEventListener("visibilitychange",resume);
    measure();
    return ()=>{
      resize.disconnect();observer.disconnect();
      document.removeEventListener("visibilitychange",resume);
      cancelAnimationFrame(paintFrame.current);
      drawRef.current=()=>{};
    };
  },[]); // Stable canvas setup, plot data received through modelRef.
  useEffect(()=>{drawRef.current();},[model,events]);

  const locate=(event:PointerEvent<HTMLCanvasElement>)=>
    Math.max(0,Math.min(1,event.nativeEvent.offsetX/Math.max(1,widthRef.current)));
  const flushHover=()=>{
    cursorFrame.current=0;
    const fraction=pending.current;
    if(fraction===null||!hovered.current)return;
    const {model:plot,frames:history}=propsRef.current;
    const frame=nearestRecorderFrame(history,plot.mono,plot.start,plot.end,fraction,plot.ordered);
    if(frame){
      const snapped=(recorderTimelineAt(frame,plot.mono)-plot.start)/
        Math.max(1,plot.end-plot.start);
      showCursor(hoverRef.current,snapped);
      if(hoverTimeRef.current)hoverTimeRef.current.textContent="Frame "+clock(frame.capturedAt);
      const row=Math.max(0,Math.min(plot.tracks.length-1,hoverLane.current));
      const track=plot.tracks[row],tip=hoverTipRef.current,dot=hoverDotRef.current;
      if(!track||!tip){if(tip)tip.style.visibility="hidden";if(dot)dot.style.visibility="hidden";return;}
      const observation=reading(track,frame,plot);
      if(hoverLabelRef.current)hoverLabelRef.current.textContent=track.label;
      if(hoverValueRef.current)hoverValueRef.current.textContent=observation?trackValue(track,observation.value):"Unavailable";
      if(hoverSourceRef.current)hoverSourceRef.current.textContent=observation?
        (observation.source?observation.source+" · ":"")+"Observed "+clock(observation.at):"No measurement at this frame";
      tip.style.visibility="visible";
      tip.style.setProperty("--fr-hover-ink",trackInk(track));
      const width=widthRef.current,height=heightRef.current;
      const x=snapped*width,lane=height/Math.max(1,plot.tracks.length);
      const tipWidth=tip.offsetWidth,tipHeight=tip.offsetHeight;
      tip.style.left=Math.max(0,Math.min(width-tipWidth,x+12+tipWidth>width?x-12-tipWidth:x+12))+"px";
      tip.style.top=Math.max(0,Math.min(height-tipHeight,(row+.5)*lane-tipHeight/2))+"px";
      if(dot){
        const at=observation?observedFraction(observation.time,plot):null;
        dot.style.visibility=at===null?"hidden":"visible";
        if(at!==null&&observation){
          const padding=Math.min(9,lane*.16);
          dot.style.color=trackInk(track);
          dot.style.transform="translate3d("+at*width+"px,"+(row*lane+lane-padding-valueFraction(track,observation.value)*(lane-2*padding))+"px,0)";
        }
      }
    }else{
      showCursor(hoverRef.current,null);
      if(hoverTipRef.current)hoverTipRef.current.style.visibility="hidden";
      if(hoverDotRef.current)hoverDotRef.current.style.visibility="hidden";
    }
  };
  const seek=()=>{
    seekFrame.current=0;
    const fraction=pending.current;
    if(fraction===null)return;
    const {model:plot,frames:history,selected:sample,onPick:pick}=propsRef.current;
    const frame=nearestRecorderFrame(history,plot.mono,plot.start,plot.end,fraction,plot.ordered);
    if(frame&&frame.sequence!==lastPicked.current&&frame.sequence!==sample?.sequence){
      lastPicked.current=frame.sequence;pick(frame.sequence);
    }
  };
  const onMove=(event:PointerEvent<HTMLCanvasElement>)=>{
    pending.current=locate(event);
    hoverLane.current=Math.floor(event.nativeEvent.offsetY/Math.max(1,heightRef.current)*modelRef.current.tracks.length);
    if(!hovered.current){hovered.current=true;}
    if(!cursorFrame.current)cursorFrame.current=requestAnimationFrame(flushHover);
    if(event.currentTarget.hasPointerCapture(event.pointerId)&&!seekFrame.current){
      seekFrame.current=requestAnimationFrame(seek);
    }
  };
  const onDown=(event:PointerEvent<HTMLCanvasElement>)=>{
    if(event.button!==0)return;
    event.preventDefault();
    event.currentTarget.focus({preventScroll:true});
    hovered.current=true;
    hoverLane.current=Math.floor(event.nativeEvent.offsetY/Math.max(1,heightRef.current)*modelRef.current.tracks.length);
    event.currentTarget.setPointerCapture(event.pointerId);
    pending.current=locate(event);
    lastPicked.current=null;
    seek();
    if(!cursorFrame.current)cursorFrame.current=requestAnimationFrame(flushHover);
  };
  const onUp=(event:PointerEvent<HTMLCanvasElement>)=>{
    if(event.currentTarget.hasPointerCapture(event.pointerId)){
      pending.current=locate(event);seek();
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };
  const onLeave=()=>{
    if(hoverRef.current)hoverRef.current.style.visibility="hidden";
    if(hoverTipRef.current)hoverTipRef.current.style.visibility="hidden";
    if(hoverDotRef.current)hoverDotRef.current.style.visibility="hidden";
    hovered.current=false;
  };
  useEffect(()=>()=>{cancelAnimationFrame(cursorFrame.current);
    cancelAnimationFrame(seekFrame.current);},[]);
  const onKey=(event:KeyboardEvent<HTMLCanvasElement>)=>{
    const history=propsRef.current.frames;
    if(!history.length)return;
    const index=Math.max(0,history.findIndex(f=>f.sequence===propsRef.current.selected?.sequence));
    const step=event.shiftKey?10:1;
    const next=event.key==="ArrowLeft"?Math.max(0,index-step):
      event.key==="ArrowRight"?Math.min(history.length-1,index+step):
      event.key==="PageUp"?Math.max(0,index-30):
      event.key==="PageDown"?Math.min(history.length-1,index+30):
      event.key==="Home"?0:event.key==="End"?history.length-1:-1;
    if(next<0)return;
    event.preventDefault();event.stopPropagation();
    propsRef.current.onPick(history[next].sequence);
  };
  // A stationary pointer must not leave a stale measurement over a new window.
  useEffect(()=>{
    if(hovered.current&&!cursorFrame.current)cursorFrame.current=requestAnimationFrame(flushHover);
  },[model,frames]);
  const ticks=useMemo(()=>Array.from({length:6},(_,i)=>{
    if(!frames.length)return "—";
    const frame=nearestRecorderFrame(frames,model.mono,model.start,model.end,i/5,model.ordered);
    return frame?clock(frame.capturedAt):"—";
  }),[frames,model]);
  const recorded=(metric:"cpu"|"memory"|"io")=>selected?
    formatted(recordedValue(selected,metric),metric):"—";
  return <section className="fr-timeline fr-timeline-canvas"
    aria-label="Interactive historical recording timeline">
    <header className="fr-timeline-header">
      <div className="fr-timeline-heading"><strong>Recording timeline</strong>
        <span>{model.tracks.length===6?"6 synchronized channels":model.tracks.length+" synchronized channels"}</span></div>
      <div className="fr-header-measurements" aria-label="Selected historical measurements">
        <span><small>CPU</small><strong>{recorded("cpu")}</strong></span>
        <span><small>Memory</small><strong>{selected?bytes(selected.usedMemory):"—"}</strong></span>
        <span><small>Process I/O</small><strong>{recorded("io")}</strong></span>
      </div>
      <div className="fr-chart-actions">
        <button type="button" className="fr-header-action" disabled={!selected}
          onClick={onPinReference} title="Pin current recording sample for comparison">
          <Bookmark size={13}/> <span>{hasReference?"Replace reference":"Pin"}</span></button>
        <button type="button" className="fr-header-action" aria-pressed={showProcesses}
          onClick={onToggleProcesses} title={showProcesses?"Hide recorded processes":"Show recorded processes"}>
          {showProcesses?<PanelBottomClose size={14}/>:<PanelBottom size={14}/>} Processes
        </button>
      </div>
    </header>
    <div className="fr-channel-toolbar">
      <div className="fr-window-buttons" role="group" aria-label="Timeline channels">
        {(["system","hardware","combined"] as const).map(value=><button type="button" key={value}
          aria-pressed={mode===value} onClick={()=>onMode(value)}>
          {value==="system"?"System":value==="hardware"?"Hardware":"Combined"}</button>)}
      </div>
      <div className="fr-channel-controls">
        <button type="button" className="fr-header-action" aria-pressed={detailScale} onClick={()=>setDetailScale(value=>!value)}
          title="Expand percentage variation using a labeled local scale (minimum 10 percentage points)">Detail scale</button>
        <button type="button" className="fr-header-action" onClick={onChannels}>Channels{hardwareIndex?" · "+hardwareKeys.length:""}</button>
      </div>
    </div>
    <div className="fr-trace-area" style={{minHeight:Math.max(258,model.tracks.length*43)}}>
      <div className="fr-track-legend" style={{gridTemplateRows:"repeat("+Math.max(1,model.tracks.length)+",minmax(0,1fr))"}}>
        {model.tracks.map((track,index)=>{
          const observation=selectedReadings[index],summary=stats[index];
          const scale=trackValue(track,track.min??0,true)+" – "+trackValue(track,track.max,true);
          return <div key={track.key??track.metric} className="fr-track-label"
            title={[track.label,track.detail,"Scale "+scale,summary.count?
              "Observed min "+trackValue(track,summary.min)+" · peak "+trackValue(track,summary.max)+" · sample mean "+trackValue(track,summary.mean)+" · "+summary.count+" observations":
              "No observations in this window",observation?"Selected observation "+clock(observation.at):""].filter(Boolean).join("\n")}>
          <span className={"fr-swatch fr-"+track.metric} style={{background:trackInk(track)}}/>
          <div className="fr-lane-primary"><strong>{track.label}</strong><b>{observation?trackValue(track,observation.value):"—"}</b></div>
          <div className="fr-lane-secondary"><small title={"Scale "+scale}>{scale}</small><small title="Window peak">{summary.count?"↑ "+trackValue(track,summary.max):"No data"}</small></div>
        </div>})}
      </div>
      <div className="fr-canvas-surface" ref={traceRef}>
        <canvas ref={canvasRef} tabIndex={0} role="slider"
          aria-label="Select recorded frame on synchronized graphs"
          aria-valuemin={1} aria-valuemax={Math.max(1,frames.length)}
          aria-valuenow={Math.max(1,frames.findIndex(f=>f.sequence===selected?.sequence)+1)}
           aria-valuetext={selected?clock(selected.capturedAt)+", "+model.tracks.map((track,index)=>
             track.label+" "+(selectedReadings[index]?trackValue(track,selectedReadings[index]!.value):"unavailable")).join(", "):"No recorded frames"}
          onPointerDown={onDown} onPointerMove={onMove}
          onPointerUp={onUp} onPointerCancel={onLeave}
          onPointerLeave={onLeave} onKeyDown={onKey}/>
        {!model.tracks.length&&<div className="fr-channel-empty">No hardware channels in this window. Open Channels to choose recorded sensors.</div>}
        <div className="fr-chart-cursor fr-chart-selected" ref={selectedRef}/>
        <div className="fr-selected-observations" aria-hidden="true" style={{gridTemplateRows:"repeat("+Math.max(1,model.tracks.length)+",minmax(0,1fr))"}}>
          {model.tracks.map((track,index)=>{
            const point=selectedReadings[index],x=point?observedFraction(point.time,model):null;
            return <div key={track.key??track.metric}><div className="fr-observation-range">
              {point&&x!==null&&<i style={{left:x*100+"%",top:(1-valueFraction(track,point.value))*100+"%",color:trackInk(track)}}/>}
            </div></div>;
          })}
        </div>
        <div className="fr-chart-cursor fr-chart-hover" ref={hoverRef}/>
        <div className="fr-hover-dot" ref={hoverDotRef} aria-hidden="true"><i/></div>
        <div className="fr-lane-tooltip" ref={hoverTipRef} aria-hidden="true">
          <div><i/><span ref={hoverLabelRef}/><strong ref={hoverValueRef}/></div>
          <time ref={hoverTimeRef}/>
          <small ref={hoverSourceRef}/>
        </div>
      </div>
    </div>
    <div className="fr-axis" aria-hidden="true">
      <div className="fr-axis-lane-label">Scale · peak ↑</div>
      <div className="fr-axis-ticks">{ticks.map((tick,index)=><span key={index} style={{left:index*20+"%"}}>{tick}</span>)}</div>
    </div>
  </section>;
});
