import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {ChevronDown,ChevronRight,Cpu,HardDrive,Network,Bluetooth,Monitor,RefreshCw,Copy,SearchX,Power,PowerOff,Settings2,Trash2,ArrowUpCircle,Undo2} from "lucide-react";
import {useVirtualizer} from "@tanstack/react-virtual";
import {ScrollView} from "./scroll-view";
import {PaneHeader,PaneFooter,SearchField,IconButton,WbButton,PropertyRow,EmptyRow,GroupHeader} from "./ui/workbench";
import {ContextMenu,type MenuEntry} from "./context-menu";
import {nativeRuntime} from "../hooks/use-monitor";
import {cn} from "../lib/utils";
import {CompactSelect} from "./compact-select";
import {filterPnpDevices,pnpRows,pnpClassKey,pnpStatus as state,type PnpDevice,type PnpView} from "../lib/pnp-device-model";
import {useModalInteraction} from "../hooks/use-modal-interaction";
import {executeWorkspaceBatch,batchSummary,type WorkspaceBatchResult} from "../lib/workspace-batch";
import {useWorkspaceSelection} from "../hooks/use-workspace-selection";
import {WorkspaceSelectionBar} from "./workspace-selection-bar";
const deviceKey=(d:PnpDevice)=>d.id;

type Snapshot={devices:PnpDevice[];icons?:Record<string,string>;capturedAt:number;truncated:boolean};
type Action={kind:"rescan"}|{kind:"setEnabled";id:string;expectedProblem:number;enabled:boolean}
 | {kind:"properties"|"updateDriver";id:string}
 | {kind:"rollbackDriver"|"uninstallDevice";id:string;expectedDriverInf:string|null;expectedDriverVersion:string|null};
// Retain the last inventory across tab switches, never across application restarts.
let lastInventory:Snapshot|null=null;
const driverAction=(kind:"rollbackDriver"|"uninstallDevice",d:PnpDevice):Action=>({kind,id:d.id,expectedDriverInf:d.driverInf,expectedDriverVersion:d.driverVersion});
const ROW=26;
const iconFor=(cls:string)=>cls==="Net"?Network:cls==="Bluetooth"?Bluetooth:cls==="Display"||cls==="Monitor"?Monitor:cls==="DiskDrive"||cls==="Volume"?HardDrive:Cpu;
function NativeDeviceIcon({icons,icon,classIcon,cls,device}:{icons?:Record<string,string>;icon?:string|null;classIcon?:string|null;cls:string;device?:PnpDevice}){
 const url=(icon&&icons?.[icon])||(classIcon&&icons?.[classIcon]);
 const Fallback=iconFor(cls);
 return <span className="pnp-native-icon" data-absent={device?.present===false} aria-hidden="true">
  {url?.startsWith("data:image/png;base64,")?<img src={url} width={16} height={16} alt="" draggable={false}/>:<Fallback size={14}/>}
  {device?.problem===22?<span className="pnp-icon-disabled">↓</span>:device?.present&&device.problem!==null&&device.problem!==0?<span className="pnp-icon-problem">!</span>:null}
 </span>;
}
const copy=(s:string)=>void navigator.clipboard?.writeText(s).catch(()=>{});
export function DeviceManagerPanel(){
 const [snapshot,setSnapshot]=useState<Snapshot|null>(lastInventory),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [query,setQuery]=useState(""),[hidden,setHidden]=useState(false),[problems,setProblems]=useState(false);
 const [view,setView]=useState<PnpView>("type");
  const [collapsed,setCollapsed]=useState<Set<string>>(()=>new Set(lastInventory?.devices.map(pnpClassKey)));
  const [batch,setBatch]=useState<{devices:PnpDevice[];enabled:boolean;skipped:number}|null>(null);
   const [batchResults,setBatchResults]=useState<WorkspaceBatchResult[]|null>(null);
   const [progress,setProgress]=useState(0);
   const [stopPending,setStopPending]=useState(false);
   const stopRequested=useRef(false);
 const [context,setContext]=useState<{id:string;x:number;y:number}|null>(null);
 const [pending,setPending]=useState<{device:PnpDevice;enabled:boolean}|null>(null);
 const [remove,setRemove]=useState<PnpDevice|null>(null);
 const pendingModal=useModalInteraction<HTMLDivElement>(Boolean(pending),()=>setPending(null),busy,"[data-modal-cancel]");
 const removeModal=useModalInteraction<HTMLDivElement>(Boolean(remove),()=>setRemove(null),busy,"[data-modal-cancel]");
 const batchModal=useModalInteraction<HTMLDivElement>(Boolean(batch),()=>setBatch(null),busy,"[data-modal-cancel]");
 const viewport=useRef<HTMLDivElement>(null),lock=useRef(false),mounted=useRef(false),initialized=useRef(lastInventory!==null);
 const refresh=useCallback(async(action?:Action,force=true)=>{
  if(lock.current||!nativeRuntime)return;
  lock.current=true;setBusy(true);setError("");setNotice("");
  try{
   if(action){
    lastInventory=null;
    try{const result=await invoke<string>("execute_pnp_action",{action});if(mounted.current)setNotice(result);}
    catch(cause){if(mounted.current)setError(String(cause));}
   }
   const next=await invoke<Snapshot>("get_pnp_inventory",{force:force||!!action});
   lastInventory=next;
    if(mounted.current){
     if(!initialized.current){initialized.current=true;setCollapsed(new Set(next.devices.map(pnpClassKey)))}
     setSnapshot(next);
    }
  }catch(cause){if(mounted.current)setError(String(cause));}
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 },[]);
 useEffect(()=>{mounted.current=true;void refresh(undefined,false);return()=>{mounted.current=false}},[refresh]);
 const all=snapshot?.devices;
 const filtered=useMemo(()=>filterPnpDevices(all??[],query,hidden,problems),[all,hidden,problems,query]);
 const rows=useMemo(()=>pnpRows(filtered,view,collapsed,Boolean(query.trim())),[filtered,view,collapsed,query]);
  const visibleDevices=useMemo(()=>rows.flatMap(row=>row.device?[row.device]:[]),[rows]);
  const selection=useWorkspaceSelection(visibleDevices,deviceKey);
  const current=selection.selected.length===1?selection.selected[0]:null;
  const multi=selection.selected.length>1;
 const virtual=useVirtualizer({count:rows.length,getScrollElement:()=>viewport.current,estimateSize:()=>ROW,getItemKey:i=>rows[i].key,overscan:8});
 const toggle=(group:string)=>setCollapsed(old=>{const next=new Set(old);if(next.has(group))next.delete(group);else next.add(group);return next});
  const action=(d:PnpDevice,enabled:boolean)=>{if(!busy&&(enabled?d.canEnable:d.canDisable))setPending({device:d,enabled})};
  const eligible=(d:PnpDevice,enabled:boolean)=>d.present&&d.problem!==null&&(enabled?d.canEnable:d.canDisable);
  const beginBatch=(enabled:boolean)=>{
    const devices=selection.selected.filter(d=>eligible(d,enabled));
    if(!devices.length||lock.current||!nativeRuntime)return;
     setContext(null);setBatch({devices,enabled,skipped:selection.selected.length-devices.length});setBatchResults(null);setProgress(0);setStopPending(false);stopRequested.current=false;
  };
  const runBatch=async()=>{
    if(!batch||lock.current||!nativeRuntime)return;
    lock.current=true;setBusy(true);setError("");setNotice("");lastInventory=null;
     try{
       const results=await executeWorkspaceBatch(batch.devices,{
         name:d=>d.name+" · "+d.id,
         shouldStop:()=>stopRequested.current||!mounted.current,
         onProgress:n=>{if(mounted.current)setProgress(n);},
         execute:d=>invoke<string>("execute_pnp_action",{action:{kind:"setEnabled",id:d.id,expectedProblem:d.problem,enabled:batch.enabled}}),
       });
      if(mounted.current)setBatchResults(results);
       const next=await invoke<Snapshot>("get_pnp_inventory",{force:true});lastInventory=next;
       if(mounted.current)setSnapshot(next);
     }catch(cause){if(mounted.current)setError(String(cause));}
     finally{lock.current=false;if(mounted.current){setBusy(false);setStopPending(false);}}
  };
  const bulkMenu=():MenuEntry[]=>[
    ...[true,false].map(enabled=>({id:"bulk-"+enabled,label:(enabled?"Enable ":"Disable ")+selection.selected.filter(d=>eligible(d,enabled)).length+" eligible devices…",icon:enabled?Power:PowerOff,dangerous:!enabled,disabled:busy||!nativeRuntime||!selection.selected.some(d=>eligible(d,enabled)),onSelect:()=>beginBatch(enabled)})),
    {type:"separator",id:"bulk-copy-sep"},
    {id:"copy-names",label:"Copy device names",icon:Copy,onSelect:()=>copy(selection.selected.map(d=>d.name).join("\n"))},
    {id:"copy-ids",label:"Copy instance paths",icon:Copy,onSelect:()=>copy(selection.selected.map(d=>d.id).join("\n"))},
    {id:"copy-json",label:"Copy all properties as JSON",icon:Copy,onSelect:()=>copy(JSON.stringify(selection.selected,null,2))},
    {id:"clear",label:"Clear selection",onSelect:selection.clear},
  ];
 const menu=(d:PnpDevice):MenuEntry[]=>[
  {id:"update",label:"Update driver",icon:ArrowUpCircle,disabled:busy||!d.present,onSelect:()=>void refresh({kind:"updateDriver",id:d.id})},
  {id:"rollback",label:"Roll back driver",icon:Undo2,disabled:busy||!d.present||!d.driverInf,onSelect:()=>void refresh(driverAction("rollbackDriver",d))},
  {id:"enable",label:"Enable device",icon:Power,disabled:busy||!d.canEnable,onSelect:()=>action(d,true)},
  {id:"disable",label:"Disable device",icon:PowerOff,disabled:busy||!d.canDisable,dangerous:true,onSelect:()=>action(d,false)},
  {id:"uninstall",label:"Uninstall device",icon:Trash2,disabled:busy,dangerous:true,onSelect:()=>setRemove(d)},
  {id:"rescan",label:"Scan for hardware changes",icon:RefreshCw,disabled:busy,onSelect:()=>void refresh({kind:"rescan"})},
  {type:"separator",id:"sep"},
  {id:"copy",label:"Copy details",icon:Copy,submenu:[
   {id:"name",label:"Device name",onSelect:()=>copy(d.name)},
   {id:"id",label:"Device instance path",onSelect:()=>copy(d.id)},
   {id:"hardware",label:"Hardware IDs",disabled:!d.hardwareIds.length,onSelect:()=>copy(d.hardwareIds.join("\n"))},
   {id:"json",label:"All properties as JSON",onSelect:()=>copy(JSON.stringify(d,null,2))}
   ]},
   {type:"separator",id:"properties-sep"},
   {id:"properties",label:"Properties",icon:Settings2,disabled:busy,onSelect:()=>void refresh({kind:"properties",id:d.id})}
 ];
 const target=context&&filtered.find(d=>d.id===context.id);
 function keyNav(e:React.KeyboardEvent<HTMLDivElement>){
  if(e.altKey&&e.key==="Enter"&&current&&!busy){e.preventDefault();e.stopPropagation();void refresh({kind:"properties",id:current.id});return}
   if((e.key==="ContextMenu"||e.shiftKey&&e.key==="F10")&&selection.focused){const rect=viewport.current?.getBoundingClientRect();if(rect){e.preventDefault();selection.context(selection.focused);setContext({id:selection.focused,x:rect.left+24,y:rect.top+24});}return;}
   if(selection.keyboard(e,next=>{const index=rows.findIndex(r=>r.device?.id===visibleDevices[next]?.id);if(index>=0)virtual.scrollToIndex(index,{align:"auto"});})){e.stopPropagation();viewport.current?.focus({preventScroll:true});}
 }
 return <section className="pnp-workspace" aria-label="Device Manager">
  <PaneHeader title="Device Manager" count={filtered.length} className="pnp-toolbar">
   <SearchField label="Find hardware devices" placeholder="Find a device, class or driver" value={query} onChange={v=>{setQuery(v);virtual.scrollToOffset(0)}}/>
   <CompactSelect ariaLabel="Device Manager view" value={view} options={[{value:"type",label:"By type"},{value:"connection",label:"By connection"}] as const} onChange={next=>{setView(next);setCollapsed(new Set(next==="type"?(all??[]).map(pnpClassKey):[]));virtual.scrollToOffset(0)}}/>
    <label className="pnp-filter"><input type="checkbox" checked={hidden} onChange={e=>setHidden(e.target.checked)}/> Show hidden devices</label>
   <label className="pnp-filter"><input type="checkbox" checked={problems} onChange={e=>setProblems(e.target.checked)}/> Problems</label>
   <IconButton label="Refresh device inventory" disabled={busy||!nativeRuntime} onClick={()=>void refresh()}><RefreshCw size={14}/></IconButton>
   <WbButton variant="outline" size="sm" disabled={busy||!nativeRuntime} onClick={()=>void refresh({kind:"rescan"})}><RefreshCw size={13}/> Scan for changes</WbButton>
  </PaneHeader>
  {(error||notice)&&<div className={cn("pnp-message",error&&"is-error")} role={error?"alert":"status"}>{error||notice}<WbButton size="sm" variant="ghost" onClick={()=>{setError("");setNotice("")}}>Dismiss</WbButton></div>}
  <div className="pnp-split">
   <div className="pnp-tree">
    <div className="pnp-columns"><span>Device / class</span><span>Status</span><span>Manufacturer</span></div>
    <ScrollView label="Device inventory" className="pnp-scroll" viewportRef={viewport} viewportTabIndex={0} viewportOnKeyDown={keyNav} contentSizeKey={virtual.getTotalSize()}>
     <div className="pnp-virtual" style={{height:virtual.getTotalSize()}}>
       {virtual.getVirtualItems().map(item=>{const row=rows[item.index],d=row.device;return <div key={item.key} className="pnp-virtual-row" style={{transform:"translateY("+item.start+"px)"}}>
        {d?<div className={cn("pnp-device",selection.ids.has(d.id)&&"active",!d.present&&"absent")} role="button" tabIndex={0} aria-pressed={selection.ids.has(d.id)} title={d.id} onClick={e=>{selection.select(d.id,e);viewport.current?.focus({preventScroll:true});}} onDoubleClick={e=>{if(!busy&&!e.ctrlKey&&!e.shiftKey&&!e.metaKey&&!(e.target instanceof Element&&e.target.closest("button")))void refresh({kind:"properties",id:d.id})}} onKeyDown={e=>{if(e.target!==e.currentTarget)return;if(e.key==="Enter"&&e.altKey&&!busy){e.preventDefault();e.stopPropagation();selection.select(d.id);void refresh({kind:"properties",id:d.id})}else if(e.key==="Enter"&&!e.altKey){e.preventDefault();selection.select(d.id,e)}}} onContextMenu={e=>{e.preventDefault();selection.context(d.id);setContext({id:d.id,x:e.clientX,y:e.clientY})}}>
        <span className="pnp-name" style={{paddingLeft:8+Math.min(12,row.depth)*14}}>{row.hasChildren?<button className="pnp-disclose" type="button" aria-label={(collapsed.has(row.key)?"Expand ":"Collapse ")+d.name} aria-expanded={!collapsed.has(row.key)||!!query.trim()} onClick={e=>{e.stopPropagation();toggle(row.key)}}>{collapsed.has(row.key)&&!query.trim()?<ChevronRight size={12}/>:<ChevronDown size={12}/>}</button>:<span className="pnp-disclose-spacer"/>}<NativeDeviceIcon icons={snapshot?.icons} icon={d.icon} classIcon={d.classIcon} cls={d.class} device={d}/><span>{d.name}</span></span>
        <span className={cn("pnp-state",d.problem!==null&&d.problem!==0&&d.problem!==22&&"pnp-warning")}>{state(d)}</span><span>{d.manufacturer||"—"}</span>
       </div>:<button type="button" className="pnp-class" aria-expanded={!!query.trim()||!collapsed.has(row.key)} onClick={()=>toggle(row.key)}>{collapsed.has(row.key)&&!query.trim()?<ChevronRight size={13}/>:<ChevronDown size={13}/>}<NativeDeviceIcon icons={snapshot?.icons} classIcon={row.classIcon} cls={row.classCode??""}/><strong>{row.group}</strong><small>{row.count}</small></button>}
      </div>})}
     </div>
     {!rows.length&&<EmptyRow icon={<SearchX size={15}/>}>{busy?"Reading Windows device inventory…":!nativeRuntime?"Device Manager requires the Task desktop application.":error?"Inventory unavailable":"No matching devices"}</EmptyRow>}
    </ScrollView>
     <WorkspaceSelectionBar count={selection.selected.length} label="devices" onClear={selection.clear} onCopy={()=>copy(JSON.stringify(selection.selected,null,2))}/>
     <PaneFooter end={snapshot?new Date(snapshot.capturedAt).toLocaleTimeString():"—"}>{busy?"Working…":filtered.length+" devices"}{snapshot?.truncated?" · Inventory limit reached":""}</PaneFooter>
   </div>
   <aside className="pnp-inspector">
    <PaneHeader title="Properties"/>
    <ScrollView label="Device properties" className="pnp-inspector-scroll">
      {multi?<div className="pnp-inspector-body"><strong>{selection.selected.length} devices selected</strong><p className="pnp-hint">Only supported transitions are available. Driver changes and device removal remain individual operations.</p><div className="pnp-actions">{[true,false].map(enabled=><WbButton key={String(enabled)} size="sm" variant="outline" disabled={busy||!nativeRuntime||!selection.selected.some(d=>eligible(d,enabled))} onClick={()=>beginBatch(enabled)}>{enabled?<Power size={13}/>:<PowerOff size={13}/>} {enabled?"Enable":"Disable"} {selection.selected.filter(d=>eligible(d,enabled)).length}</WbButton>)}</div></div>:current?<div className="pnp-inspector-body">
      <div className="pnp-inspector-title"><NativeDeviceIcon icons={snapshot?.icons} icon={current.icon} classIcon={current.classIcon} cls={current.class} device={current}/><div><strong>{current.name}</strong><small>{current.className} · {state(current)}</small></div></div>
       <div className="pnp-actions"><WbButton size="sm" variant="outline" disabled={busy||!current.canEnable} onClick={()=>action(current,true)}><Power size={13}/> Enable</WbButton><WbButton size="sm" variant="outline" disabled={busy||!current.canDisable} onClick={()=>action(current,false)}><PowerOff size={13}/> Disable device</WbButton></div>
      <GroupHeader label="General"/>
      <PropertyRow label="Manufacturer">{current.manufacturer||"—"}</PropertyRow><PropertyRow label="Location">{current.location||"—"}</PropertyRow><PropertyRow label="Present">{current.present?"Yes":"No"}</PropertyRow><PropertyRow label="Problem code">{current.problem??"Unavailable"}</PropertyRow><PropertyRow label="DevNode flags">{current.status===null?"—":"0x"+current.status.toString(16).toUpperCase()}</PropertyRow>
      <GroupHeader label="Driver"/>
      <div className="pnp-actions"><WbButton size="sm" variant="outline" disabled={busy||!current.present} onClick={()=>void refresh({kind:"updateDriver",id:current.id})}><ArrowUpCircle size={13}/> Update driver</WbButton><WbButton size="sm" variant="outline" disabled={busy||!current.present||!current.driverInf} onClick={()=>void refresh(driverAction("rollbackDriver",current))}><Undo2 size={13}/> Roll back</WbButton><WbButton size="sm" variant="outline" disabled={busy} onClick={()=>setRemove(current)}><Trash2 size={13}/> Uninstall</WbButton><WbButton size="sm" variant="outline" disabled={busy} onClick={()=>void refresh({kind:"properties",id:current.id})}><Settings2 size={13}/> Properties</WbButton></div>
      <PropertyRow label="Provider">{current.driverProvider||"—"}</PropertyRow><PropertyRow label="Version">{current.driverVersion||"—"}</PropertyRow><PropertyRow label="INF">{current.driverInf||"—"}</PropertyRow><PropertyRow label="Service">{current.service||"—"}</PropertyRow>
      <GroupHeader label="Identification"/>
      <PropertyRow label="Setup class GUID">{current.classGuid||"—"}</PropertyRow>
      <div className="pnp-identity"><small>Instance path</small><code>{current.id}</code><WbButton size="sm" variant="ghost" onClick={()=>copy(current.id)}><Copy size={12}/> Copy</WbButton></div>
      <div className="pnp-identity"><small>Parent instance</small><code>{current.parent||"—"}</code></div>
      <div className="pnp-identity"><small>Hardware IDs</small>{current.hardwareIds.length?current.hardwareIds.map(id=><code key={id}>{id}</code>):<code>—</code>}</div>
      <WbButton size="sm" variant="outline" onClick={()=>copy(JSON.stringify(current,null,2))}><Copy size={13}/> Copy all properties</WbButton>
       {!current.canEnable&&!current.canDisable&&<p className="pnp-hint">Windows does not currently report an available enable or disable transition for this device.</p>}
     </div>:<EmptyRow>Select a device to inspect properties</EmptyRow>}
    </ScrollView>
   </aside>
  </div>
  {pending&&<div ref={pendingModal} tabIndex={-1} aria-modal="true" className="pnp-confirm" role="alertdialog" aria-label={pending.enabled?"Enable device":"Disable device"}><div><strong>{pending.enabled?"Enable":"Disable"} {pending.device.name}?</strong><p>{pending.enabled?"Windows will attempt to start this device.":"This persists across restarts until the device is enabled again and may interrupt hardware, graphics, audio or network connectivity."}</p><div className="pnp-actions"><WbButton variant="outline" size="sm" data-modal-cancel disabled={busy} onClick={()=>setPending(null)}>Cancel</WbButton><WbButton size="sm" variant="outline" disabled={busy} onClick={()=>{const {device,enabled}=pending;setPending(null);if(device.problem!==null)void refresh({kind:"setEnabled",id:device.id,expectedProblem:device.problem,enabled})}}>{pending.enabled?"Enable":"Disable"}</WbButton></div></div></div>}
   {target&&context&&<ContextMenu position={context} label={multi?selection.selected.length+" devices selected":target.name} entries={multi?bulkMenu():menu(target)} onClose={()=>setContext(null)}/>}
   {batch&&<div ref={batchModal} tabIndex={-1} aria-modal="true" aria-busy={busy||undefined} className="pnp-confirm" role="alertdialog" aria-label="Bulk device operation"><div><strong>{batchResults?"Operation results":(batch.enabled?"Enable ":"Disable ")+batch.devices.length+" devices?"}</strong><p>{batchResults?batchSummary(batchResults):batch.skipped+" skipped. Disabling devices can interrupt network, graphics, input or audio."}</p>{busy&&<p role="status">Processed {progress} / {batch.devices.length}</p>}<div className="workspace-batch-targets">{batchResults?batchResults.slice(0,100).map((r,i)=><div key={i}><strong>{r.name}</strong><small>{r.error??r.status}</small></div>):batch.devices.slice(0,100).map(d=><div key={d.id}><strong>{d.name}</strong><small>{d.id}</small></div>)}</div><div className="pnp-actions"><WbButton size="sm" variant="outline" onClick={()=>copy(JSON.stringify(batchResults??batch.devices,null,2))}>Copy details</WbButton><WbButton size="sm" variant="outline" data-modal-cancel disabled={stopPending||busy&&!!batchResults} onClick={()=>{if(busy){stopRequested.current=true;setStopPending(true);}else setBatch(null);}}>{stopPending?"Stopping after current…":busy?"Stop remaining":batchResults?"Done":"Cancel"}</WbButton>{!batchResults&&<WbButton size="sm" variant={batch.enabled?"outline":"danger"} disabled={busy} onClick={()=>void runBatch()}>Apply to {batch.devices.length}</WbButton>}</div></div></div>}
  {remove&&<div ref={removeModal} tabIndex={-1} aria-modal="true" className="pnp-confirm" role="alertdialog" aria-label="Uninstall device"><div><strong>Uninstall {remove.name}?</strong><p>Windows will remove this device instance. Connected hardware may stop working until it is rediscovered or Windows restarts. This action does not request deletion of its driver package.</p><div className="pnp-identity"><small>Device instance</small><code>{remove.id}</code></div><div className="pnp-actions"><WbButton size="sm" variant="outline" data-modal-cancel disabled={busy} onClick={()=>setRemove(null)}>Cancel</WbButton><WbButton size="sm" variant="danger" disabled={busy} onClick={()=>{const d=remove;setRemove(null);void refresh(driverAction("uninstallDevice",d))}}>Uninstall</WbButton></div></div></div>}
 </section>;
}
