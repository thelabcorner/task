import type {HardwareHistory,HardwarePoint} from "./hardware-history";
import {recorderOffsetMs,recorderWallClockDriftMs,type RecorderFrame} from "./flight-recorder-model.ts";
export type CorrelatedReading={
  id:string;name:string;group:"Disk"|"Network"|"Hardware"|"GPU";
  value:number;unit:string;at:number;offsetMs:number;source?:string;
  sourceSequence?:number;monoAtMs?:number;
}
/** Independent OHM/NVML points already own their timestamps: inspect them
 * directly instead of allocating 2×128-element temporary arrays per sensor
 * on every Flight Recorder selection or native tick. */
function closestHardware(points:readonly HardwarePoint[],at:number,
  toleranceMs:number):{value:number;at:number;offsetMs:number}|null{
  let best:{value:number;at:number;offsetMs:number}|null=null;
  for(let i=points.length-1;i>=0;i--){
    const p=points[i];
    if(p.at<at-toleranceMs)break;
    if(p.at>at+toleranceMs||p.value===null||
      !Number.isFinite(p.at)||!Number.isFinite(p.value))continue;
    const offsetMs=p.at-at;
    if(!best||Math.abs(offsetMs)<Math.abs(best.offsetMs))
      best={value:p.value,at:p.at,offsetMs};
  }
  return best;
};
/** Only actual observations within the bounded temporal tolerance. A missing
 * sample is NOT interpolated; telemetry providers have independent clocks. */
export function closestReading(values:readonly number[]|undefined,
  timestamps:readonly number[]|undefined,at:number,toleranceMs=3500
):{value:number;at:number;offsetMs:number}|null{
  if(!values?.length||!timestamps||timestamps.length!==values.length||
    !Number.isFinite(at))return null;
  let best:{value:number;at:number;offsetMs:number}|null=null;
  for(let i=values.length-1;i>=0;i--){
    const stamp=timestamps[i],value=values[i];
    if(!Number.isFinite(stamp)||!Number.isFinite(value))continue;
    const offsetMs=stamp-at;
    if(Math.abs(offsetMs)<=toleranceMs&&
      (!best||Math.abs(offsetMs)<Math.abs(best.offsetMs))){
      best={value,at:stamp,offsetMs};
    }
  }
  return best;
}
export function correlateFrame(at:number,
  histories:Readonly<Record<string,number[]>>,
  hardware:Readonly<HardwareHistory>,
  toleranceMs=3500
):CorrelatedReading[]{
  const readings:CorrelatedReading[]=[];
  const consume=(id:string,name:string,group:CorrelatedReading["group"],unit:string,
    reading:{value:number;at:number;offsetMs:number}|null)=>{
      if(reading)readings.push({id,name,group,unit,...reading});
    };
  const diskNames=Object.keys(histories).filter(key=>key.startsWith("time:disk:")).slice(0,24);
  for(const key of diskNames){
    const instance=key.slice("time:disk:".length),time=histories[key];
    consume("disk:"+instance,"Disk "+instance,"Disk","%",
      closestReading(histories["disk:"+instance],time,at,toleranceMs));
  }
  const networkNames=Object.keys(histories).filter(key=>key.startsWith("time:net:")).slice(0,24);
  for(const key of networkNames){
    const name=key.slice("time:net:".length),time=histories[key];
    consume("net:"+name,name,"Network","B/s",
      closestReading(histories["net:"+name],time,at,toleranceMs));
  }
  let checked=0;
  for(const [id,series] of Object.entries(hardware)){
    if(++checked>650)break;
    if(!["Temperature","Power","Clock","Load"].includes(series.kind))continue;
    // Prefer physical CPU/GPU package readings; never attribute a generic
    // board temperature to the CPU.
    if(!/(?:cpu|gpu|nvml)/i.test(series.parent))continue;
    const reading=closestHardware(series.points,at,toleranceMs);
    consume(id,series.parent.replace(/^(ohm|lhm):/,"")+" · "+series.kind,
      "Hardware",series.unit,reading);
  }
  return readings.sort((a,b)=>Math.abs(a.offsetMs)-Math.abs(b.offsetMs)
    ||a.group.localeCompare(b.group)||a.name.localeCompare(b.name)).slice(0,18);
}

/** Prefer native capture-time evidence: it survives after short frontend
 * chart histories are evicted. For absent provider families only, allow
 * fresh renderer histories as explicitly independently timestamped fallback.
 */
export function correlateRecordedFrame(
  frame:RecorderFrame,
  histories:Readonly<Record<string,number[]>>,
  hardware:Readonly<HardwareHistory>,
  toleranceMs=3500,
):CorrelatedReading[]{
  const native=(frame.evidence??[]).filter(reading=>
    Number.isFinite(reading.at)&&Number.isFinite(reading.value)&&
    Number.isFinite(frame.capturedAt)&&
    Math.abs(recorderOffsetMs(frame,reading))<=toleranceMs&&
    ["Disk","Network","Hardware","GPU"].includes(reading.group)
  ).map(reading=>({...reading,offsetMs:recorderOffsetMs(frame,reading)}));
  const nativeGroups=new Set(native.map(item=>item.group));
  const wallClockUncertain=(frame.evidence??[]).some(
    item=>Math.abs(recorderWallClockDriftMs(frame,item)??0)>2000);
  // Browser chart histories have wall timestamps only. After detecting a
  // wall-clock discontinuity, never fabricate alignment to these caches.
  const supplements=(wallClockUncertain?[]:
    correlateFrame(frame.capturedAt,histories,hardware,toleranceMs))
    .filter(item=>!nativeGroups.has(item.group));
  const all=[...native,...supplements];
  const seen=new Set<string>();
  const distinct=all.filter(item=>{
    const identity=item.group+"|"+item.id+"|"+item.name;
    if(seen.has(identity))return false;
    seen.add(identity);
    return true;
  }).sort((a,b)=>a.group.localeCompare(b.group)||
    Math.abs(a.offsetMs)-Math.abs(b.offsetMs)||
    a.name.localeCompare(b.name));
  // Give each provider family an equal, bounded number of slots. A system
  // with many PDH disks must not hide its only CPU thermal observation.
  const perGroup=new Map<string,number>();
  return distinct.filter(item=>{
    const count=perGroup.get(item.group)??0;
    if(count>=6)return false;
    perGroup.set(item.group,count+1);
    return true;
  });
}
