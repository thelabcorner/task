import { SearchField } from "./ui/workbench";
import {useModalInteraction} from "../hooks/use-modal-interaction";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown, ArrowUp, ArrowDownUp, Check, ClipboardCopy, Clock3, Database, Minus, CheckSquare,
  FolderOpen, Info, ListFilter, ListTree, List, Layers3, RefreshCw, Rocket, ShieldCheck, X, Plus, Pencil, Power, Trash2,
} from "lucide-react";
import { useSystemInventory, type StartupEntry } from "../hooks/use-system-inventory";
import {decorateStartupEntries,selectStartupEntries,type StartupOrder,type StartupRow,type StartupScope} from "../lib/startup-inventory";
import {buildStartupOutline,startupGroupId,visibleStartupGroups,type StartupOutline} from "../lib/startup-tree";
import {emptyStartupSelection,selectStartupNode,startupSelectionState,startupBulkTargets,startupBulkRequests,type StartupBulkAction} from "../lib/startup-selection";
import {startupExecutable} from "../lib/startup-icons";
import { useWorkspacePreference } from "../lib/workspace-preferences";
import { ScrollView } from "./scroll-view";
import { ProcessIcon } from "./process-icon";
import { ProcessTreeIndent } from "./process-tree-indent";
import { Button } from "./ui/button";
import { BusyLabel, ProgressLine, SkeletonRows, Spinner } from "./ui/workbench";
import { CompactSelect } from "./compact-select";
import { DesktopContextMenu, type DesktopMenuEntry } from "./desktop-context-menu";
import { StartupMutationDialog, type StartupChange, type StartupEditorMode } from "./startup-mutation-dialog";
import { cn } from "../lib/utils";
import "../startup-apps.css";

const SOURCES: {value: StartupScope;label: string;description: string}[] = [
  {value:"all",label:"All sources",description:"Every location reported by Windows"},
  {value:"registry",label:"Registry",description:"Run and RunOnce locations"},
  {value:"folder",label:"Startup folders",description:"User and shared startup folders"},
  {value:"scheduled",label:"Scheduled tasks",description:"Tasks triggered at boot or logon"},
  {value:"packaged",label:"Packaged apps",description:"Windows app startup tasks"},
  {value:"other",label:"Other sources",description:"Other detected startup mechanisms"},
];
const STATES=[
  {value:"all",label:"Any status"},{value:"enabled",label:"Enabled"},
  {value:"disabled",label:"Disabled"},{value:"unknown",label:"Unknown"},
] as const;
const COLUMNS: {key: StartupOrder;label: string;title: string}[] = [
  {key:"name",label:"Application",title:"Startup program"},
  {key:"status",label:"Status",title:"Startup registration state"},
  {key:"source",label:"Source",title:"Where Windows loads this startup entry"},
  {key:"command",label:"Startup command",title:"Executable and startup arguments"},
  {key:"account",label:"Account",title:"Windows account associated with this entry"},
];
const ROW_HEIGHT = 38;
const overscan = 7;
const present = (value: string) => value.trim() || "Unavailable";
const executableOf = startupExecutable;

function StartupRowView({
  node, index, active, partial, focused, treeMode, onSelect, onOpenContext, onToggleGroup, onCopy,
}: {
  node: StartupOutline;
  index: number;
  active: boolean;
  partial: boolean;
  focused: boolean;
  treeMode: boolean;
  onSelect: (id: string, event: React.MouseEvent) => void;
  onOpenContext: (id: string, x: number, y: number) => void;
  onToggleGroup: (id: string) => void;
  onCopy: (value: string) => void;
}) {
  const row = node.kind === "entry" ? node.row : null;
  const group = node.kind === "group" ? node.group : null;
  const name = row?.name ?? group!.name;
  // Group headers may summarize different commands. Their icon must come
  // from a real child's executable, not from the (possibly blank) summary.
  const executable = row ? executableOf(row.command) : group!.iconExecutable;
  const status = group?.state ?? (
    row?.statusKnown===false || row?.enabled===undefined ? "unknown" : row.enabled ? "enabled" : "disabled"
  );
  return <div role="row" data-startup-key={node.key}
    className={cn("startup-table-row", active && "is-selected", partial&&"is-partially-selected",focused&&"is-focused",group && "is-group",node.depth===1&&"is-child")}
    id={"startup-row-"+index}
    style={{ transform: `translate3d(0,${index * ROW_HEIGHT}px,0)` }}
    aria-rowindex={index+2}
    aria-level={treeMode ? node.depth+1 : undefined}
    aria-expanded={node.kind==="group" ? node.expanded : undefined}
    aria-selected={active}
    onClick={event => onSelect(node.key,event)}
    onDoubleClick={event => { if(event.ctrlKey||event.metaKey||event.shiftKey)return; if(group)onToggleGroup(group.id);else if(row?.command)onCopy(row.command); }}
    onContextMenu={event => {
      event.preventDefault();
      event.stopPropagation();
      onOpenContext(node.key,event.clientX,event.clientY);
    }}>
    <span className="startup-table-cell startup-cell-name" role="gridcell" title={name}>
      <button type="button" role="checkbox" aria-label={"Select "+name} aria-checked={partial?"mixed":active}
        tabIndex={-1} className="startup-row-check"
        onClick={event=>{event.stopPropagation();onSelect(node.key,event);}}
        onDoubleClick={event=>event.stopPropagation()}>
        {active?<Check size={11}/>:partial?<Minus size={11}/>:null}
      </button>
      {treeMode&&<ProcessTreeIndent
        depth={node.depth} guides={null} lastSibling={node.kind==="entry"?node.lastSibling:true}
        hasChildren={!!group} expanded={node.kind==="group"?node.expanded:true}
        childCount={group?.entries.length??0} rowHeight={ROW_HEIGHT}
        name={name} onToggle={()=>{if(group)onToggleGroup(group.id);}}/>}
      <ProcessIcon executable={executable} name={name}/>
      <strong>{present(name)}</strong>
      {group&&<span className="startup-group-count" title={group.entries.length+" distinct Windows registrations"}>
        {group.entries.length}</span>}
    </span>
    <span className="startup-table-cell startup-cell-status" role="gridcell">
      <span className={cn("startup-state",status)}>
        <span className="startup-state-dot"/>
        {status==="unknown"?"Unknown":status==="mixed"?"Mixed":status==="enabled"?"Enabled":"Disabled"}
      </span>
    </span>
    <span className="startup-table-cell startup-cell-source" role="gridcell" title={row?.location??"Matching application names · multiple independent registrations"}>
      <span className={cn("startup-source-symbol", row?.source.kind??"group")}>
        {group?<Layers3 size={13}/>:row!.source.kind==="folder"?<FolderOpen size={13}/>:<Database size={13}/>}
      </span>
      <span className="startup-source-copy"><strong>{group?`${group.entries.length} registrations`:row!.source.label}</strong>
        <small>{group?`${group.sourceCount} source ${group.sourceCount===1?"type":"types"}`:row!.source.detail}</small></span>
    </span>
    <span className="startup-table-cell startup-cell-command" role="gridcell" title={row?.command??group!.command}>
      {row?present(row.command):group!.command||"Multiple commands"}
    </span>
    <span className="startup-table-cell startup-cell-account" role="gridcell" title={row?.user??group!.account}>
      {row?(row.user.trim()||"—"):group!.account||`${group!.accountCount} accounts`}
    </span>
  </div>;
}

export function StartupAppsPanel() {
  const {snapshot,error,loading,refresh,nativeRuntime} = useSystemInventory<StartupEntry>("startup");
  const [query,setQuery] = useWorkspacePreference("startupQuery");
  const [reverse,setReverse] = useWorkspacePreference("startupReverse");
  const [scope,setScope] = useWorkspacePreference("startupScope");
  const [order,setOrder] = useWorkspacePreference("startupOrder");
  const [statusFilter,setStatusFilter] = useWorkspacePreference("startupState");
  const [treeMode,setTreeMode] = useWorkspacePreference("startupTreeMode");
  const [expandedGroups,setExpandedGroups] = useState<ReadonlySet<string>>(()=>new Set());
  const [filteredCollapsed,setFilteredCollapsed] = useState<ReadonlySet<string>>(()=>new Set());
  const [selection,setSelection] = useState(emptyStartupSelection);
  const [bulk,setBulk]=useState<{action:StartupBulkAction;rows:StartupRow[];skipped:number}|null>(null);
  const [batchResults,setBatchResults]=useState<{id:string;name:string;error:string}[]>([]);
  const [batchDone,setBatchDone]=useState(false);
  const [batchUnknown,setBatchUnknown]=useState(false);
  const mutationLock=useRef(false);
  const [context,setContext] = useState<{id:string;x:number;y:number}|null>(null);
  const [notice,setNotice] = useState("");
  const [editor,setEditor]=useState<{mode:StartupEditorMode;row:StartupRow|null}|null>(null);
  const [mutationError,setMutationError]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const bulkModal=useModalInteraction(Boolean(bulk),()=>setBulk(null),busy,"[data-modal-cancel]");
  const viewport = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const getScrollElement = useCallback(() => viewport.current, []);
  const estimateSize = useCallback(() => ROW_HEIGHT, []);
  const decorated = useMemo(() => decorateStartupEntries(snapshot?.entries ?? []),[snapshot]);
  const filtered = useMemo(() => selectStartupEntries(decorated,query,scope,order,reverse,statusFilter),
    [decorated,query,scope,order,reverse,statusFilter]);
  const groupIds = useMemo(()=>visibleStartupGroups(filtered),[filtered]);
  useEffect(()=>setFilteredCollapsed(new Set()),[query,scope,statusFilter]);
  // Filtering must never hide matching entries solely because an operator
  // previously collapsed their parent. When the filter clears, restore state.
  const revealMatches = Boolean(query.trim()||scope!=="all"||statusFilter!=="all");
  const rows = useMemo(()=>buildStartupOutline(filtered,treeMode,expandedGroups,revealMatches,filteredCollapsed),
    [filtered,treeMode,expandedGroups,revealMatches,filteredCollapsed]);
  const selectedRows=useMemo(()=>filtered.filter(row=>selection.ids.has(row.id)),[filtered,selection.ids]);
  const selectedIds=useMemo(()=>new Set(selectedRows.map(row=>row.id)),[selectedRows]);
  const selected=selection.focus;
  const clearSelection=useCallback(()=>{setSelection(emptyStartupSelection());setContext(null);},[]);
  const selectKey=useCallback((key:string,mode:Parameters<typeof selectStartupNode>[3]="replace")=>{
    setSelection(previous=>selectStartupNode(previous,rows,key,mode));
  },[rows]);
  const getItemKey = useCallback((index:number) => rows[index].key,[rows]);
  const virtual = useVirtualizer({
    count:rows.length,getScrollElement,estimateSize,getItemKey,overscan,
  });
  const toggleGroup=useCallback((id:string)=>{
    if (revealMatches) setFilteredCollapsed(previous=>{
      const next=new Set(previous);
      if(next.has(id))next.delete(id);else next.add(id);
      return next;
    });
    else setExpandedGroups(previous=>{
      const next=new Set(previous);
      if(next.has(id))next.delete(id);
      else next.add(id);
      return next;
    });
    if(rows.some(node=>node.key===id && node.kind==="group" && node.expanded)){
      const leaf=filtered.find(row=>row.id===selected);
      if(leaf&&startupGroupId(leaf.name)===id)setSelection(previous=>({...previous,focus:id,anchor:id,rangeBase:undefined}));
    }
  },[filtered,revealMatches,rows,selected]);
  useEffect(()=>{
    const visible=selectedRows;
    if(visible.length!==selection.ids.size){
      setSelection(previous=>({...previous,ids:new Set(visible.map(row=>row.id)),rangeBase:undefined}));
    }
    if(!selected || rows.some(node=>node.key===selected))return;
    // A selected native entry can become hidden when its group collapses.
    // Promote selection to the matching visible parent; if it was filtered
    // out completely, clear it rather than displaying stale details.
    const leaf=filtered.find(row=>row.id===selected);
    const parent=leaf?startupGroupId(leaf.name):null;
    const next=parent&&rows.some(node=>node.key===parent)?parent:null;
    setSelection(previous=>({...previous,focus:next,anchor:next,rangeBase:undefined}));
  },[selected,rows,filtered,selectedRows,selection.ids.size]);
  const selectedNode=rows.find(node=>node.key===selected);
  const selectedGroup=selectedNode?.kind==="group"&&startupSelectionState(selectedNode,selectedIds)==="all"&&selectedRows.length===selectedNode.group.entries.length?selectedNode.group:null;
  const selectedRow = selectedRows.length===1?selectedRows[0]:null;
  const multi=selectedRows.length>1;
  const contextualNode = context ? rows.find(node => node.key === context.id) : null;
  const contextualGroup = contextualNode?.kind==="group" ? contextualNode.group : null;
  const contextualRow = contextualNode?.kind==="entry" ? contextualNode.row : null;
  const counts = useMemo(() => {
    let registry=0,folder=0,scheduled=0,disabled=0,other=0;
    const locations = new Set<string>();
    for(const row of decorated){
      locations.add(row.location);
      if(row.source.kind==="registry") registry++;
      else if(row.source.kind==="folder") folder++;
      else if(row.source.kind==="scheduled") scheduled++;
      else other++;
      if(row.statusKnown!==false&&row.enabled===false)disabled++;
    }
    return {registry,folder,scheduled,disabled,other,locations:locations.size};
  },[decorated]);
  const openEditor=useCallback((mode:StartupEditorMode,row:StartupRow|null=null)=>{
    setEditor({mode,row});setMutationError(null);setContext(null);
  },[]);
  const change=useCallback(async(request:StartupChange)=>{
    if(mutationLock.current||!nativeRuntime)return;
    mutationLock.current=true;
    setBusy(true);setMutationError(null);setNotice("");
    try {
      await invoke("change_startup_entry",{change:request});
      await refresh(true);
      if(request.action==="delete")clearSelection();
      setEditor(null);setContext(null);
      setNotice(request.action==="delete"?"Startup entry removed":
        request.action==="toggle"?"Startup state updated":"Startup entry saved");
    }catch(cause){
      const message=String(cause);
      if(editor)setMutationError(message);
      else setNotice("Change failed: "+message);
    }finally{mutationLock.current=false;setBusy(false);}
  },[nativeRuntime,refresh,editor,clearSelection]);
  const toggle=useCallback((row:StartupRow)=>{
    if(busy||!row.canToggle)return;
    void change({action:"toggle",id:row.id,expectedCommand:row.command,
      expectedEnabled:row.enabled});
  },[busy,change]);
  const copy = useCallback(async(value:string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice("Copied to clipboard");
    } catch {
      setNotice("Clipboard unavailable");
    }
  },[]);
  const select = useCallback((id:string,event:React.MouseEvent) => {
    viewport.current?.focus({preventScroll:true});
    const checkbox=event.target instanceof Element&&!!event.target.closest(".startup-row-check");
    selectKey(id,event.shiftKey?(event.ctrlKey||event.metaKey?"addRange":"range"):event.ctrlKey||event.metaKey||checkbox?"toggle":"replace");
    setNotice("");
  },[selectKey]);
  const contextAt = useCallback((id:string,x:number,y:number) =>{
    selectKey(id,"context");
    setContext({id,x,y});
  },[selectKey]);
  const beginBulk=useCallback((action:StartupBulkAction)=>{
    const targets=startupBulkTargets(selectedRows,action);
    if(!nativeRuntime||mutationLock.current||!targets.length)return;
    setContext(null);setBatchResults([]);setBatchDone(false);setBatchUnknown(false);
    setBulk({action,rows:targets,skipped:selectedRows.length-targets.length});
  },[selectedRows,nativeRuntime]);
  const executeBulk=useCallback(async()=>{
    if(!bulk||mutationLock.current||!nativeRuntime)return;
    mutationLock.current=true;setBusy(true);setNotice("");
    try{
      const requests=startupBulkRequests(bulk.rows,bulk.action);
      const results=await invoke<{id:string;error:string|null}[]>("change_startup_entries",{changes:requests});
      const byId=new Map(results.map(result=>[result.id,result]));
      const failures=bulk.rows.flatMap(row=>{
        const result=byId.get(row.id);
        return !result||result.error!==null?[{id:row.id,name:row.name,error:result?.error??"No result returned"}]:[];
      });
      setBatchResults(failures);setBatchDone(true);
      setNotice(failures.length?"Change failed: "+failures.length+" of "+requests.length+" entries; review results":requests.length+" startup entries updated");
      if(bulk.action==="delete"){
        const failedIds=new Set(failures.map(row=>row.id));
        setSelection(previous=>({...previous,ids:new Set([...previous.ids].filter(id=>!byId.has(id)||failedIds.has(id))),rangeBase:undefined}));
      }
    }catch(cause){
      setBatchUnknown(true);
      setBatchResults(bulk.rows.map(row=>({id:row.id,name:row.name,error:String(cause)})));setBatchDone(true);
      setNotice("Change failed: "+String(cause));
    }finally{
      try{await refresh(true);}finally{mutationLock.current=false;setBusy(false);}
    }
  },[bulk,nativeRuntime,refresh]);
  const setSort = useCallback((key:StartupOrder) => {
    if(order===key) setReverse(value=>!value);
    else {setOrder(key);setReverse(false);}
  },[order,setReverse]);
  const onGridKey = (event:React.KeyboardEvent<HTMLDivElement>) => {
    if(event.defaultPrevented||event.nativeEvent.isComposing)return;
    if(event.target instanceof HTMLElement && event.target.closest("input,textarea")) return;
    if(event.key==="Escape"){
      if(selectedRows.length){clearSelection();event.preventDefault();}
      return;
    }
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="a"){
      event.preventDefault();setSelection({ids:new Set(filtered.map(row=>row.id)),focus:rows[0]?.key??null,anchor:rows[0]?.key??null});return;
    }
    if(event.key===" "&&selected){event.preventDefault();selectKey(selected,"toggle");return;}
    if((event.key==="ContextMenu"||(event.shiftKey&&event.key==="F10"))&&selected){
      event.preventDefault();const row=viewport.current?.querySelector(".is-focused");const rect=row?.getBoundingClientRect()??viewport.current?.getBoundingClientRect();
      if(rect)contextAt(selected,rect.left+24,rect.top+Math.min(20,rect.height));return;
    }
    if(!["ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Home","End"].includes(event.key) || rows.length===0)return;
    event.preventDefault();
    const current = rows.findIndex(row=>row.key===selected);
    if(treeMode && current>=0 && (event.key==="ArrowRight"||event.key==="ArrowLeft")){
      const node=rows[current];
      if(node.kind==="group"){
        if(event.key==="ArrowRight"&&!node.expanded)toggleGroup(node.group.id);
        else if(event.key==="ArrowLeft"&&node.expanded)toggleGroup(node.group.id);
        else if(event.key==="ArrowRight"&&node.expanded&&current+1<rows.length)
          selectKey(rows[current+1].key);
      }else if(event.key==="ArrowLeft"&&node.parentKey){
        selectKey(node.parentKey,"focus");
        virtual.scrollToIndex(Math.max(0,rows.findIndex(item=>item.key===node.parentKey)),{align:"auto"});
      }
      return;
    }
    if(event.key==="ArrowRight"||event.key==="ArrowLeft")return;
    const next = event.key==="Home" ? 0 : event.key==="End" ? rows.length-1
      : event.key==="ArrowUp" ? Math.max(0,current<0?0:current-1)
      : Math.min(rows.length-1,current+1);
    selectKey(rows[next].key,event.shiftKey?(event.ctrlKey||event.metaKey?"addRange":"range"):event.ctrlKey||event.metaKey?"focus":"replace");
    virtual.scrollToIndex(next,{align:"auto"});
  };
  const [enableCount,disableCount,deleteCount]=useMemo(()=>[
    startupBulkTargets(selectedRows,"enable").length,
    startupBulkTargets(selectedRows,"disable").length,
    startupBulkTargets(selectedRows,"delete").length,
  ],[selectedRows]);
  const detailsText=()=>selectedRows.map(row=>[row.name,row.statusKnown===false||row.enabled===undefined?"Unknown":row.enabled?"Enabled":"Disabled",row.source.label,row.location,row.user,row.command].join("\t")).join("\n");
  const entries:DesktopMenuEntry[] = multi ? [
    {type:"label",id:"bulk-title",text:selectedRows.length+" startup registrations selected"},
    ...(contextualGroup?[{id:"expand",label:contextualNode?.kind==="group"&&contextualNode.expanded?"Collapse registrations":"Expand registrations",icon:ListTree,run:()=>toggleGroup(contextualGroup.id)}]:[]),
    {id:"bulk-enable",label:"Enable "+enableCount+" eligible",icon:Power,disabled:busy||!nativeRuntime||!enableCount,run:()=>beginBulk("enable")},
    {id:"bulk-disable",label:"Disable "+disableCount+" eligible",icon:Power,disabled:busy||!nativeRuntime||!disableCount,run:()=>beginBulk("disable")},
    {type:"separator",id:"bulk-copy-divider"},
    {id:"bulk-copy",label:"Copy",icon:ClipboardCopy,submenu:[
      {id:"bulk-commands",label:"Startup commands",run:()=>{void copy(selectedRows.map(row=>row.command).filter(Boolean).join("\n"));}},
      {id:"bulk-names",label:"Application names",run:()=>{void copy(selectedRows.map(row=>row.name).join("\n"));}},
      {id:"bulk-details",label:"All properties",run:()=>{void copy(detailsText());}},
    ]},
    {type:"separator",id:"bulk-danger-divider"},
    {id:"bulk-delete",label:"Delete "+deleteCount+" eligible…",icon:Trash2,danger:true,disabled:busy||!nativeRuntime||!deleteCount,run:()=>beginBulk("delete")},
    {id:"bulk-clear",label:"Clear selection",icon:X,run:clearSelection},
  ] : contextualGroup ? [
    {type:"label",id:"group-title",text:`${contextualGroup.entries.length} separate startup registrations`},
    {id:"expand",label:contextualNode?.kind==="group"&&contextualNode.expanded?"Collapse registrations":"Expand registrations",
      icon:ListTree,run:()=>toggleGroup(contextualGroup.id)},
    {id:"copy-registrations",label:"Copy registration details",icon:ClipboardCopy,
      run:()=>{void copy(contextualGroup.entries.map(row=>
        [row.name,row.enabled===undefined||row.statusKnown===false?"Unknown":row.enabled?"Enabled":"Disabled",
          row.source.label,row.location,row.user,row.command].join("\t")).join("\n"));}},
    {id:"copy-name",label:"Copy application name",icon:ClipboardCopy,
      run:()=>{void copy(contextualGroup.name);}},
  ] : contextualRow ? [
    {type:"label",id:"item-title",text:"Startup item"},
    {id:"toggle",label:contextualRow.enabled?"Disable startup":"Enable startup",icon:Power,
      disabled:busy||!contextualRow.canToggle,run:()=>toggle(contextualRow)},
    {id:"edit",label:"Edit startup entry…",icon:Pencil,
      disabled:busy||!contextualRow.canEdit,run:()=>openEditor("update",contextualRow)},
    {type:"separator",id:"manage-divider"},
    {id:"copy",label:"Copy",icon:ClipboardCopy,submenu:[
      {id:"command",label:"Startup command",disabled:!contextualRow.command,
        run:()=>{void copy(contextualRow.command);}},
      {id:"name",label:"Application name",run:()=>{void copy(contextualRow.name);}},
      {id:"source",label:"Full source location",disabled:!contextualRow.location,
        run:()=>{void copy(contextualRow.location);}},
      {id:"account",label:"Account",disabled:!contextualRow.user,
        run:()=>{void copy(contextualRow.user);}},
    ]},
    {id:"copy-details",label:"Copy all properties",icon:ClipboardCopy,
      run:()=>{void copy([contextualRow.name,contextualRow.source.label,
        contextualRow.location,contextualRow.user,contextualRow.command].join("\t"));}},
    {type:"separator",id:"danger-divider"},
    {id:"delete",label:"Delete startup entry…",icon:Trash2,danger:true,
      disabled:busy||!contextualRow.canDelete,run:()=>openEditor("delete",contextualRow)},
  ] : [];
  const info = !nativeRuntime
    ? "Native Windows startup inventory is unavailable in browser preview."
    : error || snapshot?.message;
  return <section className="startup-workspace" aria-label="Startup applications">
    <header className="startup-heading" aria-busy={loading||undefined}>
      <div className="startup-heading-name">
        <span className="startup-heading-icon"><Rocket size={17} strokeWidth={1.75}/></span>
        <div><h2>Startup apps</h2>
          <p>Registry · Startup folders · Logon tasks</p>
        </div>
      </div>
      <div className="startup-heading-actions">
        {loading
          ? <BusyLabel className="startup-health">Scanning startup entries</BusyLabel>
          : <span className={cn("startup-health",snapshot?.status==="ready"&&!snapshot.message&&"ready")}
            title={snapshot?.message ?? "On-demand Windows startup inventory"}>
            <span className="startup-health-dot"/>
            {snapshot?.status==="ready" ? snapshot.message?"Partial inventory":"Inventory ready" : "Unavailable"}
          </span>}
        <Button size="sm" variant="secondary" disabled={!nativeRuntime||busy}
          onClick={()=>openEditor("create")} title="Register a new Windows startup command"><Plus size={13}/> Add startup</Button>
         <Button size="sm" variant="ghost" disabled={loading||busy||!nativeRuntime}
          aria-label="Refresh startup apps" title="Rescan startup entries"
          aria-busy={loading||undefined}
          onClick={()=>{void refresh(true);}}>{loading?<Spinner size={13}/>:<RefreshCw size={13}/>} Refresh</Button>
      </div>
      {loading&&snapshot&&<ProgressLine overlay label="Scanning startup entries"/>}
    </header>
    <div className="startup-facts" aria-label="Inventory summary">
      <span><strong>{decorated.length.toLocaleString()}</strong> entries</span>
      <span className="startup-facts-divider"/>
      <span><strong>{counts.registry}</strong> registry</span>
      <span><strong>{counts.folder}</strong> folders</span>
      <span><strong>{counts.scheduled}</strong> tasks</span>
      <span><strong>{counts.disabled}</strong> disabled</span>
      {counts.other>0&&<span><strong>{counts.other}</strong> other</span>}
      <span className="startup-facts-spacer"/>
      <span title="Windows permissions determine which startup sources you can change">
        <ShieldCheck size={12}/> Source-aware controls</span>
    </div>
    {snapshot?.message&&snapshot.status==="ready"&&<div className="startup-coverage-notice" role="status">
      <Info size={13}/><span>{snapshot.message}</span>
    </div>}
    <div className="startup-controls">
      <SearchField className="startup-search" label="Search startup apps"
        suggestions={offer => filtered.forEach(row => {
          offer(row.name, "App", row.source.label, executableOf(row.command));
          offer(row.source.label, "Source");
          offer(row.user, "Account");
        })}
        placeholder="Filter apps, commands, sources or accounts" searchType="search" inputRef={searchRef} clearLabel="Clear startup search" value={query} onChange={setQuery}/>
      <CompactSelect ariaLabel="Startup source" value={scope} options={SOURCES}
        onChange={setScope}/>
      <CompactSelect ariaLabel="Startup status" value={statusFilter} options={STATES}
        onChange={setStatusFilter}/>
      <div className="startup-tree-controls" role="group" aria-label="Startup listing layout">
        <Button size="icon-sm" variant={treeMode?"secondary":"ghost"}
          aria-label="Group startup registrations" aria-pressed={treeMode}
          title="Group registrations by matching application name"
          onClick={()=>setTreeMode(true)}><ListTree size={14}/></Button>
        <Button size="icon-sm" variant={!treeMode?"secondary":"ghost"}
          aria-label="Flat startup list" aria-pressed={!treeMode}
          title="Show every individual startup registration"
          onClick={()=>setTreeMode(false)}><List size={14}/></Button>
      </div>
      {treeMode&&groupIds.length>0&&<div className="startup-expand-controls">
        <Button variant="ghost" size="sm" onClick={()=>{
          setExpandedGroups(new Set(groupIds));setFilteredCollapsed(new Set());
        }}>Expand all</Button>
        <Button variant="ghost" size="sm" onClick={()=>{
          setExpandedGroups(new Set());setFilteredCollapsed(new Set(groupIds));
        }}>Collapse all</Button>
      </div>}
      <span className="startup-result-count" title={rows.length.toLocaleString()+" visible tree rows"}>
        {filtered.length.toLocaleString()} shown</span>
      <Button variant="ghost" size="icon-sm" aria-label={selectedRows.length===filtered.length&&filtered.length?"Clear selection":"Select all filtered startup registrations"}
        title="Select all filtered registrations (Ctrl+A)" disabled={!filtered.length||busy}
        onClick={()=>{if(selectedRows.length===filtered.length)clearSelection();else setSelection({ids:new Set(filtered.map(row=>row.id)),focus:rows[0]?.key??null,anchor:rows[0]?.key??null});}}><CheckSquare size={14}/></Button>
    </div>
    <ScrollView axis="horizontal" className="startup-hscroll"
      viewportClassName="startup-hviewport" label="Scroll startup app columns">
      <div className="startup-sheet">
        <div className="startup-table-head" role="row">
          {COLUMNS.map(column=><button type="button" role="columnheader" key={column.key}
            className={cn("startup-column-heading",order===column.key&&"sorted")}
            title={"Sort by "+column.title}
            aria-sort={order===column.key?(reverse?"descending":"ascending"):"none"}
            onClick={()=>setSort(column.key)}>
            <span>{column.label}</span>
            {order===column.key
              ? reverse?<ArrowDown size={12}/>:<ArrowUp size={12}/>
              :<ArrowDownUp size={11} className="startup-sort-idle"/>}
          </button>)}
        </div>
        <ScrollView axis="vertical" className="startup-vscroll"
          viewportClassName="startup-viewport" viewportRef={viewport}
           viewportTabIndex={0} viewportRole={treeMode?"treegrid":"grid"} viewportOnKeyDown={onGridKey}
           viewportMultiSelectable
           viewportActiveDescendant={virtual.getVirtualItems().some(item=>rows[item.index].key===selected)?"startup-row-"+rows.findIndex(row=>row.key===selected):undefined}
          label="Scroll startup apps" contentSizeKey={virtual.getTotalSize()}> 
          <div className="startup-table-content" role="rowgroup"
            aria-label="Windows startup applications" aria-rowcount={rows.length}
            style={{height:virtual.getTotalSize()}}>
            {virtual.getVirtualItems().map(item=><StartupRowView
              key={item.key} node={rows[item.index]} index={item.index} treeMode={treeMode}
               active={startupSelectionState(rows[item.index],selectedIds)==="all"}
               partial={startupSelectionState(rows[item.index],selectedIds)==="partial"}
               focused={selected===rows[item.index].key}
              onSelect={select} onOpenContext={contextAt} onToggleGroup={toggleGroup}
              onCopy={value=>{void copy(value);}}/>)}
            {rows.length===0 && (loading && !snapshot
              ? <SkeletonRows className="startup-skeleton" rows={10} rowHeight={ROW_HEIGHT} left
                columns="minmax(230px,1.15fr) minmax(105px,.43fr) minmax(162px,.77fr) minmax(290px,1.48fr) minmax(170px,.72fr)"
                label="Scanning startup entries"/>
              : <div className="startup-empty">
              <ListFilter size={20} strokeWidth={1.5}/>
              <strong>{snapshot?.status==="unavailable" ||
                !nativeRuntime ? "Windows inventory unavailable" :
                query.trim()||scope!=="all"?"No matching startup entries":"No startup entries found"}</strong>
              <span>{info || (query||scope!=="all"
                ?"Clear the filter or choose All sources to see more entries."
                :"Windows has not reported any startup commands.")}</span>
              {(query||scope!=="all"||statusFilter!=="all")&&<Button variant="secondary" size="sm"
                onClick={()=>{setQuery("");setScope("all");setStatusFilter("all");}}>Clear filters</Button>}
            </div>)}
          </div>
        </ScrollView>
      </div>
    </ScrollView>
     {multi&&<div className="startup-detail startup-bulk-detail" aria-label={selectedGroup?"Selected startup group":"Selected startup registrations"}>
       <div className="startup-detail-title">
         <div className="startup-detail-identity">{selectedGroup?<ProcessIcon executable={selectedGroup.iconExecutable} name={selectedGroup.name}/>:<span className="startup-bulk-symbol"><Layers3 size={17}/></span>}<div>
           <strong>{selectedRows.length.toLocaleString()} registrations selected</strong>
           <small>{enableCount} can enable · {disableCount} can disable · {deleteCount} can delete</small>
         </div></div>
         <div className="startup-detail-actions">
           <Button size="sm" variant="secondary" disabled={busy||!nativeRuntime||!enableCount} onClick={()=>beginBulk("enable")}><Power size={13}/> Enable <span className="startup-action-count">{enableCount}</span></Button>
           <Button size="sm" variant="secondary" disabled={busy||!nativeRuntime||!disableCount} onClick={()=>beginBulk("disable")}><Power size={13}/> Disable <span className="startup-action-count">{disableCount}</span></Button>
           <Button size="sm" variant="ghost" disabled={busy||!nativeRuntime||!deleteCount} onClick={()=>beginBulk("delete")}><Trash2 size={13}/> Delete</Button>
           <Button size="sm" variant="ghost" onClick={()=>{void copy(detailsText());}}><ClipboardCopy size={13}/> Copy details</Button>
           <Button size="icon-sm" variant="ghost" aria-label="Clear startup selection" onClick={clearSelection}><X size={14}/></Button>
         </div>
       </div>
       <div className="startup-bulk-hint"><span>Ctrl+click to toggle · Shift+click to select a range · Ctrl+A to select all filtered registrations</span>
         {selectedGroup&&<Button size="sm" variant="ghost" onClick={()=>toggleGroup(selectedGroup.id)}><ListTree size={13}/>{selectedNode?.kind==="group"&&selectedNode.expanded?"Collapse":"Expand"} registrations</Button>}</div>
     </div>}
     {!multi&&selectedGroup&&<div className="startup-detail" aria-label="Selected startup group">
      <div className="startup-detail-title">
        <div className="startup-detail-identity">
          <ProcessIcon executable={selectedGroup.iconExecutable} name={selectedGroup.name}/>
          <div><strong>{selectedGroup.name}</strong>
            <small>{selectedGroup.entries.length} independent startup registrations · Grouped by matching name</small></div>
        </div>
        <div className="startup-detail-actions">
          <Button size="sm" variant="secondary" onClick={()=>toggleGroup(selectedGroup.id)}>
            <ListTree size={13}/>{selectedNode?.kind==="group"&&selectedNode.expanded?"Collapse":"Expand"} registrations</Button>
          <Button size="sm" variant="ghost" onClick={()=>{void copy(selectedGroup.entries.map(row=>
            [row.name,row.source.label,row.location,row.user,row.command].join("\t")).join("\n"));}}>
            <ClipboardCopy size={13}/> Copy registrations</Button>
          <Button size="icon-sm" variant="ghost" aria-label="Close startup details"
             onClick={clearSelection}><X size={14}/></Button>
        </div>
      </div>
      <div className="startup-detail-fields">
        <div><span>Registrations</span><strong>{selectedGroup.entries.length}</strong></div>
        <div><span>Startup state</span><strong>{selectedGroup.state==="mixed"?"Mixed states":
          selectedGroup.state==="unknown"?"Unknown":
          selectedGroup.state==="enabled"?"All enabled":"All disabled"}</strong></div>
        <div><span>Accounts</span><strong>{selectedGroup.accountCount}</strong></div>
      </div>
    </div>}
    {selectedRow&&<div className="startup-detail" aria-label="Selected startup entry">
      <div className="startup-detail-title">
        <div className="startup-detail-identity">
          <ProcessIcon executable={executableOf(selectedRow.command)} name={selectedRow.name}/>
          <div><strong>{selectedRow.name}</strong>
            <small>{selectedRow.source.label} · {selectedRow.source.detail}</small></div>
        </div>
        <div className="startup-detail-actions">
          <Button size="sm" variant="secondary" className="startup-toggle-busy" aria-busy={busy||undefined}
            disabled={!selectedRow.canToggle||busy}
            onClick={()=>toggle(selectedRow)}>{busy?<Spinner size={13}/>:<Power size={13}/>}{selectedRow.enabled?"Disable":"Enable"}</Button>
          <Button size="sm" variant="ghost" disabled={!selectedRow.canEdit||busy}
            onClick={()=>openEditor("update",selectedRow)}><Pencil size={13}/> Edit</Button>
          <Button size="sm" variant="ghost" disabled={!selectedRow.canDelete||busy}
            onClick={()=>openEditor("delete",selectedRow)}><Trash2 size={13}/> Delete</Button>
          <Button size="sm" variant="ghost" disabled={!selectedRow.command}
            onClick={()=>{void copy(selectedRow.command);}}><ClipboardCopy size={13}/> Copy command</Button>
          <Button size="icon-sm" variant="ghost" aria-label="Close startup details"
             title="Close details" onClick={clearSelection}><X size={14}/></Button>
        </div>
      </div>
      <div className="startup-detail-fields">
        <div><span>Launch command</span><code title={selectedRow.command}>{present(selectedRow.command)}</code></div>
        <div><span>Registry / folder location</span><code title={selectedRow.location}>{present(selectedRow.location)}</code></div>
        <div><span>Account</span><strong title={selectedRow.user}>{selectedRow.user||"Unavailable"}</strong></div>
      </div>
    </div>}
    <footer className="startup-footer">
      <span>{snapshot?.truncated?"Results capped at 20,000 · ":""}{filtered.length.toLocaleString()} of {decorated.length.toLocaleString()} registrations
        {notice&&<span className={cn("startup-copy-notice",notice.startsWith("Change failed:")&&"is-error")}
          title={notice}>{notice.startsWith("Change failed:")?<X size={12}/>:<Check size={12}/>}{notice}</span>}
      </span>
      <span className="startup-footer-note" title="Registry 32/64-bit views, Startup folders and scheduled logon/boot tasks are queried. Packaged tasks and inaccessible user/policy sources may require Windows settings.">
        <Info size={12}/> Packaged and policy-managed entries may require Windows Settings</span>
      <span className="startup-footer-time"><Clock3 size={12}/>
        {snapshot?.capturedAt?new Date(snapshot.capturedAt).toLocaleTimeString():"Not scanned"}
        {snapshot?.elapsedMs!==undefined?" · "+snapshot.elapsedMs+" ms":""}</span>
    </footer>
    {context&&(contextualRow||contextualGroup)&&<DesktopContextMenu x={context.x} y={context.y}
       label={multi&&!selectedGroup?"Startup actions for selected registrations":"Startup actions for "+(contextualRow?.name??contextualGroup?.name)}
      items={entries} onClose={()=>setContext(null)}/>}
     {editor&&<StartupMutationDialog key={editor.mode+":"+(editor.row?.id??"new")}
      mode={editor.mode} row={editor.row} busy={busy} error={mutationError}
       onClose={()=>{setEditor(null);setMutationError(null);}} onSubmit={request=>{void change(request);}}/>}
     {bulk&&<div className="startup-modal-backdrop" role="presentation">
       <section ref={bulkModal} tabIndex={-1} aria-busy={busy||undefined} className="startup-editor startup-bulk-editor" role="dialog" aria-modal="true" aria-label={batchDone?"Bulk operation results":"Confirm bulk startup change"}
         onKeyDown={event=>{if(event.key==="Escape"&&!busy){event.stopPropagation();setBulk(null);}}}>
         <header className="startup-editor-heading"><div><strong>{batchDone?"Bulk operation results":(bulk.action==="enable"?"Enable":bulk.action==="disable"?"Disable":"Delete")+" "+bulk.rows.length+" startup registrations"}</strong>
           <small>{batchDone?batchUnknown?"Outcome could not be confirmed · inventory refreshed":batchResults.length+" failed · "+(bulk.rows.length-batchResults.length)+" succeeded":bulk.skipped+" selected entries will be skipped (already in requested state or unsupported)"}</small></div>
           <Button size="icon-sm" variant="ghost" aria-label="Close bulk dialog" disabled={busy} onClick={()=>setBulk(null)}><X size={14}/></Button>
         </header>
         {!batchDone&&bulk.action==="delete"&&<p className="startup-editor-hint">This permanently removes startup registrations, not the applications. Successful removals cannot be automatically undone.</p>}
         <div className="startup-bulk-list" role="list">
           {batchDone?batchResults.length?batchResults.slice(0,100).map(row=><div key={row.id} role="listitem"><strong>{row.name}</strong><small>{row.error}</small></div>):<p>All requested changes succeeded.</p>:
             bulk.rows.slice(0,100).map(row=><div key={row.id} role="listitem"><strong>{row.name}</strong><small title={row.location}>{row.source.label} · {row.location}</small></div>)}
           {(batchDone?batchResults.length:bulk.rows.length)>100&&<p>Showing first 100 · {(batchDone?batchResults.length:bulk.rows.length)-100} more</p>}
         </div>
         <footer className="startup-editor-actions">
           <Button variant="ghost" disabled={busy} onClick={()=>{void copy(batchDone?batchResults.map(row=>[row.name,row.error].join("\t")).join("\n"):bulk.rows.map(row=>[row.name,row.location,row.command].join("\t")).join("\n"));}}><ClipboardCopy size={13}/> Copy {batchDone?"errors":"targets"}</Button>
           <Button variant="ghost" data-modal-cancel disabled={busy} onClick={()=>setBulk(null)}>{batchDone?"Done":"Cancel"}</Button>
           {!batchDone&&<Button variant={bulk.action==="delete"?"destructive":"default"} disabled={busy} onClick={()=>{void executeBulk();}}>{busy?<Spinner size={13}/>:bulk.action==="delete"?<Trash2 size={13}/>:<Power size={13}/>}
             {busy?"Applying changes…":(bulk.action==="enable"?"Enable":bulk.action==="disable"?"Disable":"Delete")+" "+bulk.rows.length}</Button>}
         </footer>
       </section>
     </div>}
  </section>;
}
