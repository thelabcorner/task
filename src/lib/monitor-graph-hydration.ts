/**
 * Replay only genuinely observed Rust metric generations into the Performance
 * chart buffer. Never fake a zero, duplicate a generation, or restart the
 * timeline when the user first opens a view.
 *
 * CPU time and Windows PDH % Processor Utility are distinct measured sources:
 * Utility is sampled on its own ~1 s cadence and may be unavailable for a
 * frame. Unmeasured Utility is NaN (a chart gap), never 0 percent.
 */
export type CpuUtilityObservation = { observedAt: number; observedMonoMs: number; intervalMs: number };
export type MetricFrame = {
  sequence: number;
  capturedAt: number;
  recordingSession?: string;
  cpu: number;
  systemCpuReady?: boolean | null;
  systemCpuSource?: string | null;
  usedMemory: number;
  totalMemory: number;
  readBytesPerSec: number;
  writtenBytesPerSec: number;
  logicalCpuUsage?: readonly number[];
  /** Independent Windows PDH `% Processor Utility` near this sample. */
  cpuUtilityPercent?: number | null;
  cpuUtilityObservation?: CpuUtilityObservation | null;
  /** Process-local monotonic capture time; absent/0 for legacy frames. */
  capturedMonoMs?: number;
  /** True only when native intentionally used the minimized cadence. */
  reducedCadence?: boolean;
};
export type MonitorGraphHistory = {
  /** Optional for older persisted recorder and preview histories. */
  sequences?: number[];
  /** Pcodec epoch aligned with metric frames; null when no recorder is available. */
  recordingSessions?: (string | null)[];
  capturedAt: number[];
  cpu: number[];
  systemCpuSources?: (string|null)[];
  systemCpuReadiness?: (boolean|null)[];
  memory: number[];
  readBytesPerSec: number[];
  writtenBytesPerSec: number[];
  logicalCpu: number[][];
  /** Measured PDH % Processor Utility per exact sequence; NaN = unmeasured. */
  cpuUtility?: number[];
  /** Source observation identity aligned with the process frames, not inferred from them. */
  cpuUtilityObservations?: (CpuUtilityObservation | null)[];
  /** Process-local monotonic capture clock aligned by sequence; 0 = unknown. */
  capturedMonoMs?: number[];
  /** Intentional native reduced-cadence flag aligned by sequence. */
  reducedCadence?: boolean[];
};
export const EMPTY_MONITOR_GRAPH_HISTORY: MonitorGraphHistory = {
  sequences: [], recordingSessions: [], capturedAt: [], cpu: [], memory: [],
  systemCpuSources: [], systemCpuReadiness: [],
  readBytesPerSec: [], writtenBytesPerSec: [], logicalCpu: [],
  cpuUtility: [], cpuUtilityObservations: [], capturedMonoMs: [], reducedCadence: [],
};
export const MONITOR_GRAPH_CAPACITY = 90;
/** One validated metric observation (exported for recorder-range merging). */
export type Point = {
  sequence: number;
  recordingSession: string | null;
  capturedAt: number;
  cpu: number;
  systemCpuSource: string|null;
  systemCpuReady: boolean|null;
  memory: number;
  readBytesPerSec: number;
  writtenBytesPerSec: number;
  logicalCpuUsage: readonly number[];
  cpuUtility: number;
  cpuUtilityObservation: CpuUtilityObservation | null;
  capturedMonoMs: number;
  reducedCadence: boolean;
};
const observed = (x: number | undefined) =>
  typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : Number.NaN;
/** PDH Utility can exceed 100 on boost; values outside 0..1000 are invalid. */
const observedUtility = (x: number | null | undefined) =>
  typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1000
    ? x : Number.NaN;
const monotonic = (x: number | undefined) =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : 0;
const utilityObservation = (x: CpuUtilityObservation | null | undefined): CpuUtilityObservation | null =>
  x && [x.observedAt, x.observedMonoMs, x.intervalMs].every(v=>Number.isSafeInteger(v) && v>0)
    ? x : null;
export function toPoint(f: MetricFrame): Point | null {
  if (!Number.isSafeInteger(f.sequence) || f.sequence < 1 ||
    !Number.isSafeInteger(f.capturedAt) || f.capturedAt < 1 ||
    !Number.isFinite(f.cpu) || f.cpu < 0 ||
    !Number.isFinite(f.usedMemory) || f.usedMemory < 0 ||
    !Number.isFinite(f.totalMemory) || f.totalMemory <= 0 ||
    f.usedMemory > f.totalMemory ||
    !Number.isFinite(f.readBytesPerSec) || f.readBytesPerSec < 0 ||
    !Number.isFinite(f.writtenBytesPerSec) || f.writtenBytesPerSec < 0) return null;
  return {
    sequence: f.sequence,
    recordingSession: typeof f.recordingSession === "string" && f.recordingSession.length
      ? f.recordingSession : null,
    capturedAt: f.capturedAt, cpu: f.systemCpuReady===false ? Number.NaN : f.cpu,
    systemCpuSource: typeof f.systemCpuSource==="string" ? f.systemCpuSource : null,
    systemCpuReady: typeof f.systemCpuReady==="boolean" ? f.systemCpuReady : null,
    memory: f.usedMemory / f.totalMemory * 100,
    readBytesPerSec: f.readBytesPerSec,
    writtenBytesPerSec: f.writtenBytesPerSec,
    logicalCpuUsage: f.systemCpuReady===false ? [] : (f.logicalCpuUsage ?? []).slice(0, 256).map(observed),
    cpuUtility: observedUtility(f.cpuUtilityPercent),
    cpuUtilityObservation: Number.isFinite(observedUtility(f.cpuUtilityPercent)) ? utilityObservation(f.cpuUtilityObservation) : null,
    capturedMonoMs: monotonic(f.capturedMonoMs),
    reducedCadence: f.reducedCadence === true,
  };
}
/** The common case is one NEW 900ms native generation. Avoid reconstructing
 * the entire 90-frame x 256-core history into Point objects and a Map on
 * every tick. Copy only the bounded column arrays, preserving source clocks,
 * genuine NaN gaps and the exact fall-back merge semantics for replay,
 * duplicates and out-of-order deliveries.
 *
 * The function declines malformed/incomplete history and lets the existing
 * full merger handle it. No hidden timers, persistent caches, or extra IPC.
 */
function appendMonotonic(
  previous: MonitorGraphHistory,
  frames: readonly MetricFrame[],
  capacity: number,
): MonitorGraphHistory | null {
  if (frames.length !== 1) return null;
  const sequence = previous.sequences ?? [];
  const length = sequence.length;
  if (!length || length > capacity) return null;
  const last = sequence[length-1];
  const point = toPoint(frames[0]);
  if (!point || !Number.isSafeInteger(last) || point.sequence <= last) return null;
  // The normal producer guarantees ordered generations. If an external
  // caller supplies malformed history, retain the full merger's repair law.
  for(let i=1;i<length;i++)
    if (!Number.isSafeInteger(sequence[i-1]) ||
        sequence[i] <= sequence[i-1]) return null;
  if (previous.capturedAt.length !== length ||
      previous.cpu.length !== length || previous.memory.length !== length ||
      (previous.systemCpuSources && previous.systemCpuSources.length !== length) ||
      (previous.systemCpuReadiness && previous.systemCpuReadiness.length !== length) ||
      previous.readBytesPerSec.length !== length ||
      previous.writtenBytesPerSec.length !== length ||
      previous.logicalCpu.some(core=>core.length !== length) ||
      (previous.cpuUtility && previous.cpuUtility.length !== length) ||
      (previous.cpuUtilityObservations && previous.cpuUtilityObservations.length !== length) ||
      (previous.recordingSessions && previous.recordingSessions.length !== length) ||
      (previous.capturedMonoMs && previous.capturedMonoMs.length !== length) ||
      (previous.reducedCadence && previous.reducedCadence.length !== length))
    return null;

  const first = Math.max(0,length-(capacity-1));
  const append = <T>(series: readonly T[], value:T) => [
    ...series.slice(first),value,
  ];
  const coreCount=Math.min(256,Math.max(
    previous.logicalCpu.length,point.logicalCpuUsage.length));
  const logicalCpu = Array.from({length:coreCount},(_,index)=>{
    const old=previous.logicalCpu[index];
    const current=observed(point.logicalCpuUsage[index]);
    if (old) return append(old,current);
    return [...Array<number>(length-first).fill(Number.NaN),current];
  });
  return {
    sequences: append(sequence,point.sequence),
    recordingSessions: append(previous.recordingSessions??Array<string|null>(length).fill(null),
      point.recordingSession),
    capturedAt: append(previous.capturedAt,point.capturedAt),
    cpu: append(previous.cpu,point.cpu),
    systemCpuSources: append(previous.systemCpuSources??Array<string|null>(length).fill(null),point.systemCpuSource),
    systemCpuReadiness: append(previous.systemCpuReadiness??Array<boolean|null>(length).fill(null),point.systemCpuReady),
    memory: append(previous.memory,point.memory),
    readBytesPerSec: append(previous.readBytesPerSec,point.readBytesPerSec),
    writtenBytesPerSec: append(previous.writtenBytesPerSec,point.writtenBytesPerSec),
    logicalCpu,
    cpuUtility: append(previous.cpuUtility??Array(length).fill(Number.NaN),point.cpuUtility),
    cpuUtilityObservations: append(previous.cpuUtilityObservations??Array<CpuUtilityObservation|null>(length).fill(null),point.cpuUtilityObservation),
    capturedMonoMs: append(previous.capturedMonoMs??Array(length).fill(0),point.capturedMonoMs),
    reducedCadence: append(previous.reducedCadence??Array(length).fill(false),point.reducedCadence),
  };
}
/** Merge delayed native replay with concurrent live samples in exact sequence order. */
export function mergeMonitorGraphHistory(
  previous: MonitorGraphHistory,
  frames: readonly MetricFrame[],
  capacity = MONITOR_GRAPH_CAPACITY,
): MonitorGraphHistory {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 360)
    throw new Error("Invalid monitor history capacity");
  const appended=appendMonotonic(previous,frames,capacity);
  if (appended) return appended;
  const items = new Map<number, Point>();
  const existingSequences = previous.sequences ?? [];
  for (let i = 0; i < existingSequences.length; i++) {
    const sequence = existingSequences[i];
    if (!Number.isSafeInteger(sequence) || sequence <= 0) continue;
    items.set(sequence, {
      sequence, recordingSession: previous.recordingSessions?.[i] ?? null,
      capturedAt: previous.capturedAt[i],
      cpu: previous.cpu[i], memory: previous.memory[i],
      systemCpuSource: previous.systemCpuSources?.[i]??null,
      systemCpuReady: previous.systemCpuReadiness?.[i]??null,
      readBytesPerSec: previous.readBytesPerSec[i],
      writtenBytesPerSec: previous.writtenBytesPerSec[i],
      logicalCpuUsage: previous.logicalCpu.map(series => series[i] ?? Number.NaN),
      cpuUtility: observedUtility(previous.cpuUtility?.[i]),
      cpuUtilityObservation: Number.isFinite(observedUtility(previous.cpuUtility?.[i]))
        ? utilityObservation(previous.cpuUtilityObservations?.[i]) : null,
      capturedMonoMs: monotonic(previous.capturedMonoMs?.[i]),
      reducedCadence: previous.reducedCadence?.[i] === true,
    });
  }
  for (const frame of frames) {
    const point = toPoint(frame);
    if (!point) continue;
    const old = items.get(point.sequence);
    if (!old) {
      items.set(point.sequence, point);
      continue;
    }
    // Live frames can have per-core data that older native recorder versions
    // did not store. Never overwrite those measured per-core values with gaps
    // -- but do NOT skip the whole merge: the replay may still carry measured
    // Utility, reduced-cadence provenance and the monotonic capture clock.
    const logicalCpuUsage =
      old.logicalCpuUsage.some(Number.isFinite) &&
      !point.logicalCpuUsage.some(Number.isFinite)
        ? old.logicalCpuUsage
        : point.logicalCpuUsage;
    // The same sequence can arrive once as a replay and once as a live frame.
    // Keep a measured Utility reading if only one side has it, and never
    // downgrade a genuine reduced-cadence sample to "normal".
    const preferUtility = Number.isFinite(point.cpuUtility) &&
      (point.cpuUtilityObservation !== null || old.cpuUtilityObservation === null);
    const preserveQualifiedCpu = old.systemCpuReady !== null && point.systemCpuReady === null;
    items.set(point.sequence, {
      ...point,
      cpu: preserveQualifiedCpu ? old.cpu : point.cpu,
      systemCpuReady: preserveQualifiedCpu ? old.systemCpuReady : point.systemCpuReady,
      systemCpuSource: preserveQualifiedCpu ? old.systemCpuSource : point.systemCpuSource??old.systemCpuSource,
      recordingSession: point.recordingSession ?? old.recordingSession,
      logicalCpuUsage: (preserveQualifiedCpu ? old.systemCpuReady : point.systemCpuReady)===false ? [] : logicalCpuUsage,
      cpuUtility: preferUtility ? point.cpuUtility : old.cpuUtility,
      cpuUtilityObservation: preferUtility ? point.cpuUtilityObservation : old.cpuUtilityObservation,
      capturedMonoMs: point.capturedMonoMs > 0 ? point.capturedMonoMs : old.capturedMonoMs,
      reducedCadence: point.reducedCadence || old.reducedCadence,
    });
  }
  const points = [...items.values()].sort((a, b) => a.sequence - b.sequence).slice(-capacity);
  const coreCount = Math.min(256, points.reduce((n, p) =>
    Math.max(n, p.logicalCpuUsage.length), 0));
  return {
    sequences: points.map(p => p.sequence),
    recordingSessions: points.map(p => p.recordingSession),
    capturedAt: points.map(p => p.capturedAt),
    cpu: points.map(p => p.cpu),
    systemCpuSources: points.map(p => p.systemCpuSource),
    systemCpuReadiness: points.map(p => p.systemCpuReady),
    memory: points.map(p => p.memory),
    readBytesPerSec: points.map(p => p.readBytesPerSec),
    writtenBytesPerSec: points.map(p => p.writtenBytesPerSec),
    logicalCpu: Array.from({length: coreCount}, (_, index) =>
      points.map(p => observed(p.logicalCpuUsage[index]))),
    cpuUtility: points.map(p => p.cpuUtility),
    cpuUtilityObservations: points.map(p => p.cpuUtilityObservation),
    capturedMonoMs: points.map(p => p.capturedMonoMs),
    reducedCadence: points.map(p => p.reducedCadence),
  };
}
