/**
 * Backfill Performance resource graphs from Task's EXISTING Rust recorder
 * evidence. This is only a bounded transformation of already observed
 * frames, not a sampler, poller or Win32/PDH/WMI subscription.
 *
 * A source's independent sequence+timestamp is the sample identity, not the
 * enclosing process sampler generation: it may appear in several frames.
 * Absent evidence is a gap, never a zero. Units must match the live graph.
 */
export type RecordedEvidence = {
  id: string;
  group: string;
  unit: string;
  value: number;
  at: number;
  sourceSequence: number;
  source: string;
};
export type EvidenceFrame = {
  sequence: number;
  capturedAt: number;
  evidence?: readonly RecordedEvidence[];
};
export type GpuIndex = {index: number; uuid?: string | null};
export type GraphSeries = Record<string, number[]>;

const CAPACITY = 90;
const finite = (value: number) => Number.isFinite(value) && value >= 0;
const validId = (value: string) =>
  typeof value === "string" && value.length > 0 && value.length <= 192 && !/[\u0000-\u001f]/.test(value);

type Reading = {at:number; sourceSequence:number; value:number};
type Resource = {metric:string; clock:string};

function resource(e: RecordedEvidence, gpus: readonly GpuIndex[]): Resource | null {
  if (!validId(e.id)) return null;
  if (e.group === "Disk" && e.source === "Windows PDH" &&
      e.unit === "%" && e.id.startsWith("disk:")) {
    const suffix = e.id.slice(5);
    return suffix ? {metric:e.id, clock:"time:disk:" + suffix} : null;
  }
  if (e.group === "Disk" && e.unit === "B/s" &&
      ((e.source === "Windows PDH read" && e.id.startsWith("disk:read:")) ||
       (e.source === "Windows PDH write" && e.id.startsWith("disk:write:")))) {
    const suffix=e.id.slice(e.source === "Windows PDH read"?10:11);
    return suffix?{metric:e.id,clock:"time:disk:"+suffix}:null;
  }
  if (e.group === "Network" && e.unit === "B/s" &&
      ((e.source === "Windows network counters" && e.id.startsWith("net:")) ||
       (e.source === "Windows network receive counters" && e.id.startsWith("net:receive:")) ||
       (e.source === "Windows network send counters" && e.id.startsWith("net:send:")))) {
    // Direction is determined by the native provider identity, NEVER just
    // string prefix: Windows allows adapter names like "receive:Ethernet".
    const directional=e.source==="Windows network receive counters"?12:
      e.source==="Windows network send counters"?9:4;
    const suffix = e.id.slice(directional);
    return suffix ? {metric:e.id,clock:"time:net:" + suffix} : null;
  }
  if (e.group !== "GPU" || e.unit !== "%") return null;
  if (e.source === "Windows WDDM" && e.id.startsWith("gpu:wddm:")) {
    const suffix=e.id.slice("gpu:wddm:".length);
    return suffix ? {metric:"wddm:overall-proxy:" + suffix,clock:"time:wddm:" + suffix} : null;
  }
  if (e.source === "NVIDIA NVML" && e.id.startsWith("gpu:")) {
    const suffix=e.id.slice(4);
    // A native NVML enumeration index is not a persistent hardware identity.
    // After a driver reset or device replacement it can refer to a DIFFERENT
    // GPU. Only reassign recorded data using an explicit stable UUID match.
    const match=gpus.find(gpu=>gpu.uuid && gpu.uuid === suffix);
    return match && Number.isSafeInteger(match.index) && match.index >= 0
      ? {metric:"gpu:" + match.index,clock:"time:gpu:" + match.index} : null;
  }
  return null;
}

export function historicalDeviceEvidence(
  frames: readonly EvidenceFrame[],
  gpus: readonly GpuIndex[] = [],
  capacity = CAPACITY,
): GraphSeries {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 360)
    throw new RangeError("Invalid evidence graph capacity");
  // Multiple metrics (active%, read B/s, write B/s) share one native source
  // clock. Build the union timestamp axis first, then position every channel
  // on that same axis, including explicit NaN gaps.
  const buckets = new Map<string,Map<string,Map<number,Reading>>>();
  const metricClocks=new Map<string,string>();
  const ambiguous=new Set<string>();
  // Bounded by Rust's 360 frames x 24 evidence entries. Duplicate source
  // generations (seen in consecutive process ticks) collapse to one sample.
  for (const frame of frames.slice(-360)) {
    if (!Number.isSafeInteger(frame.sequence) || frame.sequence < 1) continue;
    for (const e of (frame.evidence ?? []).slice(0,24)) {
      if (!Number.isSafeInteger(e.at) || e.at <= 0 ||
          !Number.isSafeInteger(e.sourceSequence) || e.sourceSequence <= 0 ||
          !finite(e.value)) continue;
      const key = resource(e,gpus);
      if (!key) continue;
      const owner=metricClocks.get(key.metric);
      if(owner!==undefined && owner!==key.clock)
        ambiguous.add(key.metric);
      else metricClocks.set(key.metric,key.clock);
      const bucket=buckets.get(key.clock)??new Map<string,Map<number,Reading>>();
      buckets.set(key.clock,bucket);
      const readings=bucket.get(key.metric)??new Map<number,Reading>();
      bucket.set(key.metric,readings);
      // There is only one graph point for a given physical resource and
      // capture timestamp. A sequence reset at a DIFFERENT time is real,
      // but a repeated capture time is not a second measurement.
      // Preserve the first observation if a corrupted source reused an
      // instant with a conflicting value, avoiding double-counted spikes.
      if (!readings.has(e.at))
        readings.set(e.at,{at:e.at,sourceSequence:e.sourceSequence,value:e.value});
    }
  }
  const result: GraphSeries = {};
  for (const [clock,metrics] of buckets) {
    // Friendly adapter names are user-controlled. A name like
    // "receive:Ethernet" can collide with a directional metric key of a
    // different adapter. If one rendered metric would have two different
    // physical source clocks, refuse its history rather than misattribute
    // traffic or combine independent hardware sources.
    const safe=[...metrics].filter(([metric])=>!ambiguous.has(metric));
    if(!safe.length)continue;
    const times=[...new Set(safe.flatMap(([,series])=>[...series.keys()]))]
      .sort((a,b)=>a-b).slice(-capacity);
    result[clock]=times;
    for(const [metric,readings] of safe)
      result[metric]=times.map(at=>readings.get(at)?.value??Number.NaN);
  }
  return result;
}

/** One-time historical replay + concurrent live points, with live authoritative
 * for overlapping timestamps. No new timer/sampler, and no fabricated zeros.
 *
 * Physical disk read/write and network receive/send are measured by the
 * live collectors but NOT persisted in the historical percentage/aggregate
 * evidence stream. They nevertheless use the SAME source-clock axis as their
 * aggregate. Reindex each directional series onto the merged clock, filling
 * pre-visit history with NaN instead of attributing later throughput to an
 * earlier clock index (or relying on positional fallback in a renderer).
 * Unknown unrelated live series remain unchanged. */
export function mergeHistoricalDeviceEvidence(
  replay: Readonly<GraphSeries>,
  live: Readonly<GraphSeries>,
  capacity = CAPACITY,
): GraphSeries {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 360)
    throw new RangeError("Invalid evidence graph capacity");
  const result: GraphSeries={...live};
  for (const [clock, oldTimes] of Object.entries(replay)) {
    if (!clock.startsWith("time:")) continue;
    const metric=clock.startsWith("time:disk:") ? "disk:" + clock.slice(10)
      : clock.startsWith("time:net:") ? "net:" + clock.slice(9)
      : clock.startsWith("time:wddm:") ? "wddm:overall-proxy:" + clock.slice(10)
      : clock.startsWith("time:gpu:") ? "gpu:" + clock.slice(9) : null;
    if (!metric || !replay[metric]) continue;
    const values = new Map<number,number>();
    const append=(times:readonly number[],samples:readonly number[])=>{
      for (let i=0;i<Math.min(times.length,samples.length);i++) {
        const time=times[i],value=samples[i];
        if (!Number.isSafeInteger(time) || time <= 0) continue;
        // Do not erase a recorded real measurement with a missing live
        // value at the same acquisition time. For genuinely new times,
        // preserve an explicit gap rather than inventing zero.
        if (values.has(time) && !Number.isFinite(value)) continue;
        values.set(time,value);
      }
    };
    append(oldTimes,replay[metric]);
    append(live[clock]??[],live[metric]??[]);
    const times=[...values.keys()].sort((a,b)=>a-b).slice(-capacity);
    result[clock]=times;
    result[metric]=times.map(at=>values.get(at)!);
    const suffix=clock.startsWith("time:disk:")?clock.slice(10):
      clock.startsWith("time:net:")?clock.slice(9):null;
    const siblings=clock.startsWith("time:disk:") ? [
      "disk:read:"+suffix,"disk:write:"+suffix,
    ] : clock.startsWith("time:net:") ? [
      "net:receive:"+suffix,"net:send:"+suffix,
    ] : [];
    const liveTimes=live[clock]??[];
    for (const sibling of siblings) {
      const readings=live[sibling]??[];
      const observed=new Map<number,number>();
      const recorded=replay[sibling]??[];
      for(let i=0;i<Math.min(oldTimes.length,recorded.length);i++){
        const when=oldTimes[i],value=recorded[i];
        if(Number.isSafeInteger(when)&&when>0)
          observed.set(when,Number.isFinite(value)&&value>=0?value:Number.NaN);
      }
      // The live sampler appends one reading per source timestamp, even
      // when the rate is unavailable (NaN); a malformed shorter series
      // is conservatively tail-aligned to the clocks it actually has.
      const offset=Math.max(0,liveTimes.length-readings.length);
      const firstReading=Math.max(0,readings.length-liveTimes.length);
      for(let i=firstReading;i<readings.length;i++){
        const when=liveTimes[i-firstReading+offset],value=readings[i];
        if (Number.isSafeInteger(when) && when>0 &&
            (Number.isFinite(value)&&value>=0 || !observed.has(when)))
          observed.set(when,Number.isFinite(value)&&value>=0?value:Number.NaN);
      }
      // Values and timestamps MUST be position-aligned before reaching
      // DiskTransferChart/timeWindowPoints; otherwise its index-based
      // plot silently relabels measurements with unrelated old clocks.
      result[sibling]=times.map(when=>observed.get(when)??Number.NaN);
    }
  }
  return result;
}
