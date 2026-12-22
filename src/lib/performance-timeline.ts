/** Plot only real observations in a wall-clock time window.
 * Never spread irregular samples uniformly across a misleading "60s" axis. */
export type TimedPoint = {
  index: number;
  time: number;
  value: number;
  x: number;
  /** A missed measurement interval must not be drawn as a continuous signal. */
  startsSegment: boolean;
  /** Distinguish an actual missing value from a gap between valid captures.
   *  The former breaks the graph, the latter has two honest endpoints that
   *  can be joined with a visually subdued, explicitly unmeasured bridge. */
  gapBefore?: "time" | "missing";
};

/** Short, displacement-aware catch-up: a sampling instrument, not a ticker.
 * Subpixel shifts and discontinuities are cheaper and clearer as atomic updates.
 * No spring, easing, value interpolation or perpetual animation. */
export const LIVE_CAMERA_MAX_STEP_MS = 2000;
export const LIVE_CAMERA_MAX_DURATION_MS = 96;
export const LIVE_CAMERA_MIN_PIXELS = 1.5;
export const LIVE_CAMERA_MAX_PIXELS = 64;
export type LiveCamera = { from: number; to: number; started: number; duration: number };
export function liveCameraDuration(deltaMs: number, width: number, spanMs: number,
  maxStepMs = LIVE_CAMERA_MAX_STEP_MS): number {
  if (!(deltaMs > 0 && deltaMs <= maxStepMs) ||
      !Number.isFinite(width) || !Number.isFinite(spanMs) || width <= 0 || spanMs <= 0) return 0;
  const pixels = deltaMs * width / spanMs;
  if (pixels < LIVE_CAMERA_MIN_PIXELS || pixels > LIVE_CAMERA_MAX_PIXELS) return 0;
  return Math.min(LIVE_CAMERA_MAX_DURATION_MS, Math.max(32, 24 + pixels * 3));
}
export function liveCameraEnd(camera: LiveCamera, now: number): number {
  if (camera.duration <= 0 || now >= camera.started + camera.duration) return camera.to;
  const t = Math.max(0, (now - camera.started) / camera.duration);
  return camera.from + (camera.to - camera.from) * t;
}
export function retargetLiveCamera(
  camera: LiveCamera | null, end: number, now: number, animate: boolean,
  width: number, spanMs: number, maxStepMs = LIVE_CAMERA_MAX_STEP_MS,
): LiveCamera {
  if (animate && camera?.to === end) return camera;
  const from = camera ? liveCameraEnd(camera, now) : end;
  const duration = animate ? liveCameraDuration(end - from, width, spanMs, maxStepMs) : 0;
  return { from: duration > 0 ? from : end, to: end, started: now, duration };
}

/**
 * Display-only first/min/max/last reduction for dense traces. Absolute-time
 * buckets stay stable while the live camera scrolls. Keep original points,
 * order, and every segment boundary; never average measurements or reduce
 * the source used by inspection and statistics.
 */
export function reduceTimedPoints(
  points: readonly TimedPoint[], width: number, spanMs: number, dpr = 1,
): readonly TimedPoint[] {
  const pixels = width * dpr;
  if (!(pixels > 0) || !(spanMs > 0) || points.length <= pixels * 4) return points;
  const bucketMs = spanMs / pixels;
  const bucketOf = (p: TimedPoint) => Number.isFinite(p.time)
    ? Math.floor(p.time / bucketMs) : Math.floor(p.x * dpr);
  const result: TimedPoint[] = [];
  let first = 0, min = 0, max = 0, bucket = bucketOf(points[0]);
  const flush = (last: number) => {
    result.push(points[first]);
    const a = Math.min(min, max), b = Math.max(min, max);
    if (a > first && a < last) result.push(points[a]);
    if (b > a && b < last) result.push(points[b]);
    if (last > first) result.push(points[last]);
  };
  for (let i = 1; i < points.length; i++) {
    const p = points[i], next = bucketOf(p);
    if (p.startsSegment || next !== bucket) {
      flush(i - 1);
      first = min = max = i;
      bucket = next;
    } else {
      if (p.value < points[min].value) min = i;
      if (p.value > points[max].value) max = i;
    }
  }
  flush(points.length - 1);
  return result;
}

/** Last strictly increasing wall-clock epoch, preserving original indices. */
export function latestClockEpochStart(times: readonly number[]): number {
  let start = times.length;
  for (let i=times.length-1; i>=0; i--) {
    if (!Number.isFinite(times[i]) || times[i]<=0 ||
        (i+1<times.length && times[i]>=times[i+1])) break;
    start=i;
  }
  return start;
}

/** Number of actual finite readings inside the selected wall-clock span.
 * A reduced off-tab cadence must not be reported as one sample per second.
 */
export function observedCountInWindow(
  values: readonly number[],times: readonly number[],spanMs:number,
):number{
  if(!values.length || !Number.isFinite(spanMs) || spanMs<=0)return 0;
  if(times.length!==values.length)return values.filter(Number.isFinite).length;
  const newest=times.at(-1);
  if(newest===undefined||!Number.isFinite(newest)||newest<=0)return 0;
  const earliest=newest-spanMs;
  let count=0;
  for(let i=values.length-1;i>=0;i--){
    const time=times[i];
    if(!Number.isFinite(time))continue;
    if(time<earliest)break;
    if(time<=newest&&Number.isFinite(values[i]))count++;
  }
  return count;
}

/** A timed pause has two real endpoints. The fill may connect them to avoid
 *  false zero-usage cliffs, while the stroke marks an unmeasured interval.
 *  A missing/non-finite counter value must instead break the silhouette. */
export function joinsObservedArea(point: Pick<TimedPoint, "startsSegment" | "gapBefore">): boolean {
  return !point.startsSegment || point.gapBefore === "time";
}

/** Find an explicitly unmeasured interval under the pointer. Do not present
 *  its nearest endpoint as though it were measured at the cursor's time. */
export function timedGapAt(
  points: readonly TimedPoint[], x: number,
): { start: TimedPoint; end: TimedPoint; durationMs: number } | null {
  if (!Number.isFinite(x)) return null;
  let lo=0, hi=points.length;
  while (lo<hi) {
    const mid=(lo+hi)>>>1;
    if(points[mid].x<x)lo=mid+1;
    else hi=mid;
  }
  if(lo>0&&lo<points.length){
    const end=points[lo],start=points[lo-1];
    if(end.gapBefore==="time"&&x>start.x&&x<end.x)
      return {start,end,durationMs:end.time-start.time};
  }
  return null;
}
export function timeWindowPoints(
  values: readonly number[],
  times: readonly number[],
  width: number,
  spanMs: number,
  recoverClockEpoch = false,
  /** Absolute right edge (history navigation). Omitted = the newest sample. */
  endAt?: number,
): TimedPoint[] {
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(spanMs)
      || spanMs <= 0 || !values.length || times.length !== values.length)
    return [];
  if (endAt !== undefined)
    return windowPointsAt(values, times, width, spanMs, endAt, recoverClockEpoch);
  const newest = times[times.length - 1];
  if (!Number.isFinite(newest) || newest <= 0) return [];
  const firstTime = newest - spanMs;
  const count = times.length;
  const firstIndex = recoverClockEpoch ? latestClockEpochStart(times) : 0;
  const intervals: number[] = [];
  for (let i = Math.max(firstIndex+1, count - 17); i < count; i++) {
    const delta = times[i] - times[i - 1];
    if (Number.isFinite(delta) && delta > 0) intervals.push(delta);
  }
  intervals.sort((a,b) => a-b);
  const cadence = intervals.length ? intervals[Math.floor(intervals.length / 2)] : spanMs;
  // Poll jitter, an IPC hop, or a brief hidden-window cycle is not a failure
  // of every CPU. The former 2.5-second threshold split every tile on common
  // Windows scheduling delays, leaving identical vertical tears in the fill.
  // A >6s interruption is meaningful in a 60/90s history and is annotated
  // as an unmeasured span, rather than mistaken for zero utilization.
  const maxGap = Math.max(6000, cadence * 4);
  const result: TimedPoint[] = [];
  let priorTime = -Infinity;
  for (let i = firstIndex; i < count; i++) {
    const time = times[i], value = values[i];
    // Reject out-of-order and duplicate timestamps rather than shifting data
    // backwards or creating impossible sample interpolation.
    if (!Number.isFinite(time) || time <= priorTime) return [];
    priorTime = time;
    if (time < firstTime || time > newest || !Number.isFinite(value)) continue;
    const previous = result[result.length - 1];
    const missing = !!previous && i !== previous.index + 1;
    const gap = !!previous && time - previous.time > maxGap;
    result.push({
      index: i,
      time,
      value,
      x: (time - firstTime) * width / spanMs,
      startsSegment: !previous || missing || gap,
      ...(missing ? { gapBefore: "missing" as const }
        : gap ? { gapBefore: "time" as const } : {}),
    });
  }
  return result;
}
/** Gap threshold shared by the live and windowed paths: the median recent
 *  cadence × 4, never below 6 s, so poll jitter is not drawn as missing data. */
function gapThreshold(times: readonly number[], from: number, to: number, spanMs: number): number {
  const intervals: number[] = [];
  for (let i = Math.max(from + 1, to - 17); i < to; i++) {
    const delta = times[i] - times[i - 1];
    if (Number.isFinite(delta) && delta > 0) intervals.push(delta);
  }
  intervals.sort((a,b) => a-b);
  const cadence = intervals.length ? intervals[Math.floor(intervals.length / 2)] : spanMs;
  return Math.max(6000, cadence * 4);
}

/** First index in [lo, hi) whose time is >= target (times ascending). */
function lowerBound(times: readonly number[], target: number, lo: number, hi: number): number {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBound(times: readonly number[], target: number, lo: number, hi: number): number {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Window ending at an absolute `endAt` (history navigation). O(log n + k):
 * only the visible slice is visited, plus ONE real neighbour on each side so
 * a line runs off the plot edge instead of stopping short while panning. The
 * neighbours are genuine samples drawn outside the clip, never interpolated.
 * Disorder inside the visited slice still fails closed.
 */
function windowPointsAt(
  values: readonly number[], times: readonly number[], width: number,
  spanMs: number, endAt: number, recoverClockEpoch: boolean,
): TimedPoint[] {
  if (!Number.isFinite(endAt) || endAt <= 0) return [];
  const count = times.length;
  const firstTime = endAt - spanMs;
  const lower = recoverClockEpoch ? latestClockEpochStart(times) : 0;
  const startIndex = lowerBound(times, firstTime, lower, count);
  const endIndex = upperBound(times, endAt, startIndex, count);
  const begin = Math.max(lower, startIndex - 1);
  const stop = Math.min(count, endIndex + 1);
  const maxGap = gapThreshold(times, begin, stop, spanMs);
  const result: TimedPoint[] = [];
  let priorTime = -Infinity;
  for (let i = begin; i < stop; i++) {
    const time = times[i], value = values[i];
    if (!Number.isFinite(time) || time <= priorTime) return [];
    priorTime = time;
    if (!Number.isFinite(value)) continue;
    const previous = result[result.length - 1];
    const missing = !!previous && i !== previous.index + 1;
    const gap = !!previous && time - previous.time > maxGap;
    result.push({
      index: i, time, value,
      x: (time - firstTime) * width / spanMs,
      startsSegment: !previous || missing || gap,
      ...(missing ? { gapBefore: "missing" as const }
        : gap ? { gapBefore: "time" as const } : {}),
    });
  }
  return result;
}

/** Binary search on nonuniform timestamps: nearest actual point, never interpolation. */
export function closestTimedPoint(
  points: readonly TimedPoint[], x: number, minX = -Infinity, maxX = Infinity,
): TimedPoint | null {
  if (!points.length || !Number.isFinite(x) || minX > maxX) return null;
  let lo = 0, hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid].x < x) lo = mid + 1;
    else hi = mid;
  }
  const left = points[lo - 1], right = points[lo];
  const a = left && left.x >= minX && left.x <= maxX ? left : null;
  const b = right && right.x >= minX && right.x <= maxX ? right : null;
  if (!a) return b;
  if (!b) return a;
  return x - a.x <= b.x - x ? a : b;
}
