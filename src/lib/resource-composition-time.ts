/** Horizontal time-camera math independent of Canvas, React and sample cadence.
 * The vertical measurement axis must never be affected by temporal zoom. */
export const COMPOSITION_MIN_SPAN_MS = 5_000;
export const COMPOSITION_MAX_SPAN_MS = 5 * 60_000;
export type TimeCamera = {
  spanMs:number;
  endAt:number|null;
};
const finite=(v:number)=>Number.isFinite(v);
export const clampTime=(n:number,min:number,max:number)=>
  Math.max(min,Math.min(max,n));

/** Earliest end time that still keeps the whole visible range within retained
 * history; when history is shorter than the viewport, stay at the live edge. */
export function earliestTimeEnd(earliest:number,latest:number,spanMs:number):number {
  if(!finite(earliest)||!finite(latest))return 0;
  return Math.min(latest,earliest+Math.max(1,spanMs));
}
const normalizeEnd=(end:number|null,latest:number)=>end===null?latest:end;

/** Cursor-anchored exponential zoom, clipped to actual buffered time extent.
 * Returns detached-history end only when the viewport is genuinely behind live. */
export function zoomCompositionTime(
  camera:TimeCamera,earliest:number,latest:number,fraction:number,deltaY:number,
):TimeCamera {
  if(!finite(latest)||!finite(earliest)||latest<=0||earliest>latest ||
    !finite(deltaY)||!finite(fraction))return camera;
  const nextSpan=clampTime(Math.round(camera.spanMs*Math.exp(deltaY*.0014)),
    COMPOSITION_MIN_SPAN_MS,COMPOSITION_MAX_SPAN_MS);
  const anchor=clampTime(fraction,0,1);
  const prevEnd=normalizeEnd(camera.endAt,latest);
  const anchorTime=prevEnd-(1-anchor)*camera.spanMs;
  const proposedEnd=anchorTime+(1-anchor)*nextSpan;
  const nextEnd=clampTime(proposedEnd,earliestTimeEnd(earliest,latest,nextSpan),latest);
  return {spanMs:nextSpan,endAt:nextEnd>=latest-1?null:nextEnd};
}

/** Pan by pixel delta across the available history; positive pointer movement
 * shows older time. Pan never invents an unobserved future. */
export function panCompositionTime(
  camera:TimeCamera,earliest:number,latest:number,
  deltaPixels:number,plotWidth:number,
):TimeCamera {
  if(!finite(latest)||!finite(earliest)||latest<=0||earliest>latest ||
    !finite(deltaPixels)||!finite(plotWidth)||plotWidth<=0)return camera;
  const proposed=normalizeEnd(camera.endAt,latest)-
    deltaPixels*camera.spanMs/plotWidth;
  const end=clampTime(proposed,
    earliestTimeEnd(earliest,latest,camera.spanMs),latest);
  return {spanMs:camera.spanMs,endAt:end>=latest-1?null:end};
}
