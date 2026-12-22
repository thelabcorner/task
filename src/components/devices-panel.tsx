import { SearchField } from "./ui/workbench";
import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, ArrowDown, ArrowUp, Bluetooth, Cpu, HardDrive, Network, RefreshCw, Settings2, Wifi, FolderOpen } from "lucide-react";
import { Button } from "./ui/button";
import { useDeviceMonitor } from "../hooks/use-device-monitor";
import { useHardwareTelemetry } from "../lib/hardware-telemetry-store";
import { useNvidiaTelemetry } from "../lib/nvidia-telemetry-store";
import { PhysicalDiskPanel } from "./physical-disk-panel";
import { formatRate, formatSize, formatTemperature, useUnits } from "../lib/unit-preferences";
import { cn } from "../lib/utils";
import { useWorkspacePreference } from "../lib/workspace-preferences";
import { ContextMenu, type MenuEntry } from "./context-menu";
import { Copy } from "lucide-react";
import { BusyLabel, Skeleton, WarmingLabel } from "./ui/workbench";
import { DeviceManagerPanel } from "./device-manager-panel";
import { ScrollView } from "./scroll-view";
import { WirelessDevicePanel } from "./wireless-device-panel";
import { BluetoothManagerPanel } from "./bluetooth-manager-panel";
import { nativeRuntime } from "../hooks/use-monitor";
import { executeDeviceAction, getVolumeIdentity, getWirelessInventory, wifiSupported, type WirelessInventory, type VolumeIdentity, type DeviceAction } from "../lib/device-management";
import {useModalInteraction} from "../hooks/use-modal-interaction";
import {useWorkspaceSelection} from "../hooks/use-workspace-selection";
import {WorkspaceSelectionBar} from "./workspace-selection-bar";

type Tab = "storage" | "network" | "gpu" | "manager" | "wifi" | "bluetooth";
const deviceRowKey=(row:{key:string})=>row.key;
/** Placeholder rows mirroring `.devices-row` (35px icon, two-line identity, right-aligned metric). */
function DeviceRowsSkeleton({ rows, label }: { rows: number; label: string }) {
  return <div className="devices-skeleton wb-reveal" role="status" aria-busy="true" aria-label={label}>
    {Array.from({ length: rows }, (_, row) => <div key={row} className="devices-row-skel" aria-hidden="true">
      <Skeleton width={24} height={24}/>
      <div><Skeleton width={[148, 112, 132][row % 3]} height={9}/><Skeleton width={[92, 76, 104][row % 3]} height={8}/></div>
      <div><Skeleton width={96} height={9}/><Skeleton width={64} height={8}/></div>
    </div>)}
  </div>;
}

function ProgressBar({ fraction }: { fraction: number }) {
  const pct = Math.max(0, Math.min(100, Number.isFinite(fraction) ? fraction * 100 : 0));
  return <span role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}
    className="devices-progress" style={{"--filled": pct + "%"} as React.CSSProperties}/>;
}
export function DevicesPanel() {
  const { snapshot, error, refresh } = useDeviceMonitor();
  const hardware = useHardwareTelemetry();
  const units = useUnits();
  const [tab, setTab] = useWorkspacePreference("devicesTab");
  const nvidia = useNvidiaTelemetry();
  const [search, setSearch] = useWorkspacePreference("devicesQuery");
  const [context, setContext] = useState<{tab:Tab;key:string;x:number;y:number}|null>(null);
  const [wireless,setWireless]=useState<WirelessInventory|null>(null);
  const [bluetoothCount,setBluetoothCount]=useState<number|null>(null);
  const [wirelessError,setWirelessError]=useState("");
  const [actionMessage,setActionMessage]=useState("");
  const [actionBusy,setActionBusy]=useState(false);
  const actionLock=useRef(false);
  const wirelessLock=useRef(false);
  const [rename,setRename]=useState<VolumeIdentity|null>(null);
  const [newLabel,setNewLabel]=useState("");
  const renameModal=useModalInteraction<HTMLDivElement>(Boolean(rename),()=>setRename(null),actionBusy,"input");
  const reloadWireless=async()=>{
    if(!nativeRuntime||wirelessLock.current)return;
    wirelessLock.current=true;
    try{setWireless(await getWirelessInventory());setWirelessError("");}
    catch(e){setWirelessError(String(e));}
    finally{wirelessLock.current=false;}
  };
  useEffect(()=>{void reloadWireless();},[]);
  const hasWifi=wifiSupported(wireless,(snapshot?.networkAdapters??[]).map(a=>a.details?.interfaceType));
  useEffect(()=>{if(tab==="wifi"&&wireless&&!wireless.wifiError&&!hasWifi)setTab("network");},[tab,wireless,hasWifi,setTab]);
  async function run(action:DeviceAction){
    if(!nativeRuntime||actionLock.current)return;
    actionLock.current=true;setActionBusy(true);setActionMessage("");
    try{setActionMessage(await executeDeviceAction(action));void refresh();void reloadWireless();}
    catch(e){setActionMessage(String(e));}
    finally{actionLock.current=false;setActionBusy(false);}
  }
  async function prepareRename(mount:string){
    if(!nativeRuntime||actionLock.current)return;
    actionLock.current=true;setActionBusy(true);
    try{const identity=await getVolumeIdentity(mount);setRename(identity);setNewLabel(identity.label);}
    catch(e){setActionMessage(String(e));}
    finally{actionLock.current=false;setActionBusy(false);}
  }
  const disks = useMemo(() => (snapshot?.disks ?? [])
    .filter(disk => (disk.mountPoint + " " + disk.name + " " + disk.fileSystem).toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a,b) => a.mountPoint.localeCompare(b.mountPoint)), [snapshot, search]);
  const adapters = useMemo(() => (snapshot?.networkAdapters ?? [])
    .filter(adapter => [adapter.name,adapter.details?.description,adapter.details?.friendlyName,adapter.macAddress,...(adapter.details?.ipv4??[])].join(" ").toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a,b) => a.name.localeCompare(b.name)), [snapshot,search]);
  const gpuSensors = useMemo(() => (hardware.snapshot?.sensors ?? []).filter(sensor =>
    /\/((nvidia|ati|intel)gpu)\//i.test(sensor.parent) &&
    (sensor.kind === "Load" || sensor.kind === "Temperature" || sensor.kind === "Fan" ||
      sensor.kind === "Clock" || sensor.kind === "Power") &&
    sensor.name.toLowerCase().includes(search.trim().toLowerCase())), [hardware.snapshot,search]);
  const gpuUtil = gpuSensors.find(s => s.kind === "Load" && /gpu core|gpu total|gpu/i.test(s.name));
  const nativeGpus = useMemo(() => (nvidia.snapshot?.devices ?? [])
    .filter(device => (device.name + " " + (device.uuid ?? "")).toLowerCase()
      .includes(search.trim().toLowerCase())), [nvidia.snapshot, search]);
  const hasNative = snapshot && snapshot.sequence > 0;
  const selectable=useMemo(()=>tab==="storage"?disks.map(d=>({key:d.mountPoint,value:d})):
    tab==="network"?adapters.map(a=>({key:a.name,value:a})):tab==="gpu"?gpuSensors.map(s=>({key:s.id,value:s})):[],[tab,disks,adapters,gpuSensors]);
  const selection=useWorkspaceSelection<(typeof selectable)[number]>(selectable,deviceRowKey);
  const copySelected=()=>void navigator.clipboard?.writeText(JSON.stringify(selection.selected.map(r=>r.value),null,2)).catch(()=>{});
  const selectRow=(id:string,event:React.MouseEvent)=>selection.select(id,event);
  const selectedCount=selection.selected.length;
  const multi=selectedCount>1;
  return <section className="devices-workspace" aria-label="Disks, networks, and graphics">
    <div className="hardware-toolbar">
      <div className="hardware-title"><Activity size={16}/>
        <div><h2>Devices</h2><span>Hardware inventory, telemetry and device management</span></div>
      </div>
      <div className="hardware-actions">
        <span className={cn("hardware-status", hasNative && "live")}>
          {hasNative ? <span className="hardware-health-dot"/> : <span className="wb-live-dot is-warming" aria-hidden="true"/>}
          {hasNative ? "Live" : "Measuring"}</span>
        <Button variant="ghost" size="icon-sm" aria-label="Refresh device readings"
          onClick={() => { void refresh(); void hardware.refresh(); void nvidia.refresh(); void reloadWireless(); }}><RefreshCw size={14}/></Button>
      </div>
    </div>
    <div className="devices-tabs" role="tablist" aria-label="Device categories">
      {([["storage","Disks",HardDrive],["network","Network",Network],["gpu","GPU",Cpu],["wifi","Wi-Fi",Wifi],["bluetooth","Bluetooth",Bluetooth],["manager","Device Manager",Settings2]] as const)
        .filter(([key])=>key!=="wifi"||hasWifi||tab==="wifi")
        .map(([key,label,Icon]) => <button key={key} type="button"
          role="tab" aria-selected={tab === key} className={cn("devices-tab",tab === key && "active")}
           onClick={() => { setTab(key); setSearch(""); selection.clear();setContext(null); }}>
          <Icon size={14}/>{label}
          <span className="devices-tab-count">{key === "storage" ? snapshot?.disks.length ?? "—"
            : key === "network" ? snapshot?.networkAdapters.length ?? "—"
             : key==="wifi"?wireless?.wifi.length??"—"
             : key==="bluetooth"?bluetoothCount??"—"
             : key === "manager" ? "" : nvidia.snapshot?.status === "ready" ? nvidia.snapshot.devices.length
              : hardware.snapshot?.status === "ready" ? gpuSensors.length : "—"}</span>
        </button>)}
    </div>
    {actionMessage&&<div className="pnp-message" role="status">{actionMessage}<button type="button" onClick={()=>setActionMessage("")}>Dismiss</button></div>}
    {tab==="manager" ? <DeviceManagerPanel/> : tab==="bluetooth" ?
      <BluetoothManagerPanel onCount={setBluetoothCount} openSettings={()=>void run({kind:"openSettings",page:"bluetooth"})}/> : tab==="wifi" ?
      <WirelessDevicePanel key={tab} tab={tab} inventory={wireless} error={wirelessError} busy={actionBusy} refresh={()=>void reloadWireless()} run={action=>void run(action)}/> : <div className="hardware-controls">
      <SearchField className="hardware-search" label="Filter devices"
        suggestions={offer => {
          if (tab === "storage") disks.forEach(d => {
            offer(d.mountPoint, "Volume", d.name);
            offer(d.name, "Disk", d.fileSystem);
            offer(d.fileSystem, "File system");
          });
          else if (tab === "network") adapters.forEach(a => offer(a.name, "Adapter"));
          else {
            nativeGpus.forEach(gpu => offer(gpu.name, "GPU"));
            gpuSensors.forEach(s => offer(s.name, "Sensor", s.kind));
          }
        }}
        placeholder="Find a volume, adapter, or sensor" value={search} onChange={setSearch}/>
      <Button variant="outline" size="sm" disabled={!nativeRuntime||actionBusy} onClick={()=>void run({kind:"openSettings",page:tab==="gpu"?"graphics":tab})}><Settings2 size={13}/> {tab==="gpu"?"Graphics settings":tab==="network"?"Network settings":"Storage settings"}</Button>
      {tab==="network"&&<Button variant="outline" size="sm" disabled={!nativeRuntime||actionBusy} onClick={()=>void run({kind:"flushDns"})}>Flush DNS</Button>}
      <span className="hardware-result-count">Updated {(tab === "gpu" ? nvidia.snapshot?.capturedAt : snapshot?.capturedAt)
        ? new Date((tab === "gpu" ? nvidia.snapshot?.capturedAt : snapshot?.capturedAt)!).toLocaleTimeString()
         : "when a sample arrives"}</span>
    </div>}
     {tab === "storage" && <ScrollView className="devices-list" label="Disk volumes" viewportTabIndex={0} viewportOnKeyDown={e=>{if(!(e.target instanceof Element&&e.target.closest(".devices-physical")))selection.keyboard(e);}}><div role="tabpanel" aria-label="Disk volumes">
      <PhysicalDiskPanel search={search}/>
      <div className="devices-volume-section-head">
        <strong>Mounted volumes</strong>
        <small>Storage capacity and available space · not physical-disk I/O</small>
      </div>
      <div className="devices-head"><span>Volume / device</span><span>Capacity and utilization</span></div>
      {disks.map(disk => <button key={disk.mountPoint} type="button"
         className={cn("devices-row",selection.ids.has(disk.mountPoint) && "active")} aria-pressed={selection.ids.has(disk.mountPoint)}
        onContextMenu={event => {
          event.preventDefault();
           selection.context(disk.mountPoint);
          setContext({tab:"storage",key:disk.mountPoint,x:event.clientX,y:event.clientY});
        }}
         onClick={event => selectRow(disk.mountPoint,event)}>
        <div className="devices-icon"><HardDrive size={17}/></div>
        <div className="devices-identity"><strong>{disk.name || disk.mountPoint} <small>{disk.mountPoint}</small></strong>
          <span>{disk.fileSystem} · {disk.kind}</span>
           {!multi&&selection.ids.has(disk.mountPoint) && <small className="devices-submeta">Physical disk throughput is not available from volume capacity APIs; process I/O is a separate metric.</small>}
        </div>
        <div className="devices-metric">
          <strong>{formatSize(disk.usedBytes, units.size)} <small>/ {formatSize(disk.totalBytes, units.size)}</small></strong>
          <ProgressBar fraction={disk.totalBytes ? disk.usedBytes / disk.totalBytes : 0}/>
          <span>{formatSize(disk.availableBytes,units.size)} free</span>
        </div>
      </button>)}
      {!disks.length && !hasNative && !error && <>
        <DeviceRowsSkeleton rows={3} label="Reading mounted volumes"/>
        <div className="devices-wait-note">Waiting for the native disk collector to report mounted volumes.</div>
      </>}
      {!disks.length && (hasNative || error) && <div className="devices-empty">{error || "No matching mounted volumes"}</div>}
    </div></ScrollView>}
     {tab === "network" && <ScrollView className="devices-list" label="Network interfaces" viewportTabIndex={0} viewportOnKeyDown={e=>selection.keyboard(e)}><div role="tabpanel" aria-label="Network interfaces">
      <div className="devices-head"><span>Interface / adapter</span><span>Live receive and transmit</span></div>
      {adapters.map(adapter => <button type="button" key={adapter.name}
         className={cn("devices-row",selection.ids.has(adapter.name) && "active")} aria-pressed={selection.ids.has(adapter.name)}
        onContextMenu={event => {
          event.preventDefault();
           selection.context(adapter.name);
          setContext({tab:"network",key:adapter.name,x:event.clientX,y:event.clientY});
        }}
         onClick={event => selectRow(adapter.name,event)}>
        <div className="devices-icon"><Network size={17}/></div>
        <div className="devices-identity"><strong>{adapter.name}</strong>
          <span>{adapter.macAddress || "MAC unavailable"}</span>
           {!multi&&selection.ids.has(adapter.name) && <small className="devices-submeta">
             Received {formatSize(adapter.totalReceiveBytes,units.size)} · Sent {formatSize(adapter.totalTransmitBytes,units.size)}
             {adapter.details&&" · "+[adapter.details.operationalStatus,...adapter.details.ipv4, ...adapter.details.gateway].filter(Boolean).join(" · ")}
          </small>}
        </div>
        <div className="devices-metric">
          <strong><ArrowDown size={11}/> {adapter.receiveBytesPerSec === null
            ? <WarmingLabel className="devices-measuring">Measuring</WarmingLabel> :
            formatRate(adapter.receiveBytesPerSec,units.rate)}</strong>
          <strong className="devices-secondary"><ArrowUp size={11}/> {adapter.transmitBytesPerSec === null ? "—" :
            formatRate(adapter.transmitBytesPerSec,units.rate)}</strong>
        </div>
      </button>)}
      {!adapters.length && !hasNative && !error && <>
        <DeviceRowsSkeleton rows={3} label="Reading network interfaces"/>
        <div className="devices-wait-note">Waiting for the native network collector; rates need a second sample.</div>
      </>}
      {!adapters.length && (hasNative || error) && <div className="devices-empty">{error || "No matching interfaces"}</div>}
    </div></ScrollView>}
     {tab === "gpu" && <ScrollView className="devices-list" label="GPU sensor readings" viewportTabIndex={0} viewportOnKeyDown={e=>selection.keyboard(e)}><div role="tabpanel" aria-label="GPU sensor readings">
      <div className="devices-gpu-provider">
        <div><strong>NVIDIA driver telemetry</strong><span>Direct NVML · independent 1.5-second sampler
          {nvidia.snapshot?.status === "ready" ? " · last collection " + nvidia.snapshot.durationMs + " ms" : ""}</span></div>
        <span className={cn("hardware-status",nvidia.snapshot?.status === "ready" && "live")}>
          {nvidia.snapshot?.status === "ready" || (nvidia.snapshot && nvidia.snapshot.status !== "initializing")
            ? <span className="hardware-health-dot"/> : <span className="wb-live-dot is-warming" aria-hidden="true"/>}
          {nvidia.snapshot?.status === "ready" ? "Live" : nvidia.snapshot?.status === "initializing" || !nvidia.snapshot ? "Connecting" : nvidia.snapshot.status}
        </span>
      </div>
      {nativeGpus.map(gpu => <div className="devices-gpu-native" key={gpu.uuid ?? gpu.index}
        role="group" aria-label={gpu.name}>
        <div className="devices-gpu-native-heading">
          <div><strong>{gpu.name}</strong><small>{gpu.uuid ?? "NVIDIA GPU " + gpu.index}</small></div>
          <span>GPU {gpu.index} · NVML</span>
        </div>
        <div className="devices-gpu-measures">
          <div><span>Core utilization</span><strong>{gpu.utilizationPercent == null ? "—" : gpu.utilizationPercent + "%"}</strong>
            {gpu.utilizationPercent != null && <ProgressBar fraction={gpu.utilizationPercent / 100}/>}</div>
          <div><span>Dedicated video memory</span><strong>{gpu.memoryUsedBytes == null ? "—" : formatSize(gpu.memoryUsedBytes,units.size)}
            {gpu.memoryTotalBytes != null && <small> / {formatSize(gpu.memoryTotalBytes,units.size)}</small>}</strong>
            {gpu.memoryUsedBytes != null && gpu.memoryTotalBytes != null && gpu.memoryTotalBytes > 0
              && <ProgressBar fraction={gpu.memoryUsedBytes / gpu.memoryTotalBytes}/>}</div>
          <div><span>Temperature</span><strong>{formatTemperature(gpu.temperatureCelsius,units.temperature)}</strong></div>
          <div><span>Board power</span><strong>{gpu.powerWatts == null ? "—" : gpu.powerWatts.toFixed(1) + " W"}</strong></div>
          <div><span>Memory controller</span><strong>{gpu.memoryControllerPercent == null ? "—" : gpu.memoryControllerPercent + "%"}</strong></div>
          <div><span>Fan duty cycle</span><strong>{gpu.fanPercent == null ? "—" : gpu.fanPercent + "%"}</strong>
            <small>Not an RPM reading</small></div>
        </div>
      </div>)}
      {!nativeGpus.length && <div className="devices-gpu-unavailable">
        {nvidia.snapshot?.status === "initializing" || !nvidia.snapshot
          ? <span aria-busy="true"><BusyLabel reveal>Waiting for the NVIDIA driver (NVML) to report</BusyLabel></span>
          : nvidia.snapshot?.message || nvidia.error || "No compatible NVIDIA GPU detected."}
        <small>AMD and Intel GPUs require separate native collectors; OHM readings remain below when available.</small>
      </div>}
      <div className="devices-gpu-provider devices-gpu-ohm">
        <div><strong>Additional hardware sensors</strong><span>{hardware.snapshot?.source??"Hardware WMI"} · independent 3-second samples</span></div>
        <span>{hardware.snapshot?.status === "ready" ? gpuSensors.length + " sensors" : "Provider unavailable"}</span>
      </div>
      <div className="devices-head"><span>WMI GPU sensor</span><span>Measured reading</span></div>
       {gpuSensors.map(sensor => <button key={sensor.id} type="button" className={cn("devices-row",selection.ids.has(sensor.id) && "active")} aria-pressed={selection.ids.has(sensor.id)}
        onContextMenu={event => {
          event.preventDefault();
           selection.context(sensor.id);
          setContext({tab:"gpu",key:sensor.id,x:event.clientX,y:event.clientY});
        }}
         onClick={event => selectRow(sensor.id,event)}>
        <div className="devices-icon"><Cpu size={16}/></div>
        <div className="devices-identity"><strong>{sensor.name}</strong><span>{sensor.parent}</span></div>
        <div className="devices-metric"><strong>{sensor.value == null ? "Unavailable" :
          sensor.kind === "Temperature" ? formatTemperature(sensor.value,units.temperature) :
          sensor.value.toLocaleString("en-US",{maximumFractionDigits:1}) + (sensor.unit ? " " + sensor.unit : "")}</strong></div>
      </button>)}
      {gpuSensors.length === 0 && <div className="devices-gpu-unavailable">
        No additional WMI GPU sensors. Start OpenHardwareMonitor for optional fan, voltage and clock readings.
        <small>Per-process GPU engine attribution requires Windows WDDM/ETW rather than NVML device totals.</small>
      </div>}
      {gpuUtil && <div className="devices-gpu-total">OHM GPU reading: <strong>{gpuUtil.value?.toFixed(1) ?? "—"}%</strong> · Sensor-specific; not aggregated WDDM engine utilization.</div>}
    </div></ScrollView>}
      <WorkspaceSelectionBar count={selectedCount} label={tab==="storage"?"volumes":tab==="network"?"interfaces":"GPU sensors"} onClear={selection.clear} onCopy={copySelected}/>
      {context && context.tab===tab && (() => {
       const disk = context.tab === "storage"
         ? disks.find(d => d.mountPoint === context.key) : null;
       const adapter = context.tab === "network"
         ? adapters.find(d => d.name === context.key) : null;
       const sensor = context.tab === "gpu"
         ? gpuSensors.find(d => d.id === context.key) : null;
       if (!disk && !adapter && !sensor) return null;
       const copy = (text:string) => {void navigator.clipboard?.writeText(text);};
       const label = disk ? disk.name || disk.mountPoint : adapter ? adapter.name : sensor!.name;
        // Right-click already selects the device. Repeating "Inspect device"
        // here is a no-op. Keep the current measurement one click away and
        // move secondary metadata under a single Copy details submenu.
          const entries: MenuEntry[] = multi?[
            {id:"copy-selected",label:"Copy all selected properties",icon:Copy,onSelect:copySelected},
            {id:"copy-identities",label:disk?"Copy mount points":adapter?"Copy interface names":"Copy sensor identifiers",icon:Copy,onSelect:()=>copy(selection.selected.map(r=>r.key).join("\n"))},
            {id:"clear",label:"Clear selection",onSelect:selection.clear},
          ]:[
           ...(disk ? [
             {id:"open",label:"Open volume",icon:FolderOpen,disabled:!nativeRuntime||actionBusy,onSelect:()=>void run({kind:"openVolume",mount:disk.mountPoint})},
             {id:"rename",label:"Rename volume",disabled:!nativeRuntime||actionBusy,onSelect:()=>void prepareRename(disk.mountPoint)},
           ] : [
             {id:"settings",label:adapter?"Network settings":"Graphics settings",icon:Settings2,disabled:!nativeRuntime||actionBusy,onSelect:()=>void run({kind:"openSettings",page:adapter?"network":"graphics"})},
           ]),
          {id:"measure",label:disk ? "Copy used capacity" : adapter
            ? "Copy receive rate" : "Copy sensor reading",icon:Copy,
            disabled:!!(sensor && sensor.value == null) ||
              !!(adapter && adapter.receiveBytesPerSec == null),
            description:adapter && adapter.receiveBytesPerSec == null
              ? "Receive throughput is unavailable; no zero is assumed.":undefined,
            onSelect:()=>copy(disk ? formatSize(disk.usedBytes,units.size) : adapter
              ? formatRate(adapter.receiveBytesPerSec!,units.rate)
              : String(sensor!.value))},
          {id:"properties",label:"Copy details",icon:Copy,submenu:[
            {id:"name",label:"Device name",onSelect:()=>copy(label)},
            ...(disk ? [
              {id:"mount",label:"Mount point",onSelect:()=>copy(disk.mountPoint)},
              {id:"fs",label:"Filesystem",onSelect:()=>copy(disk.fileSystem)},
              {id:"total",label:"Total capacity",onSelect:()=>copy(formatSize(disk.totalBytes,units.size))},
              {id:"free",label:"Available capacity",onSelect:()=>copy(formatSize(disk.availableBytes,units.size))},
            ] : adapter ? [
              {id:"mac",label:"MAC address",disabled:!adapter.macAddress,
                onSelect:()=>copy(adapter.macAddress ?? "")},
              {id:"tx",label:"Transmit rate",disabled:adapter.transmitBytesPerSec == null,
                onSelect:()=>{if(adapter.transmitBytesPerSec != null)copy(formatRate(adapter.transmitBytesPerSec,units.rate));}},
              {id:"rx",label:"Receive rate",disabled:adapter.receiveBytesPerSec == null,
                onSelect:()=>{if(adapter.receiveBytesPerSec != null)copy(formatRate(adapter.receiveBytesPerSec,units.rate));}},
            ] : [
              {id:"id",label:"Sensor identifier",onSelect:()=>copy(sensor!.id)},
              {id:"parent",label:"Parent device",onSelect:()=>copy(sensor!.parent)},
              {id:"type",label:"Sensor type",onSelect:()=>copy(sensor!.kind)},
            ]),
          ]},
        ];
        return <ContextMenu label={multi?selectedCount+" selected":"Device "+label} position={context}
         onClose={()=>setContext(null)} entries={entries}
         heading={<div className="task-menu-process-heading"><HardDrive size={17}/>
           <span className="task-menu-process-text"><strong>{label}</strong><small>
             {disk ? disk.mountPoint+" · "+disk.kind : adapter ? "Network interface" : "GPU sensor"}
           </small></span></div>}/>;
     })()}
       {rename&&<div ref={renameModal} tabIndex={-1} aria-modal="true" className="pnp-confirm" role="dialog" aria-label="Rename volume"><div><strong>Rename {rename.mount}</strong><input aria-label="Volume label" value={newLabel} maxLength={32} onChange={e=>setNewLabel(e.target.value)}/><div className="pnp-actions"><Button variant="outline" size="sm" onClick={()=>setRename(null)}>Cancel</Button><Button size="sm" disabled={newLabel===rename.label||actionBusy} onClick={()=>{const old=rename;setRename(null);void run({kind:"renameVolume",mount:old.mount,id:old.id,serial:old.serial,expectedLabel:old.label,label:newLabel});}}>Rename</Button></div></div></div>}
       <footer className="hardware-footer"><span>Windows counters · Native device control · NVIDIA NVML · optional OHM WMI</span>
      <span>Sample {snapshot?.sequence || 0} · {snapshot?.durationMs ?? "—"} ms</span></footer>
  </section>;
}
