import { useSyncExternalStore } from "react";
import type { RecordedProcess,RecorderFrame } from "./flight-recorder-model";
export type RecorderProcessFocus={
  pid:number;startedAt:number;creationTicks?:string|null;name:string;
  recordingSession?:string;
  source?:"process"|"composition";
  /** One-shot history navigation request from another view. */
  inspectSequence?:number;inspectAt?:number;requestId?:number;
};
let focused:RecorderProcessFocus|null=null;
let nextRequestId=0;
const listeners=new Set<()=>void>();
function subscribe(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};}
export function focusRecorderProcess(next:RecorderProcessFocus|null){
  if(focused?.pid===next?.pid && focused?.creationTicks===next?.creationTicks
    &&focused?.startedAt===next?.startedAt
    &&focused?.recordingSession===next?.recordingSession
    &&focused?.source===next?.source
    &&focused?.requestId===next?.requestId)return;
  focused=next;for(const l of listeners)l();
}
export function clearRecorderProcessFocus(requestId:number){
  if(focused?.requestId===requestId)focusRecorderProcess(null);
}
/** Navigate by exact native sequence where available, with wall-clock fallback.
 * A monotonic request id allows another inspection of the same process. */
export function inspectRecorderProcessAt(next:RecorderProcessFocus,sequence:number|undefined,time:number|undefined,recordingSession?:string|null):RecorderProcessFocus{
  const focus:RecorderProcessFocus={...next,
    inspectSequence:sequence&&Number.isSafeInteger(sequence)?sequence:undefined,
    inspectAt:time&&Number.isFinite(time)?time:undefined,
    recordingSession:typeof recordingSession==="string"&&recordingSession.length?
      recordingSession:undefined,
    requestId:++nextRequestId,
  };
  focusRecorderProcess(focus);
  return focus;
}
/** A handed-off timestamp is only navigable when the recorder has a genuine
 * nearby observation. Do not navigate to an unrelated newest frame. */
export function resolveRecorderInspection<T extends {sequence:number;capturedAt:number}>(
  frames:readonly T[], inspectSequence?:number, inspectAt?:number,
):T|null {
  if(!frames.length)return null;
  const exact=inspectSequence!==undefined?
    frames.find(frame=>frame.sequence===inspectSequence):undefined;
  // A recorder session can restart with the same numeric frame sequence.
  // Exact sequence is trustworthy only if its wall-clock observation also
  // agrees with the handoff timestamp.
  if(exact && (!inspectAt || !Number.isFinite(inspectAt)
    || Math.abs(exact.capturedAt-inspectAt)<=3500))return exact;
  if(!inspectAt||!Number.isFinite(inspectAt))return null;
  let nearest=frames[0];
  for(const frame of frames)
    if(Math.abs(frame.capturedAt-inspectAt)<Math.abs(nearest.capturedAt-inspectAt))
      nearest=frame;
  return Math.abs(nearest.capturedAt-inspectAt)<=3500?nearest:null;
}
function get(){return focused;}
export function useRecorderProcessFocus(){
  return useSyncExternalStore(subscribe,get,get);
}
export function matchingHistoricalProcess(frame:RecorderFrame,
  focus:RecorderProcessFocus):RecordedProcess|null{
  if(focus.pid===0)return null;
  if(focus.recordingSession&&frame.recordingSession!==focus.recordingSession)return null;
  const joined=[...frame.topCpu,...(frame.topMemory??[]),...frame.topIo];
  return joined.find(row=>row.pid===focus.pid&&
    (focus.creationTicks&&row.creationTicks?
      focus.creationTicks===row.creationTicks:
      !focus.creationTicks&&!row.creationTicks&&focus.startedAt===row.startedAt))??null;
}
export type HistoricalProcessClassification=
  |{kind:"match";process:RecordedProcess}
  |{kind:"identity-mismatch";process:RecordedProcess}
  |{kind:"not-recorded"};
export function classifyHistoricalProcess(frame:RecorderFrame,
  focus:RecorderProcessFocus):HistoricalProcessClassification{
  const match=matchingHistoricalProcess(frame,focus);
  if(match)return {kind:"match",process:match};
  if(focus.recordingSession&&frame.recordingSession!==focus.recordingSession)
    return {kind:"not-recorded"};
  const samePid=[...frame.topCpu,...(frame.topMemory??[]),...frame.topIo]
    .find(row=>row.pid===focus.pid);
  return samePid?{kind:"identity-mismatch",process:samePid}:{kind:"not-recorded"};
}
export function observedProcessTrail(frames:readonly RecorderFrame[],
  focus:RecorderProcessFocus){
  return frames.map(frame=>({at:frame.capturedAt,
    process:matchingHistoricalProcess(frame,focus)}));
}
