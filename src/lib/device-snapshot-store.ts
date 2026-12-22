import type { DeviceSnapshot } from "../hooks/use-device-monitor";
import { createSharedSnapshotPoller } from "./shared-snapshot-poller";

// Devices and Performance share the same immutable inventory, cursor and
// timer. The native backend only serializes changed generations.
const devices = createSharedSnapshotPoller<DeviceSnapshot>("get_device_snapshot_since");
export const getDeviceSnapshotState = devices.get;
export const subscribeDeviceSnapshot = devices.subscribe;
export const refreshDeviceSnapshot = devices.refresh;
export const acquireDeviceSnapshot = devices.acquire;
