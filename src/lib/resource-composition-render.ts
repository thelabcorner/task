import type { CompositionPoint } from "./resource-composition";

/** Sample-aligned drawing geometry. Never rank, resample, interpolate or alter
 * native attribution observations; this only batches adjacent paint paths. */
export interface CompositionRun { first: number; last: number }
export interface CompositionPaintGeometry {
  /** Raw observation times, shared by every layer. */
  times: Float64Array;
  /** Inclusive runs of 2+ consecutive native observations, without a time gap. */
  runs: CompositionRun[];
  /** A process with an unready CPU baseline splits ONLY its own polygon.
   * Other observed contributors and the separately measured system total
   * remain visible, with the unknown share in the system residual. */
  runsByLayer: CompositionRun[][];
  /** Consecutive-sample edges that need the neutral partial-coverage hatch.
   * These never cross an invalid timestamp or missing native sequence. */
  qualityEdgesByLayer: CompositionRun[][];
  /** Cumulative lower/upper boundaries in the selected graph units. */
  lowers: Float64Array[];
  uppers: Float64Array[];
}

/** Extend a band's lower screen edge into the band below to cover raster seams.
 * Clamp at the band's upper edge so thin slices never invert or disappear. */
export function coverLowerPaintSeam(
  lowerBoundaryY:number, upperBoundaryY:number, overlapPixels:number,
):number{
  return Math.max(upperBoundaryY,lowerBoundaryY-Math.max(0,overlapPixels));
}

/** Wall-clock proximity alone is not enough: a missing sequence could be
 * a dropped recorder frame or an incompatible CPU source observation. */
export function continuousCompositionObservation(
  previous:Pick<CompositionPoint,"sequence"|"time">,
  next:Pick<CompositionPoint,"sequence"|"time">,
  maxGapMs:number,
):boolean{
  return Number.isSafeInteger(previous.sequence)&&Number.isSafeInteger(next.sequence)&&
    next.sequence===previous.sequence+1&&Number.isFinite(previous.time)&&Number.isFinite(next.time)&&
    next.time>previous.time&&next.time-previous.time<=maxGapMs;
}

/** Precompute one set of cumulative native-sample boundaries for every layer.
 * Separate runs at missing data or time discontinuities; drawing a polygon
 * across either would imply resource activity that was not observed.
 *
 * Crucially, this is NOT per-series decimation: every layer is evaluated at
 * the exact same native timestamps, so no impossible stacked peak is created.
 */
export function prepareCompositionPaint(
  points: readonly CompositionPoint[],
  range: readonly [number, number],
  layerCount: number,
  maxGapMs: number,
  relative: boolean,
): CompositionPaintGeometry {
  const count = Math.max(0, Math.min(32, Math.trunc(layerCount) || 0));
  // Retain invalid-time records as explicit breaks. Filtering NaNs out
  // would silently connect the valid samples on either side of the defect.
  const filtered = points.filter(p =>
    !Number.isFinite(p.time) || (p.time >= range[0] && p.time <= range[1]));
  const times = Float64Array.from(filtered.map(p => p.time));
  const lowers = Array.from({ length: count }, () => new Float64Array(filtered.length));
  const uppers = Array.from({ length: count }, () => new Float64Array(filtered.length));
  const runs: CompositionRun[] = [];
  const runsByLayer = Array.from({length:count},()=>[] as CompositionRun[]);
  const qualityEdgesByLayer = Array.from({length:count},()=>[] as CompositionRun[]);
  if (!count || !Number.isFinite(maxGapMs) || maxGapMs <= 0) {
    return { times, runs, runsByLayer, qualityEdgesByLayer, lowers, uppers };
  }

  let first = -1, last = -1;
  const firstLayer=Array<number>(count).fill(-1);
  const lastLayer=Array<number>(count).fill(-1);
  const finishLayer=(layer:number)=>{
    if(firstLayer[layer]>=0 && lastLayer[layer]>firstLayer[layer])
      runsByLayer[layer].push({first:firstLayer[layer],last:lastLayer[layer]});
    firstLayer[layer]=lastLayer[layer]=-1;
  };
  const finishRun = () => {
    if (first >= 0 && last > first) runs.push({ first, last });
    first = last = -1;
    for(let layer=0;layer<count;layer++)finishLayer(layer);
  };
  for (let i = 0; i < filtered.length; i++) {
    const sample = filtered[i];
    let validValues = sample.values.length >= count;
    for (let layer = 0; layer < count && validValues; layer++) {
      // An unready numeric cell is not a sample. Ignore even stale/nonfinite
      // payload there instead of allowing it to corrupt every upper boundary.
      if (sample.knownLayers !== undefined && sample.knownLayers[layer] !== true) continue;
      const value = sample.values[layer];
      if (!Number.isFinite(value) || value < 0) validValues = false;
    }
    if (!Number.isFinite(sample.time) ||
        !Number.isFinite(sample.coverage) || sample.coverage<0 || sample.coverage>1 ||
        !Number.isFinite(sample.attributed) ||
        (relative && sample.attributed <= 0) ||
        !validValues) {
      finishRun();
      continue;
    }
    // A new run begins after a nonpositive timestamp difference or a
    // discontinuity that exceeds TASK's native sample gap threshold.
    if (last >= 0) {
      const previous = last;
      if (!continuousCompositionObservation(filtered[previous],sample,maxGapMs)) {
        finishRun();
      } else {
        // A partial process band is unknown, not zero. Hatch its exact
        // adjacent geometry, and hatch the residual wherever roster coverage
        // is partial so the omitted amount is visibly unassigned.
        for (let layer = 0; layer < count; layer++) {
          const previousMeasured = filtered[previous].knownLayers === undefined ||
            filtered[previous].knownLayers[layer] === true;
          const measured = sample.knownLayers === undefined ||
            sample.knownLayers[layer] === true;
          const partialResidual = layer === count - 1 &&
            (filtered[previous].coverage < 1 || sample.coverage < 1);
          if (!previousMeasured || !measured || partialResidual)
            qualityEdgesByLayer[layer].push({first:previous,last:i});
        }
      }
    }
    if (first < 0) first = i;
    last = i;

    const divisor = relative ? sample.attributed / 100 : 1;
    let boundary = 0;
    for (let layer = 0; layer < count; layer++) {
      lowers[layer][i] = boundary;
      const measured=sample.knownLayers===undefined || sample.knownLayers[layer]===true;
      // Last series is the independently measured residual. Relative view
      // divides only known process contributions; residual stays unplotted.
      const delta = !measured || relative && layer === count - 1
        ? 0 : sample.values[layer] / divisor;
      boundary += delta;
      uppers[layer][i] = boundary;
      if(!measured){finishLayer(layer);continue;}
      if(firstLayer[layer]<0)firstLayer[layer]=i;
      lastLayer[layer]=i;
    }
  }
  finishRun();
  return { times, runs, runsByLayer, qualityEdgesByLayer, lowers, uppers };
}
