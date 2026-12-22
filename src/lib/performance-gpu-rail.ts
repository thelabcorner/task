import { busiestGpuEngine } from "./wddm-gpu-history.ts";
import type { WddmAdapter } from "../hooks/use-wddm-gpu-monitor";

type WindowsGpu = Pick<WddmAdapter, "id"|"engines">;
type VendorGpu = { index: number; utilizationPercent: number | null };
type Series = Readonly<Record<string, readonly number[]>>;

/**
 * Task Manager GPU utilization uses the WDDM scheduler's busiest physical
 * engine, not NVIDIA's separate aggregate load metric. NVML is a labelled
 * fallback only when Windows WDDM has no valid engine reading.
 */
export function gpuRailReading(
  windows: WindowsGpu,
  vendor: VendorGpu | null,
  history: Series,
): {value: number|null; values: readonly number[]; timestamps: readonly number[]; source: "Windows WDDM"|"NVIDIA NVML fallback"|"unavailable"} {
  const wddm = busiestGpuEngine(windows);
  if (wddm !== null) {
    return {value: wddm, values: history["wddm:overall-proxy:" + windows.id] ?? [],
      timestamps: history["time:wddm:" + windows.id] ?? [], source: "Windows WDDM"};
  }
  const value = vendor?.utilizationPercent;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return {value: Math.min(100,value), values: history["gpu:" + vendor!.index] ?? [],
      timestamps: history["time:gpu:" + vendor!.index] ?? [], source: "NVIDIA NVML fallback"};
  }
  return {value:null,values:[],timestamps:[],source:"unavailable"};
}
