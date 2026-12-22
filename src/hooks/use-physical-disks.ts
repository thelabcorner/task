import { useEffect, useSyncExternalStore } from "react";
import { createSharedSnapshotPoller } from "../lib/shared-snapshot-poller";

export interface PhysicalDisk {
  instance: string;
  diskIndex: number | null;
  model?: string | null;
  busType?: string | null;
  mediaType?: string | null;
  capacityBytes?: number | null;
  volumeLetters?: string[];
  volumeMappingSource?: "windows-ioctl" | "pdh-instance" | "unavailable" | "";
  readBytesPerSec: number | null;
  writeBytesPerSec: number | null;
  activePercent: number | null;
  /** Legacy PDH `% Disk Time`: queue-derived and may exceed 100. Never the same
   * quantity as Task Manager's Active time; absent when the counter is missing. */
  diskTimePercent?: number | null;
  averageQueueLength: number | null;
  averageResponseMs?: number | null;
  readOperationsPerSec?: number | null;
  writeOperationsPerSec?: number | null;
  volumes?: LogicalDiskVolume[];
}
export interface LogicalDiskVolume {
  letter: string;
  readBytesPerSec: number | null;
  writeBytesPerSec: number | null;
  activePercent: number | null;
  diskTimePercent?: number | null;
  averageResponseMs: number | null;
}
export interface PhysicalDiskSnapshot {
  sequence: number;
  capturedAt: number;
  durationMs: number;
  status: "initializing" | "ready" | "unavailable";
  source: string;
  message: string | null;
  disks: PhysicalDisk[];
}

/** Both Performance and the Devices physical-disk table share one cursor and
 * one timer; the Rust sampler is independent and no duplicate JSON is kept. */
const physicalDisks = createSharedSnapshotPoller<PhysicalDiskSnapshot>(
  "get_physical_disk_snapshot_since",
);
export function usePhysicalDisks(active: boolean, intervalMs = 2000) {
  const state = useSyncExternalStore(
    physicalDisks.subscribe, physicalDisks.get, physicalDisks.get,
  );
  useEffect(() => active ? physicalDisks.acquire(intervalMs) : undefined, [active, intervalMs]);
  return { ...state, refresh: physicalDisks.refresh };
}
