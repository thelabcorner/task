import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { closestTimedPoint, timeWindowPoints, type TimedPoint } from "../lib/performance-timeline";
import { rate } from "../lib/processes";
import { dualRatePaths } from "../lib/dual-rate-paths";
import { useTimeline, viewEnd } from "../lib/telemetry-timeline";
import { ContextMenu, type MenuEntry } from "./context-menu";
import {
  TimelineFoot, newestTime, timelineMenuEntries, timelineWindow, useSecondaryTimeline, useTimelineRepaint, valueAsOf,
} from "./timeline-secondary";

type Props = {
  read: readonly number[];
  write: readonly number[];
  timestamps: readonly number[];
  grid: boolean;
  title?: string;
  primaryLabel?: string;
  secondaryLabel?: string;
  tone?: "disk" | "network";
  onInspectTime?: (at: number) => void;
};
const WIDTH=1000;
const HEIGHT=128;
/** SVG plot on the shared time camera. Paths are rewritten imperatively per
 * camera frame (drag, wheel, glide); React renders only on data or settle. */
export const DiskTransferChart=memo(function DiskTransferChart({
  read,write,timestamps,grid,onInspectTime,
  title="Disk transfer rate",primaryLabel="Read",secondaryLabel="Write",tone="disk",
}:Props){
  const view=useTimeline();
  const asOf=viewEnd(view);
  const svgRef=useRef<SVGSVGElement>(null);
  const readLine=useRef<SVGPathElement>(null),writeLine=useRef<SVGPathElement>(null);
  const readGap=useRef<SVGPathElement>(null),writeGap=useRef<SVGPathElement>(null);
  const ceiling=useRef<HTMLSpanElement>(null);
  const points=useRef<{read:TimedPoint[];write:TimedPoint[]}>({read:[],write:[]});
  const paint=useCallback(()=>{
    const win=timelineWindow();
    const readPoints=timeWindowPoints(read,timestamps,WIDTH,win.spanMs,false,win.endAt);
    const writePoints=timeWindowPoints(write,timestamps,WIDTH,win.spanMs,false,win.endAt);
    let maximum=1024;
    for(const p of readPoints)maximum=Math.max(maximum,p.value);
    for(const p of writePoints)maximum=Math.max(maximum,p.value);
    const max=maximum*1.05;
    points.current={read:readPoints,write:writePoints};
    const receive=dualRatePaths(readPoints,HEIGHT,max),transmit=dualRatePaths(writePoints,HEIGHT,max);
    readLine.current?.setAttribute("d",receive.observed);
    writeLine.current?.setAttribute("d",transmit.observed);
    readGap.current?.setAttribute("d",receive.unobserved);
    writeGap.current?.setAttribute("d",transmit.unobserved);
    if(ceiling.current)ceiling.current.textContent=rate(max);
  },[read,write,timestamps]);
  useLayoutEffect(paint,[paint,view.spanMs,view.endAt]);
  useTimelineRepaint(paint);
  const anchorAt=useCallback(()=>newestTime(timestamps),[timestamps]);
  useSecondaryTimeline(svgRef,anchorAt);
  const nowRead=valueAsOf(read,timestamps,asOf),nowWrite=valueAsOf(write,timestamps,asOf);
  const [menu,setMenu]=useState<{x:number;y:number;at:number|null}|null>(null);
  const pointAtX=(x:number)=>{
    const nearest=[closestTimedPoint(points.current.read,x),closestTimedPoint(points.current.write,x)]
      .filter((point):point is TimedPoint=>point!==null)
      .sort((a,b)=>Math.abs(a.x-x)-Math.abs(b.x-x))[0];
    return nearest?.time??null;
  };
  const latestAt=()=>Math.max(points.current.read.at(-1)?.time??0,points.current.write.at(-1)?.time??0)||null;
  const menuEntries:MenuEntry[]=[
    ...timelineMenuEntries(anchorAt),
    {type:"separator",id:"flight-recorder"},
    {id:"inspect-flight-recorder",label:"Inspect this time in Flight Recorder",
      disabled:menu?.at===null||menu?.at===undefined||!onInspectTime,
      onSelect:()=>{if(menu?.at!==null&&menu?.at!==undefined)onInspectTime?.(menu.at);}},
  ];
  return <section className="disk-transfer-section" data-tone={tone} aria-label={title}>
    <div className="disk-transfer-heading">
       <strong>{title}</strong>
      <div className="disk-transfer-legend">
         <span className="disk-transfer-read">{primaryLabel} <b>{nowRead===undefined||!Number.isFinite(nowRead)?"—":rate(nowRead)}</b></span>
         <span className="disk-transfer-write">{secondaryLabel} <b>{nowWrite===undefined||!Number.isFinite(nowWrite)?"—":rate(nowWrite)}</b></span>
      </div>
    </div>
    <div className="disk-transfer-plot timeline-surface">
       <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" ref={svgRef}
          role="img" tabIndex={0}
          aria-label={title+" · "+primaryLabel+" and "+secondaryLabel+" over measured time. Drag or use arrow keys to move through history."}
          onContextMenu={event=>{
            event.preventDefault();
            const rect=event.currentTarget.getBoundingClientRect();
            const x=Math.max(0,Math.min(WIDTH,(event.clientX-rect.left)/Math.max(1,rect.width)*WIDTH));
            setMenu({x:event.clientX,y:event.clientY,at:pointAtX(x)});
          }}
          onKeyDown={event=>{
            if(event.key!=="ContextMenu"&&!(event.shiftKey&&event.key==="F10"))return;
            event.preventDefault();
            const rect=event.currentTarget.getBoundingClientRect();
            setMenu({x:rect.left+12,y:rect.top+12,at:latestAt()});
          }}>
        {grid&&<>
          {Array.from({length:4},(_,i)=><line key={"h"+i} x1="0" x2={WIDTH}
            y1={(i+1)*HEIGHT/5} y2={(i+1)*HEIGHT/5} className="disk-transfer-grid"/>)}
          {Array.from({length:9},(_,i)=><line key={"v"+i} x1={(i+1)*WIDTH/10}
            x2={(i+1)*WIDTH/10} y1="0" y2={HEIGHT} className="disk-transfer-grid"/>)}
        </>}
        <path ref={readLine} className="disk-transfer-read-line"/>
        <path ref={writeLine} className="disk-transfer-write-line"/>
        <path ref={readGap} className="disk-transfer-unobserved disk-transfer-read-line" aria-hidden="true"/>
        <path ref={writeGap} className="disk-transfer-unobserved disk-transfer-write-line" aria-hidden="true"/>
      </svg>
       <span className="disk-transfer-ceiling" ref={ceiling}/>
     </div>
     <TimelineFoot className="disk-transfer-foot"/>
     {menu&&<ContextMenu label="Transfer history" position={{x:menu.x,y:menu.y}}
       entries={menuEntries} onClose={()=>setMenu(null)}/>}
   </section>;
});
