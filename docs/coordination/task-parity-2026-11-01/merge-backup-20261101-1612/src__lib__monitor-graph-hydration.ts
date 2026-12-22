/**
 * Replay only genuinely observed Rust metric generations into the Performance
 * chart buffer. Never fake a zero, duplicate a generation, or restart the
 * timeline when the user first opens a view.
 *
 * CPU time and Windows PDH % Processor Utility are distinct measured sources:
 * Utility is sampled on its own ~1 s cadence and may be unavailable for a
 * frame. Unmeasured Utility is NaN (a chart gap), never 0 percent.
 */
export type MetricFrame = {
  sequence: number;
  capturedAt: number;
  cpu: number;
  usedMemory: number;
  totalMemory: number;
  readBytesPerSec: number;
  writtenBytesPerSec: number;
  logicalCpuUsage?: readonly number[];
  /** Independent Windows PDH `% Processor Utility` near this sample. */
  cpuUtilityPercent?: number | null;
  /** Process-local monotonic capture time; absent/0 for legacy frames. */
  capturedMonoMs?: number;
  /** True only when native intentionally used the minimized cadence. */
  reducedCadence?: boolean;
};
export type MonitorGraphHistory = {
  /** Optional for older persisted recorder and preview histories. */
  sequences?: number[];
  capturedAt: number[];
  cpu: number[];
  memory: number[];
  readBytesPerSec: number[];
  writtenBytesPerSec: number[];
  logicalCpu: number[][];
  /** Measured PDH % Processor Utility per exact sequence; NaN = unmeasured. */
  cpuUtility?: number[];
  /** Process-local monotonic capture clock aligned by sequence; 0 = unknown. */
  capturedMonoMs?: number[];
  /** Intentional native reduced-cadence flag aligned by sequence. */
  reducedCadence?: boolean[];
};
export const EMPTY_MONITOR_GRAPH_HISTORY: MonitorGraphHistory = {
  sequences: [], capturedAt: [], cpu: [], memory: [],
  readBytesPerSec: [], writtenBytesPerSec: [], logicalCpu: [],
  cpuUtility: [], capturedMonoMs: [], reducedCadence: [],
};
export const MONITOR_GRAPH_CAPACITY = 90;
type Point = {
  sequence: number;
  capturedAt: number;
  cpu: number;
  memory: number;
  readBytesPerSec: number;
  writtenBytesPerSec: number;
  logicalCpuUsage: readonly number[];
  cpuUtility: number;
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
function toPoint(f: MetricFrame): Point | null {
  if (!Number.isSafeInteger(f.sequence) || f.sequence < 1 ||
    !Number.isSafeInteger(f.capturedAt) || f.capturedAt < 1 ||
    !Number.isFinite(f.cpu) || f.cpu < 0 ||
    !Number.isFinite(f.usedMemory) || f.usedMemory < 0 ||
    !Number.isFinite(f.totalMemory) || f.totalMemory <= 0 ||
    f.usedMemory > f.totalMemory ||
    !Number.isFinite(f.readBytesPerSec) || f.readBytesPerSec < 0 ||
    !Number.isFinite(f.writtenBytesPerSec) || f.writtenBytesPerSec < 0) return null;
  return {
    sequence: f.sequence, capturedAt: f.capturedAt, cpu: f.cpu,
    memory: f.usedMemory / f.totalMemory * 100,
    readBytesPerSec: f.readBytesPerSec,
    writtenBytesPerSec: f.writtenBytesPerSec,
    logicalCpuUsage: (f.logicalCpuUsage ?? []).slice(0, 256).map(observed),
    cpuUtility: observedUtility(f.cpuUtilityPercent),
    capturedMonoMs: monotonic(f.capturedMonoMs),
    reducedCadence: f.reducedCadence === true,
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
  const items = new Map<number, Point>();
  const existingSequences = previous.sequences ?? [];
  for (let i = 0; i < existingSequences.length; i++) {
    const sequence = existingSequences[i];
    if (!Number.isSafeInteger(sequence) || sequence <= 0) continue;
    items.set(sequence, {
      sequence, capturedAt: previous.capturedAt[i],
      cpu: previous.cpu[i], memory: previous.memory[i],
      readBytesPerSec: previous.readBytesPerSec[i],
      writtenBytesPerSec: previous.writtenBytesPerSec[i],
      logicalCpuUsage: previous.logicalCpu.map(series => series[i] ?? Number.NaN),
      cpuUtility: observedUtility(previous.cpuUtility?.[i]),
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
    items.set(point.sequence, {
      ...point,
      logicalCpuUsage,
      cpuUtility: Number.isFinite(point.cpuUtility) ? point.cpuUtility : old.cpuUtility,
      capturedMonoMs: point.capturedMonoMs > 0 ? point.capturedMonoMs : old.capturedMonoMs,
      reducedCadence: point.reducedCadence || old.reducedCadence,
    });
  }
  const points = [...items.values()].sort((a, b) => a.sequence - b.sequence).slice(-capacity);
  const coreCount = Math.min(256, points.reduce((n, p) =>
    Math.max(n, p.logicalCpuUsage.length), 0));
  return {
    sequences: points.map(p => p.sequence),
    capturedAt: points.map(p => p.capturedAt),
    cpu: points.map(p => p.cpu),
    memory: points.map(p => p.memory),
    readBytesPerSec: points.map(p => p.readBytesPerSec),
    writtenBytesPerSec: points.map(p => p.writtenBytesPerSec),
    logicalCpu: Array.from({length: coreCount}, (_, index) =>
      points.map(p => observed(p.logicalCpuUsage[index]))),
    cpuUtility: points.map(p => p.cpuUtility),
    capturedMonoMs: points.map(p => p.capturedMonoMs),
    reducedCadence: points.map(p => p.reducedCadence),
  };
}
