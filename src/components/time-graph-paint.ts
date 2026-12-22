/**
 * Shared Canvas vocabulary for scrollable telemetry graphs. Every state that
 * is not a measurement looks different from measured data and from each other:
 *
 *   before oldest recorded  45° hatch + solid edge line + "Oldest recorded · 14:07"
 *   not recorded (series)   flat 3% tint + dotted baseline + "Not recorded for this series"
 *   not loaded (in flight)  6.5% skeleton fill, revealed only after 150 ms
 *   load failed             flat tint + "Couldn't load"
 *   recorder restart        dashed vertical + small notch; paths never join across it
 *
 * Measured gaps keep the existing dashed bridge drawn by the series painter.
 * No gradients, glow or edge fades (STYLE_GUIDE).
 */
import { missingIntervals, type CoverageInterval } from "../lib/recorder-graph-merge";
import { absoluteTicks, clockLabel, relativeLabels } from "../lib/time-axis";

export type TimeOverlays = {
  /** Spans with data available (recorder-answered ∪ live ring). Omit to skip "not loaded". */
  loaded?: readonly CoverageInterval[];
  /** Recorder request in flight and when it started (performance.now()). */
  pending?: CoverageInterval | null;
  pendingSince?: number;
  loadError?: string | null;
  /** Oldest retained sample anywhere (recorder or ring). */
  oldestAt?: number | null;
  /** Newest observation, for the retention track. */
  newestAt?: number | null;
  /** First live-ring sample. Older time is served by the recorder. */
  liveOldestAt?: number | null;
  /** This series is not archived: time before `liveOldestAt` is "not recorded". */
  notRecorded?: boolean;
};

export type OverlayInk = { foreground: string; muted: string; faint: string; line: string; grid: string };

export function readOverlayInk(element: Element): OverlayInk {
  const css = getComputedStyle(element);
  const value = (key: string, fallback: string) => css.getPropertyValue(key).trim() || fallback;
  return {
    foreground: value("--foreground", "#ededed"),
    muted: value("--muted-foreground", "#999"),
    faint: value("--wb-fg-faint", value("--muted-foreground", "#777")),
    line: value("--border", "#3b3b3b"),
    grid: value("--task-grid", value("--border", "#353535")),
  };
}

type Rect = { x: number; y: number; w: number; h: number };
type Window = { start: number; end: number };

const REVEAL_MS = 150;

function region(rect: Rect, win: Window, from: number, to: number): { x0: number; x1: number } | null {
  const span = win.end - win.start;
  if (!(span > 0)) return null;
  const a = Math.max(from, win.start), b = Math.min(to, win.end);
  if (!(b > a)) return null;
  return { x0: rect.x + (a - win.start) * rect.w / span, x1: rect.x + (b - win.start) * rect.w / span };
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, maxWidth: number) {
  ctx.font = "10.5px Inter, Segoe UI, system-ui, sans-serif";
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillStyle = color;
  ctx.globalAlpha = 1;
  ctx.fillText(text, x, y, maxWidth);
}

function dottedBaseline(ctx: CanvasRenderingContext2D, rect: Rect, x0: number, x1: number, ink: OverlayInk) {
  ctx.save();
  ctx.strokeStyle = ink.faint;
  ctx.globalAlpha = .55;
  ctx.lineWidth = 1;
  ctx.setLineDash([1, 3]);
  ctx.beginPath();
  const y = rect.y + rect.h - 1.5;
  ctx.moveTo(x0, y); ctx.lineTo(x1, y);
  ctx.stroke();
  ctx.restore();
}

/**
 * Paint non-measurement states for one plot. Call after the grid and before
 * the series, inside the plot clip. `labels` is false for tiny tiles.
 */
export function drawTimeOverlays(
  ctx: CanvasRenderingContext2D, rect: Rect, win: Window, overlays: TimeOverlays | undefined,
  ink: OverlayInk, options: { labels: boolean; sessionBoundaries?: readonly number[]; now?: number },
): void {
  const o = overlays ?? {};
  const now = options.now ?? performance.now();
  const oldest = o.oldestAt ?? null;
  // 1. Before the oldest retained sample: nothing was recorded at all.
  if (oldest !== null) {
    const r = region(rect, win, win.start, oldest);
    if (r) {
      ctx.save();
      ctx.beginPath(); ctx.rect(r.x0, rect.y, r.x1 - r.x0, rect.h); ctx.clip();
      ctx.strokeStyle = ink.foreground;
      ctx.globalAlpha = .1;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = r.x0 - rect.h; x < r.x1; x += 6) {
        ctx.moveTo(x, rect.y + rect.h); ctx.lineTo(x + rect.h, rect.y);
      }
      ctx.stroke();
      ctx.restore();
      if (r.x1 < rect.x + rect.w) {
        ctx.save();
        ctx.strokeStyle = ink.faint; ctx.globalAlpha = .7; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(Math.round(r.x1) + .5, rect.y); ctx.lineTo(Math.round(r.x1) + .5, rect.y + rect.h);
        ctx.stroke(); ctx.restore();
      }
      if (options.labels && r.x1 - r.x0 >= 96)
        label(ctx, "Oldest recorded · " + clockLabel(oldest, 60_000), r.x0 + 8, rect.y + 6, ink.muted, r.x1 - r.x0 - 16);
    }
  }
  const recordedFrom = oldest ?? win.start;
  const liveFrom = o.liveOldestAt ?? null;
  // 2. Series the recorder does not archive: only the live ring exists.
  if (o.notRecorded && liveFrom !== null) {
    for (const [a,b] of o.loaded ?? [[recordedFrom, liveFrom]]) {
    const r = region(rect, win, Math.max(recordedFrom,a), Math.min(liveFrom,b));
    if (r) {
      ctx.save();
      ctx.fillStyle = ink.foreground; ctx.globalAlpha = .03;
      ctx.fillRect(r.x0, rect.y, r.x1 - r.x0, rect.h);
      ctx.restore();
      dottedBaseline(ctx, rect, r.x0, r.x1, ink);
      if (options.labels && r.x1 - r.x0 >= 150)
        label(ctx, "Not recorded for this series", r.x0 + 8, rect.y + 6, ink.muted, r.x1 - r.x0 - 16);
    }
    }
  }
  if (o.loaded) {
    // 3. Recorded but not (yet) loaded: skeleton while a request is in flight.
    const from = Math.max(win.start, recordedFrom);
    const to = Math.min(win.end, liveFrom ?? win.end);
    for (const [a, b] of missingIntervals(o.loaded, from, to, 0)) {
      const r = region(rect, win, a, b);
      if (!r || r.x1 - r.x0 < 1) continue;
      const pending = !!o.pending && o.pending[1] >= a && o.pending[0] <= b;
      const revealed = pending && now - (o.pendingSince ?? now) >= REVEAL_MS;
      if (o.loadError) {
        ctx.save(); ctx.fillStyle = ink.foreground; ctx.globalAlpha = .03;
        ctx.fillRect(r.x0, rect.y, r.x1 - r.x0, rect.h); ctx.restore();
        if (options.labels && r.x1 - r.x0 >= 96) label(ctx, "Couldn't load", r.x0 + 8, rect.y + 6, ink.muted, r.x1 - r.x0 - 16);
      } else if (revealed) {
        ctx.save(); ctx.fillStyle = ink.foreground; ctx.globalAlpha = .065;
        ctx.fillRect(r.x0, rect.y, r.x1 - r.x0, rect.h); ctx.restore();
        if (options.labels && r.x1 - r.x0 >= 96) label(ctx, "Loading", r.x0 + 8, rect.y + 6, ink.muted, r.x1 - r.x0 - 16);
      }
    }
  }
  // 4. Recorder restarts.
  for (const at of options.sessionBoundaries ?? []) {
    const span = win.end - win.start;
    if (at < win.start || at > win.end || !(span > 0)) continue;
    const x = Math.round(rect.x + (at - win.start) * rect.w / span) + .5;
    ctx.save();
    ctx.strokeStyle = ink.muted; ctx.globalAlpha = .55; ctx.lineWidth = 1; ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(x, rect.y); ctx.lineTo(x, rect.y + rect.h); ctx.stroke();
    ctx.setLineDash([]); ctx.globalAlpha = .7; ctx.fillStyle = ink.muted;
    ctx.beginPath(); ctx.moveTo(x - 3.5, rect.y); ctx.lineTo(x + 3.5, rect.y); ctx.lineTo(x, rect.y + 5); ctx.closePath(); ctx.fill();
    ctx.restore();
    if (options.labels) label(ctx, "New session", x + 7, rect.y + 6, ink.faint, 90);
  }
}

/** Vertical grid positions (plot-relative). Live: equal divisions; history: wall-clock ticks. */
export function timeGridXs(win: Window, width: number, live: boolean, divisions: number): number[] {
  if (live) return Array.from({ length: Math.max(0, divisions - 1) }, (_, n) => (n + 1) / divisions * width);
  return absoluteTicks(win.end, win.end - win.start, width).map(tick => tick.x);
}

/**
 * Footer axis: relative labels while live, wall-clock ticks (>= 72px pitch)
 * while viewing history. There is deliberately no retention track or thumb:
 * position in time is carried by the status offset, the clock labels and the
 * "before oldest recorded" hatch, never by scrollbar-like chrome.
 */
export function drawTimeAxis(
  ctx: CanvasRenderingContext2D, width: number, height: number,
  plotX: number, plotWidth: number, win: Window, live: boolean, ink: OverlayInk,
  options: { clear?: boolean } = {},
): void {
  // Opaque canvases (alpha: false) paint the band themselves: clearRect would turn it black.
  if (options.clear !== false) ctx.clearRect(0, 0, width, height);
  ctx.font = "11px Inter, Segoe UI, system-ui, sans-serif";
  ctx.textBaseline = "top";
  const span = win.end - win.start;
  if (live) {
    const [left, middle, right] = relativeLabels(span);
    ctx.fillStyle = ink.muted;
    ctx.textAlign = "left"; ctx.fillText(left, plotX, 1);
    ctx.textAlign = "center"; ctx.fillText(middle, plotX + plotWidth / 2, 1);
    ctx.fillStyle = ink.foreground;
    ctx.textAlign = "right"; ctx.fillText(right, plotX + plotWidth, 1);
    return;
  }
  ctx.textAlign = "center";
  for (const tick of absoluteTicks(win.end, span, plotWidth)) {
    if (tick.x < 28 || tick.x > plotWidth - 28) continue;
    ctx.fillStyle = tick.emphasis ? ink.foreground : ink.muted;
    ctx.font = (tick.emphasis ? "600 " : "") + "11px Inter, Segoe UI, system-ui, sans-serif";
    ctx.fillText(tick.label, plotX + tick.x, 1);
  }
}
