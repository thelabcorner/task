/**
 * Dash history: a bounded 15-minute record of the machine-level signals the
 * Dash plots, plus the activity log. It lives in the main bundle and is fed
 * from App on every system sample and from the existing telemetry stores, so
 * the Dash shows a trend and recent activity the moment it opens.
 *
 * Native graphs consume the compact Rust source-history replay, while the
 * live snapshots still drive activity and alerts. Legacy preview is isolated.
 * Neither path starts another native sampler.
 */
import { useSyncExternalStore } from "react";
import {createStoreSelection} from "./store-selection";
import { invoke } from "@tauri-apps/api/core";
import { isTaskSuspended, subscribeTaskActivity } from "./window-activity";
import { emptyDashNative, reconcileDashNative, type DashNativeBatch } from "./dash-native-history";
import {
  appendSample, DASH_RETENTION_MS, DASH_SERIES_CAP, diffProcesses, evaluateAlert, EMPTY_SERIES,
  indexProcesses, primaryAdapter, adapterRate, busiestDisk, diskThroughput, thermalReadings,
  type ActivityDraft, type ActivityEvent, type AlertRule, type AlertStates, type DashSeries,
  type ProcessIndex, type ThermalSlot,
} from "./dash-model";
import { processKey, systemCpuValue, type Snapshot } from "./processes";
import type { MonitorHistory } from "../hooks/use-monitor";
import { getPerformanceTelemetry, subscribePerformanceTelemetry } from "./performance-telemetry-store";
import { getHardwareTelemetry, subscribeHardwareTelemetry } from "./hardware-telemetry-store";
import { getNvidiaTelemetry, subscribeNvidiaTelemetry } from "./nvidia-telemetry-store";
import { resolveGpuAdapters } from "./gpu-adapter-resolver";
import { gpuRailReading } from "./performance-gpu-rail";
import { formatTemperature, getUnitPreferences } from "./unit-preferences";

export type DashLogical = { readonly at: readonly number[]; readonly frames: readonly (readonly number[])[] };
export type ThermalLabel = { label: string; source: string };
export type DashHistory = {
  version: number;
  historySource: "waiting" | "native" | "legacy";
  historyError: string | null;
  reducedCadence: boolean;
  /** First sample observed this session (or hydrated from the monitor). */
  since: number | null;
  cpu: DashSeries;
  memory: DashSeries;
  memoryPercent: DashSeries;
  commitPercent: DashSeries;
  logical: DashLogical;
  /** Busiest physical disk active time, %. */
  disk: DashSeries;
  /** Read + write across physical disks, B/s. */
  diskThroughput: DashSeries;
  /** Primary adapter receive + transmit, B/s. */
  network: DashSeries;
  /** Busiest GPU (WDDM busiest engine, NVML fallback), %. */
  gpu: DashSeries;
  temps: Readonly<Record<ThermalSlot, DashSeries>>;
  thermalLabels: Readonly<Partial<Record<ThermalSlot, ThermalLabel>>>;
  /** Newest first, bounded. */
  activity: readonly ActivityEvent[];
  alerts: AlertStates;
};

const ACTIVITY_CAP = 200;
const EMPTY_LOGICAL: DashLogical = { at: [], frames: [] };
const INITIAL: DashHistory = {
  version: 0, since: null, historySource: "waiting", historyError: null, reducedCadence: false,
  cpu: EMPTY_SERIES, memory: EMPTY_SERIES, memoryPercent: EMPTY_SERIES, commitPercent: EMPTY_SERIES,
  logical: EMPTY_LOGICAL, disk: EMPTY_SERIES, diskThroughput: EMPTY_SERIES, network: EMPTY_SERIES, gpu: EMPTY_SERIES,
  temps: { cpu: EMPTY_SERIES, gpu: EMPTY_SERIES, drive: EMPTY_SERIES, board: EMPTY_SERIES },
  thermalLabels: {}, activity: [], alerts: {},
};

let state: DashHistory = INITIAL;
const listeners = new Set<() => void>();
let nextEventId = 1;
let processIndex: ProcessIndex | null = null;
let lastSystemAt = 0;
let lastMonitorHistory: MonitorHistory | undefined;
let nativeHistory = emptyDashNative();
let nativeReady = false, nativeUnsupported = false, replayBusy = false, replayEpoch = 0;
const cursors = { disk: 0, device: 0, gpu: "", ohm: 0, nvml: 0 };

export function getDashHistory(): DashHistory { return state; }
export function subscribeDashHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function useDashHistory(): DashHistory {
  return useSyncExternalStore(subscribeDashHistory, getDashHistory, getDashHistory);
}
const getDashView=createStoreSelection(getDashHistory,["historySource","historyError","cpu","memory","memoryPercent","logical","disk","network","gpu","temps","thermalLabels","alerts"] as const);
const getDashActivity=createStoreSelection(getDashHistory,["since","activity"] as const);
export function useDashView(){return useSyncExternalStore(subscribeDashHistory,getDashView,getDashView);}
export function useDashActivity(){return useSyncExternalStore(subscribeDashHistory,getDashActivity,getDashActivity);}

function commit(next: Omit<DashHistory, "version">, drafts: readonly ActivityDraft[] = []): void {
  // Native graph replay and alert/activity taps are separate publishers. Do
  // not invalidate the dashboard when a live tap changes no visible field.
  if (!drafts.length && (Object.keys(next) as (keyof typeof next)[]).every(key=>key as string==="version" || Object.is(next[key],state[key]))) return;
  const activity = drafts.length
    ? [...drafts.map(draft => ({ ...draft, id: nextEventId++ })).reverse(), ...next.activity].slice(0, ACTIVITY_CAP)
    : next.activity;
  state = { ...next, activity, version: state.version + 1 };
  for (const listener of listeners) listener();
}

function appendLogical(logical: DashLogical, at: number, frame: readonly number[] | undefined): DashLogical {
  if (!frame?.length) return logical;
  const count = logical.at.length;
  if (count && at <= logical.at[count - 1]) return logical;
  let start = 0;
  const cutoff = at - DASH_RETENTION_MS;
  while (start < count && logical.at[start] < cutoff) start++;
  start = Math.max(start, count + 1 - DASH_SERIES_CAP);
  return { at: [...logical.at.slice(start), at], frames: [...logical.frames.slice(start), Array.from(frame)] };
}

/* ---------------- Native history replay ---------------- */

/** Called only by the visible Dash. Retained source generations are read
 * through one IPC regardless of how many samples accumulated while hidden.
 * The cursor advances only after a successful immutable reconciliation. */
export async function refreshDashNativeHistory(): Promise<void> {
  if (replayBusy || nativeUnsupported || isTaskSuspended()) return;
  replayBusy = true;
  const epoch = replayEpoch;
  try {
    const batch = await invoke<DashNativeBatch>("get_dash_history_since", { cursor: nativeHistory.cursor });
    if (epoch !== replayEpoch || isTaskSuspended()) return;
    const next = reconcileDashNative(nativeHistory, batch);
    if (next !== nativeHistory || !nativeReady || state.historyError) {
      nativeHistory = next;
      nativeReady = true;
      commit({ ...state, ...next.projection,
        since: state.since ?? next.projection.cpu.at[0] ?? null,
        historySource: "native", historyError: null });
    }
  } catch (error) {
    if (epoch !== replayEpoch || isTaskSuspended()) return;
    const message = String(error);
    if (/(?:unknown|unrecognized|not found|not registered).*command|command.*(?:unknown|unrecognized|not found|not registered)|unknown ipc command/i.test(message)) {
      nativeUnsupported = true;
      nativeReady = false;
      commit({ ...state, historySource: "legacy", historyError: null });
    } else if (state.historyError !== message) {
      // Retain the last valid graph and cursor; the next poll retries.
      commit({ ...state, historyError: message });
    }
  } finally { replayBusy = false; }
}

/* ---------------- Alert rules ---------------- */

const pct = (value: number) => Math.round(value) + "%";
const RULES = {
  cpu: { id: "cpu", enter: 90, exit: 70, sustainMs: 15_000, tone: "warn", title: "CPU saturated",
    recoveredTitle: "CPU load back to normal", describe: (v: number) => pct(v) + " total CPU" },
  memory: { id: "memory", enter: 90, exit: 85, sustainMs: 10_000, tone: "warn", title: "Memory pressure",
    recoveredTitle: "Memory pressure eased", describe: (v: number) => pct(v) + " of physical memory in use" },
  commit: { id: "commit", enter: 90, exit: 85, sustainMs: 10_000, tone: "warn", title: "Commit charge high",
    recoveredTitle: "Commit charge back to normal", describe: (v: number) => pct(v) + " of the commit limit" },
} satisfies Record<string, AlertRule>;

const temperatureText = (celsius: number) => formatTemperature(celsius, getUnitPreferences().temperature);
function temperatureRules(slot: ThermalSlot, label: string): AlertRule[] {
  return [
    { id: "temp:" + slot, enter: 85, exit: 80, sustainMs: 6_000, tone: "warn", title: label + " running hot",
      recoveredTitle: label + " temperature normal", describe: temperatureText },
    { id: "temp-critical:" + slot, enter: 95, exit: 90, sustainMs: 3_000, tone: "danger", title: label + " critical temperature",
      recoveredTitle: label + " below critical", describe: temperatureText },
  ];
}
function volumeRule(mount: string): AlertRule {
  return { id: "volume:" + mount, enter: 90, exit: 88, sustainMs: 0, tone: "warn", title: "Low space on " + mount,
    recoveredTitle: "Space recovered on " + mount, describe: (used: number) => (100 - used).toFixed(1) + "% free" };
}

function applyRules(alerts: AlertStates, at: number, checks: readonly (readonly [AlertRule, number])[],
  drafts: ActivityDraft[]): AlertStates {
  let next: Record<string, AlertStates[string]> | null = null;
  for (const [rule, value] of checks) {
    const result = evaluateAlert((next ?? alerts)[rule.id], rule, at, value);
    if (result.track !== (next ?? alerts)[rule.id]) { next ??= { ...alerts }; next[rule.id] = result.track; }
    if (result.event) drafts.push(result.event);
  }
  return next ?? alerts;
}

/* ---------------- System sampler feed (from App) ---------------- */

/** Compatibility replay for older native builds and browser preview.
 * MonitorHistory is CORE-major; transpose it before importing into Dash's
 * time-major heatmap. Live observations remain authoritative on overlap. */
function hydrate(monitor: MonitorHistory, totalMemory: number): void {
  if (monitor === lastMonitorHistory || !monitor.capturedAt.length) return;
  lastMonitorHistory = monitor;
  const merge = <T>(at:readonly number[], values:readonly T[], oldAt:readonly number[], oldValues:readonly T[]) => {
    const points=new Map<number,T>();
    for(let i=0;i<at.length;i++) if(Number.isFinite(at[i])) points.set(at[i],values[i]);
    for(let i=0;i<oldAt.length;i++) points.set(oldAt[i],oldValues[i]);
    const times=[...points.keys()].sort((a,b)=>a-b);
    const cutoff=(times.at(-1)??0)-DASH_RETENTION_MS;
    const retained=times.filter(t=>t>=cutoff).slice(-DASH_SERIES_CAP);
    return {at:retained,values:retained.map(t=>points.get(t)!)};
  };
  const at=monitor.capturedAt;
  const cpu=merge(at,at.map((_,i)=>monitor.systemCpuReadiness?.[i]===false?NaN:monitor.cpu[i]),state.cpu.at,state.cpu.values);
  const memoryPercent=merge(at,monitor.memory,state.memoryPercent.at,state.memoryPercent.values);
  const memory=merge(at,monitor.memory.map(share=>totalMemory>0&&Number.isFinite(share)?share/100*totalMemory:NaN),state.memory.at,state.memory.values);
  const logical=merge(at,at.map((_,i)=>monitor.logicalCpu.map(core=>core[i]??NaN)),state.logical.at,state.logical.frames);
  commit({...state,since:state.since??at[0],cpu,memory,memoryPercent,
    logical:{at:logical.at,frames:logical.values}});
}

/** Called by App for every new native snapshot. Cheap: O(rows) once per sample. */
export function recordDashSample(snapshot: Snapshot, monitor?: MonitorHistory): void {
  if (!nativeReady && monitor) hydrate(monitor, snapshot.totalMemory);
  const at = snapshot.capturedAt;
  if (!(at > lastSystemAt)) return;
  lastSystemAt = at;
  const cpu = systemCpuValue(snapshot);
  const memoryShare = snapshot.totalMemory > 0 ? snapshot.usedMemory / snapshot.totalMemory * 100 : Number.NaN;
  const committed = snapshot.committedBytes, limit = snapshot.commitLimitBytes;
  const commitShare = typeof committed === "number" && typeof limit === "number" && limit > 0 ? committed / limit * 100 : Number.NaN;
  const drafts: ActivityDraft[] = [];
  // 20,000-row stress fixtures skip activity tracking rather than stall a frame.
  if (snapshot.rows.length <= 25_000) {
    const index = indexProcesses(snapshot.rows, processKey);
    drafts.push(...diffProcesses(processIndex, index, at));
    processIndex = index;
  } else processIndex = null;
  const alerts = applyRules(state.alerts, at, [[RULES.cpu, cpu], [RULES.memory, memoryShare], [RULES.commit, commitShare]], drafts);
  commit({
    ...state, since: state.since ?? at,
    ...(!nativeReady ? {
      cpu: appendSample(state.cpu, at, cpu),
      memory: appendSample(state.memory, at, snapshot.usedMemory),
      memoryPercent: appendSample(state.memoryPercent, at, memoryShare),
      commitPercent: appendSample(state.commitPercent, at, commitShare),
      logical: appendLogical(state.logical, at, snapshot.logicalCpuUsage),
    } : {}),
    alerts,
  }, drafts);
}

/* ---------------- Telemetry taps (devices, GPU, sensors) ---------------- */

function recordPerformance(): void {
  const telemetry = getPerformanceTelemetry();
  let next: Omit<DashHistory, "version"> | null = null;
  const drafts: ActivityDraft[] = [];
  const disks = telemetry.disks.snapshot;
  if (!nativeReady && disks?.status === "ready" && disks.capturedAt > cursors.disk) {
    cursors.disk = disks.capturedAt;
    const busiest = busiestDisk(disks.disks);
    const { read, write } = diskThroughput(disks.disks);
    next = { ...(next ?? state),
      disk: appendSample(state.disk, disks.capturedAt, busiest?.activePercent ?? Number.NaN),
      diskThroughput: appendSample(state.diskThroughput, disks.capturedAt, read !== null && write !== null ? read + write : Number.NaN) };
  }
  const devices = telemetry.devices.snapshot;
  if (devices && devices.capturedAt > cursors.device) {
    cursors.device = devices.capturedAt;
    const primary = primaryAdapter(devices.networkAdapters);
    const base = next ?? state;
    const checks = devices.disks.filter(volume => volume.totalBytes > 0)
      .map(volume => [volumeRule(volume.mountPoint), volume.usedBytes / volume.totalBytes * 100] as const);
    next = { ...base,
      network: nativeReady ? base.network : appendSample(base.network, devices.capturedAt, primary ? adapterRate(primary) : Number.NaN),
      alerts: applyRules(base.alerts, devices.capturedAt, checks, drafts) };
  }
  const wddm = telemetry.wddm.snapshot, nvidia = telemetry.nvidia.snapshot;
  const wddmReady = wddm?.status === "ready", nvidiaReady = nvidia?.status === "ready";
  const gpuCursor = (wddmReady ? wddm!.capturedAt : 0) + ":" + (nvidiaReady ? nvidia!.capturedAt : 0);
  if (!nativeReady && (wddmReady || nvidiaReady) && gpuCursor !== cursors.gpu) {
    cursors.gpu = gpuCursor;
    const adapters = resolveGpuAdapters(wddmReady ? wddm!.adapters : [], nvidiaReady ? nvidia!.devices : []);
    let busiest = Number.NaN;
    for (const { wddm: adapter, nvidia: match } of adapters.resolved) {
      const value = gpuRailReading(adapter, match, {}).value;
      if (value !== null && !(value <= busiest)) busiest = value;
    }
    for (const gpu of adapters.unmatchedNvidia) {
      const value = gpu.utilizationPercent;
      if (value !== null && Number.isFinite(value) && !(value <= busiest)) busiest = Math.min(100, value);
    }
    const at = Math.max(wddmReady ? wddm!.capturedAt : 0, nvidiaReady ? nvidia!.capturedAt : 0);
    const base = next ?? state;
    next = { ...base, gpu: appendSample(base.gpu, at, busiest) };
  }
  if (next) commit(next, drafts);
}

function recordThermals(): void {
  const hardware = getHardwareTelemetry().snapshot;
  const nvidia = getNvidiaTelemetry().snapshot;
  const nvmlTemps = nvidia?.status === "ready"
    ? nvidia.devices.filter(gpu => gpu.temperatureCelsius !== null && Number.isFinite(gpu.temperatureCelsius)) : [];
  let temps = state.temps, labels = state.thermalLabels, alerts = state.alerts, changed = false;
  const drafts: ActivityDraft[] = [];
  const put = (slot: ThermalSlot, at: number, value: number, label?: ThermalLabel) => {
    if (!nativeReady) temps = { ...temps, [slot]: appendSample(temps[slot], at, value) };
    if (label) {
      if (!nativeReady) labels = { ...labels, [slot]: label };
      const checks = temperatureRules(slot, label.label).map(rule => [rule, value] as const);
      alerts = applyRules(alerts, at, checks, drafts);
    }
    changed = true;
  };
  if (hardware?.status === "ready" && hardware.capturedAt > cursors.ohm) {
    cursors.ohm = hardware.capturedAt;
    const readings = thermalReadings(hardware.sensors);
    for (const slot of ["cpu", "gpu", "drive", "board"] as const) {
      if (slot === "gpu" && nvmlTemps.length) continue; // NVML owns the GPU slot when present
      const reading = readings.find(item => item.slot === slot);
      // A slot that existed and is now missing records a gap, never a held value.
      if (reading) put(slot, hardware.capturedAt, reading.value, { label: reading.label, source: reading.source });
      else if (temps[slot].at.length) put(slot, hardware.capturedAt, Number.NaN);
    }
  }
  if (nvidia?.status === "ready" && nvidia.capturedAt > cursors.nvml && nvmlTemps.length) {
    cursors.nvml = nvidia.capturedAt;
    const hottest = nvmlTemps.reduce((a, b) => (b.temperatureCelsius! > a.temperatureCelsius! ? b : a));
    put("gpu", nvidia.capturedAt, hottest.temperatureCelsius!, { label: "GPU", source: hottest.name + " · NVML" });
  }
  if (changed) commit({ ...state, temps, thermalLabels: labels, alerts }, drafts);
}

/** Subscribe the Dash history to the shared telemetry stores. Call once from App. */
export function startDashTelemetry(): () => void {
  const unsubscribe = [
    subscribePerformanceTelemetry(recordPerformance),
    subscribeHardwareTelemetry(recordThermals),
    subscribeNvidiaTelemetry(recordThermals),
    subscribeTaskActivity(() => {
      replayEpoch++;
      // The renderer cannot establish the exact time of process starts/exits
      // while suspended. Restore a baseline instead of inventing events.
      if (isTaskSuspended()) processIndex = null;
    }),
  ];
  recordPerformance(); recordThermals();
  return () => { replayEpoch++; for (const stop of unsubscribe) stop(); };
}

/** Active alert ids (for tile/card chips). */
export function isAlertActive(history: Pick<DashHistory,"alerts">, id: string): boolean {
  return history.alerts[id]?.active === true;
}
