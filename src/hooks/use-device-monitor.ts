import { useEffect, useSyncExternalStore } from "react";
import {
  acquireDeviceSnapshot, getDeviceSnapshotState, refreshDeviceSnapshot,
  subscribeDeviceSnapshot,
} from "../lib/device-snapshot-store";

export interface DiskVolume {
  mountPoint: string; name: string; fileSystem: string; kind: string;
  totalBytes: number; availableBytes: number; usedBytes: number;
  throughputReadBytesPerSec: number | null;
  throughputWriteBytesPerSec: number | null;
  throughputStatus: string;
}
export interface NetworkAdapter {
  name: string; macAddress: string | null;
  receiveBytesPerSec: number | null; transmitBytesPerSec: number | null;
  totalReceiveBytes: number; totalTransmitBytes: number;
  counters?: {
    capturedAt:number;
    receivedUnicastPackets:string;sentUnicastPackets:string;
    receivedNonUnicastPackets:string;sentNonUnicastPackets:string;
    receiveDiscards:string;transmitDiscards:string;
    receiveErrors:string;transmitErrors:string;
    unknownProtocolPackets:string;transmitQueueLength:string;
  } | null;
  details?: {
    configurationCapturedAt?: number;
    adapterId: string; friendlyName: string; description: string;
    ipv4: string[]; ipv6: string[]; gateway: string[]; dnsServers: string[];
    dnsSuffix: string | null; dhcpServer: string | null; mtu: number | null;
    receiveLinkBps: number | null; transmitLinkBps: number | null;
    ifIndex: number | null; interfaceType: string | null;
    operationalStatus: string | null; ipv4Metric: number | null; ipv6Metric: number | null;
  } | null;
}
export interface DeviceSnapshot {
  sequence: number; capturedAt: number; durationMs: number;
  disks: DiskVolume[]; networkAdapters: NetworkAdapter[];
  gpu: { available: boolean; unavailableReason: string | null };
  error: string | null;
}
/** Shared read-only native snapshot: Devices and Performance use one IPC cursor,
 * one timer, and one JS object without duplicating the device inventory. */
export function useDeviceMonitor(intervalMs = 1500) {
  const current = useSyncExternalStore(
    subscribeDeviceSnapshot, getDeviceSnapshotState, getDeviceSnapshotState,
  );
  useEffect(() => acquireDeviceSnapshot(intervalMs), [intervalMs]);
  return { ...current, refresh: refreshDeviceSnapshot };
}
