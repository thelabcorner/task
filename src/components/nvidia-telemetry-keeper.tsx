import { memo, useEffect } from "react";
import { useNvidiaMonitor } from "../hooks/use-nvidia-monitor";
import { publishNvidiaTelemetry } from "../lib/nvidia-telemetry-store";

/** One native NVML IPC cursor for Performance, Hardware, and Devices.
 * Mounted after first demand, but never owns a chart or Canvas context.
 */
export const NvidiaTelemetryKeeper=memo(function NvidiaTelemetryKeeper({
  foreground,
}:{foreground:boolean}){
  const {snapshot,observations,error,refresh}=useNvidiaMonitor(true,foreground?1500:4500);
  useEffect(()=>{
    publishNvidiaTelemetry({snapshot,observations,error,refresh});
  },[snapshot,observations,error,refresh]);
  return null;
});
