import type { HardwareSensor } from "../hooks/use-hardware-monitor";
import type { TimedPoint } from "./performance-timeline";

export type HardwarePoint = { at: number; value: number | null };
export type HardwareSeries = {
  id: string; parent: string; kind: string; unit: string;
  points: HardwarePoint[]; misses: number;
};
export type HardwareHistory = Record<string, HardwareSeries>;
export const HARDWARE_HISTORY_LIMIT = 128;
const continuityCache=new WeakMap<readonly HardwarePoint[],[number|undefined,number|undefined]>();

/** A shared, robust continuity threshold for Hardware's rail and detail graph.
 * WMI query duration varies with machine/load; a fixed 5s rule splits healthy
 * 3s OHM series. Ignore outliers using the median interval and bound adaptation
 * so genuinely missing generations still break the trace.
 */
export function hardwareContinuityGapMs(points: readonly HardwarePoint[], sensorId: string): number {
  const slot=sensorId.startsWith("nvml:")?0:1;
  const cached=continuityCache.get(points);
  if(cached?.[slot]!==undefined)return cached[slot]!;
  const nominal = slot===0 ? 1500 : 3000;
  const intervals: number[] = [];
  let previous: number | null = null;
  for (const point of points) {
    if (point.value === null || !Number.isFinite(point.value) || !Number.isFinite(point.at)) {
      previous = null;
      continue;
    }
    if (previous !== null && point.at > previous) intervals.push(point.at - previous);
    previous = point.at;
  }
  let gap=nominal*3;
  if(intervals.length){intervals.sort((a,b)=>a-b);const median=intervals[Math.floor(intervals.length/2)];gap=Math.max(gap,Math.min(median,nominal*3)*2.8);}
  const pair=cached??[undefined,undefined];pair[slot]=gap;continuityCache.set(points,pair);return gap;
}

/** Append ONLY native generations. Missing readings are gaps, never zero or a held value.
 * A disappeared sensor is pruned so repeated hot-plug cannot grow storage unbounded.
 */
export function appendHardwareHistory(
  previous: Readonly<HardwareHistory>,
  sensors: readonly HardwareSensor[],
  capturedAt: number,
  limit = HARDWARE_HISTORY_LIMIT,
  prefix = "",
): HardwareHistory {
  return appendHardwareHistoryBatch(previous,[{sensors,capturedAt}],limit,prefix);
}
export type HardwareGeneration={sensors:readonly HardwareSensor[];capturedAt:number};
/** Catch-up batches clone retained arrays once, then mutate only unpublished buffers. */
export function appendHardwareHistoryBatch(previous:Readonly<HardwareHistory>,generations:readonly HardwareGeneration[],limit=HARDWARE_HISTORY_LIMIT,prefix=""):HardwareHistory {
  if(!generations.length)return previous as HardwareHistory;
  if(generations.length===1){const {sensors,capturedAt}=generations[0];return appendGeneration(previous,sensors,capturedAt,limit,prefix,(prior,point)=>{const points=prior&&limit>1?prior.slice(1-limit):[];points.push(point);return points;});}
  const owned=new WeakSet<HardwarePoint[]>();
  let state=previous as HardwareHistory;
  const append=(prior:HardwarePoint[]|undefined,point:HardwarePoint)=>{
    const points=prior&&owned.has(prior)?prior:prior&&limit>1?prior.slice(1-limit):[];
    owned.add(points);points.push(point);return points;
  };
  for(const {sensors,capturedAt} of generations)state=appendGeneration(state,sensors,capturedAt,limit,prefix,append);
  for(const series of Object.values(state))if(owned.has(series.points)&&series.points.length>limit)series.points.splice(0,series.points.length-limit);
  return state;
}
function appendGeneration(previous:Readonly<HardwareHistory>,sensors:readonly HardwareSensor[],capturedAt:number,limit:number,prefix:string,append:(prior:HardwarePoint[]|undefined,point:HardwarePoint)=>HardwarePoint[]):HardwareHistory {
  if (!Number.isFinite(capturedAt) || capturedAt <= 0 || limit < 1) return { ...previous };
  const next: HardwareHistory = {};
  const seen = new Set<string>();
  for (const sensor of sensors) {
    if (!sensor.id || seen.has(sensor.id)) continue;
    seen.add(sensor.id);
    const id = prefix + sensor.id;
    const prior = previous[id];
    const same = prior && prior.parent === sensor.parent && prior.kind === sensor.kind &&
      prior.unit === sensor.unit && (prior.points.at(-1)?.at ?? -1) < capturedAt;
    const points = append(same?prior.points:undefined,{ at: capturedAt, value: sensor.value !== null &&
      Number.isFinite(sensor.value) ? sensor.value : null });
    next[id] = { id, parent: sensor.parent, kind: sensor.kind, unit: sensor.unit, points, misses: 0 };
  }
  // Preserve other providers. A sensor disappearing for just one generation
  // leaves an explicit null gap; three consecutive misses evict its identity.
  // This handles brief WMI inventory glitches without keeping unplugged devices.
  for (const [id, series] of Object.entries(previous)) {
    if (!id.startsWith(prefix)) { next[id] = series; continue; }
    if (next[id]) continue;
    const misses = series.misses + 1;
    if (misses >= 3) continue;
    const last = series.points.at(-1)?.at ?? 0;
    if (capturedAt <= last) { next[id] = series; continue; }
    next[id] = { ...series, misses,
      points: append(series.points,{ at: capturedAt, value: null }) };
  }
  return next;
}

/** Immutable ordered history permits exact window bounds. */
const orderedCache=new WeakMap<readonly HardwarePoint[],boolean>();
export function hardwareWindowBounds(points:readonly HardwarePoint[],start:number,end:number):readonly [number,number] {
  let ordered=orderedCache.get(points);
  if(ordered===undefined){ordered=points.every((p,i)=>Number.isFinite(p.at)&&(i===0||p.at>=points[i-1].at));orderedCache.set(points,ordered);}
  if(!ordered||!Number.isFinite(start)||!Number.isFinite(end))return [0,points.length];
  const bound=(at:number,upper:boolean)=>{let lo=0,hi=points.length;while(lo<hi){const mid=(lo+hi)>>>1,t=points[mid].at;if(t<at||(upper&&t===at))lo=mid+1;else hi=mid;}return lo;};
  return [bound(start,false),bound(end,true)];
}
const finitePointCache=new WeakMap<readonly HardwarePoint[],readonly HardwarePoint[]>();
export function nearestHardwarePoint(points:readonly HardwarePoint[],at:number,start:number,end:number):HardwarePoint|null {
  let valid=finitePointCache.get(points);
  if(!valid){valid=points.filter(p=>p.value!==null&&Number.isFinite(p.value)&&Number.isFinite(p.at));finitePointCache.set(points,valid);}
  const [lo,hi]=hardwareWindowBounds(valid,start,end);
  if(orderedCache.get(valid)&&Number.isFinite(at)&&Number.isFinite(start)&&Number.isFinite(end)){
    if(lo>=hi)return null;
    let left=lo,right=hi;
    while(left<right){const mid=(left+right)>>>1;if(valid[mid].at<at)left=mid+1;else right=mid;}
    const after=left<hi?valid[left]:null,before=left>lo?valid[left-1]:null;
    if(!before)return after;
    if(after&&Math.abs(after.at-at)<Math.abs(before.at-at))return after;
    // On ties the original linear scan chooses the earliest occurrence.
    let first=lo,last=left-1;while(first<last){const mid=(first+last)>>>1;if(valid[mid].at<before.at)first=mid+1;else last=mid;}
    return valid[first];
  }
  const [first,last]=hardwareWindowBounds(points,start,end);
  let best:HardwarePoint|null=null,delta=Infinity;
  for(let i=first;i<last;i++){const p=points[i];if(p.at<start||p.at>end||p.value===null||!Number.isFinite(p.value))continue;const d=Math.abs(p.at-at);if(d<delta){best=p;delta=d;}}
  return best;
}
type HardwareStats={count:number;min:number|null;max:number|null;avg:number|null};
const statsCache=new WeakMap<readonly HardwarePoint[],{start:number;end:number;stats:HardwareStats}>();
export function hardwareStats(points: readonly HardwarePoint[], spanMs: number, endAt?: number):HardwareStats {
  const end = endAt ?? points.at(-1)?.at ?? 0;
  const start = end - spanMs;
  const cached=statsCache.get(points);if(cached&&cached.start===start&&cached.end===end)return cached.stats;
  let min = Infinity, max = -Infinity, total = 0, count = 0;
  // No temporary filtered/mapped arrays for each sensor chart or tooltip.
  const [first,last]=hardwareWindowBounds(points,start,end);
  for (let i=first;i<last;i++) {
    const point=points[i];
    if (point.at < start || point.at > end || point.value === null || !Number.isFinite(point.value)) continue;
    const value = point.value;
    count++;
    min = Math.min(min, value);
    max = Math.max(max, value);
    total += value;
  }
  const stats=count ? { count, min, max, avg: total / count }
    : { count: 0, min: null, max: null, avg: null };
  statsCache.set(points,{start,end,stats});return stats;
}

export function hardwareAxis(points: readonly HardwarePoint[], kind: string, spanMs: number, endAt?: number) {
  return hardwareAxisFromStats(hardwareStats(points,spanMs,endAt),kind);
}
export function hardwareAxisFromStats(stats:ReturnType<typeof hardwareStats>,kind:string) {
  if (kind === "Load" || kind === "Control" || kind === "Level") {
    return { min: Math.min(0, stats.min ?? 0), max: Math.max(100, stats.max ?? 100) };
  }
  if (stats.min === null || stats.max === null) return { min: 0, max: 1 };
  const range = stats.max - stats.min;
  const pad = Math.max(range * 0.14, Math.abs(stats.max) * 0.025, .1);
  return { min: stats.min - pad, max: stats.max + pad };
}

/** WMI and NVML have different normal generation intervals. Only a genuine,
 * consecutive valid observation can drive a short live-camera transition. */
export function hardwareLiveStepMs(points:readonly HardwarePoint[],sensorId:string,gapMs:number):number {
  const a=points.at(-2),b=points.at(-1);
  if(!a||!b||a.value===null||b.value===null||!Number.isFinite(a.value)||!Number.isFinite(b.value))return 0;
  const delta=b.at-a.at;
  const cap=Math.min(gapMs,sensorId.startsWith("nvml:")?3000:6000);
  return delta>0&&delta<=cap?cap:0;
}

/** Avoid rescaling all historical samples on tiny live fluctuations.
 * Expand immediately for an observed extremum; refit when the padded range
 * becomes substantially narrower. Historical windows retain their own scale. */
export function stableHardwareDomain(
  previous:{min:number;max:number}|null,
  target:{min:number;max:number},
  stats:HardwareStats,kind:string,
):{min:number;max:number} {
  if(!previous||stats.min===null||stats.max===null||
    kind==="Load"||kind==="Control"||kind==="Level")return target;
  if(stats.min<previous.min||stats.max>previous.max||
    target.max-target.min<(previous.max-previous.min)*.65)return target;
  return previous;
}

/** Keep one real neighbour at each edge; retain explicit sensor gaps as
 * hard breaks. Points are projected at the target camera edge once. */
export function hardwareTracePoints(points:readonly HardwarePoint[],start:number,end:number,
  width:number,gapMs:number,paddingMs=0):TimedPoint[] {
  const span=end-start;
  if(!(span>0&&width>0)||!points.length)return [];
  const [lo,hi]=hardwareWindowBounds(points,start-paddingMs,end);
  const from=Math.max(0,lo-1),to=Math.min(points.length,hi+1);
  const result:TimedPoint[]=[];
  let previous:TimedPoint|undefined;
  for(let i=from;i<to;i++){
    const p=points[i];
    if(p.value===null||!Number.isFinite(p.value)||!Number.isFinite(p.at))continue;
    const broken=!previous||i!==previous.index+1||p.at<=previous.time||p.at-previous.time>gapMs;
    const point:TimedPoint={index:i,time:p.at,value:p.value,x:(p.at-start)*width/span,startsSegment:broken,
      ...(broken&&previous?{gapBefore:"missing" as const}:{})};
    result.push(point);previous=point;
  }
  return result;
}

/** Do not show a valid endpoint as a measurement in a known missing interval. */
export function hardwareGapAt(points:readonly HardwarePoint[],at:number,gapMs:number):boolean {
  const [i]=hardwareWindowBounds(points,at,at);
  const next=points[i],before=points[i-1];
  if(next?.at===at)return next.value===null||!Number.isFinite(next.value);
  if(!before||!next)return false;
  return before.value===null||next.value===null||!Number.isFinite(before.value)||
    !Number.isFinite(next.value)||next.at-before.at>gapMs;
}
