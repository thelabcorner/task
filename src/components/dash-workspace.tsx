/**
 * Dash — the ambient overview (docs/ui-workbench-v2.md §10). One calm
 * composition of telemetry Task already collects: KPI strip, processor trend +
 * per-core heatmap, thermals, top consumers, activity, memory, storage and
 * network. Every mark is a way into the owning tab.
 */
import { memo, useCallback, useMemo, type ReactNode, type MouseEvent, type KeyboardEvent } from "react";
import { Activity as ActivityIcon, AlertTriangle, CheckCircle2, CircleStop, Layers, Play, Thermometer } from "lucide-react";
import { useVisibleClock } from "../hooks/use-visible-clock";
import { useActivityPolling } from "../hooks/use-activity-polling";
import { bytes, percent, processKey, rate, systemCpuValue, type Snapshot } from "../lib/processes";
import { useWorkspacePreference } from "../lib/workspace-preferences";
import { formatTemperature, useUnits, type TemperatureMode } from "../lib/unit-preferences";
import { usePerformanceTelemetry } from "../lib/performance-telemetry-store";
import { useHardwareTelemetry } from "../lib/hardware-telemetry-store";
import { isAlertActive, useDashView, useDashActivity, refreshDashNativeHistory } from "../lib/dash-history";
import {
  adapterRate, dashConsumers, dashSparkSeries, dashWindowBounds, busiestDisk, DASH_WINDOWS, diskThroughput, formatUptime, niceDomain,
  primaryAdapter, seriesStats, THERMAL_SLOTS, windowLabel, windowOf,
  type ActivityEvent, type Consumer, type DashMetric, type DashSeries, type DashWindow, type ThermalSlot,
} from "../lib/dash-model";
import { resolveGpuAdapters } from "../lib/gpu-adapter-resolver";
import { gpuRailReading } from "../lib/performance-gpu-rail";
import { gpuResourceId } from "../lib/gpu-performance-history";
import { wddmResourceId } from "../lib/wddm-gpu-history";
import { diskTitle } from "../lib/disk-display";
import { PerformanceSparkline } from "./performance-sparkline";
import { ProcessIcon } from "./process-icon";
import { CoreHeatmap, DashTrendChart, type TrendSeries } from "./dash-charts";
import { ScrollView } from "./scroll-view";
import {
  Chip, DotList, EmptyRow, Kbd, Meter, PaneFooter, PaneHeader, ResourceIcon, Segmented, WarmingLabel,
  type WbResourceTone,
} from "./ui/workbench";
import "../dash.css";

type DashProps = {
  snapshot: Snapshot | null;
  error: string | null;
  nativeRuntime: boolean;
  onOpenPerformance: (resourceId: string) => void;
  onOpenHardware: () => void;
  onRevealProcess: (key: string) => void;
  onFilterProcesses: (query: string) => void;
  onProcessContext: (x: number, y: number, key: string, members?: readonly string[]) => void;
};

// Both pointer and keyboard activation enter the same App-owned process menu.
function processContextTrigger(open: DashProps["onProcessContext"], key: string, members?: readonly string[]) {
  return {
    "aria-haspopup": "menu" as const,
    onContextMenu: (event: MouseEvent<HTMLButtonElement>) => {
      event.preventDefault(); event.stopPropagation();
      open(event.clientX, event.clientY, key, members);
    },
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
      event.preventDefault(); event.stopPropagation();
      const rect = event.currentTarget.getBoundingClientRect();
      open(rect.left, rect.bottom, key, members);
    },
  };
}

const SPARK_POINTS = 90;
const FRESH_MS = 30_000;
const clockFormat = new Intl.DateTimeFormat(undefined,{hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false});
const shortClockFormat = new Intl.DateTimeFormat(undefined,{hour:"2-digit",minute:"2-digit",hour12:false});
const clock = (ms:number) => clockFormat.format(ms);
const shortClock = (ms:number) => shortClockFormat.format(ms);
const pctAxis = (value: number) => Math.round(value) + "%";
const CPU_DOMAIN = [0,100] as const;
const temperatureAxis = (value:number)=>Math.round(value)+"°";
const memoryAxis = (value:number)=>value===0?"0":bytes(value);
const WINDOW_NAMES: Record<DashWindow, string> = { 60: "last minute", 300: "last 5 minutes", 900: "last 15 minutes" };

function toDisplayTemperature(celsius: number, mode: TemperatureMode): number {
  return mode === "f" ? celsius * 9 / 5 + 32 : celsius;
}
function mapSeries(series: DashSeries, map: (value: number) => number): DashSeries {
  return { ...series, values: series.values.map(value => Number.isFinite(value) ? map(value) : value) };
}
/** Latest finite reading, only if it is recent enough to be "now". */
function current(series: DashSeries, now: number): number {
  const i=series.at.length-1;
  if(i<0 || series.at[i]>now || now-series.at[i]>FRESH_MS || !Number.isFinite(series.values[i])) return Number.NaN;
  return series.values[i];
}

/* ---------------- Card + tile chrome ---------------- */

function DashCard({ title, meta, actions, className, children, bodyClassName }: {
  title: string; meta?: ReactNode; actions?: ReactNode; className?: string; children: ReactNode; bodyClassName?: string;
}) {
  return <section className={"dash-card" + (className ? " " + className : "")} aria-label={title}>
    <header className="dash-card-head">
      <h2 className="dash-card-title">{title}</h2>
      {meta != null && <span className="dash-card-meta">{meta}</span>}
      {actions != null && <span className="dash-card-actions">{actions}</span>}
    </header>
    <div className={"dash-card-body" + (bodyClassName ? " " + bodyClassName : "")}>{children}</div>
  </section>;
}

type TileModel = {
  id: string; tone: WbResourceTone | "thermal"; name: string; meta?: string; seriesKey?: string;
  value: ReactNode; detail: ReactNode; series: DashSeries; warming?: boolean;
  alert?: { tone: "warn" | "danger"; label: string };
  open?: () => void; title: string;
};

const DashTile = memo(function DashTile({ tile, now, windowMs }: { tile: TileModel; now: number; windowMs: number }) {
  const [first,last]=dashWindowBounds(tile.series.at,now,windowMs);
  // Spark geometry is observation-relative, not wall-clock-relative. A clock
  // tick that doesn't change the included observations cannot change it.
  const spark = useMemo(() => {
    const series=tile.series;
    const clipped=first===0&&last===series.at.length?series:{at:series.at.slice(first,last),values:series.values.slice(first,last),
      ...(series.cadenceMs?{cadenceMs:series.cadenceMs.slice(first,last)}:{})};
    return dashSparkSeries(clipped,SPARK_POINTS,windowMs);
  }, [tile.series,first,last,windowMs]);
  const sparkTone = tile.tone === "thermal" ? "cpu" : tile.tone;
  return <button type="button" className="dash-tile" onClick={tile.open} disabled={!tile.open} title={tile.title}>
    <span className="dash-tile-label">
      {tile.tone === "thermal" ? <Thermometer className="wb-resource-icon" size={13} strokeWidth={1.7} aria-hidden="true"/>
        : <ResourceIcon kind={tile.tone}/>}
      <span>{tile.name}</span>
      {tile.alert ? <Chip tone={tile.alert.tone} title={tile.alert.label}>{tile.alert.label}</Chip>
        : tile.meta && <span className="dash-tile-meta">{tile.meta}</span>}
    </span>
    <span className="dash-tile-value">{tile.warming ? <WarmingLabel>Measuring</WarmingLabel> : tile.value}</span>
    <span className="dash-tile-detail">{tile.detail}</span>
    <span className="dash-tile-spark" aria-hidden="true">
      {spark.at.length > 1 && <PerformanceSparkline values={spark.values} timestamps={spark.at} cadenceMs={spark.cadenceMs} tone={sparkTone}
        motionKey={tile.id + ":" + windowMs + ":" + (tile.seriesKey ?? "")}
        gapMs={Math.max(5000, windowMs / SPARK_POINTS * 3)}/>}
    </span>
  </button>;
});

/* ---------------- Top consumers ---------------- */

const METRICS: readonly { id: DashMetric; label: string; tone: WbResourceTone; title: string }[] = [
  { id: "cpu", label: "CPU", tone: "cpu", title: "Share of total processor time (measured processes only)" },
  { id: "memory", label: "Memory", tone: "memory", title: "Private working set" },
  { id: "io", label: "I/O", tone: "disk", title: "Process read + write I/O: file, network and device I/O combined" },
];

const TopList=memo(function TopList({ metric, entries, total, totalLabel, physicalMemory, onPick, onContext, waiting }: {
  metric: typeof METRICS[number]; entries: readonly Consumer[]; total: string; totalLabel: string;
  physicalMemory: number; onPick: (entry: Consumer) => void; waiting: boolean;
  onContext: DashProps["onProcessContext"];
}) {
  const peak = entries[0]?.value ?? 0;
  const format = (value: number) => metric.id === "cpu" ? percent(value) : metric.id === "memory" ? bytes(value) : rate(value);
  const share = (value: number) => metric.id === "cpu" ? value / 100
    : metric.id === "memory" ? (physicalMemory > 0 ? value / physicalMemory : 0) : (peak > 0 ? value / peak : 0);
  return <div className="dash-top-col" role="group" aria-label={"Top processes by " + metric.label}>
    <div className="dash-top-head" title={metric.title}>
      <strong>{metric.label}</strong><span>{total}</span><span className="dash-top-head-note">{totalLabel}</span>
    </div>
    {waiting ? <EmptyRow><WarmingLabel>Measuring</WarmingLabel></EmptyRow>
      : entries.length ? entries.map(entry => <button key={entry.key} type="button" className="dash-row" onClick={() => onPick(entry)}
        data-process={entry.rowKey} {...processContextTrigger(onContext, entry.rowKey, entry.memberKeys)}
        title={entry.name + (entry.count > 1 ? " · " + entry.count + " processes" : " · PID " + entry.pid)
          + (entry.executable ? "\n" + entry.executable : "") + "\n" + (entry.count > 1 ? "Show in Processes" : "Select in Processes")}>
        <ProcessIcon executable={entry.executable} name={entry.name}/>
        <span className="dash-row-name">{entry.name}{entry.count > 1 && <small>×{entry.count}</small>}</span>
        <Meter value={Math.min(1, share(entry.value)) * 100} tone={metric.tone} width={44}
          title={metric.id === "io" ? "Relative to the top consumer" : undefined}/>
        <span className="dash-row-value">{format(entry.value)}</span>
      </button>)
      : <EmptyRow>{metric.id === "io" ? "No process I/O" : "Idle"}</EmptyRow>}
  </div>;
});

/* ---------------- Activity ---------------- */

const EVENT_ICON = { started: Play, exited: CircleStop, alert: AlertTriangle, recovered: CheckCircle2, summary: Layers } as const;

const ActivityList=memo(function ActivityList({ events, onReveal, onContext }: { events: readonly ActivityEvent[]; onReveal: (key: string) => void; onContext: DashProps["onProcessContext"] }) {
  if (!events.length) return <div className="dash-activity-empty">
    <WarmingLabel>Watching for changes</WarmingLabel>
    <p>Process starts and exits, and threshold crossings (CPU, memory, commit, temperature, disk space) appear here.</p>
  </div>;
  return <ol className="dash-activity" aria-label="Recent activity, newest first">
    {events.slice(0,80).map(event=><ActivityRow key={event.id} event={event} onReveal={onReveal} onContext={onContext}/>)}
  </ol>;
});
const ActivityRow=memo(function ActivityRow({event,onReveal,onContext}:{event:ActivityEvent;onReveal:(key:string)=>void;onContext:DashProps["onProcessContext"]}) {
  const Icon=EVENT_ICON[event.kind];
  const body=<>
    <time dateTime={new Date(event.at).toISOString()}>{clock(event.at)}</time>
    <Icon aria-hidden="true"/>
    <span className="dash-event-text">{event.title}{event.detail&&<small>{event.detail}</small>}</span>
  </>;
  return <li>{event.rowKey
    ? <button type="button" className="dash-event" data-tone={event.tone} onClick={()=>onReveal(event.rowKey!)}
        {...(event.count===1?processContextTrigger(onContext,event.rowKey):{})}
        title="Select in Processes (if still running)">{body}</button>
    : <div className="dash-event" data-tone={event.tone}>{body}</div>}</li>;
});

/* ---------------- Page ---------------- */

export function DashWorkspace({ snapshot, error, nativeRuntime, onOpenPerformance, onOpenHardware, onRevealProcess, onFilterProcesses, onProcessContext }: DashProps) {
  const history = useDashView();
  useActivityPolling(nativeRuntime,refreshDashNativeHistory,1000);
  const clockNow = useVisibleClock(1000);
  const [windowSeconds, setWindowSeconds] = useWorkspacePreference("dashWindow");
  const [groupApps, setGroupApps] = useWorkspacePreference("dashGroupApps");
  const units = useUnits();
  const telemetry = usePerformanceTelemetry();
  const hardware = useHardwareTelemetry();
  const windowMs = windowSeconds * 1000;
  const latestSample = history.cpu.at.length ? history.cpu.at[history.cpu.at.length - 1] : 0;
  const now = Math.max(clockNow, latestSample);
  const windowName = WINDOW_NAMES[windowSeconds];

  /* KPI tiles */
  const tiles = useMemo((): TileModel[] => {
    const cpu = systemCpuValue(snapshot);
    const memoryShare = snapshot && snapshot.totalMemory > 0 ? snapshot.usedMemory / snapshot.totalMemory * 100 : Number.NaN;
    const commitShare = snapshot?.committedBytes != null && snapshot.commitLimitBytes ? snapshot.committedBytes / snapshot.commitLimitBytes * 100 : Number.NaN;
    const disks = telemetry.disks.snapshot?.status === "ready" ? telemetry.disks.snapshot.disks : [];
    const busiest = busiestDisk(disks);
    const throughput = diskThroughput(disks);
    const adapters = telemetry.devices.snapshot?.networkAdapters ?? [];
    const primary = primaryAdapter(adapters);
    const gpu = busiestGpu(telemetry);
    const thermal = THERMAL_SLOTS.map(slot => ({ slot, value: current(history.temps[slot], now), label: history.thermalLabels[slot]?.label ?? slot }))
      .filter(item => Number.isFinite(item.value));
    const hottest = thermal.reduce<typeof thermal[number] | null>((a, b) => (!a || b.value > a.value ? b : a), null);
    const tempAlert = THERMAL_SLOTS.some(slot => isAlertActive(history, "temp-critical:" + slot)) ? "danger"
      : THERMAL_SLOTS.some(slot => isAlertActive(history, "temp:" + slot)) ? "warn" : null;
    const sensorsReady = hardware.snapshot?.status === "ready" || thermal.length > 0;
    const temperatureSeries = hottest ? history.temps[hottest.slot] : history.temps.cpu;
    const unit = (value: number) => formatTemperature(value, units.temperature === "both" ? "c" : units.temperature);
    return [
      { id: "cpu", tone: "cpu", name: "CPU", meta: snapshot ? snapshot.logicalCpus + " logical" : undefined,
        value: Number.isFinite(cpu) ? <>{Math.round(cpu)}<small>%</small></> : "—",
        detail: snapshot ? [snapshot.reportedCpuMhz ? (snapshot.reportedCpuMhz / 1000).toFixed(2) + " GHz" : null,
          snapshot.threadCount != null ? snapshot.threadCount.toLocaleString() + " threads" : null].filter(Boolean).join(" · ") || "Processor time" : "Waiting for sampler",
        series: history.cpu, warming: !snapshot,
        alert: isAlertActive(history, "cpu") ? { tone: "warn", label: "Saturated" } : undefined,
        open: () => onOpenPerformance("cpu"), title: "CPU · open in Performance" },
      { id: "memory", tone: "memory", name: "Memory", meta: snapshot ? bytes(snapshot.totalMemory) : undefined,
        value: Number.isFinite(memoryShare) ? <>{Math.round(memoryShare)}<small>%</small></> : "—",
        detail: snapshot ? bytes(snapshot.usedMemory) + " in use" + (Number.isFinite(commitShare) ? " · commit " + Math.round(commitShare) + "%" : "") : "Waiting for sampler",
        series: history.memoryPercent, warming: !snapshot,
        alert: isAlertActive(history, "commit") ? { tone: "warn", label: "Commit " + Math.round(commitShare) + "%" }
          : isAlertActive(history, "memory") ? { tone: "warn", label: "Pressure" } : undefined,
        open: () => onOpenPerformance("memory"), title: "Memory · open in Performance" },
      { id: "disk", tone: "disk", name: "Disk", meta: busiest ? diskTitle(busiest) : undefined,
        value: busiest ? <>{Math.round(busiest.activePercent!)}<small>%</small></> : "—",
        detail: busiest || throughput.read !== null || throughput.write !== null
          ? "R " + (throughput.read === null ? "—" : rate(throughput.read)) + " · W " + (throughput.write === null ? "—" : rate(throughput.write))
          : telemetry.disks.snapshot ? "Active time unavailable" : "Reading disk counters",
        series: history.disk, warming: !telemetry.disks.snapshot && nativeRuntime,
        open: busiest ? () => onOpenPerformance("disk:" + busiest.instance) : undefined,
        title: "Busiest physical disk by active time · open in Performance" },
      { id: "network", tone: "network", name: "Network", meta: primary ? (primary.details?.friendlyName || primary.name) : undefined,
        value: primary && Number.isFinite(adapterRate(primary)) ? rate(adapterRate(primary)) : "—",
        detail: primary ? "↓ " + (primary.receiveBytesPerSec === null ? "—" : rate(primary.receiveBytesPerSec))
          + " · ↑ " + (primary.transmitBytesPerSec === null ? "—" : rate(primary.transmitBytesPerSec))
          : telemetry.devices.snapshot ? "No active adapter" : "Reading adapters",
        series: history.network, warming: !telemetry.devices.snapshot && nativeRuntime,
        open: primary ? () => onOpenPerformance("net:" + primary.name) : undefined,
        title: "Adapter with the most traffic since boot · open in Performance" },
      { id: "gpu", tone: "gpu", name: "GPU", meta: gpu?.name,
        value: gpu && gpu.value !== null ? <>{Math.round(gpu.value)}<small>%</small></> : "—",
        detail: gpu ? (gpu.memory ?? gpu.source) : telemetry.wddm.snapshot || telemetry.nvidia.snapshot ? "No GPU load reading" : "Reading GPU engines",
        series: history.gpu, warming: !telemetry.wddm.snapshot && !telemetry.nvidia.snapshot && nativeRuntime,
        open: gpu ? () => onOpenPerformance(gpu.id) : undefined, title: "Busiest GPU (WDDM busiest engine) · open in Performance" },
      { id: "thermals", tone: "thermal", name: "Thermals",
        meta: hottest ? hottest.label : undefined,
        value: hottest ? unit(hottest.value) : "—",
        detail: thermal.length ? thermal.map(item => item.label.replace("Hottest drive", "Drive") + " " + Math.round(toDisplayTemperature(item.value, units.temperature === "f" ? "f" : "c")) + "°").join(" · ")
          : sensorsReady ? "No temperature sensors" : hardware.snapshot?.status === "unavailable" ? "No sensor provider" : "Connecting to sensors",
        series: temperatureSeries, seriesKey: hottest?.slot ?? "cpu",
        alert: tempAlert ? { tone: tempAlert, label: tempAlert === "danger" ? "Critical" : "Hot" } : undefined,
        open: onOpenHardware, title: "Hottest key temperature · open Hardware" },
    ];
  }, [snapshot, telemetry, hardware.snapshot, history, now, units.temperature, nativeRuntime, onOpenPerformance, onOpenHardware]);

  /* Processor */
  const cpuWindow = useMemo(() => seriesStats(windowOf(history.cpu, now, windowMs)), [history.cpu, now, windowMs]);
  const cpuSeries = useMemo((): TrendSeries[] => [{ id: "cpu", label: "CPU", tone: "cpu", series: history.cpu }], [history.cpu]);

  /* Thermals */
  const thermalSeries = useMemo((): TrendSeries[] => THERMAL_SLOTS
    .filter(slot => history.temps[slot].at.length)
    .map(slot => ({ id: slot, label: history.thermalLabels[slot]?.label ?? slot, detail: history.thermalLabels[slot]?.source,
      tone: slot === "cpu" ? "cpu" : slot === "gpu" ? "gpu" : slot === "drive" ? "disk" : "memory",
      series: units.temperature === "f" ? mapSeries(history.temps[slot], value => toDisplayTemperature(value, "f")) : history.temps[slot] })),
  [history.temps, history.thermalLabels, units.temperature]);
  const thermalDomain = useMemo((): [number, number] => {
    let min = Infinity, max = -Infinity;
    for (const item of thermalSeries) {
      const stats = seriesStats(windowOf(item.series, now, windowMs));
      if (stats.count) { min = Math.min(min, stats.min); max = Math.max(max, stats.max); }
    }
    return Number.isFinite(min) ? niceDomain(min - 3, max + 3, 30, 10) : [20, 100];
  }, [thermalSeries, now, windowMs]);
  const temperatureSymbol = units.temperature === "f" ? "°F" : "°C";
  const temperatureTip=useCallback((value:number)=>Math.round(value*10)/10+" "+temperatureSymbol,[temperatureSymbol]);

  /* Top consumers */
  const rows = snapshot?.rows;
  const {consumers,ioTotal} = useMemo(() => rows ? dashConsumers(rows,8,groupApps,processKey) : {consumers:[[],[],[]],ioTotal:NaN},[rows,groupApps]);
  const pick = useCallback((entry: Consumer) => {
    if (entry.count > 1) onFilterProcesses("name:" + (/\s/.test(entry.name) ? "\"" + entry.name + "\"" : entry.name));
    else onRevealProcess(entry.rowKey);
  }, [onFilterProcesses,onRevealProcess]);

  /* Memory */
  const memorySeries = useMemo((): TrendSeries[] => [{ id: "memory", label: "In use", tone: "memory", series: history.memory }], [history.memory]);
  const totalMemory = snapshot?.totalMemory ?? 0;
  const memoryDomain=useMemo(()=>[0,totalMemory] as const,[totalMemory]);

  /* Storage + network */
  const volumes = useMemo(() => (telemetry.devices.snapshot?.disks ?? [])
    .filter(volume => volume.totalBytes > 0).sort((a, b) => a.mountPoint.localeCompare(b.mountPoint)), [telemetry.devices.snapshot]);
  const adapters = useMemo(() => (telemetry.devices.snapshot?.networkAdapters ?? [])
    .filter(adapter => adapter.receiveBytesPerSec !== null || adapter.transmitBytesPerSec !== null)
    .map(adapter => ({ adapter, total: adapterRate(adapter) }))
    .sort((a, b) => (Number.isFinite(b.total) ? b.total : -1) - (Number.isFinite(a.total) ? a.total : -1)), [telemetry.devices.snapshot]);
  const lowSpace = volumes.some(volume => isAlertActive(history, "volume:" + volume.mountPoint));

  const identity = snapshot ? [snapshot.cpuBrand?.trim() || null, snapshot.logicalCpus + " logical processors",
    bytes(snapshot.totalMemory) + " RAM", snapshot.uptimeSeconds != null ? "Up " + formatUptime(snapshot.uptimeSeconds) : null] : [];

  return <div className="dash" data-history-source={history.historySource}>
    <PaneHeader title="Dash" className="dash-head">
      <span className="dash-identity"><DotList parts={identity}/></span>
      <span className="wb-spacer"/>
      <Segmented label="Time window" value={windowSeconds} onChange={value => setWindowSeconds(value)}
        options={DASH_WINDOWS.map(seconds => ({ value: seconds, label: windowLabel(seconds), title: "Show the " + WINDOW_NAMES[seconds] }))}/>
    </PaneHeader>
    {error && <div className="dash-alert" role="alert"><AlertTriangle aria-hidden="true"/><span>Sampler disconnected: {error}</span></div>}
    {nativeRuntime && history.historyError && <div className="dash-alert" role="status" title={history.historyError}><AlertTriangle aria-hidden="true"/><span>Native history temporarily unavailable · retrying</span></div>}
    {nativeRuntime && history.historySource === "legacy" && <div className="dash-alert" role="status"><AlertTriangle aria-hidden="true"/><span>Native history replay requires the updated Task runtime.</span></div>}
    <ScrollView axis="vertical" className="dash-scroll" viewportClassName="dash-scroll-viewport"
      label="Scroll dashboard" viewportTabIndex={0}>
      <div className="dash-grid">
        <div className="dash-kpis" role="group" aria-label="Key metrics">
          {tiles.map(tile => <DashTile key={tile.id} tile={tile} now={now} windowMs={windowMs}/>)}
        </div>

        <DashCard title="Processor" className="dash-span-processor"
          meta={snapshot?.cpuBrand?.trim()}
          actions={cpuWindow.count ? <span className="dash-stat-line">Avg <b>{Math.round(cpuWindow.mean)}%</b> · Peak <b>{Math.round(cpuWindow.max)}%</b></span> : undefined}>
          {history.cpu.at.length
            ? <DashTrendChart series={cpuSeries} now={now} windowMs={windowMs} domain={CPU_DOMAIN} format={pctAxis}
                formatTip={percent} height={112}
                label={"Total CPU, " + windowName + ": now " + (Number.isFinite(cpuWindow.latest) ? Math.round(cpuWindow.latest) + "%" : "unavailable")
                  + (cpuWindow.count ? ", average " + Math.round(cpuWindow.mean) + "%, peak " + Math.round(cpuWindow.max) + "%" : "")}/>
            : <div className="dash-chart-wait" style={{ height: 112 }}><WarmingLabel live>Waiting for the first sample</WarmingLabel></div>}
          {history.logical.frames.length > 0 && <>
            <div className="dash-heat-head">
              <span>Logical processors · {history.logical.frames[history.logical.frames.length - 1].length}</span>
              <span className="dash-scale" aria-hidden="true">0%<i/>100%</span>
            </div>
            <CoreHeatmap logical={history.logical} now={now} windowMs={windowMs}
              label={"Per-logical-processor utilization heatmap, " + windowName + ". Open Performance for exact per-core values."}/>
          </>}
        </DashCard>

        <DashCard title="Thermals" className="dash-span-thermals" bodyClassName="dash-fill"
          meta={thermalSeries.length ? temperatureSymbol : undefined}
          actions={tiles[5].alert ? <Chip tone={tiles[5].alert.tone}>{tiles[5].alert.tone === "danger" ? "Critical" : "Running hot"}</Chip> : undefined}>
          {thermalSeries.length ? <>
            <ul className="dash-legend" aria-label="Current temperatures">
              {thermalSeries.map(item => <li key={item.id} title={item.detail}>
                <i style={{ color: "var(--wb-tone-" + item.tone + ")" }}/>
                <span>{item.label}</span>
                <b>{formatTemperature(current(history.temps[item.id as ThermalSlot], now), units.temperature)}</b>
              </li>)}
            </ul>
            <div className="dash-fill-chart">
              <DashTrendChart series={thermalSeries} now={now} windowMs={windowMs} domain={thermalDomain}
                format={temperatureAxis}
                formatTip={temperatureTip}
                label={"Temperatures, " + windowName + ": " + thermalSeries.map(item => item.label + " "
                  + formatTemperature(current(history.temps[item.id as ThermalSlot], now), units.temperature)).join(", ")}/>
            </div>
          </> : <div className="dash-thermal-empty">
            {hardware.snapshot?.status === "unavailable" || (hardware.snapshot?.status === "ready" && !thermalSeries.length)
              ? <>
                  <strong>No temperature sensors</strong>
                  <p>{hardware.snapshot?.message || "Task reads CPU and drive temperatures from OpenHardwareMonitor or LibreHardwareMonitor (WMI) and NVIDIA GPU temperature from NVML."}</p>
                  <button type="button" className="wb-link" onClick={onOpenHardware}>Open Hardware</button>
                </>
              : <WarmingLabel live>Connecting to sensor providers</WarmingLabel>}
          </div>}
        </DashCard>

        <DashCard title="Top processes" className="dash-span-top"
          meta={snapshot ? snapshot.processCount.toLocaleString() + " running" : undefined}
          actions={<Segmented label="Group processes" value={groupApps ? "apps" : "processes"} onChange={value => setGroupApps(value === "apps")}
            options={[{ value: "processes", label: "Processes", title: "One row per process" },
              { value: "apps", label: "Apps", title: "Group processes by image name" }]}/>}
          bodyClassName="dash-top">
          {METRICS.map((metric, index) => <TopList key={metric.id} metric={metric} entries={consumers[index]}
            waiting={!snapshot} physicalMemory={totalMemory} onPick={pick} onContext={onProcessContext}
            total={metric.id === "cpu" ? (Number.isFinite(systemCpuValue(snapshot)) ? percent(systemCpuValue(snapshot)) : "—")
              : metric.id === "memory" ? (snapshot ? bytes(snapshot.usedMemory) : "—") : (Number.isFinite(ioTotal) ? rate(ioTotal) : "—")}
            totalLabel={metric.id === "cpu" ? "total" : metric.id === "memory" ? "in use" : "all processes"}/>)}
        </DashCard>

        <ActivityCard onReveal={onRevealProcess} onContext={onProcessContext}/>

        <DashCard title="Memory" className="dash-span-third" meta={totalMemory ? bytes(totalMemory) + " installed" : undefined}>
          {history.memory.at.length && totalMemory
            ? <DashTrendChart series={memorySeries} now={now} windowMs={windowMs} domain={memoryDomain} height={64}
                format={memoryAxis} formatTip={bytes}
                label={"Memory in use, " + windowName + ": " + bytes(snapshot?.usedMemory ?? Number.NaN) + " of " + bytes(totalMemory)}/>
            : <div className="dash-chart-wait" style={{ height: 64 }}><WarmingLabel>Measuring</WarmingLabel></div>}
          <MemoryFacts snapshot={snapshot} commitHigh={isAlertActive(history,"commit")}/>
        </DashCard>

        <DashCard title="Storage" className="dash-span-third"
          meta={volumes.length ? volumes.length + (volumes.length === 1 ? " volume" : " volumes") : undefined}
          actions={lowSpace ? <Chip tone="warn">Low space</Chip> : undefined}>
          {volumes.length ? <ul className="dash-list">
            {volumes.map(volume => {
              const used = volume.usedBytes / volume.totalBytes * 100;
              const low = used >= 90;
              return <li key={volume.mountPoint} className="dash-list-row" title={volume.name + " · " + volume.fileSystem + " · " + bytes(volume.totalBytes) + " total"}>
                <span className="dash-list-name"><b>{volume.mountPoint.replace(/\\$/, "")}</b><small>{volume.name || volume.fileSystem}</small></span>
                <Meter value={used} tone={low ? "warn" : "disk"} width={56} title={Math.round(used) + "% used"}/>
                <span className={"dash-list-value" + (low ? " is-warn" : "")}>{bytes(volume.availableBytes)} free</span>
              </li>;
            })}
          </ul> : <EmptyRow>{telemetry.devices.snapshot ? "No mounted volumes" : <WarmingLabel>Reading volumes</WarmingLabel>}</EmptyRow>}
        </DashCard>

        <DashCard title="Network" className="dash-span-third"
          meta={adapters.length ? adapters.length + (adapters.length === 1 ? " adapter" : " adapters") : undefined}>
          {adapters.length ? <ul className="dash-list">
            {adapters.slice(0, 5).map(({ adapter }) => <li key={adapter.name}>
              <button type="button" className="dash-list-row" onClick={() => onOpenPerformance("net:" + adapter.name)}
                title={(adapter.details?.friendlyName || adapter.name) + " · open in Performance"}>
                <span className="dash-list-name"><b>{adapter.details?.friendlyName || adapter.name}</b></span>
                <span className="dash-list-value">↓ {adapter.receiveBytesPerSec === null ? "—" : rate(adapter.receiveBytesPerSec)}</span>
                <span className="dash-list-value">↑ {adapter.transmitBytesPerSec === null ? "—" : rate(adapter.transmitBytesPerSec)}</span>
              </button>
            </li>)}
          </ul> : <EmptyRow>{telemetry.devices.snapshot ? "No active adapters" : <WarmingLabel>Reading adapters</WarmingLabel>}</EmptyRow>}
        </DashCard>
      </div>
    </ScrollView>
    <PaneFooter end={<Kbd>Ctrl 0</Kbd>}>
      <span><DotList parts={snapshot ? [
        snapshot.processCount.toLocaleString() + " processes",
        snapshot.threadCount != null ? snapshot.threadCount.toLocaleString() + " threads" : null,
        snapshot.handleCount != null ? snapshot.handleCount.toLocaleString() + " handles" : null,
        "Sampled " + clock(snapshot.capturedAt),
      ] : [<WarmingLabel key="wait">Waiting for the first sample</WarmingLabel>]}/></span>
    </PaneFooter>
  </div>;
}

const ActivityCard=memo(function ActivityCard({onReveal,onContext}:{onReveal:DashProps["onRevealProcess"];onContext:DashProps["onProcessContext"]}){
  const {since,activity}=useDashActivity();
  return <DashCard title="Activity" className="dash-span-activity" bodyClassName="dash-activity-body"
    meta={since?"Since "+shortClock(since):undefined}
    actions={<ActivityIcon className="dash-card-glyph" size={13} strokeWidth={1.7} aria-hidden="true"/>}>
    <ScrollView axis="vertical" className="dash-activity-scroll" viewportClassName="dash-activity-viewport"
      label="Scroll recent activity" viewportTabIndex={0}>
      <ActivityList events={activity} onReveal={onReveal} onContext={onContext}/>
    </ScrollView>
  </DashCard>;
});

const MemoryFacts=memo(function MemoryFacts({ snapshot, commitHigh }: { snapshot: Snapshot | null; commitHigh:boolean }) {
  if (!snapshot) return null;
  const total = snapshot.totalMemory;
  const committed = snapshot.committedBytes, limit = snapshot.commitLimitBytes;
  const commitShare = committed != null && limit ? committed / limit * 100 : Number.NaN;
  return <ul className="dash-list dash-memory-facts">
    <li className="dash-list-row" title="Physical memory in use">
      <span className="dash-list-name"><b>In use</b></span>
      <Meter value={total > 0 ? snapshot.usedMemory / total * 100 : 0} tone="memory" width={56}/>
      <span className="dash-list-value">{bytes(snapshot.usedMemory)}</span>
    </li>
    {Number.isFinite(commitShare) && <li className="dash-list-row" title={"Committed " + bytes(committed!) + " of a " + bytes(limit!) + " commit limit"}>
      <span className="dash-list-name"><b>Committed</b><small>of {bytes(limit!)}</small></span>
      <Meter value={commitShare} tone={commitHigh ? "warn" : "memory"} width={56}/>
      <span className={"dash-list-value" + (commitHigh ? " is-warn" : "")}>{bytes(committed!)}</span>
    </li>}
    {snapshot.availableMemoryBytes != null && <li className="dash-list-row">
      <span className="dash-list-name"><b>Available</b></span><span/>
      <span className="dash-list-value">{bytes(snapshot.availableMemoryBytes)}</span>
    </li>}
    {snapshot.cachedBytes != null && <li className="dash-list-row">
      <span className="dash-list-name"><b>Cached</b></span><span/>
      <span className="dash-list-value">{bytes(snapshot.cachedBytes)}</span>
    </li>}
  </ul>;
});

/** The busiest GPU, using Task Manager's WDDM busiest-engine reading (NVML fallback). */
function busiestGpu(telemetry: ReturnType<typeof usePerformanceTelemetry>): {
  id: string; name: string; value: number | null; source: string; memory: string | null;
} | null {
  const wddm = telemetry.wddm.snapshot?.status === "ready" ? telemetry.wddm.snapshot.adapters : [];
  const nvidia = telemetry.nvidia.snapshot?.status === "ready" ? telemetry.nvidia.snapshot.devices : [];
  const resolved = resolveGpuAdapters(wddm, nvidia);
  let best: { id: string; name: string; value: number | null; source: string; memory: string | null } | null = null;
  const vram = (used: number | null | undefined, total: number | null | undefined) =>
    used != null && total ? "VRAM " + bytes(used) + " / " + bytes(total) : null;
  for (const { wddm: adapter, nvidia: match } of resolved.resolved) {
    const reading = gpuRailReading(adapter, match, telemetry.histories);
    const candidate = { id: match ? gpuResourceId(match) : wddmResourceId(adapter), name: adapter.name || match?.name || "GPU",
      value: reading.value, source: reading.source, memory: vram(match?.memoryUsedBytes, match?.memoryTotalBytes) };
    if (!best || (candidate.value ?? -1) > (best.value ?? -1)) best = candidate;
  }
  for (const gpu of resolved.unmatchedNvidia) {
    const candidate = { id: gpuResourceId(gpu), name: gpu.name, value: gpu.utilizationPercent, source: "NVIDIA NVML",
      memory: vram(gpu.memoryUsedBytes, gpu.memoryTotalBytes) };
    if (!best || (candidate.value ?? -1) > (best.value ?? -1)) best = candidate;
  }
  return best;
}
