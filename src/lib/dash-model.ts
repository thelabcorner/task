/**
 * Dash data model. Pure functions only (no React, no stores, no I/O) so every
 * rule the Dash shows can be tested: bounded series, windowing, bucketing,
 * top consumers, process activity, threshold hysteresis and thermal selection.
 *
 * Honesty rules (docs/ui-workbench-v2.md §10.2): a missing reading is NaN and
 * stays a gap; an unmeasured process is excluded, never counted as 0.
 */
import type { ProcessRow } from "./processes.ts";

export const DASH_RETENTION_MS = 15 * 60_000;
export const DASH_SERIES_CAP = 2400;
export const DASH_WINDOWS = [60, 300, 900] as const;
export type DashWindow = typeof DASH_WINDOWS[number];

/** Parallel arrays, oldest first. NaN marks a measured gap. */
export type DashSeries = { readonly at: readonly number[]; readonly values: readonly number[]; readonly cadenceMs?: readonly number[] };
export const EMPTY_SERIES: DashSeries = { at: [], values: [] };

const finite = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** Append one observation; drops duplicates/out-of-order times and anything older than retention. */
export function appendSample(series: DashSeries, at: number, value: number | null | undefined,
  retentionMs = DASH_RETENTION_MS, cap = DASH_SERIES_CAP): DashSeries {
  if (!finite(at)) return series;
  const count = series.at.length;
  if (count && at <= series.at[count - 1]) return series;
  const cutoff = at - retentionMs;
  let start = firstIndexAtOrAfter(series.at, cutoff);
  start = Math.max(start, count + 1 - cap);
  return {
    at: [...series.at.slice(start), at],
    values: [...series.values.slice(start), finite(value) ? value : Number.NaN],
  };
}

function firstIndexAtOrAfter(at: readonly number[], time: number): number {
  let low = 0, high = at.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (at[middle] < time) low = middle + 1; else high = middle;
  }
  return low;
}

/** Inclusive time window as a half-open index range over ordered timestamps. */
export function dashWindowBounds(at:readonly number[],now:number,windowMs:number):readonly [number,number] {
  const start=firstIndexAtOrAfter(at,now-windowMs);
  let end=at.length;
  // Wall-clock rollback or a concurrent source must never paint a point
  // outside the selected time window.
  if (end && at[end-1]>now) {
    let lo=start,hi=end;
    while(lo<hi){const mid=(lo+hi)>>>1;if(at[mid]<=now)lo=mid+1;else hi=mid;}
    end=lo;
  }
  return [start,end];
}

/** The part of a series inside [now - windowMs, now]. */
export function windowOf(series: DashSeries, now: number, windowMs: number): DashSeries {
  const [start,end]=dashWindowBounds(series.at,now,windowMs);
  return start===0&&end===series.at.length ? series : { at:series.at.slice(start,end),values:series.values.slice(start,end),
    ...(series.cadenceMs ? {cadenceMs:series.cadenceMs.slice(start,end)} : {}) };
}

export function medianInterval(at: readonly number[]): number {
  const gaps: number[] = [];
  for (let i = 1; i < at.length; i++) if (at[i] > at[i - 1]) gaps.push(at[i] - at[i - 1]);
  if (!gaps.length) return Number.NaN;
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

/** A line breaks when consecutive samples are further apart than this. */
export function seriesGapMs(series: Pick<DashSeries, "at">, floorMs = 4000): number {
  const median = medianInterval(series.at);
  return Math.max(floorMs, finite(median) ? median * 3 : floorMs);
}

/** Expected intervals are native acquisition metadata, not fabricated samples.
 * Permit measured adjacent points at a deliberately reduced cadence, while
 * preserving outages and explicitly unavailable readings as discontinuities. */
export function seriesGapAt(series:DashSeries, index:number, fallback:number):number {
  if (!series.cadenceMs) return fallback;
  const a=series.cadenceMs[Math.max(0,index-1)]??0,b=series.cadenceMs[index]??0;
  const expected=Math.max(Number.isFinite(a)?a:0,Number.isFinite(b)?b:0);
  return expected>0 ? Math.max(4000,expected*3) : fallback;
}

/**
 * Mean per equal-time bucket, so a 15-minute window fits a 90-point sparkline.
 * A bucket with samples but no finite value is NaN; a bucket with no samples
 * (a sampling gap) emits NaN too, so the trace breaks instead of bridging.
 */
export function bucketSeries(series: DashSeries, maxPoints: number): DashSeries {
  const count = series.at.length;
  if (count <= maxPoints || maxPoints < 2) return series;
  const first = series.at[0], span = series.at[count - 1] - first;
  if (!(span > 0)) return series;
  const width = span / maxPoints;
  const sums = new Float64Array(maxPoints), counts = new Uint32Array(maxPoints), seen = new Uint8Array(maxPoints);
  for (let i = 0; i < count; i++) {
    const bucket = Math.min(maxPoints - 1, Math.floor((series.at[i] - first) / width));
    seen[bucket] = 1;
    const value = series.values[i];
    if (Number.isFinite(value)) { sums[bucket] += value; counts[bucket]++; }
  }
  const at: number[] = [], values: number[] = [];
  for (let bucket = 0; bucket < maxPoints; bucket++) {
    at.push(first + width * (bucket + 1));
    values.push(seen[bucket] && counts[bucket] ? sums[bucket] / counts[bucket] : Number.NaN);
  }
  return { at, values };
}

/**
 * Live sparklines need persistent bucket identities. Anchoring to the first
 * visible sample moves EVERY bucket on pruning and rewrites old observations.
 * Anchor to epoch time instead; change resolution only at a warm-up tier
 * boundary, or when the selected time window changes.
 */
export function dashSparkSeries(series: DashSeries, maxPoints: number, windowMs: number): DashSeries {
  const count = series.at.length;
  if (count <= maxPoints || maxPoints < 2) return series;
  const span = series.at[count - 1] - series.at[0];
  if (!(span > 0) || !(windowMs > 0)) return bucketSeries(series, maxPoints);
  const required = span / (maxPoints - 1);
  const fullWidth = Math.max(1, Math.ceil(windowMs / (maxPoints - 1)));
  const tier = Math.max(1, 1000 * 2 ** Math.ceil(Math.log2(required / 1000)));
  const width = Math.min(fullWidth, Math.ceil(tier));
  const lastBucket = Math.floor(series.at[count - 1] / width);
  const firstBucket = Math.max(Math.floor(series.at[0] / width), lastBucket - maxPoints + 1);
  const length = lastBucket - firstBucket + 1;
  const sums = new Float64Array(length), counts = new Uint32Array(length);
  const seen = new Uint8Array(length), cadence = new Float64Array(length);
  for (let i = 0; i < count; i++) {
    const bucket = Math.floor(series.at[i] / width) - firstBucket;
    const value = series.values[i];
    if (bucket >= 0 && bucket < length) {
      seen[bucket]=1;
      cadence[bucket]=Math.max(cadence[bucket],series.cadenceMs?.[i]??0);
      if (Number.isFinite(value)) { sums[bucket] += value; counts[bucket]++; }
    }
  }
  const at:number[]=[],values:number[]=[],cadenceMs:number[]=[];
  for (let i = 0; i < length; i++) {
    // An empty bucket isn't a measured outage in a variable-rate native
    // stream. Keep the actual surrounding observations; their timestamp and
    // declared cadence determine whether the line may connect.
    if (series.cadenceMs && !seen[i]) continue;
    at.push((firstBucket + i) * width);
    values.push(counts[i] ? sums[i] / counts[i] : Number.NaN);
    cadenceMs.push(Math.max(width,cadence[i]));
  }
  return { at, values, ...(series.cadenceMs ? {cadenceMs} : {}) };
}

export type SeriesStats = { latest: number; min: number; max: number; mean: number; count: number };
export function seriesStats(series: DashSeries): SeriesStats {
  let min = Infinity, max = -Infinity, sum = 0, count = 0, latest = Number.NaN;
  for (let i = 0; i < series.values.length; i++) {
    const value = series.values[i];
    if (!Number.isFinite(value)) continue;
    min = Math.min(min, value); max = Math.max(max, value); sum += value; count++; latest = value;
  }
  return count ? { latest, min, max, mean: sum / count, count }
    : { latest: Number.NaN, min: Number.NaN, max: Number.NaN, mean: Number.NaN, count: 0 };
}

/* ---------------- Top consumers ---------------- */

export type DashMetric = "cpu" | "memory" | "io";
export type Consumer = {
  /** Process identity key for a single process, "app:<name>" for a group. */
  key: string;
  name: string;
  executable: string | null;
  /** Processes in the group (1 for a single process). */
  count: number;
  value: number;
  /** Exact identity of the single process, or of the group's largest member. */
  rowKey: string;
  pid: number;
  /** Exact members of a grouped consumer, captured from the ranked sample. */
  memberKeys?: readonly string[];
};

/** NaN when the metric is not a measurement for this row. */
export function metricValue(row: ProcessRow, metric: DashMetric): number {
  if (metric === "cpu") return row.cpuReady === false || !finite(row.cpu) || row.cpu < 0 ? Number.NaN : row.cpu;
  if (metric === "memory") return finite(row.memory) && row.memory >= 0 ? row.memory : Number.NaN;
  const read = row.readBytesPerSec, write = row.writtenBytesPerSec;
  return finite(read) && finite(write) && read >= 0 && write >= 0 ? read + write : Number.NaN;
}

/**
 * Top N by metric without sorting every row (O(n·limit)). PID 0 (System Idle
 * Process) is never a consumer. Zero values are omitted: an idle list is empty,
 * not a list of zeros.
 */
export function topConsumers(rows: readonly ProcessRow[], metric: DashMetric, limit: number,
  groupByApp: boolean, keyOf: (row: ProcessRow) => string): Consumer[] {
  if (limit < 1) return [];
  const candidates: Consumer[] = [];
  if (groupByApp) {
    const groups = new Map<string, Consumer & { lead: number; memberKeys: string[] }>();
    for (const row of rows) {
      if (row.pid === 0) continue;
      const value = metricValue(row, metric);
      if (!Number.isFinite(value)) continue;
      const id = row.name.toLocaleLowerCase();
      const group = groups.get(id);
      if (!group) {
        groups.set(id, { key: "app:" + id, name: row.name, executable: row.executable, count: 1,
          value, rowKey: keyOf(row), pid: row.pid, lead: value, memberKeys: [keyOf(row)] });
      } else {
        group.count++; group.value += value; group.memberKeys.push(keyOf(row));
        if (value > group.lead) { group.lead = value; group.rowKey = keyOf(row); group.pid = row.pid; group.executable = row.executable ?? group.executable; }
      }
    }
    for (const group of groups.values()) if (group.value > 0) candidates.push(group);
    return pickTop(candidates, limit, candidate => candidate);
  }
  const picked: { row: ProcessRow; value: number }[] = [];
  for (const row of rows) {
    if (row.pid === 0) continue;
    const value = metricValue(row, metric);
    if (!(value > 0)) continue;
    if (picked.length === limit && value <= picked[picked.length - 1].value) continue;
    insertTop(picked, { row, value }, limit);
  }
  return picked.map(({ row, value }) => ({ key: keyOf(row), name: row.name, executable: row.executable,
    count: 1, value, rowKey: keyOf(row), pid: row.pid }));
}

function insertTop<T extends { value: number }>(list: T[], item: T, limit: number): void {
  if (list.length === limit && item.value <= list[list.length - 1].value) return;
  let index = list.length;
  while (index > 0 && list[index - 1].value < item.value) index--;
  list.splice(index, 0, item);
  if (list.length > limit) list.pop();
}
function pickTop<T extends { value: number }, R>(items: readonly T[], limit: number, map: (item: T) => R): R[] {
  const list: T[] = [];
  for (const item of items) insertTop(list, item, limit);
  return list.map(map);
}

/** Grouped mode shares normalization and identities in one enumeration.
 * Process mode retains specialized metric passes: benchmarks did not show
 * a consistent benefit from fusing them. */
export function dashConsumers(rows:readonly ProcessRow[],limit:number,groupByApp:boolean,keyOf:(row:ProcessRow)=>string): {consumers:Consumer[][];ioTotal:number} {
  const metrics=["cpu","memory","io"] as const;
  if(!groupByApp) {
    const consumers=metrics.map(metric=>topConsumers(rows,metric,limit,false,keyOf));
    let ioTotal=0;
    for(const row of rows) {const io=metricValue(row,"io");if(Number.isFinite(io))ioTotal+=io;}
    return {consumers,ioTotal};
  }
  type Group=Consumer & {lead:number;memberKeys:string[]};
  const groups:Map<string,Group>[] = [new Map(),new Map(),new Map()];
  let ioTotal=0;
  for(const row of rows) {
    const io=metricValue(row,"io");
    if(Number.isFinite(io)) ioTotal+=io;
    if(row.pid===0 || limit<1) continue;
    let id:string|undefined,key:string|undefined;
    for(let m=0;m<metrics.length;m++) {
      const value=m===2?io:metricValue(row,metrics[m]);
      if(!Number.isFinite(value)) continue;
      id??=row.name.toLocaleLowerCase(); key??=keyOf(row);
      const map=groups[m], group=map.get(id);
      if(!group) map.set(id,{key:"app:"+id,name:row.name,executable:row.executable,count:1,value,rowKey:key,pid:row.pid,lead:value,memberKeys:[key]});
      else {
        group.count++; group.value+=value; group.memberKeys.push(key);
        if(value>group.lead) {group.lead=value;group.rowKey=key;group.pid=row.pid;group.executable=row.executable??group.executable;}
      }
    }
  }
  const consumers=groups.map(map=>{
    const list:Group[]=[];
    for(const group of map.values()) if(group.value>0) insertTop(list,group,limit);
    return list;
  });
  return {consumers,ioTotal};
}

/* ---------------- Activity ---------------- */

export type ActivityTone = "neutral" | "ok" | "warn" | "danger";
export type ActivityKind = "started" | "exited" | "alert" | "recovered" | "summary";
export type ActivityEvent = {
  id: number; at: number; kind: ActivityKind; tone: ActivityTone;
  title: string; detail?: string;
  /** Exact identity to reveal (single started process). */
  rowKey?: string;
  name?: string;
  count: number;
};
export type ActivityDraft = Omit<ActivityEvent, "id">;
export type ProcessIndex = ReadonlyMap<string, { name: string; pid: number }>;

export function indexProcesses(rows: readonly ProcessRow[], keyOf: (row: ProcessRow) => string): Map<string, { name: string; pid: number }> {
  const index = new Map<string, { name: string; pid: number }>();
  for (const row of rows) if (row.pid !== 0) index.set(keyOf(row), { name: row.name, pid: row.pid });
  return index;
}

/** Above this many changes in one frame (sampler restart, resume) only a summary is logged. */
export const ACTIVITY_FLOOD_LIMIT = 120;

/**
 * Process starts/exits between two consecutive snapshots, folded by name so a
 * burst of svchost.exe reads as one line. The first frame is a baseline only.
 */
export function diffProcesses(previous: ProcessIndex | null, next: ProcessIndex, at: number): ActivityDraft[] {
  if (!previous) return [];
  const started = new Map<string, { keys: string[]; pids: number[]; name: string }>();
  const exited = new Map<string, { pids: number[]; name: string }>();
  let changes = 0;
  for (const [key, info] of next) {
    if (previous.has(key)) continue;
    changes++;
    const id = info.name.toLocaleLowerCase();
    const group = started.get(id) ?? { keys: [], pids: [], name: info.name };
    group.keys.push(key); group.pids.push(info.pid); started.set(id, group);
  }
  for (const [key, info] of previous) {
    if (next.has(key)) continue;
    changes++;
    const id = info.name.toLocaleLowerCase();
    const group = exited.get(id) ?? { pids: [], name: info.name };
    group.pids.push(info.pid); exited.set(id, group);
  }
  if (!changes) return [];
  if (changes > ACTIVITY_FLOOD_LIMIT) {
    return [{ at, kind: "summary", tone: "neutral", count: changes,
      title: changes.toLocaleString() + " process changes",
      detail: started.size + " names started · " + exited.size + " names exited" }];
  }
  const pidList = (pids: readonly number[]) => (pids.length === 1 ? "PID " : "PIDs ")
    + pids.slice(0, 3).join(", ") + (pids.length > 3 ? " +" + (pids.length - 3) : "");
  const events: ActivityDraft[] = [];
  for (const group of [...started.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    events.push({ at, kind: "started", tone: "neutral", count: group.pids.length, name: group.name,
      title: group.name + (group.pids.length > 1 ? " ×" + group.pids.length : "") + " started",
      detail: pidList(group.pids), rowKey: group.keys[0] });
  }
  for (const group of [...exited.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    events.push({ at, kind: "exited", tone: "neutral", count: group.pids.length, name: group.name,
      title: group.name + (group.pids.length > 1 ? " ×" + group.pids.length : "") + " exited",
      detail: pidList(group.pids) });
  }
  return events;
}

/* ---------------- Threshold alerts (hysteresis + sustain) ---------------- */

export type AlertRule = {
  id: string;
  /** Enter when value >= enter for sustainMs; leave when value < exit. */
  enter: number; exit: number; sustainMs: number;
  tone: "warn" | "danger";
  title: string; recoveredTitle: string;
  describe: (value: number) => string;
};
export type AlertTrack = { active: boolean; pendingSince: number | null };
export type AlertStates = Readonly<Record<string, AlertTrack>>;

/** Returns the next track and, on a transition, the activity line to log. */
export function evaluateAlert(track: AlertTrack | undefined, rule: AlertRule, at: number,
  value: number): { track: AlertTrack; event?: ActivityDraft } {
  const current = track ?? { active: false, pendingSince: null };
  if (!Number.isFinite(value)) return { track: current.active || current.pendingSince===null ? current : { active: false, pendingSince: null } };
  if (current.active) {
    if (value < rule.exit) {
      return { track: { active: false, pendingSince: null },
        event: { at, kind: "recovered", tone: "ok", count: 1, title: rule.recoveredTitle, detail: rule.describe(value) } };
    }
    return { track: current };
  }
  if (value < rule.enter) return { track: current.pendingSince===null ? current : { active: false, pendingSince: null } };
  const since = current.pendingSince ?? at;
  if (at - since >= rule.sustainMs) {
    return { track: { active: true, pendingSince: since },
      event: { at, kind: "alert", tone: rule.tone, count: 1, title: rule.title, detail: rule.describe(value) } };
  }
  return { track: current.pendingSince===since ? current : { active: false, pendingSince: since } };
}

/* ---------------- Thermals ---------------- */

export type ThermalSlot = "cpu" | "gpu" | "drive" | "board";
export const THERMAL_SLOTS: readonly ThermalSlot[] = ["cpu", "gpu", "drive", "board"];
export type ThermalCandidate = { id: string; parent: string; name: string; kind: string; unit: string; value: number | null };
export type ThermalReading = { slot: ThermalSlot; value: number; label: string; source: string };

export function thermalSlot(parent: string): ThermalSlot {
  const path = parent.toLowerCase();
  if (path.startsWith("nvml:") || /(?:nvidiagpu|atigpu|intelgpu|gpu)/.test(path)) return "gpu";
  if (/(?:amdcpu|intelcpu|cpu)/.test(path)) return "cpu";
  if (/(?:hdd|storage|nvme|ssd)/.test(path)) return "drive";
  return "board";
}

const CPU_PACKAGE = /package|tctl|tdie|cpu die|cpu$/i;
const GPU_CORE = /gpu core|gpu temperature|^core$|hot ?spot/i;

/**
 * One representative °C reading per slot: the CPU package (else the hottest
 * core), the GPU core (else the hottest GPU sensor), the hottest drive. The
 * board slot is only filled when no CPU reading exists, and is labelled as the
 * board; it is never presented as a CPU temperature.
 */
export function thermalReadings(candidates: readonly ThermalCandidate[]): ThermalReading[] {
  const bySlot = new Map<ThermalSlot, ThermalCandidate[]>();
  for (const sensor of candidates) {
    if (sensor.kind !== "Temperature" || !finite(sensor.value)) continue;
    if (sensor.unit && !/^°?C$/i.test(sensor.unit.trim())) continue;
    if (sensor.value <= -40 || sensor.value >= 150) continue;
    const slot = thermalSlot(sensor.parent);
    const list = bySlot.get(slot) ?? [];
    list.push(sensor); bySlot.set(slot, list);
  }
  const hottest = (list: readonly ThermalCandidate[]) => list.reduce((a, b) => (b.value! > a.value! ? b : a));
  const readings: ThermalReading[] = [];
  const cpu = bySlot.get("cpu");
  if (cpu?.length) {
    const named = cpu.filter(sensor => CPU_PACKAGE.test(sensor.name));
    const pick = named.length ? hottest(named) : hottest(cpu);
    readings.push({ slot: "cpu", value: pick.value!, label: "CPU", source: named.length ? pick.name : "Hottest core · " + pick.name });
  }
  const gpu = bySlot.get("gpu");
  if (gpu?.length) {
    const named = gpu.filter(sensor => GPU_CORE.test(sensor.name));
    const pick = named.length ? hottest(named) : hottest(gpu);
    readings.push({ slot: "gpu", value: pick.value!, label: "GPU", source: pick.name });
  }
  const drive = bySlot.get("drive");
  if (drive?.length) {
    const pick = hottest(drive);
    readings.push({ slot: "drive", value: pick.value!, label: drive.length > 1 ? "Hottest drive" : "Drive", source: pick.name });
  }
  const board = bySlot.get("board");
  if (!cpu?.length && board?.length) {
    const pick = hottest(board);
    readings.push({ slot: "board", value: pick.value!, label: "Board", source: pick.name });
  }
  return readings;
}

/* ---------------- Small helpers ---------------- */

export function formatUptime(seconds: number | null | undefined): string {
  if (!finite(seconds) || seconds < 0) return "—";
  const minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
  if (days) return days + "d " + (hours % 24) + "h";
  if (hours) return hours + "h " + (minutes % 60) + "m";
  return Math.max(minutes, 0) + "m";
}

export function windowLabel(seconds: DashWindow): string {
  return seconds < 60 ? seconds + "s" : seconds / 60 + "m";
}

/** Equal-width "nice" axis: three gridlines over [min, max] rounded to a step. */
export function niceDomain(min: number, max: number, minSpan: number, step: number): [number, number] {
  if (!finite(min) || !finite(max)) return [0, minSpan];
  let low = Math.floor(min / step) * step, high = Math.ceil(max / step) * step;
  if (high - low < minSpan) {
    const middle = (low + high) / 2;
    low = Math.floor((middle - minSpan / 2) / step) * step;
    high = low + Math.ceil(minSpan / step) * step;
  }
  return [low, high];
}

/* ---------------- Device aggregates ---------------- */

export type AdapterLike = {
  name: string; receiveBytesPerSec: number | null; transmitBytesPerSec: number | null;
  totalReceiveBytes: number; totalTransmitBytes: number;
};
/** Combined rate only when both directions were measured; otherwise NaN. */
export function adapterRate(adapter: AdapterLike): number {
  const rx = adapter.receiveBytesPerSec, tx = adapter.transmitBytesPerSec;
  return finite(rx) && finite(tx) ? rx + tx : Number.NaN;
}
/**
 * The adapter that has carried the most traffic since boot. Summing adapters
 * double counts virtual switches (vEthernet over Wi-Fi), so the Dash follows
 * one stable, real adapter and names it.
 */
export function primaryAdapter<T extends AdapterLike>(adapters: readonly T[]): T | null {
  let best: T | null = null, bestTotal = -1;
  for (const adapter of adapters) {
    if (adapter.receiveBytesPerSec === null && adapter.transmitBytesPerSec === null) continue;
    const total = (finite(adapter.totalReceiveBytes) ? adapter.totalReceiveBytes : 0)
      + (finite(adapter.totalTransmitBytes) ? adapter.totalTransmitBytes : 0);
    if (total > bestTotal || (total === bestTotal && best && adapter.name < best.name)) { best = adapter; bestTotal = total; }
  }
  return best;
}

export type DiskLike = { instance: string; activePercent: number | null; readBytesPerSec: number | null; writeBytesPerSec: number | null };
/** Highest measured active time (Task Manager's per-disk metric); null when none is measured. */
export function busiestDisk<T extends DiskLike>(disks: readonly T[]): T | null {
  let best: T | null = null;
  for (const disk of disks) {
    const active = disk.activePercent;
    if (!finite(active) || active < 0 || active > 100) continue;
    if (!best || active > best.activePercent!) best = disk;
  }
  return best;
}
/** Sum of measured read and write rates across disks; null when neither direction is measured anywhere. */
export function diskThroughput(disks: readonly DiskLike[]): { read: number | null; write: number | null } {
  let read: number | null = null, write: number | null = null;
  for (const disk of disks) {
    if (finite(disk.readBytesPerSec)) read = (read ?? 0) + disk.readBytesPerSec;
    if (finite(disk.writeBytesPerSec)) write = (write ?? 0) + disk.writeBytesPerSec;
  }
  return { read, write };
}
