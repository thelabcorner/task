import {recorderOffsetMs,type RecorderFrame,type RecordedEvidence} from "./flight-recorder-model.ts";

export type FrameDifference={
  key:"cpu"|"memory"|"io"|"processes"|"utility"|"sampler";
  label:string;
  before:number|null;
  after:number|null;
  delta:number|null;
  unit:"pp"|"B"|"B/s"|"count"|"ms";
}

export type EvidenceDifference={
  key:string;id:string;group:RecordedEvidence["group"];name:string;
  unit:string;source:string;
  before:number|null;after:number|null;delta:number|null;
  beforeOffsetMs:number|null;afterOffsetMs:number|null;
};
function evidenceKey(point:RecordedEvidence):string {
  // Never compare a recycled adapter ID, another source provider, or distinct
  // CPU/GPU sensors just because their friendly names happen to match.
  return JSON.stringify([point.group,point.id,point.name,point.unit,point.source]);
}
/** Compare *the same* observed source metric at two historical timestamps.
 * No sample ⇒ null, never zero; checks independent acquisition timestamps.
 * A bounded intersection/union prevents hundreds of sensor fields from
 * slowing the comparison workbench under very large machines.
 */
export function compareRecorderEvidence(
  reference:RecorderFrame,selected:RecorderFrame,limit=12,
):EvidenceDifference[]{
  if(!Number.isSafeInteger(limit)||limit<1)return [];
  const bound=Math.min(24,limit);
  const valid=(point:RecordedEvidence,frame:RecorderFrame)=>
    Number.isFinite(point.value)&&Number.isFinite(point.at)&&
    Number.isFinite(frame.capturedAt)&&point.value>=0&&
    Math.abs(recorderOffsetMs(frame,point))<=3500;
  const before=new Map<string,RecordedEvidence>();
  const after=new Map<string,RecordedEvidence>();
  for(const point of reference.evidence??[]){
    if(valid(point,reference))before.set(evidenceKey(point),point);
  }
  for(const point of selected.evidence??[]){
    if(valid(point,selected))after.set(evidenceKey(point),point);
  }
  const keys=new Set([...before.keys(),...after.keys()]);
  const rows:EvidenceDifference[]=[];
  for(const key of keys){
    const old=before.get(key),now=after.get(key),point=now??old!;
    rows.push({key,id:point.id,group:point.group,name:point.name,
      unit:point.unit,source:point.source,
      before:old?.value??null,after:now?.value??null,
      delta:old&&now?now.value-old.value:null,
      beforeOffsetMs:old?recorderOffsetMs(reference,old):null,
      afterOffsetMs:now?recorderOffsetMs(selected,now):null,
    });
  }
  return rows.sort((a,b)=>{
    const prior={"Hardware":0,"Disk":1,"Network":2,"GPU":3};
    const ai=prior[a.group],bi=prior[b.group];
    return ai-bi||Number(b.delta!==null)-Number(a.delta!==null)||
      a.name.localeCompare(b.name)||a.source.localeCompare(b.source);
  }).slice(0,bound);
};

/** Explicit differences between two actual native frame observations.
 * Percentages differ in percentage points; no zero is invented for null PDH.
 * Process I/O denotes all process I/O, NOT physical disk throughput. */
export function compareRecorderFrames(
  reference:RecorderFrame,selected:RecorderFrame
):FrameDifference[]{
  const occupied=(frame:RecorderFrame)=>
    Number.isFinite(frame.totalMemory)&&frame.totalMemory>0
    &&Number.isFinite(frame.usedMemory)?
      frame.usedMemory/frame.totalMemory*100:null;
  const finite=(value:number|null|undefined)=>
    typeof value==="number"&&Number.isFinite(value)?value:null;
  const fields:readonly [FrameDifference["key"],string,FrameDifference["unit"],
    number|null,number|null][]=[
      ["cpu","CPU time","pp",reference.systemCpuReady===false?null:finite(reference.cpu),
        selected.systemCpuReady===false?null:finite(selected.cpu)],
      ["utility","PDH utility","pp",finite(reference.cpuUtilityPercent),
        finite(selected.cpuUtilityPercent)],
      ["memory","Physical memory","pp",occupied(reference),occupied(selected)],
      ["io","Process I/O","B/s",finite(reference.totalIoBytesPerSec),
        finite(selected.totalIoBytesPerSec)],
      ["processes","Processes","count",finite(reference.processCount),
        finite(selected.processCount)],
      ["sampler","Sample cost","ms",finite(reference.durationMs),
        finite(selected.durationMs)],
    ];
  return fields.map(([key,label,unit,before,after])=>({
    key,label,before,after,unit,
    delta:before===null||after===null?null:after-before,
  }));
}
