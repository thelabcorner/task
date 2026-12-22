import type {RecorderFrame,RecordedEvidence} from "./flight-recorder-model";

export type RecordedHardwareSensor = {
  id:string;parent:string;name:string;kind:string;unit:string;value:number|null;
};
export type RecordedHardwareSnapshot = {
  sequence:number;capturedAt:number;capturedMonoMs?:number;
  source:string;status:"initializing"|"ready"|"unavailable";
  message?:string|null;sensors:RecordedHardwareSensor[];
};
export type HardwareObservation = {
  at:number;monoAtMs?:number;sourceSequence:number;
  value:number|null;quality:"measured"|"unavailable";
  recordingSession?:string;
  native?:boolean;
};
export type RecordedHardwareSeries = {
  id:string;source:string;parent:string;name:string;kind:string;unit:string;
  points:HardwareObservation[];
};
export type RecordedHardwareCoverage = {
  source:string;at:number;sourceSequence:number;status:string;message?:string|null;
  monoAtMs?:number;recordingSession?:string;
};
export interface RecordedHardwareIndex {
  sensors:RecordedHardwareSeries[];coverage:RecordedHardwareCoverage[];
  earliestAt:number|null;latestAt:number|null;
}
type TimedObservation={at:number;monoAtMs?:number;recordingSession?:string};
const clockOrder=new WeakMap<readonly TimedObservation[],{wall:boolean;mono:boolean}>();
function orderedClock(points:readonly TimedObservation[],mono:boolean):boolean{
  let order=clockOrder.get(points);
  if(!order){
    let wall=true,monotonic=true,lastWall=-Infinity,lastMono=-Infinity;
    for(const point of points){
      const time=point.monoAtMs??NaN;
      if(!Number.isFinite(point.at)||point.at<lastWall)wall=false;
      if(!Number.isFinite(time)||time<=0||time<lastMono)monotonic=false;
      lastWall=point.at;lastMono=time;
    }
    order={wall,mono:monotonic};clockOrder.set(points,order);
  }
  return mono?order.mono:order.wall;
}
/** Half-open bounds in original order; unsorted/mixed clocks keep the exact
 * conservative scan. Never sort or substitute a source timestamp here. */
function clockBounds(points:readonly TimedObservation[],start:number,end:number,mono:boolean):readonly [number,number]{
  if(!orderedClock(points,mono)||!Number.isFinite(start)||!Number.isFinite(end)||start>end)return [0,points.length];
  const bound=(target:number,upper:boolean)=>{
    let lo=0,hi=points.length;
    while(lo<hi){const mid=(lo+hi)>>>1,time=mono?points[mid].monoAtMs!:points[mid].at;
      if(time<target||(upper&&time===target))lo=mid+1;else hi=mid;}
    return lo;
  };
  return [bound(start,false),bound(end,true)];
}
export type HardwareRecorderFrame = RecorderFrame & {
  /** Optional sparse source generations. A source sample is represented once,
   * not repeated in every process sample. Older archives omit this field. */
  hardwareSnapshots?:RecordedHardwareSnapshot[];
};
const validTime=(at:number)=>Number.isSafeInteger(at)&&at>0;
const validValue=(value:number|null):value is number=>
  typeof value==="number"&&Number.isFinite(value);
export const hardwareKey=(source:string,id:string)=>source+"\\u0000"+id;
function inferredKind(e:RecordedEvidence):string{
  if(e.unit==="°C")return "Temperature";
  if(e.unit==="RPM")return "Fan";
  if(e.unit==="W")return "Power";
  if(e.unit==="V")return "Voltage";
  if(e.unit==="A")return "Current";
  if(e.unit==="MHz"||e.unit==="Hz")return "Clock";
  if(e.unit==="B/s")return "Throughput";
  if(e.unit==="%")return "Load";
  return "Other";
}
function inferredParent(e:RecordedEvidence):string{
  if(e.id.startsWith("ohm:")||e.id.startsWith("lhm:")){
    const sensorPath=e.id.slice(4);
    return sensorPath.slice(0,sensorPath.lastIndexOf("/"))||sensorPath;
  }
  if(e.id.startsWith("nvml:"))return e.id.slice(0,e.id.lastIndexOf("/"));
  return e.source;
}
/** Materializes only retained source generations. Native sparse frames take
 * precedence over selected legacy evidence; no samples are extrapolated. */
export function buildRecordedHardwareIndex(
  frames:readonly HardwareRecorderFrame[],
):RecordedHardwareIndex{
  const byKey=new Map<string,RecordedHardwareSeries>();
  const bySource=new Map<string,RecordedHardwareSeries[]>();
  const coverage:RecordedHardwareCoverage[]=[];
  const seenSamples=new Set<string>();
  const seenCoverage=new Set<string>();
  const upsert=(source:string,sensor:Omit<RecordedHardwareSensor,"value">,
    value:number|null,at:number,sourceSequence:number,monoAtMs?:number,recordingSession?:string,native=false)=>{
    if(!validTime(at)||!sensor.id||!source||!Number.isSafeInteger(sourceSequence))return;
    const key=hardwareKey(source,sensor.id);
    let series=byKey.get(key);
    if(!series){
      series={id:sensor.id,source,parent:sensor.parent,name:sensor.name,
        kind:sensor.kind,unit:sensor.unit,points:[]};
      byKey.set(key,series);
      const siblings=bySource.get(source);
      if(siblings)siblings.push(series);
      else bySource.set(source,[series]);
    }
    // Native generations are deduplicated once per source generation and
    // each sensor appears once in its generation. Only the legacy ranked
    // evidence needs per-reading deduplication across process frames.
    if(!native){
      const identity=key+"\\u0000"+(recordingSession??"")+"\\u0000"+sourceSequence+"\\u0000"+at;
      if(seenSamples.has(identity))return;
      seenSamples.add(identity);
    }
    series.points.push({at,monoAtMs,sourceSequence,recordingSession,native,
      value:validValue(value)?value:null,
      quality:validValue(value)?"measured":"unavailable"});
  };
  const nativeGenerations=new Set<string>();
  for(const frame of frames){
    for(const snapshot of frame.hardwareSnapshots??[]){
      if(!validTime(snapshot.capturedAt)||!snapshot.source||
        !Number.isSafeInteger(snapshot.sequence))continue;
      const stamp=snapshot.source+"\\u0000"+(frame.recordingSession??"")+"\\u0000"+snapshot.sequence+"\\u0000"+snapshot.capturedAt;
      if(seenCoverage.has(stamp))continue;
      seenCoverage.add(stamp);
      nativeGenerations.add(stamp);
      coverage.push({source:snapshot.source,at:snapshot.capturedAt,
        sourceSequence:snapshot.sequence,status:snapshot.status,message:snapshot.message,
        monoAtMs:snapshot.capturedMonoMs,recordingSession:frame.recordingSession});
      const present=new Set<string>();
      if(snapshot.status==="ready"){
        for(const sensor of snapshot.sensors){
          if(!sensor.id||present.has(sensor.id))continue;
          present.add(sensor.id);
          upsert(snapshot.source,sensor,sensor.value,snapshot.capturedAt,
            snapshot.sequence,snapshot.capturedMonoMs,frame.recordingSession,true);
        }
      }
      // An inactive WMI provider cannot contribute a measurement to this generation.
      // Preserve the former provider's history with an explicit break on switching.
      const inactive = snapshot.source === "OpenHardwareMonitor WMI" ? "LibreHardwareMonitor WMI"
        : snapshot.source === "LibreHardwareMonitor WMI" ? "OpenHardwareMonitor WMI" : null;
      if (inactive) for (const series of bySource.get(inactive) ?? []) {
        upsert(inactive,series,null,snapshot.capturedAt,snapshot.sequence,
          snapshot.capturedMonoMs,frame.recordingSession,true);
      }
      // Record disappearance and provider failures as null, not zero.
      for(const series of bySource.get(snapshot.source)??[]){
        if(!present.has(series.id))
          upsert(snapshot.source,series,null,snapshot.capturedAt,
            snapshot.sequence,snapshot.capturedMonoMs,frame.recordingSession,true);
      }
    }
  }
  for(const frame of frames){
    for(const e of frame.evidence??[]){
      if(e.group!=="Hardware"&&!(e.group==="GPU"&&/NVML/i.test(e.source)))continue;
      if(nativeGenerations.has(e.source+"\\u0000"+(frame.recordingSession??"")+"\\u0000"+(e.sourceSequence??e.at)+"\\u0000"+e.at))continue;
      if(!validValue(e.value)||!validTime(e.at))continue;
      upsert(e.source,{id:e.id,parent:inferredParent(e),name:e.name,
        kind:inferredKind(e),unit:e.unit},e.value,e.at,
        e.sourceSequence??e.at,e.monoAtMs,frame.recordingSession);
    }
  }
  const sensors=[...byKey.values()];
  for(const s of sensors){
    s.points.sort((a,b)=>a.at-b.at||a.sourceSequence-b.sourceSequence);
  }
  sensors.sort((a,b)=>a.parent.localeCompare(b.parent)||
    a.kind.localeCompare(b.kind)||a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
  coverage.sort((a,b)=>a.at-b.at);
  let earliestAt:number|null=null,latestAt:number|null=null;
  for(const c of coverage){
    earliestAt=earliestAt===null?c.at:Math.min(earliestAt,c.at);
    latestAt=latestAt===null?c.at:Math.max(latestAt,c.at);
  }
  for(const s of sensors)for(const p of s.points){
    earliestAt=earliestAt===null?p.at:Math.min(earliestAt,p.at);
    latestAt=latestAt===null?p.at:Math.max(latestAt,p.at);
  }
  return {sensors,coverage,earliestAt,latestAt};
}
/** Window by acquisition time, not by the process frame that happened to
 * carry a generation. This also recovers late publications at zoom edges. */
export function windowRecordedHardwareIndex(index:RecordedHardwareIndex,
  domain:{start:number;end:number;mono:boolean},session?:string):RecordedHardwareIndex{
  const inside=(p:{at:number;monoAtMs?:number;recordingSession?:string})=>{
    if(domain.mono&&p.recordingSession!==session)return false;
    const at=domain.mono?p.monoAtMs:p.at;
    return at!==undefined&&Number.isFinite(at)&&at>=domain.start&&at<=domain.end;
  };
  const sensors:RecordedHardwareSeries[]=[];
  let earliestAt:number|null=null,latestAt:number|null=null;
  const include=(at:number)=>{
    earliestAt=earliestAt===null?at:Math.min(earliestAt,at);
    latestAt=latestAt===null?at:Math.max(latestAt,at);
  };
  for(const sensor of index.sensors){
    const [first,last]=clockBounds(sensor.points,domain.start,domain.end,domain.mono);
    const points:HardwareObservation[]=[];
    for(let i=first;i<last;i++)if(inside(sensor.points[i]))points.push(sensor.points[i]);
    if(!points.length)continue;
    for(const p of points)include(p.at);
    sensors.push({...sensor,points});
  }
  const [first,last]=clockBounds(index.coverage,domain.start,domain.end,domain.mono);
  const coverage:RecordedHardwareCoverage[]=[];
  for(let i=first;i<last;i++)if(inside(index.coverage[i]))coverage.push(index.coverage[i]);
  for(const c of coverage)include(c.at);
  return {sensors,coverage,earliestAt,latestAt};
}
/** No last-value carry or interpolation; source acquisition clocks are
 * compared using monotonic epochs when the selected frame has one. */
export function closestRecordedHardware(
  series:RecordedHardwareSeries,frame:Pick<RecorderFrame,"capturedAt"|"capturedMonoMs"|"recordingSession">,
  toleranceMs=3500,clockMode?:boolean,
):HardwareObservation|null{
  let best:HardwareObservation|null=null;
  let distance=Infinity;
  const explicitMono=clockMode===true&&frame.capturedMonoMs!=null&&frame.capturedMonoMs>0;
  const target=explicitMono?frame.capturedMonoMs!:frame.capturedAt;
  const [first,last]=clockMode===false||explicitMono?clockBounds(series.points,target-toleranceMs,target+toleranceMs,explicitMono):[0,series.points.length];
  for(let i=first;i<last;i++){
    const point=series.points[i];
    if(point.recordingSession&&frame.recordingSession&&point.recordingSession!==frame.recordingSession)continue;
    const monotonic=clockMode!==false&&point.monoAtMs!=null&&frame.capturedMonoMs!=null&&
      point.monoAtMs>0&&frame.capturedMonoMs>0;
    if(clockMode===true&&!monotonic)continue;
    const offset=monotonic?point.monoAtMs!-frame.capturedMonoMs!:point.at-frame.capturedAt;
    if(!Number.isFinite(offset)||Math.abs(offset)>toleranceMs)continue;
    if(Math.abs(offset)<distance||(Math.abs(offset)===distance&&
      point.at>(best?.at??0))){
      distance=Math.abs(offset);best=point;
    }
  }
  return best;
}
/** Separates disconnected observations into distinct SVG strokes. */
export function recordedHardwarePaths(
  points:readonly HardwareObservation[],startAt:number,endAt:number,
  width=320,height=90,padding=6,gapMs=7500,
):{paths:string[];min:number;max:number}{
  const measured=points.filter(p=>validValue(p.value)&&p.at>=startAt&&p.at<=endAt);
  if(!measured.length)return {paths:[],min:0,max:1};
  let min=Infinity,max=-Infinity;
  for(const point of measured){
    min=Math.min(min,point.value!);max=Math.max(max,point.value!);
  }
  if(min===max){const delta=Math.max(1,Math.abs(min)*.05);min-=delta;max+=delta;}
  const x=(t:number)=>padding+(t-startAt)/Math.max(1,endAt-startAt)*(width-padding*2);
  const y=(v:number)=>height-padding-(v-min)/(max-min)*(height-padding*2);
  const paths:string[]=[];let segment="";let last:HardwareObservation|null=null;
  for(const point of points){
    if(point.at<startAt||point.at>endAt)continue;
    if(!validValue(point.value)){if(segment)paths.push(segment);segment="";last=null;continue;}
    const stamp=x(point.at).toFixed(2)+","+y(point.value).toFixed(2);
    // Never connect across missing provider generations, long intervals,
    // or a source clock/recording-epoch discontinuity.
    const monotonicReversal=last?.monoAtMs!=null&&point.monoAtMs!=null&&
      last.monoAtMs>0&&point.monoAtMs>0&&point.monoAtMs<=last.monoAtMs;
    if(!last||point.at-last.at>gapMs||monotonicReversal||
      last.recordingSession!==point.recordingSession||
      (last.native&&point.native&&point.sourceSequence!==last.sourceSequence+1)){
      if(segment)paths.push(segment);
      segment="M"+stamp;
    }else segment+=" L"+stamp;
    last=point;
  }
  if(segment)paths.push(segment);
  return {paths,min,max};
}
