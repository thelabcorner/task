import { SearchField } from "./ui/workbench";
import { memo,useCallback,useLayoutEffect,useMemo,useRef,useState,type KeyboardEvent } from "react";
import { defaultRangeExtractor,useVirtualizer,type Range } from "@tanstack/react-virtual";
import { Check, CircleHelp, Clipboard, ExternalLink, Globe2, ListFilter, Search, Server, X } from "lucide-react";
import { ContextMenu, type MenuEntry } from "./context-menu";
import type { PortSnapshot } from "../hooks/use-port-monitor";
import type { ProcessRow } from "../lib/processes";
import { ProcessIcon } from "./process-icon";
import { nativeRuntime } from "../hooks/use-monitor";
import { invoke } from "@tauri-apps/api/core";
import { useWorkspacePreference } from "../lib/workspace-preferences";
import { ScrollView } from "./scroll-view";
import { SkeletonRows, WarmingLabel } from "./ui/workbench";
import {currentPortOwner,EMPTY_PORTS,filterPortItems,reconcilePortView,type PortItem,type PortView} from "../lib/ports-model";
import type {Source} from "../lib/search-suggestions";
import {useWorkspaceSelection} from "../hooks/use-workspace-selection";
import {WorkspaceSelectionBar,WorkspaceSelectionCheck} from "./workspace-selection-bar";
import {cn} from "../lib/utils";
const portSelectionKey=(item:PortItem)=>item.key+"|"+(item.process?.creationTicks??"unverified");
const portDetails=(rows:readonly PortItem[])=>rows.map(({entry,process,address})=>[entry.port,entry.pid,process?.name??"",address,entry.http?.url??""].join("\t")).join("\n");

type AuditReport = {
  elapsedMs: number; fastCensusMs: number;
  nativeEndpoints: number; portgardenEndpoints: number; commonEndpoints: number;
  onlyNative: Array<{pid:number;port:number}>;
  onlyPortgarden: Array<{pid:number;port:number}>;
  truncated: boolean; caution: string;
};

type Props = {
  snapshot: PortSnapshot | null;
  error: string | null;
  processes: readonly ProcessRow[];
  onInspect: (row: ProcessRow) => void;
  onCopy: (value: string) => void;
  onOpen: (pid: number, startedAt: number, port: number) => void;
  focusPid?:number|null;
  onClearFocus?:()=>void;
};
export function PortsPanel({ snapshot, error, processes, onInspect, onCopy, onOpen,focusPid=null,onClearFocus }: Props) {
  const [filter, setFilter] = useWorkspacePreference("portsFilter");
  const [query, setQuery] = useWorkspacePreference("portsQuery");
  const [auditing, setAuditing] = useState(false);
  const [audit, setAudit] = useState<AuditReport | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [context, setContext] = useState<{x:number;y:number;key:string;creationTicks:string|null|undefined}|null>(null);
  const runAudit = async () => {
    if (auditing || !nativeRuntime) return;
    setAudit(null); setAuditError(null); setAuditing(true);
    try { setAudit(await invoke<AuditReport>("audit_portgarden_census")); }
    catch (cause) { setAuditError(String(cause)); }
    finally { setAuditing(false); }
  };
  const committed=useRef<PortView|undefined>(undefined);
  const entries=snapshot?.entries??EMPTY_PORTS;
  const view=useMemo(()=>reconcilePortView(entries,processes,committed.current),[entries,processes]);
  const {items,htmlCount,httpCount}=view;
  const filtered=useMemo(()=>filterPortItems(items,query,filter,focusPid),[items,query,filter,focusPid]);
  const selection=useWorkspaceSelection(filtered,portSelectionKey);
  const actions=useRef({processes,onInspect,onCopy,onOpen,view});
  useLayoutEffect(()=>{committed.current=view;actions.current={processes,onInspect,onCopy,onOpen,view};},[view,processes,onInspect,onCopy,onOpen]);
  const inspect=useCallback((item:PortItem)=>{
    const a=actions.current;if(a.view.byKey.get(item.key)!==item)return;
    const owner=currentPortOwner(item,a.processes);if(owner)a.onInspect(owner);
  },[]);
  const open=useCallback((item:PortItem)=>{
    const a=actions.current;if(a.view.byKey.get(item.key)!==item||!currentPortOwner(item,a.processes))return;
    const {entry}=item;if(entry.startedAt!==null&&entry.http&&["html","http"].includes(entry.http.state))a.onOpen(entry.pid,entry.startedAt,entry.port);
  },[]);
  const copy=useCallback((value:string)=>actions.current.onCopy(value),[]);
  const showContext=useCallback((x:number,y:number,key:string)=>{
    const item=actions.current.view.byKey.get(key);if(!item)return;
    selection.context(portSelectionKey(item));setContext({x,y,key,creationTicks:item.process?.creationTicks});
  },[selection.context]);
  useLayoutEffect(()=>{if(context){const item=view.byKey.get(context.key);if(!item||item.process?.creationTicks!==context.creationTicks)setContext(null);}},[context,view]);
  const suggestions=useCallback<Source>(offer=>{
    for(const {entry,process} of filtered){
      offer(entry.port,"Port",process?.name,process?.executable);
      offer(process?.name,"Process","Port "+entry.port,process?.executable);
      offer(entry.pid,"PID",process?.name,process?.executable);
      for(const address of entry.bindings)offer(address,"Address");
    }
  },[filtered]);
  return <section className="task-ports-view" aria-label="Listening TCP ports">
    <div className="task-ports-toolbar">
      <div className="task-ports-title">
        <strong>Listening ports</strong>
        <span>{filtered.length.toLocaleString()} of {items.length.toLocaleString()} endpoints</span>
        {focusPid!==null&&<button type="button" className="task-port-audit-button"
          aria-label={"Clear process "+focusPid+" filter"}
          title="Show listeners from every process"
          onClick={onClearFocus}>PID {focusPid} <X size={12}/></button>}
        <span className="task-ports-html-count"><Globe2 size={12}/>{htmlCount} HTML</span>
      </div>
      <SearchField className="task-ports-search" label="Search ports"
        suggestions={suggestions}
        placeholder="Port, process, title or address…" clearLabel="Clear port search" value={query} onChange={setQuery}/>
    </div>
    <div className="task-ports-filters" role="group" aria-label="Filter listening ports">
      <ListFilter size={13}/>
      {([["all", "All", items.length], ["html", "HTML", htmlCount],
        ["http", "HTTP", httpCount + htmlCount], ["other", "Other / unchecked", items.length - httpCount - htmlCount]] as const)
        .map(([key, title, count]) => <button type="button" key={key}
          className={filter === key ? "active" : undefined} aria-pressed={filter === key}
          onClick={() => setFilter(key)}>{title}<span>{count}</span></button>)}
      <button type="button" className="task-port-audit-button" disabled={!nativeRuntime || auditing}
        title="Optional: compare with the original Port Garden CIM listener probe. This can take 30–45 seconds and does not block live monitoring."
        onClick={() => void runAudit()}>{auditing ? "Auditing census…" : "Audit completeness"}</button>
      <span className="task-ports-help" title="Native Windows TCP ownership; bounded local-only HTTP probe. Unknown does not mean the server is not HTTP.">
        <CircleHelp size={13}/> Local discovery only
      </span>
    </div>
    {(audit || auditError) && <div className="task-port-audit-result" role="status">
      {audit ? <>
        <strong>Port Garden cross-check</strong>
        <span>Native {audit.nativeEndpoints} · CIM {audit.portgardenEndpoints} · Common {audit.commonEndpoints}</span>
        <span>{audit.fastCensusMs} ms native / {(audit.elapsedMs / 1000).toFixed(1)} s audit</span>
        <details><summary>Differences and limitations</summary>
          <p>{audit.caution}</p>
          <p>Native only: {audit.onlyNative.map(value => value.port + "/" + value.pid).join(", ") || "none"}</p>
          <p>CIM only: {audit.onlyPortgarden.map(value => value.port + "/" + value.pid).join(", ") || "none"}</p>
          {audit.truncated && <p>Differences are truncated to 40 per category.</p>}
        </details>
      </> : <span>Port Garden reference audit unavailable: {auditError}</span>}
      <button type="button" onClick={() => { setAudit(null); setAuditError(null); }} aria-label="Dismiss port audit"><X size={13}/></button>
    </div>}
    <ScrollView axis="horizontal" className="task-ports-grid"
      viewportClassName="task-ports-horizontal" label="Scroll port columns">
      <div className="task-ports-table" role="grid" aria-multiselectable="true" aria-label="Windows TCP listening endpoints" aria-rowcount={filtered.length+1}>
        <div className="task-ports-table-head" role="row">
          <span role="columnheader">Port</span><span role="columnheader">Process / PID</span><span role="columnheader">Bind address</span>
          <span role="columnheader">Protocol</span><span role="columnheader">Page / Content</span><span role="columnheader" aria-label="Actions"/>
        </div>
        <PortRows rows={snapshot&&!snapshot.error?filtered:[]} onInspect={inspect} onOpen={open} onCopy={copy} onContext={showContext} selection={selection}>
        {(!snapshot || snapshot.sequence === 0) && !error && (nativeRuntime
          ? <SkeletonRows className="task-ports-skeleton" rows={9} rowHeight={42} left label="Reading listening ports"
              columns="73px minmax(145px,1.6fr) minmax(95px,.75fr) minmax(95px,.7fr) minmax(120px,1.3fr) 98px"/>
          : <div className="task-ports-empty"><Server size={22}/>
            <strong>Native Windows instrumentation required</strong>
            <span>Browser preview contains no invented sockets, process owners, or web services.</span></div>)}
        {(error || snapshot?.error) && <div className="task-ports-empty">
          <CircleHelp size={21}/><strong>Port collection unavailable</strong>
          <span>{error || snapshot?.error}</span></div>}
        {snapshot && snapshot.sequence > 0 && !snapshot.error && filtered.length === 0 && <div className="task-ports-empty">
          <Search size={20}/><strong>No matching ports</strong>
          <span>Try clearing the filter. Unchecked does not mean HTTP is absent.</span></div>}
         </PortRows>
       </div>
     </ScrollView>
     <WorkspaceSelectionBar count={selection.selected.length} label="endpoints" onClear={selection.clear} onCopy={()=>copy(portDetails(selection.selected))}/>
     {context && (() => {
       const match=view.byKey.get(context.key);
       if(!match||match.process?.creationTicks!==context.creationTicks)return null;
       const {entry,process}=match;
       const link=entry.http?.url??"";
        const entries:MenuEntry[]=selection.selected.length>1?[
          {id:"copy-ports",label:"Copy port numbers",icon:Clipboard,onSelect:()=>copy(selection.selected.map(r=>r.entry.port).join("\n"))},
          {id:"copy-owners",label:"Copy process IDs",icon:Clipboard,onSelect:()=>copy([...new Set(selection.selected.map(r=>r.entry.pid))].join("\n"))},
          {id:"copy-addresses",label:"Copy bind addresses",icon:Clipboard,onSelect:()=>copy(selection.selected.map(r=>r.address).join("\n"))},
          {id:"copy-urls",label:"Copy verified local URLs",icon:Clipboard,disabled:!selection.selected.some(r=>r.process&&["html","http"].includes(r.entry.http?.state??"")&&r.entry.http?.url),onSelect:()=>copy([...new Set(selection.selected.filter(r=>r.process&&["html","http"].includes(r.entry.http?.state??"")).flatMap(r=>r.entry.http?.url?[r.entry.http.url]:[]))].join("\n"))},
          {id:"copy-details",label:"Copy all endpoint details",icon:Clipboard,onSelect:()=>copy(portDetails(selection.selected))},
          {type:"separator",id:"selection-sep"},{id:"clear",label:"Clear selection",icon:X,onSelect:selection.clear}
        ]:[
         {id:"open-url",label:"Open local service",icon:ExternalLink,disabled:!process||!link||!["html","http"].includes(entry.http?.state??""),description:!process?"The listener owner cannot be verified.":!link?"No verified HTTP endpoint.":undefined,onSelect:()=>open(match)},
         {id:"inspect-owner",label:"Go to owning process",icon:Server,disabled:!process,description:!process?"Process exited or PID identity changed.":undefined,onSelect:()=>inspect(match)},
         {type:"separator",id:"copy"},
         {id:"copy-port",label:"Copy port number",icon:Clipboard,onSelect:()=>copy(String(entry.port))},
         {id:"copy-more",label:"Copy details",icon:Clipboard,submenu:[
           {id:"pid",label:"Owning process ID",onSelect:()=>copy(String(entry.pid))},
           {id:"bind",label:"Bind addresses",onSelect:()=>copy(match.address)},
           {id:"url",label:"Local service URL",disabled:!link,onSelect:()=>copy(link)},
           {id:"ownerpath",label:"Executable path",disabled:!process?.executable,onSelect:()=>copy(process?.executable??"")},
         ]},
       ];
        return <ContextMenu position={context} label={selection.selected.length>1?selection.selected.length+" endpoints selected":"Port "+entry.port+" actions"} onClose={()=>setContext(null)} entries={entries}
         heading={<div className="task-menu-process-heading"><ProcessIcon executable={process?.executable} name={process?.name}/>
           <span className="task-menu-process-text"><strong>{process?.name??"Unknown owner"}</strong><small>TCP {entry.port} · PID {entry.pid}</small></span></div>}/>;
     })()}
     <div className="task-ports-foot">
      <span><Check size={12}/> TCP listeners · locally attributed</span>
      <span>HTML identification: at most 8 loopback probes per scan · 200 ms timeout each</span>
      <span>{snapshot?.durationMs != null ? snapshot.durationMs + " ms last census"
        : nativeRuntime && !error ? <WarmingLabel live>Running first census</WarmingLabel>
        : "No census yet"}</span>
    </div>
  </section>;
}

type RowActions={onInspect:(item:PortItem)=>void;onOpen:(item:PortItem)=>void;onCopy:(value:string)=>void;onContext:(x:number,y:number,key:string)=>void};
const PortRows=memo(function PortRows({rows,children,selection,...actions}:RowActions&{rows:PortItem[];children:React.ReactNode;selection:ReturnType<typeof useWorkspaceSelection<PortItem>>}){
  const viewport=useRef<HTMLDivElement>(null);
  const virtualized=rows.length>100;
  const [focusedKey,setFocusedKey]=useState<string|null>(null);
  const pendingFocus=useRef<string|null>(null);
  const keys=useMemo(()=>rows.map(item=>item.key),[rows]);
  const indexByKey=useMemo(()=>new Map(keys.map((key,index)=>[key,index])),[keys]);
  const focusedIndex=focusedKey===null?-1:indexByKey.get(focusedKey)??-1;
  const getKey=useCallback((index:number)=>keys[index],[keys]);
  const getScrollElement=useCallback(()=>viewport.current,[]);
  const estimateSize=useCallback(()=>42,[]);
  // Keep a keyboard-focused row mounted even when a pointer scrolls it away.
  const rangeExtractor=useCallback((range:Range)=>{
    const indices=defaultRangeExtractor(range);
    if(focusedIndex>=0&&!indices.includes(focusedIndex)){indices.push(focusedIndex);indices.sort((a,b)=>a-b);}
    return indices;
  },[focusedIndex]);
  const virtual=useVirtualizer({count:virtualized?rows.length:0,getScrollElement,estimateSize,getItemKey:getKey,rangeExtractor,overscan:8});
  const virtualItems=virtual.getVirtualItems();
  useLayoutEffect(()=>{
    if(pendingFocus.current===null)return;
    const key=pendingFocus.current;
    if(!indexByKey.has(key)){pendingFocus.current=null;return;}
    const target=Array.from(viewport.current?.querySelectorAll<HTMLElement>("[data-port-key]")??[]).find(el=>el.dataset.portKey===key);
    if(target){pendingFocus.current=null;target.focus({preventScroll:true});}
  },[virtualItems,indexByKey,focusedKey]);
  const navigate=useCallback((event:KeyboardEvent<HTMLDivElement>)=>{
    if(event.target instanceof Element&&event.target.closest("button,input"))return;
    if((event.key==="ContextMenu"||event.shiftKey&&event.key==="F10")&&selection.focused){
      const item=rows.find(r=>portSelectionKey(r)===selection.focused);
      const rect=viewport.current?.getBoundingClientRect();
      if(item&&rect){event.preventDefault();actions.onContext(rect.left+24,rect.top+24,item.key);}return;
    }
    if(selection.keyboard(event,next=>{
      const key=keys[next];if(key===undefined)return;
      pendingFocus.current=key;setFocusedKey(key);
      if(virtualized)virtual.scrollToIndex(next,{align:"auto"});
      const target=Array.from(viewport.current?.querySelectorAll<HTMLElement>("[data-port-key]")??[]).find(el=>el.dataset.portKey===key);
      if(target){pendingFocus.current=null;target.focus({preventScroll:true});if(!virtualized)target.scrollIntoView({block:"nearest"});}
    }))return;
    if(!virtualized||!rows.length||event.altKey||event.ctrlKey||event.metaKey)return;
    if(event.target!==viewport.current&&!(event.target instanceof HTMLElement&&event.target.hasAttribute("data-port-key")))return;
    let next=focusedIndex;
    switch(event.key){case "ArrowDown":next++;break;case "ArrowUp":next--;break;case "Home":next=0;break;case "End":next=rows.length-1;break;case "PageDown":next+=Math.max(1,Math.floor((viewport.current?.clientHeight??42)/42));break;case "PageUp":next-=Math.max(1,Math.floor((viewport.current?.clientHeight??42)/42));break;default:return;}
    event.preventDefault();event.stopPropagation();next=Math.min(rows.length-1,Math.max(0,next));
    const key=keys[next];pendingFocus.current=key;setFocusedKey(key);selection.select(portSelectionKey(rows[next]),event);virtual.scrollToIndex(next,{align:"auto"});
    const target=Array.from(viewport.current?.querySelectorAll<HTMLElement>("[data-port-key]")??[]).find(el=>el.dataset.portKey===key);
    if(target){pendingFocus.current=null;target.focus({preventScroll:true});}
   },[virtualized,rows,focusedIndex,keys,virtual,selection,actions.onContext]);
  return <ScrollView axis="vertical" className="task-ports-vertical-scroll"
           viewportClassName="task-ports-scroll" viewportRole="rowgroup"
          viewportRef={viewport} viewportTabIndex={0} viewportOnKeyDown={navigate} label="Scroll listening ports" contentSizeKey={virtualized?virtual.getTotalSize():rows.length}>
          <div className="task-ports-rows" role="presentation" onFocusCapture={event=>{
            const key=(event.target as HTMLElement).closest<HTMLElement>("[data-port-key]")?.dataset.portKey;if(key)setFocusedKey(key);
          }} onBlurCapture={event=>{if(!event.currentTarget.contains(event.relatedTarget)){setFocusedKey(null);pendingFocus.current=null;}}}>
        {virtualized?<div role="presentation" style={{height:virtual.getTotalSize(),position:"relative"}}>
          {virtualItems.map(v=><div role="presentation" key={v.key} data-index={v.index} ref={virtual.measureElement} style={{position:"absolute",width:"100%",top:0,transform:`translateY(${v.start}px)`}}>
             <PortRow item={rows[v.index]} index={v.index} selected={selection.ids.has(portSelectionKey(rows[v.index]))} onSelect={selection.select} {...actions}/></div>)}
         </div>:rows.map((item,index)=><PortRow key={item.key} item={item} index={index} selected={selection.ids.has(portSelectionKey(item))} onSelect={selection.select} {...actions}/>)}
        {children}
          </div>
        </ScrollView>;
});
const PortRow=memo(function PortRow({item,index,onInspect,onCopy,onOpen,onContext,selected,onSelect}:RowActions&{item:PortItem;index:number;selected:boolean;onSelect:ReturnType<typeof useWorkspaceSelection<PortItem>>["select"]}){
  const {entry,process,address}=item,state=entry.http?.state;
   return <div className={cn("task-port-row",selected&&"workspace-multi-selected")} role="row" aria-selected={selected} aria-rowindex={index+2} data-port-key={item.key} tabIndex={-1}
              onClick={event=>{if(!(event.target instanceof Element&&event.target.closest("button"))){event.currentTarget.focus({preventScroll:true});onSelect(portSelectionKey(item),event);}}}
             onContextMenu={event => {
               event.preventDefault();
                onContext(event.clientX,event.clientY,item.key);
             }}
              onDoubleClick={event => { if (process&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!(event.target instanceof Element&&event.target.closest("button"))) onInspect(item); }}>
            <div className="task-port-number" role="cell">{entry.port}</div>
             <div className="task-port-process" role="cell">
               <WorkspaceSelectionCheck checked={selected} label={"port "+entry.port} onClick={e=>{e.currentTarget.closest<HTMLElement>("[data-port-key]")?.focus({preventScroll:true});onSelect(portSelectionKey(item),e,true);}}/>
              <ProcessIcon executable={process?.executable ?? null} name={process?.name ?? undefined}/>
              <div><strong title={process?.name ?? "Process unavailable"}>{process?.name ?? "Unknown owner"}</strong>
                <small>PID {entry.pid}{!process && " · identity unavailable"}</small></div>
            </div>
             <div className="task-port-address" role="cell" title={address}>{address}</div>
            <div className="task-port-identity" role="cell">
              {state === "html" ? <span className="task-port-kind html"><span/>HTML</span>
                : state === "http" ? <span className="task-port-kind http"><span/>HTTP</span>
                : state === "no-response" ? <span className="task-port-kind none">No HTTP response</span>
                : <span className="task-port-kind unknown">Not checked</span>}
              {entry.http?.status && <small>{entry.http.status}</small>}
            </div>
            <div className="task-port-page" role="cell">
              <strong title={entry.http?.title ?? entry.http?.contentType ?? ""}>{entry.http?.title ?? entry.http?.contentType ?? "—"}</strong>
              {entry.http?.url && state !== "no-response" && <small>{entry.http.url}</small>}
            </div>
            <div className="task-port-actions" role="cell">
              {process && entry.http && (state === "html" || state === "http") &&
                <button type="button" aria-label={"Open local website on port " + entry.port}
                  title={"Open " + entry.http.url + " in default browser"}
                   onClick={() => onOpen(item)}><ExternalLink size={13}/></button>}
              {entry.http?.url && state !== "no-response" &&
                <button type="button" aria-label={"Copy URL for port " + entry.port}
                  title={"Copy " + entry.http.url} onClick={() => onCopy(entry.http!.url)}>
                  <Clipboard size={13}/></button>}
              {process && <button type="button" aria-label={"Inspect process on port " + entry.port}
                 title="Inspect process" onClick={() => onInspect(item)}><Server size={13}/></button>}
            </div>
          </div>;
});
