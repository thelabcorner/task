import { SearchField } from "./ui/workbench";
import { CompactSelect } from "./compact-select";
import {useMemo,useState} from "react";
import {Activity,Thermometer,Info,ArrowUp,ArrowDown,X,Plus} from "lucide-react";
import type {RecorderFrame} from "../lib/flight-recorder-model";
import {closestRecordedHardware,
  hardwareKey,type RecordedHardwareIndex} from "../lib/recorded-hardware-history";
import {MAX_HARDWARE_CHANNELS,hardwareKeyLabel,hardwareTrack} from "../lib/recorder-hardware-channels";
import {recorderTimelineAt} from "../lib/flight-recorder-navigation";
import {nearestRecorderFrame,type RecorderPlotModel} from "../lib/flight-recorder-plot";

function reading(value:number|null,unit:string){
  return value===null||!Number.isFinite(value)?"Unavailable":
    value.toLocaleString(undefined,{maximumFractionDigits:2})+(unit?" "+unit:"");
}
function humanTime(time:number){return new Date(time).toLocaleTimeString(undefined,
  {hour:"2-digit",minute:"2-digit",second:"2-digit"});}
export function RecordedHardwarePanel({frames,selected,index,channelKeys,automatic,onChannelChange,onResetChannels,plot}:{
  frames:readonly RecorderFrame[];selected:RecorderFrame|null;
  plot:RecorderPlotModel;
  index:RecordedHardwareIndex;channelKeys:readonly string[];automatic:boolean;
  onChannelChange:(key:string,action:"toggle"|"up"|"down")=>void;onResetChannels:()=>void;
}){
  const mono=plot.mono;
  const byKey=useMemo(()=>new Map(index.sensors.map(s=>[hardwareKey(s.source,s.id),s])),[index]);
  const pinned=useMemo(()=>new Set(channelKeys),[channelKeys]);
  const [filter,setFilter]=useState("All");
  const [device,setDevice]=useState("");
  const [query,setQuery]=useState("");
  const [sensorKey,setSensorKey]=useState<string|null>(null);
  const [limit,setLimit]=useState(80);
  const kinds=useMemo(()=>["All",...new Set(index.sensors.map(s=>s.kind))],[index]);
  const devices=useMemo(()=>[...new Set(index.sensors.map(s=>s.parent))].sort(),[index]);
  const candidates=useMemo(()=>{
    const search=query.trim().toLocaleLowerCase();
    return index.sensors.filter(sensor=>
      (filter==="All"||sensor.kind===filter)&&
      (!device||sensor.parent===device)&&
      (!search||[sensor.name,sensor.parent,sensor.kind,sensor.source,sensor.id]
        .some(value=>value.toLocaleLowerCase().includes(search))));
  },[index.sensors,filter,query,device]);
  const inspected=candidates.find(row=>hardwareKey(row.source,row.id)===sensorKey)??candidates[0];
  const active=inspected&&selected?closestRecordedHardware(inspected,selected,3500,mono):null;
  const minAt=nearestRecorderFrame(frames,mono,plot.start,plot.end,0,plot.ordered)?.capturedAt;
  const maxAt=nearestRecorderFrame(frames,mono,plot.start,plot.end,1,plot.ordered)?.capturedAt;
  const selectedAt=selected?recorderTimelineAt(selected,mono):NaN;
  const chart=useMemo(()=>{
    const track=inspected?hardwareTrack(inspected,hardwareKey(inspected.source,inspected.id),plot):null;
    const min=track?.min??0,max=track?.max??1;
    const points=track?.points.map(p=>({x:7+p.x*306,y:89-(p.value-min)/Math.max(1e-12,max-min)*82,
      startsSegment:p.startsSegment}))??[];
    const path=points.map(p=>(p.startsSegment?"M":"L")+p.x.toFixed(2)+","+p.y.toFixed(2)).join(" ");
    return {points,path,min,max};
  },[inspected,plot]);
  const sourceDistance=(item:typeof index.coverage[number])=>
    mono?Math.abs((item.monoAtMs??NaN)-selectedAt):Math.abs(item.at-selectedAt);
  const sourceStatus=useMemo(()=>{
    if(!selected)return [];
    const latest=new Map<string,typeof index.coverage[number]>();
    for(const item of index.coverage){
      if(item.recordingSession&&selected.recordingSession&&item.recordingSession!==selected.recordingSession)continue;
      const time=mono?item.monoAtMs??NaN:item.at;
      if(!Number.isFinite(time)||time>selectedAt+3500)continue;
      const prior=latest.get(item.source);
      const priorTime=mono?prior?.monoAtMs??NaN:prior?.at??NaN;
      if(!prior||Math.abs(time-selectedAt)<Math.abs(priorTime-selectedAt))latest.set(item.source,item);
    }
    return [...latest.values()];
  },[index.coverage,selected,selectedAt,mono]);
  const displayed=candidates.slice(0,limit);
  return <section className="fr-hardware-recording" aria-label="Recorded hardware black box">
    <div className="fr-section-heading"><strong><Thermometer size={13}/> Hardware history</strong>
      <span>{index.sensors.length} recorded sensors</span></div>
    <p className="fr-hardware-explainer">Native source observations from the recording, not current Hardware tab
      values. Missing readings and gaps are never interpolated.</p>
    <section className="fr-hardware-channel-manager" aria-label="Hardware timeline channels">
      <div className="fr-section-heading"><strong>Timeline channels</strong>
        <span>{channelKeys.length}/{MAX_HARDWARE_CHANNELS} · {automatic?"Automatic":"Custom"}</span></div>
      <div className="fr-channel-manager-actions">
        <button type="button" onClick={onResetChannels} disabled={automatic}>Reset to automatic</button>
      </div>
      {channelKeys.map((key,i)=>{
        const sensor=byKey.get(key);
        const name=sensor?.name??hardwareKeyLabel(key);
        return <div className="fr-channel-manager-row" key={key}>
          <span title={sensor?.parent??key}><strong>{name}</strong><small>{sensor?.parent??"Not present in this window"}</small></span>
          <button type="button" title="Move up" aria-label={"Move "+name+" up"} disabled={i===0}
            onClick={()=>onChannelChange(key,"up")}><ArrowUp size={12}/></button>
          <button type="button" title="Move down" aria-label={"Move "+name+" down"} disabled={i===channelKeys.length-1}
            onClick={()=>onChannelChange(key,"down")}><ArrowDown size={12}/></button>
          <button type="button" title="Remove channel" aria-label={"Remove "+name+" from timeline"}
            onClick={()=>onChannelChange(key,"toggle")}><X size={12}/></button>
        </div>;
      })}
      {!channelKeys.length&&<p className="fr-hardware-explainer">Select a sensor below to add its historical graph.</p>}
    </section>
    <div className="fr-hardware-controls">
      <SearchField className="fr-hardware-query" label="Search recorded hardware"
        suggestions={offer => candidates.forEach(s => {
          offer(s.name, "Sensor", s.kind);
          offer(s.parent, "Device");
          offer(s.kind, "Reading");
        })}
        placeholder="Find a sensor or device" searchType="search" value={query} onChange={next => { setQuery(next); setLimit(80); }}/>
      <CompactSelect ariaLabel="Hardware measurement type" value={filter}
        options={(!kinds.includes(filter)?[...kinds,filter]:kinds).map(value=>({value,label:value==="All"?"All measurements":value}))}
        onChange={next=>{setFilter(next);setLimit(80);}}/>
    </div>
    <CompactSelect className="fr-hardware-device-filter" ariaLabel="Recorded hardware device" value={device}
      options={[{value:"",label:"All devices"},...(!devices.includes(device)&&device?[...devices,device]:devices).filter(Boolean).map(value=>({value,label:value}))]}
      onChange={next=>{setDevice(next);setLimit(80);}}/>
    {inspected&&<section className="fr-hardware-selected" aria-label="Sensor history">
      <div className="fr-hardware-selected-heading"><strong title={inspected.id}>{inspected.name}</strong>
        <span>{inspected.kind}</span></div>
      <button type="button" className="fr-channel-pin"
        aria-pressed={pinned.has(hardwareKey(inspected.source,inspected.id))}
        disabled={!pinned.has(hardwareKey(inspected.source,inspected.id))&&channelKeys.length>=MAX_HARDWARE_CHANNELS}
        onClick={()=>onChannelChange(hardwareKey(inspected.source,inspected.id),"toggle")}>
        {pinned.has(hardwareKey(inspected.source,inspected.id))?<X size={12}/>:<Plus size={12}/>}
        {pinned.has(hardwareKey(inspected.source,inspected.id))?"Remove from timeline":"Add to timeline"}
      </button>
      <p title={inspected.parent}>{inspected.parent} · {inspected.source}</p>
      <div className="fr-hardware-selected-value">
        <strong>{reading(active?.value??null,inspected.unit)}</strong>
        <span>{active?humanTime(active.at)+" · "+active.quality:
          "No observation within ±3.5 seconds"}</span>
      </div>
      {chart.points.length?<svg viewBox="0 0 320 96" role="img"
        aria-label={"Historical "+inspected.name+" measurements"}
        className="fr-hardware-chart" preserveAspectRatio="none">
        <line x1="7" y1="89" x2="313" y2="89" stroke="currentColor" opacity=".15"/>
        <line x1="7" y1="7" x2="313" y2="7" stroke="currentColor" opacity=".15"/>
        <path d={chart.path} fill="none" stroke="currentColor"
          strokeWidth="1.7" vectorEffect="non-scaling-stroke"/>
        {chart.points.map((point,i)=>
          (point.startsSegment||i===chart.points.length-1)&&<circle key={i}
            cx={point.x} cy={point.y} r="1.6" fill="currentColor"/>)}
        {Number.isFinite(selectedAt)&&selectedAt>=plot.start&&selectedAt<=plot.end&&
          <line x1={7+(selectedAt-plot.start)/Math.max(1,plot.end-plot.start)*306}
            x2={7+(selectedAt-plot.start)/Math.max(1,plot.end-plot.start)*306}
            y1="0" y2="96" stroke="currentColor" opacity=".6" strokeDasharray="3 3"/>}
      </svg>:<div className="fr-empty">No numeric observations in this recording window.</div>}
      <div className="fr-hardware-chart-footer">
        <span>{minAt===undefined?"—":humanTime(minAt)}</span><span>{chart.points.length?reading(chart.min,inspected.unit)+" – "+reading(chart.max,inspected.unit):"—"}</span>
        <span>{maxAt===undefined?"—":humanTime(maxAt)}</span>
      </div>
      <small>{inspected.points.length} source observations ·
        No derived samples or last-value carry</small>
    </section>}
    <div className="fr-hardware-table-heading"><strong>Sensor inventory</strong>
      <span>{candidates.length} matching</span></div>
    <div className="fr-hardware-rows" role="list" aria-label="Recorded hardware sensors">
      {displayed.map(sensor=>{
        const key=hardwareKey(sensor.source,sensor.id);
        const point=selected?closestRecordedHardware(sensor,selected,3500,mono):null;
        return <div role="listitem" key={key} className="fr-hardware-inventory-row"><button type="button"
          className={sensor===inspected?"selected":undefined}
          aria-pressed={sensor===inspected} title={sensor.id} onClick={()=>setSensorKey(key)}>
          <span><strong>{sensor.name}{pinned.has(key)?" · Pinned":""}</strong><small>{sensor.parent}</small></span>
          <span><strong>{reading(point?.value??null,sensor.unit)}</strong>
            <small>{sensor.kind}</small></span>
        </button><button type="button" className="fr-inventory-pin"
          aria-label={(pinned.has(key)?"Remove ":"Add ")+sensor.name+(pinned.has(key)?" from timeline":" to timeline")}
          aria-pressed={pinned.has(key)} title={pinned.has(key)?"Remove from timeline":"Add to timeline"}
          disabled={!pinned.has(key)&&channelKeys.length>=MAX_HARDWARE_CHANNELS}
          onClick={()=>onChannelChange(key,"toggle")}>{pinned.has(key)?<X size={12}/>:<Plus size={12}/>}</button></div>;
      })}
    </div>
    {candidates.length>displayed.length&&<button className="fr-hardware-more"
      onClick={()=>setLimit(value=>Math.min(candidates.length,value+80))} type="button">
      Show more sensors ({candidates.length-displayed.length} remaining)
    </button>}
    {!candidates.length&&<p className="fr-empty">{index.sensors.length?
      "No matching recorded sensors.":"No hardware observations are present in the retained window."}</p>}
    {sourceStatus.length>0&&<section className="fr-hardware-sources">
      <div className="fr-section-heading"><strong><Activity size={12}/> Source health</strong></div>
      {sourceStatus.map(source=><div key={source.source}>
        <span>{source.source}</span><strong>{selected &&
           sourceDistance(source)>3500?"Stale ("+source.status+")":source.status}</strong>
        <small>{humanTime(source.at)} · seq {source.sourceSequence}</small>
        {source.message&&<small title={source.message}>{source.message}</small>}
      </div>)}
    </section>}
    <p className="fr-hardware-explainer"><Info size={12}/>
      Only sensors supplied by native collectors are recordable; an absent sensor is not evidence
      that its temperature, voltage, or activity was zero.</p>
  </section>;
}
