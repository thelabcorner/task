import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { nativeRuntime } from "./use-monitor";
import { useActivityPolling } from "./use-activity-polling";
import { isTaskSuspended } from "../lib/window-activity";

export type NvidiaGpu = {
  index: number;
  name: string;
  uuid: string | null;
  utilizationPercent: number | null;
  memoryControllerPercent: number | null;
  encoderPercent: number | null;
  decoderPercent: number | null;
  memoryUsedBytes: number | null;
  memoryTotalBytes: number | null;
  driverVersion: string | null;
  graphicsClockMhz: number | null;
  memoryClockMhz: number | null;
  performanceState: number | null;
  temperatureCelsius: number | null;
  fanPercent: number | null;
  powerWatts: number | null;
};
export type NvidiaSnapshot = {
  sequence: number;
  capturedAt: number;
  durationMs: number;
  source: "NVIDIA NVML";
  status: "initializing" | "ready" | "unavailable";
  message: string | null;
  devices: NvidiaGpu[];
};
/** Delta IPC polling: never makes the renderer query GPU drivers directly. */
export function useNvidiaMonitor(active = true, intervalMs = 1500) {
  const [snapshot, setSnapshot] = useState<NvidiaSnapshot | null>(null);
  const [observations, setObservations] = useState<readonly NvidiaSnapshot[]>([]);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  const busy = useRef(false);
  const mounted = useRef(false);
  const refresh = useCallback(async () => {
    if (!nativeRuntime || !active || busy.current || isTaskSuspended()) return;
    busy.current = true;
    try {
      const result = await invoke<NvidiaSnapshot[]>("get_gpu_snapshots_since",
        { sequence: sequence.current });
      if (!mounted.current || isTaskSuspended()) return;
      setError(null);
      const newFrames = result.filter(frame => frame.sequence > sequence.current);
      const newest = newFrames.at(-1);
      if (newest) {
        sequence.current = newest.sequence;
        setSnapshot(newest);
        setObservations(newFrames);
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
  return { snapshot, observations, error, refresh };
}
