/**
 * Canonical Canvas ink for both Processes headers and Performance thumbnails.
 *
 * Geometry and sampling cadence are caller-specific, but the visible visual
 * contract (baseline, fill, line, endpoint, acquisition ripple, opacity and
 * stroke widths) MUST remain identical across both surfaces.
 *
 * Points are ordered newest -> oldest and sourceIndex is the sample's position
 * in its measured history. Missing readings break the line, never become zero.
 */
export type TrendInkPoint = { x: number; y: number; sourceIndex: number };
export const TREND_ARRIVAL_MS = 460;
export function trendArrivalProgress(elapsed: number): number {
  const fraction = Number.isFinite(elapsed) ? Math.max(0, Math.min(1, elapsed / TREND_ARRIVAL_MS)) : 1;
  return 1 - (1 - fraction) ** 3;
}

export function paintTrendInk(
  ctx: CanvasRenderingContext2D,
  points: readonly TrendInkPoint[],
  width: number,
  height: number,
  color: string,
  phase = 1,
): void {
  ctx.clearRect(0, 0, width, height);
  if (!points.length || width <= 0 || height <= 0) return;

  const progress = Number.isFinite(phase) ? Math.max(0, Math.min(1, phase)) : 1;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  // Identical restrained Processes-column baseline.
  ctx.globalAlpha = .09;
  ctx.beginPath();
  ctx.moveTo(0, height * .5 + .5);
  ctx.lineTo(width, height * .5 + .5);
  ctx.stroke();

  if (points.length === 1) {
    ctx.globalAlpha = .95;
    ctx.beginPath();
    ctx.arc(points[0].x, points[0].y, 1.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  // Each run consists only of contiguous measured readings. A missing or
  // nonfinite observation never acquires a diagonal connecting stroke.
  let start = points.length - 1;
  while (start >= 0) {
    let newest = start;
    while (newest > 0
      && points[newest - 1].sourceIndex === points[newest].sourceIndex + 1) newest--;

    const oldest = points[start];
    if (newest !== start) {
      ctx.globalAlpha = .15;
      ctx.beginPath();
      ctx.moveTo(oldest.x, height);
      for (let i = start; i >= newest; i--) ctx.lineTo(points[i].x, points[i].y);
      ctx.lineTo(points[newest].x, height);
      ctx.closePath();
      ctx.fill();
    }

    // Older points remain visible throughout arrival. The latest connecting
    // segment is drawn with a separate fading-in alpha, just like the header.
    const baseEnd = newest === 0 ? 1 : newest;
    if (baseEnd < start) {
      ctx.globalAlpha = .8;
      ctx.lineWidth = 1.45;
      ctx.beginPath();
      ctx.moveTo(oldest.x, oldest.y);
      for (let i = start - 1; i >= baseEnd; i--) ctx.lineTo(points[i].x, points[i].y);
      ctx.stroke();
    }
    if (newest > 0 && newest === start) {
      ctx.globalAlpha = .8;
      ctx.beginPath();
      ctx.arc(oldest.x, oldest.y, 1.7, 0, Math.PI * 2);
      ctx.fill();
    }
    start = newest - 1;
  }

  // Endpoint treatment: exact same line, arrival dot and transient ripple.
  if (points[1].sourceIndex === points[0].sourceIndex - 1) {
    ctx.globalAlpha = .8 * progress;
    ctx.lineWidth = 1.45;
    ctx.beginPath();
    ctx.moveTo(points[1].x, points[1].y);
    ctx.lineTo(points[0].x, points[0].y);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(points[0].x, points[0].y, 1.7, 0, Math.PI * 2);
  ctx.globalAlpha = .95 * progress;
  ctx.fill();

  if (progress < 1) {
    ctx.globalAlpha = (1 - progress) * .25;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(points[0].x, points[0].y, 2.5 + progress * 3, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}
