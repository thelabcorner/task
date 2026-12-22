import { useEffect, useSyncExternalStore } from "react";
import { createSharedSnapshotPoller } from "../lib/shared-snapshot-poller";
import type { SystemMemorySnapshot } from "../lib/memory-taxonomy";

/** Native worker cadence is 5 s active / 30 s minimized; this is the active view. */
export const SYSTEM_MEMORY_INTERVAL_MS = 5_000;

const systemMemory = createSharedSnapshotPoller<SystemMemorySnapshot>(
  "get_system_memory_since",
);

export function useSystemMemory(
  active = true,
  intervalMs = SYSTEM_MEMORY_INTERVAL_MS,
) {
  const state = useSyncExternalStore(
    systemMemory.subscribe,
    systemMemory.get,
    systemMemory.get,
  );
  useEffect(
    () => (active ? systemMemory.acquire(intervalMs) : undefined),
    [active, intervalMs],
  );
  return { ...state, refresh: systemMemory.refresh };
}
