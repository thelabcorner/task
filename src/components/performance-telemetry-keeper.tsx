import { memo, useEffect, useRef, useState } from "react";
import { usePhysicalDisks } from "../hooks/use-physical-disks";
import { useDeviceMonitor } from "../hooks/use-device-monitor";
import { useNvidiaTelemetry } from "../lib/nvidia-telemetry-store";
import { useWddmGpuMonitor } from "../hooks/use-wddm-gpu-monitor";
import { appendGpuHistory, gpuIdentity } from "../lib/gpu-performance-history";
import { appendWddmHistory } from "../lib/wddm-gpu-history";
import { volumeSeriesKey, extractVolumeMetric } from "../lib/disk-volume-history";
import { pruneMissingDiskHistories } from "../lib/performance-history-pruning";
import { appendPhysicalDiskActiveHistory } from "../lib/disk-active-history";
import { publishPerformanceTelemetry } from "../lib/performance-telemetry-store";

const HISTORY = 90;
function addValue(list: readonly number[] | undefined, value: number) {
  return [...(list ?? []).slice(-(HISTORY - 1)), Number.isFinite(value) ? Math.max(0, value) : 0];
}
function addObserved(list: readonly number[] | undefined, value: number | null) {
  return [...(list ?? []).slice(-(HISTORY - 1)),
    value!==null&&Number.isFinite(value)?Math.max(0,value):NaN];
}
/** Only observed device generations are appended, never synthetic timer samples. */
function useDeviceHistory(
  disks: ReturnType<typeof usePhysicalDisks>["snapshot"],
  device: ReturnType<typeof useDeviceMonitor>["snapshot"],
  nvidia: ReturnType<typeof useNvidiaTelemetry>["snapshot"],
  wddm: ReturnType<typeof useWddmGpuMonitor>["snapshot"],
) {
  const [series, setSeries] = useState<Record<string, number[]>>({});
  const gpuIdentities = useRef(new Map<number, string>());
  const last = useRef({disk:0, device:0, gpu:0, wddm:0});
  useEffect(() => {
    const changedDisk = disks?.status === "ready" && disks.sequence !== last.current.disk;
    const changedDevice = device && device.sequence !== last.current.device;
    const changedGpu = nvidia?.status === "ready" && nvidia.sequence !== last.current.gpu;
    const changedWddm = wddm?.status === "ready" && wddm.sequence !== last.current.wddm;
    if (!changedDisk && !changedDevice && !changedGpu && !changedWddm) return;
    if (changedDisk) last.current.disk = disks!.sequence;
    if (changedDevice) last.current.device = device!.sequence;
    const previousGpuIdentities = gpuIdentities.current;
    if (changedGpu) {
      last.current.gpu = nvidia!.sequence;
      gpuIdentities.current = new Map(nvidia!.devices.map(gpu => [gpu.index, gpuIdentity(gpu)]));
    }
    if (changedWddm) last.current.wddm = wddm!.sequence;
    setSeries(old => {
      let updated = {...old};
      if (changedDisk) for (const disk of disks!.disks) {
        // One disk series has ONE unit: measured active %. Throughput B/s is
        // independent; if active % is unavailable, append a NaN gap instead
        // of substituting read+write B/s or a fabricated idle 0%.
        // A real native generation with ALL counters unavailable is still a
        // measured observation time. Append NaN to each aligned series rather
        // than bridging across the missing generation as though it never existed.
        updated["disk:" + disk.instance] = appendPhysicalDiskActiveHistory(
          old["disk:" + disk.instance],disk.activePercent,HISTORY);
        updated["disk:read:" + disk.instance] = addObserved(
          old["disk:read:" + disk.instance],disk.readBytesPerSec);
        updated["disk:write:" + disk.instance] = addObserved(
          old["disk:write:" + disk.instance],disk.writeBytesPerSec);
        updated["time:disk:" + disk.instance] = addValue(
          old["time:disk:" + disk.instance],disks!.capturedAt);
        const availableVolumes=new Map((disk.volumes??[]).map(v=>[v.letter,v]));
        for(const letter of new Set([...(disk.volumeLetters??[]),...availableVolumes.keys()])){
          const volume=availableVolumes.get(letter);
          for(const metric of ["active","transfer","read","write"] as const){
            const key=volumeSeriesKey(disk.instance,letter,metric);
            const reading=volume?extractVolumeMetric(volume,metric):null;
            updated[key]=addObserved(old[key],reading);
          }
          const timeKey=volumeSeriesKey(disk.instance,letter,"active").replace(/:active$/,":time");
          updated[timeKey]=addValue(old[timeKey],disks!.capturedAt);
        }
      }
      if (changedDisk) {
        pruneMissingDiskHistories(updated, disks!.disks);
      }
      if (changedDevice) for (const adapter of device!.networkAdapters) {
        if (adapter.receiveBytesPerSec !== null || adapter.transmitBytesPerSec !== null) {
          // Do not invent a zero for a missing direction. Combined traffic is
          // meaningful only when BOTH receive and transmit have valid deltas.
          updated["net:" + adapter.name] = addObserved(old["net:" + adapter.name],
            adapter.receiveBytesPerSec !== null && adapter.transmitBytesPerSec !== null
              ? adapter.receiveBytesPerSec + adapter.transmitBytesPerSec : null);
          updated["time:net:" + adapter.name] = addValue(old["time:net:" + adapter.name], device!.capturedAt);
          updated["net:receive:" + adapter.name] = addObserved(
            old["net:receive:" + adapter.name],adapter.receiveBytesPerSec);
          updated["net:send:" + adapter.name] = addObserved(
            old["net:send:" + adapter.name],adapter.transmitBytesPerSec);
        }
      }
      if (changedDevice) {
        const live = new Set(device!.networkAdapters.map(adapter=>adapter.name));
        for (const key of Object.keys(updated)) {
          if (key.startsWith("net:") || key.startsWith("time:net:")) {
            const name=key.startsWith("time:net:")?key.slice(9):
              key.startsWith("net:receive:")?key.slice(12):
              key.startsWith("net:send:")?key.slice(9):key.slice(4);
            if(!live.has(name)) delete updated[key];
          }
        }
      }
      if (changedGpu) updated = appendGpuHistory(updated, nvidia!, previousGpuIdentities);
      if (changedWddm) updated = appendWddmHistory(updated, wddm!);
      return updated;
    });
  }, [disks, device, nvidia, wddm]);
  return series;
}

/** No DOM, Canvas, layout, animation, or process-table state.
 * Mounted lazily after first visit and retained across other tabs. Historical
 * samples remain genuinely observed; off-tab polls are less frequent to
 * minimize JS IPC/allocations, without inventing intermediate measurements.
 */
export const PerformanceTelemetryKeeper = memo(function PerformanceTelemetryKeeper({
  visible, focusedResource, dash = false,
}: { visible: boolean; focusedResource: string; dash?: boolean }) {
  // Keep every lightweight rail graph alive across tab changes, but only
  // read the selected resource family at foreground cadence. CPU/Memory
  // live in App's independent system sampler and need no extra device IPC.
  const activeNetwork=visible&&focusedResource.startsWith("net:");
  const activeDisk=visible&&focusedResource.startsWith("disk:");
  const activeGpu=visible&&(focusedResource.startsWith("gpu:")||
    focusedResource.startsWith("wddm:"));
  // The Dash shows every family at once, so it reads all of them at a calm
  // 2 s cadence rather than one at 1.5 s.
  const devices = useDeviceMonitor(activeNetwork ? 1500 : dash ? 2000 : 4500);
  const disks = usePhysicalDisks(true, activeDisk || dash ? 2000 : 4500);
  const nvidia = useNvidiaTelemetry();
  const wddm = useWddmGpuMonitor(true, activeGpu ? 1500 : dash ? 2000 : 4500);
  const histories = useDeviceHistory(disks.snapshot,devices.snapshot,nvidia.snapshot,wddm.snapshot);
  useEffect(()=>{
    publishPerformanceTelemetry({disks,devices,nvidia,wddm,histories});
  },[
    disks.snapshot,disks.error,devices.snapshot,devices.error,
    nvidia.snapshot,nvidia.error,wddm.snapshot,wddm.error,histories,
  ]);
  return null;
});
