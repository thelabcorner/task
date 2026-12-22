import {memo, useMemo, useState, type ReactNode} from "react";
import type {PhysicalDisk} from "../hooks/use-physical-disks";
import type {DiskVolume} from "../hooks/use-device-monitor";
import {volumeSeriesKey} from "../lib/disk-volume-history";
import {GpuPlot} from "./gpu-performance-dashboard";
import {bytes,percent,rate} from "../lib/processes";
import {diskLetters,matchingMountedVolumes} from "../lib/disk-display";
import {ContextMenu, type MenuEntry} from "./context-menu";
import {TimelineFoot, newestTime, timelineMenuEntries} from "./timeline-secondary";

const EMPTY:readonly number[]=[];
type Series=Readonly<Record<string,readonly number[]>>;
type Props={
  disk:PhysicalDisk; mounted:readonly DiskVolume[]; series:Series;
  grid:boolean;
  metric:"active"|"transfer";
  onMetric:(next:"active"|"transfer")=>void;
  actions:ReactNode;
  onInspectTime?:(at:number)=>void;
};
export const DiskVolumeDashboard=memo(function DiskVolumeDashboard({
  disk,mounted,series,grid,metric,onMetric,actions,onInspectTime,
}:Props){
  const byLetter=useMemo(()=>new Map((disk.volumes??[]).map(volume=>[volume.letter,volume])),
    [disk.volumes]);
  const letters=diskLetters(disk);
  const [menu,setMenu]=useState<{x:number;y:number;at:number|null}|null>(null);
  const anchorAt=()=>newestTime(series["time:disk:"+disk.instance]??EMPTY);
  const inspectionEntries:MenuEntry[]=[
    ...timelineMenuEntries(anchorAt),
    {type:"separator",id:"flight-recorder"},
    {id:"inspect-flight-recorder",label:"Inspect this time in Flight Recorder",
      disabled:menu?.at===null||menu?.at===undefined||!onInspectTime,
      onSelect:()=>{if(menu?.at!==null&&menu?.at!==undefined)onInspectTime?.(menu.at);}},
  ];
  const now=(value:number|null|undefined,percentUnit=false)=>
    value==null||!Number.isFinite(value)?"Unavailable":
    percentUnit?percent(value):rate(value);
  return <section className="disk-volume-dashboard" aria-label="Measured per-volume disk activity">
    <header className="disk-volume-dashboard-head">
      <div className="gpu-layout-segment" role="group" aria-label="Volume graph metric">
        <button type="button" aria-pressed={metric==="active"}
          className={metric==="active"?"active":""}
          onClick={()=>onMetric("active")}>Active time</button>
        <button type="button" aria-pressed={metric==="transfer"}
          className={metric==="transfer"?"active":""}
          onClick={()=>onMetric("transfer")}>Throughput</button>
      </div>
      {actions}
    </header>
    {letters.length ? <div className="disk-volume-graph-grid">
      {letters.map(letter=>{
        const volume=byLetter.get(letter);
        const values=series[volumeSeriesKey(disk.instance,letter,metric)]??EMPTY;
        const timestamp=series[volumeSeriesKey(disk.instance,letter,"active").replace(/:active$/,":time")]??EMPTY;
        const capacity=matchingMountedVolumes(
          {...disk,volumeLetters:[letter]},mounted)[0];
        const max=metric==="active"?100:Math.max(1024,
          ...values.filter(Number.isFinite).slice(-90),0)*1.1;
        const description=metric==="active"
          ?"Windows LogicalDisk active time, independently measured for "+letter
          :"Windows LogicalDisk read + write throughput, independently measured for "+letter;
        return <div className="disk-volume-instrument" key={letter}>
          <GpuPlot title={letter+(capacity?.name ? " · "+capacity.name:"")}
            liveOnly
            description={description} values={values} timestamps={timestamp}
            grid={grid} max={max}
             format={metric==="active"?percent:rate} tone="disk"
             onOpenMenu={(x,y,at)=>setMenu({x,y,at})}/>
          <div className="disk-volume-instrument-stats">
            <span>Active <strong>{now(volume?.activePercent,true)}</strong></span>
            <span>Read <strong>{now(volume?.readBytesPerSec)}</strong></span>
            <span>Write <strong>{now(volume?.writeBytesPerSec)}</strong></span>
            {capacity&&<span>Used <strong>{bytes(capacity.usedBytes)} / {bytes(capacity.totalBytes)}</strong></span>}
          </div>
        </div>;
      })}
    </div> : <p className="performance-volume-empty" role="status">
      Windows has not exposed any assigned drive letters for this physical disk.
      Device-wide measurements remain available under Overall.
    </p>}
    {letters.length>0&&<TimelineFoot note="Volume history is live-only"/>}
    <details className="performance-counter-note"><summary>About volume counters</summary>
      <p>A physical disk can contain multiple logical volumes.
      LogicalDisk readings are separately collected; their percentages are not additive.
      Disk-wide activity can include metadata, unmounted partitions, or other device I/O.
      Spanned volumes may access more than one physical disk.
      {disk.volumeMappingSource!=="windows-ioctl"?
        " Direct Windows volume-to-disk extent verification is unavailable for this device.":""}
      </p>
     </details>
     {menu&&<ContextMenu label="Disk volume history"
       position={{x:menu.x,y:menu.y}} entries={inspectionEntries}
       onClose={()=>setMenu(null)}/>}
   </section>
 });
