/**
 * Native Dash projection. One independently sequenced stream per collector,
 * one bounded immutable reconciliation per response. No renderer sampling.
 * Derived GPU/thermal views are rebuilt from chronological source observations,
 * never from the order in which asynchronous IPC responses happened to arrive.
 */
import { DASH_RETENTION_MS, EMPTY_SERIES, THERMAL_SLOTS, type DashSeries, type ThermalReading, type ThermalSlot } from "./dash-model.ts";
import { resolveGpuAdapters } from "./gpu-adapter-resolver.ts";
import type { MetricFrame } from "./monitor-graph-hydration.ts";

export const DASH_NATIVE_CAPACITY = 1200;
type Stamp = { sequence: number; capturedAt: number; capturedMonoMs?: number; expectedIntervalMs?: number };
type SystemFrame = MetricFrame & { committedBytes?: number | null; commitLimitBytes?: number | null };
type WindowsGpu = { name: string | null; value: number | null };
type VendorGpu = { name: string; index: number; uuid: string | null; value: number | null };
type Data =
  | { kind: "disk"; active: number | null; throughput: number | null }
  | { kind: "network"; value: number | null }
  | { kind: "wddm"; adapters: readonly WindowsGpu[] }
  | { kind: "nvml"; adapters: readonly VendorGpu[]; temperature: ThermalReading | null }
  | { kind: "ohm"; readings: readonly ThermalReading[] };
export type SourceFrame<K extends Data["kind"] = Data["kind"]> = Stamp & { data: Extract<Data,{kind:K}> };
type Sources = {
  system: readonly SystemFrame[];
  disk: readonly SourceFrame<"disk">[];
  network: readonly SourceFrame<"network">[];
  wddm: readonly SourceFrame<"wddm">[];
  nvml: readonly SourceFrame<"nvml">[];
  ohm: readonly SourceFrame<"ohm">[];
};
export type DashNativeBatch = Sources & { recordingSession: string | null };
export type DashNativeCursor = Record<keyof Sources, number> & { recordingSession: string | null };
export type DashNativeProjection = {
  cpu: DashSeries;
  memory: DashSeries;
  memoryPercent: DashSeries;
  commitPercent: DashSeries;
  logical: { readonly at: readonly number[]; readonly frames: readonly (readonly number[])[] };
  disk: DashSeries;
  diskThroughput: DashSeries;
  network: DashSeries;
  gpu: DashSeries;
  temps: Readonly<Record<ThermalSlot,DashSeries>>;
  thermalLabels: Readonly<Partial<Record<ThermalSlot,{label:string;source:string}>>>;
  reducedCadence: boolean;
};
export type DashNativeState = {
  sources: Sources;
  cursor: DashNativeCursor;
  projection: DashNativeProjection;
};
const emptySources = (): Sources => ({system:[],disk:[],network:[],wddm:[],nvml:[],ohm:[]});
export const emptyDashCursor = (): DashNativeCursor =>
  ({recordingSession:null,system:0,disk:0,network:0,wddm:0,nvml:0,ohm:0});
const emptyTemps = (): Record<ThermalSlot,DashSeries> =>
  ({cpu:EMPTY_SERIES,gpu:EMPTY_SERIES,drive:EMPTY_SERIES,board:EMPTY_SERIES});
const emptyProjection = (): DashNativeProjection => ({
  cpu:EMPTY_SERIES,memory:EMPTY_SERIES,memoryPercent:EMPTY_SERIES,commitPercent:EMPTY_SERIES,
  logical:{at:[],frames:[]},disk:EMPTY_SERIES,diskThroughput:EMPTY_SERIES,network:EMPTY_SERIES,
  gpu:EMPTY_SERIES,temps:emptyTemps(),thermalLabels:{},reducedCadence:false,
});
export const emptyDashNative = (): DashNativeState =>
  ({sources:emptySources(),cursor:emptyDashCursor(),projection:emptyProjection()});
const stamp = (f: Stamp) => Number.isSafeInteger(f.sequence) && f.sequence > 0 &&
  Number.isSafeInteger(f.capturedAt) && f.capturedAt > 0;
const clock = (f: Stamp) => f.capturedMonoMs && f.capturedMonoMs > 0 ? f.capturedMonoMs : f.capturedAt;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const observed = (v: unknown) => finite(v) && v >= 0 ? v : Number.NaN;
const percentage = (v: unknown) => finite(v) && v >= 0 && v <= 100 ? v : Number.NaN;

/**
 * Native streams are immutable and ordered by sequence. Retain new generations
 * only, in a single append. A wall-clock rollback is a new drawable epoch:
 * old future timestamps are not shifted to invent measurements.
 */
function mergeFrames<T extends Stamp>(previous: readonly T[], incoming: readonly T[]): readonly T[] {
  let tail = previous.at(-1);
  const additions: T[] = [];
  for (const frame of incoming) {
    if (!stamp(frame) || (tail && frame.sequence <= tail.sequence)) continue;
    if (tail && (frame.capturedAt < tail.capturedAt || clock(frame) < clock(tail))) {
      previous = [];
      additions.length = 0;
    }
    additions.push(frame);
    tail = frame;
  }
  if (!additions.length) return previous;
  const combined = [...previous,...additions];
  const cutoff = clock(tail!) - DASH_RETENTION_MS;
  let first = Math.max(0,combined.length-DASH_NATIVE_CAPACITY);
  while (first < combined.length && clock(combined[first]) < cutoff) first++;
  return first ? combined.slice(first) : combined;
}

function lowerBound<T>(items:readonly T[],target:number,key:(item:T)=>number):number {
  let lo=0,hi=items.length;
  while(lo<hi){const mid=(lo+hi)>>>1;if(key(items[mid])<target)lo=mid+1;else hi=mid;}
  return lo;
}
/** Reuse only the retained prefix from the same immutable source epoch. A
 * duplicate timestamp at the append seam is replaced by the later generation. */
function retainedPrefix<T extends Stamp>(frames:readonly T[],oldFrames:readonly T[],at:readonly number[]) {
  const tail=oldFrames.at(-1);
  if(!tail || !frames.length || !at.length) return null;
  const index=lowerBound(frames,tail.sequence,f=>f.sequence);
  if(frames[index]!==tail || index+1>=frames.length) return null;
  const start=lowerBound(at,frames[0].capturedAt,t=>t);
  const end=lowerBound(at,frames[index+1].capturedAt,t=>t);
  return {start,end,append:index+1};
}
function series<T extends Stamp>(frames: readonly T[], value: (frame:T)=>number, oldFrames:readonly T[], old:DashSeries): DashSeries {
  if (!frames.length) return EMPTY_SERIES;
  const p=retainedPrefix(frames,oldFrames,old.at);
  const at=p?old.at.slice(p.start,p.end):[],values=p?old.values.slice(p.start,p.end):[],cadenceMs=p?old.cadenceMs!.slice(p.start,p.end):[];
  for (let i=p?.append??0;i<frames.length;i++) {
    const frame=frames[i];
    // A coarse system clock can report the same millisecond twice. Keep the
    // later actual generation at that timestamp, not a zero-duration segment.
    const reading = value(frame);
    if (at.at(-1) === frame.capturedAt) { values[values.length-1] = reading; cadenceMs[cadenceMs.length-1]=frame.expectedIntervalMs??0; }
    else { at.push(frame.capturedAt); values.push(reading); cadenceMs.push(frame.expectedIntervalMs??0); }
  }
  return {at,values,cadenceMs};
}
function projectSystem(frames: readonly SystemFrame[],oldFrames:readonly SystemFrame[],old:DashNativeProjection): Pick<DashNativeProjection,"cpu"|"memory"|"memoryPercent"|"commitPercent"|"logical"|"reducedCadence"> {
  let cores=0;
  for(const frame of frames) cores=Math.max(cores,frame.logicalCpuUsage?.length??0);
  cores=Math.min(256,cores);
  const p=cores===(old.logical.frames.at(-1)?.length??0)?retainedPrefix(frames,oldFrames,old.cpu.at):null;
  const keep=<T>(values:readonly T[]):T[]=>p?values.slice(p.start,p.end):[];
  const at=keep(old.cpu.at),cadenceMs=keep(old.cpu.cadenceMs??[]),cpu=keep(old.cpu.values),memory=keep(old.memory.values),memoryPercent=keep(old.memoryPercent.values),commitPercent=keep(old.commitPercent.values);
  const logical=keep(old.logical.frames);
  for (let index=p?.append??0;index<frames.length;index++) {
    const frame=frames[index];
    const i=at.at(-1)===frame.capturedAt?at.length-1:at.length;
    at[i]=frame.capturedAt;
    cadenceMs[i]=frame.reducedCadence?8000:900;
    cpu[i]=frame.systemCpuReady===false?NaN:percentage(frame.cpu);
    memory[i]=observed(frame.usedMemory);
    memoryPercent[i]=finite(frame.totalMemory)&&frame.totalMemory>0?percentage(frame.usedMemory/frame.totalMemory*100):NaN;
    commitPercent[i]=finite(frame.commitLimitBytes)&&frame.commitLimitBytes>0&&finite(frame.committedBytes)?observed(frame.committedBytes/frame.commitLimitBytes*100):NaN;
    if(cores) {
      const readings = frame.systemCpuReady === false ? [] : frame.logicalCpuUsage ?? [];
      logical[i]=readings.length===cores && readings.every(v=>Number.isFinite(v)&&v>=0&&v<=100)
        ? readings : Array.from({length:cores},(_,core)=>percentage(readings[core]));
    }
  }
  const make=(values:number[]):DashSeries=>at.length?{at,values,cadenceMs}:EMPTY_SERIES;
  return {cpu:make(cpu),memory:make(memory),memoryPercent:make(memoryPercent),commitPercent:make(commitPercent),
    logical:{at:cores?at:[],frames:logical},reducedCadence:frames.at(-1)?.reducedCadence===true};
}

type GpuPoint = { value:number; owner:"wddm"|"nvml" };
/** Same unique-name matching and WDDM-first semantics as the live tile. */
export function nativeDashGpu(windows: readonly WindowsGpu[], vendors: readonly VendorGpu[]): GpuPoint | null {
  const pairs=resolveGpuAdapters(windows,vendors);
  let best:GpuPoint|null=null;
  const offer=(value:number|null|undefined,owner:GpuPoint["owner"])=>{
    if (finite(value) && value>=0 && (!best || value>best.value)) best={value:Math.min(100,value),owner};
  };
  for (const {wddm,nvidia} of pairs.resolved) {
    if (finite(wddm.value)&&wddm.value>=0) offer(wddm.value,"wddm");
    else offer(nvidia?.value,"nvml");
  }
  for (const gpu of pairs.unmatchedNvidia) offer(gpu.value,"nvml");
  return best;
}
const SOURCE_MAX_AGE_MS = 30_000;
// Native frames and adapter arrays are immutable. Pair results depend only on
// the two fresh adapter sets, not on the replay position. Weak keys ensure
// pruning a source also makes its cached matches collectible.
const NO_WINDOWS:readonly WindowsGpu[]=[];
const NO_VENDORS:readonly VendorGpu[]=[];
const gpuPairs=new WeakMap<readonly WindowsGpu[],WeakMap<readonly VendorGpu[],GpuPoint|null>>();
function cachedDashGpu(windows:readonly WindowsGpu[],vendors:readonly VendorGpu[]):GpuPoint|null {
  let byVendor=gpuPairs.get(windows);
  if(!byVendor){byVendor=new WeakMap();gpuPairs.set(windows,byVendor);}
  const cached=byVendor.get(vendors);
  if(cached!==undefined) return cached;
  const point=nativeDashGpu(windows,vendors);
  byVendor.set(vendors,point);
  return point;
}
function chronology<T extends Stamp>(a:T,b:T): number {
  return clock(a)-clock(b) || a.capturedAt-b.capturedAt || a.sequence-b.sequence;
}
/** Both retained streams are already chronological. Stable merge preserves
 * concat + stable sort's left-first tie semantics without sorting or copying. */
function* mergeChronological<A extends Stamp,B extends Stamp>(left:readonly A[],right:readonly B[]):Generator<A|B> {
  let i=0,j=0;
  while(i<left.length && j<right.length) {
    if(chronology<Stamp>(left[i],right[j])<=0) yield left[i++];
    else yield right[j++];
  }
  while(i<left.length) yield left[i++];
  while(j<right.length) yield right[j++];
}
function projectGpu(sources: Sources): DashSeries {
  const events = mergeChronological(sources.wddm,sources.nvml);
  let wddm:SourceFrame<"wddm">|undefined,nvml:SourceFrame<"nvml">|undefined;
  let lastOwner:SourceFrame|undefined;
  const at:number[]=[],values:number[]=[],cadenceMs:number[]=[];
  for (const event of events) {
    if (event.data.kind==="wddm") wddm=event as SourceFrame<"wddm">;
    else nvml=event as SourceFrame<"nvml">;
    const fresh = (frame: Stamp|undefined) => frame && clock(event)-clock(frame)<=SOURCE_MAX_AGE_MS;
    const best=cachedDashGpu(fresh(wddm)?wddm!.data.adapters:NO_WINDOWS,fresh(nvml)?nvml!.data.adapters:NO_VENDORS);
    const owner=best?.owner==="wddm"?wddm:best?.owner==="nvml"?nvml:undefined;
    // An unrelated NVML poll must not replicate a WDDM sample at its time.
    // A provider switch is an aggregate state transition at the real event.
    if (owner && owner===lastOwner) continue;
    if (!owner && !lastOwner && values.length && Number.isNaN(values.at(-1))) continue;
    lastOwner=owner;
    if (event.capturedAt < (at.at(-1)??0)) {at.length=values.length=cadenceMs.length=0;}
    const cadence=owner?.expectedIntervalMs??event.expectedIntervalMs??0;
    if (at.at(-1)===event.capturedAt) {values[values.length-1]=best?.value??NaN;cadenceMs[cadenceMs.length-1]=cadence;}
    else {at.push(event.capturedAt);values.push(best?.value??NaN);cadenceMs.push(cadence);}
  }
  return {at,values,cadenceMs};
}

function projectThermals(sources: Sources,old:DashNativeProjection,ohmChanged:boolean): Pick<DashNativeProjection,"temps"|"thermalLabels"> {
  const events=mergeChronological(sources.ohm,sources.nvml);
  const at:Record<ThermalSlot,number[]>={cpu:[],gpu:[],drive:[],board:[]};
  const values:Record<ThermalSlot,number[]>={cpu:[],gpu:[],drive:[],board:[]};
  const cadence:Record<ThermalSlot,number[]>={cpu:[],gpu:[],drive:[],board:[]};
  const thermalLabels:Partial<Record<ThermalSlot,{label:string;source:string}>>={};
  if(!ohmChanged) for(const slot of THERMAL_SLOTS) {
    if(slot!=="gpu"&&old.thermalLabels[slot]) thermalLabels[slot]=old.thermalLabels[slot];
  }
  let vendor:SourceFrame<"nvml">|undefined;
  const put=(slot:ThermalSlot, event:Stamp, reading:ThermalReading|undefined|null)=>{
    if (!reading && !at[slot].length) return;
    const value=reading && finite(reading.value) ? reading.value : NaN;
    if (event.capturedAt < (at[slot].at(-1)??0)) {at[slot].length=values[slot].length=cadence[slot].length=0;}
    const expected=event.expectedIntervalMs??0;
    if (at[slot].at(-1)===event.capturedAt) {values[slot][values[slot].length-1]=value;cadence[slot][cadence[slot].length-1]=expected;}
    else {at[slot].push(event.capturedAt);values[slot].push(value);cadence[slot].push(expected);}
    if (reading) thermalLabels[slot]={label:reading.label,source:reading.source};
  };
  for (const event of events) {
    if (event.data.kind==="nvml") {
      const hadVendor=!!vendor?.data.temperature;
      vendor=event as SourceFrame<"nvml">;
      if (event.data.temperature || hadVendor) put("gpu",event,event.data.temperature);
    } else {
      const vendorOwnsGpu=vendor?.data.temperature && clock(event)-clock(vendor)<=SOURCE_MAX_AGE_MS;
      const readings=event.data.readings;
      for (const slot of THERMAL_SLOTS) {
        if (slot!=="gpu"&&!ohmChanged) continue;
        if (slot==="gpu"&&vendorOwnsGpu) continue;
        put(slot,event,readings.find(r=>r.slot===slot));
      }
    }
  }
  const temps=emptyTemps();
  for (const slot of THERMAL_SLOTS) temps[slot]=slot!=="gpu"&&!ohmChanged?old.temps[slot]:{at:at[slot],values:values[slot],cadenceMs:cadence[slot]};
  return {temps,thermalLabels};
}

export function reconcileDashNative(previous:DashNativeState,batch:DashNativeBatch):DashNativeState {
  const reset=previous.cursor.recordingSession!==batch.recordingSession;
  const base=reset?emptyDashNative():previous;
  const old=base.sources;
  const sources:Sources={
    system:mergeFrames(old.system,batch.system),
    disk:mergeFrames(old.disk,batch.disk),
    network:mergeFrames(old.network,batch.network),
    wddm:mergeFrames(old.wddm,batch.wddm),
    nvml:mergeFrames(old.nvml,batch.nvml),
    ohm:mergeFrames(old.ohm,batch.ohm),
  };
  if (!reset && Object.keys(sources).every(key=>sources[key as keyof Sources]===old[key as keyof Sources])) return previous;
  const projection={...base.projection};
  if (sources.system!==old.system) {
    Object.assign(projection,projectSystem(sources.system,old.system,base.projection));
  }
  if (sources.disk!==old.disk) {
    projection.disk=series(sources.disk,f=>percentage(f.data.active),old.disk,base.projection.disk);
    projection.diskThroughput=series(sources.disk,f=>observed(f.data.throughput),old.disk,base.projection.diskThroughput);
  }
  if (sources.network!==old.network) projection.network=series(sources.network,f=>observed(f.data.value),old.network,base.projection.network);
  if (sources.wddm!==old.wddm||sources.nvml!==old.nvml) projection.gpu=projectGpu(sources);
  if (sources.ohm!==old.ohm||sources.nvml!==old.nvml) Object.assign(projection,projectThermals(sources,base.projection,sources.ohm!==old.ohm));
  const cursor=emptyDashCursor();
  cursor.recordingSession=batch.recordingSession;
  for (const key of Object.keys(sources) as (keyof Sources)[]) cursor[key]=sources[key].at(-1)?.sequence??0;
  return {sources,cursor,projection};
}
