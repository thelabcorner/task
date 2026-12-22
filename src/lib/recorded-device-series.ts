import type {CorrelatedReading} from "./flight-recorder-correlation";
import type {RecorderFrame,RecordedEvidence} from "./flight-recorder-model";
import {PERFORMANCE_SPARK_MAX_SAMPLES} from "./performance-sparkline-geometry.ts";

type Identity=Pick<CorrelatedReading,"group"|"id"|"name"|"unit"|"source">;
export const recordedDeviceKey=(item:Identity)=>
  JSON.stringify([item.group,item.id,item.name,item.unit,item.source??""]);
export type RecordedDeviceSeries={values:number[];timestamps:number[]};

/** One window scan, with independent source generations and session identity. */
export function recordedDeviceSeries(matched:readonly CorrelatedReading[],
  frames:readonly RecorderFrame[],session:string|undefined):Map<string,RecordedDeviceSeries>{
  const byId=new Map<string,Map<string,Map<string,RecordedEvidence>>>();
  for(const item of matched){
    let keys=byId.get(item.id);
    if(!keys)byId.set(item.id,keys=new Map());
    keys.set(recordedDeviceKey(item),new Map());
  }
  for(const frame of frames){
    if(frame.recordingSession!==session)continue;
    for(const point of frame.evidence??[]){
      const keys=byId.get(point.id);
      if(!keys||!Number.isFinite(point.value)||!Number.isFinite(point.at))continue;
      const samples=keys.get(recordedDeviceKey(point));
      if(!samples)continue;
      const mono=Number.isFinite(point.monoAtMs)&&(point.monoAtMs??0)>0;
      const stamp=JSON.stringify([mono?"mono":"wall",mono?point.monoAtMs:point.at,point.sourceSequence??null]);
      if(!samples.has(stamp))samples.set(stamp,point);
    }
  }
  const result=new Map<string,RecordedDeviceSeries>();
  for(const item of matched){
    const key=recordedDeviceKey(item);
    const points=[...(byId.get(item.id)?.get(key)?.values()??[])];
    if(!points.length){
      result.set(key,{values:[item.value],timestamps:[item.at]});
      continue;
    }
    const mono=points.every(p=>Number.isFinite(p.monoAtMs)&&(p.monoAtMs??0)>0);
    const time=(p:RecordedEvidence)=>mono?p.monoAtMs!:p.at;
    points.sort((a,b)=>time(a)-time(b));
    const tail=points.slice(-PERFORMANCE_SPARK_MAX_SAMPLES);
    result.set(key,{values:tail.map(p=>p.value),timestamps:tail.map(time)});
  }
  return result;
}