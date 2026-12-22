import {useEffect,useMemo,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {Cpu,AlertCircle} from "lucide-react";
import {BusyLabel,Spinner} from "./ui/workbench";
import type {ProcessRow} from "../lib/processes";
import {nativeRuntime} from "../hooks/use-monitor";
import {availableAffinityCpus,parseAffinityMask,toggleAffinityCpu} from "../lib/process-affinity-mask";
import {DetailField} from "./process-detail-field";
import {Button} from "./ui/button";

export type ProcessAffinitySnapshot={
  creationTicks:string;processorGroupCount:number;mutable:boolean;
  processMask:string|null;systemMask:string|null;note:string|null;
};
type State={key:string;status:"loading"|"ready"|"error";value?:ProcessAffinitySnapshot;error?:string};
export function ProcessAffinityFields({row}:{row:ProcessRow}){
  const key=row.pid+":"+(row.creationTicks??row.startedAt);
  const [state,setState]=useState<State|null>(null);
  const [draft,setDraft]=useState<string|null>(null);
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
  const cpus=useMemo(()=>
    snapshot?.systemMask?availableAffinityCpus(snapshot.systemMask):[],
    [snapshot?.systemMask]);
  const read=()=>{
    if(!supported||busy||visible?.status==="loading")return;
    const request=++nonce.current;
    setState({key,status:"loading"});setConfirm(false);
    void invoke<ProcessAffinitySnapshot>("get_process_affinity",{
      pid:row.pid,creationTicks:row.creationTicks,
    }).then(value=>{
      if(request!==nonce.current)return;
      if(!value||value.creationTicks!==row.creationTicks)
        throw new Error("Windows process identity changed while reading affinity");
      setDraft(value.processMask);
      setState({key,status:"ready",value});
    }).catch(error=>{
      if(request===nonce.current)setState({key,status:"error",error:String(error)});
    });
  };
  const change=()=>{
    if(!supported||busy||!snapshot?.mutable||!snapshot.processMask||
      !snapshot.systemMask||!draft||!confirm)return;
    const request=++nonce.current;
    setBusy(true);
    void invoke<ProcessAffinitySnapshot>("set_process_affinity_exact",{
      pid:row.pid,creationTicks:row.creationTicks,
      expectedMask:snapshot.processMask,nextMask:draft,
    }).then(value=>{
      if(request!==nonce.current)return;
      if(value.creationTicks!==row.creationTicks||value.processMask!==draft)
        throw new Error("Windows did not confirm requested process affinity");
      setState({key,status:"ready",value});
      setDraft(value.processMask);setConfirm(false);
    }).catch(error=>{
      if(request===nonce.current){
        setState({key,status:"error",error:String(error)});
        setConfirm(false);
      }
    }).finally(()=>{if(request===nonce.current)setBusy(false);});
  };
  const validDraft=snapshot?.mutable&&!!snapshot.processMask&&!!draft&&
    draft!==snapshot.processMask;
  return <section className="inspector-affinity" aria-label="Windows process CPU affinity">
    <div className="inspector-label section-spaced"><Cpu size={12} aria-hidden="true"/> Processor affinity</div>
    {!visible&&<>
      <Button variant="outline" size="sm" disabled={!supported} onClick={read}
        aria-label="Inspect selected process CPU affinity">Inspect CPU affinity</Button>
      <p className="inspector-data-notice">Read on request. CPU affinity restricts scheduling; it is not a CPU utilization metric.</p>
    </>}
    {!row.creationTicks&&<p className="inspector-data-notice">Exact creation identity unavailable; affinity editing disabled.</p>}
    {visible?.status==="loading"&&<BusyLabel reveal title="Reading the selected process's Windows processor mask">Reading affinity mask</BusyLabel>}
    {visible?.status==="error"&&<div className="inspector-diagnostics-error" role="alert">
      <AlertCircle size={12} aria-hidden="true"/>{visible.error}
      <Button size="sm" variant="ghost" onClick={read}>Refresh affinity</Button>
    </div>}
    {snapshot&&<>
      <DetailField label="Processor groups">{snapshot.processorGroupCount}</DetailField>
      <DetailField label="Current mask">{snapshot.processMask??"Multi-group / unavailable"}</DetailField>
      {snapshot.note&&<p className="inspector-data-notice">{snapshot.note}</p>}
      {snapshot.mutable&&snapshot.processMask&&snapshot.systemMask&&draft&&<>
        <p className="inspector-data-notice">
          Available logical CPUs in this one Windows processor group. Changes affect the selected process's scheduling. Windows may independently manage each thread.
        </p>
        {!confirm&&<>
          <div className="inspector-affinity-cpus inspector-check-grid" role="group" aria-label="Allowed logical processors">
            {cpus.map(cpu=>{
              const checked=(parseAffinityMask(draft)&(1n<<BigInt(cpu)))!==0n;
              const sole=checked&&(parseAffinityMask(draft).toString(2).replaceAll("0","").length===1);
              return <label key={cpu} className="inspector-affinity-cpu inspector-check">
                <input type="checkbox" aria-label={"CPU "+cpu} checked={checked}
                  disabled={busy||sole}
                  onChange={()=>setDraft(current=>{
                    if(!current)return current;
                    try{return toggleAffinityCpu(current,snapshot.systemMask!,cpu)}
                    catch{return current}
                  })}/>
                CPU {cpu}
              </label>;
            })}
          </div>
          <DetailField label="Requested mask">{draft}</DetailField>
          <Button variant="outline" size="sm" disabled={!validDraft||busy}
            onClick={()=>setConfirm(true)}>Review affinity change</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={read}>Refresh</Button>
        </>}
        {confirm&&<div role="group" aria-label="Confirm CPU affinity change"
          className="inspector-affinity-confirm">
          <p className="inspector-data-notice">
            Limit <strong>{row.name}</strong> (PID {row.pid}) to CPU mask <strong>{draft}</strong>?
            This can reduce performance or responsiveness. Task verifies the original process and
            exact previous mask before applying. Only the selected process is affected.
          </p>
          <div className="dialog-buttons">
            <Button variant="outline" size="sm" disabled={busy} onClick={()=>setConfirm(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={busy} aria-busy={busy} onClick={change}>
              {busy?<><Spinner/>Applying…</>:"Apply to selected process"}
            </Button>
          </div>
        </div>}
      </>}
    </>}
  </section>;
}
