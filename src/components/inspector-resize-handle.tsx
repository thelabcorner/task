import { useRef } from "react";
import {
  DEFAULT_INSPECTOR_WIDTH, MAX_INSPECTOR_WIDTH, MIN_INSPECTOR_WIDTH, clampInspectorWidth,
} from "../lib/layout-preferences";

export function InspectorResizeHandle({ width, onCommit, shellRef }: {
  width: number;
  onCommit: (next: number) => void;
  shellRef: React.RefObject<HTMLDivElement | null>;
}) {
  const drag = useRef<{ pointerId: number; x: number; width: number; latest: number } | null>(null);
  const setVisualWidth = (next: number) => {
    shellRef.current?.style.setProperty("--inspector-width", next + "px");
  };
  return <div role="separator" tabIndex={0} aria-label="Resize process inspector"
    aria-orientation="vertical" aria-valuemin={MIN_INSPECTOR_WIDTH}
    aria-valuemax={MAX_INSPECTOR_WIDTH} aria-valuenow={width}
    className="inspector-resize-handle" title="Drag to resize · Double-click to reset"
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointerId: event.pointerId, x: event.clientX, width, latest: width };
    }}
    onPointerMove={event => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      current.latest = clampInspectorWidth(current.width + current.x - event.clientX);
      setVisualWidth(current.latest);
    }}
    onPointerUp={event => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      drag.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      onCommit(current.latest);
    }}
    onPointerCancel={() => { drag.current = null; setVisualWidth(width); }}
    onLostPointerCapture={() => {
      if (drag.current) { drag.current = null; setVisualWidth(width); }
    }}
    onDoubleClick={() => onCommit(DEFAULT_INSPECTOR_WIDTH)}
    onKeyDown={event => {
      const step = event.shiftKey ? 32 : 12;
      const delta = event.key === "ArrowLeft" ? step
        : event.key === "ArrowRight" ? -step : 0;
      if (delta) {
        event.preventDefault(); event.stopPropagation();
        onCommit(clampInspectorWidth(width + delta));
      } else if (event.key === "Home") {
        event.preventDefault(); event.stopPropagation(); onCommit(DEFAULT_INSPECTOR_WIDTH);
      }
    }}/>
}
