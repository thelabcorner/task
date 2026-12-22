import {useMemo} from "react";
import {focusRecorderProcess,observedProcessTrail,useRecorderProcessFocus}
  from "../lib/flight-recorder-process-focus";
import type {RecorderFrame} from "../lib/flight-recorder-model";
import type {RecorderProcessFocus} from "../lib/flight-recorder-process-focus";
import {percent,rate} from "../lib/processes";
import {cn} from "../lib/utils";
function timeLabel(at:number){return new Date(at).toLocaleTimeString();}
export function FlightRecorderTrajectory({frames,selectedSequence,onSelect,focus,onClearFocus}:{
  frames:readonly RecorderFrame[];selectedSequence:number|null;
  onSelect:(sequence:number)=>void;
  focus?:RecorderProcessFocus|null;
  onClearFocus?:()=>void;
}){
  const storedFocus=useRecorderProcessFocus();
  const focused=focus??storedFocus;
  const trail=useMemo(()=>focused?observedProcessTrail(frames,focused):[],[frames,focused]);
  const recorded=trail.filter(item=>item.process!==null);
  const peak=recorded.length?Math.max(...recorded.map(item=>item.process!.cpu)):null;
  return <section className="fr-process-focus" aria-label="Historical process trajectory">
    <div className="fr-section-heading"><strong>Process trajectory</strong>
      {focused&&<button type="button" onClick={()=>onClearFocus?onClearFocus():focusRecorderProcess(null)}>Clear focus</button>}</div>
    {focused?<><div className="fr-focus-summary">
      <div><span>Process identity</span><strong title={focused.name}>{focused.name}</strong>
        <small>PID {focused.pid} · {focused.creationTicks?"Exact creation token":"Recorded start time"}</small></div>
      <div><span>Top-eight appearances</span><strong>{recorded.length} / {frames.length}</strong></div>
      <div><span>Peak observed CPU</span><strong>{peak===null?"—":percent(peak)}</strong></div>
    </div>
    <div className="fr-process-appearances" aria-label="Recorded top-eight appearances">
      {recorded.slice(-16).reverse().map(({at,process})=>{
        const frame=frames.find(f=>f.capturedAt===at);
        return <button key={at} type="button"
          className={cn(frame?.sequence===selectedSequence&&"active")}
          onClick={()=>frame&&onSelect(frame.sequence)}>
          <span>{timeLabel(at)}</span><strong>{percent(process!.cpu)}</strong>
          <small>{rate(process!.ioBytesPerSec)}</small>
        </button>;
      })}
      {!recorded.length&&<div className="fr-empty">This exact process identity does not appear in retained top-eight CPU or I/O leaders.</div>}
    </div>
    <p className="fr-focus-caveat">Only top-eight CPU/memory/I/O leaders are stored per frame.
      Missing appearances do not imply zero load or process exit.</p>
    </>:<p className="fr-empty">Choose Trace beside a historical CPU, memory or I/O leader to inspect appearances across the current recording window.</p>}
  </section>;
}
