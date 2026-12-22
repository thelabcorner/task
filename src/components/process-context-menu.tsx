import {useEffect,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {AppWindow,Copy, FileText, Hash, PanelRightOpen, Trash2, FolderOpen, ClipboardList, Network, Gauge, GitBranch, ChevronsDown, ChevronsUp, History} from "lucide-react";
import type {ProcessRow} from "../lib/processes";
import type {ListeningPort} from "../hooks/use-port-monitor";
import {PROCESS_PRIORITY_CHOICES,priorityLabel,type ProcessPrioritySnapshot,type ProcessPriorityClass} from "../lib/process-actions";
import {MAX_BULK_MUTATIONS} from "../lib/process-bulk-actions";
import type {ProcessTreeMember} from "../lib/process-tree-context";
import {ProcessIcon} from "./process-icon";
import {DesktopContextMenu,type DesktopMenuEntry} from "./desktop-context-menu";

type Props={
  x:number;y:number;row:ProcessRow;nativeRuntime:boolean;
  onClose:()=>void;onInspect:()=>void;onCopy:(text:string)=>void;onTerminate:()=>void;
  onReveal:()=>void;onSetPriority:(next:ProcessPriorityClass,snapshot:ProcessPrioritySnapshot)=>void;
  onOpenPorts?:()=>void;
  onShowDiagnostics?:()=>void;
  selectedRows?:readonly ProcessRow[];
  onBulkTerminate?:()=>void;
  onBulkPriority?:(next:ProcessPriorityClass)=>void;
  onBulkCopy?:(kind:"pid"|"name"|"path"|"summary")=>void;
  tree?:{members:readonly ProcessTreeMember[];visibleBranch:readonly string[];expanded:boolean};
  onTreeFold?:(mode:"toggle"|"expand-all"|"collapse-all")=>void;
  onTreeSelectVisible?:()=>void;
  onTreeCopy?:()=>void;
  onTreeTerminate?:()=>void;
  onTreePriority?:(next:ProcessPriorityClass)=>void;
   htmlPorts?:readonly ListeningPort[];
   onOpenHtmlPort?:(port:ListeningPort)=>void;
   /** Playback uses the same action grammar; mutations stay unavailable until
    * a separate live-identity verification and explicit live navigation. */
    historical?:boolean;
    historicalStatus?:"running"|"ended"|"unknown";
   onTrace?:()=>void;
    onInspectLive?:()=>void;
    onCopyRecorded?:()=>void;
};

/** Capability-accurate actions; expensive Windows rights checks run only while
 * this ONE ephemeral menu is mounted, never on each virtualized table row. */
export function ProcessContextMenu({
  x,y,row,nativeRuntime,onClose,onInspect,onCopy,onTerminate,onReveal,onSetPriority,onOpenPorts,
  onShowDiagnostics,selectedRows=[],onBulkTerminate,onBulkPriority,onBulkCopy,
  tree,onTreeFold,onTreeSelectVisible,onTreeCopy,onTreeTerminate,onTreePriority,
    htmlPorts=[],onOpenHtmlPort,historical=false,historicalStatus,onTrace,onInspectLive,onCopyRecorded,
}:Props){
  const unavailableReason=historicalStatus==="ended"
    ?"The recorded process instance is no longer running."
    :historicalStatus==="unknown"?"The current live roster is unavailable."
    :"Requires a live Windows process.";
  const bulk=selectedRows.length>1;
  const bulkEligible=selectedRows.filter(item=>item.pid>4).length;
  const bulkMutationAvailable=nativeRuntime&&bulkEligible>0&&bulkEligible<=MAX_BULK_MUTATIONS;
  const bulkDisabledReason=bulkEligible>MAX_BULK_MUTATIONS
    ?"Select no more than "+MAX_BULK_MUTATIONS+" processes for a bulk mutation.":
    !nativeRuntime?"Requires native Windows monitoring.":
    !bulkEligible?"No mutable process selected.":undefined;
  const [priority,setPriority]=useState<ProcessPrioritySnapshot|null>(null);
  const [priorityError,setPriorityError]=useState<string|null>(null);
  useEffect(()=>{
    setPriority(null);setPriorityError(null);
    if(bulk||!nativeRuntime||row.pid<=4)return;
    let cancelled=false;
    void invoke<ProcessPrioritySnapshot>("get_process_priority",{pid:row.pid,startedAt:row.startedAt,creationTicks:row.creationTicks})
      .then(value=>{if(!cancelled)setPriority(value);})
      .catch(error=>{if(!cancelled)setPriorityError(String(error));});
    return ()=>{cancelled=true;};
  },[bulk,nativeRuntime,row.pid,row.startedAt,row.creationTicks]);
  const available=nativeRuntime&&row.pid>4;
  const priorityChoices:DesktopMenuEntry[]=[
    {type:"label",id:"current-priority",text:priority
      ?"Current: "+priorityLabel(priority.priorityClass)
      :priorityError?"Priority unavailable":"Reading priority…"},
    ...PROCESS_PRIORITY_CHOICES.map(choice=>({
      id:"priority-"+choice.value,
      label:choice.label,
      checked:priority?.priorityClass===choice.value,
      disabled:!available||!priority||priority.priorityClass===choice.value,
       disabledReason:priorityError??(!available?unavailableReason:undefined),
      danger:false,
      run:()=>{if(priority)onSetPriority(choice.value,priority);},
    })),
  ];
  const copyItems:DesktopMenuEntry[]=[
    ...(onCopyRecorded?[{id:"recorded-snapshot",label:"Captured resource snapshot (TSV)",
      icon:History,run:onCopyRecorded}] as DesktopMenuEntry[]:[]),
    {id:"pid",label:"Process ID",icon:Hash,run:()=>onCopy(String(row.pid))},
    {id:"name",label:"Executable name",icon:FileText,run:()=>onCopy(row.name)},
    {id:"path",label:"Executable path",icon:FolderOpen,disabled:!row.executable,
      disabledReason:!row.executable?"Executable path unavailable.":undefined,
      run:()=>row.executable&&onCopy(row.executable)},
    {id:"summary",label:"Resource snapshot",icon:ClipboardList,
      run:()=>onCopy([row.name,row.pid,row.executable??"",row.cpu,row.memory,row.readBytesPerSec,row.writtenBytesPerSec].join("\t"))},
  ];
  // Full-roster tree commands are explicit and distinct from the visible-row
  // multi-selection. This menu exists only when a root has real descendants.
  const treeSize=tree?.members.length??0;
  const treeEligible=!!tree&&treeSize>1&&treeSize<=MAX_BULK_MUTATIONS&&
    tree.members[0].row.pid>4&&nativeRuntime;
  const treeReason=treeSize>MAX_BULK_MUTATIONS
    ?"Tree exceeds the "+MAX_BULK_MUTATIONS+"-process mutation limit.":
    tree?.members[0].row.pid!==undefined&&tree.members[0].row.pid<=4
      ?"System-root process trees cannot be mutated.":
    !nativeRuntime?"Requires native Windows monitoring.":undefined;
  const treeActions:DesktopMenuEntry[]=treeSize>1?[
    {id:"tree",label:"Process tree",icon:GitBranch,
      secondary:treeSize.toLocaleString()+" total",
      submenu:[
        {type:"label",id:"tree-scope",text:treeSize.toLocaleString()+(historical?" observed leaders (incomplete ancestry)":" in captured full roster")},
        {id:"tree-toggle",label:tree!.expanded?"Collapse branch":"Expand branch",
          icon:tree!.expanded?ChevronsUp:ChevronsDown,run:()=>onTreeFold?.("toggle")},
        {id:"tree-expand-all",label:"Expand all descendants",icon:ChevronsDown,
          run:()=>onTreeFold?.("expand-all")},
        {id:"tree-collapse-all",label:"Collapse all descendants",icon:ChevronsUp,
          run:()=>onTreeFold?.("collapse-all")},
        {type:"separator",id:"tree-selection-divider"},
        {id:"tree-select",label:"Select visible branch",secondary:tree!.visibleBranch.length+" visible",
          disabled:tree!.visibleBranch.length<2,run:onTreeSelectVisible},
        {id:"tree-copy",label:"Copy entire tree (TSV)",icon:Copy,run:onTreeCopy},
        {type:"separator",id:"tree-end-divider"},
        {id:"tree-end",label:"End process tree ("+treeSize+")…",icon:Trash2,danger:true,
          disabled:!treeEligible,disabledReason:!treeEligible?(historical?unavailableReason:treeReason):undefined,run:onTreeTerminate},
      ]},
    {id:"tree-priority",label:"Set priority for process tree",icon:Gauge,
       disabled:!treeEligible,disabledReason:historical&&!treeEligible?unavailableReason:treeReason,
      submenu:PROCESS_PRIORITY_CHOICES.map(choice=>({
        id:"tree-priority-"+choice.value,label:choice.label,
        run:()=>onTreePriority?.(choice.value),
      }))},
  ]:[];
  if(bulk){
    const bulkItems:DesktopMenuEntry[]=[
       {type:"label",id:"bulk-heading",text:selectedRows.length.toLocaleString()+" selected · "+bulkEligible.toLocaleString()+" eligible for attempt"},
       {id:"inspect",label:"Show details for clicked process",icon:PanelRightOpen,run:onInspect},
       ...(historical?[{id:"trace",label:"Trace clicked process",icon:History,run:onTrace},
         {id:"inspect-live",label:"Inspect verified live process",icon:PanelRightOpen,
           disabled:!onInspectLive,disabledReason:!onInspectLive?"Exact running identity not found.":undefined,
           run:onInspectLive}] as DesktopMenuEntry[]:[]),
      ...treeActions,
      {type:"separator",id:"bulk-action-divider"},
      {id:"priority",label:"Set priority for selection…",icon:Gauge,
        disabled:!bulkMutationAvailable,disabledReason:bulkDisabledReason,
        submenu:PROCESS_PRIORITY_CHOICES.map(choice=>({
          id:"bulk-priority-"+choice.value,label:choice.label,
          run:()=>onBulkPriority?.(choice.value),
        }))},
      {id:"copy",label:"Copy selection",icon:Copy,submenu:[
        {id:"pids",label:"Process IDs",icon:Hash,run:()=>onBulkCopy?.("pid")},
        {id:"names",label:"Executable names",icon:FileText,run:()=>onBulkCopy?.("name")},
        {id:"paths",label:"Executable paths",icon:FolderOpen,run:()=>onBulkCopy?.("path")},
        {id:"snapshots",label:"Resource snapshots (TSV)",icon:ClipboardList,run:()=>onBulkCopy?.("summary")},
      ]},
      {type:"separator",id:"bulk-danger-divider"},
      {id:"end-selection",label:"End "+bulkEligible.toLocaleString()+" processes…",icon:Trash2,
        shortcut:"Del",danger:true,disabled:!bulkMutationAvailable,
        disabledReason:bulkDisabledReason,run:onBulkTerminate},
    ];
    return <DesktopContextMenu x={x} y={y} label={"Actions for "+selectedRows.length+" selected processes"}
      header={<><PanelRightOpen size={16}/><div className="task-desktop-menu-heading">
        <strong>{selectedRows.length.toLocaleString()} processes selected</strong>
        <small>{bulkEligible.toLocaleString()} non-system process targets</small>
      </div></>}
      items={bulkItems} onClose={onClose}/>;
  }
   const items:DesktopMenuEntry[]=[
     {id:"inspect",label:"Show details",icon:PanelRightOpen,shortcut:"Enter",run:onInspect},
     ...(historical?[
       {id:"trace",label:"Trace recorded identity",icon:History,run:onTrace},
       {id:"inspect-live",label:"Inspect verified live identity",icon:PanelRightOpen,
         disabled:!onInspectLive,disabledReason:!onInspectLive?"This process is no longer running with the recorded creation identity.":undefined,
         run:onInspectLive},
     ] as DesktopMenuEntry[]:[]),
    {id:"diagnostics",label:"Show diagnostic columns",icon:ClipboardList,run:onShowDiagnostics},
    ...treeActions,
    {id:"reveal",label:"Open file location",icon:FolderOpen,
       disabled:!available,disabledReason:!available?unavailableReason:undefined,
      run:onReveal},
    ...(onOpenHtmlPort&&htmlPorts.length>0?[htmlPorts.length===1?{
      id:"open-html",label:"Open local website",icon:AppWindow,
      secondary:":"+htmlPorts[0].port+(htmlPorts[0].http?.title
        ?" · "+htmlPorts[0].http.title:""),
      run:()=>onOpenHtmlPort(htmlPorts[0]),
    }:{
      id:"open-html",label:"Open local website",icon:AppWindow,
      submenu:htmlPorts.map(port=>({
        id:"open-html-"+port.port,
        label:":"+port.port+(port.http?.title?" · "+port.http.title:""),
        run:()=>onOpenHtmlPort(port),
      })),
    }] as DesktopMenuEntry[]:[]),
     {id:"ports",label:"Show listening ports",icon:Network,disabled:!onOpenPorts,
       disabledReason:!onOpenPorts?unavailableReason:undefined,run:onOpenPorts},
    {type:"separator",id:"configure-divider"},
    {id:"priority",label:"Set priority",icon:Gauge,submenu:priorityChoices,
       disabled:!available,disabledReason:!available?unavailableReason:undefined},
    {type:"separator",id:"clipboard-divider"},
    {id:"copy",label:"Copy",icon:Copy,submenu:copyItems},
    {type:"separator",id:"danger-divider"},
     {id:"end-process",label:"End process…",icon:Trash2,danger:true,shortcut:"Del",
       secondary:"Shift+Delete from the live process grid skips confirmation for one process with an exact identity.",
       disabled:!available,disabledReason:!available?unavailableReason:undefined,
      run:onTerminate},
  ];
  return <DesktopContextMenu x={x} y={y} label={"Actions for "+row.name}
    header={<><ProcessIcon executable={row.executable} name={row.name}/>
      <div className="task-desktop-menu-heading"><strong title={row.name}>{row.name}</strong>
         <small>PID {row.pid}{historicalStatus==="running"?" · Running · verified":
           historicalStatus==="ended"?" · No longer running":
           historicalStatus==="unknown"?" · Current status unknown":""}</small></div></>}
    items={items} onClose={onClose}/>;
}
