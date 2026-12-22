import {useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {AlertCircle,ShieldCheck} from "lucide-react";
import {BusyLabel} from "./ui/workbench";
import type {ProcessRow} from "../lib/processes";
import {nativeRuntime} from "../hooks/use-monitor";
import {DetailField} from "./process-detail-field";
import {Button} from "./ui/button";

export type ProcessSecuritySnapshot={
  pid:number;creationTicks:string;
  userSid:string;accountName:string|null;accountLookupNote:string|null;
  elevationType:"default"|"full"|"limited"|"unknown"|null;
  elevated:boolean|null;source:string;
};
type RequestState={
  key:string;status:"loading"|"loaded"|"error";
  value?:ProcessSecuritySnapshot;error?:string;
};
/**
 * No ambient per-process token queries. User explicitly requests the selected
 * process's kernel identity; process exit/denials never become a guessed owner.
 */
export function ProcessSecurityFields({row}:{row:ProcessRow}){
  const [state,setState]=useState<RequestState|null>(null);
  const requestRef=useRef(0);
  const token=row.creationTicks;
  const key=row.pid+":"+(token??String(row.startedAt));
  useEffect(()=>{
    ++requestRef.current; // late response for a prior selected process is stale
    setState(null);
  },[key]);
  const visible=state?.key===key?state:null;
  const inspect=()=>{
    if(!nativeRuntime||!token||visible?.status==="loading")return;
    const request=++requestRef.current;
    setState({key,status:"loading"});
    void invoke<ProcessSecuritySnapshot>("get_process_security",{
      pid:row.pid,creationTicks:token,
    }).then(result=>{
      if(request!==requestRef.current)return;
      if(!result||result.pid!==row.pid||result.creationTicks!==token)
        throw new Error("Security identity changed; refresh selection.");
      setState({key,status:"loaded",value:result});
    }).catch(error=>{
      if(request===requestRef.current)
        setState({key,status:"error",error:String(error)});
    });
  };
  return <section aria-label="Windows process security" className="inspector-security">
    <div className="inspector-label section-spaced">
      <ShieldCheck size={12} aria-hidden="true"/> Windows security token
    </div>
    {!visible&&<Button variant="outline" size="sm" onClick={inspect}
      disabled={!nativeRuntime||!token} aria-label="Inspect process owner and elevation">
      Inspect owner and elevation
    </Button>}
    {!token&&<p className="inspector-data-notice">
      Exact process creation identity is unavailable. Token inspection cannot safely run.
    </p>}
    {visible?.status==="loading"&&<BusyLabel reveal title="Reading the selected Windows process access token">Reading token</BusyLabel>}
    {visible?.status==="error"&&<div className="inspector-diagnostics-error" role="alert">
      <AlertCircle size={12} aria-hidden="true"/>{visible.error}
      <Button size="sm" variant="ghost" onClick={inspect}>Retry</Button>
    </div>}
    {visible?.status==="loaded"&&visible.value&&<>
      <DetailField label="Account">{visible.value.accountName??"Name unavailable"}</DetailField>
      <DetailField label="User SID">{visible.value.userSid}</DetailField>
      <DetailField label="Elevated">{visible.value.elevated===null
        ?"Unavailable":visible.value.elevated?"Yes":"No"}</DetailField>
      <DetailField label="UAC token">{visible.value.elevationType??"Unavailable"}</DetailField>
      {visible.value.accountLookupNote&&<p className="inspector-data-notice">
        {visible.value.accountLookupNote}
      </p>}
      <p className="inspector-data-notice">
        Source: {visible.value.source}. Read-only and bound to the exact process creation token.
      </p>
    </>}
  </section>;
}
