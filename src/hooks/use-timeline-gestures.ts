import { useEffect, useRef, type RefObject } from "react";
import { telemetryTimeline } from "../lib/telemetry-timeline";
import { SPAN_PRESETS_MS, type GestureContext } from "../lib/time-viewport";

/**
 * Pan / zoom / keyboard input for a time graph, bound to the shared viewport.
 *
 * - Drag (primary or middle button) with pointer capture; a 4 px threshold
 *   keeps clicks (logical-CPU focus) working, and a drag never fires a click.
 * - Horizontal wheel / trackpad deltaX and Shift+wheel pan 1:1.
 * - Ctrl+wheel and trackpad pinch zoom, anchored under the cursor.
 * - Vertical mouse-wheel notches pan on hero charts only, after a short dwell
 *   and never right after the surrounding panel scrolled, so page scrolling
 *   is not hijacked by a chart passing under the pointer.
 * - Keys: ←/→ (Shift ×5), PageUp/PageDown, Home, End, +/−, Space.
 * No React state is touched by any of these handlers.
 */
export type TimelineGestureOptions = {
  /** Plot rectangle in client coordinates (zoom anchor, px ↔ time scale). */
  plot: () => { left: number; width: number } | null;
  /** This chart's live right edge: its newest sample time. */
  anchorAt: () => number | undefined;
  /** Vertical mouse wheel pans time (Performance main chart, Hardware trend). */
  heroWheel?: boolean;
  /** A nested vertical scroller (logical-CPU tiles) owns vertical wheel. */
  ownsVerticalWheel?: () => boolean;
  /** Preserve tile navigation on matrix surfaces. */
  ownsKey?: (event: KeyboardEvent) => boolean;
  /** Drag started/ended: hide hover, switch cursor. */
  onDrag?: (dragging: boolean) => void;
};

const DWELL_MS = 120;
const SCROLL_GUARD_MS = 200;
const LINE_PX = 40;
const NOTCH_MIN = 50;

// Track recent scrolling of anything that is not a time graph.
const chartRoots = new Set<HTMLElement>();
let foreignScrollAt = 0;
let scrollListener = false;
function watchForeignScroll() {
  if (scrollListener || typeof document === "undefined") return;
  scrollListener = true;
  document.addEventListener("scroll", event => {
    const target = event.target;
    if (target instanceof Node) for (const root of chartRoots) if (root.contains(target)) return;
    foreignScrollAt = performance.now();
  }, { capture: true, passive: true });
}

export function useTimelineGestures(ref: RefObject<HTMLElement | null>, options: TimelineGestureOptions): void {
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    watchForeignScroll();
    chartRoots.add(element);
    let pointerId: number | null = null;
    let captured = false;
    let suppressClick = false;
    let enteredAt = 0;

    const context = (): GestureContext => {
      const plot = latest.current.plot();
      return { widthPx: plot?.width ?? element.clientWidth, anchorAt: latest.current.anchorAt() };
    };
    const finish = (event: PointerEvent, cancelled: boolean) => {
      if (pointerId !== event.pointerId) return;
      pointerId = null;
      const dragged = cancelled ? (telemetryTimeline.cancelDrag(), captured) : telemetryTimeline.dragEnd(event.timeStamp);
      if (captured && element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
      if (captured || dragged) {
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 0);
      }
      if (captured) {
        delete element.dataset.dragging;
        latest.current.onDrag?.(false);
      }
      captured = false;
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 0 && event.button !== 1) return;
      if (event.button === 1) event.preventDefault(); // no autoscroll glyph
      pointerId = event.pointerId;
      captured = false;
      telemetryTimeline.dragStart(event.clientX, event.timeStamp, context());
    };
    const move = (event: PointerEvent) => {
      if (pointerId !== event.pointerId) return;
      if (!telemetryTimeline.dragMove(event.clientX, event.timeStamp)) return;
      if (!captured) {
        captured = true;
        try { element.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
        element.dataset.dragging = "true";
        latest.current.onDrag?.(true);
      }
    };
    const up = (event: PointerEvent) => finish(event, false);
    const cancel = (event: PointerEvent) => finish(event, true);
    const click = (event: MouseEvent) => {
      if (!suppressClick) return;
      event.stopPropagation();
      event.preventDefault();
    };
    const enter = () => { enteredAt = performance.now(); };
    const wheel = (event: WheelEvent) => {
      const plot = latest.current.plot();
      const width = plot?.width ?? element.clientWidth;
      const scale = event.deltaMode === 1 ? LINE_PX : event.deltaMode === 2 ? width * 0.9 : 1;
      let dx = event.deltaX * scale, dy = event.deltaY * scale;
      if (event.ctrlKey) {
        // WebView2 reports trackpad pinch as ctrl+wheel: never zoom the page.
        event.preventDefault();
        const fraction = plot ? (event.clientX - plot.left) / Math.max(1, plot.width) : 1;
        telemetryTimeline.zoom(Math.exp(dy * 0.0015), Math.max(0, Math.min(1, fraction)));
        return;
      }
      if (event.shiftKey && dx === 0) { dx = dy; dy = 0; }
      if (Math.abs(dx) > Math.abs(dy)) {
        event.preventDefault();
        telemetryTimeline.panPixels(dx, context());
        return;
      }
      if (!dy || latest.current.ownsVerticalWheel?.() || !latest.current.heroWheel) return;
      const now = performance.now();
      if (now - enteredAt < DWELL_MS || now - foreignScrollAt < SCROLL_GUARD_MS) return;
      const notch = event.deltaMode !== 0 || (Math.abs(event.deltaY) >= NOTCH_MIN && Number.isInteger(event.deltaY));
      if (!notch) return; // precise vertical trackpad scroll belongs to the page
      event.preventDefault();
      telemetryTimeline.impulse(dy, context());
    };
    const key = (event: KeyboardEvent) => {
      if (event.target !== element || event.altKey || event.ctrlKey || event.metaKey || latest.current.ownsKey?.(event)) return;
      const ctx = context();
      const presets = SPAN_PRESETS_MS as readonly number[];
      const span = telemetryTimeline.spanMs();
      switch (event.key) {
        case "ArrowLeft": telemetryTimeline.step(event.shiftKey ? -0.25 : -0.05, ctx); break;
        case "ArrowRight": telemetryTimeline.step(event.shiftKey ? 0.25 : 0.05, ctx); break;
        case "PageUp": telemetryTimeline.step(-0.9, ctx); break;
        case "PageDown": telemetryTimeline.step(0.9, ctx); break;
        case "Home": telemetryTimeline.goOldest(ctx); break;
        case "End": telemetryTimeline.goLive(); break;
        case "+": case "=": {
          const next = [...presets].reverse().find(p => p < span - 1);
          if (next) telemetryTimeline.setSpan(next); break;
        }
        case "-": case "_": {
          const next = presets.find(p => p > span + 1);
          if (next) telemetryTimeline.setSpan(next); break;
        }
        case " ": telemetryTimeline.togglePause(ctx); break;
        default: return;
      }
      event.preventDefault();
    };
    element.addEventListener("pointerdown", down);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", up);
    element.addEventListener("pointercancel", cancel);
    element.addEventListener("lostpointercapture", cancel);
    element.addEventListener("click", click, true);
    element.addEventListener("pointerenter", enter);
    element.addEventListener("wheel", wheel, { passive: false });
    element.addEventListener("keydown", key);
    return () => {
      chartRoots.delete(element);
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", up);
      element.removeEventListener("pointercancel", cancel);
      element.removeEventListener("lostpointercapture", cancel);
      element.removeEventListener("click", click, true);
      element.removeEventListener("pointerenter", enter);
      element.removeEventListener("wheel", wheel);
      element.removeEventListener("keydown", key);
      if (pointerId !== null) telemetryTimeline.cancelDrag();
    };
  }, [ref]);
}
