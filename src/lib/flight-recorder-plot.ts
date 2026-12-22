import type {RecorderFrame,RecordedEvidence} from "./flight-recorder-model";
import {recorderUsesMonotonic,recorderTimelineAt} from "./flight-recorder-navigation.ts";
import type {RecordedHardwareSeries} from "./recorded-hardware-history";

export type RecorderMetric="cpu"|"memory"|"io"|"disk"|"network"|"gpu";
export const RECORDER_TRACKS=[
  {metric:"cpu",label:"CPU time",unit:"%",detail:"Total processor time; not processor utility"},
  {metric:"memory",label:"Physical memory",unit:"%",detail:"Used physical memory / installed physical memory"},
  {metric:"io",label:"Process I/O",unit:"B/s",detail:"Process read + write I/O; not physical disk throughput"},
  {metric:"disk",label:"Busiest disk",unit:"% active",detail:"Highest observed physical disk active time"},
  {metric:"network",label:"Busiest adapter",unit:"B/s",detail:"Highest observed adapter receive + transmit rate; not total network traffic"},
  {metric:"gpu",label:"GPU activity",unit:"%",detail:"Highest recorded NVML load or WDDM busiest-engine proxy; not aggregate GPU utilization"},
] as const;
export interface RecorderPlotPoint{x:number;value:number;startsSegment:boolean}
export interface RecorderPlotTrack{
  metric:RecorderMetric|"hardware";label:string;unit:string;max:number;
  key?:string;min?:number;detail?:string;hardwareSeries?:RecordedHardwareSeries;
  points:RecorderPlotPoint[];
}
export interface RecorderPlotModel{start:number;end:number;mono:boolean;
  ordered:boolean;tracks:RecorderPlotTrack[]}

/** Shared, explicit lane domains. Percentages stay absolute by default;
 * detail mode is opt-in and never magnifies a flat sensor into noise. */
export function recorderTrackDomain(low:number,high:number,unit:string,detail=false):[number,number]{
  const percent=unit==="%"||unit==="% active";
  if(!Number.isFinite(low)||!Number.isFinite(high)||low>high)return [0,percent?100:1];
  if(percent&&!detail&&low>=0&&high<=100)return [0,100];
  const rate=unit==="B/s";
  if(rate&&low>=0){
    const target=Math.max(1024,high*1.08);
    const power=10**Math.floor(Math.log10(target));
    return [0,([1,2,5,10].find(n=>n*power>=target)??10)*power];
  }
  const floor=percent?10:unit==="°C"?10:unit==="MHz"?100:
    unit==="RPM"?200:unit==="W"?10:Math.max(Math.abs(low),Math.abs(high))*.04;
  const span=Math.max(floor,(high-low)*1.18,1e-6);
  const midpoint=low+(high-low)/2;
  const rough=span/4;
  const power=10**Math.floor(Math.log10(rough));
  const step=([1,2,5,10].find(n=>n*power>=rough)??10)*power;
  let min=Math.floor((midpoint-span/2)/step)*step;
  let max=Math.ceil((midpoint+span/2)/step)*step;
  if(percent&&low>=0&&high<=100){
    if(min<0){max-=min;min=0;}
    if(max>100){min=Math.max(0,min-(max-100));max=100;}
  }
  return [min,max];
}
export function recorderTrackStats(points:readonly RecorderPlotPoint[]){
  let min=Infinity,max=-Infinity,sum=0;
  for(const point of points){min=Math.min(min,point.value);max=Math.max(max,point.value);sum+=point.value;}
  return {count:points.length,min,max,mean:points.length?sum/points.length:NaN};
}

type DeviceMetric="disk"|"network"|"gpu";
type DevicePoints=Record<DeviceMetric,RecordedEvidence|null>;
// Evidence belongs to immutable captured frames. A weak cache cannot pin
// evicted archive windows. All three device lanes share a single scan.
const sourceCache=new WeakMap<readonly RecordedEvidence[],DevicePoints>();
export function recorderSourcePoint(frame:RecorderFrame,metric:RecorderMetric):RecordedEvidence|null{
  if(metric==="cpu"||metric==="memory"||metric==="io"||!frame.evidence?.length)return null;
  const evidence=frame.evidence;
  let best=sourceCache.get(evidence);
  if(!best){
    best={disk:null,network:null,gpu:null};
    for(const reading of evidence){
      const value=reading.value;
      if(!Number.isFinite(value)||value<0)continue;
      let key:DeviceMetric;
      if(reading.group==="Disk"&&reading.unit==="%"&&value<=100&&reading.name.includes("· Active"))key="disk";
      else if(reading.group==="Network"&&reading.unit==="B/s"&&!/^net:(receive|send):/.test(reading.id)&&!/network (receive|send) counters/i.test(reading.source))key="network";
      else if(reading.group==="GPU"&&reading.unit==="%"&&value<=100&&!reading.name.toLowerCase().includes("temperature"))key="gpu";
      else continue;
      if(best[key]===null||value>best[key]!.value)best[key]=reading;
    }
    sourceCache.set(evidence,best);
  }
  return best[metric];
}
export function recordedValue(frame:RecorderFrame,metric:RecorderMetric):number{
  if(metric==="cpu")return frame.systemCpuReady===false||frame.cpu<0||frame.cpu>100?NaN:frame.cpu;
  if(metric==="memory")return frame.totalMemory>0&&frame.usedMemory>=0&&frame.usedMemory<=frame.totalMemory?
    frame.usedMemory/frame.totalMemory*100:NaN;
  if(metric==="io")return frame.totalIoBytesPerSec;
  return recorderSourcePoint(frame,metric)?.value??NaN;
}
/** Single traversal per metric, O(6N). Stable identity and genuine acquisition
 * time prevent joining different physical instruments or replayed frames. */
export function buildRecorderPlot(frames:readonly RecorderFrame[]):RecorderPlotModel{
  const mono=recorderUsesMonotonic(frames);
  let ordered=true,start=Infinity,end=-Infinity,previous=-Infinity;
  for(const frame of frames){
    const time=recorderTimelineAt(frame,mono);
    if(!Number.isFinite(time))continue;
    if(time<previous)ordered=false;
    previous=time;start=Math.min(start,time);end=Math.max(end,time);
  }
  if(!Number.isFinite(start)){start=0;end=0;}
  const duration=Math.max(1,end-start);
  const tracks=RECORDER_TRACKS.map(spec=>{
    const {metric}=spec;
    const points:RecorderPlotPoint[]=[];
    let minimum=Infinity,maximum=-Infinity,lastSource=-Infinity,lastIdentity="",previousFrameTime=-Infinity;
    let lastSession:string|undefined;
    for(const frame of frames){
      const device=recorderSourcePoint(frame,metric);
      const value=metric==="cpu"||metric==="memory"||metric==="io"
        ?recordedValue(frame,metric):device?.value??NaN;
      if(!Number.isFinite(value)||value<0) {
        lastSource=-Infinity;lastIdentity="";previousFrameTime=-Infinity;
        continue;
      }
      const at:number=device?
        (mono?device.monoAtMs??NaN:device.at):
        recorderTimelineAt(frame,mono);
      if(!Number.isFinite(at)||at<=0||at<start||at>end)continue;
      const identity=device?
        device.group+"|"+device.id+"|"+device.name+"|"+device.unit+"|"+device.source:
        metric;
      if(device&&at===lastSource&&identity===lastIdentity&&lastSession===frame.recordingSession)continue;
      const gap=lastSource===-Infinity||identity!==lastIdentity||lastSession!==frame.recordingSession||
        at<=lastSource||at-lastSource>6000||
        (!device&&previousFrameTime!==-Infinity&&at-previousFrameTime>6000);
      points.push({x:Math.max(0,Math.min(1,(at-start)/duration)),
        value,startsSegment:gap});
      minimum=Math.min(minimum,value);maximum=Math.max(maximum,value);
      lastSource=at;lastIdentity=identity;previousFrameTime=at;lastSession=frame.recordingSession;
    }
    const [min,max]=recorderTrackDomain(minimum,maximum,spec.unit);
    return {...spec,min,max,points};
  });
  return {start,end,mono,ordered,tracks};
}
/** Binary-search nearest real measured frame, not interpolated X positions. */
export function nearestRecorderFrame(frames:readonly RecorderFrame[],
  monotonic:boolean,start:number,end:number,fraction:number,
  ordered=true):RecorderFrame|null{
  if(!frames.length)return null;
  const at=start+Math.max(0,Math.min(1,Number.isFinite(fraction)?fraction:0))*(end-start);
  if(!ordered){
    let best:RecorderFrame|null=null,distance=Infinity;
    for(const frame of frames){
      const time=recorderTimelineAt(frame,monotonic);
      const offset=Math.abs(time-at);
      if(Number.isFinite(offset)&&offset<distance){best=frame;distance=offset;}
    }
    return best;
  }
  let lo=0,hi=frames.length-1;
  while(lo<hi){
    const mid=(lo+hi)>>1;
    if(recorderTimelineAt(frames[mid],monotonic)<at)lo=mid+1;
    else hi=mid;
  }
  if(lo>0&&Math.abs(recorderTimelineAt(frames[lo-1],monotonic)-at)<
    Math.abs(recorderTimelineAt(frames[lo],monotonic)-at))lo--;
  return frames[lo];
}
