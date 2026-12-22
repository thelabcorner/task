import { useSyncExternalStore } from "react";
import type { PhysicalDiskSnapshot } from "../hooks/use-physical-disks";
import type { DeviceSnapshot } from "../hooks/use-device-monitor";
import type { NvidiaSnapshot } from "../hooks/use-nvidia-monitor";
import type { WddmGpuSnapshot } from "../hooks/use-wddm-gpu-monitor";

/**
 * Renderless, session-scoped telemetry cache. Unlike a hidden mounted chart,
 * this retains only 90 measured samples per series and the most recent native
 * snapshots. Every Canvas/observer/tooltip is disposed on tab exit.
 *
 * React subscriptions belong to the Performance view, never App's process
 * table. Native counters remain owned by Rust, not duplicated in JS.
 */
export type PerformanceTelemetry = {
  disks: { snapshot: PhysicalDiskSnapshot | null; error: string | null };
  devices: { snapshot: DeviceSnapshot | null; error: string | null };
  nvidia: { snapshot: NvidiaSnapshot | null; error: string | null };
  wddm: { snapshot: WddmGpuSnapshot | null; error: string | null };
  histories: Record<string, number[]>;
};
const EMPTY: PerformanceTelemetry = {
  disks:{snapshot:null,error:null},
  devices:{snapshot:null,error:null},
  nvidia:{snapshot:null,error:null},
  wddm:{snapshot:null,error:null},
  histories:{},
};
let current: PerformanceTelemetry=EMPTY;
const listeners=new Set<()=>void>();
export function getPerformanceTelemetry(): PerformanceTelemetry {return current;}
export function subscribePerformanceTelemetry(listener:()=>void):()=>void {
  listeners.add(listener);
  return ()=>{listeners.delete(listener);};
}
export function publishPerformanceTelemetry(next:PerformanceTelemetry):void {
  if(next.disks.snapshot===current.disks.snapshot &&
    next.disks.error===current.disks.error &&
    next.devices.snapshot===current.devices.snapshot &&
    next.devices.error===current.devices.error &&
    next.nvidia.snapshot===current.nvidia.snapshot &&
    next.nvidia.error===current.nvidia.error &&
    next.wddm.snapshot===current.wddm.snapshot &&
    next.wddm.error===current.wddm.error &&
    next.histories===current.histories)return;
  current=next;
  for(const listener of listeners)listener();
}
export function usePerformanceTelemetry():PerformanceTelemetry {
  return useSyncExternalStore(
    subscribePerformanceTelemetry,getPerformanceTelemetry,getPerformanceTelemetry,
  );
}
