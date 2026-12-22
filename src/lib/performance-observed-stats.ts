import {latestClockEpochStart} from "./performance-timeline.ts";
/** Observed-window statistics for any Performance source.
 * Use the capturedAt clock, not sample count, because collectors intentionally
 * change cadence in background or minimized state. Skip unobserved gaps.
 */
export function observedStats(
  values:readonly number[],times:readonly number[],spanMs:number,recoverClockEpoch=false,
  /** Absolute right edge of a viewed history window; omitted = newest sample. */
  endAt?:number,
):{current:number|null;min:number|null;max:number|null;avg:number|null;count:number}{
  const empty={current:null,min:null,max:null,avg:null,count:0};
  if(values.length!==times.length||!values.length ||
    !Number.isFinite(spanMs)||spanMs<=0)return empty;
  const newest=endAt??times.at(-1);
  if(newest===undefined||!Number.isFinite(newest)||newest<=0)return empty;
  const start=newest-spanMs;
  let min=Infinity,max=-Infinity,total=0,count=0;
  // "Current" in a viewed window is the nearest real sample at or before its
  // right edge, never an interpolated value.
  let current:number|null=null;
  const firstIndex=recoverClockEpoch?latestClockEpochStart(times):0;
  for(let i=values.length-1;i>=firstIndex;i--){
    if(times[i]<start)break;
    const value=values[i];
    if(!Number.isFinite(value)||!Number.isFinite(times[i])||times[i]>newest)continue;
    if(current===null&&endAt!==undefined)current=value;
    min=Math.min(min,value);max=Math.max(max,value);total+=value;count++;
  }
  if(endAt===undefined)current=Number.isFinite(values.at(-1))?values.at(-1)!:null;
  return count?{current,min,max,avg:total/count,count}:empty;
}
