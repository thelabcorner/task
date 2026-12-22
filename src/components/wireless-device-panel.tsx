import {useState} from "react";
import {Bluetooth,Wifi,RefreshCw,Settings2,Link,Unlink,Copy,X} from "lucide-react";
import {ScrollView} from "./scroll-view";
import {CompactSelect} from "./compact-select";
import {PaneHeader,EmptyRow,WbButton,PropertyRow,GroupHeader} from "./ui/workbench";
import type {WirelessInventory,DeviceAction,WifiInterface} from "../lib/device-management";
import {nativeRuntime} from "../hooks/use-monitor";
import {useModalInteraction} from "../hooks/use-modal-interaction";
import {useWorkspaceSelection} from "../hooks/use-workspace-selection";
import {WorkspaceSelectionBar,WorkspaceSelectionCheck} from "./workspace-selection-bar";
import {ContextMenu} from "./context-menu";
import {cn} from "../lib/utils";
const wifiKey=(item:WifiInterface)=>item.id;
const EMPTY_WIFI:WifiInterface[]=[];
function WirelessInterface({item,busy,run,selected,onSelect,onContext}:{item:WifiInterface;busy:boolean;run:(a:DeviceAction)=>void;selected:boolean;onSelect:(event:React.MouseEvent,toggle?:boolean)=>void;onContext:(event:React.MouseEvent)=>void}){
 const [profile,setProfile]=useState("");
 const chosen=item.profiles.includes(profile)?profile:item.profiles[0]??"";
  return <section className={cn("wireless-device",selected&&"workspace-multi-selected")} onContextMenu={onContext}>
   <div className="wireless-selection-heading" onClick={e=>onSelect(e)}>
     <WorkspaceSelectionCheck checked={selected} label={item.name} onClick={e=>onSelect(e,true)}/>
     <GroupHeader label={<><Wifi size={14}/> {item.name}</>} count={item.state}/>
   </div>
  <PropertyRow label="Interface GUID">{item.id}</PropertyRow>
  <PropertyRow label="Saved network"><CompactSelect ariaLabel={"Saved network for "+item.name} value={chosen} options={item.profiles.map(value=>({value,label:value}))} disabled={busy} onChange={setProfile}/></PropertyRow>
  {item.profileError&&<p className="pnp-hint">{item.profileError}</p>}
  <div className="pnp-actions"><WbButton size="sm" variant="outline" disabled={busy||!chosen} onClick={()=>run({kind:"wifiConnect",interfaceId:item.id,profile:chosen})}><Link size={13}/> Connect</WbButton>
  <WbButton size="sm" variant="outline" disabled={busy||item.state!=="Connected"} onClick={()=>run({kind:"wifiDisconnect",interfaceId:item.id})}><Unlink size={13}/> Disconnect</WbButton></div>
 </section>;
}
export function WirelessDevicePanel({tab,inventory,error,busy,refresh,run}:{tab:"wifi"|"bluetooth";inventory:WirelessInventory|null;error:string;busy:boolean;refresh:()=>void;run:(a:DeviceAction)=>void}){
 const [forget,setForget]=useState<{id:string;name:string}|null>(null);
  const wifi=tab==="wifi";
 const forgetModal=useModalInteraction<HTMLDivElement>(Boolean(forget),()=>setForget(null),busy,"[data-modal-cancel]");
  const selection=useWorkspaceSelection(wifi?inventory?.wifi??EMPTY_WIFI:EMPTY_WIFI,wifiKey);
  const [context,setContext]=useState<{key:string;x:number;y:number}|null>(null);
  const copy=(value:string)=>void navigator.clipboard?.writeText(value).catch(()=>{});
  const details=()=>copy(JSON.stringify(selection.selected,null,2));
 return <section className="wireless-workspace" aria-label={wifi?"Wi-Fi":"Bluetooth"}>
  <PaneHeader title={wifi?"Wireless interfaces":"Bluetooth devices"} count={wifi?inventory?.wifi.length:inventory?.bluetooth.length}>
   <WbButton size="sm" variant="ghost" disabled={!nativeRuntime||busy} onClick={refresh}><RefreshCw size={13}/> Refresh</WbButton>
   <WbButton size="sm" variant="outline" disabled={!nativeRuntime||busy} onClick={()=>run({kind:"openSettings",page:tab})}><Settings2 size={13}/> Windows settings</WbButton>
  </PaneHeader>
   <ScrollView label={wifi?"Wi-Fi inventory":"Bluetooth inventory"} className="wireless-scroll" viewportTabIndex={0} viewportOnKeyDown={e=>{if(wifi&&!(e.target instanceof Element&&e.target.closest("button,input,select")))selection.keyboard(e);}}>
   <div>
     {!inventory?<EmptyRow>{error||(!nativeRuntime?"Requires the desktop application":"Reading wireless capabilities…")}</EmptyRow>:wifi?<>{inventory.wifiError&&<EmptyRow>{inventory.wifiError}</EmptyRow>}{inventory.wifi.map(item=><WirelessInterface key={item.id} item={item} busy={busy} run={run} selected={selection.ids.has(item.id)} onSelect={(e,toggle)=>{e.currentTarget.closest<HTMLElement>(".task-scroll-viewport")?.focus({preventScroll:true});selection.select(item.id,e,toggle);}} onContext={e=>{e.preventDefault();selection.context(item.id);setContext({key:item.id,x:e.clientX,y:e.clientY});}}/>)}{!inventory.wifi.length&&!inventory.wifiError&&<EmptyRow>No WLAN interfaces reported</EmptyRow>}<p className="pnp-hint">Connect to saved Windows profiles. New network setup is available in Windows settings.</p></>:<>
     {inventory.bluetoothError&&<EmptyRow>{inventory.bluetoothError}</EmptyRow>}
     {!inventory.bluetoothRadio&&!inventory.bluetoothError&&<EmptyRow>No classic Bluetooth radio reported</EmptyRow>}
     <div className="pnp-columns"><span>Device</span><span>State</span><span>Pairing</span></div>
     {inventory.bluetooth.map(d=><div key={d.id} className="wireless-bluetooth-row"><span><Bluetooth size={14}/><strong>{d.name||d.id}</strong></span><span>{d.connected?"Connected":"Disconnected"}</span><span>{d.paired?"Paired":"Known"} <WbButton size="sm" variant="ghost" disabled={busy||!d.paired} onClick={()=>setForget({id:d.id,name:d.name||d.id})}>Forget</WbButton></span></div>)}
     {inventory.bluetoothRadio&&!inventory.bluetooth.length&&<EmptyRow>No remembered or connected classic Bluetooth devices</EmptyRow>}
     <p className="pnp-hint">Classic Bluetooth inventory. Pair new devices and manage BLE devices in Windows settings.</p>
    </>}
   </div>
   </ScrollView>
   <WorkspaceSelectionBar count={selection.selected.length} label="wireless interfaces" onClear={selection.clear} onCopy={details}/>
   {context&&wifi&&selection.keys.includes(context.key)&&<ContextMenu label={selection.selected.length+" interfaces selected"} position={context} onClose={()=>setContext(null)} entries={[
     {id:"copy-names",label:"Copy interface names",icon:Copy,onSelect:()=>copy(selection.selected.map(r=>r.name).join("\n"))},
     {id:"copy-ids",label:"Copy interface GUIDs",icon:Copy,onSelect:()=>copy(selection.selected.map(r=>r.id).join("\n"))},
     {id:"copy-profiles",label:"Copy saved network names",icon:Copy,onSelect:()=>copy(selection.selected.map(r=>r.name+"\t"+r.profiles.join(", ")).join("\n"))},
     {id:"copy-all",label:"Copy all properties",icon:Copy,onSelect:details},
     {id:"clear",label:"Clear selection",icon:X,onSelect:selection.clear},
   ]}/>}
  {forget&&<div ref={forgetModal} tabIndex={-1} aria-modal="true" className="pnp-confirm" role="alertdialog" aria-label="Forget Bluetooth device"><div><strong>Forget {forget.name}?</strong><p>This removes the saved Windows pairing. You may need to pair again.</p><div className="pnp-actions"><WbButton size="sm" variant="outline" data-modal-cancel disabled={busy} onClick={()=>setForget(null)}>Cancel</WbButton><WbButton size="sm" variant="danger" onClick={()=>{run({kind:"bluetoothForget",id:forget.id});setForget(null)}}>Forget</WbButton></div></div></div>}
 </section>;
}
