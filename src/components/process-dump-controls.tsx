import {useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {AlertCircle,Download,ShieldAlert} from "lucide-react";
import {BusyLabel} from "./ui/workbench";
import {nativeRuntime} from "../hooks/use-monitor";
import {bytes,type ProcessRow} from "../lib/processes";
import {DetailField} from "./process-detail-field";
import {Button} from "./ui/button";

/** Kept textually aligned with process_dump.rs; the lane-E node test parses both. */
export const DUMP_MAX_FILE_BYTES=256*1024*1024;
export const DUMP_MAX_DIR_BYTES=1024*1024*1024;
export const DUMP_MIN_FREE_BYTES=512*1024*1024;
export const DUMP_REQUIRED_FREE_BYTES=2*DUMP_MAX_FILE_BYTES+DUMP_MIN_FREE_BYTES;

export type DumpOutcome={
  pid:number;creationTicks:string;imageName:string;path:string;bytes:number;
  dumpType:string;createdAtUnixMs:number;cleanup:string;
  targetExitedDuringDump:boolean;writeChunks:number;largestWriteBytes:number;
  hardCapEnforced:boolean;limitBytes:number;directoryQuotaBytes:number;
  targetThreads:number;targetModules:number;
};
type DumpState={
  identity:string;
  status:"creating"|"error"|"ready";
  error?:string;
  value?:DumpOutcome;
};

/**
 * Explicit, on-demand user-mode minidump. There is no ambient query, no
 * polling and no destination picker: the native command owns the fixed
 * per-user folder, the 256 MiB write-time cap, and every identity check.
 */
export function ProcessDumpControls({row}:{row:ProcessRow}){
  const identity=row.pid+":"+(row.creationTicks??row.startedAt);
  const [state,setState]=useState<DumpState|null>(null);
  const [review,setReview]=useState(false);
  const [acknowledged,setAcknowledged]=useState(false);
  const epoch=useRef(0);
  useEffect(()=>{
    ++epoch.current;
    setState(null);setReview(false);setAcknowledged(false);
    return()=>{++epoch.current;};
  },[identity]);
  const visible=state?.identity===identity?state:null;
  const allowed=nativeRuntime&&!!row.creationTicks&&row.pid>4;
  const create=()=>{
    if(!allowed||!review||!acknowledged||visible?.status==="creating")return;
    const request=++epoch.current;
    setReview(false);
    setState({identity,status:"creating"});
    void invoke<DumpOutcome>("create_process_dump",{
      pid:row.pid,creationTicks:row.creationTicks,consent:true,
    }).then(result=>{
      if(request!==epoch.current)return;
      if(!result||result.pid!==row.pid||result.creationTicks!==row.creationTicks)
        throw new Error("Windows returned a different process identity for the minidump");
      if(!result.hardCapEnforced||result.bytes>DUMP_MAX_FILE_BYTES)
        throw new Error("The native minidump did not confirm its bounded output");
      setAcknowledged(false);
      setState({identity,status:"ready",value:result});
    }).catch(error=>{
      if(request===epoch.current)
        setState({identity,status:"error",error:String(error)});
    });
  };
  const reset=()=>{
    setState(null);setReview(false);setAcknowledged(false);
  };
  return <section aria-label="Diagnostic process minidump" className="inspector-dump">
    <div className="inspector-label section-spaced">
      <Download size={12} aria-hidden="true"/> Diagnostic minidump
    </div>
    {!visible&&!review&&<>
      <p className="inspector-data-notice">
        Creates a <strong>MiniDumpNormal</strong> user-mode file containing thread stacks and
        module paths, not full process memory. Task never uploads it. Writes are rejected before
        exceeding the {bytes(DUMP_MAX_FILE_BYTES)} file cap; the fixed dump folder is limited to
        {" "}{bytes(DUMP_MAX_DIR_BYTES)}.
      </p>
      {!row.creationTicks&&<p className="inspector-data-notice">
        Exact process identity is unavailable; minidump creation is disabled.
      </p>}
      {row.pid<=4&&<p className="inspector-data-notice">
        System and critical process IDs are excluded from minidump capture.
      </p>}
      <Button variant="outline" size="sm" disabled={!allowed} onClick={()=>setReview(true)}>
        Review minidump creation
      </Button>
    </>}
    {review&&visible?.status!=="creating"&&<div className="inspector-eco-confirm" role="group"
      aria-label="Confirm user-mode minidump creation">
      <p><strong>Create a minidump of {row.name} (PID {row.pid})?</strong>
        {" "}This is a user-mode MiniDumpNormal image of the exact process identity
        {" "}<span className="tabular-nums">{row.creationTicks}</span>.</p>
      <div className="inspector-data-notice">
        <ShieldAlert size={12} aria-hidden="true"/> The file can contain sensitive stack memory,
        module paths, and fragments of application data. It stays in Task's local
        {" "}<code>ProcessDumps</code> folder and is never uploaded. Task requires at least
        {" "}{bytes(DUMP_REQUIRED_FREE_BYTES)} free before writing, then enforces the
        {" "}{bytes(DUMP_MAX_FILE_BYTES)} cap on every write, a {bytes(DUMP_MAX_DIR_BYTES)}
        {" "}folder quota, and atomic no-overwrite publishing. Delete the file when you are done.
        Task and Task Manager processes are refused.
      </div>
      <label className="inspector-consent">
        <input type="checkbox" checked={acknowledged}
          onChange={event=>setAcknowledged(event.currentTarget.checked)}/>
        <span>I understand this dump may contain sensitive memory and will handle the file securely.</span>
      </label>
      <div className="dialog-buttons">
        <Button size="sm" variant="outline" disabled={!acknowledged}
          onClick={()=>{setReview(false);setAcknowledged(false);}}>Cancel</Button>
        <Button size="sm" disabled={!acknowledged} onClick={create}>Create minidump</Button>
      </div>
    </div>}
    {visible?.status==="creating"&&<BusyLabel title="Writing a bounded MiniDumpNormal image for the selected process">Writing minidump</BusyLabel>}
    {visible?.status==="error"&&<div className="inspector-diagnostics-error" role="alert">
      <AlertCircle size={12} aria-hidden="true"/>{visible.error}
      <Button variant="ghost" size="sm" onClick={reset}>Review again</Button>
    </div>}
    {visible?.status==="ready"&&visible.value&&<>
      <DetailField label="Minidump">{visible.value.dumpType}</DetailField>
      <DetailField label="Size">
        {bytes(visible.value.bytes)} of {bytes(visible.value.limitBytes)} cap
      </DetailField>
      <DetailField label="Saved to">
        <code className="select-all" title={visible.value.path}>{visible.value.path}</code>
      </DetailField>
      <DetailField label="Bounded writes">
        {visible.value.writeChunks.toLocaleString()} chunks; largest
        {" "}{bytes(visible.value.largestWriteBytes)}
      </DetailField>
      {visible.value.targetExitedDuringDump&&<p role="status" className="inspector-data-notice">
        The target exited while the dump was written. This file is a point-in-time image, not a
        complete live-process dump.
      </p>}
      <p className="inspector-data-notice">
        Contains stack memory and module paths that may be sensitive. Task never uploads it.
        Delete it when finished. Folder quota: {bytes(visible.value.directoryQuotaBytes)}.
        Cleanup: {visible.value.cleanup}.
      </p>
      <Button variant="outline" size="sm" onClick={reset}>Create another minidump</Button>
    </>}
  </section>;
}
