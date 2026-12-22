import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { nativeRuntime } from "./use-monitor";
import { useActivityPolling } from "./use-activity-polling";
import { isTaskSuspended } from "../lib/window-activity";

export type WddmEngine = {
  kind: string;
  index: number;
  utilizationPercent: number;
};
export type WddmAdapter = {
  id: string;
  luid: string;
  physicalIndex: number;
  name: string | null;
  engines: WddmEngine[];
  dedicatedUsedBytes: number | null;
  sharedUsedBytes: number | null;
  committedBytes: number | null;
  /** DXGI adapter-wide capacity, unlike DXGI per-process reservation budgets. */
  dedicatedCapacityBytes: number | null;
  sharedCapacityBytes: number | null;
};
export type WddmGpuSnapshot = {
  sequence: number;
  capturedAt: number;
  durationMs: number;
  source: "Windows WDDM / PDH";
  status: "initializing" | "ready" | "unavailable";
  message: string | null;
  adapters: WddmAdapter[];
};

/** Independent, non-overlapping sequence-aware polling of native WDDM GPU counters. */
export function useWddmGpuMonitor(active = true, intervalMs = 1500) {
  const [snapshot, setSnapshot] = useState<WddmGpuSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  const busy = useRef(false);
  const mounted = useRef(false);
  const refresh = useCallback(async () => {
    if (!nativeRuntime || !active || busy.current || isTaskSuspended()) return;
    busy.current = true;
    try {
      const next = await invoke<WddmGpuSnapshot | null>("get_wddm_gpu_snapshot_since",
        { sequence: sequence.current });
      if (!mounted.current || isTaskSuspended()) return;
      setError(null);
      if (next && next.sequence > sequence.current) {
        sequence.current = next.sequence;
        setSnapshot(next);
      }
    } catch (cause) {
      if (mounted.current && !isTaskSuspended()) setError(String(cause));
    } finally {
      busy.current = false;
    }
  }, [active]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useActivityPolling(active && nativeRuntime,refresh,intervalMs);
  return { snapshot, error, refresh };
}
