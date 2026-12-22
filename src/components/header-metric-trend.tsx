import { memo, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { adaptiveHeaderTrace, advancingHeaderTrace, headerTraceCapacity, headerTrendLane, HEADER_TREND_HEIGHT, HEADER_TREND_MAX_DPR, HEADER_TREND_PITCH } from "../lib/adaptive-header-trend";
import { interpolatedLastSample, type HeaderTrendMode } from "../lib/header-trend";
import { paintTrendInk, trendArrivalProgress, TREND_ARRIVAL_MS } from "../lib/trend-ink";
import { isTaskSuspended, subscribeTaskActivity } from "../lib/window-activity";

type Tone = "cpu" | "memory" | "io";
type Props = {
  values: readonly number[];
  mode: HeaderTrendMode;
  tone: Tone;
  label: string;
  summary: string;
  animate?: boolean;
};
type TooltipPosition = { x: number; y: number };

function TrendPeek({ values, label, summary, tone, position }: {
  values: readonly number[]; label: string; summary: string;
  tone: Tone; position: TooltipPosition;
}) {
  // Full-width inspection is *separate* from the narrow column viewport.
  // Never stretch the small trace to fabricate more history.
  const width = 246, height = 72;
  const points = useMemo(() => adaptiveHeaderTrace(values, width, height, 2.8),
    [values]);
  const path = points.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ");
  const area = points.length >= 2
    ? `${path} L${points.at(-1)!.x.toFixed(2)},${height} L${points[0].x.toFixed(2)},${height} Z`
    : "";
  return createPortal(
    <div className="task-header-trend-peek" role="tooltip"
      style={{ left: position.x, top: position.y }} data-metric={tone}>
      <div className="task-header-trend-peek-head">
        <span>{label} · Recent activity</span><strong>{summary}</strong>
      </div>
      {points.length >= 1
        ? <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMinYMid meet"
          className="task-header-trend-peek-chart" aria-hidden="true">
          <path d={`M0,${height * .5}H${width}`} className="task-header-trend-peek-baseline"/>
          {points.length > 1 && <>
            <path d={area} className="task-header-trend-peek-fill"/>
            <path d={path} className="task-header-trend-peek-line"/>
          </>}
          <circle cx={points[0].x} cy={points[0].y} r="2" className="task-header-trend-peek-dot"/>
        </svg>
        : <div className="task-header-trend-peek-empty">Waiting for first measured sample</div>}
      <div className="task-header-trend-peek-foot"><span>Older <b>→</b> newest</span>
        <span>{Math.min(values.length, 90)} observed samples · Local relative scale</span></div>
    </div>, document.body);
}

/**
 * Fixed-pitch, viewport-clipped header trace flowing older → newer from
 * left to right. Resizing changes visible sample count, not temporal scale.
 * Typography wins.
 *
 * RequestAnimationFrame is active only for ~460ms on a new *real* measurement;
 * it does not create new samples, poll the OS or rerender React table rows.
 */
export const HeaderMetricTrend = memo(function HeaderMetricTrend({
  values, mode, tone, label, summary, animate = true,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const raf = useRef(0);
  const measured = useRef<readonly number[]>(values);
  const drawable = useRef<readonly number[]>(values);
  const arrivalPhase = useRef(1);
  const paint = useRef<() => void>(() => {});
  const measure = useRef<() => void>(() => {});
  const [peek, setPeek] = useState<TooltipPosition | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const parent = canvas?.closest<HTMLElement>('[role="columnheader"]');
    if (!canvas || !parent) return;
    let width = 0;
    let color = "#679cb8";
    let ctx: CanvasRenderingContext2D | null = null;
    const readColor = () => {
      const css = getComputedStyle(canvas);
      color = css.getPropertyValue(tone === "cpu" ? "--chart-cpu"
        : tone === "memory" ? "--chart-memory" : "--task-accent").trim() || "#679cb8";
    };
    const render = () => {
      if (!ctx || width < 32 || isTaskSuspended()) return;
      const h = HEADER_TREND_HEIGHT;
      ctx.clearRect(0, 0, width, h);
      const filling = measured.current.length <= headerTraceCapacity(width);
      canvas.dataset.phase = measured.current.length === 0 ? "empty" : filling ? "filling" : "scrolling";
      const points = advancingHeaderTrace(
        adaptiveHeaderTrace(drawable.current, width, h, undefined, measured.current),
        HEADER_TREND_PITCH, arrivalPhase.current, filling,
      );
      paintTrendInk(ctx, points, width, h, color, arrivalPhase.current);
    };
    const remeasure = () => {
      // Metric typography (including rate suffix) takes precedence over ink.
      const value = parent.querySelector<HTMLElement>(".column-total");
      const label = parent.querySelector<HTMLElement>(".column-metric-label");
      const textWidth = Math.max(value?.getBoundingClientRect().width ?? 0,
        label?.getBoundingClientRect().width ?? 0);
      const lane = headerTrendLane(parent.getBoundingClientRect().width, textWidth);
      canvas.dataset.layout = lane.enabled ? "clipped" : "hidden";
      canvas.style.width = lane.width + "px";
      canvas.style.visibility = lane.enabled ? "visible" : "hidden";
      if (!lane.enabled) { width = 0; return; }
      width = lane.width;
      const dpr = Math.min(window.devicePixelRatio || 1, HEADER_TREND_MAX_DPR);
      const x = Math.max(1, Math.round(width * dpr));
      const y = Math.max(1, Math.round(HEADER_TREND_HEIGHT * dpr));
      // The 2D context belongs to the canvas element, not to this effect
      // closure. React StrictMode (and every remount) re-runs this setup with
      // `ctx` reset to null while the bitmap may already have the target
      // size; a size-only guard would then never re-acquire the context and
      // the trace would stay "empty" forever even though measured samples
      // keep arriving. Re-acquire whenever this closure has no context yet.
      if (!ctx) ctx = canvas.getContext("2d", { alpha: true });
      if (canvas.width !== x || canvas.height !== y) {
        canvas.width = x; canvas.height = y;
      }
      ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
      render();
    };
    readColor();
    paint.current = render;
    measure.current = remeasure;
    const observer = new ResizeObserver(remeasure);
    observer.observe(parent);
    const theme = new MutationObserver(() => { readColor(); render(); });
    theme.observe(document.documentElement, {
      attributes: true, attributeFilter: ["data-theme"],
    });
    const onVisibility = () => {
      if (isTaskSuspended()) {
        cancelAnimationFrame(raf.current);
      } else {
        cancelAnimationFrame(raf.current);
        arrivalPhase.current = 1;
        drawable.current = measured.current;
        remeasure();
      }
    };
    const showPeek = () => {
      const rect = parent.getBoundingClientRect();
      const popWidth = Math.min(272,Math.max(0,innerWidth-16));
      const popHeight = 180;
      const y = rect.bottom + 8 + popHeight <= innerHeight - 8 ? rect.bottom + 8
        : rect.top - popHeight - 8 >= 8 ? rect.top - popHeight - 8
        : Math.max(8,Math.min(rect.bottom+8,innerHeight-popHeight-8));
      setPeek({ x: Math.max(8, Math.min(rect.left, innerWidth - popWidth - 8)), y });
    };
    const focus = () => showPeek();
    const blur = (event: FocusEvent) => {
      if (!parent.contains(event.relatedTarget as Node)) setPeek(null);
    };
    const onResize = () => { remeasure(); setPeek(null); };
    parent.addEventListener("pointerenter", showPeek);
    const hidePeek = () => setPeek(null);
    parent.addEventListener("pointerleave", hidePeek);
    parent.addEventListener("focusin", focus);
    parent.addEventListener("focusout", blur);
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);
    const unsubscribeActivity=subscribeTaskActivity(onVisibility);
    remeasure();
    return () => {
      observer.disconnect(); theme.disconnect();
      parent.removeEventListener("pointerenter", showPeek);
      parent.removeEventListener("pointerleave", hidePeek);
      parent.removeEventListener("focusin", focus);
      parent.removeEventListener("focusout", blur);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
      unsubscribeActivity();
      cancelAnimationFrame(raf.current);
      paint.current = () => {};
      measure.current = () => {};
    };
  }, [tone]);

  useEffect(() => {
    measure.current();
    const old = measured.current;
    measured.current = values;
    cancelAnimationFrame(raf.current);
    const last = values.at(-1);
    const previous = old.at(-1);
    const shouldAnimate = animate && old !== values && last !== undefined && previous !== undefined
      && values.length > 1 && !isTaskSuspended()
      && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const draw = (t: number) => {
      arrivalPhase.current = shouldAnimate ? t : 1;
      drawable.current = shouldAnimate ? interpolatedLastSample(values, previous ?? null, t) : values;
      paint.current();
    };
    if (!shouldAnimate) { draw(1); return; }
    // Starting state must be painted immediately: React may run this effect
    // after a tab switch or during refresh while RAF is not yet scheduled.
    draw(0);
    let began = 0;
    const tick = (timestamp: number) => {
      if (!began) began = timestamp;
      const t = Math.min(1, (timestamp - began) / TREND_ARRIVAL_MS);
      const progress = trendArrivalProgress(timestamp - began);
      draw(progress);
      if (t < 1 && !isTaskSuspended()) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [values, summary, label, animate]);

  return <>
    <canvas ref={canvasRef} className="process-header-trend" data-metric={tone} data-mode={mode}
      data-phase="empty"
      data-layout="hidden" data-direction="ltr" data-scale="relative" data-sample-pitch="3.25"
      data-sample-count={values.length} aria-hidden="true" role="presentation"/>
    {peek && <TrendPeek values={values} tone={tone} summary={summary} label={label}
      position={peek}/>}
  </>;
});
