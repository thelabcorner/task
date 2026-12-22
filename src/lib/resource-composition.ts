/** CPU and private-resident-memory composition from the optional native recorder.
 * The recorder, not a mounted chart, owns sampling and history retention. */
import type { AttributionRows } from "./resource-attribution-wire";
export type CompositionMetric = "cpu" | "memory";
export type CompositionMode = "total" | "composition" | "relative";
/** Ranking is per metric: growth compares memory gauges; cumulative integrates
 * measured CPU interval rates and never implies memory allocation totals. */
export type CompositionRank = "average" | "peak" | "current" | "growth" | "cumulative";
export type AttributionRow = [id: number, cpuPercent: number, privateResidentBytes: number, cpuReady: number];
export interface AttributionIdentity {
  id: number;
  pid: number;
  creationTicks: string | null;
  startedAt: number;
  name: string;
  parentPid: number | null;
}
export interface AttributionFrame {
  sequence: number;
  capturedAt: number;
  capturedMonoMs: number;
  sampleIntervalMs: number;
  totalCpu: number;
  usedMemory: number;
  totalMemory: number;
  cpuSource: string;
  systemCpuSource: string;
  systemCpuWindowAligned?: boolean | null;
  memoryKind: string;
  processes: AttributionRows;
}
export interface AttributionPacket {
  frames: AttributionFrame[];
  identities: AttributionIdentity[];
  droppedHistory: number;
  truncated: boolean;
}
export interface AttributionHistory {
  frames: AttributionFrame[];
  identities: Record<number, AttributionIdentity>;
  latestSequence: number;
  droppedHistory: number;
  truncated: boolean;
}
export const EMPTY_ATTRIBUTION: AttributionHistory = {
  frames: [], identities: {}, latestSequence: 0, droppedHistory: 0, truncated: false,
};
const finite = (value: number) => typeof value === "number" && Number.isFinite(value);
const validTime = (frame: AttributionFrame) => finite(frame.capturedAt) && frame.capturedAt > 0;
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const validMetric = (value: number) => finite(value) && value >= 0;
const validCreationTicks = (token: string | null): boolean =>
  token === null || (/^[1-9][0-9]{0,19}$/.test(token) &&
    BigInt(token) <= 18_446_744_073_709_551_615n);

/** Validate the compact native protocol at the IPC trust boundary. The bounded
 * event roster is not general JSON data: unknown/missing identity metadata,
 * duplicate generation IDs or nonfinite totals must never become plotted 0. */
export function isAttributionPacket(packet: unknown): packet is AttributionPacket {
  if (!packet || typeof packet !== "object") return false;
  const p = packet as Partial<AttributionPacket>;
  if (!Array.isArray(p.frames) || !Array.isArray(p.identities) ||
      p.frames.length>360 || p.identities.length>250_000 ||
      typeof p.truncated!=="boolean" ||
      typeof p.droppedHistory!=="number" ||
      !Number.isSafeInteger(p.droppedHistory) || p.droppedHistory<0) return false;
  const identities = new Set<number>();
  for(const i of p.identities){
    if(!i || !validId(i.id) || identities.has(i.id)
      || !Number.isSafeInteger(i.pid) || i.pid<0
      || !Number.isSafeInteger(i.startedAt) || i.startedAt<0
      || !(i.parentPid===null || Number.isSafeInteger(i.parentPid) && i.parentPid>=0)
      || typeof i.name!=="string" || i.name.length>1024
        || !(i.pid===0
          ? (i.creationTicks===null || i.creationTicks==="0")
          : (i.creationTicks===null || typeof i.creationTicks==="string" &&
            validCreationTicks(i.creationTicks))))
      return false;
    identities.add(i.id);
  }
  let previousSequence=0;
  for(const f of p.frames){
    if(!f || !Number.isSafeInteger(f.sequence) || f.sequence<=previousSequence
      || !validTime(f) || !Number.isSafeInteger(f.capturedMonoMs) || f.capturedMonoMs<0
      || !Number.isSafeInteger(f.sampleIntervalMs) || f.sampleIntervalMs<0
      || !validMetric(f.totalCpu) || !Number.isSafeInteger(f.usedMemory) || f.usedMemory<0
      || !Number.isSafeInteger(f.totalMemory) || f.totalMemory<0
      || typeof f.cpuSource!=="string" || f.cpuSource.length>64
      || typeof f.systemCpuSource!=="string" || f.systemCpuSource.length>64
      || (f.systemCpuWindowAligned!=null && typeof f.systemCpuWindowAligned!=="boolean")
      || typeof f.memoryKind!=="string" || f.memoryKind.length>64
      || !Array.isArray(f.processes) || f.processes.length>40_000)
      return false;
    previousSequence=f.sequence;
    const seen=new Set<number>();
    for(const row of f.processes){
      if(!Array.isArray(row) || row.length!==4 || !validId(row[0])
        || seen.has(row[0]) || !identities.has(row[0])
        || !validMetric(row[1]) || !Number.isSafeInteger(row[2]) || row[2]<0
        || (row[3]!==0 && row[3]!==1)) return false;
      seen.add(row[0]);
    }
  }
  return true;
}

/** Merge incremental native generations; metadata is projected only for retained frames.
 * A sequence gap is historical absence, never zero usage. */
export function mergeAttributionHistory(
  previous: AttributionHistory, packet: AttributionPacket, capacity = 360,
): AttributionHistory {
  const limit = Math.max(1, Math.min(360, Math.trunc(capacity) || 360));
  // Normal polling also returns empty packets between native captures.
  // Preserve the immutable history object instead of scanning every retained
  // row and invalidating projection memoization for an unchanged observation.
  if(packet.frames.length===0 && packet.identities.length===0 &&
    previous.frames.length<=limit && !packet.truncated){
    const truncated=previous.truncated&&previous.frames.length>0;
    return previous.droppedHistory===packet.droppedHistory&&previous.truncated===truncated?previous:
      {...previous,droppedHistory:packet.droppedHistory,truncated};
  }
  const metadata = { ...previous.identities };
  for (const identity of packet.identities) metadata[identity.id] = identity;
  // Compatibility guard for already-installed native TASK builds: NT's PID 0
  // System Idle Process can appear in the process roster. Its CPU ticks
  // measure *idle* time, not busy consumption, and are not private memory.
  // Strip it from retained attribution frames regardless of native version.
  // Genuine Windows System (PID 4) remains a normal process contributor.
  const idleIds = new Set<number>(Object.values(metadata)
    .filter(identity => identity.pid === 0).map(identity => identity.id));
  // A wider zoom requests a new native backfill. Merge it with already
  // observed frames instead of rejecting older generations as stale.
  const bySequence = new Map(previous.frames.map(frame => [frame.sequence, frame]));
  for (const frame of packet.frames) bySequence.set(frame.sequence, frame);
  const frames = [...bySequence.values()]
    .sort((a, b) => a.sequence - b.sequence)
    .slice(-limit)
    .map(frame => idleIds.size && [...frame.processes].some(row => idleIds.has(row[0]))
      ? {...frame,processes:[...frame.processes].filter(row => !idleIds.has(row[0]))}
      : frame);
  const referenced = new Set<number>();
  for (const frame of frames) for (const row of frame.processes) referenced.add(row[0]);
  const identities: Record<number, AttributionIdentity> = {};
  for (const id of referenced) if (metadata[id]) identities[id] = metadata[id];
  return {
    frames, identities,
    latestSequence: frames.at(-1)?.sequence ?? previous.latestSequence,
    droppedHistory: packet.droppedHistory,
    // A partial backfill matters while its oldest affected sample is retained,
    // not forever after an hour of perfectly continuous new observations.
    truncated: packet.truncated || (previous.truncated && previous.frames.length>0
      && frames.some(frame=>frame.sequence===previous.frames[0].sequence)),
  };
}

export interface CompositionContributor {
  /** Numeric only for exact native process generations; reported-name
   * aggregates use string keys and never authorize process actions. */
  id: number | string;
  name: string;
  pid?: number;
  /** Exact process-generation IDs in the most recent visible measured frame
   * for a reported-name or qualified in-roster parent aggregate, not an app. */
  memberIds?: readonly number[];
  memberCount?: number;
  colorIndex: number;
  current: number | null;
  average: number | null;
  peak: number | null;
  /** When available, exact native observation time for this contributor's
   * largest value. Crucial for distinguishing history peak from current CPU. */
  peakAt?: number | null;
  change: number | null;
  captured: number;
}
export interface CompositionPoint {
  time: number;
  sequence: number;
  values: number[];
  /** Provenance for each stacked layer. False means this contributor was
   * observed without a valid interval CPU baseline, NOT measured at zero.
   * Other is the known measured subtotal; residual includes unmeasured CPU.
   * The mask is absent for compatible point-in-time memory observations. */
  knownLayers?: boolean[];
  /** Same compatible source total as chart metric; not a fabricated sum. */
  total: number;
  attributed: number;
  /** Unreconciled process subtotal exceeds measured system total. */
  mismatch: boolean;
  coverage: number;
}
/** Explain one CPU observation without confusing unavailable process
 * attribution with Windows' System (PID 4) process. Source system totals and
 * separately published sidebar snapshots may be different observations.
 * Never reinterpret a historical peak as a contemporaneous reading. */
export function reconcileCpuComposition(
  point: CompositionPoint | null,
  snapshot: {cpu: number;capturedAt: number} | null = null,
  historical = false,
): {
  total: number;
  assigned: number;
  unassigned: number;
  capturedAt: number;
  status: "historical"|"same-sample"|"different-sample"|"inconsistent"|"no-reference";
  referenceCpu: number | null;
  referenceAt: number | null;
} | null {
  if(!point || !Number.isFinite(point.total) || !Number.isFinite(point.attributed))
    return null;
  const residual = point.values.at(-1);
  const unassigned = typeof residual==="number" && Number.isFinite(residual)
    ? Math.max(0,residual) : 0;
  const assigned = Math.max(0,point.attributed);
  const inconsistent = point.mismatch ||
    Math.abs(point.total-assigned-unassigned)>0.51;
  const referenceCpu = snapshot && Number.isFinite(snapshot.cpu)?snapshot.cpu:null;
  const referenceAt = snapshot && Number.isFinite(snapshot.capturedAt)
    ?snapshot.capturedAt:null;
  let status: "historical"|"same-sample"|"different-sample"|"inconsistent"|"no-reference";
  if(historical)status="historical";
  else if(inconsistent)status="inconsistent";
  else if(referenceCpu===null || referenceAt===null)status="no-reference";
  else if(referenceAt!==point.time)status="different-sample";
  else status=Math.abs(referenceCpu-point.total)>.51?"inconsistent":"same-sample";
  return {total:point.total,assigned,unassigned,capturedAt:point.time,
    status,referenceCpu,referenceAt};
}
export interface CompositionProjection {
  metric: CompositionMetric;
  range: [number, number];
  contributors: CompositionContributor[];
  points: CompositionPoint[];
  /** Only present for captured-roster parent grouping. These are reported
   * parent-PID matches qualified with exact birth tokens, not proof of the
   * actual process creator or verified Windows Application membership. */
  parentRosterEvidence?: {
    verifiedLinks: number;
    separatedReferences: number;
    observedProcesses: number;
    sequence: number;
  };
  totalScale: number;
  issue: string | null;
  measuredCount: number;
  droppedHistory: number;
  latest: number | null;
}
/** Compute interval deltas from two actual observed endpoints. Neither endpoint
 * is interpolated; sparse or single-point intervals have no defensible delta. */
export function compareCompositionInterval(
  projection: CompositionProjection, selection: readonly [number, number],
): { firstAt: number; lastAt: number; totalChange: number; byContributor: (number|null)[] } | null {
  const [start, end] = selection[0] <= selection[1] ? selection : [selection[1], selection[0]];
  const sampled = projection.points.filter(p => p.time >= start && p.time <= end);
  if (sampled.length < 2) return null;
  const first = sampled[0], last = sampled[sampled.length - 1];
  if (first.mismatch || last.mismatch || first.coverage < 1 || last.coverage < 1) return null;
  return {
    firstAt: first.time, lastAt: last.time, totalChange: last.total-first.total,
    byContributor: projection.contributors.map((_,i) => last.values[i] - first.values[i]),
  };
}
const valueOf = (row: AttributionRow, metric: CompositionMetric): number | null => {
  if (metric === "cpu") return row[3] === 1 && validMetric(row[1]) ? row[1] : null;
  return validMetric(row[2]) ? row[2] : null;
};
const totalOf = (frame: AttributionFrame, metric: CompositionMetric): number =>
  metric === "cpu" ? frame.totalCpu : frame.usedMemory;
const sourceIsCompatible = (frame: AttributionFrame, metric: CompositionMetric): boolean =>
  metric === "cpu" ? frame.cpuSource === "nt-kernel" &&
    frame.systemCpuSource === "nt-processor-time" && frame.systemCpuWindowAligned!==false
    : frame.memoryKind === "private";

type ProcessAggregate = {
  sum: number; count: number; peak: number; peakCount: number; missingWeight: number;
};
type FrameAggregate = { known: number; knownCount: number };

/** Bounded, view-owned derived state only. Does not retain native handles,
 * subscribe to telemetry, or outlive a mounted Performance chart. */
export interface CompositionProjectionCache {
  metric: CompositionMetric | null;
  frames: AttributionFrame[];
  identityRefs: Map<number, AttributionIdentity>;
  aggregates: Map<number, ProcessAggregate>;
  frameTotals: Map<AttributionFrame, FrameAggregate>;
  pointCache: Map<AttributionFrame, CompositionPoint>;
  pointOrder: string;
  totalWeight: number;
  incrementalUpdates: number;
  fullRebuilds: number;
}
export const createCompositionProjectionCache = (): CompositionProjectionCache => ({
  metric: null, frames: [], identityRefs: new Map(), aggregates: new Map(),
  frameTotals: new Map(), pointCache: new Map(), pointOrder: "",
  totalWeight: 0, incrementalUpdates: 0, fullRebuilds: 0,
});

/** An incremental update is valid only for an unchanged contiguous suffix
 * of the exact same immutable native frame objects. Backfills, replacements,
 * source/metric switches and time jumps must rebuild from source observations.
 * Neither an approximate timestamp match nor a reused sequence is sufficient. */
function compositionOverlap(
  cache: CompositionProjectionCache, frames: readonly AttributionFrame[],
  metric: CompositionMetric, identities: Record<number, AttributionIdentity>,
): number {
  if(cache.metric!==metric || !cache.frames.length || !frames.length)return -1;
  const removed=cache.frames.indexOf(frames[0]);
  if(removed<0 || cache.frames.length-removed>frames.length)return -1;
  for(let i=0;i<cache.frames.length-removed;i++)
    if(cache.frames[removed+i]!==frames[i])return -1;
  // Incremental native replies reconstruct JSON metadata objects on each
  // poll. Object reference equality would force a 2k-process full rebuild
  // every tick despite unchanged identity. Compare the actual generation and
  // display metadata; a renamed/reused ID must still invalidate the cache.
  for(const [id,old] of cache.identityRefs){
    const next=identities[id];
    if(next && (next.id!==old.id || next.pid!==old.pid ||
      next.creationTicks!==old.creationTicks || next.startedAt!==old.startedAt ||
      next.parentPid!==old.parentPid || next.name!==old.name))return -1;
  }
  return removed;
}

/** Incremental aggregates preserve the exact cold projection semantics,
 * including CPU-readiness denominators and maxima under history eviction. */
function advanceCompositionCache(
  cache: CompositionProjectionCache, frames: readonly AttributionFrame[],
  removed: number, metric: CompositionMetric,
  identities: Record<number, AttributionIdentity>,
): void {
  const weightOf = (frame: AttributionFrame) => metric==="memory" ? 1 :
    Math.max(1,Math.min(8_000,validMetric(frame.sampleIntervalMs)?frame.sampleIntervalMs:900));
  const dirtyPeaks=new Set<number>();
  const mutate=(frame:AttributionFrame,sign:1|-1) => {
    const weight=weightOf(frame);
    cache.totalWeight+=sign*weight;
    for(const row of frame.processes){
      const id=row[0],value=valueOf(row,metric);
      if(sign>0?!identities[id]:!cache.identityRefs.has(id))continue;
      let stat=cache.aggregates.get(id);
      if(!stat){
        if(sign<0)continue;
        stat={sum:0,count:0,peak:0,peakCount:0,missingWeight:0};
        cache.aggregates.set(id,stat);
      }
      if(value===null){stat.missingWeight+=sign*weight;continue;}
      stat.sum+=sign*value*weight;
      stat.count+=sign;
      if(sign>0){
        if(value>stat.peak){stat.peak=value;stat.peakCount=1;dirtyPeaks.delete(id);}
        else if(value===stat.peak){stat.peakCount++;if(stat.peakCount>0)dirtyPeaks.delete(id);}
      }else if(value===stat.peak){
        stat.peakCount--;
        if(stat.peakCount<=0)dirtyPeaks.add(id);
      }
    }
  };
  for(let i=0;i<removed;i++){
    const frame=cache.frames[i];
    mutate(frame,-1);
    cache.frameTotals.delete(frame);
    cache.pointCache.delete(frame);
  }
  const oldTailLength=cache.frames.length-removed;
  for(let i=oldTailLength;i<frames.length;i++){
    const frame=frames[i];
    mutate(frame,1);
    let known=0,knownCount=0;
    for(const row of frame.processes){
      const value=valueOf(row,metric);
      if(value!==null){known+=value;knownCount++;}
    }
    cache.frameTotals.set(frame,{known,knownCount});
  }
  // If a departing observation held the peak, recalculate ONLY affected
  // processes against the retained source frames; never keep an exited peak.
  if(dirtyPeaks.size){
    for(const id of dirtyPeaks){
      const stat=cache.aggregates.get(id);
      if(stat){stat.peak=0;stat.peakCount=0;}
    }
    for(const frame of frames)for(const row of frame.processes){
      const id=row[0];
      if(!dirtyPeaks.has(id))continue;
      const value=valueOf(row,metric),stat=cache.aggregates.get(id);
      if(value===null||!stat)continue;
      if(value>stat.peak){stat.peak=value;stat.peakCount=1;}
      else if(value===stat.peak)stat.peakCount++;
    }
  }
  for(const [id,stat] of cache.aggregates)
    if(stat.count<=0 && stat.missingWeight<=0)cache.aggregates.delete(id);
  cache.frames=[...frames];
  cache.incrementalUpdates++;
  // Periodic full recalculation prevents long-running floating point drift.
  if(cache.incrementalUpdates%256===0)cache.metric=null;
}
/** Use a single, stable contributor set for the visible window, never top-K per frame. */
/** Sampler warming (no process history yet): presented as a quiet "Measuring" state, not an issue. */
export const COMPOSITION_WARMING_ISSUE = "Measuring process history";

export function projectComposition(
  history: AttributionHistory, metric: CompositionMetric, spanMs: number,
  endAt: number | null = null, layerLimit = 9, pinned: readonly number[] = [],
  previousOrder: readonly number[] = [], rank: CompositionRank = "average",
  cache?: CompositionProjectionCache,
): CompositionProjection {
  const samples = history.frames;
  const latest = samples.at(-1)?.capturedAt ?? null;
  const right = endAt === null ? (latest ?? 0) : Math.min(endAt, latest ?? endAt);
  const start = right - Math.max(1_000, spanMs);
  const eligible = samples.filter(f => f.capturedAt >= start && f.capturedAt <= right);
  // Native sequences are chronological; a wall-clock adjustment can still
  // regress timestamps. Drop the invalid link instead of drawing time backwards.
  let priorTimestamp = -Infinity, invalidClock = false;
  const valid:AttributionFrame[] = [];
  for(const frame of eligible){
    if(frame.capturedAt<=priorTimestamp){
      invalidClock=true;continue;
    }
    priorTimestamp=frame.capturedAt;
    if(sourceIsCompatible(frame,metric)&&validMetric(totalOf(frame,metric))&&
      (metric!=="memory"||validMetric(frame.totalMemory)))
      valid.push(frame);
  }
  // History IDs are monotonic native generations, not dense array indexes.
  // Map them once to a compact, bounded local index. Typed accumulators
  // avoid allocating/getting/setting one mutable object for every sampled
  // process in every frame (720,000 rows for 2k processes x 360 frames).
  const identities = Object.keys(history.identities).map(Number);
  const position = new Map<number, number>();
  for (let i = 0; i < identities.length; i++) position.set(identities[i], i);
  const sums = new Float64Array(identities.length);
  const counts = new Uint32Array(identities.length);
  const peaks = new Float64Array(identities.length);
  const peakCounts = new Uint32Array(identities.length);
  const missingWeights = new Float64Array(identities.length);
  const weightOf = (frame: AttributionFrame) =>
    metric === "cpu" ? Math.max(1, Math.min(8_000,
      validMetric(frame.sampleIntervalMs) ? frame.sampleIntervalMs : 900)) : 1;
  let totalWeight = 0;
  const frameTotals: {known:number;knownCount:number}[] = [];
  const removed = cache ? compositionOverlap(cache,valid,metric,history.identities) : -1;
  const incremental = cache !== undefined && removed >= 0;
  if(incremental){
    advanceCompositionCache(cache,valid,removed,metric,history.identities);
    totalWeight=cache.totalWeight;
    for(let i=0;i<identities.length;i++){
      const stat=cache.aggregates.get(identities[i]);
      if(!stat)continue;
      sums[i]=stat.sum;
      counts[i]=stat.count;
      peaks[i]=stat.peak;
      peakCounts[i]=stat.peakCount;
      missingWeights[i]=stat.missingWeight;
    }
    for(const frame of valid)frameTotals.push(cache.frameTotals.get(frame)!);
  }else for (const frame of valid) {
    const weight=weightOf(frame);
    totalWeight+=weight;
    let known=0,knownCount=0;
    for (const row of frame.processes) {
      const value = valueOf(row, metric);
      if (value !== null) {
        known += value;
        knownCount++;
      }
      const index = position.get(row[0]);
      if (index === undefined) continue;
      // CPU is an interval rate; weight by its observed interval. Memory is a
      // point-in-time gauge: a sparse 8s reading is not 8s of measured RAM.
      if (value === null) {
        missingWeights[index] += weight;
        continue;
      }
      sums[index] += value * weight;
      counts[index]++;
      if(value>peaks[index]){peaks[index]=value;peakCounts[index]=1;}
      else if(value===peaks[index])peakCounts[index]++;
    }
    frameTotals.push({known,knownCount});
  }
  if(cache && !incremental){
    cache.metric=metric;
    cache.frames=[...valid];
    cache.aggregates.clear();
    cache.totalWeight=totalWeight;
    cache.frameTotals.clear();
    cache.pointCache.clear();
    cache.pointOrder="";
    for(let i=0;i<identities.length;i++)
      if(counts[i]||missingWeights[i])
        cache.aggregates.set(identities[i],{
          sum:sums[i],count:counts[i],peak:peaks[i],
          peakCount:peakCounts[i],missingWeight:missingWeights[i],
        });
    for(let i=0;i<valid.length;i++)
      cache.frameTotals.set(valid[i],frameTotals[i]);
    cache.fullRebuilds++;
  }
  if(cache){
    cache.identityRefs=new Map(Object.entries(history.identities).map(
      ([id,identity])=>[Number(id),identity],
    ));
  }
  const averageOf = (index: number) =>
    sums[index] / Math.max(1,totalWeight - missingWeights[index]);
  const endpoint = (frame:AttributionFrame|undefined) => {
    const results = new Map<number, number|null>();
    for(const row of frame?.processes??[])results.set(row[0],valueOf(row,metric));
    return results;
  };
  const firstEndpoint=endpoint(valid[0]), lastEndpoint=endpoint(valid.at(-1));
  const validRank = rank==="growth"&&metric!=="memory" ||
    rank==="cumulative"&&metric!=="cpu" ? "average" : rank;
  const scoreOf = (id:number,index:number) => {
    if(validRank==="peak")return peaks[index];
    if(validRank==="current")return lastEndpoint.get(id)??0;
    if(validRank==="growth"){
      const first=firstEndpoint.get(id),last=lastEndpoint.get(id);
      return first===null||last===null?0:Math.max(0,(last??0)-(first??0));
    }
    if(validRank==="cumulative")return sums[index]/1000;
    return Math.max(averageOf(index),peaks[index]*0.25);
  };
  const rankedScores: {id:number;score:number}[] = [];
  const scoreById = new Map<number, number>();
  for(let index=0;index<identities.length;index++){
    if(!counts[index])continue;
    const id=identities[index];
    // A rolling sum can differ from a cold reduction by one floating-point
    // ULP. Native CPU counters are already f32, and memory is displayed in
    // binary GiB. Quantize ONLY the ordering score (not any measured sample,
    // point, tooltip or KPI) to avoid reshuffling near-equal contributors.
    const rawScore=scoreOf(id,index);
    const score=metric==="cpu"?
      Math.round(rawScore*1e8)/1e8:Math.round(rawScore);
    scoreById.set(id,score);
    rankedScores.push({id,score});
  }
  rankedScores.sort((a,b)=>b.score-a.score||a.id-b.id);
  const ranked = rankedScores.map(item=>item.id);
  const wanted = Math.max(1, Math.min(15, Math.trunc(layerLimit) || 9));
  const chosen: number[] = [...new Set(pinned)].filter(id => scoreById.has(id)).slice(0, wanted);
  // Stable ordering with 25% promotion hysteresis: a one-frame change cannot
  // reshuffle existing layers while a user follows a process.
  for (const id of previousOrder) {
    if (chosen.length >= wanted) break;
    if (!chosen.includes(id) && scoreById.has(id)
      && ranked.indexOf(id) < wanted + Math.max(2, Math.floor(wanted / 4))) chosen.push(id);
  }
  for (const id of ranked) {
    if (chosen.length >= wanted) break;
    if (!chosen.includes(id)) chosen.push(id);
  }
  // Retention hysteresis must not starve a genuinely dominant new process.
  // Promote a challenger above a non-pinned incumbent only when its score
  // exceeds the weakest incumbent by 25%; keep unaffected stack order stable.
  const pinnedSet = new Set(pinned);
  for(const candidate of ranked){
    if(chosen.includes(candidate)||chosen.length<wanted)continue;
    let weakest=-1;
    for(let i=0;i<chosen.length;i++){
      if(pinnedSet.has(chosen[i]))continue;
      if(weakest<0||scoreById.get(chosen[i])!<
        scoreById.get(chosen[weakest])!)
        weakest=i;
    }
    if(weakest<0)break;
    if(scoreById.get(candidate)!<=
      scoreById.get(chosen[weakest])!*1.25)
      continue;
    chosen[weakest]=candidate;
  }
  // Fixed vertical order is important for reading changing stacked boundaries.
  // One tiny process-id index for the selected layers avoids allocating a
  // full roster Map (and hundreds of thousands of intermediate tuple arrays)
  // for every historical frame.
  const selectedIndex = new Map(chosen.map((id,index)=>[id,index]));
  const firstValues:(number|null|undefined)[] = [];
  const lastValues:(number|null|undefined)[] = [];
  const unitScale = metric === "memory" ? 1024 ** 3 : 1;
  const points: CompositionPoint[] = [];
  const pointOrder=chosen.join(",");
  const reusePoints=incremental && cache?.pointOrder===pointOrder;
  const nextPointCache=cache?new Map<AttributionFrame,CompositionPoint>():null;
  let mismatched = false;
  for (let frameIndex = 0; frameIndex < valid.length; frameIndex++) {
    const frame = valid[frameIndex];
    const previousPoint=reusePoints?cache?.pointCache.get(frame):undefined;
    if(previousPoint){
      points.push(previousPoint);
      nextPointCache?.set(frame,previousPoint);
      if(previousPoint.mismatch)mismatched=true;
      continue;
    }
    const {known,knownCount}=frameTotals[frameIndex];
    const drawn = Array<number>(chosen.length).fill(0);
    const knownLayers = metric==="cpu"
      ? Array<boolean>(chosen.length+2).fill(true) : undefined;
    for (const row of frame.processes) {
      const index=selectedIndex.get(row[0]);
      if(index===undefined)continue;
      const value=valueOf(row,metric);
      drawn[index]=value??0;
      if(value===null && knownLayers)knownLayers[index]=false;
    }
    const chosenSum = drawn.reduce((sum, n) => sum + n, 0);
    const total = totalOf(frame, metric);
    const mismatch = known > total + (metric === "memory" ? 1024 * 1024 : 0.5);
    if (mismatch) mismatched = true;
    // Never manufacture an unavailable process value as a known zero in the
    // tooltip; the stacked area is provisional when coverage is incomplete.
    const other = Math.max(0, known - chosenSum);
    const residual = mismatch ? 0 : Math.max(0, total - known);
    const point:CompositionPoint={
      time: frame.capturedAt, sequence: frame.sequence,
      values: [...drawn, other, residual].map(v => v / unitScale),
      knownLayers,
      total: total / unitScale, attributed: known / unitScale,
      mismatch, coverage: frame.processes.length ? knownCount / frame.processes.length : 1,
    };
    points.push(point);
    nextPointCache?.set(frame,point);
  }
  if(cache && nextPointCache){
    cache.pointCache=nextPointCache;
    cache.pointOrder=pointOrder;
  }
  // Endpoint metrics belong to exact source observations, not to aggregated
  // points or interpolation. Derive only the selected layers once per window.
  const firstFrame=valid[0],lastFrame=valid.at(-1);
  if(firstFrame){
    const rowById=new Map([...firstFrame.processes].map(row=>[row[0],row]));
    for(const id of chosen){
      const row=rowById.get(id);
      firstValues.push(row?valueOf(row,metric):undefined);
    }
  }
  if(lastFrame){
    const rowById=new Map([...lastFrame.processes].map(row=>[row[0],row]));
    for(const id of chosen){
      const row=rowById.get(id);
      lastValues.push(row?valueOf(row,metric):undefined);
    }
  }
  const contributors: CompositionContributor[] = chosen.map((id,index) => {
    const indexInRoster = position.get(id)!;
    const identity = history.identities[id];
    const firstValue = firstValues[index], lastValue=lastValues[index];
    return {
      id, name: identity.name + " · " + identity.pid +
        (identity.creationTicks===null?" · identity unverified":""), pid: identity.pid,
      // Deterministic across ranking changes and resource tabs, unlike using
      // a process's current position in the stack as its color.
      colorIndex: (id * 7) % 12,
      // Absence from a complete roster means no running process. A present
      // process with an unready CPU counter remains unknown, not a zero.
      current: lastValue === null ? null : (lastValue??0) / unitScale,
      average: averageOf(indexInRoster) / unitScale, peak: peaks[indexInRoster] / unitScale,
      change: firstValue === null || lastValue === null ? null :
        ((lastValue??0)-(firstValue??0)) / unitScale,
      captured: counts[indexInRoster],
    };
  });
  const otherValues = points.map(p => p.values[chosen.length]);
  const unresolvedValues = points.map(p => p.values[chosen.length + 1]);
  const summarize = (id: "other" | "unattributed", values: number[], index: number): CompositionContributor => ({
    id, colorIndex: index, name: id === "other" ? "Other processes" :
      metric === "cpu" ? "Unassigned CPU (not System process)" :
      "System / unattributed memory",
    current: values.at(-1) ?? null,
    average: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
    peak: values.length ? Math.max(...values) : null,
    peakAt: values.length ? points[values.indexOf(Math.max(...values))]?.time??null : null,
    change: values.length ? values.at(-1)! - values[0] : null,
    captured: values.length,
  });
  contributors.push(summarize("other", otherValues, -1), summarize("unattributed", unresolvedValues, -2));
  const scale = metric === "memory" ? Math.max(1, ...valid.map(f => f.totalMemory / unitScale)) : 100;
  const issue = !valid.length ? (samples.length
    ? metric === "cpu"
      ? "Compatible Windows CPU-time attribution is unavailable in this interval"
      : "Private resident process memory is unavailable in this interval"
    : COMPOSITION_WARMING_ISSUE)
    : mismatched ? "Process subtotal exceeds the measured system total; attribution is not reconciled"
    : invalidClock ? "Some timestamps moved backward or duplicated; unmeasured intervals were omitted"
    : valid.length < eligible.length ? "Some samples have incompatible or unavailable sources"
    : points.some(point=>point.coverage<1)
      ? "Some process CPU intervals lack a measured baseline; hatched unassigned bands are not observed zeroes"
    : null;
  return {
    metric, range: [start, right], contributors, points, totalScale: scale,
    issue, measuredCount: valid.length, latest,
    droppedHistory: history.droppedHistory,
  };
}
