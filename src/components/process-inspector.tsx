import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ArrowUpRight, Copy, FolderOpen, Globe2, History, MousePointerClick, MoreHorizontal, Square, X } from "lucide-react";
import { ProcessIcon } from "./process-icon";
import { ProcessInspectorTabs } from "./process-inspector-tabs";
import { ProcessOverview, ProcessUptime } from "./process-inspector-overview";
import { InspectorResizeHandle } from "./inspector-resize-handle";
import { ScrollView } from "./scroll-view";
import { Chip, DotList, EmptyState, IconButton, Kbd, PaneFooter, PaneHeader, StatStrip, WbButton } from "./ui/workbench";
import type { ListeningPort } from "../hooks/use-port-monitor";
import { portsForProcess } from "../lib/port-association";
import { bytes, percent, processKey, rate, type ProcessRow, type Snapshot } from "../lib/processes";
import {
  appendVitals, nonNormalPriority, resolveRelations, sumSelection, type VitalsSeries,
} from "../lib/process-vitals";

/**
 * The Processes right sidebar. App owns selection, identity-verified actions
 * and confirmation flows; this component is presentation plus local, read-only
 * native inspection. Every mutating action is delegated through a callback so
 * the existing exact PID + creation-time confirmation paths are reused.
 */
export type ProcessInspectorProps = {
  /** Active (anchor) selected process, or null when nothing is selected. */
  row: ProcessRow | null;
  /** Every currently selected live row (multi-selection), including `row`. */
  selectedRows: readonly ProcessRow[];
  /** The complete, unfiltered live roster (parent/child lookups). */
  allRows: readonly ProcessRow[];
  snapshot: Snapshot | null;
  ports: readonly ListeningPort[];
  /** Window-targeting mode is active: the inspector shows the previous selection. */
  targeting: boolean;
  nativeRuntime: boolean;
  /** Termination is currently permitted for the selection (native, not targeting, pid > 4). */
  canTerminate: boolean;
  /** How many selected processes would be terminated (pid > 4). */
  terminateCount: number;
  width: number;
  shellRef: RefObject<HTMLDivElement | null>;
  onCommitWidth: (width: number) => void;
  onClose: () => void;
  onCopy: (text: string) => void;
  onOpenHtmlPort: (port: ListeningPort) => void;
  /** Select (single) and reveal another live process by processKey, e.g. parent or child. */
  onSelectProcess: (key: string) => void;
  /** Request termination of the current selection through the confirmed flow. */
  onTerminate: () => void;
  /** Open the selected executable's folder in Explorer (identity-verified). */
  onRevealExecutable: () => void;
  /** Open the selected process in Flight Recorder at the current sample. */
  onTrace: () => void;
  /** Navigate to Ports filtered to the selected process. */
  onOpenPorts: () => void;
  /** Open the shared process context menu (priority, tree, copy, …) at a point. */
  onMoreActions: (x: number, y: number) => void;
  onClearSelection: () => void;
};

/** The multi-selection list renders at most this many rows. */
const SELECTION_LIST_CAP = 200;

/**
 * Per-process vitals ring buffer: one sample per new snapshot.capturedAt for
 * the active identity only, reset when the selected process changes.
 */
function useProcessVitals(row: ProcessRow | null, snapshot: Snapshot | null): VitalsSeries | null {
  const [series, setSeries] = useState<VitalsSeries | null>(null);
  const key = row ? processKey(row) : null;
  const capturedAt = snapshot?.capturedAt;
  const latest = useRef(row);
  latest.current = row;
  useEffect(() => {
    const current = latest.current;
    if (!current || key == null || capturedAt == null) { setSeries(null); return; }
    setSeries(previous => appendVitals(previous, key, current, capturedAt));
  }, [key, capturedAt]);
  return series;
}

const sampleSourceLabel = (source: string | undefined) =>
  source === "nt-kernel" ? "NT sampler" : source === "sysinfo" ? "Fallback sampler" : "Sampler";
const clockTime = (ms: number) => new Date(ms).toLocaleTimeString(undefined,
  { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

function InspectorFooter({ snapshot }: { snapshot: Snapshot | null }) {
  return <PaneFooter end={<Kbd>Ctrl B</Kbd>}>
    {snapshot
      ? <span title={"Process sampler source: " + (snapshot.cpuSampleSource ?? "unknown")}>
          <DotList parts={["Sampled " + clockTime(snapshot.capturedAt),
            sampleSourceLabel(snapshot.cpuSampleSource)]}/></span>
      : <span>No sample yet</span>}
  </PaneFooter>;
}

export function ProcessInspector(props: ProcessInspectorProps) {
  const { row, selectedRows, snapshot, targeting, nativeRuntime, onClose } = props;
  // Parent/children are computed in one pass for the selected row only.
  const relations = useMemo(() => row ? resolveRelations(row, props.allRows) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.allRows, row?.pid, row?.startedAt, row?.creationTicks, row?.parentPid]);
  const series = useProcessVitals(row, snapshot);
  const ownedPorts = useMemo(() => row ? portsForProcess(props.ports, row) : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.ports, row?.pid, row?.startedAt]);
  // The app passes a fresh onCopy every render; keep downstream memo rows stable.
  const copyRef = useRef(props.onCopy);
  copyRef.current = props.onCopy;
  const onCopy = useCallback((value: string) => copyRef.current(value), []);
  const openMore = (event: { currentTarget: HTMLElement }) => {
    const rect = event.currentTarget.getBoundingClientRect();
    props.onMoreActions(rect.left, rect.bottom);
  };
  const closeButton = <IconButton label="Close process inspector" title="Close inspector (Ctrl B)"
    onClick={onClose}><X aria-hidden="true"/></IconButton>;
  const moreButton = <IconButton label="More actions" title="More actions: priority, process tree, copy…"
    aria-haspopup="menu" onClick={openMore}><MoreHorizontal aria-hidden="true"/></IconButton>;
  const endReason = !nativeRuntime ? "Ending a task needs the Windows desktop app"
    : targeting ? "Unavailable while choosing a window"
    : "Protected system processes can't be ended";

  let body;
  if (row && selectedRows.length > 1) {
    const totals = sumSelection(selectedRows);
    const shown = selectedRows.slice(0, SELECTION_LIST_CAP);
    const endable = props.canTerminate && props.terminateCount > 0;
    body = <>
      <PaneHeader title={selectedRows.length.toLocaleString() + " processes selected"}>
        <span className="wb-spacer"/>{closeButton}
      </PaneHeader>
      <div className="inspector-strip" role="toolbar" aria-label="Selection actions">
        <WbButton variant="danger" disabled={!endable} onClick={props.onTerminate}
          aria-label={"End " + props.terminateCount + " tasks"}
          title={endable ? "End " + props.terminateCount + " selected tasks (Del)" : endReason}>
          <Square aria-hidden="true"/><span>End {props.terminateCount.toLocaleString()} task{props.terminateCount === 1 ? "" : "s"}</span></WbButton>
        <span className="wb-spacer"/>
        {moreButton}
        <WbButton onClick={props.onClearSelection} title="Clear selection (Esc)" aria-label="Clear selection">
          <X aria-hidden="true"/><span className="inspector-act-label">Clear selection</span></WbButton>
      </div>
      <div className="inspector-selection-stats">
        <StatStrip label="Selection totals" minWidth={88} items={[
          { label: "Σ CPU", tone: "cpu", value: percent(totals.cpu),
            meta: totals.cpuUnmeasured ? totals.cpuUnmeasured + " not measured" : undefined },
          { label: "Σ Private", tone: "memory", value: totals.memory == null ? "—" : bytes(totals.memory) },
          { label: "Σ I/O", tone: "disk", value: totals.io == null ? "—" : rate(totals.io) },
        ]}/>
      </div>
      <ScrollView className="inspector-detail-scroll" viewportClassName="inspector-detail-viewport"
        label="Scroll selected processes" viewportTabIndex={0}>
        <div className="inspector-selection-list" role="list" aria-label="Selected processes">
          {shown.map(item => <button type="button" role="listitem" key={processKey(item)}
            className="wb-list-row inspector-sel-row" title={"Inspect " + item.name + " (PID " + item.pid + ")"}
            onClick={() => props.onSelectProcess(processKey(item))}>
            <ProcessIcon executable={item.executable} name={item.name}/>
            <span className="inspector-sel-name">{item.name}</span>
            <span className="inspector-sel-pid wb-num">{item.pid}</span>
            <span className="inspector-sel-num wb-num">{item.cpuReady === false ? "—" : percent(item.cpu)}</span>
            <span className="inspector-sel-num wb-num">{Number.isFinite(item.memory) ? bytes(item.memory) : "—"}</span>
          </button>)}
          {selectedRows.length > shown.length && <div className="wb-empty-row" role="listitem">
            +{(selectedRows.length - shown.length).toLocaleString()} more selected</div>}
        </div>
      </ScrollView>
    </>;
  } else if (row) {
    const chips = [
      targeting && <Chip key="previous" tone="info" title="Window targeting is active; showing the selection from before it started.">Previous selection</Chip>,
      row.pid <= 4 && <Chip key="protected" tone="warn" title="Protected system process; it can't be ended from Task.">Protected</Chip>,
      row.sessionId === 0 && <Chip key="session" title="Session 0 hosts services and system processes.">System session</Chip>,
      nonNormalPriority(row.basePriority) && <Chip key="priority" title={"Base priority " + row.basePriority}>
        {nonNormalPriority(row.basePriority)}</Chip>,
    ].filter(Boolean);
    const parent = relations?.parent ?? null;
    const parentPart = parent
      ? <>Parent <button type="button" className="wb-link inspector-parent-link"
          title={"Select " + parent.name + " (PID " + parent.pid + ")"}
          onClick={() => props.onSelectProcess(processKey(parent))}>{parent.name}<ArrowUpRight aria-hidden="true"/></button></>
      : row.parentPid != null ? <span title="No live process with this PID started before this one">Parent PID {row.parentPid} · exited</span> : null;
    body = <>
      <header className="inspector-id">
        <ProcessIcon executable={row.executable} name={row.name} large/>
        <div className="inspector-id-main">
          <strong className="inspector-id-name" title={row.name}>{row.name}</strong>
          <span className="inspector-id-meta">
            <DotList parts={["PID " + row.pid, parentPart, <ProcessUptime key="up" startedAt={row.startedAt} plain/>]}/>
          </span>
        </div>
        <div className="inspector-id-actions">{moreButton}{closeButton}</div>
        {chips.length > 0 && <div className="inspector-id-chips">{chips}</div>}
      </header>
      <div className="inspector-strip" role="toolbar" aria-label="Process actions">
        <WbButton onClick={() => onCopy(String(row.pid))} aria-label="Copy PID" title="Copy PID">
          <Copy aria-hidden="true"/><span className="inspector-act-label">Copy PID</span></WbButton>
        <WbButton onClick={props.onRevealExecutable} disabled={!nativeRuntime || !row.executable}
          aria-label="Open file location"
          title={!row.executable ? "Executable path unavailable" : !nativeRuntime ? "Needs the Windows desktop app" : "Open file location"}>
          <FolderOpen aria-hidden="true"/><span className="inspector-act-label">Location</span></WbButton>
        <WbButton onClick={props.onTrace} disabled={!nativeRuntime} aria-label="Trace in Flight Recorder"
          title={nativeRuntime ? "Trace in Flight Recorder (current sample)" : "Needs the Windows desktop app"}>
          <History aria-hidden="true"/><span className="inspector-act-label">Trace</span></WbButton>
        {ownedPorts.length > 0 && <WbButton onClick={props.onOpenPorts}
          aria-label={"Ports, " + ownedPorts.length + " listening"} title={"Show " + ownedPorts.length + " listening port" + (ownedPorts.length === 1 ? "" : "s") + " in Ports"}>
          <Globe2 aria-hidden="true"/><span className="inspector-act-label">Ports</span>
          <span className="wb-count">{ownedPorts.length}</span></WbButton>}
        <span className="wb-spacer"/>
        <WbButton variant="danger" onClick={props.onTerminate} disabled={!props.canTerminate || row.pid <= 4}
          aria-label="End task" title={props.canTerminate && row.pid > 4 ? "End task (Del)" : row.pid <= 4 ? "Protected system processes can't be ended" : endReason}>
          <Square aria-hidden="true"/><span className="inspector-act-label">End task</span></WbButton>
      </div>
      <ProcessInspectorTabs row={row} ports={props.ports} onOpenHtmlPort={props.onOpenHtmlPort} onCopy={onCopy}>
        {context => <ProcessOverview row={row} snapshot={snapshot} relations={relations} series={series}
          context={context} onCopy={onCopy} onSelectProcess={props.onSelectProcess}
          onRevealExecutable={props.onRevealExecutable} onOpenHtmlPort={props.onOpenHtmlPort}/>}
      </ProcessInspectorTabs>
    </>;
  } else {
    body = <>
      <PaneHeader title="Inspector"><span className="wb-spacer"/>{closeButton}</PaneHeader>
      <div className="inspector-empty-body">
        <EmptyState icon={<MousePointerClick aria-hidden="true"/>} title="No process selected"
          keys={[
            [<><Kbd>↑</Kbd><Kbd>↓</Kbd></>, "Move"],
            [<Kbd>Enter</Kbd>, "Inspect"],
            [<Kbd>Del</Kbd>, "End task"],
            [<Kbd>Ctrl B</Kbd>, "Hide panel"],
          ]}>Select a row to inspect its usage, image and process tree.</EmptyState>
      </div>
    </>;
  }

  return <aside className="inspector-rail" aria-label="Selected process details">
    <InspectorResizeHandle width={props.width} onCommit={props.onCommitWidth} shellRef={props.shellRef}/>
    {body}
    <InspectorFooter snapshot={snapshot}/>
  </aside>;
}
