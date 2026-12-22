import {memo,useCallback,useRef} from "react";
import type {KeyboardEvent} from "react";
import {useVirtualizer} from "@tanstack/react-virtual";
import type {RecorderEvent} from "../lib/flight-recorder-model";
import {ScrollView} from "./scroll-view";
import {cn} from "../lib/utils";

const HEIGHT=30;
function clock(at:number){
  return new Date(at).toLocaleTimeString(undefined,
    {hour:"2-digit",minute:"2-digit",second:"2-digit"});
}
/** The parent workbench does not rerender during signal list scrolling:
 * only the roughly visible 30px rows + eight overscan rows are mounted. */
export const RecordedSignalList=memo(function RecordedSignalList({
  events,selectedSequence,selectedSignalId,onSelect,emptyText,
}:{
  events:readonly RecorderEvent[];
  selectedSequence:number|null;
  selectedSignalId:string|null;
  onSelect:(event:RecorderEvent)=>void;
  emptyText:string;
}){
  const viewportRef=useRef<HTMLDivElement>(null);
  const getScrollElement=useCallback(()=>viewportRef.current,[]);
  const virtual=useVirtualizer({
    count:events.length,getScrollElement,estimateSize:()=>HEIGHT,
    getItemKey:index=>events[index].id,overscan:8,
  });
  const onKey=useCallback((event:KeyboardEvent<HTMLDivElement>)=>{
    if(!["ArrowDown","ArrowUp","Home","End"].includes(event.key)||!events.length)return;
    const active=document.activeElement as HTMLElement|null;
    const raw=Number(active?.dataset.signalIndex);
    const current=active?.dataset.signalIndex!==undefined&&Number.isSafeInteger(raw)?
      raw:-1;
    const next=event.key==="Home"?0:
      event.key==="End"?events.length-1:
      event.key==="ArrowUp"?Math.max(0,current<0?0:current-1):
      Math.min(events.length-1,current+1);
    event.preventDefault();event.stopPropagation();
    virtual.scrollToIndex(next,{align:"auto"});
    requestAnimationFrame(()=>{
      viewportRef.current?.querySelector<HTMLButtonElement>(
        '[data-signal-index="'+next+'"]')?.focus({preventScroll:true});
    });
  },[events,virtual]);
  return <ScrollView label="Recorder signals" className="fr-events-scroller"
    viewportClassName="fr-events-list" viewportTabIndex={0}
    viewportRef={viewportRef} contentSizeKey={virtual.getTotalSize()}
    viewportOnKeyDown={onKey}>
    {events.length?<div className="fr-events-content fr-signals-virtual"
      style={{height:virtual.getTotalSize()}}>
      {virtual.getVirtualItems().map(item=>{
        const signal=events[item.index];
        return <button type="button" key={item.key}
          data-signal-index={item.index}
          className={cn("fr-event",selectedSequence===signal.sequence&&"active",
            selectedSignalId===signal.id&&"signal-selected")}
          aria-current={selectedSequence===signal.sequence?"true":undefined}
          aria-label={signal.title+" at "+clock(signal.capturedAt)+". "+signal.description}
          title={signal.description}
          style={{transform:"translate3d(0,"+item.start+"px,0)"}}
          onClick={()=>onSelect(signal)}>
          <span className={"fr-event-ink fr-"+signal.kind}/>
          <span className="fr-event-copy">
            <strong>{signal.title}</strong>
            <small>{signal.description}</small>
          </span>
          <time>{clock(signal.capturedAt)}</time>
        </button>;
      })}
    </div>:<div className="fr-empty">{emptyText}</div>}
  </ScrollView>;
});
