import type { ReactNode } from "react";
import { Grid3X3, Pause, Play } from "lucide-react";
import { IconButton } from "./ui/workbench";
import { TimelineActions } from "./timeline-controls";

/** 40px detail heading: title left, device/model muted on the same line, actions far right. */
export function PerformanceHeading({ name, subtitle, actions }: {
  name: string; subtitle?: string; actions?: ReactNode;
}) {
  return <header className="perf-detail-heading">
    <div className="performance-resource-identity">
      <h2 title={name}>{name}</h2>
      {subtitle && subtitle !== name && <p title={subtitle}>{subtitle}</p>}
    </div>
    {actions && <div className="performance-heading-actions">{actions}</div>}
  </header>;
}

/**
 * Chart actions. By default they drive the shared telemetry timeline (span
 * presets, Live/Pause). The Composition surface keeps its own time camera and
 * passes `span`/`onSpan` to use the legacy 60/90 s controls.
 */
export function PerformanceGraphActions({ span, grid, paused, onSpan, onGrid, onPause, anchorAt }: {
  span?: 60 | 90;
  grid: boolean;
  paused?: boolean;
  onSpan?: (span: 60 | 90) => void;
  onGrid: () => void;
  onPause?: () => void;
  anchorAt?: () => number | undefined;
}) {
  if (!onSpan) return <TimelineActions grid={grid} onGrid={onGrid} anchorAt={anchorAt}/>;
  const gridLabel = grid ? "Hide graph grid" : "Show graph grid";
  const pauseLabel = paused ? "Resume history" : "Pause history";
  return <div className="performance-graph-actions">
    <div className="gpu-layout-segment" role="group" aria-label="History window">
      <button type="button" aria-pressed={span === 60} onClick={() => onSpan(60)}>60s</button>
      <button type="button" aria-pressed={span === 90} onClick={() => onSpan(90)}>90s</button>
    </div>
    <IconButton className="performance-graph-icon" aria-pressed={grid}
      label={gridLabel} onClick={onGrid}><Grid3X3 aria-hidden="true"/></IconButton>
    {onPause && <IconButton className="performance-graph-icon" aria-pressed={paused}
      label={pauseLabel} onClick={onPause}>
      {paused ? <Play aria-hidden="true"/> : <Pause aria-hidden="true"/>}
    </IconButton>}
  </div>;
}
