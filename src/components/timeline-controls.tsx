import { useEffect, useRef } from "react";
import { ChevronsRight, Grid3X3, Pause, Play } from "lucide-react";
import "../timeline.css";
import { IconButton } from "./ui/workbench";
import { telemetryTimeline, useTimeline } from "../lib/telemetry-timeline";
import { SPAN_PRESETS_MS, formatOffset, formatSpan } from "../lib/time-viewport";
import { pointTimeLabel } from "../lib/time-axis";

/**
 * Live / history status for the chart toolbar (left of the spacer, so the
 * right-hand cluster never shifts). Live: a static dot + "Live". History: one
 * quiet outlined button "−4m 12s | Live ⏭ End" that glides back to now.
 */
export function TimelineStatus() {
  const view = useTimeline();
  const offsetRef = useRef<HTMLSpanElement>(null);
  const announceRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (view.live) return;
    let last = "";
    const write = () => {
      const frame = telemetryTimeline.frame();
      const text = formatOffset(Date.now() - frame.endAt);
      if (text !== last && offsetRef.current) { offsetRef.current.textContent = text; last = text; }
    };
    write();
    let throttle = 0;
    const off = telemetryTimeline.subscribeFrame(() => {
      if (throttle) return;
      throttle = window.setTimeout(() => { throttle = 0; write(); }, 250);
    });
    const timer = window.setInterval(write, 1000);
    return () => { off(); window.clearInterval(timer); window.clearTimeout(throttle); };
  }, [view.live]);
  // Throttled, transition-only announcement for assistive technology.
  useEffect(() => {
    const node = announceRef.current;
    if (!node) return;
    const timer = window.setTimeout(() => {
      node.textContent = view.live ? "Live."
        : view.endAt ? "Viewing history at " + pointTimeLabel(view.endAt) + "." : "";
    }, view.live ? 0 : 600);
    return () => window.clearTimeout(timer);
  }, [view.live, view.moving ? 0 : view.endAt]);
  return <span className="timeline-status">
    {view.live
      ? <span className="timeline-live" title="Following new samples. Drag, scroll or press ← to view history.">
          <span className="wb-live-dot" aria-hidden="true"/>Live
        </span>
      : <button type="button" className="wb-btn is-sm is-outline timeline-return"
          onClick={() => telemetryTimeline.goLive()} aria-keyshortcuts="End"
          title={"Viewing " + (view.endAt ? pointTimeLabel(view.endAt) : "history") + " · Return to live (End)"}>
          <span className="wb-live-dot is-off" aria-hidden="true"/>
          <span className="timeline-offset" ref={offsetRef}/>
          <span className="timeline-divider" aria-hidden="true"/>
          <span className="timeline-return-label">Live</span>
          <ChevronsRight aria-hidden="true"/>
        </button>}
    <span className="gpu-matrix-accessible" role="status" aria-live="polite" ref={announceRef}/>
  </span>;
}

/** Span presets (1m · 5m · 15m · 1h) plus a transient segment for a custom Ctrl+wheel zoom. */
export function TimelineSpan() {
  const { spanMs } = useTimeline();
  const presets = SPAN_PRESETS_MS as readonly number[];
  const options = presets.includes(spanMs) ? presets : [...presets, spanMs].sort((a, b) => a - b);
  return <div className="gpu-layout-segment timeline-span" role="group"
    aria-label="Graph time span" title="Ctrl + wheel to zoom">
    {options.map(value => <button key={value} type="button" aria-pressed={value === spanMs}
      className={presets.includes(value) ? undefined : "is-custom"}
      onClick={() => telemetryTimeline.setSpan(value)}>{formatSpan(value)}</button>)}
  </div>;
}

/** Right-hand chart actions: span, grid, and Pause (= stop following at now). */
export function TimelineActions({ grid, onGrid, anchorAt }: {
  grid: boolean; onGrid: () => void; anchorAt?: () => number | undefined;
}) {
  const { live } = useTimeline();
  const gridLabel = grid ? "Hide graph grid" : "Show graph grid";
  return <div className="performance-graph-actions">
    <TimelineSpan/>
    <IconButton className="performance-graph-icon" aria-pressed={grid}
      label={gridLabel} onClick={onGrid}><Grid3X3 aria-hidden="true"/></IconButton>
    <IconButton className="performance-graph-icon" aria-pressed={!live}
      label={live ? "Pause at now" : "Resume live"} aria-keyshortcuts={live ? "Space" : "End"}
      onClick={() => telemetryTimeline.togglePause({ widthPx: 600, anchorAt: anchorAt?.() })}>
      {live ? <Pause aria-hidden="true"/> : <Play aria-hidden="true"/>}
    </IconButton>
  </div>;
}
