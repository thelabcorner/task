import { hardwareProviderPrefix } from "../hooks/use-hardware-monitor";
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Activity, Copy, Fan, Gauge, ListFilter, OctagonAlert, Pin, PinOff, RefreshCw, Thermometer, TriangleAlert, WifiOff, X } from "lucide-react";
import { Chip, DotList, EmptyRow, EmptyState, GroupHeader, IconButton, Meter, PaneFooter, PaneHeader, PropertyRow, ResourceIcon, SearchField, SkeletonRows, StatStrip, SurfaceLoading, WbButton } from "./ui/workbench";
import { CompactSelect } from "./compact-select";
import { ScrollView } from "./scroll-view";
import { PerformanceSparkline, type PerformanceTone } from "./performance-sparkline";
import { HardwareTrendChart } from "./hardware-trend-chart";
import type { HardwareSensor } from "../hooks/use-hardware-monitor";
import { nativeRuntime } from "../hooks/use-monitor";
import { useUnits, formatRate, formatSize, formatTemperature } from "../lib/unit-preferences";
import { hardwareStats, hardwareContinuityGapMs, type HardwarePoint } from "../lib/hardware-history";
import { nvmlSensors, type ObservedHardwareSensor } from "../lib/hardware-nvml-sensors";
import { useHardwareTelemetry } from "../lib/hardware-telemetry-store";
import { useNvidiaTelemetry } from "../lib/nvidia-telemetry-store";
import { getHardwareScrollOffset, useHardwareScroll } from "../lib/hardware-scroll-session";
import { useWorkspacePreference } from "../lib/workspace-preferences";
import { HARDWARE_PIN_LIMIT, canPin, displayHardwareId, groupSensors, nextSensorIndex, providerStatus, sensorMeter, sensorThreshold, togglePinned, type Threshold } from "../lib/hardware-presentation";
import { ContextMenu, type MenuEntry } from "./context-menu";
import { cn } from "../lib/utils";
import {
  loadedSpans, telemetryTimeline, useRecorderRange, useTimeline, useTimelineBounds, viewEnd, type RangeSpec,
} from "../lib/telemetry-timeline";
import { mergeHardwarePoints, recordedHardwarePoints } from "../lib/recorder-graph-merge";
import type { TimeOverlays } from "./time-graph-paint";
import {filterHardwareInventory,reconcileHardwareInventory,type HardwareInventory} from "../lib/hardware-inventory";
import {useWorkspaceSelection} from "../hooks/use-workspace-selection";
import {WorkspaceSelectionBar} from "./workspace-selection-bar";

type Kind = "all" | "Temperature" | "Fan" | "Load" | "Power" | "Clock" | "Data" | "Voltage" | "Control";
type Sensor = ObservedHardwareSensor;
const sensorKey=(sensor:Sensor)=>sensor.id;
type Device = { id: string; label: string; sublabel: string; kind: string; tone: PerformanceTone; sensors: Sensor[]; featured: Sensor };

const OPTIONS: { value: Kind; label: string }[] = [
  { value: "all", label: "All sensors" },
  { value: "Temperature", label: "Temperature" },
  { value: "Fan", label: "Fan / duty cycle" },
  { value: "Load", label: "Utilization" },
  { value: "Power", label: "Power / current" },
  { value: "Clock", label: "Clocks / frequency" },
  { value: "Voltage", label: "Voltage" },
  { value: "Data", label: "Memory / throughput" },
];

const wholeNumber=new Intl.NumberFormat("en-US",{maximumFractionDigits:0});
const decimalNumber=new Intl.NumberFormat("en-US",{maximumFractionDigits:1});
function formatReading(sensor: Pick<HardwareSensor, "kind" | "unit" | "value">,
  preferences: ReturnType<typeof useUnits>): string {
  const value = sensor.value;
  if (value === null || !Number.isFinite(value)) return "Unavailable";
  if (sensor.kind === "Temperature") return formatTemperature(value, preferences.temperature);
  if (sensor.kind === "Throughput") return formatRate(value, preferences.rate);
  if (sensor.kind === "Data") return formatSize(value * 1024 ** 3, preferences.size);
  if (sensor.kind === "SmallData") return formatSize(value * 1024 ** 2, preferences.size);
  return (["Fan","Clock","Frequency"].includes(sensor.kind)?wholeNumber:decimalNumber).format(value)+(sensor.unit?" "+sensor.unit:"");
}

function category(parent: string): { label: string; kind: string; tone: PerformanceTone } {
  const path = parent.toLowerCase();
  if (path.startsWith("nvml:") || /(?:nvidiagpu|atigpu|intelgpu|gpu)/.test(path))
    return { label: "GPU", kind: "Graphics", tone: "gpu" };
  if (/(?:amdcpu|intelcpu|cpu)/.test(path))
    return { label: "CPU", kind: "Processor", tone: "cpu" };
  if (/(?:hdd|storage|nvme|ssd)/.test(path))
    return { label: "Disk", kind: "Storage", tone: "disk" };
  if (/(?:ram|memory)/.test(path))
    return { label: "Memory", kind: "Memory", tone: "memory" };
  if (/(?:lpc|mainboard|board|superio)/.test(path))
    return { label: "Motherboard", kind: "Mainboard", tone: "cpu" };
  return { label: "Device", kind: "Hardware", tone: "network" };
}

function deviceLabel(parent: string, sample: Sensor): string {
  if (sample.source === "NVIDIA NVML") return sample.device;
  const type = category(parent);
  const index = parent.match(/\/(\d+)\/?$/)?.[1];
  return index !== undefined ? type.label + " " + index : type.label;
}

function matchesKind(sensor: Sensor, kind: Kind): boolean {
  if (kind === "all") return true;
  if (kind === "Fan") return sensor.kind === "Fan" || sensor.kind === "Control";
  if (kind === "Power") return sensor.kind === "Power" || sensor.kind === "Current";
  if (kind === "Clock") return sensor.kind === "Clock" || sensor.kind === "Frequency";
  if (kind === "Data") return ["Data", "SmallData", "Throughput"].includes(sensor.kind);
  return sensor.kind === kind;
}

function featureSensor(sensors: readonly Sensor[]): Sensor {
  const priority = ["Temperature", "Load", "Fan", "Power", "Clock", "Control", "Voltage", "Data"];
  for (const kind of priority) {
    // Stable metric identity matters more than momentary availability.
    // Never replace a temperature trace with a load trace during a null sample.
    const sensor = sensors.find(s => s.kind === kind);
    if (sensor) return sensor;
  }
  return sensors[0];
}

function DeviceIcon({ kind }: {kind: string}) {
  return <ResourceIcon kind={kind === "Graphics" ? "gpu" : kind === "Processor" ? "cpu"
    : kind === "Storage" ? "disk" : kind === "Memory" ? "memory" : "board"}/>;
}
function SensorIcon({ kind }: {kind: string}) {
  const Icon = kind === "Temperature" ? Thermometer : kind === "Fan" || kind === "Control" ? Fan :
    kind === "Load" ? Gauge : Activity;
  return <Icon size={13} strokeWidth={1.7} aria-hidden="true"/>;
}

function ThresholdGlyph({ threshold }: { threshold: Threshold }) {
  if (threshold.level === "normal") return null;
  const Icon = threshold.level === "danger" ? OctagonAlert : TriangleAlert;
  return <><Icon size={12} strokeWidth={1.9} aria-hidden="true" className="hardware-threshold-icon"/>
    <span className="wb-sr">{threshold.label + ": "}</span></>;
}

const PIN_FULL_TITLE = "Watchlist is full (" + HARDWARE_PIN_LIMIT + " pinned). Unpin a sensor to add another.";

const EMPTY_POINTS: readonly HardwarePoint[] = [];
const DEVICE_ROW_PITCH = 40;
const EMPTY_SENSORS:Sensor[]=[];
const sparkCache=new WeakMap<readonly HardwarePoint[],{values:number[];times:number[]}>();
function sparkSeries(points:readonly HardwarePoint[]){
  let cached=sparkCache.get(points);if(cached)return cached;
  const values:number[]=[],times:number[]=[];for(const p of points){values.push(p.value??NaN);times.push(p.at);}
  cached={values,times};sparkCache.set(points,cached);return cached;
}
/** Only visible rail entries own canvas instances; series are memoized per device. */
const HardwareDeviceRow = memo(function HardwareDeviceRow({ item, points, active, units, onSelect }: {
  item: Device; points: readonly HardwarePoint[]; active: boolean;
  units: ReturnType<typeof useUnits>; onSelect: (id: string) => void;
}) {
  const {values,times}=useMemo(()=>sparkSeries(points),[points]);
  const gapMs = useMemo(() => hardwareContinuityGapMs(points, item.featured.id), [points, item.featured.id]);
  const reading = formatReading(item.featured, units);
  const hasMeasurements = values.some(Number.isFinite);
  return <button type="button" className="wb-list-row hardware-device"
    aria-pressed={active} onClick={() => onSelect(item.id)}
    title={item.label + " · " + item.id + " · " + item.featured.name + ": " + reading}>
    <span className="hardware-device-copy">
      <strong><DeviceIcon kind={item.kind}/><span>{item.label}</span></strong>
      <small>{reading} · {item.featured.name}</small>
    </span>
    <span className="hardware-device-preview" data-empty={!hasMeasurements} aria-hidden="true">
      <PerformanceSparkline values={values} timestamps={times} tone={item.tone} gapMs={gapMs}
        motionPolicy="instant" motionKey={item.featured.id}/>
      {!hasMeasurements && <span className="hardware-preview-empty">—</span>}
    </span>
  </button>;
},(a,b)=>a.item.id===b.item.id&&a.item.label===b.item.label&&a.item.kind===b.item.kind&&a.item.tone===b.item.tone&&a.item.featured===b.item.featured&&a.points===b.points&&a.active===b.active&&a.units===b.units&&a.onSelect===b.onSelect);

type WatchEntry = { id: string; sensor: Sensor | undefined; label: string; tone: PerformanceTone };

/** Pinned sensor tile. Unreported ids stay visible as a muted "Unavailable" tile. */
const HardwareWatchTile = memo(function HardwareWatchTile({ entry, points, units, active, onOpen, onUnpin }: {
  entry: WatchEntry; points: readonly HardwarePoint[]; units: ReturnType<typeof useUnits>;
  active: boolean; onOpen: (sensor: Sensor) => void; onUnpin: (id: string) => void;
}) {
  const { sensor, id } = entry;
  const {values,times}=useMemo(()=>sparkSeries(points),[points]);
  const gapMs = useMemo(() => hardwareContinuityGapMs(points, id), [points, id]);
  const threshold = sensor ? sensorThreshold(sensor.kind, sensor.value, sensor.unit) : null;
  const name = sensor?.name ?? displayHardwareId(id);
  return <div className={cn("hardware-tile", active && "is-selected", !sensor && "is-unavailable")}>
    <button type="button" className="hardware-tile-main" aria-pressed={sensor ? active : undefined}
      disabled={!sensor} onClick={() => sensor && onOpen(sensor)}
      title={sensor ? entry.label + " · " + sensor.name + " · " + id : "Not currently reported · " + id}>
      <span className="hardware-tile-label">{sensor ? entry.label + " · " + name : name}</span>
      <span className="hardware-tile-row">
        <strong className="hardware-value" data-level={threshold?.level ?? "normal"}
          title={threshold?.label || undefined}>
          {threshold && <ThresholdGlyph threshold={threshold}/>}
          {sensor ? formatReading(sensor, units) : "Unavailable"}
        </strong>
        {sensor && <PerformanceSparkline values={values} timestamps={times} tone={entry.tone} gapMs={gapMs}
          motionPolicy="instant" motionKey={id}/>}
      </span>
    </button>
    <IconButton size="sm" className="hardware-tile-unpin" label={"Unpin " + name}
      title={"Unpin " + name + " from watchlist"} onClick={() => onUnpin(id)}>
      <PinOff aria-hidden="true"/></IconButton>
  </div>;
},(a,b)=>a.entry.id===b.entry.id&&a.entry.sensor===b.entry.sensor&&a.entry.label===b.entry.label&&a.entry.tone===b.entry.tone&&a.points===b.points&&a.units===b.units&&a.active===b.active&&a.onOpen===b.onOpen&&a.onUnpin===b.onUnpin);

const HardwareSensorRow = memo(function HardwareSensorRow({
  item, series, spanMs, endAt, units, tone, active, pinned, pinBlocked, onSelect, onContext, onTogglePin,
}: {
  item: Sensor; series: readonly HardwarePoint[]; spanMs: number; endAt: number | undefined;
  units: ReturnType<typeof useUnits>;
  tone: PerformanceTone; active: boolean; pinned: boolean; pinBlocked: boolean;
  onSelect: (id: string,event:MouseEvent) => void; onContext: (item: Sensor, event: MouseEvent) => void;
  onTogglePin: (id: string) => void;
}) {
  // Min / Max describe the viewed window: the newest span live, the window
  // ending at the camera's right edge while viewing history.
  const stats = useMemo(() => hardwareStats(series, spanMs, endAt), [series, spanMs, endAt]);
  const threshold = sensorThreshold(item.kind, item.value, item.unit);
  const meter = sensorMeter(item.kind, item.value, item.unit);
  const cell = (value: number | null) => value === null ? "—" : formatReading({ ...item, value }, units);
  const blocked = pinBlocked && !pinned;
  return <div className={cn("hardware-sensor-row", active && "is-selected")} data-sensor-id={item.id}>
    <button type="button" className="hardware-sensor" aria-pressed={active}
      tabIndex={active ? 0 : -1} onClick={event => onSelect(item.id,event)}
      onContextMenu={event => onContext(item, event)} title={item.id}>
      <span className="hardware-sensor-name"><SensorIcon kind={item.kind}/><span>{item.name}</span></span>
      <strong className="hardware-value hardware-num" data-level={threshold.level}
        title={threshold.label || undefined}>
        <ThresholdGlyph threshold={threshold}/>{formatReading(item, units)}
      </strong>
      <span className="hardware-num hw-col-min">{cell(stats.min)}</span>
      <span className="hardware-num hw-col-max">{cell(stats.max)}</span>
      <span className="hw-col-meter">{meter && <Meter value={meter.value} max={meter.max}
        tone={threshold.level !== "normal" ? threshold.level : tone}/>}</span>
    </button>
    <IconButton size="sm" className="hardware-pin" pressed={pinned} tabIndex={-1} disabled={blocked}
      label={(pinned ? "Unpin " : "Pin ") + item.name + (pinned ? " from watchlist" : " to watchlist")}
      title={blocked ? PIN_FULL_TITLE : pinned ? "Unpin from watchlist (P)" : "Pin to watchlist (P)"}
      onClick={() => onTogglePin(item.id)}>
      <Pin aria-hidden="true"/></IconButton>
  </div>;
});

export function HardwarePanel() {
  const { snapshot, error, refresh, history } = useHardwareTelemetry();
  const nvidia = useNvidiaTelemetry();
  const units = useUnits();
  const [kind, setKind] = useWorkspacePreference("hardwareKind");
  const [query, setQuery] = useWorkspacePreference("hardwareQuery");
  const [selectedDevice, setSelectedDevice] = useWorkspacePreference("hardwareDevice");
  const [selectedSensor, setSelectedSensor] = useWorkspacePreference("hardwareSensor");
  const [grid, setGrid] = useWorkspacePreference("hardwareGrid");
  const [pinned, setPinned] = useWorkspacePreference("hardwarePinned");
  const [sourceOpen, setSourceOpen] = useState(false);
  const [context, setContext] = useState<{ sensor: Sensor; x: number; y: number } | null>(null);
  const detailViewport = useRef<HTMLDivElement>(null);
  const railViewport = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  useHardwareScroll("detail",detailViewport);
  useHardwareScroll("rail",railViewport);
  const [initialRailOffset]=useState(()=>getHardwareScrollOffset("rail"));
  const ohm = useMemo<Sensor[]>(() => snapshot?.status === "ready" ? snapshot.sensors.map(
    sensor => ({ ...sensor, id: hardwareProviderPrefix(snapshot.source) + sensor.id, parent: hardwareProviderPrefix(snapshot.source) + sensor.parent,
      source: snapshot.source === "LibreHardwareMonitor WMI" ? "LibreHardwareMonitor WMI" : "OpenHardwareMonitor WMI", device: sensor.parent })) : EMPTY_SENSORS, [snapshot]);
  const nvml = useMemo(() => nvidia.snapshot?.status === "ready"
    ? nvmlSensors(nvidia.snapshot.devices) : EMPTY_SENSORS, [nvidia.snapshot]);
  const committedInventory=useRef<HardwareInventory|undefined>(undefined);
  const inventory=useMemo(()=>reconcileHardwareInventory([...ohm,...nvml],committedInventory.current),[ohm,nvml]);
  useLayoutEffect(()=>{committedInventory.current=inventory;},[inventory]);
  const all=inventory.sensors;
  const totalDevices=useMemo(()=>new Set(all.map(sensor=>sensor.parent)).size,[all]);
  const filtered=useMemo(()=>filterHardwareInventory(inventory,query,s=>matchesKind(s,kind)),[inventory,query,kind]);
  const devices = useMemo<Device[]>(() => {
    const grouped = new Map<string, Sensor[]>();
    for (const sensor of filtered) {
      const list = grouped.get(sensor.parent);
      if (list) list.push(sensor);
      else grouped.set(sensor.parent, [sensor]);
    }
    return [...grouped].map(([id, sensors]) => {
      const classification = category(id);
      const featured = featureSensor(sensors);
      return { id, label: deviceLabel(id, sensors[0]), sublabel: classification.kind,
        kind: classification.kind, tone: classification.tone, sensors, featured };
    }).sort((a,b) => {
      const order = ["Processor", "Graphics", "Memory", "Storage", "Mainboard", "Hardware"];
      return order.indexOf(a.kind) - order.indexOf(b.kind) || a.label.localeCompare(b.label);
    });
  }, [filtered]);
  const device = devices.find(item => item.id === selectedDevice) ?? devices[0];
  const sensor = device?.sensors.find(item => item.id === selectedSensor) ?? device?.featured;
  const groups = useMemo(() => groupSensors(device?.sensors ?? []), [device]);
  const ordered = useMemo(() => groups.flatMap(group => group.sensors), [groups]);
  const selection=useWorkspaceSelection(ordered,sensorKey);
  const selectedSensors=selection.selected;
  const sensorDetails=()=>selectedSensors.map(s=>[s.name,formatReading(s,units),s.kind,s.source,s.id].join("\t")).join("\n");
  const copySensors=()=>void navigator.clipboard?.writeText(sensorDetails()).catch(()=>{});
  const newPinCount=selectedSensors.filter(s=>!pinned.includes(s.id)).length;
  const pinnedCount=selectedSensors.length-newPinCount;
  const pinSelected=()=>setPinned(old=>{
    const missing=selectedSensors.map(s=>s.id).filter(id=>!old.includes(id));
    return old.length+missing.length<=HARDWARE_PIN_LIMIT?[...old,...missing]:old;
  });
  const unpinSelected=()=>setPinned(old=>old.filter(id=>!selection.ids.has(id)));
  // One tape with the Performance tab: the live ring is the right edge and the
  // Flight Recorder's sparse hardware generations fill older time on demand.
  const timeline = useTimeline();
  const endAt = viewEnd(timeline);
  const livePoints = sensor ? history[sensor.id]?.points ?? EMPTY_POINTS : EMPTY_POINTS;
  const liveOldestAt = livePoints.length ? livePoints[0].at : null;
  useTimelineBounds(liveOldestAt, livePoints.length ? livePoints[livePoints.length - 1].at : null);
  // The selected sensor first, then the rest of its device (table Min/Max), capped natively at 64.
  const recordedIdsKey = sensor && device
    ? [sensor.id, ...device.sensors.map(item => item.id).filter(id => id !== sensor.id)].slice(0, 64).join("\u0000")
    : "";
  const rangeSpec: RangeSpec = useMemo(() => ({ includeSystem: false, includeLogical: false,
    includeEvidence: false, hardwareSensorIds: recordedIdsKey ? recordedIdsKey.split("\u0000") : [] }),
    [recordedIdsKey]);
  const range = useRecorderRange(rangeSpec, liveOldestAt, nativeRuntime && !!recordedIdsKey);
  const recorded = useMemo(() => recordedHardwarePoints(range.frames, rangeSpec.hardwareSensorIds),
    [range.frames, rangeSpec]);
  const mergedPointsCache = useRef(new Map<string, { recorded: typeof EMPTY_POINTS | undefined; live: typeof EMPTY_POINTS; merged: typeof EMPTY_POINTS }>());
  const pointsFor = useCallback((id: string) => {
    const live = history[id]?.points ?? EMPTY_POINTS;
    if (timeline.live && live.length && live[live.length - 1].at - timeline.spanMs >= live[0].at) return live;
    const archive = recorded[id];
    if (!archive?.length) return live;
    const cache = mergedPointsCache.current;
    const previous = cache.get(id);
    if (previous?.recorded === archive && previous.live === live) return previous.merged;
    const merged = mergeHardwarePoints(archive, live);
    if (cache.size >= 128 && !cache.has(id)) cache.delete(cache.keys().next().value!);
    cache.set(id, { recorded: archive, live, merged });
    return merged;
  }, [recorded, history, timeline.live, timeline.spanMs]);
  const graphPoints = useMemo(() => sensor ? pointsFor(sensor.id) : EMPTY_POINTS, [sensor, pointsFor]);
  const shownSensor = sensor;
  const stats = useMemo(() => hardwareStats(graphPoints, timeline.spanMs, endAt),
    [graphPoints, timeline.spanMs, endAt]);
  const viewedValue = useMemo(() => {
    if (endAt === undefined) return sensor?.value ?? null;
    let value: number | null = null;
    for (const point of graphPoints) { if (point.at > endAt) break; value = point.value; }
    return value;
  }, [graphPoints, endAt, sensor]);
  const overlays: TimeOverlays = useMemo(() => ({
    loaded: loadedSpans(range, liveOldestAt), pending: range.pending, pendingSince: range.pendingSince, loadError: range.error,
    oldestAt: telemetryTimeline.bounds().oldestAt, newestAt: livePoints.at(-1)?.at ?? null, liveOldestAt,
    // NVML VRAM/encoder/decoder and other unarchived readings: older time is not recorded.
    notRecorded: range.coverage.length > 0 && !!sensor && !(recorded[sensor.id]?.length),
  }), [range, liveOldestAt, livePoints, recorded, sensor]);
  const observed = stats.count;
  const ohmHealthy = snapshot?.status === "ready" && !error &&
    Date.now() - snapshot.capturedAt < 15000;
  const nvmlHealthy = nvidia.snapshot?.status === "ready" && !nvidia.error &&
    Date.now() - nvidia.snapshot.capturedAt < 12000;
  const sources = [ohmHealthy, nvmlHealthy].filter(Boolean).length;
  const connecting = nativeRuntime && (!snapshot || snapshot.status === "initializing") &&
    (!nvidia.snapshot || nvidia.snapshot.status === "initializing");
  const status = providerStatus({ providers: sources, connecting, native: nativeRuntime });
  const lastUpdate = Math.max(snapshot?.capturedAt ?? 0, nvidia.snapshot?.capturedAt ?? 0);
  const providerNames = [ohmHealthy && snapshot?.source, nvmlHealthy && "NVIDIA NVML"]
    .filter(Boolean) as string[];
  const pinFull = !canPin(pinned, "");
  const watch = useMemo<WatchEntry[]>(() => {
    return pinned.map(id => {
      const item = inventory.byId.get(id)?.sensor;
      return { id, sensor: item, label: item ? deviceLabel(item.parent, item) : "",
        tone: item ? category(item.parent).tone : "network" };
    });
  }, [inventory, pinned]);

  const selectDevice = useCallback((id: string) => {
    setSelectedDevice(id);
    setSelectedSensor("");
    if (detailViewport.current) detailViewport.current.scrollTop = 0;
  }, [setSelectedDevice, setSelectedSensor]);
  const selectSensor = useCallback((id: string, keepScroll = false) => {
    setSelectedSensor(id);
    if (!keepScroll && detailViewport.current) detailViewport.current.scrollTop = 0;
  }, [setSelectedSensor]);
  const onSelectRow = useCallback((id: string,event:MouseEvent) => {
    selection.select(id,event);
    if(!event.ctrlKey&&!event.metaKey&&!event.shiftKey)selectSensor(id);
  }, [selectSensor,selection.select]);
  const togglePin = useCallback((id: string) => setPinned(previous => {
    const next = togglePinned(previous, id);
    return next === previous ? previous : [...next];
  }), [setPinned]);
  const openContext = useCallback((item: Sensor, event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    // Keep the current chart/scroll position stable while the
    // desktop menu is open. Mutating the selected graph here
    // can trigger a scroll event that dismisses the portal.
    // Inspection is offered as an action only when different.
    setContext({ sensor: item, x: event.clientX, y: event.clientY });
    selection.context(item.id);
  }, [selection.context]);
  const sensorKind=sensor?.kind,sensorUnit=sensor?.unit;
  const read=useCallback((value:number|null)=>sensorKind!==undefined&&sensorUnit!==undefined?formatReading({kind:sensorKind,unit:sensorUnit,value},units):"Unavailable",[sensorKind,sensorUnit,units]);
  const toggleGrid=useCallback(()=>setGrid(previous=>!previous),[setGrid]);
  const getRailScroll = useCallback(() => railViewport.current, []);
  const estimateRail = useCallback(() => DEVICE_ROW_PITCH, []);
  const railKey = useCallback((index: number) => devices[index].id, [devices]);
  const railVirtual = useVirtualizer({
    count: devices.length, getScrollElement: getRailScroll,
    estimateSize: estimateRail, getItemKey: railKey, overscan: 5,
    initialOffset:initialRailOffset,
  });
  const filterKey = kind + ":" + query;
  const previousFilter = useRef(filterKey);
  useLayoutEffect(()=>{
    if(previousFilter.current===filterKey)return;
    previousFilter.current=filterKey;
    railVirtual.scrollToOffset(0);
  },[filterKey,railVirtual]);
  const resetFilters = () => {setQuery("");setKind("all");searchInput.current?.focus();};
  /** Watchlist click: jump to device + sensor, widening filters if they hide it. */
  const committedDevices=useRef(devices);
  useLayoutEffect(()=>{committedDevices.current=devices;},[devices]);
  const openPinned = useCallback((target: Sensor) => {
    const devices=committedDevices.current;
    const index = devices.findIndex(item => item.id === target.parent);
    const visible = index >= 0 && devices[index].sensors.some(item => item.id === target.id);
    if (!visible) { setKind("all"); setQuery(""); }
    setSelectedDevice(target.parent);
    setSelectedSensor(target.id);
    if (detailViewport.current) detailViewport.current.scrollTop = 0;
    if (visible) railVirtual.scrollToIndex(index, { align: "auto" });
  }, [railVirtual, setKind, setQuery, setSelectedDevice, setSelectedSensor]);

  const onTableKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if(event.altKey)return;
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="a"||event.key==="Escape"||event.key===" "){
      if(selection.keyboard(event))event.stopPropagation();
      return;
    }
    const row = (event.target as HTMLElement).closest<HTMLElement>("[data-sensor-id]");
    const id = row?.dataset.sensorId;
    if (!id) return;
    if (event.key === "p" || event.key === "P") {
      event.preventDefault();
      if(selectedSensors.length>1){if(!newPinCount)unpinSelected();else if(pinned.length+newPinCount<=HARDWARE_PIN_LIMIT)pinSelected();}
      else if (canPin(pinned, id)) togglePin(id);
      return;
    }
    const index = ordered.findIndex(item => item.id === id);
    const next = nextSensorIndex(event.key, index, ordered.length);
    if (next < 0) return;
    event.preventDefault();
    const target = ordered[next];
    if(event.ctrlKey&&!event.shiftKey)selection.focus(target.id);
    else selection.select(target.id,event);
    // Arrowing through rows must not snap the detail pane back to the chart.
    if(!event.shiftKey&&!event.ctrlKey&&!event.metaKey)selectSensor(target.id, true);
    for (const candidate of tableRef.current?.querySelectorAll<HTMLElement>("[data-sensor-id]") ?? []) {
      if (candidate.dataset.sensorId === target.id) {
        candidate.querySelector<HTMLElement>(".hardware-sensor")?.focus();
        break;
      }
    }
  };

  return <section className="hardware-workspace" aria-label="Hardware and sensor telemetry">
    <aside className="hardware-device-rail" aria-label="Hardware devices">
      <PaneHeader title="Devices" count={devices.length===totalDevices?totalDevices:devices.length+" / "+totalDevices} className="hardware-rail-header"/>
      <PaneHeader className="hardware-rail-controls">
        <SearchField className="hardware-search-field" label="Filter hardware sensors"
          inputRef={searchInput}
          suggestions={offer => filtered.forEach(s => {
            offer(s.name, "Sensor", s.kind);
            offer(s.parent, "Device");
            offer(s.kind, "Reading");
            offer(s.device, "Device");
          })}
          placeholder="Find a device or sensor" value={query} onChange={setQuery}/>
        <CompactSelect className={cn("hardware-category",kind!=="all"&&"is-filtered")}
          ariaLabel="Sensor category" value={kind}
          title={"Filter by category · "+(OPTIONS.find(option=>option.value===kind)?.label??kind)}
          triggerIcon={<ListFilter size={14} aria-hidden="true"/>}
          options={OPTIONS} onChange={setKind}/>
      </PaneHeader>
      <ScrollView className="hardware-device-scroll" viewportClassName="hardware-device-viewport"
        label="Scroll hardware devices" viewportTabIndex={0} viewportRef={railViewport}
        contentSizeKey={railVirtual.getTotalSize()}
        viewportOnKeyDown={event => {
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || !devices.length) return;
          event.preventDefault();
          event.stopPropagation();
          const index = devices.findIndex(item => item.id === device?.id);
          const next = event.key === "Home" ? 0 : event.key === "End" ? devices.length - 1 :
            event.key === "ArrowUp" ? Math.max(0, index - 1) : Math.min(devices.length - 1, index + 1);
          selectDevice(devices[next].id);
          railVirtual.scrollToIndex(next, { align: "auto" });
          railViewport.current?.focus({ preventScroll: true });
        }}>
        <div className="hardware-devices hardware-device-virtual"
          style={{ height: railVirtual.getTotalSize() + "px" }}>
          {railVirtual.getVirtualItems().map(row => {
            const item = devices[row.index];
            return <div key={row.key} className="hardware-device-row"
              style={{ transform: "translate3d(0," + row.start + "px,0)" }}>
              <HardwareDeviceRow item={item} points={history[item.featured.id]?.points ?? EMPTY_POINTS}
                units={units} active={item.id === device?.id} onSelect={selectDevice}/>
            </div>;
          })}
        </div>
        {!devices.length && (connecting
           ? <div aria-hidden="true"><SkeletonRows rows={7} rowHeight={DEVICE_ROW_PITCH} columns="minmax(0,1fr) 80px"
              label="Reading hardware devices" className="hardware-skeleton-rail"/></div>
           : <div className="hardware-rail-empty"><EmptyRow>{all.length?"No matching devices":"No devices reported"}</EmptyRow>
               {(query || kind!=="all") && <WbButton variant="outline" size="sm" onClick={resetFilters}><X aria-hidden="true"/>Clear filters</WbButton>}
             </div>)}
      </ScrollView>
      <PaneFooter end="Read only">
        <DotList parts={[sources + (sources === 1 ? " provider" : " providers"),
          filtered.length.toLocaleString() + " readings"]}/>
      </PaneFooter>
    </aside>
    <div className="hardware-detail">
      <PaneHeader className="hardware-detail-header">
        <span className="hardware-detail-title">Sensor telemetry</span>
        <span className="wb-count hardware-sensor-count">{filtered.length} sensors</span>
        <span className="wb-spacer"/>
         {!ohmHealthy&&nvmlHealthy&&<Chip tone="neutral" title={snapshot?.message??error??"Waiting for a hardware WMI provider"}>{snapshot?.providerState === "conflict" ? "Provider conflict" : snapshot?.providerState === "starting" || snapshot?.providerState === "launchRequested" ? "Provider starting" : snapshot?.providerState === "unresponsive" ? "Provider unresponsive" : snapshot?.providerState === "launchFailed" || snapshot?.providerState === "inspectionFailed" ? "Provider error" : snapshot?.providerState === "backoff" ? "Provider retrying" : "WMI offline"}</Chip>}
         <Chip tone={status.tone} title={[!ohmHealthy&&(snapshot?.message??error),!nvmlHealthy&&(nvidia.snapshot?.message??nvidia.error)].filter(Boolean).join(" · ")||undefined} icon={status.live ? <span className="wb-live-dot" aria-hidden="true"/> : undefined}>
          {status.label}</Chip>
        <IconButton label="Refresh sensors" title="Refresh sensors (F5 refreshes processes)"
          onClick={() => { void refresh(); void nvidia.refresh(); }}>
          <RefreshCw aria-hidden="true"/></IconButton>
      </PaneHeader>
      {!ohmHealthy && nvmlHealthy && snapshot?.message && <div role="status" className="hardware-provider-notice">
        <span>{snapshot.message}</span>
      </div>}
      <ScrollView className="hardware-detail-scroll" viewportClassName="hardware-detail-viewport"
        viewportRef={detailViewport} viewportTabIndex={0}
        label="Scroll hardware measurements">
        {device && sensor && shownSensor ? <div className="hardware-content">
          <div className="hardware-heading" title={device.id}>
            <h2>{device.label}</h2>
            <span className="hardware-heading-meta">{device.kind} · {device.sensors.length} sensors</span>
            <span className="hardware-heading-chip"><Chip title={"Provider · " + displayHardwareId(device.id)}>
              {device.sensors[0].source}</Chip></span>
          </div>
          {watch.length > 0 && <section className="hardware-watchlist" aria-label="Watchlist">
            <GroupHeader label="Watchlist" count={pinned.length + " / " + HARDWARE_PIN_LIMIT} flush/>
            <div className="hardware-tiles">
              {watch.map(entry => <HardwareWatchTile key={entry.id} entry={entry} units={units}
                points={history[entry.id]?.points ?? EMPTY_POINTS}
                active={entry.id === sensor.id} onOpen={openPinned} onUnpin={togglePin}/>)}
            </div>
          </section>}
          <div className="hardware-plot-block">
            <HardwareTrendChart sensor={shownSensor} tone={device.tone} points={graphPoints}
               grid={grid} onGrid={toggleGrid} overlays={overlays}
               formatValue={read}/>
            <StatStrip label="Observed window statistics" minWidth={88} items={[
              { label: endAt === undefined ? "Current" : "At view edge", value: read(viewedValue) },
              { label: "Min", value: read(stats.min) },
              { label: "Max", value: read(stats.max) },
              { label: "Avg", value: read(stats.avg) },
              { label: "Samples", value: observed },
            ]}/>
          </div>
          <div className="hardware-sensor-table wb-table" role="group" aria-label="Device sensors"
            ref={tableRef} onKeyDown={onTableKeyDown}>
            <div className="wb-table-head hardware-sensor-head" aria-hidden="true">
              <span>Sensor</span><span className="is-num">Value</span>
              <span className="is-num hw-col-min">Min</span><span className="is-num hw-col-max">Max</span>
              <span className="hw-col-meter">Trend</span>
            </div>
            {groups.map(group => <div key={group.id} className="hardware-sensor-group"
              role="group" aria-label={group.label}>
              <GroupHeader label={group.label} count={group.sensors.length}/>
              {group.sensors.map(item => <HardwareSensorRow key={item.id} item={item}
                series={pointsFor(item.id)} spanMs={timeline.spanMs} endAt={endAt} units={units}
                 tone={device.tone} active={selection.selected.length?selection.ids.has(item.id):item.id === sensor.id} pinned={pinned.includes(item.id)}
                pinBlocked={pinFull} onSelect={onSelectRow} onContext={openContext}
                onTogglePin={togglePin}/>)}
            </div>)}
          </div>
          <WorkspaceSelectionBar count={selectedSensors.length} label="sensors" summary={pinnedCount+" pinned · "+(HARDWARE_PIN_LIMIT-pinned.length)+" watchlist slots free"} onClear={selection.clear} onCopy={copySensors}>
            <WbButton size="sm" variant="ghost" disabled={!newPinCount||pinned.length+newPinCount>HARDWARE_PIN_LIMIT} onClick={pinSelected}><Pin size={13}/> Pin {newPinCount}</WbButton>
            <WbButton size="sm" variant="ghost" disabled={!pinnedCount} onClick={unpinSelected}><PinOff size={13}/> Unpin {pinnedCount}</WbButton>
          </WorkspaceSelectionBar>
          <div className="hardware-source">
            <GroupHeader label="Source" expanded={sourceOpen} controls="hardware-source-body"
              onToggle={() => setSourceOpen(open => !open)}/>
            {sourceOpen && <div className="wb-props" id="hardware-source-body">
              <PropertyRow label="Provider">{sensor.source}</PropertyRow>
              <PropertyRow label="Sensor identifier" copy={sensor.id}
                onCopy={value => { void navigator.clipboard?.writeText(value); }}>
                <span className="wb-mono">{sensor.id}</span></PropertyRow>
              <PropertyRow label="Hardware parent" copy={sensor.parent}
                onCopy={value => { void navigator.clipboard?.writeText(value); }}>
                <span className="wb-mono">{sensor.parent}</span></PropertyRow>
              <PropertyRow label="Last observation">{graphPoints.at(-1)?.at
                ? new Date(graphPoints.at(-1)!.at).toLocaleTimeString() : "Unavailable"}</PropertyRow>
            </div>}
          </div>
        </div> : connecting && !all.length ? <div className="hardware-content hardware-loading" aria-busy="true">
          <SurfaceLoading title="Connecting to hardware sensors">
            Waiting for a hardware WMI provider and NVIDIA NVML to publish their first readings. WMI can take several seconds.
          </SurfaceLoading>
          <div aria-hidden="true" className="hardware-sensor-table wb-table">
            <SkeletonRows rows={8} columns="minmax(0,1fr) 96px 76px 76px 72px" label="Reading hardware sensors"/>
          </div>
        </div> : <EmptyState icon={<WifiOff aria-hidden="true"/>}
          title={!all.length && !query && kind === "all"
            ? "No sensor providers connected" : "No matching sensor readings"}>
          {snapshot?.message || error || nvidia.snapshot?.message || nvidia.error ||
            "OHM / LibreHardwareMonitor WMI and NVIDIA NVML are optional native sensor providers. Process and performance monitoring remain available independently."}
        </EmptyState>}
      </ScrollView>
      <PaneFooter end={<DotList parts={[providerNames.join(", ") || "No providers",
        lastUpdate ? new Date(lastUpdate).toLocaleTimeString() : connecting ? "Querying sensor providers" : "No snapshot yet"]}/>}>
        <span>Read-only · no hardware controls</span>
      </PaneFooter>
    </div>
    {context && (() => {
      // Pin the exact reading that opened the menu. A native acquisition
      // must not silently make a context menu disappear while it is open.
      const selected = context.sensor;
      const copy = (value: string) => { void navigator.clipboard?.writeText(value); };
      const isPinned = pinned.includes(selected.id);
      // Right-click already activates the sensor; no redundant Inspect action.
      // Expose the primary reading immediately and hide forensic metadata
      // behind a single predictable Copy details flyout.
       const entries: MenuEntry[] = selectedSensors.length>1?[
         {id:"copy-selected",label:"Copy readings and properties",icon:Copy,onSelect:copySensors},
         {id:"copy-ids",label:"Copy sensor identifiers",icon:Copy,onSelect:()=>copy(selectedSensors.map(s=>s.id).join("\n"))},
         {type:"separator",id:"bulk-watchlist"},
         {id:"pin-selected",label:"Pin "+newPinCount+" sensors",icon:Pin,disabled:!newPinCount||pinned.length+newPinCount>HARDWARE_PIN_LIMIT,onSelect:pinSelected},
         {id:"unpin-selected",label:"Unpin "+pinnedCount+" sensors",icon:PinOff,disabled:!pinnedCount,onSelect:unpinSelected},
         {id:"clear-selection",label:"Clear selection",icon:X,onSelect:selection.clear},
       ]:[
        ...(selected.id !== sensor?.id ? [{
          id: "inspect", label: "Inspect sensor", icon: Gauge,
          onSelect: () => selectSensor(selected.id),
        }] as MenuEntry[] : []),
        { id: "reading", label: "Copy reading", icon: Copy,
          disabled: selected.value === null, onSelect: () => copy(formatReading(selected, units)) },
        { id: "properties", label: "Copy details", icon: Copy, submenu: [
          { id: "native", label: "Raw numeric value", disabled: selected.value === null,
            onSelect: () => copy(String(selected.value)) },
          { id: "name", label: "Sensor name", onSelect: () => copy(selected.name) },
          { id: "identifier", label: "Sensor identifier", onSelect: () => copy(selected.id) },
          { id: "parent", label: "Hardware parent", onSelect: () => copy(selected.parent) },
          { id: "kind", label: "Sensor type", onSelect: () => copy(selected.kind) },
          { id: "source", label: "Sensor provider", onSelect: () => copy(selected.source) },
        ] },
        { type: "separator", id: "watchlist" },
        { id: "pin", label: isPinned ? "Unpin from watchlist" : "Pin to watchlist",
          icon: isPinned ? PinOff : Pin, shortcut: "P",
          disabled: !isPinned && pinFull, description: !isPinned && pinFull ? PIN_FULL_TITLE : undefined,
          onSelect: () => togglePin(selected.id) },
      ];
       return <ContextMenu label={selectedSensors.length>1?selectedSensors.length+" sensors selected":"Sensor " + selected.name} position={context}
        onClose={() => setContext(null)} entries={entries}
        heading={<div className="task-menu-process-heading"><Thermometer size={18}/>
          <span className="task-menu-process-text"><strong>{selected.name}</strong>
            <small>{selected.kind} · {formatReading(selected, units)}</small></span>
        </div>}/>;
    })()}
  </section>;
}
