import {useMemo} from "react";
import {ArrowUpRight,HardDrive,Microchip,Network,Thermometer,Info} from "lucide-react";
import {PerformanceResourceItem,type PerformanceResource} from "./performance-resource-rail";
import type {CorrelatedReading} from "../lib/flight-recorder-correlation";
import type {RecorderFrame} from "../lib/flight-recorder-model";
import {recordedDeviceKey,recordedDeviceSeries} from "../lib/recorded-device-series";
import {rate,percent} from "../lib/processes";
import {useUnits} from "../lib/unit-preferences";

const GROUPS=["Disk","Network","GPU","Hardware"] as const;
function format(item:CorrelatedReading){
  return item.unit==="%"?percent(item.value):item.unit==="B/s"?rate(item.value):
    item.value.toLocaleString(undefined,{maximumFractionDigits:1})+
    (item.unit?" "+item.unit:"");
}
function tone(item:CorrelatedReading):PerformanceResource["tone"]{
  return item.group==="Disk"?"disk":item.group==="Network"?"network":
    item.group==="GPU"?"gpu":/gpu|nvidia/i.test(item.name+" "+item.id)?"gpu":"cpu";
}
export function RecordedDeviceList({matched,frames,recordingSession,selectedKey,onSelect,onInspect,canInspect}:{
  matched:readonly CorrelatedReading[];
  frames:readonly RecorderFrame[];
  recordingSession:string|undefined;
  selectedKey:string|null;
  onSelect:(key:string)=>void;
  onInspect:(item:CorrelatedReading)=>void;
  canInspect:(item:CorrelatedReading)=>boolean;
}){
  const units=useUnits();
  const plottedSeries=useMemo(()=>recordedDeviceSeries(matched,frames,recordingSession),
    [matched,frames,recordingSession]);
  const records=useMemo(()=>matched.map(item=>{
    const id=recordedDeviceKey(item);
    const plotted=plottedSeries.get(id)!;
    const offset=(item.offsetMs>=0?"+":"")+(item.offsetMs/1000).toFixed(1)+"s";
    const resource:PerformanceResource={
      id,name:item.name,tone:tone(item),detail:format(item)+" · "+offset+
        (item.source?" · "+item.source:" · chart source"),
      percent:item.unit==="%",available:true,
      values:plotted.values,timestamps:plotted.timestamps,
    };
    return {id,item,resource};
  }),[matched,plottedSeries,units]);
  const selected=records.find(record=>record.id===selectedKey)??records[0];
  return <section className="fr-device-index performance-workspace"
    aria-label="Recorded devices in the standard Performance resource style">
    <div className="fr-device-index-heading">
      <strong>Recorded devices</strong>
      <small>{records.length} independent observations</small>
    </div>
    <p className="fr-device-index-note">Measurements are native historical observations when available.
      Device clocks are independent; nearest observations are matched within ±3.5s.</p>
    {GROUPS.map(group=>{
      const entries=records.filter(record=>record.item.group===group);
      const Icon=group==="Disk"?HardDrive:group==="Network"?Network:
        group==="GPU"?Microchip:Thermometer;
      return <section className="fr-device-family" key={group}>
        <header><Icon size={13}/><strong>{group}</strong>
          <small>{entries.length} measured</small></header>
        {entries.length?<div className="fr-device-resource-rows">
          {entries.map(({id,resource})=>
            <PerformanceResourceItem key={id} resource={resource} historical
              selected={selected?.id===id} onSelect={onSelect}/>)}
        </div>:<div className="fr-device-unavailable">No matching historical observations</div>}
      </section>;
    })}
    {selected&&<section className="fr-device-context" aria-label="Selected device provenance">
      <div><strong>Selected observation</strong><span>{selected.item.name}</span></div>
      <dl>
        <div><dt>Captured</dt><dd>{new Date(selected.item.at).toLocaleTimeString()}</dd></div>
        <div><dt>Frame offset</dt><dd>{selected.item.offsetMs>=0?"+":""}{(selected.item.offsetMs/1000).toFixed(3)}s</dd></div>
        <div><dt>Value</dt><dd>{format(selected.item)}</dd></div>
        <div><dt>Provider</dt><dd>{selected.item.source??"Renderer history"}</dd></div>
        <div><dt>Generation</dt><dd>{selected.item.sourceSequence??"Unavailable"}</dd></div>
      </dl>
      <button type="button" disabled={!canInspect(selected.item)}
        title={!canInspect(selected.item)?"No verified live resource with this identity":undefined}
        onClick={()=>onInspect(selected.item)}>
        Inspect current resource <ArrowUpRight size={13}/>
      </button>
      <p><Info size={12}/> Viewing a current resource does not change this historical reading.</p>
    </section>}
  </section>;
}
