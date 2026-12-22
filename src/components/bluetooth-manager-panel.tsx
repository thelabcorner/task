import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {Bluetooth,Radio,RefreshCw,Radar,Settings2,Link,Unlink,Copy,Power,Headphones,Keyboard,Mouse,Monitor,Smartphone,Watch} from "lucide-react";
import {ScrollView} from "./scroll-view";
import {PaneHeader,PaneFooter,SearchField,WbButton,PropertyRow,GroupHeader,EmptyRow} from "./ui/workbench";
import {CompactSelect} from "./compact-select";
import {ContextMenu,type MenuEntry} from "./context-menu";
import {nativeRuntime} from "../hooks/use-monitor";
import {bluetoothRows,filterBluetooth,classicKind,displayAddress,pairingAction,forgetAction,type BluetoothSnapshot,type BluetoothRow,type BluetoothFilter,type BluetoothAction} from "../lib/bluetooth-model";
import {cn} from "../lib/utils";
import {useModalInteraction} from "../hooks/use-modal-interaction";
import {executeWorkspaceBatch,batchSummary,type WorkspaceBatchResult} from "../lib/workspace-batch";
import {useWorkspaceSelection} from "../hooks/use-workspace-selection";
import {WorkspaceSelectionBar} from "./workspace-selection-bar";
const bluetoothKey=(row:BluetoothRow)=>row.key;

let lastInventory:BluetoothSnapshot|null=null,lastDiscovery:BluetoothSnapshot|null=null;
let inFlight:Promise<BluetoothSnapshot>|null=null;
function readSnapshot(scan:boolean){
 if(inFlight)return inFlight;
 const request=invoke<BluetoothSnapshot>("get_bluetooth_snapshot",{scan});
 inFlight=request;
 request.then(next=>{lastInventory=next;if(scan)lastDiscovery=next},()=>{}).finally(()=>{if(inFlight===request)inFlight=null});
 return request;
}
const filters=[{value:"all",label:"All devices"},{value:"paired",label:"Paired"},{value:"connected",label:"Connected"},{value:"discovered",label:"Discovery results"},{value:"classic",label:"Classic"},{value:"le",label:"Bluetooth LE"}] as const;
function iconFor(row:BluetoothRow){
 const kind=row.classic?classicKind(row.classic.classOfDevice):"";
 return kind.includes("audio")||kind.includes("Audio")?Headphones:kind==="Keyboard"?Keyboard:kind==="Pointing device"?Mouse:kind==="Computer"?Monitor:kind==="Phone"?Smartphone:kind==="Wearable"?Watch:Bluetooth;
}
const copy=(value:string)=>void navigator.clipboard?.writeText(value).catch(()=>{});
type Pending={action:BluetoothAction;title:string;detail:string};
export function BluetoothManagerPanel({onCount,openSettings}:{onCount:(count:number)=>void;openSettings:()=>void}){
 const [snapshot,setSnapshot]=useState(lastInventory),[discovery,setDiscovery]=useState(lastDiscovery);
 const [query,setQuery]=useState(""),[filter,setFilter]=useState<BluetoothFilter>("all");
 const [batch,setBatch]=useState<{row:BluetoothRow;action:BluetoothAction}[]|null>(null);
  const [batchResults,setBatchResults]=useState<WorkspaceBatchResult[]|null>(null);
  const [progress,setProgress]=useState(0);
  const [stopPending,setStopPending]=useState(false);
  const stopRequested=useRef(false);
 const [busy,setBusy]=useState<"refresh"|"scan"|"action"|null>(null),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [context,setContext]=useState<{key:string;x:number;y:number}|null>(null),[pending,setPending]=useState<Pending|null>(null);
 const pendingModal=useModalInteraction<HTMLDivElement>(Boolean(pending),()=>setPending(null),!!busy,"[data-modal-cancel]");
 const batchModal=useModalInteraction<HTMLDivElement>(Boolean(batch),()=>setBatch(null),!!busy,"[data-modal-cancel]");
 const lock=useRef(false),mounted=useRef(false);
 const refresh=useCallback(async(scan=false)=>{
  if(!nativeRuntime||lock.current)return;
  lock.current=true;setBusy(scan?"scan":"refresh");setError("");
  try{
   // A remounted panel may join a prior request; an explicit scan must
   // still run if that request was only a passive inventory.
   const previous=inFlight;if(previous)await previous.catch(()=>{});
   const next=await readSnapshot(scan);
   if(mounted.current){setSnapshot(next);if(scan)setDiscovery(next);}
  }catch(e){if(mounted.current)setError(String(e))}
  finally{lock.current=false;if(mounted.current)setBusy(null)}
 },[]);
 useEffect(()=>{mounted.current=true;void refresh();return()=>{mounted.current=false}},[refresh]);
 const rows=useMemo(()=>bluetoothRows(snapshot,discovery),[snapshot,discovery]);
 const visible=useMemo(()=>filterBluetooth(rows,query,filter),[rows,query,filter]);
 const selection=useWorkspaceSelection(visible,bluetoothKey);
 const multi=selection.selected.length>1;
 useEffect(()=>{if(snapshot)onCount(rows.length)},[snapshot,rows.length,onCount]);
 const current=selection.selected.length===1?selection.selected[0]:null;
 const target=context&&visible.find(r=>r.key===context.key);
 const powered=snapshot?.powerRadios.some(r=>r.state==="On")??false;
 const powerKnown=Boolean(snapshot?.powerRadios.length);
 const hasRadio=Boolean(snapshot?.radios.length||snapshot?.powerRadios.length);
 const paired=rows.filter(r=>r.paired===true).length,connected=rows.filter(r=>r.connected===true).length;
 async function run(action:BluetoothAction){
  if(!nativeRuntime||lock.current)return;
  lock.current=true;setBusy("action");setError("");setNotice("");
  try{
   const result=await invoke<string>("execute_bluetooth_action",{action});
   if(mounted.current)setNotice(result);
  }catch(e){if(mounted.current)setError(String(e))}
  try{
   const next=await readSnapshot(false);
   if(mounted.current)setSnapshot(next);
   // Pairing state of a scanned advertisement is not authoritative;
   // discard discovery after a mutation so stale targets cannot be reused.
   lastDiscovery=null;if(mounted.current)setDiscovery(null);
  }catch(e){if(mounted.current)setError(old=>[old,String(e)].filter(Boolean).join(" · "))}
  finally{lock.current=false;if(mounted.current)setBusy(null)}
 }
 function pair(row:BluetoothRow){const action=pairingAction(row);if(action)void run(action)}
 function forget(row:BluetoothRow){const action=forgetAction(row);if(action)setPending({action,title:"Forget "+row.name+"?",detail:"Windows will remove the saved pairing. The device may disconnect and require pairing again."})}
 function beginForget(){
   const targets=selection.selected.flatMap(row=>{const action=forgetAction(row);return action?[{row,action}]:[]});
   if(!targets.length||lock.current||!nativeRuntime)return;
    setContext(null);setBatch(targets);setBatchResults(null);setProgress(0);setStopPending(false);stopRequested.current=false;
 }
 async function forgetBatch(){
   if(!batch||lock.current||!nativeRuntime)return;
   lock.current=true;setBusy("action");setError("");setNotice("");
    try{
      const results=await executeWorkspaceBatch(batch,{
        name:({row})=>row.name+" · "+displayAddress(row.address),
        shouldStop:()=>stopRequested.current||!mounted.current,
        onProgress:n=>{if(mounted.current)setProgress(n);},
        execute:({action})=>invoke<string>("execute_bluetooth_action",{action}),
      });
     if(mounted.current)setBatchResults(results);
     const next=await readSnapshot(false);lastDiscovery=null;
     if(mounted.current){setSnapshot(next);setDiscovery(null);}
   }catch(cause){if(mounted.current)setError(String(cause));}
    finally{lock.current=false;if(mounted.current){setBusy(null);setStopPending(false);}}
 }
 const multiMenu=():MenuEntry[]=>[
   {id:"forget-selected",label:"Forget "+selection.selected.filter(r=>!!forgetAction(r)).length+" eligible devices…",icon:Unlink,dangerous:true,disabled:!!busy||!nativeRuntime||!selection.selected.some(r=>!!forgetAction(r)),onSelect:beginForget},
   {type:"separator",id:"bulk-sep"},
   {id:"copy-names",label:"Copy names",icon:Copy,onSelect:()=>copy(selection.selected.map(r=>r.name).join("\n"))},
   {id:"copy-addresses",label:"Copy addresses",icon:Copy,onSelect:()=>copy(selection.selected.map(r=>displayAddress(r.address)).join("\n"))},
   {id:"copy-details",label:"Copy all properties",icon:Copy,onSelect:()=>copy(JSON.stringify(selection.selected,null,2))},
   {id:"clear",label:"Clear selection",onSelect:selection.clear},
 ];
 function power(enabled:boolean){const action:BluetoothAction={kind:"power",enabled};if(enabled)void run(action);else setPending({action,title:"Turn off Bluetooth?",detail:"All Bluetooth radios will be requested to turn off. Connected keyboards, mice, audio and other devices may stop working."})}
 function entries(row:BluetoothRow):MenuEntry[]{return [
  {id:"pair",label:"Pair device",icon:Link,disabled:!!busy||!pairingAction(row),onSelect:()=>pair(row)},
  {id:"forget",label:"Forget device",icon:Unlink,dangerous:true,disabled:!!busy||!forgetAction(row),onSelect:()=>forget(row)},
  {type:"separator",id:"sep"},
  {id:"copy-name",label:"Copy name",icon:Copy,onSelect:()=>copy(row.name)},
  {id:"copy-address",label:"Copy address",icon:Copy,disabled:!row.address,onSelect:()=>copy(displayAddress(row.address))},
  {id:"copy-details",label:"Copy device details",icon:Copy,onSelect:()=>copy(JSON.stringify(row,null,2))},
  {type:"separator",id:"settings-sep"},
  {id:"settings",label:"Windows Bluetooth settings",icon:Settings2,onSelect:openSettings},
 ]}
 return <section className="bt-workspace" aria-label="Bluetooth manager">
  <PaneHeader title="Bluetooth" count={snapshot?rows.length:undefined} className="bt-toolbar">
   <SearchField label="Find Bluetooth devices" placeholder="Find device, address or service" value={query} onChange={setQuery}/>
   <CompactSelect ariaLabel="Bluetooth device filter" value={filter} options={filters} onChange={setFilter}/>
   <WbButton size="sm" variant="outline" disabled={!!busy||!nativeRuntime} onClick={()=>void refresh(true)}><Radar size={13}/>{busy==="scan"?"Scanning…":"Scan for devices"}</WbButton>
   <WbButton size="sm" variant="ghost" disabled={!!busy||!nativeRuntime} onClick={()=>void refresh()}><RefreshCw size={13}/> Refresh</WbButton>
   <WbButton size="sm" variant="outline" disabled={!!busy||!powerKnown||!nativeRuntime} onClick={()=>power(!powered)}><Power size={13}/>{powered?"Turn off":"Turn on"}</WbButton>
   <WbButton size="sm" variant="ghost" disabled={!nativeRuntime||!!busy} onClick={openSettings}><Settings2 size={13}/> Windows settings</WbButton>
  </PaneHeader>
  <div className="bt-summary">
   <span><Radio size={13}/><strong>{snapshot?powerKnown?powered?"On":"Off / unavailable":hasRadio?"Radio detected":"No radio reported":"Checking"}</strong></span>
   <span><strong>{paired}</strong> paired</span><span><strong>{connected}</strong> connected</span>
   <span><strong>{rows.filter(r=>r.transport==="LE").length}</strong> LE records</span>
   <span className="bt-scan-status" role="status">{busy==="scan"?"Classic inquiry and BLE advertisement scan in progress":busy==="action"?"Waiting for Windows":discovery?"Last scan "+new Date(discovery.capturedAt).toLocaleTimeString():"No active scan yet"}</span>
  </div>
  {(error||notice||snapshot?.errors.length)?<div className="bt-messages" role={error?"alert":"status"}>
   {error&&<span className="bt-error">{error}</span>}{notice&&<span>{notice}</span>}
   {snapshot?.errors.map((e,i)=><span className="bt-error" key={i}>{e}</span>)}
   {(error||notice)&&<button type="button" onClick={()=>{setError("");setNotice("")}}>Dismiss</button>}
  </div>:null}
  <div className="bt-split">
   <div className="bt-list">
    <div className="bt-columns"><span>Device</span><span>Transport</span><span>State</span><span>RSSI</span></div>
     <ScrollView label="Bluetooth device list" className="bt-scroll" viewportTabIndex={0} viewportOnKeyDown={e=>{if(selection.keyboard(e,next=>{e.currentTarget.querySelectorAll(".bt-row")[next]?.scrollIntoView({block:"nearest"});}))e.stopPropagation();}}>
      {visible.map(row=>{const Icon=iconFor(row);return <button type="button" key={row.key} className={cn("bt-row",selection.ids.has(row.key)&&"active")} aria-pressed={selection.ids.has(row.key)} title={row.name+" · "+displayAddress(row.address)} onClick={e=>selection.select(row.key,e)} onContextMenu={e=>{e.preventDefault();selection.context(row.key);setContext({key:row.key,x:e.clientX,y:e.clientY})}}>
      <span className="bt-name"><Icon size={15}/><span><strong>{row.name}</strong><small>{row.classic?classicKind(row.classic.classOfDevice):displayAddress(row.address)}</small></span></span>
      <span>{row.transport}</span><span className="bt-state"><i data-connected={row.connected===true}/>{row.state}</span>
      <span className="bt-rssi">{row.rssi===null?"—":row.rssi+" dBm"}</span>
     </button>})}
     {!visible.length&&<EmptyRow>{busy?"Reading Bluetooth devices…":query||filter!=="all"?"No matching Bluetooth devices":!nativeRuntime?"Requires Task desktop":"No known devices. Scan to discover nearby devices."}</EmptyRow>}
    </ScrollView>
     <WorkspaceSelectionBar count={selection.selected.length} label="devices" onClear={selection.clear} onCopy={()=>copy(JSON.stringify(selection.selected,null,2))}/>
     <PaneFooter end={snapshot?new Date(snapshot.capturedAt).toLocaleTimeString():"—"}>{visible.length} / {rows.length} records · Scan results are historical observations</PaneFooter>
   </div>
   <aside className="bt-inspector">
    <PaneHeader title={current?"Device details":"Bluetooth radios"}/>
    <ScrollView label="Bluetooth details" className="bt-scroll">
     <div className="bt-inspector-content">
       {multi?<><div className="bt-inspector-title"><Bluetooth size={20}/><div><strong>{selection.selected.length} devices selected</strong><small>Pairing requires individual Windows consent.</small></div></div><WbButton size="sm" variant="outline" disabled={!!busy||!nativeRuntime||!selection.selected.some(r=>!!forgetAction(r))} onClick={beginForget}><Unlink size={13}/> Forget {selection.selected.filter(r=>!!forgetAction(r)).length} eligible</WbButton></>:current?<><div className="bt-inspector-title"><Bluetooth size={20}/><div><strong>{current.name}</strong><small>{current.transport} · {current.state}</small></div></div>
       <div className="pnp-actions"><WbButton size="sm" variant="outline" disabled={!!busy||!pairingAction(current)} onClick={()=>pair(current)}><Link size={13}/> Pair</WbButton><WbButton size="sm" variant="outline" disabled={!!busy||!forgetAction(current)} onClick={()=>forget(current)}><Unlink size={13}/> Forget</WbButton><WbButton size="sm" variant="ghost" onClick={()=>copy(JSON.stringify(current,null,2))}><Copy size={13}/> Copy details</WbButton></div>
       <GroupHeader label="Identity"/>
       <PropertyRow label="Address">{displayAddress(current.address)}</PropertyRow><PropertyRow label="Transport">{current.transport}</PropertyRow>
       <PropertyRow label="Pairing">{current.paired===null?"Unknown":current.paired?"Paired":"Not paired"}</PropertyRow>
       <PropertyRow label="Connection">{current.connected===null?"Not reported":current.connected?"Connected":"Disconnected"}</PropertyRow>
       {current.classic&&<><GroupHeader label="Classic Bluetooth"/><PropertyRow label="Device class">{classicKind(current.classic.classOfDevice)}</PropertyRow><PropertyRow label="Class of device">{"0x"+current.classic.classOfDevice.toString(16).toUpperCase()}</PropertyRow><PropertyRow label="Local radio">{displayAddress(current.classic.radioId)}</PropertyRow><PropertyRow label="Last seen">{current.classic.lastSeen||"Not reported"}</PropertyRow><PropertyRow label="Last used">{current.classic.lastUsed||"Not reported"}</PropertyRow></>}
       {current.le&&<><GroupHeader label="BLE advertisement"/><PropertyRow label="Address type">{current.le.addressType===0?"Public":current.le.addressType===1?"Random":"Unknown"}</PropertyRow><PropertyRow label="RSSI">{current.rssi===null?"Not measured":current.rssi+" dBm"}</PropertyRow><PropertyRow label="RSSI range">{current.le.rssiMin===null||current.le.rssiMax===null?"Not measured":current.le.rssiMin+" to "+current.le.rssiMax+" dBm"}</PropertyRow><PropertyRow label="TX power">{current.le.txPower===null?"Not advertised":current.le.txPower+" dBm"}</PropertyRow><PropertyRow label="Connectable">{current.le.connectable===null?"Unknown":current.le.connectable?"Yes":"No"}</PropertyRow><PropertyRow label="Packets">{current.le.advertisements||"—"}</PropertyRow>
        <GroupHeader label="Advertised services" count={current.le.serviceUuids.length}/>{current.le.serviceUuids.length?current.le.serviceUuids.map(id=><code className="bt-code" key={id}>{id}</code>):<p className="pnp-hint">No service UUIDs reported.</p>}
        <GroupHeader label="Manufacturer identifiers"/>{current.le.manufacturerIds.length?current.le.manufacturerIds.map(id=><PropertyRow key={id} label="Company ID">{"0x"+id.toString(16).padStart(4,"0").toUpperCase()}</PropertyRow>):<p className="pnp-hint">None advertised.</p>}
        {current.le.endpointId&&<><GroupHeader label="Windows endpoint"/><code className="bt-code">{current.le.endpointId}</code></>}
       </>}
       <p className="pnp-hint">Pairing does not imply an active audio, HID or GATT connection. Windows manages profile connections.</p>
      </>:<>
       {snapshot?.powerRadios.map((r,i)=><section className="bt-radio" key={i}><GroupHeader label={r.name||"Bluetooth radio"}/><PropertyRow label="Power state">{r.state}</PropertyRow></section>)}
       {snapshot?.radios.map(r=><section className="bt-radio" key={r.id}><GroupHeader label={r.name||"Classic radio"}/><PropertyRow label="Address">{displayAddress(r.id)}</PropertyRow><PropertyRow label="Manufacturer ID">{r.manufacturer}</PropertyRow><PropertyRow label="LMP subversion">{r.lmpSubversion}</PropertyRow><PropertyRow label="Discoverable">{r.discoverable?"Yes":"No"}</PropertyRow><PropertyRow label="Connectable">{r.connectable?"Yes":"No"}</PropertyRow></section>)}
       <p className="pnp-hint">Select a device to inspect its identity, pairing and advertisement details. Discovery is explicit and bounded; no radio scanning in the background.</p>
      </>}
     </div>
    </ScrollView>
   </aside>
  </div>
   {target&&context&&<ContextMenu label={multi?selection.selected.length+" devices selected":target.name} position={context} entries={multi?multiMenu():entries(target)} onClose={()=>setContext(null)}/>}
   {batch&&<div ref={batchModal} tabIndex={-1} aria-modal="true" aria-busy={!!busy||undefined} className="pnp-confirm" role="alertdialog" aria-label="Bulk forget Bluetooth devices"><div><strong>{batchResults?"Operation results":"Forget "+batch.length+" devices?"}</strong><p>{batchResults?batchSummary(batchResults):"Selected pairings will be removed. Devices may disconnect and require pairing again."}</p>{busy&&<p role="status">Processed {progress} / {batch.length}</p>}<div className="workspace-batch-targets">{batchResults?batchResults.slice(0,100).map((r,i)=><div key={i}><strong>{r.name}</strong><small>{r.error??r.status}</small></div>):batch.slice(0,100).map(({row})=><div key={row.key}><strong>{row.name}</strong><small>{displayAddress(row.address)}</small></div>)}</div><div className="pnp-actions"><WbButton size="sm" variant="outline" onClick={()=>copy(JSON.stringify(batchResults??batch,null,2))}>Copy details</WbButton><WbButton size="sm" variant="outline" data-modal-cancel disabled={stopPending||!!busy&&!!batchResults} onClick={()=>{if(!!busy){stopRequested.current=true;setStopPending(true);}else setBatch(null);}}>{stopPending?"Stopping after current…":!!busy?"Stop remaining":batchResults?"Done":"Cancel"}</WbButton>{!batchResults&&<WbButton size="sm" variant="danger" disabled={!!busy} onClick={()=>void forgetBatch()}>Forget {batch.length}</WbButton>}</div></div></div>}
  {pending&&<div ref={pendingModal} tabIndex={-1} aria-modal="true" className="pnp-confirm" role="alertdialog" aria-label={pending.title}><div><strong>{pending.title}</strong><p>{pending.detail}</p><div className="pnp-actions"><WbButton size="sm" variant="outline" data-modal-cancel disabled={!!busy} onClick={()=>setPending(null)}>Cancel</WbButton><WbButton size="sm" variant="danger" disabled={!!busy} onClick={()=>{const action=pending.action;setPending(null);void run(action)}}>Continue</WbButton></div></div></div>}
 </section>;
}
