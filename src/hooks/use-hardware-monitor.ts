import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { nativeRuntime } from "./use-monitor";
import { useActivityPolling } from "./use-activity-polling";
import { isTaskSuspended } from "../lib/window-activity";

export type HardwareSensor = {
  id: string; parent: string; name: string; kind: string;
  unit: string; value: number | null;
};
export type HardwareSnapshot = {
  sequence: number; capturedAt: number; source: string;
  status: "initializing" | "ready" | "unavailable";
  providerState?: "discovering" | "healthy" | "launchRequested" | "starting" | "conflict" | "unresponsive" | "backoff" | "launchFailed" | "inspectionFailed" | "unsupported";
  message: string | null;
  sensors: HardwareSensor[];
};

export const hardwareProviderPrefix = (source: string | undefined): "ohm:" | "lhm:" =>
  source === "LibreHardwareMonitor WMI" ? "lhm:" : "ohm:";

/** Fetch only changed generations. Never poll the hardware in the UI thread. */
export function useHardwareMonitor(intervalMs = 3000) {
  const [snapshot, setSnapshot] = useState<HardwareSnapshot | null>(null);
  const [observations, setObservations] = useState<readonly HardwareSnapshot[]>([]);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  const busy = useRef(false);
  const mounted = useRef(false);
  const refresh = useCallback(async () => {
    if (!nativeRuntime || busy.current || isTaskSuspended()) return;
    busy.current = true;
    try {
      const result = await invoke<HardwareSnapshot[]>(
        "get_hardware_snapshots_since", { sequence: sequence.current });
      if (!mounted.current || isTaskSuspended()) return;
      setError(null);
      const newFrames = result.filter(frame => frame.sequence > sequence.current);
      const newest = newFrames.at(-1);
      if (newest) {
        sequence.current = newest.sequence;
        setSnapshot(newest);
        setObservations(newFrames);
      }
    } catch (cause) { if (mounted.current && !isTaskSuspended()) setError(String(cause)); }
    finally { busy.current = false; }
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useActivityPolling(nativeRuntime,refresh,intervalMs);
  return { snapshot, observations, error, refresh };
}
