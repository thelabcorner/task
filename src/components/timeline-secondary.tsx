import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { telemetryTimeline } from "../lib/telemetry-timeline";
import { useTimelineGestures } from "../hooks/use-timeline-gestures";
import { clockLabel } from "../lib/time-axis";
import { SPAN_PRESETS_MS, formatSpan } from "../lib/time-viewport";
import type { MenuEntry } from "./context-menu";

/**
 * Shared camera plumbing for the secondary telemetry plots (disk/network
 * transfer, GPU engines, memory, volumes). They follow the hero chart's
 * viewport, accept the same drag / horizontal-wheel / Ctrl-zoom input, and
 * repaint imperatively per camera frame: no React state per animation frame.
 */
export type PaintWindow = { spanMs: number; endAt: number | undefined; moving: boolean };

/** Window for this paint. `endAt` is undefined while live (each series anchors at its newest sample). */
export function timelineWindow(): PaintWindow {
  const frame = telemetryTimeline.frame();
  return { spanMs: frame.spanMs, endAt: frame.live ? undefined : frame.endAt, moving: frame.motion !== "idle" };
}

/** Repaint on every camera frame (pan, zoom, glide). The latest callback is used without resubscribing. */
export function useTimelineRepaint(repaint: () => void): void {
  const latest = useRef(repaint);
  latest.current = repaint;
  useEffect(() => telemetryTimeline.subscribeFrame(() => latest.current()), []);
}

/** Secondary-plot input: drag / horizontal wheel / Ctrl+wheel / keys move the shared camera. */
export function useSecondaryTimeline(ref: RefObject<HTMLElement | SVGSVGElement | null>,
  anchorAt: () => number | undefined, options?: { plot?: () => { left: number; width: number } | null; ownsKey?: (event: KeyboardEvent) => boolean }): void {
  useTimelineGestures(ref as RefObject<HTMLElement | null>, {
    plot: options?.plot ?? (() => {
      const rect = ref.current?.getBoundingClientRect();
      return rect && rect.width > 0 ? { left: rect.left, width: rect.width } : null;
    }),
    anchorAt,
    ownsKey: options?.ownsKey,
  });
}

/** Newest finite timestamp of a series: the plot's live right edge. */
export function newestTime(times: readonly number[]): number | undefined {
  for (let i = times.length - 1; i >= 0; i--) if (Number.isFinite(times[i]) && times[i] > 0) return times[i];
  return undefined;
}

/** Nearest real sample at or before `endAt` (or the newest sample while live). Never interpolated. */
export function valueAsOf(values: readonly number[], times: readonly number[],
  endAt: number | undefined): number | undefined {
  const n = Math.min(values.length, times.length);
  if (endAt === undefined) return values.at(-1);
  let lo = 0, hi = n;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] <= endAt) lo = mid + 1; else hi = mid; }
  return lo > 0 ? values[lo - 1] : undefined;
}

/**
 * Footer for a secondary plot: span → "now" while live, the wall-clock range
 * while viewing history. Labels are written imperatively per camera frame.
 */
export function TimelineFoot({ note, className = "gpu-dashboard-timeaxis" }: {
  note?: ReactNode; className?: string;
}) {
  const left = useRef<HTMLSpanElement>(null);
  const right = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let last = "";
    const write = () => {
      const frame = telemetryTimeline.frame();
      const from = frame.live ? formatSpan(frame.spanMs) + " ago" : clockLabel(frame.endAt - frame.spanMs, frame.spanMs);
      const to = frame.live ? "now" : clockLabel(frame.endAt, frame.spanMs);
      const key = from + "|" + to;
      if (key === last) return;
      last = key;
      if (left.current) left.current.textContent = from;
      if (right.current) right.current.textContent = to;
    };
    write();
    const offFrame = telemetryTimeline.subscribeFrame(write);
    const offCoarse = telemetryTimeline.subscribe(write);
    const timer = window.setInterval(write, 1000);
    return () => { offFrame(); offCoarse(); window.clearInterval(timer); };
  }, []);
  return <div className={className}>
    <span ref={left} className="timeline-foot-edge"/>
    {note !== undefined && <span>{note}</span>}
    <span ref={right} className="timeline-foot-edge"/>
  </div>;
}

/** Context-menu entries shared by every telemetry plot: pause/live and the span presets. */
export function timelineMenuEntries(anchorAt: () => number | undefined): MenuEntry[] {
  const live = telemetryTimeline.isLive();
  const spanMs = telemetryTimeline.spanMs();
  return [
    live
      ? { id: "timeline-pause", label: "Pause at now", shortcut: "Space",
          onSelect: () => telemetryTimeline.pause({ widthPx: 600, anchorAt: anchorAt() }) }
      : { id: "timeline-live", label: "Return to live", shortcut: "End",
          onSelect: () => telemetryTimeline.goLive() },
    { id: "timeline-span", label: "Time span", submenu: (SPAN_PRESETS_MS as readonly number[]).map(ms => ({
      id: "span-" + ms, label: formatSpan(ms), checked: spanMs === ms,
      onSelect: () => telemetryTimeline.setSpan(ms) })) },
  ];
}
