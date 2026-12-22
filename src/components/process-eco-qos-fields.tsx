import {useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {AlertCircle,Leaf} from "lucide-react";
import {BusyLabel,Spinner} from "./ui/workbench";
import {nativeRuntime} from "../hooks/use-monitor";
import type {ProcessRow} from "../lib/processes";
import {DetailField} from "./process-detail-field";
import {Button} from "./ui/button";
import {CompactSelect} from "./compact-select";

export type EcoQosMode="automatic"|"eco"|"high";
export type EcoQosSnapshot={
  creationTicks:string;mode:EcoQosMode;controlMask:number;
  stateMask:number;source:string;
};
type Current={
  identity:string;
  status:"loading"|"ready"|"error";
  value?:EcoQosSnapshot;
  error?:string;
};
const MODE_DESCRIPTIONS:Record<EcoQosMode,string>={
  automatic:"Windows decides CPU quality-of-service using its own heuristics.",
  eco:"Explicitly asks Windows to favor power efficiency. May lower foreground performance.",
  high:"Explicitly disables process execution-speed throttling. Does not change process priority.",
};
const MODE_LABELS:Record<EcoQosMode,string>={
  automatic:"Windows-managed",
  eco:"EcoQoS (energy efficient)",
  high:"HighQoS (no execution-speed throttling)",
};
/**
 * User-initiated Windows ProcessPowerThrottling management. Unlike changing
 * Task's own polling cadence, this changes the selected external process.
 * There is no ambient query and a second explicit confirmation is required.
 */
export function ProcessEcoQosFields({row}:{row:ProcessRow}){
  const identity=row.pid+":"+(row.creationTicks??row.startedAt);
  const [current,setCurrent]=useState<Current|null>(null);
  const [choice,setChoice]=useState<EcoQosMode>("automatic");
  const [pending,setPending]=useState<EcoQosMode|null>(null);
  const [applying,setApplying]=useState(false);
  const epoch=useRef(0);
  useEffect(()=>{
    ++epoch.current;
    setCurrent(null);setPending(null);setApplying(false);
    return()=>{++epoch.current;};
  },[identity]);
  const state=current?.identity===identity?current:null;
  const allowed=nativeRuntime&&!!row.creationTicks&&row.pid>4;
  const refresh=()=>{
    if(!allowed||state?.status==="loading"||applying)return;
    const request=++epoch.current;
    setPending(null);
    setCurrent({identity,status:"loading"});
    void invoke<EcoQosSnapshot>("get_process_eco_qos",{
      pid:row.pid,creationTicks:row.creationTicks,
    }).then(result=>{
      if(request!==epoch.current)return;
      if(!result||result.creationTicks!==row.creationTicks)
        throw new Error("Windows returned a different process creation identity");
      setChoice(result.mode);
      setCurrent({identity,status:"ready",value:result});
    }).catch(error=>{
      if(request===epoch.current)
        setCurrent({identity,status:"error",error:String(error)});
    });
  };
  const change=()=>{
    const observed=state?.status==="ready"?state.value:null;
    if(!allowed||!observed||!pending||applying)return;
    const request=++epoch.current;
    setApplying(true);
    void invoke<EcoQosSnapshot>("set_process_eco_qos_exact",{
      pid:row.pid,creationTicks:row.creationTicks,
      expectedControlMask:observed.controlMask,expectedStateMask:observed.stateMask,
      nextMode:pending,
    }).then(result=>{
      if(request!==epoch.current)return;
      if(!result||result.creationTicks!==row.creationTicks||result.mode!==pending)
        throw new Error("Windows did not confirm the requested EcoQoS policy");
      setChoice(result.mode);
      setCurrent({identity,status:"ready",value:result});
      setPending(null);
    }).catch(error=>{
      if(request===epoch.current){
        setCurrent({identity,status:"error",error:String(error)});
        setPending(null);
      }
    }).finally(()=>{
      if(request===epoch.current)setApplying(false);
    });
  };
  return <section aria-label="Windows process EcoQoS" className="inspector-eco-qos">
    <div className="inspector-label section-spaced">
      <Leaf size={12} aria-hidden="true"/> Process execution QoS
    </div>
    {!state&&<>
      <Button variant="outline" size="sm" disabled={!allowed} onClick={refresh}
        aria-label="Inspect process EcoQoS">Inspect EcoQoS policy</Button>
      <p className="inspector-data-notice">
        Queries Windows only for this selected process. This is distinct from CPU priority and Task's own background sampling.
      </p>
    </>}
    {!row.creationTicks&&<p className="inspector-data-notice">
      Exact process identity unavailable; QoS mutation disabled.
    </p>}
    {state?.status==="loading"&&<BusyLabel reveal title="Reading Windows process power-throttling policy">Reading power-throttling policy</BusyLabel>}
    {state?.status==="error"&&<div className="inspector-diagnostics-error" role="alert">
      <AlertCircle size={12} aria-hidden="true"/>{state.error}
      <Button variant="ghost" size="sm" onClick={refresh}>Refresh policy</Button>
    </div>}
    {state?.status==="ready"&&state.value&&<>
      <DetailField label="Execution QoS">{MODE_LABELS[state.value.mode]}</DetailField>
      <p className="inspector-data-notice">
        Windows may also apply thread-level and foreground heuristics. This is the explicit process policy, not a complete Task Manager Efficiency Mode indicator.
      </p>
      {!pending&&<div className="inspector-eco-controls">
        <label className="inspector-data-notice" htmlFor="task-eco-qos-choice">Requested policy</label>
        <CompactSelect id="task-eco-qos-choice" ariaLabel="Requested process EcoQoS policy"
          value={choice} disabled={!allowed||applying} onChange={setChoice}
          options={(["automatic","eco","high"] as const).map(value=>({value,label:MODE_LABELS[value],description:MODE_DESCRIPTIONS[value]}))}/>
        <p className="inspector-data-notice">{MODE_DESCRIPTIONS[choice]}</p>
        <Button variant="outline" size="sm" disabled={!allowed||applying||
          choice===state.value.mode} onClick={()=>setPending(choice)}>
          Review power-policy change
        </Button>
        <Button variant="ghost" size="sm" disabled={applying} onClick={refresh}>Refresh</Button>
      </div>}
      {pending&&<div className="inspector-eco-confirm" role="group"
          aria-label="Confirm selected process EcoQoS change">
        <p>Apply <strong>{MODE_LABELS[pending]}</strong> to
          {" "}<strong>{row.name}</strong> (PID {row.pid})?
          {" "}{MODE_DESCRIPTIONS[pending]} This changes the actual Windows process until another policy change or process exit.</p>
        <div className="dialog-buttons">
          <Button size="sm" variant="outline" disabled={applying}
            onClick={()=>setPending(null)}>Cancel</Button>
          <Button size="sm" disabled={applying} aria-busy={applying} onClick={change}>
            {applying?<><Spinner/>Applying…</>:"Apply to selected process"}
          </Button>
        </div>
      </div>}
    </>}
  </section>;
}
