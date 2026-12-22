import { useCallback, useSyncExternalStore, type SetStateAction } from "react";
import { SERVICE_COLUMN_DEFS, DEFAULT_SERVICE_COLUMNS, DEFAULT_SERVICE_COLUMN_ORDER, normalizeServiceColumnOrder, serviceColumns, serviceWidths, type ServiceColumn } from "./services-columns.ts";
import { PROCESS_COLUMN_DEFINITIONS, PROCESS_COLUMN_PRESETS, DEFAULT_PROCESS_COLUMN_ORDER, readProcessColumns, normalizeProcessColumns, normalizeProcessColumnOrder } from "./process-columns.ts";
import { isSingleColumnVisibilityChange, reorderVisibleColumnSlots } from "./table-columns.ts";
import { clampInspectorWidth } from "./layout-preferences.ts";
import type { SortKey } from "./processes.ts";
import type { ReorderMode } from "./process-view.ts";
import {legacyProcessDensity,PROCESS_DENSITIES,type ProcessDensity} from "./process-density.ts";
import { WORKSPACE_STORAGE_KEY, consumeProcessesRecovery } from "./recovery-report.ts";

export type GpuGraphMetric = "utilization" | "memoryController" | "encoder" | "decoder";
/** Durable user choices, never live telemetry, process identities, or pending actions. */
export type WorkspacePreferences = {
  view: "dash" | "processes" | "performance" | "recorder" | "ports" | "hardware" | "devices" | "startup" | "services" | "settings";
  /** Built-in or user-defined theme ID; legacy "light"/"dark" remain valid. */
  theme: string;
  /** Backward-compatible alias for the previous 30/36px boolean. */
  dense: boolean;
  processDensity: ProcessDensity;
  visibleColumns: SortKey[];
  /** Explicit network consent; independent of mere column visibility. */
  vtAutoLookup: boolean;
  vtAcceptedTerms: boolean;
  processColumnOrder: SortKey[];
  intervalMs: 1000 | 2000 | 5000;
  minimizedEfficiency: boolean;
  alwaysOnTop: boolean;
  processQuery: string;
  sortKey: SortKey;
  descending: boolean;
  treeMode: boolean;
  reorderMode: ReorderMode;
  drawerOpen: boolean;
  inspectorOpen: boolean;
  inspectorWidth: number;
  inspectorTab: "overview" | "threads" | "modules" | "ports" | "image" | "reputation";
  /** Collapsed inspector Overview section ids. Advanced groups start collapsed. */
  inspectorCollapsed: string[];
  performanceResource: string;
  performanceMode: "overall" | "logical";
  /** Independent presentation choice; CPU Time/Utility remains a separate source. */
  performanceVisualization: "total" | "composition" | "relative";
  /** Name matching and in-roster parent links do not certify Windows App identity. */
  performanceCompositionGroup: "process" | "name" | "tree";
  /** Ranking is per metric; CPU cumulative is measured time, memory growth is an endpoint delta. */
  performanceCompositionRankCpu: "average" | "peak" | "current" | "cumulative";
  performanceCompositionRankMemory: "average" | "peak" | "current" | "growth";
  /** Persist the requested CPU graph source; a missing PDH channel displays Time until measured. */
  performanceCpuMetric: "time" | "utility";
  /** Selected logical CPU drill-down, independent of graph layout. */
  performanceCpuFocus: number | null;
  /** Opt-in renderer subscription to optional OHM CPU hardware sensors. */
  performanceCpuSensors: boolean;
  performanceSpan: 60 | 90;
  performanceGrid: boolean;
  /** Dash trend window in seconds; scopes every Dash chart and sparkline. */
  dashWindow: 60 | 300 | 900;
  /** Dash top-consumer lists aggregate processes by image name. */
  dashGroupApps: boolean;
  gpuGraphs: [GpuGraphMetric, GpuGraphMetric, GpuGraphMetric, GpuGraphMetric];
  gpuWddmGraphs: [string, string, string, string];
  gpuWddmLayout: "overall" | "four" | "all";
  diskLayout: "overall" | "volumes";
  diskVolumeMetric: "active" | "transfer";
  gpuNvmlLayout: "overall" | "engines";
  portsFilter: "all" | "html" | "http" | "other";
  portsQuery: string;
  hardwareKind: "all" | "Temperature" | "Fan" | "Load" | "Power" | "Clock" | "Data" | "Voltage" | "Control";
  hardwareQuery: string;
  hardwareDevice: string;
  hardwareSensor: string;
  hardwareSpan: 60 | 180;
  hardwareGrid: boolean;
  /** Pinned sensor ids shown in the Hardware watchlist (bounded, display-only). */
  hardwarePinned: string[];
  devicesTab: "storage" | "network" | "gpu" | "wifi" | "bluetooth" | "manager";
  devicesQuery: string;
  physicalDiskSort: "index" | "read" | "write" | "active";
  startupQuery: string;
  startupScope: "all" | "registry" | "folder" | "scheduled" | "packaged" | "other";
  startupOrder: "name" | "status" | "source" | "command" | "account";
  startupState: "all" | "enabled" | "disabled" | "unknown";
  startupReverse: boolean;
  startupTreeMode: boolean;
  servicesQuery: string;
  servicesFilter: "all" | "running" | "stopped" | "automatic" | "disabled";
  servicesReverse: boolean;
  servicesSort: ServiceColumn;
  servicesColumns: ServiceColumn[];
  serviceColumnOrder: ServiceColumn[];
  servicesWidths: Partial<Record<ServiceColumn,number>>;
  drawerKind: "all" | "opened" | "closed" | "html" | "error";
};
export { WORKSPACE_STORAGE_KEY };
export const DEFAULT_WORKSPACE: WorkspacePreferences = {
  view: "processes", theme: "dark", dense: true, processDensity: "medium",
  visibleColumns: [...PROCESS_COLUMN_PRESETS.essential],
  vtAutoLookup: false, vtAcceptedTerms: false,
  processColumnOrder: [...DEFAULT_PROCESS_COLUMN_ORDER],
  intervalMs: 1000, processQuery: "", sortKey: "cpu", descending: true,
  minimizedEfficiency: false, alwaysOnTop:false,
  treeMode: true, reorderMode: "stable", drawerOpen: false, inspectorOpen: true,
  inspectorWidth: 266, inspectorTab: "overview",
  inspectorCollapsed: ["security","scheduling","diagnostics"],
  performanceResource: "cpu", performanceMode: "overall", performanceVisualization: "total",
  performanceCompositionGroup: "process",
  performanceCompositionRankCpu: "average", performanceCompositionRankMemory: "average",
  performanceCpuMetric: "time", performanceCpuFocus: null,
  performanceCpuSensors: false,
  performanceSpan: 60, performanceGrid: true, dashWindow: 300, dashGroupApps: false,
  gpuGraphs: ["utilization", "memoryController", "encoder", "decoder"],
  gpuWddmGraphs: ["3D", "Copy", "VideoEncode", "VideoDecode"],
  gpuWddmLayout: "overall",
  diskLayout: "overall", diskVolumeMetric: "active", gpuNvmlLayout: "overall",
  portsFilter: "all", portsQuery: "", hardwareKind: "all", hardwareQuery: "",
  hardwareDevice: "", hardwareSensor: "", hardwareSpan: 60, hardwareGrid: true, hardwarePinned: [],
  devicesTab: "storage", devicesQuery: "", physicalDiskSort: "index",
  startupQuery: "", startupScope: "all", startupOrder: "name", startupState: "all", startupReverse: false, startupTreeMode: true, servicesQuery: "",
  servicesFilter: "all", servicesReverse: false,
  servicesSort: "name", servicesColumns: [...DEFAULT_SERVICE_COLUMNS],
  serviceColumnOrder: [...DEFAULT_SERVICE_COLUMN_ORDER], servicesWidths: {},
  drawerKind: "all",
};
type Reader = Pick<Storage, "getItem">;
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const oneOf = <T extends string>(v: unknown, choices: readonly T[], defaultValue: T): T =>
  typeof v === "string" && choices.includes(v as T) ? v as T : defaultValue;
const boolean = (v: unknown, defaultValue: boolean): boolean => typeof v === "boolean" ? v : defaultValue;
const validGpuEngine = (value: unknown, fallback: string): string =>
  typeof value === "string" && /^(?:3D|[A-Za-z][A-Za-z0-9 _-]{0,48})$/.test(value)
    ? value : fallback;
const string = (v: unknown, limit = 512): string =>
  typeof v === "string" ? v.slice(0, limit) : "";
/** Bounded, de-duplicated list of short identifiers (never live telemetry). */
const idList = (v: unknown, pattern: RegExp, max: number, fallback: readonly string[]): string[] => {
  if (!Array.isArray(v)) return [...fallback];
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== "string" || !pattern.test(item) || out.includes(item)) continue;
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
};
const boolLegacy = (v: string | null, fallback: boolean) => v === "true" ? true : v === "false" ? false : fallback;
const valueLegacy = (s: Reader | undefined, key: string): string | null => {
  try { return s?.getItem(key) ?? null; } catch { return null; }
};
const KEYS: readonly (keyof WorkspacePreferences)[] = Object.keys(DEFAULT_WORKSPACE) as (keyof WorkspacePreferences)[];
const SORT_KEYS: readonly SortKey[] = PROCESS_COLUMN_DEFINITIONS.map(column => column.key);
const VIEW_KEYS = ["dash", "processes", "performance", "recorder", "ports", "hardware", "devices", "startup", "services", "settings"] as const;

/** Accept only a small, known schema; a corrupt field cannot poison the other preferences. */
export function sanitizeWorkspace(input: unknown): WorkspacePreferences {
  const v = isRecord(input) ? input : {};
  const d = DEFAULT_WORKSPACE;
  const processSelection = Array.isArray(v.visibleColumns)
    ? normalizeProcessColumns(v.visibleColumns) : [...d.visibleColumns];
  const processColumnOrder = normalizeProcessColumnOrder(v.processColumnOrder, processSelection);
  const processVisible = processColumnOrder.filter(key => processSelection.includes(key));
  const serviceSelection = serviceColumns(v.servicesColumns);
  const serviceColumnOrder = normalizeServiceColumnOrder(v.serviceColumnOrder, serviceSelection);
  const serviceVisible = serviceColumnOrder.filter(key => serviceSelection.includes(key));
  const processDensity=oneOf(v.processDensity,PROCESS_DENSITIES,
    legacyProcessDensity(boolean(v.dense,d.dense)));
  return {
    view: oneOf(v.view, VIEW_KEYS, d.view),
    theme: typeof v.theme === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(v.theme)
      ? v.theme : d.theme,
    dense: processDensity !== "wide", processDensity,
    visibleColumns: processVisible,
    vtAutoLookup: boolean(v.vtAutoLookup, d.vtAutoLookup) &&
      boolean(v.vtAcceptedTerms, d.vtAcceptedTerms),
    vtAcceptedTerms: boolean(v.vtAcceptedTerms, d.vtAcceptedTerms),
    processColumnOrder,
    intervalMs: v.intervalMs === 2000 || v.intervalMs === 5000 ? v.intervalMs : 1000,
    minimizedEfficiency: boolean(v.minimizedEfficiency, d.minimizedEfficiency),
    alwaysOnTop: boolean(v.alwaysOnTop,d.alwaysOnTop),
    processQuery: string(v.processQuery, 1024),
    sortKey: oneOf(v.sortKey, SORT_KEYS, d.sortKey),
    descending: boolean(v.descending, d.descending),
    treeMode: boolean(v.treeMode, d.treeMode),
    reorderMode: oneOf(v.reorderMode, ["stable","interval","live"], d.reorderMode),
    drawerOpen: boolean(v.drawerOpen, d.drawerOpen),
    inspectorOpen: boolean(v.inspectorOpen, d.inspectorOpen),
    inspectorWidth: typeof v.inspectorWidth === "number" && Number.isFinite(v.inspectorWidth)
      && v.inspectorWidth >= 218 && v.inspectorWidth <= 460
      ? clampInspectorWidth(v.inspectorWidth) : d.inspectorWidth,
    inspectorTab: oneOf(v.inspectorTab, ["overview","threads","modules","ports","image","reputation"], d.inspectorTab),
    inspectorCollapsed: idList(v.inspectorCollapsed, /^[a-z][a-z0-9-]{0,31}$/, 24, d.inspectorCollapsed),
    performanceResource: typeof v.performanceResource === "string" &&
      v.performanceResource.length <= 205 &&
      [...v.performanceResource].every(character => character.charCodeAt(0) >= 32) &&
      /^(?:cpu|memory|(?:disk|gpu|net):.+)$/.test(v.performanceResource)
      ? v.performanceResource : d.performanceResource,
    performanceMode: oneOf(v.performanceMode, ["overall","logical"], d.performanceMode),
    performanceVisualization: oneOf(v.performanceVisualization, ["total","composition","relative"], d.performanceVisualization),
    performanceCompositionGroup: oneOf(v.performanceCompositionGroup, ["process","name","tree"], d.performanceCompositionGroup),
    performanceCompositionRankCpu: oneOf(v.performanceCompositionRankCpu, ["average","peak","current","cumulative"], d.performanceCompositionRankCpu),
    performanceCompositionRankMemory: oneOf(v.performanceCompositionRankMemory, ["average","peak","current","growth"], d.performanceCompositionRankMemory),
    performanceCpuMetric: oneOf(v.performanceCpuMetric, ["time","utility"], d.performanceCpuMetric),
    performanceCpuFocus: typeof v.performanceCpuFocus==="number"
      && Number.isInteger(v.performanceCpuFocus)
      && v.performanceCpuFocus>=0 && v.performanceCpuFocus<=4095
      ?v.performanceCpuFocus:null,
    performanceCpuSensors: boolean(v.performanceCpuSensors,d.performanceCpuSensors),
    performanceSpan: v.performanceSpan === 90 ? 90 : 60,
    performanceGrid: boolean(v.performanceGrid, d.performanceGrid),
    dashWindow: v.dashWindow === 60 || v.dashWindow === 900 ? v.dashWindow : 300,
    dashGroupApps: boolean(v.dashGroupApps, d.dashGroupApps),
    gpuGraphs: Array.isArray(v.gpuGraphs) && v.gpuGraphs.length === 4
      ? v.gpuGraphs.map((value, index) => oneOf(value,
        ["utilization", "memoryController", "encoder", "decoder"] as const, d.gpuGraphs[index])) as WorkspacePreferences["gpuGraphs"]
      : [...d.gpuGraphs],
    gpuWddmGraphs: Array.isArray(v.gpuWddmGraphs) && v.gpuWddmGraphs.length === 4
      ? [validGpuEngine(v.gpuWddmGraphs[0], d.gpuWddmGraphs[0]),
        validGpuEngine(v.gpuWddmGraphs[1], d.gpuWddmGraphs[1]),
        validGpuEngine(v.gpuWddmGraphs[2], d.gpuWddmGraphs[2]),
        validGpuEngine(v.gpuWddmGraphs[3], d.gpuWddmGraphs[3])]
      : [...d.gpuWddmGraphs],
    gpuWddmLayout: oneOf(v.gpuWddmLayout, ["overall", "four", "all"], d.gpuWddmLayout),
    diskLayout: oneOf(v.diskLayout, ["overall","volumes"], d.diskLayout),
    diskVolumeMetric: oneOf(v.diskVolumeMetric, ["active","transfer"], d.diskVolumeMetric),
    gpuNvmlLayout: oneOf(v.gpuNvmlLayout, ["overall","engines"], d.gpuNvmlLayout),
    portsFilter: oneOf(v.portsFilter, ["all","html","http","other"], d.portsFilter),
    portsQuery: string(v.portsQuery),
    hardwareKind: oneOf(v.hardwareKind, ["all","Temperature","Fan","Load","Power","Clock","Data","Voltage","Control"], d.hardwareKind),
    hardwareQuery: string(v.hardwareQuery),
    hardwareDevice: string(v.hardwareDevice, 320),
    hardwareSensor: string(v.hardwareSensor, 512),
    hardwareSpan: v.hardwareSpan === 180 ? 180 : 60,
    hardwareGrid: boolean(v.hardwareGrid, d.hardwareGrid),
    hardwarePinned: idList(v.hardwarePinned, /^[^\u0000-\u001f]{1,512}$/, 12, d.hardwarePinned),
    devicesTab: oneOf(v.devicesTab, ["storage","network","gpu","wifi","bluetooth","manager"], d.devicesTab),
    devicesQuery: string(v.devicesQuery),
    physicalDiskSort: oneOf(v.physicalDiskSort, ["index","read","write","active"], d.physicalDiskSort),
    startupQuery: string(v.startupQuery),
    startupScope: oneOf(v.startupScope, ["all","registry","folder","scheduled","packaged","other"], d.startupScope),
    startupOrder: oneOf(v.startupOrder, ["name","status","source","command","account"], d.startupOrder),
    startupState: oneOf(v.startupState, ["all","enabled","disabled","unknown"], d.startupState),
    startupReverse: boolean(v.startupReverse, d.startupReverse),
    startupTreeMode: boolean(v.startupTreeMode, d.startupTreeMode),
    servicesQuery: string(v.servicesQuery),
    servicesFilter: oneOf(v.servicesFilter, ["all","running","stopped","automatic","disabled"], d.servicesFilter),
    servicesReverse: boolean(v.servicesReverse, d.servicesReverse),
    servicesSort: oneOf(v.servicesSort,SERVICE_COLUMN_DEFS.map(x=>x.key),d.servicesSort),
    servicesColumns: serviceVisible,
    serviceColumnOrder,
    servicesWidths: serviceWidths(v.servicesWidths),
    drawerKind: oneOf(v.drawerKind, ["all","opened","closed","html","error"], d.drawerKind),
  };
}
/** Existing individual keys migrate without losing established preferences. */
export function restoreWorkspace(storage?: Reader): WorkspacePreferences {
  const get = (key: string) => valueLegacy(storage, key);
  const legacy: Partial<WorkspacePreferences> = {
    theme: oneOf<"light" | "dark">(get("task.theme"), ["light","dark"], "dark"),
    dense: boolLegacy(get("task.dense"), true),
    visibleColumns: readProcessColumns(get("task.visibleColumns"), get("task.power") === "true"),
    intervalMs: get("task.interval") === "2000" ? 2000 : get("task.interval") === "5000" ? 5000 : 1000,
    treeMode: boolLegacy(get("task.tree"), true),
    reorderMode: oneOf<ReorderMode>(get("task.reorder"), ["stable","interval","live"], "stable"),
    drawerOpen: boolLegacy(get("task.drawer"), false),
    inspectorOpen: boolLegacy(get("task.inspector"), true),
    inspectorWidth: (() => { const x = get("task.inspectorWidth"); return x ? clampInspectorWidth(Number(x)) : 266; })(),
    performanceResource: get("task.perf.resource") ?? "cpu",
    performanceMode: get("task.perf.cpu.layout") === "logical" ? "logical" : "overall",
    performanceSpan: get("task.perf.span") === "90" ? 90 : 60,
  };
  const raw = get(WORKSPACE_STORAGE_KEY);
  if (!raw || raw.length > 16384) return sanitizeWorkspace(legacy);
  try {
    const envelope: unknown = JSON.parse(raw);
    if (!isRecord(envelope) || envelope.version !== 1 || !isRecord(envelope.preferences)) return sanitizeWorkspace(legacy);
    const known: Record<string, unknown> = { ...legacy };
    for (const key of KEYS) {
      if (Object.hasOwn(envelope.preferences, key)) known[key] = envelope.preferences[key];
    }
    return sanitizeWorkspace(known);
  } catch { return sanitizeWorkspace(legacy); }
}

let cached: WorkspacePreferences | undefined;
const listeners = new Set<() => void>();
let pending: ReturnType<typeof setTimeout> | null = null;
let installed = false;
const browserStorage = (): Storage | undefined => {
  try { return typeof localStorage !== "undefined" ? localStorage : undefined; }
  catch { return undefined; }
};
export function getWorkspace(): WorkspacePreferences {
  if (!cached) {
    cached = restoreWorkspace(browserStorage());
    if (typeof window !== "undefined") {
      try {
        if (consumeProcessesRecovery(window.sessionStorage)) {
          cached = { ...cached, view: "processes" };
          flushWorkspace();
        }
      } catch { /* Restricted session storage must not prevent ordinary startup. */ }
    }
    if (!installed && typeof window !== "undefined") {
      installed = true;
      window.addEventListener("pagehide", flushWorkspace);
      window.addEventListener("beforeunload", flushWorkspace);
      window.addEventListener("storage", event => {
        if (event.key !== WORKSPACE_STORAGE_KEY || !event.newValue || pending) return;
        cached = restoreWorkspace(browserStorage());
        for (const notify of listeners) notify();
      });
    }
  }
  return cached;
}
const notify = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function flushWorkspace(): void {
  if (pending !== null) { clearTimeout(pending); pending = null; }
  if (!cached) return;
  try {
    browserStorage()?.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify({ version: 1, preferences: cached }));
  } catch { /* private/restricted contexts retain the in-memory settings */ }
}
export function changeWorkspace<K extends keyof WorkspacePreferences>(key: K, nextValue: WorkspacePreferences[K]): void {
  const previous = getWorkspace();
  const input: Record<string, unknown> = { ...previous, [key]: nextValue };
  if (key === "dense") input.processDensity = legacyProcessDensity(nextValue as boolean);
  if (key === "visibleColumns") {
    const next = normalizeProcessColumns(nextValue);
    if (next.length === previous.visibleColumns.length &&
        next.every(column => previous.visibleColumns.includes(column))) {
      input.processColumnOrder = reorderVisibleColumnSlots(
        previous.processColumnOrder, previous.visibleColumns, next,
      );
    } else if (!isSingleColumnVisibilityChange(previous.visibleColumns, next)) {
      input.processColumnOrder = normalizeProcessColumnOrder(null, next);
    }
  } else if (key === "servicesColumns") {
    const next = serviceColumns(nextValue);
    if (next.length === previous.servicesColumns.length &&
        next.every(column => previous.servicesColumns.includes(column))) {
      input.serviceColumnOrder = reorderVisibleColumnSlots(
        previous.serviceColumnOrder, previous.servicesColumns, next,
      );
    } else if (!isSingleColumnVisibilityChange(previous.servicesColumns, next)) {
      input.serviceColumnOrder = normalizeServiceColumnOrder(null, next);
    }
  }
  const validated = sanitizeWorkspace(input);
  if (JSON.stringify(validated[key]) === JSON.stringify(previous[key])) return;
  // Keep unchanged arrays referentially stable. Only subscribers observing
  // the changed preference should render on each search keystroke.
  if ((key !== "visibleColumns" && key !== "processColumnOrder") ||
      JSON.stringify(validated.visibleColumns) === JSON.stringify(previous.visibleColumns)) {
    validated.visibleColumns = previous.visibleColumns;
  }
  if ((key !== "servicesColumns" && key !== "serviceColumnOrder") ||
      JSON.stringify(validated.servicesColumns) === JSON.stringify(previous.servicesColumns)) {
    validated.servicesColumns = previous.servicesColumns;
  }
  if (input.processColumnOrder === previous.processColumnOrder ||
      JSON.stringify(validated.processColumnOrder) === JSON.stringify(previous.processColumnOrder)) {
    validated.processColumnOrder = previous.processColumnOrder;
  }
  if (input.serviceColumnOrder === previous.serviceColumnOrder ||
       JSON.stringify(validated.serviceColumnOrder) === JSON.stringify(previous.serviceColumnOrder)) {
    validated.serviceColumnOrder = previous.serviceColumnOrder;
  }
  cached = validated;
  notify();
  if (pending !== null) clearTimeout(pending);
  // A discrete choice is durable before the next click/close, even on a crash.
  // Free-text edits are coalesced to avoid synchronous storage I/O per keystroke.
  if (key === "processQuery" || key === "portsQuery" || key === "hardwareQuery" ||
      key === "devicesQuery" || key === "startupQuery" || key === "servicesQuery") {
    pending = setTimeout(flushWorkspace, 180);
  } else {
    pending = null;
    flushWorkspace();
  }
}
export function useWorkspacePreference<K extends keyof WorkspacePreferences>(key: K):
  readonly [WorkspacePreferences[K], (next: SetStateAction<WorkspacePreferences[K]>) => void] {
  const getSnapshot = useCallback(() => getWorkspace()[key], [key]);
  const getServerSnapshot = useCallback(() => DEFAULT_WORKSPACE[key], [key]);
  const value = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const set = useCallback((next: SetStateAction<WorkspacePreferences[K]>) => {
    const current = getWorkspace()[key];
    changeWorkspace(key, typeof next === "function"
      ? (next as (current: WorkspacePreferences[K]) => WorkspacePreferences[K])(current) : next);
  }, [key]);
  return [value, set] as const;
}
