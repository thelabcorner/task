import { relativeTrendY } from "./adaptive-header-trend.ts";

/**
 * Performance rail thumbnails are *observed-window* sparklines, distinct from
 * the fixed-pitch Processes header timelines. Two measured samples should use
 * the available thumbnail width; a short acquisition must not strand a trace
 * in the left edge of a mostly empty thumbnail.
 *
 * No interpolation, zero-padding or repeated samples are introduced here.
 * The caller may interpolate only the last *visible drawing position* during
 * its brief real-sample arrival animation.
 */
export interface PerformanceSparkPoint {
  x: number;
  y: number;
  sourceIndex: number;
  /** Acquisition identity, independent of gap markers and rolling indices. */
  sampleAt?: number;
}

export const PERFORMANCE_SPARK_MAX_SAMPLES = 90;
const INSET = 2;

export function performanceSparklinePoints(
  values: readonly number[],
  width: number,
  height: number,
  scale: "percent" | "relative",
  timestamps?: readonly number[],
  reference: readonly number[] = values,
  gapMs?: number,
  cadenceMs?: readonly number[],
): PerformanceSparkPoint[] {
  if (!Number.isFinite(width) || !Number.isFinite(height)
    || width <= INSET * 2 || height <= INSET * 2 || values.length === 0) return [];

  const first = Math.max(0, values.length - PERFORMANCE_SPARK_MAX_SAMPLES);
  const count = values.length - first;
  const drawingWidth = width - INSET * 2;
  const drawingHeight = height - INSET * 2;

  // A graph's time axis is based only on actually observed samples. Prefer
  // real timestamps so delayed/skipped polls preserve honest relative spacing.
  let timed = !!timestamps && timestamps.length === values.length && count > 1;
  if (timed) {
    for (let index = first; index < values.length; index++) {
      const current = timestamps![index];
      if (!Number.isFinite(current)
        || (index > first && current <= timestamps![index - 1])) {
        timed = false;
        break;
      }
    }
  }
  const firstTime = timed ? timestamps![first] : 0;
  const duration = timed ? timestamps![values.length - 1] - firstTime : 0;

  // Relative throughput highlights variation within *measured* observations.
  // Percent sensors always retain their authoritative 0–100 scale.
  let minimum = Infinity, maximum = -Infinity;
  if (scale === "relative") {
    const referenceStart = Math.max(0, reference.length - count);
    for (let i = referenceStart; i < reference.length; i++) {
      const reading = reference[i];
      if (!Number.isFinite(reading)) continue;
      minimum = Math.min(minimum, Math.max(0, reading));
      maximum = Math.max(maximum, Math.max(0, reading));
    }
  }

  const result: PerformanceSparkPoint[] = [];
  let discontinuities = 0;
  let previousValidAt: number | null = null;
  let previousValidIndex = -1;
  for (let i = first; i < values.length; i++) {
    const reading = values[i];
    if (!Number.isFinite(reading)) { previousValidAt = null; continue; }
    const expected = cadenceMs?.length===values.length
      ? Math.max(cadenceMs[i]??0,cadenceMs[previousValidIndex]??0) : 0;
    const allowed = expected>0&&Number.isFinite(expected)
      ? Math.max(gapMs??0,expected*3) : gapMs;
    if (timed && allowed !== undefined && previousValidAt !== null &&
      timestamps![i] - previousValidAt > allowed) discontinuities++;
    if (timed) { previousValidAt = timestamps![i]; previousValidIndex=i; }
    const xFraction = count === 1 ? 1 : timed
      ? (timestamps![i] - firstTime) / duration
      : (i - first) / (count - 1);
    const percentFraction = Math.max(0, Math.min(100, reading)) / 100;
    result.push({
      x: INSET + drawingWidth * xFraction,
      y: scale === "relative" ? relativeTrendY(reading, minimum, maximum, height)
        : height - INSET - drawingHeight * percentFraction,
      // Painter requires consecutive indices to connect. Synthetic index
      // discontinuities encode time gaps without inserting fake measurements.
      sourceIndex: i + discontinuities,
      ...(timed || (count === 1 && timestamps?.length === values.length
        && Number.isFinite(timestamps[i])) ? { sampleAt: timestamps![i] } : {}),
    });
  }
  return result;
}

/**
 * A new observed-window sample does not teleport older observations.
 * Older points slide from their prior positions while the current sample
 * arrives at the right edge. Unlike headers, the *observed* x-density
 * adapts as the buffer fills so the thumbnail never has a dead gutter.
 * These are drawing positions only; sample values are not interpolated.
 */
export function advancingObservedTrace(
  newestFirst: readonly PerformanceSparkPoint[],
  previousNewestFirst: readonly PerformanceSparkPoint[],
  progress: number,
): PerformanceSparkPoint[] {
  const t = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 1;
  if (t >= 1 || !previousNewestFirst.length) return [...newestFirst];
  if (newestFirst[0]?.sampleAt !== undefined && previousNewestFirst[0]?.sampleAt !== undefined) {
    const motion = observedTraceMotion(newestFirst, previousNewestFirst);
    return motion ? interpolateObservedMotion(motion, t) : [...newestFirst];
  }
  return newestFirst.map((point, index) => {
    const old = previousNewestFirst[Math.max(0, index - 1)];
    return old ? {...point, x: old.x + (point.x - old.x) * t} : point;
  });
}

/** Content equality includes NaN gaps; new array identities are not arrivals. */
export function sameSparkSamples(a: readonly number[], b: readonly number[]): boolean {
  return a === b || (a.length === b.length && a.every((value, i) => Object.is(value, b[i])));
}

export type ObservedMotion = {
  from: readonly PerformanceSparkPoint[];
  to: readonly PerformanceSparkPoint[];
  arrival: boolean;
};

/**
 * Match retained points by acquisition time, never by their visible ordinal
 * (which changes on pruning, missing data and bucket revisions).
 * Untimed histories can animate only a provable single append.
 */
export function observedTraceMotion(
  next: readonly PerformanceSparkPoint[],
  previous: readonly PerformanceSparkPoint[],
  untimedAppend = false,
): ObservedMotion | null {
  if (!next.length || !previous.length) return null;
  const timed = next[0].sampleAt !== undefined && previous[0].sampleAt !== undefined;
  if (!timed && !untimedAppend) return null;
  const prior = new Map(previous.map(p => [p.sampleAt, p]));
  const arrival = timed ? next[0].sampleAt! > previous[0].sampleAt! : true;
  const matches = next.map((p, i) => timed ? prior.get(p.sampleAt) : previous[i - 1]);
  // Only a single contiguous newly observed endpoint can grow out of the
  // old endpoint. Replacements, backfills and gaps settle without fake ink.
  if (arrival && (matches[0] || matches[1] !== previous[0]
      || next[0].sourceIndex !== next[1]?.sourceIndex + 1)) return null;
  if (!arrival && matches[0] !== previous[0]) return null;
  const first = arrival ? 1 : 0;
  if (matches.slice(first).some(p => !p)) return null;
  // A gap may change when a bucket is corrected. Never morph topology.
  for (let i = first; i + 1 < next.length; i++) {
    if ((next[i].sourceIndex === next[i + 1].sourceIndex + 1)
      !== (matches[i]!.sourceIndex === matches[i + 1]!.sourceIndex + 1)) return null;
  }
  const from = next.map((p, i) => {
    const old = matches[i] ?? previous[0];
    return { ...p, x: old.x, y: old.y };
  });
  if (!arrival && from.every((p, i) => p.x === next[i].x && p.y === next[i].y)) return null;
  return { from, to: next, arrival };
}

export function interpolateObservedMotion(motion: ObservedMotion, progress: number): PerformanceSparkPoint[] {
  const t = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 1;
  if (t === 1) return [...motion.to];
  return motion.to.map((p, i) => ({
    ...p,
    x: motion.from[i].x + (p.x - motion.from[i].x) * t,
    y: motion.from[i].y + (p.y - motion.from[i].y) * t,
  }));
}
