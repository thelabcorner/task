/**
 * Pure merging of Flight Recorder graph ranges (`get_graph_range`) with the
 * live in-memory rings that the Performance and Hardware tabs already keep.
 *
 * Rules (project law): every value is a real observation with its own clock;
 * absent ≠ zero; nothing is interpolated; the same native observation is
 * never counted twice; recording sessions are never spliced by sequence.
 */
import { toPoint, type MetricFrame, type MonitorGraphHistory, type Point } from "./monitor-graph-hydration.ts";
import type { HardwarePoint } from "./hardware-history.ts";

export type GraphEvidence = {
  id: string; group?: string; unit: string; value: number; at: number;
  sourceSequence: number; source: string;
};
export type GraphHardwareReading = { id: string; value: number | null };
export type GraphHardwareGeneration = {
  source: string; sequence: number; capturedAt: number; capturedMonoMs?: number;
  status: string; readings: GraphHardwareReading[];
};
export type GraphFrame = MetricFrame & {
  evidence?: GraphEvidence[];
  hardware?: GraphHardwareGeneration[];
};
export type CoverageInterval = readonly [number, number];
/** Native-reported hole: missing sequences or an unreadable archive block. */
export type GraphRangeGap = {
  recordingSession: string; startAt: number; endAt: number;
  reason: string; missingFrames: number | null;
};

// ------------------------------------------------------------------ coverage

/** Union of closed intervals, sorted and coalesced (touching intervals join). */
export function addCoverage(list: readonly CoverageInterval[], next: CoverageInterval): CoverageInterval[] {
  const [a, b] = next;
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return [...list];
  const all = [...list, [a, b] as const].sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const [from, to] of all) {
    const last = out[out.length - 1];
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/** Sub-intervals of [from, to] not covered, ignoring slivers shorter than minMs. */
export function missingIntervals(
  list: readonly CoverageInterval[], from: number, to: number, minMs = 0,
): CoverageInterval[] {
  if (!(to > from)) return [];
  const out: CoverageInterval[] = [];
  let cursor = from;
  for (const [a, b] of list) {
    if (b < cursor) continue;
    if (a > to) break;
    if (a > cursor) out.push([cursor, Math.min(a - 1, to)]);
    cursor = Math.max(cursor, b + 1);
    if (cursor > to) break;
  }
  if (cursor <= to) out.push([cursor, to]);
  return out.filter(([a, b]) => b - a >= minMs);
}

export function clipCoverage(list: readonly CoverageInterval[], from: number, to: number): CoverageInterval[] {
  return list
    .map(([a, b]) => [Math.max(a, from), Math.min(b, to)] as const)
    .filter(([a, b]) => b >= a);
}

/** True when [from, to] lies inside one covered interval. */
export function isCovered(list: readonly CoverageInterval[], from: number, to: number): boolean {
  return list.some(([a, b]) => a <= from && b >= to);
}

// -------------------------------------------------------------------- frames

const frameKey = (f: Pick<GraphFrame, "recordingSession" | "sequence">) =>
  (f.recordingSession ?? "") + ":" + f.sequence;

/** Merge two ascending frame lists; one row per (session, sequence). */
export function mergeGraphFrames(existing: readonly GraphFrame[], incoming: readonly GraphFrame[]): GraphFrame[] {
  if (!incoming.length) return existing as GraphFrame[];
  const map = new Map<string, GraphFrame>();
  for (const f of existing) map.set(frameKey(f), f);
  for (const f of incoming) {
    if (!Number.isSafeInteger(f.sequence) || f.sequence < 1 || !Number.isSafeInteger(f.capturedAt) || f.capturedAt < 1) continue;
    const old = map.get(frameKey(f));
    // A later read may add hardware generations the first read lacked.
    map.set(frameKey(f), old && !f.hardware && old.hardware ? { ...f, hardware: old.hardware } : f);
  }
  return [...map.values()].sort((a, b) => a.capturedAt - b.capturedAt ||
    (a.recordingSession ?? "").localeCompare(b.recordingSession ?? "") || a.sequence - b.sequence);
}

/** Bound memory: keep rows inside [from, to]. */
export function pruneGraphFrames(frames: readonly GraphFrame[], from: number, to: number): GraphFrame[] {
  let lo = 0, hi = frames.length;
  while (lo < frames.length && frames[lo].capturedAt < from) lo++;
  while (hi > lo && frames[hi - 1].capturedAt > to) hi--;
  return lo === 0 && hi === frames.length ? frames as GraphFrame[] : frames.slice(lo, hi);
}

// ----------------------------------------------------------- system history

/**
 * Prepend recorded system frames older than the live ring. Live rows win for
 * any shared (session, sequence). Timestamps stay strictly increasing:
 * `timeWindowPoints` fails closed on disorder, so a backward wall-clock step
 * drops the out-of-order recorded row rather than blanking the chart.
 */
export function mergeRecordedHistory(
  recorded: readonly GraphFrame[], live: MonitorGraphHistory,
): MonitorGraphHistory {
  if (!recorded.length) return live;
  const liveFirst = live.capturedAt.length ? live.capturedAt[0] : Infinity;
  const liveKeys = new Set<string>();
  for (let i = 0; i < live.capturedAt.length; i++)
    liveKeys.add((live.recordingSessions?.[i] ?? "") + ":" + (live.sequences?.[i] ?? -i));
  const points: Point[] = [];
  let prior = -Infinity;
  for (const frame of recorded) {
    if (frame.capturedAt >= liveFirst || frame.capturedAt <= prior) continue;
    if (liveKeys.has(frameKey(frame))) continue;
    const point = toPoint(frame);
    if (!point) continue;
    points.push(point);
    prior = point.capturedAt;
  }
  if (!points.length) return live;
  const n = points.length, liveLength = live.capturedAt.length;
  const coreCount = Math.min(256, Math.max(live.logicalCpu.length,
    points.reduce((max, p) => Math.max(max, p.logicalCpuUsage.length), 0)));
  const col = <T,>(pick: (p: Point) => T, tail: readonly T[] | undefined, fill: T): T[] => {
    const out = new Array<T>(n + liveLength);
    for (let i = 0; i < n; i++) out[i] = pick(points[i]);
    for (let i = 0; i < liveLength; i++) out[n + i] = tail?.[i] ?? fill;
    return out;
  };
  return {
    sequences: col(p => p.sequence, live.sequences, 0),
    recordingSessions: col<string | null>(p => p.recordingSession, live.recordingSessions, null),
    capturedAt: col(p => p.capturedAt, live.capturedAt, NaN),
    cpu: col(p => p.cpu, live.cpu, NaN),
    systemCpuSources: col<string | null>(p => p.systemCpuSource, live.systemCpuSources, null),
    systemCpuReadiness: col<boolean | null>(p => p.systemCpuReady, live.systemCpuReadiness, null),
    memory: col(p => p.memory, live.memory, NaN),
    readBytesPerSec: col(p => p.readBytesPerSec, live.readBytesPerSec, NaN),
    writtenBytesPerSec: col(p => p.writtenBytesPerSec, live.writtenBytesPerSec, NaN),
    logicalCpu: Array.from({ length: coreCount }, (_, core) =>
      col(p => { const v = p.logicalCpuUsage[core]; return typeof v === "number" ? v : NaN; },
        live.logicalCpu[core] ?? [], NaN)),
    cpuUtility: col(p => p.cpuUtility, live.cpuUtility, NaN),
    cpuUtilityObservations: col(p => p.cpuUtilityObservation, live.cpuUtilityObservations, null),
    capturedMonoMs: col(p => p.capturedMonoMs, live.capturedMonoMs, 0),
    reducedCadence: col(p => p.reducedCadence, live.reducedCadence, false),
  };
}

// ----------------------------------------------------------- device series

type DeviceFamily = { time: string; values: Record<string, string> };

/** Recorder evidence id → the Performance tab's live series keys. */
export function deviceSeriesKeys(id: string, gpuIndexByUuid: ReadonlyMap<string, number>):
  { time: string; value: string } | null {
  if (id.startsWith("gpu:wddm:")) {
    const adapter = id.slice(9);
    return { time: "time:wddm:" + adapter, value: "wddm:overall-proxy:" + adapter };
  }
  if (id.startsWith("gpu:")) {
    const identity = id.slice(4);
    const index = /^\d+$/.test(identity) ? Number(identity) : gpuIndexByUuid.get(identity);
    return index === undefined ? null : { time: "time:gpu:" + index, value: "gpu:" + index };
  }
  if (id.startsWith("disk:read:")) return { time: "time:disk:" + id.slice(10), value: id };
  if (id.startsWith("disk:write:")) return { time: "time:disk:" + id.slice(11), value: id };
  if (id.startsWith("disk:")) return { time: "time:disk:" + id.slice(5), value: id };
  if (id.startsWith("net:receive:")) return { time: "time:net:" + id.slice(12), value: id };
  if (id.startsWith("net:send:")) return { time: "time:net:" + id.slice(9), value: id };
  if (id.startsWith("net:")) return { time: "time:net:" + id.slice(4), value: id };
  return null;
}

/**
 * Columnar device history from recorded evidence, in the live key format.
 * Rows are aligned per time key by the source's own acquisition time; a
 * series absent from a generation is NaN in that row (a gap, never zero).
 * One source generation repeated across process frames is counted once.
 */
export function recordedDeviceColumns(
  frames: readonly GraphFrame[], gpuIndexByUuid: ReadonlyMap<string, number> = new Map(),
): Record<string, number[]> {
  const families = new Map<string, { rows: Map<number, Map<string, number>>; values: Set<string> }>();
  for (const frame of frames) {
    for (const e of frame.evidence ?? []) {
      if (!Number.isFinite(e.value) || e.value < 0 || !Number.isSafeInteger(e.at) || e.at <= 0) continue;
      const keys = deviceSeriesKeys(e.id, gpuIndexByUuid);
      if (!keys) continue;
      let family = families.get(keys.time);
      if (!family) families.set(keys.time, family = { rows: new Map(), values: new Set() });
      family.values.add(keys.value);
      let row = family.rows.get(e.at);
      if (!row) family.rows.set(e.at, row = new Map());
      if (!row.has(keys.value)) row.set(keys.value, e.value);
    }
  }
  const out: Record<string, number[]> = {};
  for (const [timeKey, family] of families) {
    const times = [...family.rows.keys()].sort((a, b) => a - b);
    out[timeKey] = times;
    for (const valueKey of family.values)
      out[valueKey] = times.map(t => family.rows.get(t)!.get(valueKey) ?? NaN);
  }
  return out;
}

/** Prepend recorded device rows older than each live family's first sample. */
export function mergeDeviceHistories(
  live: Readonly<Record<string, readonly number[]>>,
  recorded: Readonly<Record<string, readonly number[]>>,
): Readonly<Record<string, readonly number[]>> {
  const timeKeys = Object.keys(recorded).filter(key => key.startsWith("time:"));
  if (!timeKeys.length) return live;
  const out: Record<string, readonly number[]> = { ...live };
  const families: DeviceFamily[] = timeKeys.map(time => ({ time, values: {} }));
  const allKeys = new Set([...Object.keys(recorded), ...Object.keys(live)]);
  for (const family of families) {
    for (const key of allKeys) {
      if (key === family.time) continue;
      if (seriesTimeKey(key) === family.time) family.values[key] = key;
    }
    const liveTimes = live[family.time] ?? [];
    const recordedTimes = recorded[family.time];
    const first = liveTimes.length ? liveTimes[0] : Infinity;
    let take = 0;
    while (take < recordedTimes.length && recordedTimes[take] < first) take++;
    if (!take) continue;
    out[family.time] = [...recordedTimes.slice(0, take), ...liveTimes];
    for (const key of Object.keys(family.values)) {
      const liveValues = live[key] ?? [];
      const archiveValues = recorded[key];
      // All siblings of a shared time axis must be extended, including
      // live-only engine/VRAM columns. Otherwise real readings shift into
      // the distant past whenever overall utilization is loaded.
      const column = new Array<number>(take + liveTimes.length).fill(NaN);
      for (let i = 0; i < take; i++) column[i] = archiveValues?.[i] ?? NaN;
      const count = Math.min(liveValues.length, liveTimes.length);
      for (let i = 0; i < count; i++) column[column.length - count + i] = liveValues[liveValues.length - count + i];
      out[key] = column;
    }
  }
  return out;
}

function seriesTimeKey(key: string): string | null {
  const wddm = /^wddm:(?:node:\d+:[^:]+|[^:]+):(.+)$/.exec(key);
  if (wddm) return "time:wddm:" + wddm[1];
  const gpu = /^gpu:(?:(?:memory|encode|decode|used):)?(\d+)$/.exec(key);
  if (gpu) return "time:gpu:" + gpu[1];
  if (key.startsWith("disk:read:")) return "time:disk:" + key.slice(10);
  if (key.startsWith("disk:write:")) return "time:disk:" + key.slice(11);
  if (key.startsWith("disk:")) return "time:" + key;
  if (key.startsWith("net:receive:")) return "time:net:" + key.slice(12);
  if (key.startsWith("net:send:")) return "time:net:" + key.slice(9);
  if (key.startsWith("net:")) return "time:" + key;
  return null;
}

// ---------------------------------------------------------------- hardware

const sourcePrefix = (source: string): string | null =>
  /nvml|nvidia/i.test(source) ? "nvml:" : /librehardwaremonitor/i.test(source) ? "lhm:" : /openhardwaremonitor|ohm|wmi/i.test(source) ? "ohm:" : null;

/**
 * Per-sensor recorded points. Each source generation appears once. A
 * non-ready generation is an explicit outage: requested sensors of that
 * source get a null point (a visible break), never a held value.
 */
export function recordedHardwarePoints(
  frames: readonly GraphFrame[], ids: readonly string[],
): Record<string, HardwarePoint[]> {
  const wanted = new Set(ids);
  const out: Record<string, HardwarePoint[]> = {};
  for (const id of wanted) out[id] = [];
  const seen = new Set<string>();
  for (const frame of frames) {
    for (const generation of frame.hardware ?? []) {
      const key = generation.source + ":" + generation.sequence + ":" + generation.capturedAt;
      if (seen.has(key) || !Number.isSafeInteger(generation.capturedAt)) continue;
      seen.add(key);
      const at = generation.capturedAt;
      const prefix = sourcePrefix(generation.source);
      // The two WMI namespaces share one supervisor, not independent streams.
      if (prefix === "ohm:" || prefix === "lhm:") {
        const inactive = prefix === "ohm:" ? "lhm:" : "ohm:";
        for (const id of wanted) if (id.startsWith(inactive)) out[id].push({ at, value: null });
      }
      if (generation.status !== "ready" && !generation.readings.length) {
        if (prefix) for (const id of wanted) if (id.startsWith(prefix)) out[id].push({ at, value: null });
        continue;
      }
      for (const reading of generation.readings) {
        if (!wanted.has(reading.id)) continue;
        const value = typeof reading.value === "number" && Number.isFinite(reading.value) ? reading.value : null;
        out[reading.id].push({ at, value });
      }
    }
  }
  for (const id of wanted) {
    const points = out[id].sort((a, b) => a.at - b.at);
    out[id] = points.filter((p, i) => i === 0 || p.at > points[i - 1].at);
  }
  return out;
}

/** Recorded points strictly older than the live ring, then the live ring. */
export function mergeHardwarePoints(
  recorded: readonly HardwarePoint[] | undefined, live: readonly HardwarePoint[],
): readonly HardwarePoint[] {
  if (!recorded?.length) return live;
  const first = live.length ? live[0].at : Infinity;
  let take = 0;
  while (take < recorded.length && recorded[take].at < first) take++;
  return take ? [...recorded.slice(0, take), ...live] : live;
}
