import {useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {AlertCircle,Clock3,GitBranch,ShieldAlert} from "lucide-react";
import {BusyLabel} from "./ui/workbench";
import {nativeRuntime} from "../hooks/use-monitor";
import type {ProcessRow} from "../lib/processes";
import {Button} from "./ui/button";

type WaitChainNodeStatus =
  "blocked"|"running"|"owned"|"notOwned"|"abandoned"|"noAccess"|
  "pidOnly"|"pidOnlyRpcss"|"unknown"|"error";
type WaitChainNode={
  kind:string;status:WaitChainNodeStatus;
  processId:number|null;threadId:number|null;
  waitTimeRaw:number|null;contextSwitches:number|null;
  objectName:string|null;
};
type ThreadWaitStatus =
  "complete"|"partial"|"timeout"|"denied"|"exited"|"unavailable"|
  "error"|"identityMismatch";
type ThreadWaitChain={
  threadId:number;status:ThreadWaitStatus;detail:string|null;
  waitReason:string;waitTimeRaw:number|null;cycle:boolean;
  nodes:WaitChainNode[];nodesTruncated:boolean;
  nodeCountReported:number|null;
};
type WaitChainSnapshot={
  pid:number;creationTicks:string;source:string;
  threads:ThreadWaitChain[];
  threadEnumerationAvailable:boolean;
  totalThreads:number;threadsTruncated:boolean;partial:boolean;
  processExited:boolean;anyDeadlock:boolean;durationMs:number;
  threadLimit:number;perThreadTimeoutMs:number;totalBudgetMs:number;
  comCallbackRegistered:boolean;note:string;
};
type Current={
  identity:string;
  status:"loading"|"ready"|"error";
  value?:WaitChainSnapshot;
  error?:string;
};

const THREAD_STATUS_LABEL:Record<ThreadWaitStatus,string>={
  complete:"Observed",
  partial:"Partial",
  timeout:"Timed out",
  denied:"Access denied",
  exited:"Thread exited",
  unavailable:"Unavailable",
  error:"Error",
  identityMismatch:"Identity mismatch",
};
const NODE_KIND_LABEL:Record<string,string>={
  thread:"Thread",
  criticalSection:"Critical section",
  sendMessage:"SendMessage",
  mutex:"Mutex",
  alpc:"ALPC",
  com:"COM",
  threadWait:"Thread wait",
  processWait:"Process wait",
  comActivation:"COM activation",
  socketIo:"Socket I/O",
  smbIo:"SMB I/O",
  unknown:"Unknown wait",
};
const NODE_STATUS_LABEL:Record<WaitChainNodeStatus,string>={
  blocked:"Blocked",
  running:"Running",
  owned:"Owned",
  notOwned:"Not owned",
  abandoned:"Abandoned",
  noAccess:"No access",
  pidOnly:"PID only",
  pidOnlyRpcss:"PID only (RPCSS)",
  unknown:"Unknown",
  error:"Error",
};
const SNAPSHOT_NOTE=
  "Wait chain data is a point-in-time Windows WCT snapshot. It does not suspend the selected process, and it can change before you read it.";

function reasonLabel(thread:ThreadWaitChain):string{
  if(thread.cycle)return "Deadlock cycle";
  if(thread.status==="denied")return "Not analyzed (access denied)";
  if(thread.status==="timeout")return "Not analyzed (timed out)";
  if(thread.status==="exited")return "Thread exited";
  if(thread.status==="unavailable")return "Unavailable";
  if(thread.status==="identityMismatch")return "Not analyzed (identity mismatch)";
  if(thread.status==="error")return "Not analyzed (WCT error)";
  return NODE_KIND_LABEL[thread.waitReason]??thread.waitReason;
}

function threadSummary(thread:ThreadWaitChain):string{
  const reason=reasonLabel(thread);
  return "TID "+thread.threadId+" · "+reason;
}

function ChainNodes({thread}:{thread:ThreadWaitChain}){
  if(thread.nodes.length===0)return <p className="inspector-data-notice">
    {thread.detail??"No wait information was returned for this thread."}
  </p>;
  return <div className="inspector-data-view" aria-label={"Wait chain for thread "+thread.threadId}>
    {thread.nodes.map((node,index)=><div className="inspector-data-row"
      key={thread.threadId+":"+index+":"+node.kind+":"+(node.threadId??"")}
      title={node.objectName??undefined}>
      <span className="tabular-nums">
        {index===0?"":"→ "}{NODE_KIND_LABEL[node.kind]??node.kind}
        {node.kind==="thread"&&node.processId!==null&&node.threadId!==null
          ?" "+node.processId+":"+node.threadId:""}
        {node.objectName?" “"+node.objectName+"”":""}
      </span>
      <span className={node.status==="noAccess"?"inspector-port-unavailable":undefined}>
        {NODE_STATUS_LABEL[node.status]??node.status}
      </span>
    </div>)}
    {thread.nodesTruncated&&<p className="inspector-data-notice">
      Chain truncated{thread.nodeCountReported===null?"":" at "+thread.nodes.length+
        " of "+thread.nodeCountReported+" reported nodes"}. Windows exposes at most 16 nodes.
    </p>}
    {thread.detail&&<p className="inspector-data-notice">{thread.detail}</p>}
  </div>;
}

function SnapshotSummary({snapshot}:{snapshot:WaitChainSnapshot}){
  const partialReasons:string[]=[];
  if(!snapshot.threadEnumerationAvailable)partialReasons.push("thread enumeration unavailable");
  if(snapshot.threadsTruncated)partialReasons.push(
    "thread list truncated at "+snapshot.threadLimit+" of "+snapshot.totalThreads);
  if(snapshot.processExited)partialReasons.push("process exited during inspection");
  const timedOut=snapshot.threads.filter(thread=>thread.status==="timeout").length;
  if(timedOut>0)partialReasons.push(timedOut+" WCT read"+(timedOut===1?"":"s")+" timed out");
  const denied=snapshot.threads.filter(thread=>thread.status==="denied").length;
  if(denied>0)partialReasons.push(denied+" thread"+(denied===1?"":"s")+" access denied");
  const partialThreads=snapshot.threads.filter(thread=>
    thread.status!=="complete"&&thread.status!=="denied"&&thread.status!=="timeout").length;
  if(partialThreads>0)partialReasons.push(partialThreads+" partial wait chain"+
    (partialThreads===1?"":"s"));
  return <>
    <div className="inspector-data-summary">
      <span>{snapshot.threads.length===0?"No threads inspected":
        snapshot.threads.length.toLocaleString()+" threads inspected"}
        {snapshot.threadsTruncated?" (of "+snapshot.totalThreads+")":""}</span>
      <small>{snapshot.durationMs} ms · {snapshot.perThreadTimeoutMs} ms/thread · cap {snapshot.threadLimit}</small>
    </div>
    {snapshot.anyDeadlock&&<div className="inspector-diagnostics-error" role="alert">
      <ShieldAlert size={13} aria-hidden="true"/>
      Deadlock cycle detected. A cycle is stronger than an ordinary blocked wait.
    </div>}
    {snapshot.partial&&<p className="inspector-data-notice" role="status">
      Partial result{partialReasons.length>0?": "+partialReasons.join("; "):""}.
      Nothing outside the observed nodes is inferred.
    </p>}
    {!snapshot.threadEnumerationAvailable&&<p className="inspector-data-notice">
      Windows did not expose a thread snapshot for this process, so no wait chain was read.
    </p>}
    <div className="inspector-data-head"><span>Thread · wait reason</span><span>State</span></div>
    {snapshot.threads.map(thread=><details key={thread.threadId} open={thread.cycle}>
      <summary className="inspector-wait-summary" title={thread.detail??undefined}>
        <div className="inspector-data-row">
          <span className="tabular-nums">
            {thread.cycle?<GitBranch size={12} aria-hidden="true"/>:
              thread.status==="timeout"?<Clock3 size={12} aria-hidden="true"/>:null}
            {" "+threadSummary(thread)}
            {thread.status!=="complete"&&<small>{" · "+THREAD_STATUS_LABEL[thread.status]}</small>}
          </span>
          <span className="tabular-nums">{THREAD_STATUS_LABEL[thread.status]}</span>
        </div>
      </summary>
      <ChainNodes thread={thread}/>
    </details>)}
    {snapshot.threads.length===0&&<p className="inspector-data-notice">
      No thread wait chains were returned. This is not evidence that the process is idle.
    </p>}
    <p className="inspector-data-notice">
      {snapshot.note||SNAPSHOT_NOTE}
      {" "}COM details {snapshot.comCallbackRegistered?"registered":"not registered"}.
      Source: {snapshot.source}.
    </p>
  </>;
}

/**
 * User-initiated Windows Wait Chain Traversal for the selected process only.
 * There is no ambient query, interval, global thread scan, or thread suspension.
 */
export function ProcessWaitChainFields({row}:{row:ProcessRow}){
  const identity=row.pid+":"+(row.creationTicks??row.startedAt);
  const [current,setCurrent]=useState<Current|null>(null);
  const epoch=useRef(0);
  useEffect(()=>{
    ++epoch.current;
    setCurrent(null);
    return()=>{++epoch.current;};
  },[identity]);
  const state=current?.identity===identity?current:null;
  const allowed=nativeRuntime&&!!row.creationTicks&&row.pid>0;
  const analyze=()=>{
    if(!allowed||state?.status==="loading")return;
    const request=++epoch.current;
    setCurrent({identity,status:"loading"});
    void invoke<WaitChainSnapshot>("get_process_wait_chain",{
      pid:row.pid,creationTicks:row.creationTicks,
    }).then(result=>{
      if(request!==epoch.current)return;
      if(!result||result.pid!==row.pid||result.creationTicks!==row.creationTicks)
        throw new Error("Windows returned a different process creation identity; refresh the selection.");
      setCurrent({identity,status:"ready",value:result});
    }).catch(error=>{
      if(request===epoch.current)
        setCurrent({identity,status:"error",error:String(error)});
    });
  };
  return <section aria-label="Thread wait chain" className="inspector-wait-chain">
    <div className="inspector-label section-spaced">
      <GitBranch size={12} aria-hidden="true"/> Thread wait chain
    </div>
    {!state&&<>
      <Button variant="outline" size="sm" disabled={!allowed} onClick={analyze}
        aria-label="Analyze selected process wait chain">Analyze wait chain</Button>
      <p className="inspector-data-notice">
        Runs an on-demand, read-only Windows Wait Chain Traversal for this selected process.
        It never suspends a thread and never scans processes in the background.
      </p>
    </>}
    {!row.creationTicks&&<p className="inspector-data-notice">
      Exact process identity is unavailable; wait-chain analysis is disabled.
    </p>}
    {state?.status==="loading"&&<BusyLabel reveal title={"Reading Windows wait chains for this process (bounded to "+snapshotBudgetText()+")"}>Capturing wait chain</BusyLabel>}
    {state?.status==="error"&&<div className="inspector-diagnostics-error" role="alert">
      <AlertCircle size={12} aria-hidden="true"/>{state.error}
      <Button variant="ghost" size="sm" onClick={analyze}>Retry analysis</Button>
    </div>}
    {state?.status==="ready"&&state.value&&<>
      <SnapshotSummary snapshot={state.value}/>
      <div className="inspector-actions">
        <Button variant="ghost" size="sm" onClick={analyze}>Analyze again</Button>
      </div>
    </>}
  </section>;
}

function snapshotBudgetText(){
  return "64 threads / 250 ms per thread / 3000 ms total";
}
