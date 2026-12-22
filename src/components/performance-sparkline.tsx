import { memo, useEffect, useRef } from "react";
import {
  interpolateObservedMotion, observedTraceMotion, performanceSparklinePoints,
  sameSparkSamples, PERFORMANCE_SPARK_MAX_SAMPLES, type ObservedMotion, type PerformanceSparkPoint,
} from "../lib/performance-sparkline-geometry";
import { paintTrendInk, TREND_ARRIVAL_MS, trendArrivalProgress } from "../lib/trend-ink";
import { isTaskSuspended, subscribeTaskActivity } from "../lib/window-activity";
import { chartFrames } from "../lib/frame-scheduler";

export type PerformanceTone = "cpu" | "memory" | "disk" | "network" | "gpu";

type SparkInput = {
  values: readonly number[];
  timestamps?: readonly number[];
  cadenceMs?: readonly number[];
  gapMs?: number;
  motionKey?: string;
  /** Compact sensor previews do not need a prolonged arrival animation. */
  motionPolicy?: "animated" | "instant";
};

function sameTimes(a?: readonly number[], b?: readonly number[]) {
  return a === b || (!!a && !!b && sameSparkSamples(a, b));
}

function singleUntimedAppend(old: SparkInput, next: SparkInput) {
  if (old.timestamps || next.timestamps) return false;
  const a = old.values.slice(-PERFORMANCE_SPARK_MAX_SAMPLES);
  const b = next.values.slice(-PERFORMANCE_SPARK_MAX_SAMPLES);
  const retained = b.slice(0, -1);
  return a.length > 0 && retained.length > 0 && a.every(Number.isFinite) && b.every(Number.isFinite)
    && (b.length === a.length + 1 || (a.length === b.length && b.length === PERFORMANCE_SPARK_MAX_SAMPLES))
    && sameSparkSamples(a.slice(-retained.length), retained);
}

/**
 * Same Canvas ink, observed-window geometry and 460ms arrival treatment as
 * before. Animation is presentation-only, matched to measured identities.
 * A replacement or topology change is never disguised as a sample arrival.
 */
export const PerformanceSparkline = memo(function PerformanceSparkline({
  values, timestamps, tone, gapMs, motionKey, cadenceMs, motionPolicy,
}: SparkInput & { tone: PerformanceTone; percent?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const input = useRef<SparkInput>({ values, timestamps, gapMs, motionKey, cadenceMs, motionPolicy });
  const update = useRef<(next: SparkInput) => void>(() => {});
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;
    let width = 0, height = 0, frame = 0;
    let color = "#679cb8";
    let displayed: readonly PerformanceSparkPoint[] = [];
    let motion: ObservedMotion | null = null;
    let phase = 1;
    let started = 0;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const recolor = () => {
      const css = getComputedStyle(canvas);
      color = css.getPropertyValue(tone === "cpu" ? "--chart-cpu"
        : tone === "memory" ? "--chart-memory"
        : "--perf-" + tone).trim() || css.getPropertyValue("--task-accent").trim() || "#679cb8";
    };
    const geometry = (data: SparkInput) => performanceSparklinePoints(
      data.values, width, height, "relative", data.timestamps, data.values, data.gapMs, data.cadenceMs,
    ).reverse();
    const paint = () => {
      if (!width || !height || isTaskSuspended()) return;
      paintTrendInk(ctx, displayed, width, height, color, motion?.arrival ? phase : 1);
    };
    const cancel = () => {
      if (frame) chartFrames.cancel(frame);
      frame = 0;
      motion = null;
      phase = 1;
    };
    const settle = () => {
      cancel();
      displayed = geometry(input.current);
      paint();
    };
    const tick = (time: number) => {
      frame = 0;
      if (!motion || isTaskSuspended()) return;
      phase = trendArrivalProgress(time - started);
      displayed = interpolateObservedMotion(motion, phase);
      if (time - started >= TREND_ARRIVAL_MS) {
        motion = null;
        phase = 1;
      }
      paint();
      if (motion) frame = chartFrames.request(tick);
    };
    update.current = (next) => {
      const old = input.current;
      input.current = next;
      const sameSource = old.motionKey === next.motionKey && old.gapMs === next.gapMs
        &&old.motionPolicy===next.motionPolicy;
      if (sameSource && sameSparkSamples(old.values, next.values) && sameTimes(old.timestamps, next.timestamps) && sameTimes(old.cadenceMs,next.cadenceMs)) return;
      const target = geometry(next);
      const plan = next.motionPolicy!=="instant"&&sameSource && !reduced.matches && !isTaskSuspended()
        ? observedTraceMotion(target, displayed, singleUntimedAppend(old, next)) : null;
      cancel();
      if (!plan) {
        displayed = target;
        paint();
        return;
      }
      motion = plan;
      displayed = plan.from;
      phase = 0;
      started = performance.now();
      paint();
      frame = chartFrames.request(tick);
    };
    const measure = () => {
      const rect = canvas.getBoundingClientRect();
      const w = Math.round(rect.width), h = Math.round(rect.height);
      if (w <= 0 || h <= 0) { width = height = 0; cancel(); displayed = []; return; }
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pixelW = Math.round(w * dpr), pixelH = Math.round(h * dpr);
      const changed = width !== w || height !== h || canvas.width !== pixelW || canvas.height !== pixelH;
      if (!changed) return;
      width = w; height = h;
      if (canvas.width !== pixelW || canvas.height !== pixelH) {
        canvas.width = pixelW; canvas.height = pixelH;
      }
      ctx.setTransform(pixelW / w, 0, 0, pixelH / h, 0, 0);
      settle();
    };
    recolor();
    const resize = new ResizeObserver(measure);
    resize.observe(canvas);
    const theme = new MutationObserver(() => { recolor(); paint(); });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const visibility = () => {
      if (isTaskSuspended()) cancel();
      else { measure(); settle(); }
    };
    const motionPreference = () => { if (reduced.matches) settle(); };
    document.addEventListener("visibilitychange", visibility);
    reduced.addEventListener("change", motionPreference);
    const unsubscribeActivity = subscribeTaskActivity(visibility);
    measure();
    return () => {
      resize.disconnect(); theme.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      reduced.removeEventListener("change", motionPreference);
      unsubscribeActivity();
      cancel();
      update.current = () => {};
    };
  }, [tone]);
  useEffect(() => {
    update.current({ values, timestamps, gapMs, motionKey, cadenceMs, motionPolicy });
  }, [values, timestamps, gapMs, motionKey, tone, cadenceMs, motionPolicy]);
  return <canvas ref={canvasRef} className="performance-sparkline"
    data-tone={tone} data-window="observed" data-samples={values.length}
    data-phase={values.length >= PERFORMANCE_SPARK_MAX_SAMPLES ? "scrolling"
      : values.length ? "filling" : "empty"}
    data-ink="process-header" aria-hidden="true" role="presentation"/>;
});
