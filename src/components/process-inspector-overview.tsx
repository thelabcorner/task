import { memo, type ReactNode } from "react";
import { ChevronRight, Copy, ExternalLink, FolderOpen } from "lucide-react";
import { nativeRuntime } from "../hooks/use-monitor";
import { useVisibleClock } from "../hooks/use-visible-clock";
import type { ListeningPort } from "../hooks/use-port-monitor";
import { bytes, percent, processKey, rate, type ProcessRow, type Snapshot } from "../lib/processes";
import { formatProcessCpuTime } from "../lib/process-cpu-time";
import { formatUptime, uptimeSeconds } from "../lib/process-uptime";
import { basePriorityLabel, priorityClassLabel, vitalsReady, type ProcessRelations, type VitalsSeries } from "../lib/process-vitals";
import { useWorkspacePreference } from "../lib/workspace-preferences";
import { GroupHeader, IconButton, Meter, PathValue, PropertyRow, Skeleton, WarmingLabel } from "./ui/workbench";
import { PerformanceSparkline, type PerformanceTone } from "./performance-sparkline";
import { DiagnosticsAlert, type OverviewContext } from "./process-inspector-tabs";
import { ProcessSecurityFields } from "./process-security-fields";
import { ProcessEcoQosFields } from "./process-eco-qos-fields";
import { ProcessAffinityFields } from "./process-affinity-fields";
import { ProcessCpuSetsFields } from "./process-cpu-sets-fields";
import { ProcessWaitChainFields } from "./process-wait-chain";
import { ProcessGpuAttributionFields } from "./process-gpu-attribution";
import { ProcessEfficiencyModeFields } from "./process-efficiency-mode-fields";
import { ProcessDumpControls } from "./process-dump-controls";

const finite = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value);
/** Never print an unmeasured byte count as "0 B". */
const sizeText = (value: number | null | undefined) => finite(value) ? bytes(value) : "Unavailable";
const rateText = (value: number | null | undefined) => finite(value) ? rate(value) : "Unavailable";

/** Live uptime. `plain` drops the timer role so only one is announced per pane. */
export function ProcessUptime({ startedAt, plain = false }: { startedAt: number; plain?: boolean }) {
  const now = useVisibleClock();
  return <span className="wb-num" role={plain ? undefined : "timer"}
    aria-label={plain ? undefined : "Process uptime"}>
    {formatUptime(uptimeSeconds(startedAt, now))}
  </span>;
}

function CopyAction({ label, value, onCopy }: { label: string; value: string; onCopy: (value: string) => void }) {
  return <IconButton size="sm" label={label} onClick={() => onCopy(value)}><Copy aria-hidden="true"/></IconButton>;
}

/* ---------------- Vitals ---------------- */

function VitalCell({ tone, label, value, meta, metaTitle, series, at, ready, trend }: {
  tone: PerformanceTone | "time"; label: string; value: ReactNode; meta?: ReactNode; metaTitle?: string;
  series?: readonly number[]; at?: readonly number[]; ready?: boolean; trend?: boolean;
}) {
  return <div className="inspector-vital" data-tone={tone}>
    <span className="inspector-vital-label">
      {tone !== "time" && <span className="wb-swatch" data-tone={tone} aria-hidden="true"/>}{label}</span>
    <strong className="inspector-vital-value">{value}</strong>
    <span className="inspector-vital-meta" title={metaTitle}>{meta ?? " "}</span>
    {trend && <span className="inspector-vital-trend">
      {ready && series && tone !== "time"
        ? <PerformanceSparkline values={series} timestamps={at} tone={tone}/>
        : <WarmingLabel live className="inspector-vital-wait">Measuring</WarmingLabel>}
    </span>}
  </div>;
}

const Vitals = memo(function Vitals({ row, snapshot, series }: {
  row: ProcessRow; snapshot: Snapshot | null; series: VitalsSeries | null;
}) {
  const key = processKey(row);
  const ready = vitalsReady(series, key);
  const live = series?.key === key ? series : null;
  const read = row.readBytesPerSec, written = row.writtenBytesPerSec;
  const ioKnown = finite(read) && finite(written);
  const cpuMeasured = row.cpuReady !== false && finite(row.cpu);
  const share = snapshot?.totalMemory && finite(row.memory)
    ? percent(row.memory / snapshot.totalMemory * 100) + " of RAM" : undefined;
  const counts = [finite(row.threadCount) ? row.threadCount.toLocaleString() + " threads" : null,
    finite(row.handleCount) ? row.handleCount.toLocaleString() + " handles" : null].filter(Boolean).join(" · ");
  return <div className="inspector-vitals" role="group" aria-label="Live resource usage">
    <VitalCell tone="cpu" label="CPU" trend ready={ready} series={live?.cpu} at={live?.at}
      value={cpuMeasured ? percent(row.cpu) : "—"}
      meta={cpuMeasured ? (snapshot?.cpuSampleIntervalMs ? Math.round(snapshot.cpuSampleIntervalMs) + " ms window" : undefined) : "Measuring…"}/>
    <VitalCell tone="memory" label="Memory" trend ready={ready} series={live?.memory} at={live?.at}
      value={sizeText(row.memory)} meta={share}/>
    <VitalCell tone="disk" label="Disk I/O" trend ready={ready} series={live?.io} at={live?.at}
      value={ioKnown ? rate(read + written) : "—"}
      meta={ioKnown ? "R " + rate(read) + " · W " + rate(written) : undefined}
      metaTitle={ioKnown ? "Read " + rate(read) + " · Written " + rate(written) : undefined}/>
    <VitalCell tone="time" label="CPU time" value={formatProcessCpuTime(row.cpuTimeMs)} meta={counts || undefined}/>
  </div>;
});

/* ---------------- Groups ---------------- */

function InspectorGroup({ id, label, count, collapsed, onToggle, children }: {
  id: string; label: string; count?: ReactNode; collapsed: readonly string[];
  onToggle: (id: string) => void; children: ReactNode;
}) {
  const open = !collapsed.includes(id);
  const bodyId = "inspector-group-" + id;
  return <div className="inspector-group" data-group={id}>
    <GroupHeader label={label} count={count} expanded={open} controls={bodyId} onToggle={() => onToggle(id)}/>
    {/* Hidden, not unmounted: an in-flight native request keeps its state. */}
    <div id={bodyId} className="inspector-group-body" hidden={!open}>{children}</div>
  </div>;
}

export type ProcessOverviewProps = {
  row: ProcessRow;
  snapshot: Snapshot | null;
  relations: ProcessRelations | null;
  series: VitalsSeries | null;
  context: OverviewContext;
  onCopy: (value: string) => void;
  onSelectProcess: (key: string) => void;
  onRevealExecutable: () => void;
  onOpenHtmlPort: (port: ListeningPort) => void;
};

export function ProcessOverview({
  row, snapshot, relations, series, context, onCopy, onSelectProcess, onRevealExecutable, onOpenHtmlPort,
}: ProcessOverviewProps) {
  const [collapsed, setCollapsed] = useWorkspacePreference("inspectorCollapsed");
  const toggle = (id: string) => setCollapsed(current =>
    current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
  const { diagnostics, loading, error, htmlPorts, openPortsTab } = context;
  const parent = relations?.parent ?? null;
  const children = relations?.children ?? [];

  const nativePriority = diagnostics?.priorityClass != null ? priorityClassLabel(diagnostics.priorityClass) : null;
  const priority = nativePriority ?? basePriorityLabel(row.basePriority)
    ?? (loading ? <Skeleton width={44} height={8} className="inspector-value-skel"/> : "Unavailable");
  const threadCount = diagnostics?.threadEnumerationAvailable ? diagnostics.threads.length : row.threadCount;
  const handleCount = row.handleCount ?? diagnostics?.handleCount ?? null;
  const ramShare = snapshot?.totalMemory && finite(row.memory)
    ? row.memory / snapshot.totalMemory * 100 : null;
  const hasIoTotals = finite(row.readBytesTotal) || finite(row.writtenBytesTotal);

  return <div className="inspector-overview">
    {error && <DiagnosticsAlert message={error}/>}
    <Vitals row={row} snapshot={snapshot} series={series}/>

    <InspectorGroup id="process" label="Process" collapsed={collapsed} onToggle={toggle}>
      <PropertyRow label="PID" action={<CopyAction label="Copy PID" value={String(row.pid)} onCopy={onCopy}/>}>{row.pid}</PropertyRow>
      <PropertyRow label="Parent"
        action={row.parentPid != null ? <CopyAction label="Copy parent PID" value={String(row.parentPid)} onCopy={onCopy}/> : undefined}>
        {parent
          ? <><button type="button" className="wb-link" title={"Select " + parent.name + " (PID " + parent.pid + ")"}
              onClick={() => onSelectProcess(processKey(parent))}>{parent.name}</button>
            {" "}<span className="wb-muted">({parent.pid})</span></>
          : row.parentPid != null ? <span title="No live process with this PID started before this one">PID {row.parentPid} · exited</span>
          : "Unavailable"}
      </PropertyRow>
      {children.length > 0 && <PropertyRow label="Children">
        {children.length.toLocaleString()} · {children.slice(0, 3).map((child, index) => <span key={processKey(child)}>
          {index > 0 && ", "}
          <button type="button" className="wb-link" title={"Select " + child.name + " (PID " + child.pid + ")"}
            onClick={() => onSelectProcess(processKey(child))}>{child.name}</button></span>)}
        {children.length > 3 && <span className="wb-muted">, +{children.length - 3}</span>}
      </PropertyRow>}
      <PropertyRow label="Started">{row.startedAt > 0 ? new Date(row.startedAt * 1000).toLocaleString() : "Unavailable"}</PropertyRow>
      <PropertyRow label="Uptime"><ProcessUptime startedAt={row.startedAt}/></PropertyRow>
      {finite(row.cpuTimeMs) && <PropertyRow label="CPU time" title="Cumulative kernel + user execution across threads">
        {formatProcessCpuTime(row.cpuTimeMs)}</PropertyRow>}
      <PropertyRow label="Priority">{priority}</PropertyRow>
      {(finite(threadCount) || loading) && <PropertyRow label="Threads">
        {finite(threadCount) ? threadCount.toLocaleString() : <Skeleton width={28} height={8}/>}</PropertyRow>}
      {(finite(handleCount) || loading) && <PropertyRow label="Handles">
        {finite(handleCount) ? handleCount.toLocaleString() : <Skeleton width={28} height={8}/>}</PropertyRow>}
      {finite(row.sessionId) && <PropertyRow label="Session">
        {row.sessionId}{row.sessionId === 0 && <span className="wb-muted"> · System</span>}</PropertyRow>}
    </InspectorGroup>

    <InspectorGroup id="memory" label="Memory" collapsed={collapsed} onToggle={toggle}>
      <PropertyRow label="Private" meta={ramShare != null ? percent(ramShare) + " of physical RAM" : undefined}>
        <span className="inspector-meter-line">{sizeText(row.memory)}
          {ramShare != null && <Meter value={ramShare} tone="memory" width={48}/>}</span>
      </PropertyRow>
      {finite(row.workingSet) && <PropertyRow label="Working set" title="Includes shared resident pages"
        meta={finite(row.peakWorkingSet) ? "Peak " + bytes(row.peakWorkingSet) : undefined}>{bytes(row.workingSet)}</PropertyRow>}
      <PropertyRow label="Virtual" meta={finite(row.peakVirtualMemory) ? "Peak " + bytes(row.peakVirtualMemory) : undefined}>
        {sizeText(row.virtualMemory)}</PropertyRow>
      {finite(row.pageFaults) && <PropertyRow label="Page faults">{row.pageFaults.toLocaleString()}</PropertyRow>}
    </InspectorGroup>

    <InspectorGroup id="io" label="I/O" collapsed={collapsed} onToggle={toggle}>
      <PropertyRow label="Read">{rateText(row.readBytesPerSec)}</PropertyRow>
      <PropertyRow label="Write">{rateText(row.writtenBytesPerSec)}</PropertyRow>
      {hasIoTotals && <>
        {finite(row.readBytesTotal) && <PropertyRow label="Total read">{bytes(row.readBytesTotal)}</PropertyRow>}
        {finite(row.writtenBytesTotal) && <PropertyRow label="Total written">{bytes(row.writtenBytesTotal)}</PropertyRow>}
      </>}
    </InspectorGroup>

    <InspectorGroup id="image" label="Image" collapsed={collapsed} onToggle={toggle}>
      <PropertyRow label="Executable" stacked
        action={row.executable ? <>
          <CopyAction label="Copy executable path" value={row.executable} onCopy={onCopy}/>
          <IconButton size="sm" label="Open file location" disabled={!nativeRuntime}
            onClick={onRevealExecutable}><FolderOpen aria-hidden="true"/></IconButton></> : undefined}>
        {row.executable ? <PathValue path={row.executable}/> : <span className="wb-muted">Unavailable</span>}
      </PropertyRow>
    </InspectorGroup>

    {htmlPorts.length > 0 && <InspectorGroup id="websites" label="Local websites" count={htmlPorts.length}
      collapsed={collapsed} onToggle={toggle}>
      {htmlPorts.slice(0, 3).map(port => <div key={port.port} className="inspector-web-row">
        <span className="inspector-web-port wb-num">:{port.port}</span>
        <span className="inspector-web-title" title={port.http?.title ?? port.http?.url}>
          {port.http?.title ?? port.http?.url}</span>
        <IconButton size="sm" label={"Open local website on port " + port.port}
          title={"Open " + port.http?.url + " in default browser"}
          onClick={() => onOpenHtmlPort(port)}><ExternalLink aria-hidden="true"/></IconButton>
      </div>)}
      {htmlPorts.length > 3 && <button type="button" className="inspector-web-more" onClick={openPortsTab}>
        View all {htmlPorts.length} websites<ChevronRight aria-hidden="true"/></button>}
    </InspectorGroup>}

    <InspectorGroup id="security" label="Security" collapsed={collapsed} onToggle={toggle}>
      <ProcessSecurityFields row={row}/>
    </InspectorGroup>

    <InspectorGroup id="scheduling" label="Scheduling" count="EcoQoS · Efficiency · Affinity · CPU sets"
      collapsed={collapsed} onToggle={toggle}>
      <ProcessEcoQosFields row={row}/>
      <ProcessEfficiencyModeFields row={row}/>
      <ProcessAffinityFields row={row}/>
      <ProcessCpuSetsFields row={row}/>
    </InspectorGroup>

    <InspectorGroup id="diagnostics" label="Diagnostics" count="Wait chain · GPU · Minidump"
      collapsed={collapsed} onToggle={toggle}>
      <ProcessWaitChainFields row={row}/>
      <ProcessGpuAttributionFields row={row}/>
      <ProcessDumpControls row={row}/>
    </InspectorGroup>
  </div>;
}
