import type {RecorderFrame} from "./flight-recorder-model";

/** A single clock domain for a captured buffer. Never mix mono and wall time in a view. */
export function recorderUsesMonotonic(frames:readonly RecorderFrame[]):boolean {
  if(!frames.length)return false;
  const session=frames[0].recordingSession??null;
  let previous=-Infinity;
  for(const frame of frames){
    const at=frame.capturedMonoMs;
    // Rust Instant epochs cannot be joined across independently started sessions.
    if((frame.recordingSession??null)!==session||!Number.isFinite(at)||
      (at??0)<=0||(at??0)<previous)return false;
    previous=at!;
  }
  return true;
}
export function recorderTimelineAt(frame:RecorderFrame,mono:boolean):number {
  return mono?frame.capturedMonoMs!:frame.capturedAt;
}

/** Return only real samples inside the requested inclusive temporal window. */
export function recorderTimeWindow(
  frames:readonly RecorderFrame[],seconds:number,windowEnd:number|null,
  previous?:RecorderFrame[],
):RecorderFrame[] {
  if(!frames.length)return [];
  const mono=recorderUsesMonotonic(frames);
  const last=recorderTimelineAt(frames[frames.length-1],mono);
  const end=windowEnd===null?last:Math.min(last,windowEnd);
  const start=end-Math.max(1,seconds)*1000;
  const result=frames.filter(frame=>{
    const time=recorderTimelineAt(frame,mono);
    return time>=start&&time<=end;
  });
  // Live ingress outside a pinned viewport must not invalidate its plots,
  // event analysis, or selected historical process projection.
  return previous&&result.length===previous.length&&result.every((frame,i)=>frame===previous[i])?previous:result;
}
/** Keep an inspected sample centered during zoom, without extending past live head. */
export function recorderCenterWindow(
  frames:readonly RecorderFrame[],sequence:number,seconds:number,
):number|null {
  if(!frames.length)return null;
  const mono=recorderUsesMonotonic(frames);
  const chosen=frames.find(frame=>frame.sequence===sequence);
  if(!chosen)return null;
  const last=recorderTimelineAt(frames[frames.length-1],mono);
  return Math.min(last,recorderTimelineAt(chosen,mono)+Math.max(1,seconds)*500);
}
/** Nearest actual source frame, bounded and logarithmic for ordered samples. */
export function recorderFrameAtFraction(
  frames:readonly RecorderFrame[],fraction:number,
):RecorderFrame|null {
  if(!frames.length)return null;
  const mono=recorderUsesMonotonic(frames);
  const first=recorderTimelineAt(frames[0],mono);
  const last=recorderTimelineAt(frames[frames.length-1],mono);
  const time=first+Math.max(0,Math.min(1,Number.isFinite(fraction)?fraction:0))*(last-first);
  let lo=0,hi=frames.length-1;
  while(lo<hi){
    const mid=(lo+hi)>>1;
    if(recorderTimelineAt(frames[mid],mono)<time)lo=mid+1;
    else hi=mid;
  }
  if(lo>0&&Math.abs(recorderTimelineAt(frames[lo-1],mono)-time)<
    Math.abs(recorderTimelineAt(frames[lo],mono)-time))lo--;
  return frames[lo];
}
export function recorderWindowFraction(
  full:readonly RecorderFrame[],visible:readonly RecorderFrame[],
):{start:number;end:number} {
  if(!full.length||!visible.length)return {start:0,end:1};
  const mono=recorderUsesMonotonic(full);
  const first=recorderTimelineAt(full[0],mono);
  const last=recorderTimelineAt(full[full.length-1],mono);
  const domain=Math.max(1,last-first);
  return {
    start:Math.max(0,(recorderTimelineAt(visible[0],mono)-first)/domain),
    end:Math.min(1,(recorderTimelineAt(visible[visible.length-1],mono)-first)/domain),
  };
}
