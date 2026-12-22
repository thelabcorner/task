import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { nativeRuntime } from "./use-monitor";

export type InventoryKind = "startup" | "services";
export type StartupEntry = {
  id?: string; name: string; command: string; location: string; user: string;
  sourceKind?: "registry" | "folder" | "scheduled" | "packaged" | "other";
  enabled?: boolean; statusKnown?: boolean;
  canEdit?: boolean; canDelete?: boolean; canToggle?: boolean;
  detail?: string;
};
export type ServiceEntry = {
  name: string; displayName: string; description: string | null;
  state: string; startMode: string; processId: number | null;
  executable: string | null; canStop: boolean; canPauseContinue?: boolean;
};
export type InventorySnapshot<T> = {
  kind: string; capturedAt: number; elapsedMs: number;
  status: "ready" | "unavailable"; message: string | null; truncated: boolean; entries: T[];
};
export function useSystemInventory<T>(kind: InventoryKind) {
  const [snapshot, setSnapshot] = useState<InventorySnapshot<T> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(nativeRuntime);
  const generation = useRef(0);
  const latestRequest = useRef(0);
  const inflight = useRef<{promise: Promise<InventorySnapshot<T>>; force: boolean} | null>(null);
  const refresh = useCallback(async (force = false) => {
    if (!nativeRuntime) return;
    const token = generation.current;
    const serial = ++latestRequest.current;
    setLoading(true);
    let task: Promise<InventorySnapshot<T>>;
    const existing = inflight.current;
    if (existing && (!force || existing.force)) {
      // Coalesce repeated Refresh clicks, StrictMode remounts, and same-kind
      // requests into the same live native inventory collection.
      task = existing.promise;
    } else if (existing) {
      // A forced refresh after a non-forced read must still run once after
      // that read. Do not allow a rejected earlier read to suppress it.
      task = existing.promise.catch(() => undefined).then(() =>
        invoke<InventorySnapshot<T>>("get_system_inventory", {kind, force:true}));
      inflight.current = {promise:task,force:true};
    } else {
      task = invoke<InventorySnapshot<T>>("get_system_inventory", {kind, force});
      inflight.current = {promise:task,force};
    }
    try {
      const result = await task;
      if (token === generation.current && serial === latestRequest.current) {
        setSnapshot(result); setError(null);
      }
    } catch (cause) {
      if (token === generation.current && serial === latestRequest.current) setError(String(cause));
    } finally {
      if (inflight.current?.promise === task) inflight.current = null;
      if (token === generation.current && serial === latestRequest.current) setLoading(false);
    }
  }, [kind]);
  useEffect(() => {
    generation.current++;
    setSnapshot(null);
    setError(null);
    void refresh();
    return () => { generation.current++; };
  }, [refresh]);
  return {snapshot, error, loading, nativeRuntime, refresh};
}
