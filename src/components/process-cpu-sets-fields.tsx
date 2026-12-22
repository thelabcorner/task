import {useEffect,useMemo,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {Cpu,AlertCircle} from "lucide-react";
import {BusyLabel,Spinner} from "./ui/workbench";
import type {ProcessRow} from "../lib/processes";
import {nativeRuntime} from "../hooks/use-monitor";
import {
  canonicalCpuSetIds,cpuSetSelectionEquals,describeCpuSetFlags,describeCpuSetSelection,
  groupCpuSets,isCpuSetSelectable,toggleCpuSetId,validateCpuSetSelection,
  type ProcessCpuSetsSnapshot,
} from "../lib/process-cpu-sets";
import {DetailField} from "./process-detail-field";
import {Button} from "./ui/button";

/** On-demand CPU Sets inspector section for the ONE Processes workspace.
 * It is deliberately not a second process view and never polls: the native
 * topology/default list is read only after an explicit request.
 *
 * CPU Sets are a group-aware *soft* default. They are not the same as the
 * process affinity mask: Microsoft's CPU Sets documentation states that a
 * restrictive process affinity mask is honored above conflicting CPU Sets, and
 * on multi-group hosts a set in a non-matching group is ignored. The component
 * shows the process-default list and the affinity warning instead of claiming
 * effective affinity. */
type State={key:string;status:"loading"|"ready"|"error";value?:ProcessCpuSetsSnapshot;error?:string};

export function ProcessCpuSetsFields({row}:{row:ProcessRow}){
  const key=row.pid+":"+(row.creationTicks??row.startedAt);
  const [state,setState]=useState<State|null>(null);
  const [draft,setDraft]=useState<number[]|null>(null);
  const [confirm,setConfirm]=useState(false);
  const [busy,setBusy]=useState(false);
  const nonce=useRef(0);
  const supported=nativeRuntime&&row.pid>4&&!!row.creationTicks;
  useEffect(()=>{
    ++nonce.current;setState(null);setDraft(null);setConfirm(false);setBusy(false);
    return()=>{++nonce.current;};
  },[key]);
  const visible=state?.key===key?state:null;
  const snapshot=visible?.status==="ready"?visible.value:null;
  const groups=useMemo(()=>snapshot?groupCpuSets(snapshot.cpuSets):[],[snapshot]);
  const read=()=>{
    if(!supported||busy||visible?.status==="loading")return;
    const request=++nonce.current;
    setState({key,status:"loading"});setConfirm(false);
    void invoke<ProcessCpuSetsSnapshot>("get_process_cpu_sets",{
      pid:row.pid,creationTicks:row.creationTicks,
    }).then(value=>{
      if(request!==nonce.current)return;
      if(!value||value.creationTicks!==row.creationTicks)
        throw new Error("Windows process identity changed while reading CPU Sets");
      setDraft(canonicalCpuSetIds(value.defaultCpuSetIds));
      setState({key,status:"ready",value});
    }).catch(error=>{
      if(request===nonce.current)setState({key,status:"error",error:String(error)});
    });
  };
  const change=()=>{
    if(!supported||busy||!snapshot?.mutable||draft===null||!confirm)return;
    const next=canonicalCpuSetIds(draft);
    if(validateCpuSetSelection(next,snapshot.cpuSets))return;
    const request=++nonce.current;
    setBusy(true);
    void invoke<ProcessCpuSetsSnapshot>("set_process_cpu_sets_exact",{
      pid:row.pid,creationTicks:row.creationTicks,
      expectedCpuSetIds:snapshot.defaultCpuSetIds,nextCpuSetIds:next,
    }).then(value=>{
      if(request!==nonce.current)return;
      if(!value||value.creationTicks!==row.creationTicks)
        throw new Error("Windows process identity changed while applying CPU Sets");
      if(!cpuSetSelectionEquals(value.defaultCpuSetIds,next))
        throw new Error("Windows did not confirm the requested process-default CPU Sets");
      setState({key,status:"ready",value});
      setDraft(canonicalCpuSetIds(value.defaultCpuSetIds));
      setConfirm(false);
    }).catch(error=>{
      if(request===nonce.current){
        setState({key,status:"error",error:String(error)});
        setConfirm(false);
      }
    }).finally(()=>{if(request===nonce.current)setBusy(false);});
  };
  const draftError=snapshot&&draft!==null?validateCpuSetSelection(draft,snapshot.cpuSets):null;
  const changed=snapshot&&draft!==null&&
    !cpuSetSelectionEquals(snapshot.defaultCpuSetIds,draft);
  const canReview=!!snapshot?.mutable&&draft!==null&&!draftError&&changed&&!busy;
  return <section className="inspector-affinity" aria-label="Windows process CPU Sets">
    <div className="inspector-label section-spaced"><Cpu size={12} aria-hidden="true"/> CPU Sets (soft affinity)</div>
    {!visible&&<>
      <Button variant="outline" size="sm" disabled={!supported} onClick={read}
        aria-label="Inspect selected process CPU Sets">Inspect CPU Sets</Button>
      <p className="inspector-data-notice">
        Read on request from Windows CPU Set APIs. These are a group-aware soft default, not effective
        affinity: a restrictive process affinity mask is honored above conflicting CPU Sets.
      </p>
    </>}
    {!row.creationTicks&&<p className="inspector-data-notice">
      Exact creation identity unavailable; CPU Set editing disabled.
    </p>}
    {visible?.status==="loading"&&<BusyLabel reveal title="Reading the selected process's Windows CPU Set topology and process default">Reading CPU Sets</BusyLabel>}
    {visible?.status==="error"&&<div className="inspector-diagnostics-error" role="alert">
      <AlertCircle size={12} aria-hidden="true"/>{visible.error}
      <Button size="sm" variant="ghost" onClick={read}>Refresh CPU Sets</Button>
    </div>}
    {snapshot&&<>
      <DetailField label="Processor groups">{snapshot.processorGroupCount}</DetailField>
      <DetailField label="CPU Sets">{snapshot.cpuSetCount}</DetailField>
      <DetailField label="Process default">{describeCpuSetSelection(snapshot.defaultCpuSetIds)}</DetailField>
      <DetailField label="Affinity mask (primary group)">
        {snapshot.processAffinityMask??"unavailable"} / system {snapshot.systemAffinityMask??"unavailable"}
      </DetailField>
      {snapshot.affinityRestrictsCpuSets&&<p className="inspector-data-notice" role="note">
        A restrictive process affinity mask is set. Windows honors that mask above CPU Sets, so the
        process-default list below is not effective affinity. Change or clear the affinity mask first.
      </p>}
      {snapshot.note&&<p className="inspector-data-notice">{snapshot.note}</p>}
      {groups.map(group=><section key={group.group} aria-label={"Processor group "+group.group}>
        <div className="inspector-label inspector-sublabel">Processor group {group.group}</div>
        <div role="group" aria-label={"CPU Sets in processor group "+group.group}
          className="inspector-check-grid is-wide">
          {group.sets.map(set=>{
            const selectable=isCpuSetSelectable(set);
            const checked=!!draft?.includes(set.id);
            const flags=describeCpuSetFlags(set);
            return <label key={set.id} title={flags||undefined} className="inspector-check">
              <input type="checkbox"
                aria-label={"CPU "+set.logicalProcessorIndex+", CPU Set "+set.id}
                checked={checked} disabled={!snapshot.mutable||!selectable||busy}
                onChange={()=>setDraft(current=>{
                  if(!current)return current;
                  try{return toggleCpuSetId(current,set.id)}catch{return current}
                })}/>
              CPU {set.logicalProcessorIndex} · Set {set.id}
              {flags&&<small> ({flags})</small>}
            </label>;
          })}
        </div>
      </section>)}
      {snapshot.mutable&&draft!==null&&<>
        <DetailField label="Requested default">{describeCpuSetSelection(draft)}</DetailField>
        {draftError&&<p className="inspector-diagnostics-error" role="alert">{draftError}</p>}
        {!confirm&&<>
          <Button variant="outline" size="sm" disabled={!canReview}
            onClick={()=>setConfirm(true)}>Review CPU Set change</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={read}>Refresh</Button>
        </>}
        {confirm&&<div role="group" aria-label="Confirm process-default CPU Set change"
          className="inspector-affinity-confirm">
          <p className="inspector-data-notice">
            Set the process-default CPU Sets for <strong>{row.name}</strong> (PID {row.pid}) to{" "}
            <strong>{describeCpuSetSelection(draft)}</strong>?{" "}
            {draft.length===0
              ?"This clears the explicit process default and returns the process to Windows-managed CPU Set state."
              :"This is a soft default for threads without a thread-selected CPU Set; a restrictive process affinity mask is honored above it."}{" "}
            Windows does not migrate the process to another processor group. Task verifies the exact
            process identity and the current process-default list before applying; only this process changes.
          </p>
          <div className="dialog-buttons">
            <Button variant="outline" size="sm" disabled={busy} onClick={()=>setConfirm(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={busy||!!draftError} aria-busy={busy} onClick={change}>
              {busy?<><Spinner/>Applying…</>:"Apply CPU Set default"}
            </Button>
          </div>
        </div>}
      </>}
      {!snapshot.mutable&&<p className="inspector-data-notice">
        CPU Set editing is unavailable for this process or host. The group/ID topology above is read-only.
      </p>}
    </>}
  </section>;
}
