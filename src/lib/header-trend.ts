import { historyX } from "./chart-points.ts";

export type HeaderTrendMode = "percent" | "throughput";
export type HeaderTrendDirection = "ltr" | "rtl";
export type HeaderTrendLayout = "fixed-window" | "observed";
export type HeaderTrendScale = "absolute" | "relative";
export type HeaderTrendPoint = { x: number; y: number };

/**
 * Geometry for a transparent miniature plot behind a Task Manager column
 * heading. It must never imply measurements before collection began.
 *
 * Percent series retain a constant 0–100 scale. Throughput series use a
 * per-window measured maximum, never an invented disk bandwidth capacity.
 */
export function headerTrendPoints(
  values: readonly number[],
  width: number,
  height: number,
  mode: HeaderTrendMode,
  capacity = 90,
  direction: HeaderTrendDirection = "ltr",
  layout: HeaderTrendLayout = "fixed-window",
  scale: HeaderTrendScale = "absolute",
  relativeReference: readonly number[] = values,
): HeaderTrendPoint[] {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 ||
      !Number.isFinite(capacity) || capacity < 2) return [];
  const bounded = values.slice(-Math.min(Math.floor(capacity), 360));
  const ceiling = mode === "percent"
    ? 100
    : Math.max(1, ...bounded.map(value => Number.isFinite(value) ? Math.max(0, value) : 0)) * 1.08;
  // Fix the normalization window against the complete newly measured series,
  // NOT the changing tween value. Otherwise a newly observed maximum would
  // stick at the top while older geometry jumped throughout the animation.
  const finite = relativeReference.slice(-Math.min(Math.floor(capacity), 360))
    .filter(Number.isFinite).map(value => Math.max(0, value));
  const smallest = Math.min(...finite);
  const largest = Math.max(...finite);
  const spread = largest - smallest;
  return bounded.map((raw, index) => {
    const value = Number.isFinite(raw) ? Math.max(0, Math.min(ceiling, raw)) : 0;
    // Header microcharts intentionally have no fixed time axis: even the
    // first few *measured* points should be visible. This is NOT an extrapolated
    // signal. The Performance view keeps its fixed 90-s temporal window.
    const x = layout === "observed"
      ? bounded.length === 1 ? 0 : (width * index) / (bounded.length - 1)
      : historyX(index, bounded.length, width, capacity);
    return {
      // Newest samples live at the LEFT, keeping the numeric lane on the
      // right readable. Reverse only geometry, never actual sample order.
      x: direction === "rtl"
        ? (bounded.length === 1 && layout === "observed" ? 0 : width - x)
        : x,
      // Absolute geometry is used by callers showing a fixed numeric scale.
      // A compact header instead emphasizes *changes* with a bounded local
      // relative scale: this is a sparkline, never a percent-axis chart.
      // The large adjacent percentage remains the authoritative absolute value.
      y: scale === "relative" && Number.isFinite(spread)
        ? spread < 1e-10 ? height * 0.5
          : height * (0.76 - 0.52 * (Math.max(0, Number.isFinite(raw) ? raw : 0) - smallest) / spread)
        : height * (1 - value / ceiling),
    };
  });
}

/** No visually extrapolated samples on the right or artificial baseline history. */
export function interpolatedLastSample(
  samples: readonly number[],
  previous: number | null,
  progress: number,
): number[] {
  if (!samples.length) return [];
  const result = [...samples];
  if (previous === null || !Number.isFinite(previous)) return result;
  const t = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 1;
  result[result.length - 1] = previous + (result[result.length - 1] - previous) * (1 - (1 - t) ** 3);
  return result;
}
