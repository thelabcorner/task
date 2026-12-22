import { SearchField } from "./ui/workbench";
import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { RefreshCw, ServerCog, Rocket, CircleHelp } from "lucide-react";
import { useSystemInventory, type ServiceEntry, type StartupEntry, type InventoryKind } from "../hooks/use-system-inventory";
import { Button } from "./ui/button";
import { ScrollView } from "./scroll-view";
import { cn } from "../lib/utils";
import { ProgressLine, SkeletonRows, Spinner } from "./ui/workbench";

const SLOW_WAIT_MS = 8000;

/** True once a wait has lasted long enough that the copy should say what it is waiting on. */
function useSlowWait(waiting: boolean) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!waiting) return;
    const timer = window.setTimeout(() => setSlow(true), SLOW_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [waiting]);
  return slow;
}

/** First-load placeholder mirroring the grid below its header; says what WMI is being asked. */
function InventoryLoading({ columns, label, detail, slow, left }: {
  columns: string; label: string; detail: string; slow: boolean; left?: boolean;
}) {
  return <div className="inventory-loading" aria-busy="true">
    <div aria-hidden="true"><SkeletonRows rows={10} rowHeight={39} columns={columns} label={label} className="inventory-skeleton" left={left}/></div>
    <p className="inventory-wait wb-reveal" role="status">
      {slow ? "Still waiting for WMI: " + detail + ". Large inventories can take several seconds." : label}
    </p>
  </div>;
}

function RefreshButton({ label, loading, onClick }: { label: string; loading: boolean; onClick: () => void }) {
  return <Button size="icon-sm" variant="ghost" aria-label={label} aria-busy={loading} disabled={loading} onClick={onClick}>
    {loading ? <Spinner size={14}/> : <RefreshCw size={14}/>}</Button>;
}

function Services({onInspectPid}:{onInspectPid?: (pid: number) => void}) {
  const {snapshot,error,loading,refresh} = useSystemInventory<ServiceEntry>("services");
  const waiting=!snapshot&&!error&&loading;
  const slow=useSlowWait(waiting);
  const [query,setQuery]=useState("");
  const [status,setStatus]=useState<"all"|"running"|"stopped">("all");
  const [selected,setSelected]=useState<string|null>(null);
  const rows=useMemo(()=>snapshot?.entries.filter(item=>
    (status==="all" || item.state.toLowerCase()===status) &&
    (!query.trim() || (item.name+" "+item.displayName+" "+(item.description??"")+" "+item.startMode)
      .toLowerCase().includes(query.trim().toLowerCase())))??[],[snapshot,query,status]);
  const view=useRef<HTMLDivElement>(null);
  const getItemKey=useCallback((index:number)=>rows[index]?.name??index,[rows]);
  const estimateSize=useCallback(()=>39,[]);
  const virtual=useVirtualizer({count:rows.length,getScrollElement:()=>view.current,
    estimateSize,getItemKey,overscan:7});
  return <section className="inventory-workspace" aria-label="Windows services">
    <div className="hardware-toolbar"><div className="hardware-title">
      <ServerCog size={17}/><div><h2>Services</h2><span>Windows Service Control Manager · read-only WMI inventory</span></div>
    </div><div className="hardware-actions"><span className="hardware-status">
      {snapshot?.status==="ready"?"Inventory ready":error||!loading?"Unavailable":"Reading services"}</span>
      <RefreshButton label="Refresh services" loading={loading} onClick={()=>void refresh(true)}/>
    </div>{loading&&snapshot&&<ProgressLine overlay label="Refreshing Windows services"/>}</div>
    <div className="hardware-controls"><SearchField className="hardware-search" label="Search services"
        suggestions={offer => rows.forEach(r => { offer(r.name, "Service"); offer(r.displayName, "Service"); })}
  placeholder="Name, description, startup type" value={query} onChange={setQuery}/>
      <div className="inventory-segment" role="group" aria-label="Service state">
        {(["all","running","stopped"] as const).map(value=><button type="button" key={value}
          aria-pressed={status===value} className={cn(status===value&&"active")} onClick={()=>setStatus(value)}>
          {value==="all"?"All":value==="running"?"Running":"Stopped"}</button>)}
      </div><span className="hardware-result-count">{rows.length.toLocaleString()} services</span>
    </div>
    <div className="inventory-grid-head services-grid" role="row">
      <span>Name</span><span>Status</span><span>Start type</span><span>PID</span>
    </div>
    {waiting&&<InventoryLoading columns="minmax(205px,1fr) 105px 115px 95px" label="Querying WMI for Windows services"
      detail="Win32_Service" slow={slow}/>}
    <ScrollView className={cn("inventory-scrollview",waiting&&"is-hidden")} viewportClassName="inventory-viewport"
      viewportRef={view} contentSizeKey={virtual.getTotalSize()} label="Scroll Windows services">
      <div role="grid" aria-label="Windows services" aria-rowcount={rows.length}
        className="inventory-virtual-spacer" style={{height:virtual.getTotalSize()}}>
        {virtual.getVirtualItems().map(item=>{
          const row=rows[item.index],open=selected===row.name;
          return <div role="row" key={item.key}
            className={cn("inventory-virtual-row",open&&"selected")}
            style={{transform:"translateY("+item.start+"px)",height:39}}>
            <button type="button" className="inventory-main-action services-grid"
              onClick={()=>setSelected(open?null:row.name)} aria-label={"Inspect service "+row.displayName}
              aria-expanded={open} title={row.description??row.displayName}>
              <span className="inventory-name"><strong>{row.displayName||row.name}</strong>
                <small>{row.name}</small></span>
              <span className={cn("inventory-state",row.state.toLowerCase()==="running"&&"running")}>{row.state||"Unknown"}</span>
              <span>{row.startMode||"Unavailable"}</span>
              <span className="inventory-pid">{row.processId??"—"}</span>
            </button>
          </div>;
        })}
      </div>
    </ScrollView>
    {selected&&(()=>{const row=rows.find(r=>r.name===selected);return row?<div className="inventory-selection">
      <div><strong>{row.displayName}</strong><small>{row.description||"No description provided"}</small></div>
      <div><span>Service name</span><strong>{row.name}</strong></div>
      <div><span>Startup</span><strong>{row.startMode}</strong></div>
      <div><span>Executable / parameters</span><strong className="inventory-code">{row.executable||"Unavailable"}</strong></div>
      {row.processId!=null&&<Button variant="secondary" size="sm" onClick={()=>onInspectPid?.(row.processId!)}>Inspect process · PID {row.processId}</Button>}
    </div>:null;})()}
    {snapshot?.status==="unavailable"||error?<div className="inventory-warning">{error||snapshot?.message}</div>:null}
    <footer className="hardware-footer"><span>Read-only inventory · no service state changes without explicit user action</span>
      <span>{snapshot?new Date(snapshot.capturedAt).toLocaleTimeString()+" · "+snapshot.elapsedMs+" ms":waiting?"Querying WMI":"No snapshot"}</span></footer>
  </section>;
}

function Startup() {
  const {snapshot,error,loading,refresh}=useSystemInventory<StartupEntry>("startup");
  const waiting=!snapshot&&!error&&loading;
  const slow=useSlowWait(waiting);
  const [query,setQuery]=useState("");
  const [selected,setSelected]=useState<string|null>(null);
  const rows=useMemo(()=>snapshot?.entries.filter(item=>
    (item.name+" "+item.command+" "+item.location+" "+item.user).toLowerCase().includes(query.trim().toLowerCase()))??[],[snapshot,query]);
  const view=useRef<HTMLDivElement>(null);
  const getItemKey=useCallback((index:number)=>rows[index] ? rows[index].name+"\0"+rows[index].location : index,[rows]);
  const estimateSize=useCallback(()=>39,[]);
  const virtual=useVirtualizer({count:rows.length,getScrollElement:()=>view.current,
    estimateSize,getItemKey,overscan:7});
  return <section className="inventory-workspace" aria-label="Startup applications">
    <div className="hardware-toolbar"><div className="hardware-title"><Rocket size={17}/>
      <div><h2>Startup apps</h2><span>Startup registry entries and user startup locations · Windows WMI</span></div>
    </div><div className="hardware-actions"><span className="hardware-status">{snapshot?.status==="ready"?"Inventory ready":error||!loading?"Unavailable":"Reading startup apps"}</span>
      <RefreshButton label="Refresh startup apps" loading={loading} onClick={()=>void refresh(true)}/>
    </div>{loading&&snapshot&&<ProgressLine overlay label="Refreshing startup apps"/>}</div>
    <div className="hardware-controls"><SearchField className="hardware-search" label="Search startup apps"
        suggestions={offer => rows.forEach(r => offer(r.name, "App"))}
  placeholder="App, command, user, location" value={query} onChange={setQuery}/><span className="hardware-result-count">{rows.length.toLocaleString()} entries</span>
    </div>
    <div className="inventory-grid-head startup-grid" role="row"><span>Application</span><span>User</span><span>Startup location</span></div>
    {waiting&&<InventoryLoading columns="minmax(180px,1.35fr) minmax(100px,.65fr) minmax(135px,.85fr)" label="Querying WMI for startup apps"
      detail="Win32_StartupCommand" slow={slow} left/>}
    <ScrollView className={cn("inventory-scrollview",waiting&&"is-hidden")} viewportClassName="inventory-viewport"
      viewportRef={view} contentSizeKey={virtual.getTotalSize()} label="Scroll startup apps">
      <div role="grid" aria-label="Windows startup applications" aria-rowcount={rows.length}
        className="inventory-virtual-spacer" style={{height:virtual.getTotalSize()}}>
        {virtual.getVirtualItems().map(item=>{
          const row=rows[item.index],key=row.name+"\0"+row.location,open=selected===key;
          return <div role="row" key={item.key} className={cn("inventory-virtual-row",open&&"selected")}
            style={{transform:"translateY("+item.start+"px)",height:39}}>
            <button type="button" className="inventory-main-action startup-grid" onClick={()=>setSelected(open?null:key)}
              aria-label={"Inspect startup entry "+row.name} aria-expanded={open}>
              <span className="inventory-name"><strong>{row.name}</strong><small>{row.command}</small></span>
              <span>{row.user||"—"}</span><span title={row.location}>{row.location||"Unavailable"}</span>
            </button>
          </div>;
        })}
      </div>
    </ScrollView>
    {selected&&(()=>{const row=rows.find(r=>r.name+"\0"+r.location===selected);return row?<div className="inventory-selection">
      <div><strong>{row.name}</strong><small>{row.location}</small></div>
      <div><span>Command line</span><strong className="inventory-code">{row.command}</strong></div>
      <div><span>User</span><strong>{row.user||"Unavailable"}</strong></div>
    </div>:null;})()}
    <div className="inventory-guidance"><CircleHelp size={13}/> Win32_StartupCommand does not enumerate every scheduled task, service, or startup impact estimate. Enable/disable controls require a separate identity-verified implementation.</div>
    {snapshot?.status==="unavailable"||error?<div className="inventory-warning">{error||snapshot?.message}</div>:null}
    <footer className="hardware-footer"><span>Read-only · startup program commands are never executed</span>
      <span>{snapshot?new Date(snapshot.capturedAt).toLocaleTimeString()+" · "+snapshot.elapsedMs+" ms":waiting?"Querying WMI":"No snapshot"}</span></footer>
  </section>;
}

export function InventoryPanel({kind,onInspectPid}:{kind:InventoryKind;onInspectPid?:(pid:number)=>void}) {
  return kind==="services"?<Services onInspectPid={onInspectPid}/>:<Startup/>;
}
