/**
 * CPU history source selection for the Performance graph.
 *
 * Task measures two genuinely different Windows facts:
 *
 * - **CPU time**: normalized kernel/user processor-time delta for the
 *   system Performance graph.
 * - **CPU utility**: frequency-adjusted machine-wide Windows PDH
 *   `% Processor Utility`, sampled by an independent PDH worker.
 *
 * They are not interchangeable, and neither is a per-process measurement in
 * this module. This module never relabels one as the other, never
 * interpolates an unmeasured utility reading, and never turns a missing
 * reading into 0 percent. Compatibility wording is build-scoped; see
 * `cpu-metric-semantics.ts`.
 */
import type { MonitorGraphHistory } from "./monitor-graph-hydration";
import { CPU_TIME_SYSTEM_DETAIL, CPU_UTILITY_DETAIL } from "./cpu-metric-semantics.ts";

type CpuHistorySourceDefinition = {
  metric: "time" | "utility";
  label: string;
  shortLabel: string;
  source: string;
  detail: string;
};

export const CPU_HISTORY_SOURCES = {
  time: {
    metric: "time",
    label: "CPU time",
    shortLabel: "Time",
    source: "Windows NT kernel processor time",
    detail: CPU_TIME_SYSTEM_DETAIL,
  },
  utility: {
    metric: "utility",
    label: "CPU utility (PDH)",
    shortLabel: "Utility",
    source: "Windows PDH % Processor Utility",
    detail: CPU_UTILITY_DETAIL,
  },
} as const satisfies Record<"time" | "utility", CpuHistorySourceDefinition>;

export type CpuHistoryMetric = keyof typeof CPU_HISTORY_SOURCES;

export type CpuHistorySeries = CpuHistorySourceDefinition & {
  /** Exactly the measured history values; NaN marks an unmeasured point. */
  values: readonly number[];
  timestamps: readonly number[];
  /** Maps each displayed point to its original recorder frame. */
  sourceIndices: readonly number[];
  /** Number of finite measured values in the bounded history. */
  measured: number;
  /** Number of points the native sampler explicitly marked reduced-cadence. */
  reducedCadence: number;
  /** True only when at least one real utility reading exists. */
  available: boolean;
  /** Older archives do not prove independent observation identity. */
  legacyUnqualified: number;
};

const sanitizeUtility = (value: number | undefined): number =>
  typeof value === "number" && Number.isFinite(value) &&
  value >= 0 && value <= 1000 ? value : Number.NaN;

const sanitizeTime = (value: number | undefined): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value : Number.NaN;

type UtilityObservationInput = {
  observedAt?: unknown;
  observedMonoMs?: unknown;
  intervalMs?: unknown;
} | null | undefined;

const sanitizeObservation = (observation: UtilityObservationInput): {
  observedAt: number;
  observedMonoMs: number;
  intervalMs: number;
} | null => {
  if (!observation ||
    !Number.isSafeInteger(observation.observedAt) || (observation.observedAt as number) <= 0 ||
    !Number.isSafeInteger(observation.observedMonoMs) || (observation.observedMonoMs as number) <= 0 ||
    !Number.isSafeInteger(observation.intervalMs) || (observation.intervalMs as number) <= 0)
    return null;
  return {
    observedAt: observation.observedAt as number,
    observedMonoMs: observation.observedMonoMs as number,
    intervalMs: observation.intervalMs as number,
  };
};

/**
 * Select the measured history series for one CPU source. Utility falls back to
 * an all-NaN series (not 0) when the native payload or an older persisted
 * recorder has no utility channel.
 */
export function cpuHistorySeries(
  history: MonitorGraphHistory,
  metric: CpuHistoryMetric,
): CpuHistorySeries {
  const definition = CPU_HISTORY_SOURCES[metric];
  const time = history.cpu;
  const rawUtility = history.cpuUtility;
  const timestamps: number[] = [];
  const values: number[] = [];
  const sourceIndices: number[] = [];
  const seen = new Set<string>();
  let legacyUnqualified = 0;
  let measured = 0;
  let reducedCadence = 0;
  const systemSources = new Set<string>();
  for (let index = 0; index < time.length; index++) {
    const value = metric === "time" ? sanitizeTime(time[index]) : sanitizeUtility(rawUtility?.[index]);
    const observation = metric === "utility" && Number.isFinite(value)
      ? sanitizeObservation(history.cpuUtilityObservations?.[index]) : null;
    if (observation) {
      const key = observation.observedAt + ":" + observation.observedMonoMs;
      if (seen.has(key)) continue;
      seen.add(key);
      // Late PDH delivery can overlap an earlier unmeasured process frame.
      // Remove only overlapping placeholder gaps, never measured values.
      while (values.length && !Number.isFinite(values.at(-1)) &&
        timestamps.at(-1)! >= observation.observedAt) {
        const dropped = sourceIndices.pop()!;
        values.pop();
        timestamps.pop();
        if (history.reducedCadence?.[dropped] === true) reducedCadence--;
      }
    } else if (metric === "utility" && Number.isFinite(value)) legacyUnqualified++;
    values.push(value);
    // Never relabel a real PDH observation with the process capture clock,
    // even across a wall-clock correction or a delayed delivery.
    timestamps.push(observation?.observedAt ?? history.capturedAt[index]);
    sourceIndices.push(index);
    if (Number.isFinite(value)) measured++;
    if (metric==="time" && Number.isFinite(value))
      systemSources.add(history.systemCpuSources?.[index]??"unknown");
    if (history.reducedCadence?.[index] === true) reducedCadence++;
  }
  return {
    ...definition,
    source: metric==="time" && systemSources.size>0
      ? systemSources.size>1 ? "CPU time (mixed measurement sources)"
        : systemSources.has("sysinfo") ? "sysinfo CPU time (fallback)"
        : systemSources.has("nt-processor-time") ? definition.source
        : "CPU time (legacy or unqualified source)"
      : definition.source,
    values,
    timestamps,
    sourceIndices,
    measured,
    reducedCadence,
    available: measured > 0,
    legacyUnqualified,
  };
}

/**
 * Compact provenance summary for the CPU detail header. Counts only what the
 * native recorder actually measured; a legacy history without the optional
 * arrays reports zero Utility rather than implying a zero-percent reading.
 */
export function cpuHistoryProvenance(history: MonitorGraphHistory): {
  frames: number;
  timeMeasured: number;
  utilityMeasured: number;
  utilityAvailable: boolean;
  reducedCadencePoints: number;
  utilityLegacyUnqualified: number;
} {
  const frames = Math.min(history.cpu.length, history.capturedAt.length);
  let timeMeasured = 0;
  const utility = cpuHistorySeries(history, "utility");
  const utilityMeasured = utility.measured;
  let reducedCadencePoints = 0;
  for (let index = 0; index < frames; index++) {
    if (Number.isFinite(sanitizeTime(history.cpu[index]))) timeMeasured++;
    if (history.reducedCadence?.[index] === true) reducedCadencePoints++;
  }
  return {
    frames,
    timeMeasured,
    utilityMeasured,
    utilityAvailable: utilityMeasured > 0,
    reducedCadencePoints,
    utilityLegacyUnqualified: utility.legacyUnqualified,
  };
}
