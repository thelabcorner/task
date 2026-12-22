import {useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {AlertCircle,Leaf} from "lucide-react";
import {BusyLabel,Spinner} from "./ui/workbench";
import {nativeRuntime} from "../hooks/use-monitor";
import type {ProcessRow} from "../lib/processes";
import {DetailField} from "./process-detail-field";
import {Button} from "./ui/button";

/**
 * Native composite action state. This is Task's explicit two-leg Windows
 * policy transition, not a claim of Task Manager's exact internal behavior.
 *
 * `efficiencyMode` is a four-way observation, never a boolean guess:
 * - "efficiency": priority Low and explicit EcoQoS are both observed
 * - "baseline": neither leg is observed
 * - "partial": exactly one leg is observed
 * - "unknown": Windows returned an unrecognized priority class
 */
export type EfficiencyModeSnapshot={
  creationTicks:string;
  priorityClass:string;
  priorityClassCode:number;
  taskManagerPriorityLabel:string;
  controlMask:number;
  ecoStateMask:number;
  ecoMode:"automatic"|"eco"|"high";
  efficiencyMode:"efficiency"|"baseline"|"partial"|"unknown";
  mutable:boolean;
  mutationBlockReason:string|null;
  source:string;
};
type CapturedPolicy={priorityClass:string;controlMask:number;ecoStateMask:number;};
type Current={
  identity:string;
  status:"loading"|"ready"|"error";
  value?:EfficiencyModeSnapshot;
  error?:string;
};
type Pending="efficiency"|"restore";
const QoS_LABELS:Record<EfficiencyModeSnapshot["ecoMode"],string>={
  automatic:"Windows-managed",
  eco:"EcoQoS (energy efficient)",
  high:"HighQoS (no execution-speed throttling)",
};
const COMPOSITE_LABELS:Record<EfficiencyModeSnapshot["efficiencyMode"],string>={
  efficiency:"Efficiency Mode (both legs observed)",
  baseline:"Baseline (neither leg observed)",
  partial:"Partial (one leg observed)",
  unknown:"Unknown priority class",
};
/** Preserve every unrelated power-policy bit; change only the requested leg. */
const efficiencyTarget=(snapshot:EfficiencyModeSnapshot):CapturedPolicy=>({
  priorityClass:"idle",
  controlMask:(snapshot.controlMask|1)>>>0,
  ecoStateMask:(snapshot.ecoStateMask|1)>>>0,
});
const canTransition=(snapshot:EfficiencyModeSnapshot)=>
  snapshot.mutable&&snapshot.priorityClass!=="realtime"&&snapshot.priorityClass!=="unavailable";
/**
 * Explicit user-initiated composite Efficiency Mode. There is no ambient read,
 * no continuous sampler, and no second process roster. One Review→Apply step
 * sends the exact observed triple and the exact target triple to native; native
 * owns identity, protection, staged writes and guarded rollback.
 */
export function ProcessEfficiencyModeFields({row}:{row:ProcessRow}){
  const identity=row.pid+":"+(row.creationTicks??row.startedAt);
  const [current,setCurrent]=useState<Current|null>(null);
  /**
   * The pre-composite triple captured immediately before Task applied the
   * action in this UI session. Windows does not expose the historical pre-
   * Efficiency priority/masks for a process that was already efficient, so no
   * restore is offered in that case.
   */
  const [captured,setCaptured]=useState<CapturedPolicy|null>(null);
  const [pending,setPending]=useState<Pending|null>(null);
  const [applying,setApplying]=useState(false);
  const epoch=useRef(0);
  useEffect(()=>{
    ++epoch.current;
    setCurrent(null);setCaptured(null);setPending(null);setApplying(false);
    return()=>{++epoch.current;};
  },[identity]);
  const state=current?.identity===identity?current:null;
  const allowed=nativeRuntime&&!!row.creationTicks&&row.pid>4;
  const refresh=()=>{
    if(!allowed||state?.status==="loading"||applying)return;
    const request=++epoch.current;
    setPending(null);
    setCurrent({identity,status:"loading"});
    void invoke<EfficiencyModeSnapshot>("get_process_efficiency_mode",{
      pid:row.pid,creationTicks:row.creationTicks,
    }).then(result=>{
      if(request!==epoch.current)return;
      if(!result||result.creationTicks!==row.creationTicks)
        throw new Error("Windows returned a different process creation identity");
      setCurrent({identity,status:"ready",value:result});
    }).catch(error=>{
      if(request===epoch.current)
        setCurrent({identity,status:"error",error:String(error)});
    });
  };
  const apply=()=>{
    const observed=state?.status==="ready"?state.value:null;
    if(!allowed||!observed||!pending||applying||!canTransition(observed))return;
    const target=pending==="efficiency"?efficiencyTarget(observed):captured;
    if(!target)return;
    const request=++epoch.current;
    setApplying(true);
    void invoke<EfficiencyModeSnapshot>("set_process_efficiency_mode_exact",{
      pid:row.pid,creationTicks:row.creationTicks,
      expectedPriorityClass:observed.priorityClass,
      expectedControlMask:observed.controlMask,
      expectedStateMask:observed.ecoStateMask,
      targetPriorityClass:target.priorityClass,
      targetControlMask:target.controlMask,
      targetStateMask:target.ecoStateMask,
    }).then(result=>{
      if(request!==epoch.current)return;
      if(!result||result.creationTicks!==row.creationTicks)
        throw new Error("Windows returned a different process creation identity");
      if(result.priorityClass!==target.priorityClass||
        result.controlMask!==target.controlMask||
        result.ecoStateMask!==target.ecoStateMask)
        throw new Error("Windows did not confirm the requested composite state");
      if(pending==="efficiency"){
        setCaptured({
          priorityClass:observed.priorityClass,
          controlMask:observed.controlMask,
          ecoStateMask:observed.ecoStateMask,
        });
      }else{
        setCaptured(null);
      }
      setCurrent({identity,status:"ready",value:result});
      setPending(null);
    }).catch(error=>{
      if(request===epoch.current){
        // A composite failure can be partially applied. Never keep showing the
        // pre-action snapshot as if it were still current.
        setCurrent({identity,status:"error",error:String(error)});
        setPending(null);
      }
    }).finally(()=>{
      if(request===epoch.current)setApplying(false);
    });
  };
  const value=state?.status==="ready"?state.value:null;
  const canEnable=!!value&&canTransition(value)&&value.efficiencyMode!=="efficiency";
  const canRestore=!!value&&!!captured&&value.efficiencyMode==="efficiency"&&canTransition(value);
  return <section aria-label="Windows process Efficiency Mode" className="inspector-efficiency-mode">
    <div className="inspector-label section-spaced">
      <Leaf size={12} aria-hidden="true"/> Efficiency Mode (composite)
    </div>
    {!state&&<>
      <Button variant="outline" size="sm" disabled={!allowed} onClick={refresh}
        aria-label="Inspect process Efficiency Mode">Inspect Efficiency Mode</Button>
      <p className="inspector-data-notice">
        Reads this selected process only when clicked. This is Task's explicit composite Windows policy action: Low priority plus EcoQoS, applied as two verified legs.
      </p>
    </>}
    {!row.creationTicks&&<p className="inspector-data-notice">
      Exact process identity unavailable; composite mutation disabled.
    </p>}
    {state?.status==="loading"&&<BusyLabel reveal title="Reading Windows priority and power-throttling policy">Reading Efficiency Mode policy</BusyLabel>}
    {state?.status==="error"&&<div className="inspector-diagnostics-error" role="alert">
      <AlertCircle size={12} aria-hidden="true"/>{state.error}
      <Button variant="ghost" size="sm" onClick={refresh}>Refresh Efficiency Mode</Button>
    </div>}
    {value&&<>
      <DetailField label="Priority" secondary={value.priorityClass}>
        {value.taskManagerPriorityLabel}
      </DetailField>
      <DetailField label="Composite state">{COMPOSITE_LABELS[value.efficiencyMode]}</DetailField>
      <DetailField label="Execution QoS">{QoS_LABELS[value.ecoMode]}</DetailField>
      <p className="inspector-data-notice">
        Priority label is derived from the Windows class code (0x40 → Low). This is Task's composite policy action, not proof of Task Manager's exact internal implementation. Windows applies the two legs separately; Task verifies each leg and conditionally restores only a leg it still owns. Readback verifies the stored Windows policy value, not effective execution: thread priorities, affinity or CPU Set restrictions, foreground heuristics and OS power management still affect how the process runs.
      </p>
      {!value.mutable&&<div className="inspector-diagnostics-error" role="alert">
        <AlertCircle size={12} aria-hidden="true"/>
        {value.mutationBlockReason??"Windows refuses this process as a mutation target."}
      </div>}
      {value.efficiencyMode==="partial"&&<p className="inspector-data-notice">
        Only one Efficiency Mode leg is currently observed. Task will preserve unrelated power-policy bits and set the target you review; it will not guess an unseen original state.
      </p>}
      {value.priorityClass==="realtime"&&<p className="inspector-data-notice">
        Realtime processes are read-only here. Task refuses both realtime transitions and restores.
      </p>}
      {value.efficiencyMode==="efficiency"&&!captured&&<p className="inspector-data-notice">
        This process is already in Efficiency Mode, but Windows does not expose its pre-Efficiency priority and power masks. Task will not invent a restore target; use the separate Priority and EcoQoS controls to change it explicitly.
      </p>}
      {captured&&value.efficiencyMode!=="efficiency"&&<p className="inspector-data-notice">
        The process changed after Task applied Efficiency Mode. A combined restore is not offered because it would overwrite that newer state; re-inspect and use the separate controls.
      </p>}
      {!pending&&<div className="inspector-efficiency-controls">
        {canEnable&&<Button variant="outline" size="sm" disabled={!allowed||applying}
          onClick={()=>setPending("efficiency")}>
          Review Efficiency Mode
        </Button>}
        {canRestore&&<Button variant="outline" size="sm" disabled={applying}
          onClick={()=>setPending("restore")}>
          Review Efficiency Mode restore
        </Button>}
        <Button variant="ghost" size="sm" disabled={applying} onClick={refresh}>Refresh</Button>
      </div>}
      {pending&&<div className="inspector-efficiency-confirm" role="group"
          aria-label="Confirm composite Efficiency Mode change">
        <p>
          {pending==="efficiency"
            ? <>Apply <strong>Low priority plus EcoQoS</strong> to <strong>{row.name}</strong> (PID {row.pid})?</>
            : <>Restore the priority and power masks captured immediately before Task enabled Efficiency Mode for <strong>{row.name}</strong> (PID {row.pid})?</>}
          {" "}Windows applies the two legs separately. If the second leg fails, Task attempts a guarded, readback-verified restore of only the first leg it still owns; this is not an atomic transaction.
        </p>
        <div className="dialog-buttons">
          <Button size="sm" variant="outline" disabled={applying}
            onClick={()=>setPending(null)}>Cancel</Button>
          <Button size="sm" disabled={applying} aria-busy={applying} onClick={apply}>
            {applying?<><Spinner/>Applying…</>:pending==="efficiency"?"Apply composite Efficiency Mode":"Restore captured policy"}
          </Button>
        </div>
      </div>}
    </>}
  </section>;
}
