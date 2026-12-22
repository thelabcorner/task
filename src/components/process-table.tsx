import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTableVirtualRows } from "../hooks/use-table-virtual-rows";
import { useTableColumnInteractions } from "../hooks/use-table-column-interactions";
import { AppWindow, CircleAlert, Clock3, SearchX } from "lucide-react";
import { BusyLabel, SkeletonRows } from "./ui/workbench";
import { ProcessTreeIndent } from "./process-tree-indent";
import { ProcessIcon } from "./process-icon";
import { ProcessColumnMenu, type ColumnMenuAnchor } from "./process-column-picker";
import { ScrollView } from "./scroll-view";
import { VirtualTableRows } from "./table-virtual-rows";
import { TableColumnHeader } from "./table-column-header";
import { HeaderMetricTrend } from "./header-metric-trend";
import type { MonitorHistory } from "../hooks/use-monitor";
import { clampColumnWidth, columnStyle, readColumnWidths, type ColumnWidths } from "../lib/column-layout";
import { processColumnGrid, PROCESS_COLUMN_DEFINITIONS } from "../lib/process-columns";
import {legacyProcessDensity,processRowHeight,type ProcessDensity} from "../lib/process-density";
import type { ProcessRow, SortKey } from "../lib/processes";
import { bytes, percent, processKey, rate } from "../lib/processes";
import { useUnits } from "../lib/unit-preferences";
import { type OutlineRow, type TreeGuide } from "../lib/process-tree";
import {reconcileProcessOutline,type ProcessOutline} from "../lib/process-outline";
import { visibleProcessRange, type ProcessSelectionGesture } from "../lib/process-selection";
import {visibleProcessBranch} from "../lib/process-tree-context";
import { heatAlpha } from "../lib/resource-heat";
import { formatUptime, uptimeSeconds } from "../lib/process-uptime";
import { formatProcessCpuTime } from "../lib/process-cpu-time";
import { CPU_CYCLE_DETAIL, CPU_TIME_PROCESS_DETAIL } from "../lib/cpu-metric-semantics";
import type { ListeningPort } from "../hooks/use-port-monitor";
import { htmlPortsForProcess } from "../lib/port-association";
import { cn } from "../lib/utils";
import { getProcessReputation, getReputationWorkState, subscribeReputationIdentity } from "../lib/process-reputation-store";

type TableProps = {
  rows: ProcessRow[];
  portsByPid?: ReadonlyMap<number, ListeningPort[]>;
  onOpenPorts?: (row:ProcessRow) => void;
  onOpenPort?: (port:ListeningPort)=>void;
  cpuTotal?: number;
  cpuSampleIntervalMs?: number;
  cpuSampleSource?: string;
  memoryTotal?: number;
  physicalMemoryBytes?: number;
  usedMemoryBytes?: number;
  history: MonitorHistory;
  animateHeaderTrend?: boolean;
  runningHistoricalKeys?: ReadonlySet<string>|null;
  dense: boolean;
  density?: ProcessDensity;
  visibleColumns: readonly SortKey[];
  columnOrder: readonly SortKey[];
  onChangeColumns: (columns: SortKey[]) => void;
  treeMode: boolean;
  collapsed: ReadonlySet<string>;
  selectedKey: string | null;
  selectedKeys?: ReadonlySet<string>;
  selectionAnchor?: string | null;
  targetingKey?: string | null;
  revealSelection?: { key: string; id: number; focus?: boolean } | null;
  sortKey: SortKey;
  descending: boolean;
  onSort: (key: SortKey) => void;
  onSelect: (gesture: ProcessSelectionGesture) => void;
  onSelectAll?: (keys: readonly string[]) => void;
  onKeepVisibleSelection?: (visible: ReadonlySet<string>) => void;
  onInspect: (key: string) => void;
  onToggleTree: (key: string) => void;
  onInteractionChange: (interacting: boolean) => void;
  onViewportRowsChange?: (rows:readonly ProcessRow[])=>void;
  onContextMenu: (x: number, y: number, key: string, visibleBranch?: readonly string[]) => void;
   /** First native snapshot has not arrived: show placeholder rows instead of an empty state. */
   loading?: boolean;
   emptyTitle?: string;
   emptyDescription?: string;
   historical?: boolean;
   /** Historical uptime must stop at capture, not keep ticking after playback. */
   observedAt?: number;
   columnStorageKey?: string;
    scrollRestore?: { requestId: number; scrollTop: number; scrollLeft: number } | null;
    onScrollRestored?: (requestId: number) => void;
};
type RowProps = {
  row: ProcessRow;
  ports: readonly ListeningPort[];
  onOpenPorts?: (row:ProcessRow) => void;
  onOpenPort?: (port:ListeningPort)=>void;
  index: number;
  selected: boolean;
  targetPreview: boolean;
  rowHeight: number;
  visibleColumns: readonly SortKey[];
  treeMode: boolean;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
  childCount: number;
  guides: TreeGuide | null;
  lastSibling: boolean;
  offset: number;
  peakCpu: number;
  peakMemory: number;
  physicalMemoryBytes?: number;
  memoryPrivate: boolean;
  historical: boolean;
  inactiveHistorical: boolean;
  observedAt?:number;
  onSelect: (key: string, ctrl: boolean, shift: boolean) => void;
  onInspect: (key: string) => void;
  onToggleTree: (key: string) => void;
  onContextMenu: (x: number, y: number, key: string) => void;
};

const columnDefinitions = Object.fromEntries(PROCESS_COLUMN_DEFINITIONS.map(
  ({ key, label }) => [key, { key, label, css: key === "name" ? "col-name" : "col-numeric" }],
)) as Record<SortKey, { key: SortKey; label: string; css: string }>;
const EMPTY_PORTS: readonly ListeningPort[] = [];

/** Subscribes only for mounted virtual rows when VT is a visible column. */
function ReputationCell({ identity }: { identity: string }) {
  const getSnapshot=useCallback(()=>getProcessReputation(identity),[identity]);
  const getWork=useCallback(()=>getReputationWorkState(identity),[identity]);
  const subscribe=useCallback((listener:()=>void)=>subscribeReputationIdentity(identity,listener),[identity]);
  const score=useSyncExternalStore(subscribe,getSnapshot);
  const work=useSyncExternalStore(subscribe,getWork);
  if(work?.status==="checking")return <BusyLabel className="process-vt-pending" title="Checking SHA-256 with Microsoft Sigcheck and VirusTotal">Checking</BusyLabel>;
  if(work?.status==="queued")return <span className="process-vt-pending" title="Queued for rate-limited Sigcheck lookup">
    <Clock3 size={12} aria-hidden="true"/> Queued
  </span>;
  if(work?.status==="failed")return <span className="process-vt-error" title={work.message??"Reputation lookup failed"}>
    <CircleAlert size={12} aria-hidden="true"/> Error
  </span>;
  if(!score)return <span title="Not checked. Select a process and open its VirusTotal inspector.">—</span>;
  if(!score.found)return <span title="Not found in VirusTotal; unknown does not mean safe.">Unknown</span>;
  const label=score.detections+"/"+score.engines;
  return <button type="button" className={cn("process-vt-score",score.detections>0?"detected":"clear")}
    title={label+" detections · "+score.provider+" · Open VirusTotal report"}
    onClick={event=>{event.stopPropagation();void invoke("open_virustotal_file",{sha256:score.sha256});}}>
    {label}
  </button>;
}

type HeaderProps = {
  visibleColumns: readonly SortKey[];
  history: MonitorHistory;
  animateHeaderTrend?: boolean;
  cpuTotal?: number;
  cpuSampleIntervalMs?: number;
  cpuSampleSource?: string;
  memoryTotal?: number;
  physicalMemoryBytes?: number;
  usedMemoryBytes?: number;
  sortKey: SortKey;
  descending: boolean;
  columnWidths: ColumnWidths;
  onHeaderClick: (key: SortKey) => void;
  onColumnPointerDown: (event: React.PointerEvent<HTMLElement>, key: SortKey) => void;
  onColumnKeyDown: (event: React.KeyboardEvent<HTMLElement>, key: SortKey) => void;
  onBeginResize: (event: React.PointerEvent<HTMLElement>, key: SortKey) => void;
  onResizeKey: (event: React.KeyboardEvent<HTMLElement>, key: SortKey) => void;
  onRestoreColumn: (key: SortKey, value: number | null) => void;
};

/** The virtualizer re-renders the row window on scroll; numeric headers and
 * their expensive 2D canvas lifecycle NEVER need to participate in those
 * updates. React.memo keeps them isolated until actual samples/preferences
 * change. */
const ProcessHeader = memo(function ProcessHeader({
  visibleColumns, history, animateHeaderTrend, cpuTotal, cpuSampleIntervalMs, cpuSampleSource, memoryTotal, physicalMemoryBytes, usedMemoryBytes, sortKey, descending,
  columnWidths, onHeaderClick, onColumnPointerDown, onColumnKeyDown,
  onBeginResize, onResizeKey, onRestoreColumn,
}: HeaderProps) {
  useUnits(); // Force column labels to reflect user units without modifying the sampler.
  const combinedIo=useMemo(()=>history.ioBytesPerSec??history.readBytesPerSec.map(
    (reading,i)=>reading+(history.writtenBytesPerSec[i]??NaN)),
  [history.ioBytesPerSec,history.readBytesPerSec,history.writtenBytesPerSec]);
  return <div className="process-columns process-table-head"
    role="row" aria-rowindex={1}>
    {visibleColumns.map((column, columnIndex) => {
      const { key, label: baseLabel, css } = columnDefinitions[column];
      const label = key === "memory" && cpuSampleSource !== "nt-kernel"
        ? "Memory (resident)" : baseLabel;
      const trend = key === "cpu" ? { values: history.cpu, mode: "percent" as const, tone: "cpu" as const }
        : key === "memory" ? { values: history.memory, mode: "percent" as const, tone: "memory" as const }
        : key === "readBytesPerSec" ? { values: history.readBytesPerSec, mode: "throughput" as const, tone: "io" as const }
        : key === "writtenBytesPerSec" ? { values: history.writtenBytesPerSec, mode: "throughput" as const, tone: "io" as const }
        : key === "ioBytesPerSec" ? { values: combinedIo, mode: "throughput" as const, tone: "io" as const }
        : null;
      const summary = key === "cpu" && cpuTotal !== undefined ? percent(cpuTotal)
        : key === "memory" && memoryTotal !== undefined ? percent(memoryTotal)
        : key === "readBytesPerSec" && history.readBytesPerSec.length ? rate(history.readBytesPerSec.at(-1)!)
        : key === "writtenBytesPerSec" && history.writtenBytesPerSec.length ? rate(history.writtenBytesPerSec.at(-1)!)
        : key === "ioBytesPerSec" && combinedIo.length ? rate(combinedIo.at(-1)!)
        : null;
      return <TableColumnHeader key={key} id={key} label={label} colIndex={columnIndex + 1}
        sorted={key===sortKey} descending={descending}
        width={columnWidths[key]??PROCESS_COLUMN_DEFINITIONS.find(item=>item.key===key)!.width}
        minWidth={key==="name"?160:52} maxWidth={key==="name"||key==="executable"?720:260}
        buttonClassName={cn(css,trend&&"has-header-trend")}
        buttonTitle={key === "treeCpu" || key === "treeMemory"
          ? "Inclusive parent-PID subtree totals, computed from the entire live process roster (collapsed and filtered descendants included). PID ancestry is not Windows Task Manager application grouping; Task Manager's data-layer root key is not reproduced here."
           : key === "cpu"
           ? CPU_TIME_PROCESS_DETAIL + " · " +
             (cpuSampleIntervalMs ? "Sample interval: " + cpuSampleIntervalMs + " ms · " : "Awaiting first valid interval · ") +
             "Source: " + (cpuSampleSource ?? "unknown")
           : key === "cpuTimeMs"
            ? "Total kernel + user process execution time in HH:MM:SS, accumulated across threads; not elapsed wall time or current CPU percentage."
            : key === "cycleCpu"
           ? CPU_CYCLE_DETAIL
           : key === "memory" ? cpuSampleSource === "nt-kernel"
            ? "Native Windows: private resident working set. The complete working set is available as a separate column."
            : "This collector has not confirmed private resident working-set semantics; shared pages may be included."
          : undefined}
        trend={trend?<HeaderMetricTrend values={trend.values} mode={trend.mode}
          tone={trend.tone} label={label} summary={summary??"—"}
          animate={animateHeaderTrend}/>:null}
        onSort={onHeaderClick} onDrag={onColumnPointerDown} onColumnKey={onColumnKeyDown}
        onResize={onBeginResize} onResizeKey={onResizeKey}
        onReset={column=>onRestoreColumn(column,null)}>
        {summary!==null?<span className="column-total">{summary}</span>:
          <span className="column-total column-total-empty" aria-hidden="true"/>}
        <span className="column-metric-label">{key==="memory"&&usedMemoryBytes!==undefined
          &&physicalMemoryBytes?"Memory · "+bytes(usedMemoryBytes):label}</span>
      </TableColumnHeader>;
    })}
  </div>;
});


const ProcessItem = memo(function ProcessItem({
  row, index, selected, targetPreview, rowHeight, visibleColumns, treeMode, depth, hasChildren, expanded,
  childCount, guides, lastSibling, ports, onOpenPorts, onOpenPort,
   offset, peakCpu, peakMemory, physicalMemoryBytes, memoryPrivate, historical, inactiveHistorical, observedAt, onSelect, onInspect, onToggleTree, onContextMenu,
}: RowProps) {
  useUnits();
  const identity = processKey(row);
  const toggle=useCallback(()=>onToggleTree(identity),[onToggleTree,identity]);
  const {ownedPorts,htmlPort}=useMemo(()=>{
    if(!ports.length)return {ownedPorts:EMPTY_PORTS,htmlPort:undefined};
    const ownedPorts=ports.filter(entry=>entry.startedAt===row.startedAt);
    return {ownedPorts,htmlPort:htmlPortsForProcess(ownedPorts,{pid:row.pid,startedAt:row.startedAt})[0]};
  },[ports,row.pid,row.startedAt]);
  // Only a confirmed HTML response (not generic HTTP or an unchecked port)
  // earns the browser badge. Prefer that port in the collapsed summary so
  // the green badge never visually labels an unrelated non-HTML port.
  const displayPort = htmlPort ?? ownedPorts[0];
  const openPort = (event:React.MouseEvent) => {
    event.stopPropagation();
    if (htmlPort) onOpenPort?.(htmlPort);
    else onOpenPorts?.(row);
  };
  return (
    <div
        className={cn("process-row process-columns", selected && "selected", targetPreview && "target-preview",
          inactiveHistorical && "process-historical-ended")}
      style={{ transform: "translateY(" + offset + "px)", height: rowHeight }}
      data-process={identity}
       id={"process-row-" + identity.replace(":", "-")}
       role="row"
       aria-level={treeMode ? depth + 1 : undefined}
       aria-expanded={treeMode && hasChildren ? expanded : undefined}
       aria-rowindex={index + 2}
      aria-selected={selected}
       onClick={event => onSelect(identity, event.ctrlKey || event.metaKey, event.shiftKey)}
      onDoubleClick={() => onInspect(identity)}
      onContextMenu={event => {
        event.preventDefault(); onContextMenu(event.clientX, event.clientY, identity);
      }}
       title={inactiveHistorical?"Not in the current running roster · "+(row.executable??row.name):(row.executable??row.name)}
    >
      {visibleColumns.map((column, columnIndex) => {
        switch (column) {
          case "name": return (      <div key={column} className="process-cell process-cell-name" role="gridcell" aria-colindex={columnIndex + 1}>
         {treeMode && <ProcessTreeIndent
           depth={depth} guides={guides} lastSibling={lastSibling}
           hasChildren={hasChildren} expanded={expanded}
           childCount={childCount} rowHeight={rowHeight}
            name={row.name} onToggle={toggle}/>}
        <ProcessIcon executable={row.executable} name={row.name}/>
        <span className="process-identity">
          <span className="process-primary">{row.name}</span>
        </span>
         {treeMode && childCount > 0 && <span className="process-child-count" title={childCount + " direct child processes"}>{childCount}</span>}
         {inactiveHistorical && <span className="process-historical-ended-label"
           title="This recorded instance is no longer in the current running roster">Ended</span>}
         {displayPort && <span className="process-port-indicators">
            {htmlPort && <button type="button" className="process-html-badge"
              aria-label={"Open local HTML page on port " + htmlPort.port}
              title={"Open " + (htmlPort.http?.title || htmlPort.http?.url || "local HTML page") +
                " in default browser · :" + htmlPort.port}
              onClick={openPort}>
              <AppWindow size={12} strokeWidth={1.8} aria-hidden="true"/>
            </button>}
           <button type="button" className="process-port-badge"
             aria-label={row.name + " is listening on " + ownedPorts.length + " ports" +
               (htmlPort ? "; HTML detected on port " + htmlPort.port : "")}
              title={(htmlPort ? "Open HTML page · " : "Show listeners · ") +
                ownedPorts.map(entry => ":" + entry.port +
                  (entry.http?.state === "html" ? " · HTML" : "")).join("\n")}
              onClick={openPort}>
             :{displayPort.port}{ownedPorts.length > 1 && <span>+{ownedPorts.length - 1}</span>}
           </button>
         </span>}
      </div>);
          case "pid": return <div key={column} className="process-cell col-numeric process-pid" role="gridcell" aria-colindex={columnIndex + 1}>{row.pid}</div>;
          case "parentPid": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>{row.parentPid ?? "—"}</div>;
          case "executable": return <div key={column} className="process-cell process-executable-cell" role="gridcell" aria-colindex={columnIndex + 1}
            title={row.executable ?? "Executable path unavailable"}>{row.executable ?? "—"}</div>;
          case "startedAt": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}
            title={new Date(row.startedAt * 1000).toLocaleString()}>{new Date(row.startedAt * 1000).toLocaleString()}</div>;
           case "treeCpu": return <div key={column} className="process-cell col-numeric resource-heat" role="gridcell" aria-colindex={columnIndex + 1}
             title={"Time-based CPU across this PID and its full descendant process tree, including hidden and filtered children. PID ancestry only — not a Windows Task Manager application group. " +
               (row.treeProcessCount ?? 1) + " processes · " + (row.treeUnmeasuredCpu ?? 0) + " awaiting CPU baseline."}
             style={{ "--heat-alpha": heatAlpha(row.treeCpu ?? 0, peakCpu) } as React.CSSProperties}>
             <span className="metric-numeric">{row.treeCpu == null ? "—" : percent(row.treeCpu)}</span>
           </div>;
           case "treeMemory": return <div key={column} className="process-cell col-numeric resource-heat" role="gridcell" aria-colindex={columnIndex + 1}
             title={memoryPrivate ? "Sum of private resident working sets across all descendants. PID ancestry only — not a Task Manager app group. " +
               (row.treeProcessCount ?? 1) + " processes." :
               "Unavailable: portable fallback only reports total resident working sets, whose shared pages cannot safely be summed."}
             style={{ "--heat-alpha": heatAlpha(row.treeMemory ?? 0, peakMemory) } as React.CSSProperties}>
             {row.treeMemory == null ? "—" : bytes(row.treeMemory)}
           </div>;
           case "cpu": return <div key={column} className="process-cell col-numeric resource-heat" role="gridcell" aria-colindex={columnIndex + 1}
              title={historical?"Recorded process CPU time at the selected captured frame.":row.cpuReady === false ? "Waiting for a second valid sample of this process." :
                CPU_TIME_PROCESS_DETAIL}
             style={{ "--heat-alpha": heatAlpha(row.cpu, peakCpu) } as React.CSSProperties}>
             <span className={cn("metric-numeric", row.cpu > 30 && "metric-warn")}>{row.cpuReady === false ? "—" : percent(row.cpu)}</span>
          </div>;
           case "cpuTimeMs": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}
             title="Total kernel + user execution time across this process's threads. Unlike uptime, CPU time accumulates concurrently on multiple cores.">
             {formatProcessCpuTime(row.cpuTimeMs)}</div>;
           case "cycleCpu": return <div key={column} className="process-cell col-numeric resource-heat" role="gridcell" aria-colindex={columnIndex + 1}
             title={CPU_CYCLE_DETAIL}
             style={{ "--heat-alpha": heatAlpha(row.cycleCpu ?? 0, peakCpu) } as React.CSSProperties}>
             <span className="metric-numeric">{row.cycleCpu == null ? "—" : percent(row.cycleCpu)}</span>
           </div>;
           case "memory": return <div key={column} className="process-cell col-numeric resource-heat process-memory-cell" role="gridcell" aria-colindex={columnIndex + 1}
            style={{ "--heat-alpha": heatAlpha(row.memory, peakMemory) } as React.CSSProperties}
               title={historical&&!Number.isFinite(row.memory)?"Memory unavailable in this historical sample":(memoryPrivate ? "Private working set: " : "Full resident working set: ") + bytes(row.memory) +
                (memoryPrivate && row.workingSet != null ? " · Total working set: " + bytes(row.workingSet) : "") +
               (physicalMemoryBytes ? " · " + percent(row.memory / physicalMemoryBytes * 100) + " of RAM" : "")}>
            {physicalMemoryBytes ? <span className="process-memory-percent">
              {percent(row.memory / physicalMemoryBytes * 100)}</span> : null}
             <span>{historical&&!Number.isFinite(row.memory)?"—":bytes(row.memory)}</span>
          </div>;
           case "workingSet": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}
             title="Complete working set including shared resident pages; not additive across processes.">
             {row.workingSet == null ? "—" : bytes(row.workingSet)}</div>;
          case "memoryPercent": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>
            {physicalMemoryBytes ? percent(row.memory / physicalMemoryBytes * 100) : "—"}</div>;
           case "virtualMemory": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>{Number.isFinite(row.virtualMemory)?bytes(row.virtualMemory):"—"}</div>;
           case "threadCount": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>{row.threadCount?.toLocaleString() ?? "—"}</div>;
           case "handleCount": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>{row.handleCount?.toLocaleString() ?? "—"}</div>;
           case "basePriority": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>{row.basePriority ?? "—"}</div>;
           case "sessionId": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>{row.sessionId ?? "—"}</div>;
           case "pageFaults": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>{row.pageFaults?.toLocaleString() ?? "—"}</div>;
           case "peakWorkingSet": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>{row.peakWorkingSet == null ? "—" : bytes(row.peakWorkingSet)}</div>;
           case "peakVirtualMemory": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>{row.peakVirtualMemory == null ? "—" : bytes(row.peakVirtualMemory)}</div>;
           case "virusTotal": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>{historical?"—":<ReputationCell identity={identity}/>}</div>;
           case "readBytesPerSec": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>{Number.isFinite(row.readBytesPerSec)?rate(row.readBytesPerSec):"—"}</div>;
           case "writtenBytesPerSec": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>{Number.isFinite(row.writtenBytesPerSec)?rate(row.writtenBytesPerSec):"—"}</div>;
           case "ioBytesPerSec": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>{Number.isFinite(row.recordedIoBytesPerSec ?? (row.readBytesPerSec + row.writtenBytesPerSec))?rate(row.recordedIoBytesPerSec ?? (row.readBytesPerSec + row.writtenBytesPerSec)):"—"}</div>;
          case "readBytesTotal": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>{row.readBytesTotal === undefined ? "—" : bytes(row.readBytesTotal)}</div>;
          case "writtenBytesTotal": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>{row.writtenBytesTotal === undefined ? "—" : bytes(row.writtenBytesTotal)}</div>;
          case "ioBytesTotal": return <div key={column} className="process-cell col-numeric" role="gridcell" aria-colindex={columnIndex + 1}>
            {row.readBytesTotal === undefined || row.writtenBytesTotal === undefined ? "—" : bytes(row.readBytesTotal + row.writtenBytesTotal)}</div>;
          case "uptime": return <div key={column} className="process-cell col-numeric process-uptime-cell" role="gridcell" aria-colindex={columnIndex + 1}
             title={"Started " + new Date(row.startedAt * 1000).toLocaleString()}>
             {formatUptime(uptimeSeconds(row.startedAt, historical&&observedAt!==undefined?observedAt:Date.now()))}</div>;
        }
      })}
    </div>
  );
}, (previous, next) => (
  previous.row === next.row && previous.index === next.index &&
    previous.ports === next.ports && previous.onOpenPorts === next.onOpenPorts &&
    previous.onOpenPort === next.onOpenPort &&
    previous.offset === next.offset && previous.selected === next.selected &&
    previous.targetPreview === next.targetPreview &&
    previous.peakCpu === next.peakCpu && previous.peakMemory === next.peakMemory &&
     previous.physicalMemoryBytes === next.physicalMemoryBytes &&
       previous.memoryPrivate === next.memoryPrivate && previous.historical === next.historical &&
       previous.inactiveHistorical === next.inactiveHistorical &&
       previous.observedAt === next.observedAt &&
   previous.rowHeight === next.rowHeight && previous.visibleColumns === next.visibleColumns &&
   previous.treeMode === next.treeMode && previous.depth === next.depth &&
   previous.hasChildren === next.hasChildren && previous.expanded === next.expanded &&
    previous.childCount === next.childCount && previous.lastSibling === next.lastSibling &&
    previous.guides === next.guides &&
   previous.onSelect === next.onSelect && previous.onInspect === next.onInspect &&
   previous.onToggleTree === next.onToggleTree &&
  previous.onContextMenu === next.onContextMenu
));

export function ProcessTable({
  rows, portsByPid, onOpenPorts, onOpenPort, cpuTotal, cpuSampleIntervalMs, cpuSampleSource, memoryTotal, physicalMemoryBytes, usedMemoryBytes,
   history, animateHeaderTrend, runningHistoricalKeys, dense, density, visibleColumns, columnOrder, onChangeColumns, treeMode, collapsed, selectedKey, selectedKeys, selectionAnchor, targetingKey, revealSelection, sortKey, descending,
  onSort, onSelect, onSelectAll, onKeepVisibleSelection, onInspect, onToggleTree, onInteractionChange, onViewportRowsChange, onContextMenu, scrollRestore, onScrollRestored,
   loading = false, emptyTitle = "No matching processes", emptyDescription = "Change the search or clear the filters.", historical = false, observedAt,
  columnStorageKey = "task.columns",
}: TableProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [columnMenu, setColumnMenu] = useState<ColumnMenuAnchor | null>(null);
  const parentRef = useRef<HTMLDivElement>(null);
  const horizontalRef = useRef<HTMLDivElement>(null);
  const [columnWidths, setColumnWidths] = useState<ColumnWidths>(() => {
    try { return readColumnWidths(localStorage.getItem(columnStorageKey)); }
    catch { return {}; }
  });
  const gridStyle = useMemo(() => {
    const grid = processColumnGrid(visibleColumns, columnWidths);
    return {
      ...columnStyle(columnWidths),
      "--task-grid-columns": grid.tracks,
      minWidth: grid.minWidth,
    } as React.CSSProperties;
  }, [columnWidths, visibleColumns]);
  const changeWidths = useCallback((next: ColumnWidths) => {
    setColumnWidths(next);
    try { localStorage.setItem(columnStorageKey, JSON.stringify(next)); }
    catch { /* Session-only preferences. */ }
  }, [columnStorageKey]);
  const openColumnMenu = useCallback((x: number, y: number, column?: SortKey) => {
    setColumnMenu({x,y,column});
  }, []);
  const layoutFor = useCallback((columns: readonly SortKey[], widths: ColumnWidths) =>
    processColumnGrid(columns, widths), []);
  const {
    beginDrag: beginColumnDrag,
    beginResize: beginColumnResize,
    resizeByKey: resizeColumnByKey,
    restoreWidth: commitColumnWidth,
    columnKeyDown, sortClick: sortHeader,
    headerContextMenu: handleTableContextMenu,
  } = useTableColumnInteractions<SortKey>({
    gridRef, headerSelector: ".process-table-head",
    columns: visibleColumns, widths: columnWidths,
    onChangeColumns, onChangeWidths: changeWidths,
    onOpenMenu: openColumnMenu, onSort,
    clampWidth: clampColumnWidth, layoutFor,
  });
  const committedOutline=useRef<ProcessOutline|undefined>(undefined);
  const layout=useMemo(()=>reconcileProcessOutline(rows,collapsed,treeMode,committedOutline.current),[rows,collapsed,treeMode]);
  useLayoutEffect(()=>{committedOutline.current=layout;},[layout]);
  // Row events read the latest committed callbacks/anchor rather than making
  // every visible row re-render when App receives a new native snapshot.
  const rowActions=useRef({onContextMenu,onSelect,onInspect,selectionAnchor});
  useLayoutEffect(()=>{rowActions.current={onContextMenu,onSelect,onInspect,selectionAnchor};},[onContextMenu,onSelect,onInspect,selectionAnchor]);
  const outline=layout.rows;
  const {keys:outlineKeys,indexByKey}=layout;
  useEffect(() => {
    if (!onKeepVisibleSelection || !selectedKeys?.size) return;
    let visible:Set<string>|undefined;
    for(const key of selectedKeys)if(!indexByKey.has(key)){visible??=new Set(selectedKeys);visible.delete(key);}
    if(!visible)return;
    onKeepVisibleSelection(visible);
  }, [indexByKey, selectedKeys, onKeepVisibleSelection]);
  const peaks = useMemo(() => {
    let cpu = 0, memory = 0;
    for (const row of rows) {
      if (row.cpu > cpu) cpu = row.cpu;
      if (row.memory > memory) memory = row.memory;
    }
    return { cpu, memory };
  }, [rows]);
  // Processes and Services share the same fixed-pitch TanStack virtualizer.
  // Their row content and identity differ; scrolling/measurement do not.
  const rowDensity = density ?? legacyProcessDensity(dense);
  const rowPitch = processRowHeight(rowDensity);
  const previousPitch = useRef(rowPitch);
  useLayoutEffect(() => {
    const previous = previousPitch.current;
    if (previous === rowPitch) return;
    const viewport = parentRef.current;
    if (viewport) viewport.scrollTop = viewport.scrollTop / previous * rowPitch;
    previousPitch.current = rowPitch;
  }, [rowPitch]);
  const outlineKey = useCallback((item: OutlineRow) => processKey(item.row), []);
  const virtual = useTableVirtualRows({
    rows: outline, viewportRef: parentRef, pitch: rowPitch,
    getKey: outlineKey, itemKeys:outlineKeys, overscan: 6,
  });
  const lastRevealId = useRef(0);
  const lastScrollRestore = useRef(0);
  useLayoutEffect(() => {
    if (!scrollRestore || lastScrollRestore.current === scrollRestore.requestId) return;
    const viewport = parentRef.current;
    const horizontal = horizontalRef.current;
    if (!viewport || !horizontal) return;
    viewport.scrollTop = Math.max(0, scrollRestore.scrollTop);
    horizontal.scrollLeft = Math.max(0, scrollRestore.scrollLeft);
    lastScrollRestore.current = scrollRestore.requestId;
    if (revealSelection) lastRevealId.current = revealSelection.id;
    viewport.dispatchEvent(new Event("scroll"));
    horizontal.dispatchEvent(new Event("scroll"));
    onScrollRestored?.(scrollRestore.requestId);
  }, [scrollRestore?.requestId, scrollRestore?.scrollTop, scrollRestore?.scrollLeft,
    onScrollRestored, revealSelection?.id]);
  useEffect(() => {
    if (!revealSelection || lastRevealId.current === revealSelection.id ||
      selectedKey !== revealSelection.key) return;
    const index = indexByKey.get(revealSelection.key)??-1;
    // The filter/tree may be changing in the same render. Retry on its update.
    if (index < 0) return;
    lastRevealId.current = revealSelection.id;
    virtual.scrollToIndex(index, { align: revealSelection.focus === false ? "auto" : "center" });
    if (revealSelection.focus !== false) gridRef.current?.focus({ preventScroll: true });
  }, [revealSelection, selectedKey, indexByKey, virtual]);

  const openRowContext=useCallback((x:number,y:number,key:string)=>{
    const current=committedOutline.current;
    rowActions.current.onContextMenu(x,y,key,current?.treeMode?visibleProcessBranch(current.rows,key):undefined);
  },[]);
  const emitSelection = useCallback((key: string, ctrl: boolean, shift: boolean) => {
    const actions=rowActions.current;
    actions.onSelect({key, ctrl, shift, range: shift
      ? visibleProcessRange(committedOutline.current?.keys??[], actions.selectionAnchor ?? null, key)
      : undefined});
  }, []);
  const inspectRow=useCallback((key:string)=>rowActions.current.onInspect(key),[]);
  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    // Buttons inside a virtual row have their own keyboard semantics.
    // Do not turn Enter on the browser badge into "inspect process", or
    // steal arrows from header resizers/tree disclosure controls.
    if (event.target instanceof Element &&
      event.target.closest("button,a[href],input,select,textarea,[role='separator']")) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a" && onSelectAll) {
      event.preventDefault();
      onSelectAll(outlineKeys);
      return;
    }
    if ((event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) && selectedKey) {
      event.preventDefault();
      const row = gridRef.current?.querySelector<HTMLElement>(
        '[id="process-row-' + selectedKey.replace(":", "-") + '"]');
      const anchor = row?.getBoundingClientRect() ?? gridRef.current?.getBoundingClientRect();
      if (anchor) {
        openRowContext(
          anchor.left + Math.min(anchor.width, 120),
          anchor.top + Math.min(anchor.height, 28),
          selectedKey,
        );
      }
      return;
    }
    if (event.key === "Enter" && selectedKey) {
      event.preventDefault(); onInspect(selectedKey); return;
    }
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End", "PageDown", "PageUp"].includes(event.key)) return;
    if (!outline.length) return;
    event.preventDefault();
    const current = selectedKey ? indexByKey.get(selectedKey)??-1 : -1;
    if (current >= 0 && treeMode) {
      const currentNode = outline[current];
      if (event.key === "ArrowLeft" && currentNode.hasChildren && currentNode.expanded) {
        onToggleTree(processKey(currentNode.row)); return;
      }
      if (event.key === "ArrowRight" && currentNode.hasChildren && !currentNode.expanded) {
        onToggleTree(processKey(currentNode.row)); return;
      }
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") return;
    // Page movement uses the real viewport height, so it stays correct for
    // every density and window size without a second row model.
    const page = Math.max(1, Math.floor((parentRef.current?.clientHeight ?? 0) / rowPitch) - 1);
    let next = current;
    if (event.key === "PageDown") next = current < 0 ? 0 : Math.min(outline.length - 1, current + page);
    else if (event.key === "PageUp") next = current < 0 ? 0 : Math.max(0, current - page);
    else if (event.key === "ArrowDown") next = Math.min(outline.length - 1, current + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, current - 1);
    else if (event.key === "Home") next = 0;
    else next = outline.length - 1;
    // Preserve existing arrow-navigation semantics: Ctrl+Arrow alone must
    // never toggle a selected process as though it were Ctrl+Click.
    emitSelection(processKey(outline[next].row), event.shiftKey && (event.ctrlKey || event.metaKey), event.shiftKey);
    virtual.scrollToIndex(next, { align: "auto" });
  }, [outline,outlineKeys,indexByKey, treeMode, selectedKey, onSelectAll, emitSelection, onInspect, onToggleTree, openRowContext, virtual, rowPitch]);
  const selectAndFocus = useCallback((key: string, ctrl: boolean, shift: boolean) => {
    emitSelection(key, ctrl, shift);
    gridRef.current?.focus({ preventScroll: true });
  }, [emitSelection]);
  const visibleItems = virtual.getVirtualItems();
  const firstVisible=visibleItems[0]?.index??0;
  const lastVisible=visibleItems[visibleItems.length-1]?.index??-1;
  useEffect(()=>{
    if(onViewportRowsChange&&lastVisible>=firstVisible){
      onViewportRowsChange(outline.slice(firstVisible,lastVisible+1).map(item=>item.row));
    }
  },[onViewportRowsChange,outline,firstVisible,lastVisible]);
  const activeVisibleItem = selectedKey && visibleItems.find(item =>
    processKey(outline[item.index].row) === selectedKey);
  const activeRow = activeVisibleItem ? outline[activeVisibleItem.index].row : null;
  // Screen readers receive position and identity once per selection change,
  // not once per sampler tick. This complements aria-activedescendant because
  // the active row itself may be virtualized out of the DOM.
  const selectedOutlineIndex = selectedKey ? indexByKey.get(selectedKey)??-1 : -1;
  const announcedRow = selectedOutlineIndex >= 0 ? outline[selectedOutlineIndex].row : null;
  const selectedCount = selectedKeys?.size ?? (selectedKey ? 1 : 0);
  const announcement = announcedRow
    ? "Row " + (selectedOutlineIndex + 1) + " of " + outline.length + ": " +
      announcedRow.name + ", PID " + announcedRow.pid +
      (selectedCount > 1 ? "; " + selectedCount + " processes selected" : "")
    : "";

  return (
    <>
    <ScrollView className="table-hscroll" viewportClassName="table-horizontal-viewport"
      axis="horizontal" label="Scroll process columns" viewportRef={horizontalRef}
      onContextMenu={handleTableContextMenu}
      onPointerEnter={() => onInteractionChange(true)}
      onPointerLeave={() => onInteractionChange(false)}
      onFocus={() => onInteractionChange(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) onInteractionChange(false);
      }}>
       <div className="table-minwidth" ref={gridRef} style={gridStyle}
          data-process-density={rowDensity}
          role={treeMode ? "treegrid" : "grid"} aria-label={historical ? "Recorded processes" : "Running processes"}
          aria-keyshortcuts={historical?undefined:"Delete Shift+Delete"}
           aria-multiselectable={!!onSelectAll}
         aria-colcount={visibleColumns.length}
         aria-rowcount={outline.length + 1}
         aria-activedescendant={activeRow ? "process-row-" + processKey(activeRow).replace(":", "-") : undefined}
        tabIndex={0} onKeyDown={handleKeyDown}>
            <ProcessHeader visibleColumns={visibleColumns} history={history}
              animateHeaderTrend={animateHeaderTrend}
             cpuTotal={cpuTotal} cpuSampleIntervalMs={cpuSampleIntervalMs}
             cpuSampleSource={cpuSampleSource} memoryTotal={memoryTotal} physicalMemoryBytes={physicalMemoryBytes}
            usedMemoryBytes={usedMemoryBytes} sortKey={sortKey} descending={descending}
             columnWidths={columnWidths} onHeaderClick={sortHeader}
            onColumnPointerDown={beginColumnDrag} onColumnKeyDown={columnKeyDown}
            onBeginResize={beginColumnResize}
            onResizeKey={resizeColumnByKey} onRestoreColumn={commitColumnWidth}/>
         <ScrollView
           className="table-vertical-scroll" viewportClassName="process-table-scroll"
           axis="vertical" label="Scroll processes" viewportRef={parentRef}
           viewportRole="rowgroup" contentSizeKey={virtual.getTotalSize()}>
          {outline.length ? (
            <VirtualTableRows height={virtual.getTotalSize()}>
              {visibleItems.map(item => (
                <ProcessItem
                  key={item.key}
                   row={outline[item.index].row}
                   ports={portsByPid?.get(outline[item.index].row.pid) ?? EMPTY_PORTS}
                    onOpenPorts={onOpenPorts}
                    onOpenPort={onOpenPort}
                   index={item.index}
                  offset={item.start}
                  peakCpu={peaks.cpu}
                   peakMemory={peaks.memory}
                    physicalMemoryBytes={physicalMemoryBytes}
                     memoryPrivate={cpuSampleSource === "nt-kernel"}
                       historical={historical}
                       inactiveHistorical={historical&&runningHistoricalKeys!=null&&
                          !runningHistoricalKeys.has(outlineKeys[item.index])}
observedAt={observedAt}
                    rowHeight={rowPitch}
                   visibleColumns={visibleColumns}
                  treeMode={treeMode}
                  depth={outline[item.index].depth}
                  hasChildren={outline[item.index].hasChildren}
                   expanded={outline[item.index].expanded}
                   childCount={outline[item.index].childCount ?? 0}
                   guides={outline[item.index].guides ?? null}
                   lastSibling={outline[item.index].lastSibling ?? true}
                     selected={selectedKeys?.has(outlineKeys[item.index]) ?? (selectedKey === outlineKeys[item.index])}
                    targetPreview={targetingKey === outlineKeys[item.index]}
                    onSelect={selectAndFocus}
                   onInspect={inspectRow}
                  onToggleTree={onToggleTree}
                    onContextMenu={openRowContext}
                 />
                ))}
             </VirtualTableRows>
           ) : loading ? (
            <SkeletonRows className="process-skeleton" rows={14} rowHeight={rowPitch} label="Reading the first process snapshot"
              columns={processColumnGrid(visibleColumns, columnWidths).tracks}/>
          ) : (
            <div className="wb-empty process-empty" role="status"><SearchX aria-hidden="true"/><strong className="wb-empty-title">{emptyTitle}</strong><p>{emptyDescription}</p></div>
          )}
         </ScrollView>
        </div>
      </ScrollView>
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true"
          data-process-announcement>{announcement}</div>
        {columnMenu && <ProcessColumnMenu anchor={columnMenu} columns={visibleColumns} order={columnOrder}
         onChange={onChangeColumns} onClose={() => setColumnMenu(null)}/>}
    </>
   );
}
