import { SearchField } from "./ui/workbench";
import {memo,useCallback,useEffect,useMemo,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {useTableVirtualRows} from "../hooks/use-table-virtual-rows";
import {useTableColumnInteractions} from "../hooks/use-table-column-interactions";
import {Check,ChevronRight,Clipboard,Columns3,Info,ListFilter,
  Pause,Play,RefreshCw,RotateCcw,ServerCog,Settings2,Square, X} from "lucide-react";
import {useSystemInventory,type ServiceEntry} from "../hooks/use-system-inventory";
import {useWorkspacePreference} from "../lib/workspace-preferences";
import {DEFAULT_SERVICE_COLUMNS,SERVICE_COLUMN_DEFS,moveServiceColumn,
  serviceVisible,toggleServiceColumn,type ServiceColumn,type ServiceSort} from "../lib/services-columns";

import {cn} from "../lib/utils";
import {ScrollView} from "./scroll-view";
import {VirtualTableRows} from "./table-virtual-rows";
import {TableColumnHeader} from "./table-column-header";
import {ProcessIcon} from "./process-icon";
import {Button} from "./ui/button";
import {BusyLabel,ProgressLine,Spinner,SkeletonRows} from "./ui/workbench";
import {DesktopContextMenu,type DesktopMenuEntry} from "./desktop-context-menu";
import {CompactSelect} from "./compact-select";
import {useWorkspaceSelection} from "../hooks/use-workspace-selection";
import {useModalInteraction} from "../hooks/use-modal-interaction";
import {executeWorkspaceBatch,batchSummary,type WorkspaceBatchResult} from "../lib/workspace-batch";
import {WorkspaceSelectionBar,WorkspaceSelectionCheck} from "./workspace-selection-bar";
import "./services-workspace.css";

type ServiceAction="start"|"stop"|"restart"|"pause"|"continue"|"startMode";
type Detail={name:string;description:string|null;binaryPath:string|null;serviceAccount:string|null;
  loadOrderGroup:string|null;startMode:string;processModel:string};
const FILTERS=[
  {value:"all",label:"All services"},
  {value:"running",label:"Running"},
  {value:"stopped",label:"Stopped"},
  {value:"automatic",label:"Automatic"},
  {value:"disabled",label:"Disabled"},
] as const;
const MODES=[{value:"Auto",label:"Automatic"},{value:"Manual",label:"Manual"},
  {value:"Disabled",label:"Disabled"}] as const;
const defs=Object.fromEntries(SERVICE_COLUMN_DEFS.map(v=>[v.key,v])) as
  Record<ServiceColumn,(typeof SERVICE_COLUMN_DEFS)[number]>;
const canStart=(r:ServiceEntry)=>r.state==="Stopped"&&r.startMode!=="Disabled";
const canStop=(r:ServiceEntry)=>["Running","Paused"].includes(r.state)&&r.canStop;
const isPending=(r:ServiceEntry)=>r.state.toLowerCase().includes("pending");
const eligible=(r:ServiceEntry,a:ServiceAction)=>a==="start"?canStart(r):a==="stop"||a==="restart"?canStop(r):
  a==="pause"?r.state==="Running"&&r.canPauseContinue===true:a==="continue"?r.state==="Paused"&&r.canPauseContinue===true:
  !isPending(r)&&["Auto","Manual","Disabled"].includes(r.startMode);
const serviceKey=(r:ServiceEntry)=>r.name;
const serviceDetails=(rows:readonly ServiceEntry[])=>rows.map(r=>[r.name,r.displayName,r.state,r.startMode,r.processId??"",r.executable??""].join("\t")).join("\n");
const pitch=30;
const commandPath=(command:string|null)=>{
  if(!command)return null;
  const a=/^\s*"([^"]+\.exe)"/i.exec(command);
  const b=/^\s*([a-z]:\\.*?\.exe)(?:\s|$)/i.exec(command);
  return a?.[1]??b?.[1]??null;
};
function tracks(cols:readonly ServiceColumn[], widths:Partial<Record<ServiceColumn,number>>):string{
  return cols.map(k=>(widths[k]??defs[k].width)+"px").join(" ");
}
function minWidth(cols:readonly ServiceColumn[], widths:Partial<Record<ServiceColumn,number>>):number{
  return cols.reduce((total,key)=>total+(widths[key]??defs[key].width),0)+32;
}
function ServiceRow({row,index,offset,columns,selected,focused,onSelect,onContext,onInspect}:{
  row:ServiceEntry;index:number;offset:number;columns:readonly ServiceColumn[];selected:boolean;focused:boolean;
   onSelect:(name:string,event:React.MouseEvent,toggle?:boolean)=>void;onContext:(name:string,x:number,y:number)=>void;
  onInspect:(pid:number)=>void;
}) {
  return <div role="row" id={"service-row-"+row.name} aria-rowindex={index+2}
    aria-selected={selected} className={cn("process-row services-row",selected&&"selected",focused&&"workspace-row-focused")}
    style={{transform:"translate3d(0,"+offset+"px,0)"}} data-service={row.name}
    title={row.description??row.displayName}
     onClick={e=>onSelect(row.name,e)} onDoubleClick={e=>{if(!e.ctrlKey&&!e.shiftKey&&!e.metaKey&&row.processId)onInspect(row.processId);}}
     onContextMenu={e=>{e.preventDefault();e.stopPropagation();onContext(row.name,e.clientX,e.clientY);}}>
    <div className="process-columns services-row-cells">
      {columns.map(key=>{
        switch(key){
           case "name":return <div key={key} role="gridcell" className="process-cell process-cell-name">
             <WorkspaceSelectionCheck checked={selected} label={row.displayName||row.name} onClick={e=>onSelect(row.name,e,true)}/>
            <ProcessIcon executable={commandPath(row.executable)} name={row.displayName||row.name}/>
            <span className="process-identity"><strong className="process-primary">{row.displayName||row.name}</strong>
              <span className="process-secondary">{row.name}</span></span></div>;
          case "state":return <div key={key} role="gridcell" className="process-cell services-cell-status">
            <i className={cn("services-dot",row.state==="Running"&&"on",row.state==="Paused"&&"paused",
              isPending(row)&&"pending")}/>{row.state}</div>;
          case "startMode":return <div key={key} role="gridcell" className="process-cell services-muted">{row.startMode}</div>;
          case "processId":return <div key={key} role="gridcell" className="process-cell col-numeric">{row.processId??"—"}</div>;
          case "executable":return <div key={key} role="gridcell" className="process-cell services-muted services-mono"
            title={row.executable??"Path unavailable"}>{row.executable??"—"}</div>;
          case "description":return <div key={key} role="gridcell" className="process-cell services-muted"
            title={row.description??"Select to load full details"}>{row.description??"—"}</div>;
          case "canStop":return <div key={key} role="gridcell" className="process-cell services-muted">{row.canStop?"Yes":"No"}</div>;
        }
      })}
    </div>
  </div>;
}
const MemoRow=memo(ServiceRow);

export function ServicesWorkspace({onInspectProcess}: {onInspectProcess:(pid:number)=>void}) {
  const {snapshot,error,loading,refresh,nativeRuntime}=useSystemInventory<ServiceEntry>("services");
  const [query,setQuery]=useWorkspacePreference("servicesQuery");
  const [filter,setFilter]=useWorkspacePreference("servicesFilter");
  const [reverse,setReverse]=useWorkspacePreference("servicesReverse");
  const [sort,setSort]=useWorkspacePreference("servicesSort");
  const [columns,setColumns]=useWorkspacePreference("servicesColumns");
  const [columnOrder]=useWorkspacePreference("serviceColumnOrder");
  const [widths,setWidths]=useWorkspacePreference("servicesWidths");
  const [menu,setMenu]=useState<{x:number;y:number;column?:ServiceColumn;service?:string}|null>(null);
  const [dialog,setDialog]=useState<{row:ServiceEntry;action:ServiceAction}|null>(null);
  const [batch,setBatch]=useState<{rows:ServiceEntry[];action:ServiceAction;skipped:number}|null>(null);
  const [batchResult,setBatchResult]=useState<WorkspaceBatchResult[]|null>(null);
  const [batchProgress,setBatchProgress]=useState(0);
  const [stopPending,setStopPending]=useState(false);
  const stopRequested=useRef(false);
  const mutationLock=useRef(false);
  const [startMode,setStartMode]=useState<"Auto"|"Manual"|"Disabled">("Manual");
  const [detail,setDetail]=useState<Detail|null>(null);
  const [detailBusy,setDetailBusy]=useState(false);
  const [working,setWorking]=useState(false);
  const batchModal=useModalInteraction(Boolean(batch),()=>setBatch(null),working,"[data-modal-cancel]");
  const serviceModal=useModalInteraction(Boolean(dialog),()=>{setDialog(null);setFailure("");},working,"[data-modal-cancel]");
  const [notice,setNotice]=useState("");
  const [failure,setFailure]=useState("");
  const horizontal=useRef<HTMLDivElement>(null);
  const vertical=useRef<HTMLDivElement>(null);
  // App process snapshots update independently of the on-demand SCM inventory.
  // Keep the row action stable so those unrelated parent renders cannot
  // invalidate memoized visible service rows at the sampler cadence.
  const inspectRef=useRef(onInspectProcess);
  inspectRef.current=onInspectProcess;
  const stableInspect=useCallback((pid:number)=>inspectRef.current(pid),[]);
  const source=snapshot?.entries??[];
  const counts=useMemo(()=>{
    let running=0,stopped=0,automatic=0,disabled=0,paused=0;
    for(const row of source){
      if(row.state==="Running")running++;
      if(row.state==="Stopped")stopped++;
      if(row.state==="Paused")paused++;
      if(row.startMode==="Auto")automatic++;
      if(row.startMode==="Disabled")disabled++;
    }
    return {running,stopped,automatic,disabled,paused};
  },[snapshot]);
  const rows=useMemo(()=>serviceVisible(source,query,filter,sort,reverse),[snapshot,query,filter,sort,reverse]);
  const selection=useWorkspaceSelection(rows,serviceKey);
  const selected=selection.focused;
  const selectedRows=selection.selected;
  const multi=selectedRows.length>1;
  const map=useMemo(()=>new Map(source.map(r=>[r.name,r])),[snapshot]);
  const selectedRow=selectedRows.length===1?selectedRows[0]:null;
  const options=useMemo(()=>columns.map(c=>defs[c]),[columns]);
  const grid=tracks(columns,widths);
  const baseWidth=minWidth(columns,widths);
  const keyOfService=useCallback((row:ServiceEntry)=>row.name,[]);
  const onContextService=useCallback((service:string,x:number,y:number)=>{selection.context(service);setMenu({service,x,y});},[selection.context]);
  const onSelectService=useCallback((name:string,e:React.MouseEvent,toggle=false)=>{horizontal.current?.focus({preventScroll:true});selection.select(name,e,toggle);},[selection.select]);
  const virtual=useTableVirtualRows({
    rows,viewportRef:vertical,pitch,getKey:keyOfService,overscan:7,
  });
  const totalHeight=virtual.getTotalSize();
  const onSort=useCallback((key:ServiceSort)=>{
    if(sort===key)setReverse(v=>!v);
    else{setSort(key);setReverse(false);}
  },[sort,setSort,setReverse]);
  useEffect(()=>{
    if(!selectedRow||!nativeRuntime){setDetail(null);setDetailBusy(false);return;}
    let cancelled=false;
    setDetail(null);setDetailBusy(true);
    void invoke<Detail>("get_service_details",{name:selectedRow.name})
      .then(value=>{if(!cancelled)setDetail(value);})
      .catch(()=>{if(!cancelled)setDetail(null);})
      .finally(()=>{if(!cancelled)setDetailBusy(false);});
    return()=>{cancelled=true;};
  },[selectedRow?.name,nativeRuntime,snapshot?.capturedAt]);
  const copy=async(value:string)=>{
    try{await navigator.clipboard.writeText(value);setNotice("Copied to clipboard");}
    catch{setNotice("Clipboard unavailable");}
  };
  const openAction=(row:ServiceEntry,action:ServiceAction)=>{
    setMenu(null);setFailure("");setDialog({row,action});
    setStartMode(row.startMode==="Auto"?"Auto":row.startMode==="Disabled"?"Disabled":"Manual");
  };
  const submitAction=async()=>{
    if(!dialog||mutationLock.current||!nativeRuntime)return;
    const {row,action}=dialog;
    if(action==="startMode"&&startMode===row.startMode){setDialog(null);return;}
    mutationLock.current=true;setWorking(true);setFailure("");setNotice("");
    try{
      await invoke("change_service",{change:{
        name:row.name,action,expectedState:row.state,
        expectedStartMode:row.startMode,startMode:action==="startMode"?startMode:null,
      }});
      setDialog(null);
      await refresh(true);
      setNotice("Service "+row.name+": "+(action==="startMode"?"startup type updated":action+" requested"));
      // Selected metadata is demand-fetched on selection. Clear stale inspector
      // immediately; a follow-up selection will load fresh SCM details.
      setDetail(null);
    }catch(cause){setFailure(String(cause));}
    finally{mutationLock.current=false;setWorking(false);}
  };
  const beginBatch=(action:ServiceAction)=>{
    const targets=selectedRows.filter(r=>eligible(r,action));
    if(!targets.length||mutationLock.current||!nativeRuntime)return;
    setMenu(null);setBatch({rows:targets,action,skipped:selectedRows.length-targets.length});
    setBatchResult(null);setBatchProgress(0);setStopPending(false);stopRequested.current=false;setStartMode("Manual");
  };
  const submitBatch=async()=>{
    if(!batch||mutationLock.current||!nativeRuntime)return;
    mutationLock.current=true;setWorking(true);
    try{
      const results=await executeWorkspaceBatch(batch.rows,{
        name:row=>row.name,
        shouldStop:()=>stopRequested.current,
        onProgress:setBatchProgress,
        skip:row=>batch.action==="startMode"&&row.startMode===startMode,
        execute:row=>invoke("change_service",{change:{name:row.name,action:batch.action,expectedState:row.state,expectedStartMode:row.startMode,startMode:batch.action==="startMode"?startMode:null}}),
      });
      setBatchResult(results);
      setNotice(batchSummary(results));
      await refresh(true);
    }finally{mutationLock.current=false;setWorking(false);setStopPending(false);}
  };
  const bulkActions: {action:ServiceAction;label:string;icon:typeof Play}[]=[
    {action:"start",label:"Start",icon:Play},{action:"stop",label:"Stop",icon:Square},
    {action:"restart",label:"Restart",icon:RefreshCw},{action:"pause",label:"Pause",icon:Pause},
    {action:"continue",label:"Resume",icon:Play},{action:"startMode",label:"Configure startup type",icon:Settings2}];
  const batchMenu=():DesktopMenuEntry[]=>[
    {type:"label",id:"selected",text:selectedRows.length+" services selected"},
    ...bulkActions.map(({action,label,icon})=>{const count=selectedRows.filter(r=>eligible(r,action)).length;return {id:"bulk-"+action,label:label+" "+count+" eligible…",icon,disabled:working||!nativeRuntime||!count,run:()=>beginBatch(action)};}),
    {type:"separator",id:"bulk-sep"},
    {id:"bulk-copy",label:"Copy",icon:Clipboard,submenu:[
      {id:"names",label:"Service names",run:()=>void copy(selectedRows.map(r=>r.name).join("\n"))},
      {id:"details",label:"All properties",run:()=>void copy(serviceDetails(selectedRows))}]},
    {id:"clear",label:"Clear selection",icon:X,run:selection.clear}
  ];
  // Show the actions that make sense for the *current* SCM state instead
  // of five permanently disabled start/stop/pause/continue commands.
  const serviceMenu=(row:ServiceEntry):DesktopMenuEntry[]=>[
    ...(canStart(row)?[{id:"start",label:"Start service",icon:Play,
      disabled:working,run:()=>openAction(row,"start")}] as DesktopMenuEntry[]:[]),
    ...(canStop(row)?[
      {id:"stop",label:"Stop service",icon:Square,disabled:working,run:()=>openAction(row,"stop")},
      {id:"restart",label:"Restart service…",icon:RefreshCw,disabled:working,
        run:()=>openAction(row,"restart")},
    ] as DesktopMenuEntry[]:[]),
    ...(row.canPauseContinue&&row.state==="Running"?[
      {id:"pause",label:"Pause service",icon:Pause,disabled:working,
        run:()=>openAction(row,"pause")},
    ] as DesktopMenuEntry[]:[]),
    ...(row.canPauseContinue&&row.state==="Paused"?[
      {id:"continue",label:"Resume service",icon:Play,disabled:working,
        run:()=>openAction(row,"continue")},
    ] as DesktopMenuEntry[]:[]),
    {type:"separator",id:"service-sep"},
    {id:"start-mode",label:"Startup type…",icon:Settings2,
      disabled:working||!nativeRuntime,run:()=>openAction(row,"startMode")},
    ...(row.processId?[{id:"inspect",label:"Go to process",icon:ChevronRight,
      run:()=>onInspectProcess(row.processId!)}] as DesktopMenuEntry[]:[]),
    {type:"separator",id:"copy-sep"},
    {id:"copy",label:"Copy",icon:Clipboard,submenu:[
      {id:"name",label:"Service name",run:()=>{void copy(row.name);}},
      {id:"display-name",label:"Display name",run:()=>{void copy(row.displayName||row.name);}},
      {id:"status",label:"Status",run:()=>{void copy(row.state);}},
      {id:"startup",label:"Startup type",run:()=>{void copy(row.startMode);}},
      {id:"pid",label:"Process ID",disabled:!row.processId,
        run:()=>{void copy(String(row.processId??""));}},
      {id:"path",label:"Service image command",disabled:!row.executable,
        run:()=>{void copy(row.executable??"");}},
    ]},
  ];
  const openHeader=useCallback((x:number,y:number,column?:ServiceColumn)=>setMenu({x,y,column}),[]);
  const columnMenu=():DesktopMenuEntry[]=>{
    const index=menu?.column?columns.indexOf(menu.column):-1;
    const result:DesktopMenuEntry[]=[];
    if(index>=0&&menu?.column!=="name")result.push({
      id:"hide-column",label:"Hide this column",run:()=>setColumns(toggleServiceColumn(columns,menu!.column!,columnOrder)),
    },{type:"separator",id:"hide-divider"});
    result.push({type:"label",id:"columns-label",text:"Show columns"});
    for(const d of SERVICE_COLUMN_DEFS)result.push({
      id:"column-"+d.key,label:d.label,checked:columns.includes(d.key),
      disabled:d.key==="name",disabledReason:"Name remains visible",
      run:()=>setColumns(toggleServiceColumn(columns,d.key,columnOrder)),
    });
    if(index>=0)result.push(
      {type:"separator",id:"order-divider"},
      {id:"move-left",label:"Move column left",shortcut:"Alt+Shift+←",disabled:index===0,
        run:()=>setColumns(moveServiceColumn(columns,menu!.column!,index-1))},
      {id:"move-right",label:"Move column right",shortcut:"Alt+Shift+→",disabled:index===columns.length-1,
        run:()=>setColumns(moveServiceColumn(columns,menu!.column!,index+1))},
    );
    result.push({type:"separator",id:"reset-divider"},
      {id:"reset-columns",label:"Reset columns",icon:RotateCcw,
        run:()=>{setColumns([...DEFAULT_SERVICE_COLUMNS]);setWidths({});}});
    return result;
  };
  const tableLayout = useCallback((keys:readonly ServiceColumn[],
    sizes:Partial<Record<ServiceColumn,number>>) => ({
      tracks:tracks(keys,sizes),minWidth:minWidth(keys,sizes),
    }),[]);
  const clampServiceWidth = useCallback((key:ServiceColumn,value:number)=>
    Math.round(Math.max(defs[key].min,Math.min(700,value))),[]);
  const {
    beginDrag:startDrag,beginResize:startResize,
    resizeByKey,restoreWidth,columnKeyDown:headerKeyboard,
    sortClick:sortColumn,headerContextMenu:contextHeader,
  }=useTableColumnInteractions<ServiceColumn>({
    gridRef:horizontal,headerSelector:".services-table-head",columns,widths,
    onChangeColumns:setColumns,onChangeWidths:setWidths,
    onOpenMenu:openHeader,onSort,
    clampWidth:clampServiceWidth,layoutFor:tableLayout,cssColumnVariables:false,
  });
  const gridKey=(e:React.KeyboardEvent<HTMLDivElement>)=>{
    if((e.key==="ContextMenu"||(e.shiftKey&&e.key==="F10"))&&selected){
      e.preventDefault();
      const cell=horizontal.current?.querySelector<HTMLElement>(".services-row.workspace-row-focused");
      const rect=cell?.getBoundingClientRect()??horizontal.current?.getBoundingClientRect();
       if(rect)onContextService(selected,rect.left+120,rect.top+15);
      return;
    }
    if(e.target instanceof Element && e.target.closest(".services-table-head"))return;
    selection.keyboard(e,next=>virtual.scrollToIndex(next,{align:"auto"}));
  };
  const showColumns=(event:React.MouseEvent<HTMLButtonElement>)=>{
    const rect=event.currentTarget.getBoundingClientRect();
    openHeader(rect.left,rect.bottom+4);
  };
  const statusLine=!nativeRuntime?"Windows Service Control Manager requires the desktop app":
    error??snapshot?.message;
  return <section className="data-panel services-workspace" aria-label="Windows services">
    <header className="data-panel-head services-topbar" aria-busy={loading||undefined}>
      <div className="data-panel-title"><ServerCog size={15}/><h2>Services</h2>
        <span className="data-count">{source.length.toLocaleString()} services</span>
        <span className="services-inline-stats"><span className="services-dot on"/>{counts.running} running</span>
        <span className="services-inline-stats">{counts.stopped} stopped</span>
      </div>
      <div className="data-panel-controls">
        {loading?<BusyLabel className="services-scan-indicator">Scanning Windows services</BusyLabel>
          :<span className="services-scan-indicator">{snapshot?.status==="ready"?"SCM ready":"Unavailable"}</span>}
         <Button size="sm" variant="ghost" disabled={loading||working||!nativeRuntime} aria-busy={loading||undefined}
          onClick={()=>void refresh(true)}>
          {loading?<Spinner size={13}/>:<RefreshCw size={13}/>} Refresh</Button>
      </div>
      {loading&&snapshot&&<ProgressLine overlay label="Scanning Windows services"/>}
    </header>
    <div className="services-toolbar">
      <SearchField className="search-field services-search" label="Search services"
        suggestions={offer => rows.forEach(row => {
          const icon = commandPath(row.executable);
          offer(row.name, "Service", row.displayName, icon);
          offer(row.displayName, "Service", row.state, icon);
          offer(row.processId, "PID", row.name, icon);
          offer(row.state, "Status");
          offer(row.startMode, "Startup");
        })}
        placeholder="Service, executable, PID…" clearLabel="Clear service search" value={query} onChange={setQuery}/>
      <CompactSelect ariaLabel="Service filter" value={filter} options={FILTERS} onChange={setFilter}/>
      <div className="services-toolbar-spacer"/>
       <span className="services-results">{rows.length.toLocaleString()} shown</span>
       <Button size="sm" variant="ghost" disabled={!rows.length} onClick={selection.all} title="Select all filtered services (Ctrl+A)">Select all</Button>
      <Button size="sm" variant="ghost" aria-haspopup="menu" aria-label="Service columns"
        title="Select service columns · right-click any header" onClick={showColumns}>
        <Columns3 size={13}/> Columns <span className="column-picker-count">{columns.length}</span></Button>
    </div>
    {statusLine&&<div role="status" className="services-alert"><Info size={13}/>{statusLine}</div>}
    <ScrollView axis="horizontal" className="table-hscroll services-hscroll"
      viewportClassName="table-horizontal-viewport services-horizontal" label="Scroll service columns"
      onContextMenu={contextHeader}>
      <div ref={horizontal} className="table-minwidth services-table-root"
        role="grid" tabIndex={0} aria-label="Windows services table"
         aria-colcount={columns.length} aria-rowcount={rows.length+1}
         aria-multiselectable="true"
        aria-activedescendant={selected&&virtual.getVirtualItems().some(item=>rows[item.index]?.name===selected)?"service-row-"+selected:undefined}
        onKeyDown={gridKey}
        style={{minWidth:baseWidth,"--task-grid-columns":grid} as React.CSSProperties}>
        <div className="process-columns process-table-head services-table-head" role="row" aria-rowindex={1}>
          {options.map(({key,label})=><TableColumnHeader key={key} id={key} label={label}
            sorted={sort===key} descending={reverse}
            width={widths[key]??defs[key].width} minWidth={defs[key].min} maxWidth={700}
            buttonClassName={key==="name"?"col-name":"col-numeric"}
            onSort={sortColumn} onDrag={startDrag} onColumnKey={headerKeyboard}
            onResize={startResize} onResizeKey={resizeByKey} onReset={key=>restoreWidth(key,null)}>
            <span className={cn("column-total",!["name","state","startMode"].includes(key)&&"column-total-empty")}>
              {key==="name"?"":key==="state"?counts.running.toLocaleString():
                key==="startMode"?counts.automatic.toLocaleString():""}
            </span>
            <span className="column-metric-label">{label}</span>
          </TableColumnHeader>)}
        </div>
        <ScrollView axis="vertical" className="table-vertical-scroll services-vscroll"
          viewportClassName="process-table-scroll services-scroll" label="Scroll services"
          viewportRef={vertical} viewportRole="rowgroup" contentSizeKey={totalHeight}>
          <VirtualTableRows height={totalHeight}>
            {virtual.getVirtualItems().map(item=><MemoRow key={item.key} row={rows[item.index]}
               index={item.index} offset={item.start} columns={columns} selected={selection.ids.has(rows[item.index].name)} focused={rows[item.index].name===selected}
               onSelect={onSelectService} onContext={onContextService}
              onInspect={stableInspect}/>)}
            {rows.length===0&&(loading&&!snapshot
              ?<SkeletonRows className="services-skeleton" rows={12} rowHeight={30} columns={grid}
                label="Scanning Windows services" left/>
              :<div className="table-empty services-empty">
                <ListFilter size={20}/><strong>No matching services</strong>
                <span>{statusLine??"Change the search or filter to show more services."}</span>
              </div>)}
          </VirtualTableRows>
        </ScrollView>
      </div>
    </ScrollView>
     <WorkspaceSelectionBar count={selectedRows.length} label="services" onClear={selection.clear} onCopy={()=>void copy(serviceDetails(selectedRows))}>
       {bulkActions.filter(a=>["start","stop","restart","startMode"].includes(a.action)).map(({action,label,icon:Icon})=>{const count=selectedRows.filter(r=>eligible(r,action)).length;return <Button key={action} size="sm" variant="ghost" disabled={working||!nativeRuntime||!count} onClick={()=>beginBatch(action)}><Icon size={13}/>{label} {count}</Button>;})}
     </WorkspaceSelectionBar>
     {selectedRow&&<div className="services-inspector">
      <div className="services-inspector-head">
        <div className="services-inspector-title">
          <ProcessIcon executable={commandPath(selectedRow.executable)} name={selectedRow.displayName}/>
          <span><strong>{selectedRow.displayName||selectedRow.name}</strong>
            <small>{selectedRow.name} · {selectedRow.state} · {selectedRow.startMode}</small></span>
        </div>
        <div className="services-actions">
          <Button size="sm" variant="secondary" disabled={working||!canStart(selectedRow)}
            onClick={()=>openAction(selectedRow,"start")}><Play size={12}/> Start</Button>
          <Button size="sm" variant="ghost" disabled={working||!canStop(selectedRow)}
            onClick={()=>openAction(selectedRow,"stop")}><Square size={12}/> Stop</Button>
          <Button size="sm" variant="ghost" disabled={working||!canStop(selectedRow)}
            onClick={()=>openAction(selectedRow,"restart")}><RefreshCw size={12}/> Restart</Button>
          <Button size="sm" variant="ghost" disabled={working||!nativeRuntime}
            onClick={()=>openAction(selectedRow,"startMode")}><Settings2 size={12}/> Configure</Button>
          <Button size="icon-sm" variant="ghost" aria-label="Close service details"
             onClick={selection.clear}><X size={14}/></Button>
        </div>
      </div>
      <div className="services-inspector-body">
        <div className="services-description" aria-busy={detailBusy||undefined} title={detail?.description??""}>
          {detailBusy?<BusyLabel reveal>Reading service configuration</BusyLabel>:detail?.description??selectedRow.description??"No service description available."}
        </div>
        <div className="services-meta">
          <span title={detail?.binaryPath??selectedRow.executable??""}>Image: <strong>{detail?.binaryPath??selectedRow.executable??"Unavailable"}</strong></span>
          <span>Account: <strong>{detail?.serviceAccount??"—"}</strong></span>
          <span>PID: <strong>{selectedRow.processId??"—"}</strong></span>
          <span>Process: <strong>{detail?.processModel??"—"}</strong></span>
          {selectedRow.processId&&<button type="button" className="services-link"
            onClick={()=>onInspectProcess(selectedRow.processId!)}>Go to process <ChevronRight size={12}/></button>}
        </div>
      </div>
    </div>}
    <footer className="data-panel-foot services-footer">
      <span>{rows.length.toLocaleString()} of {source.length.toLocaleString()} services
        {notice&&<span className="services-notice"><Check size={12}/>{notice}</span>}</span>
      <span>SCM snapshot {snapshot?.elapsedMs??"—"} ms
        {snapshot?.capturedAt?" · "+new Date(snapshot.capturedAt).toLocaleTimeString():""}</span>
    </footer>
    {menu&&<DesktopContextMenu x={menu.x} y={menu.y}
      label={menu.service?"Service actions":"Service columns"}
       items={menu.service&&map.has(menu.service)?multi?batchMenu():serviceMenu(map.get(menu.service)!):columnMenu()}
      onClose={()=>setMenu(null)}/>}
     {batch&&<div className="services-modal-backdrop" role="presentation"><section ref={batchModal} tabIndex={-1} aria-busy={working||undefined} className="services-modal" role="dialog" aria-modal="true" aria-label="Bulk service operation">
       <header><strong>{batchResult?"Operation results":bulkActions.find(a=>a.action===batch.action)?.label+" "+batch.rows.length+" services"}</strong><Button size="icon-sm" variant="ghost" aria-label="Close bulk dialog" disabled={working} onClick={()=>setBatch(null)}><X size={14}/></Button></header>
       <div className="services-modal-body">
         {batchResult?<p>{batchSummary(batchResult)}</p>:<p>{batch.skipped} selected services skipped. Windows permissions and dependencies still apply. Stopping or restarting services may interrupt applications.</p>}
         {!batchResult&&batch.action==="startMode"&&<CompactSelect ariaLabel="New service startup type" value={startMode} options={MODES} onChange={setStartMode} disabled={working}/>}
         {working&&<p role="status">Processed {batchProgress} / {batch.rows.length}</p>}
         <div className="workspace-batch-targets">{batchResult?batchResult.slice(0,100).map(r=><div key={r.name}><strong>{r.name}</strong><small>{r.error??r.status}</small></div>):batch.rows.slice(0,100).map(r=><div key={r.name}><strong>{r.displayName}</strong><small>{r.name} · {r.state}</small></div>)}</div>
         {batch.rows.length>100&&<small>Preview limited to 100 rows. Copy for complete details.</small>}
       </div>
       <footer><Button size="sm" variant="ghost" onClick={()=>void copy(batchResult?batchResult.map(r=>r.name+"\t"+r.status+"\t"+(r.error??"")).join("\n"):serviceDetails(batch.rows))}>Copy {batchResult?"results":"targets"}</Button><Button size="sm" variant="ghost" data-modal-cancel disabled={stopPending||working&&!!batchResult} onClick={()=>{if(working){stopRequested.current=true;setStopPending(true);}else setBatch(null);}}>{stopPending?"Stopping after current…":working?"Stop remaining":batchResult?"Done":"Cancel"}</Button>{!batchResult&&<Button size="sm" variant={batch.action==="stop"||batch.action==="restart"||batch.action==="startMode"&&startMode==="Disabled"?"destructive":"default"} disabled={working} onClick={()=>void submitBatch()}>{working?"Applying…":"Apply to "+batch.rows.length}</Button>}</footer>
     </section></div>}
     {dialog&&<div className="services-modal-backdrop" role="presentation"
      onPointerDown={e=>{if(e.target===e.currentTarget&&!working){setDialog(null);setFailure("");}}}>
      <section ref={serviceModal} tabIndex={-1} aria-busy={working||undefined} className="services-modal" role="dialog" aria-modal="true" aria-label="Service operation">
        <header><strong>{dialog.action==="startMode"?"Change startup type":
          dialog.action.charAt(0).toUpperCase()+dialog.action.slice(1)+" service"}</strong>
          <Button size="icon-sm" variant="ghost" disabled={working} aria-label="Close dialog"
            onClick={()=>{setDialog(null);setFailure("");}}><X size={14}/></Button></header>
        <div className="services-modal-body">
          <p><strong>{dialog.row.displayName}</strong><small>{dialog.row.name}</small></p>
          {dialog.action==="startMode"?<>
            <label>Startup type</label>
            <CompactSelect ariaLabel="New service startup type" value={startMode}
              options={MODES} onChange={setStartMode} disabled={working}/>
            <span className="services-dialog-note">Boot and System driver start types are not changed by this control.
              Windows permissions may restrict configuration.</span>
          </>:<span className="services-dialog-note">
            {dialog.action==="restart"?"Windows will stop this service, wait for Stopped, then send Start.":
             dialog.action==="stop"?"Stopping a service can interrupt dependent applications.":
             "This sends a native control request to the Windows Service Control Manager."}
          </span>}
          {failure&&<div role="alert" className="services-dialog-error">{failure}</div>}
        </div>
         <footer><Button size="sm" variant="ghost" data-modal-cancel disabled={working}
          onClick={()=>{setDialog(null);setFailure("");}}>Cancel</Button>
          <Button size="sm" variant={dialog.action==="stop"||dialog.action==="restart"||
            dialog.action==="startMode"&&startMode==="Disabled"?"destructive":"default"}
            className="services-apply" aria-busy={working||undefined}
            disabled={working||dialog.action==="startMode"&&startMode===dialog.row.startMode}
            onClick={()=>void submitAction()}>
            {working&&<Spinner size={13}/>}{working?"Applying…":"Apply "+(dialog.action==="startMode"?"startup type":dialog.action)}
          </Button></footer>
      </section>
    </div>}
  </section>;
}
