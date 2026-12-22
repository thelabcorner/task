import type {MonitorHistory} from "../hooks/use-monitor";
import type {RecorderFrame} from "./flight-recorder-model";

/** Build a 90-point, capture-bounded history from already resident frames.
 * No polling, no synthetic samples, no look-ahead when scrubbing backwards.
 * Preserve legacy absent read/write channels as unavailable instead of zero. */
export function recorderHeaderHistory(
  frames:readonly RecorderFrame[], selected:RecorderFrame|null,
  limit=90,
):MonitorHistory & {ioBytesPerSec:number[]} {
  const history:MonitorHistory & {ioBytesPerSec:number[]}={
    cpu:[],memory:[],logicalCpu:[],capturedAt:[],
    readBytesPerSec:[],writtenBytesPerSec:[],ioBytesPerSec:[],
  };
  if(!selected)return history;
  const index=frames.findIndex(frame=>frame.sequence===selected.sequence&&
    frame.capturedAt===selected.capturedAt&&
    frame.recordingSession===selected.recordingSession);
  if(index<0)return history;
  const count=Math.min(Math.max(1,Math.floor(limit)),90);
  let start=Math.max(0,index-count+1);
  // Two archives may share sequence numbers; never connect distinct sessions.
  if(selected.recordingSession){
    while(start<index&&frames[start].recordingSession!==selected.recordingSession)start++;
  }
  for(let i=start;i<=index;i++){
    const frame=frames[i];
    if(selected.recordingSession&&frame.recordingSession!==selected.recordingSession)continue;
    history.capturedAt.push(frame.capturedAt);
    history.cpu.push(frame.systemCpuReady!==false&&Number.isFinite(frame.cpu)?frame.cpu:NaN);
    history.memory.push(frame.totalMemory>0&&Number.isFinite(frame.usedMemory)
      ?frame.usedMemory/frame.totalMemory*100:NaN);
    history.readBytesPerSec.push(frame.readBytesPerSec??NaN);
    history.writtenBytesPerSec.push(frame.writtenBytesPerSec??NaN);
    history.ioBytesPerSec.push(frame.totalIoBytesPerSec);
  }
  return history;
}