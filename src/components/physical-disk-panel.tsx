import { useMemo,useState } from "react";
import { ArrowDown, ArrowUp, HardDrive, RefreshCw } from "lucide-react";
import { usePhysicalDisks, type PhysicalDisk } from "../hooks/use-physical-disks";
import { formatRate, useUnits } from "../lib/unit-preferences";
import { cn } from "../lib/utils";
import { useWorkspacePreference } from "../lib/workspace-preferences";
import { diskTitle, diskModelLabel, diskMediaLabel } from "../lib/disk-display";
import { formatDiskTime } from "../lib/disk-time";
import { SkeletonRows } from "./ui/workbench";
import {useWorkspaceSelection} from "../hooks/use-workspace-selection";
import {WorkspaceSelectionBar,WorkspaceSelectionCheck} from "./workspace-selection-bar";
import {ContextMenu} from "./context-menu";
import {Copy,X} from "lucide-react";
const physicalKey=(disk:PhysicalDisk)=>disk.instance;

type SortKey = "index" | "read" | "write" | "active";
function order(a: PhysicalDisk, b: PhysicalDisk, key: SortKey): number {
  if (key === "index") return (a.diskIndex ?? 9999) - (b.diskIndex ?? 9999);
  const metric = (disk: PhysicalDisk) => key === "read" ? disk.readBytesPerSec
    : key === "write" ? disk.writeBytesPerSec : disk.activePercent;
  return (metric(b) ?? -1) - (metric(a) ?? -1)
    || (a.diskIndex ?? 9999) - (b.diskIndex ?? 9999);
}
function number(value: number | null, suffix = ""): string {
  return value === null || !Number.isFinite(value) ? "-"
    : value.toLocaleString("en-US", { maximumFractionDigits: 1 }) + suffix;
}
/** Physical disk rates are never mislabeled as volume-exclusive IO; multiple
 * C:/D: volumes may map to the same underlying drive. */
export function PhysicalDiskPanel({ search }: { search: string }) {
  const { snapshot, error, refresh } = usePhysicalDisks(true);
  const units = useUnits();
  const [sort, setSort] = useWorkspacePreference("physicalDiskSort");
  const rows = useMemo(() => (snapshot?.disks ?? [])
    .filter(disk => ("physical disk " + diskTitle(disk) + " " + disk.instance
      + " " + (disk.model ?? "") + " " + diskMediaLabel(disk))
      .toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => order(a, b, sort)), [snapshot, search, sort]);
  const ready = snapshot?.status === "ready";
  const selection=useWorkspaceSelection(rows,physicalKey);
  const [context,setContext]=useState<{key:string;x:number;y:number}|null>(null);
  const copy=(data:string)=>void navigator.clipboard?.writeText(data).catch(()=>{});
  const copyDetails=()=>copy(JSON.stringify(selection.selected,null,2));
  const unavailable = snapshot?.status === "unavailable";
  const warming = !ready && !unavailable && !error;
  return <section className="devices-physical" aria-label="Physical disk throughput">
    <div className="devices-physical-toolbar">
      <div className="devices-physical-heading">
        <HardDrive size={15} aria-hidden="true"/>
        <strong>Physical disks</strong>
        <small>Windows PDH · independent 2s counters</small>
      </div>
      <div className="devices-physical-actions">
        <span className={cn("hardware-status", ready && "live")}>
          {warming ? <span className="wb-live-dot is-warming" aria-hidden="true"/> : <span className="hardware-health-dot"/>}
          {ready ? "Live" : unavailable ? "Unavailable" : "Connecting"}
        </span>
        <button type="button" className="devices-physical-refresh" onClick={() => void refresh()}
          aria-label="Refresh physical disk counters" title="Read the latest background snapshot">
          <RefreshCw size={13}/>
        </button>
      </div>
    </div>
    <div className="devices-physical-table" role="grid" aria-multiselectable="true" tabIndex={0} aria-label="Measured physical disk activity" onKeyDown={e=>{if(selection.keyboard(e))e.stopPropagation();}}>
      <div className="devices-physical-columns" role="row">
        {([
          ["index", "Disk"],
          ["read", "Read"],
          ["write", "Write"],
          ["active", "Active time"],
        ] as const).map(([key, label]) => <button key={key} role="columnheader"
          type="button" className={cn(sort === key && "sorted")}
          onClick={() => setSort(key)}
          aria-sort={sort === key ? key === "index" ? "ascending" : "descending" : "none"}
          title={"Sort physical disks by " + label.toLowerCase()}>{label}</button>)}
      </div>
    <WorkspaceSelectionBar count={selection.selected.length} label="physical disks" onClear={selection.clear} onCopy={copyDetails}/>
    {context&&rows.some(d=>d.instance===context.key)&&<ContextMenu position={context} label={selection.selected.length+" physical disks selected"} onClose={()=>setContext(null)} entries={[
      {id:"copy-names",label:"Copy disk names",icon:Copy,onSelect:()=>copy(selection.selected.map(d=>diskTitle(d)).join("\n"))},
      {id:"copy-rates",label:"Copy read/write rates",icon:Copy,onSelect:()=>copy(selection.selected.map(d=>[diskTitle(d),d.readBytesPerSec??"",d.writeBytesPerSec??""].join("\t")).join("\n"))},
      {id:"copy-details",label:"Copy all properties",icon:Copy,onSelect:copyDetails},
      {id:"clear",label:"Clear selection",icon:X,onSelect:selection.clear},
    ]}/>}
      {rows.map(disk => <div key={disk.instance} className={cn("devices-physical-row",selection.ids.has(disk.instance)&&"workspace-multi-selected")} role="row" aria-selected={selection.ids.has(disk.instance)}
        onClick={e=>{e.currentTarget.closest<HTMLElement>("[role=grid]")?.focus({preventScroll:true});selection.select(disk.instance,e);}}
        onContextMenu={e=>{e.preventDefault();e.stopPropagation();selection.context(disk.instance);setContext({key:disk.instance,x:e.clientX,y:e.clientY});}}
        title={"\\\\.\\PhysicalDrive" + disk.diskIndex + " · " + disk.instance + "\nPhysical-device totals, not per-volume attribution"}>
         <div role="cell" className="devices-physical-name">
           <WorkspaceSelectionCheck checked={selection.ids.has(disk.instance)} label={diskTitle(disk)} onClick={e=>{e.currentTarget.closest<HTMLElement>("[role=grid]")?.focus({preventScroll:true});selection.select(disk.instance,e,true);}}/>
          <HardDrive size={14} aria-hidden="true"/>
           <strong>{diskTitle(disk)}</strong>
           <small title={disk.model ?? undefined}>{diskModelLabel(disk)}</small>
        </div>
        <div role="cell" className="devices-physical-throughput">
          <ArrowDown size={11} aria-hidden="true"/>
          <span>{disk.readBytesPerSec === null ? "—" : formatRate(disk.readBytesPerSec, units.rate)}</span>
        </div>
        <div role="cell" className="devices-physical-throughput">
          <ArrowUp size={11} aria-hidden="true"/>
          <span>{disk.writeBytesPerSec === null ? "—" : formatRate(disk.writeBytesPerSec, units.rate)}</span>
        </div>
        <div role="cell" className="devices-physical-utilization">
          <strong>{number(disk.activePercent, "%")}</strong>
          <small>Avg queue {number(disk.averageQueueLength)}</small>
          {formatDiskTime(disk.diskTimePercent) && <small
            title="PDH % Disk Time (queue-derived; may exceed 100% and is not Active time)">
            {formatDiskTime(disk.diskTimePercent)}</small>}
        </div>
      </div>)}
      {!rows.length && warming && <>
        <SkeletonRows rows={3} rowHeight={37} columns="minmax(125px,1.5fr) minmax(110px,1fr) minmax(110px,1fr) minmax(100px,.82fr)"
          label="Reading physical-disk counters" className="devices-physical-skeleton"/>
        <div className="devices-physical-empty">Reading Windows PDH physical-disk counters; rates need a second sample.</div>
      </>}
      {!rows.length && !warming && <div className="devices-physical-empty">
        {error || snapshot?.message || (ready ? "No matching physical disks" : "Physical-disk counters are unavailable")}
      </div>}
    </div>
    <div className="devices-physical-note">
      Whole-device I/O includes all volumes, background operations and cached writes.
      These numbers cannot be assigned exclusively to an individual drive letter.
      {snapshot?.durationMs !== undefined && ready
        ? " Collection " + snapshot.durationMs + " ms." : ""}
    </div>
  </section>;
}
