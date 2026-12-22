import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { SearchX, X } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { PerformanceSparkline, type PerformanceTone } from "./performance-sparkline";
import { RecordedDeviceSparkline } from "./recorded-device-sparkline";
import { ScrollView } from "./scroll-view";
import { cn } from "../lib/utils";
import { ResourceIcon, WarmingLabel } from "./ui/workbench";
import { EmptyRow, PaneFooter, PaneHeader, WbButton } from "./ui/workbench";
import { getPerformanceScrollOffset, usePerformanceScroll } from "../lib/performance-scroll-session";

export type PerformanceResource = {
  id: string;
  tone: PerformanceTone;
  name: string;
  detail: string;
  values: readonly number[];
  timestamps: readonly number[];
  sequences?: readonly number[];
  recordingSessions?: readonly (string | null)[];
  frameCapturedAt?: readonly number[];
  /** Device family time key in the telemetry map (recorder-merge provenance). */
  timeKey?: string;
  percent: boolean;
  available: boolean;
  /** First sample not yet received: render a breathing dot + "Measuring", never a value. */
  warming?: boolean;
};
/** Rail row pitch: keep in sync with `.performance-resource-row { height }` in performance.css. */
const ROW_PITCH = 40;

/** Only live entries in the observed viewport own a canvas or animation loop. */
export const PerformanceResourceItem = memo(function PerformanceResourceItem({ resource, selected, onSelect, historical = false }: {
  resource: PerformanceResource;
  selected: boolean;
  onSelect: (id: string) => void;
  historical?: boolean;
}) {
  const measured = resource.values.reduce((count, value) => count + Number(Number.isFinite(value)), 0);
  return <button type="button" className={cn("resource-item", selected && "active")}
    aria-pressed={selected}
    title={resource.name + " · " + resource.detail + " · "
      + measured + " measured samples (observed window; relative thumbnail scale)"}
    onClick={() => onSelect(resource.id)}>
    <span className="resource-item-copy">
      <strong><ResourceIcon kind={resource.tone}/><span>{resource.name}</span></strong>
      {resource.warming
        ? <small><WarmingLabel>{resource.detail}</WarmingLabel></small>
        : <small>{resource.detail}</small>}
    </span>
    {historical
      ? <RecordedDeviceSparkline values={resource.values} timestamps={resource.timestamps} tone={resource.tone}/>
      : <span className="resource-item-preview" data-empty={measured===0} aria-hidden="true">
        <PerformanceSparkline values={resource.values} timestamps={resource.timestamps}
          tone={resource.tone} percent={resource.percent}/>
        {measured===0 && <span className="resource-item-preview-empty">—</span>}
      </span>}
  </button>;
});

export function PerformanceResourceRail({ resources, filterKey, selected, onSelect, controls,
  emptyMessage, onReset, availability, totalCount }: {
  resources: readonly PerformanceResource[];
  filterKey: string;
  selected: string;
  onSelect: (id: string) => void;
  controls: ReactNode;
  emptyMessage: string;
  onReset: () => void;
  availability: readonly string[];
  totalCount: number;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  usePerformanceScroll("rail",parentRef);
  const [initialScrollOffset]=useState(()=>getPerformanceScrollOffset("rail"));
  const getScrollElement = useCallback(() => parentRef.current, []);
  const estimateSize = useCallback(() => ROW_PITCH, []);
  const getItemKey = useCallback((index: number) => resources[index].id, [resources]);
  const virtual = useVirtualizer({
    count: resources.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    initialOffset: initialScrollOffset,
    overscan: 5,
  });
  const previousFilter = useRef(filterKey);
  useEffect(() => {
    if (previousFilter.current === filterKey) return;
    previousFilter.current = filterKey;
    // Filtering should reveal the first matching resource. Do not reset the
    // rail on ordinary live snapshots: its position is persisted by the view.
    virtual.scrollToOffset(0);
  }, [filterKey, virtual]);
  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!["ArrowDown","ArrowUp","Home","End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!resources.length) return;
    const index = resources.findIndex(resource => resource.id === selected);
    const next = event.key === "Home" ? 0 : event.key === "End" ? resources.length - 1
      : event.key === "ArrowUp" ? Math.max(0, index - 1)
      : Math.min(resources.length - 1, index + 1);
    onSelect(resources[next].id);
    virtual.scrollToIndex(next, {align:"auto"});
    // Focus stays in the owning viewport even if a virtual row is recycled.
    parentRef.current?.focus({preventScroll:true});
  };
  return <aside className="performance-rail" aria-label="Performance resources">
    <PaneHeader className="performance-rail-heading" title="Resources"
      count={resources.length===totalCount ? totalCount : resources.length+" / "+totalCount}/>
    <PaneHeader className="performance-rail-controls">{controls}</PaneHeader>
    <ScrollView className="performance-rail-scroll"
      viewportClassName="performance-rail-viewport"
      viewportRef={parentRef} viewportTabIndex={0}
      viewportOnKeyDown={handleKeyDown}
      label="Scroll performance resources" contentSizeKey={virtual.getTotalSize()}>
      <div className="performance-resource-virtual"
        style={{height:virtual.getTotalSize()+"px"}}
        data-resource-count={resources.length}>
        {virtual.getVirtualItems().map(item => {
          const resource = resources[item.index];
          return <div key={item.key} className="performance-resource-row"
            style={{transform:`translate3d(0,${item.start}px,0)`}}>
            <PerformanceResourceItem resource={resource} selected={resource.id === selected}
              onSelect={onSelect}/>
          </div>;
        })}
      </div>
      {!resources.length && <div className="performance-rail-empty">
        <EmptyRow icon={<SearchX aria-hidden="true"/>}>{emptyMessage}</EmptyRow>
        <WbButton variant="outline" size="sm" onClick={onReset}><X aria-hidden="true"/>Clear filters</WbButton>
      </div>}
    </ScrollView>
    {availability.length>0 && <PaneFooter className="performance-rail-notice">
      <span title={availability.join(" · ")}>{availability.join(" · ")}</span>
    </PaneFooter>}
  </aside>;
}
