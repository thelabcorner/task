import { Activity, ArrowUpLeft, Cpu, Folder, Globe, Hash, HardDrive, Layers, ListFilter,
  MemoryStick, Network, Palette, Search, Settings2, User, type LucideIcon } from "lucide-react";
import { bytes, percent } from "../../lib/processes";
import type { PickItem } from "../../lib/search-suggestions";
import { ProcessIcon } from "../process-icon";

const icons: Record<string, LucideIcon> = {
  Filter: ListFilter, PID: Hash, Path: Folder, Port: Globe, Address: Network,
  Theme: Palette, Module: Layers, Adapter: Network, Volume: HardDrive, Disk: HardDrive,
  Sensor: Activity, Signal: Activity, Reading: Activity, Resource: Cpu,
  Account: User, Service: Settings2, Status: Activity, Thread: Cpu, GPU: Cpu,
  Device: HardDrive, Contributor: Layers, "Signal type": Activity,
};

function Match({ item }: { item: PickItem }) {
  const end = item.start + item.length;
  return <span className="wb-match">{item.text.slice(0,item.start)}
    <mark>{item.text.slice(item.start,end)}</mark>{item.text.slice(end)}</span>;
}

export function resultDetail(item: PickItem) {
  const s = item.summary;
  if (!s) return item.executable || item.detail || item.text;
  const path = s.mixed ? "Multiple or unknown executable paths" : s.executable || "Path unavailable";
  return (s.count === 1 ? "PID " + s.pid : s.count + " instances") + " · " + path;
}

export function CompletionRow({ item }: { item: PickItem }) {
  const s = item.summary;
  if (!s) {
    const Icon = icons[item.kind] || Search;
    return <>
      {item.executable !== undefined
        ? <ProcessIcon executable={item.executable} name={item.text}/>
        : <Icon aria-hidden="true"/>}
      <Match item={item}/>
      <small>{item.detail || item.kind}</small><ArrowUpLeft aria-hidden="true"/>
    </>;
  }
  const cpu = percent(s.cpu);
  const memory = Number.isFinite(s.memory) ? bytes(s.memory) : "—";
  const multiple = s.count > 1;
  return <>
    <ProcessIcon executable={s.executable} name={s.name}/>
    <div className="wb-result-identity">
      {item.kind === "Process" ? <Match item={item}/> : <strong>{s.name}</strong>}
      {item.kind === "Path" && <div className="wb-result-path"><Match item={item}/></div>}
    </div>
    <small className="wb-result-id" aria-label={multiple ? s.count + " instances" : "PID " + s.pid}>
      {multiple ? <><Layers aria-hidden="true"/>{s.count}</> :
        item.kind === "PID" ? <><b>PID</b><Match item={item}/></> : "PID " + s.pid}
    </small>
    <div className="wb-result-cpu" aria-label={"CPU " + cpu}>
      <i aria-hidden="true" style={{ width: Number.isFinite(s.cpu) ? Math.min(s.cpu,100) + "%" : 0 }}/>
      {cpu}
    </div>
    <div className="wb-result-memory" aria-label={"Memory " + memory}>{memory}</div>
  </>;
}

export function CompletionHead({ recorded }: { recorded: boolean }) {
  return <div className="wb-result-head" aria-hidden="true">
    <span>{recorded ? "Recorded processes" : "Processes"}</span>
    <span>PID / Count</span>
    <span><Cpu/>CPU</span>
    <span><MemoryStick/>Memory</span>
  </div>;
}
