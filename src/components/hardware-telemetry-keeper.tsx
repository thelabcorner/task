import { memo, useEffect, useRef } from "react";
import { useHardwareMonitor, hardwareProviderPrefix } from "../hooks/use-hardware-monitor";
import { appendHardwareHistoryBatch,type HardwareGeneration } from "../lib/hardware-history";
import { nvmlSensors } from "../lib/hardware-nvml-sensors";
import { useNvidiaTelemetry } from "../lib/nvidia-telemetry-store";
import { getHardwareTelemetry, publishHardwareTelemetry } from "../lib/hardware-telemetry-store";

/**
 * Renderless Hardware collector. Across route transitions it retains bounded
 * native observations without retaining a Canvas, chart or virtualized rail.
 *
 * One atomic history update per changed native generation, not one React
 * state write followed by a second rendering/effect pass. Persistent capture
 * cursors protect both against StrictMode remounts and duplicate IPC results.
 */
export const HardwareTelemetryKeeper=memo(function HardwareTelemetryKeeper({
  foreground,
}:{foreground:boolean}){
  const {snapshot,observations,error,refresh}=useHardwareMonitor(foreground?3000:6000);
  const nvidia=useNvidiaTelemetry();
  const observed=useRef(getHardwareTelemetry());

  useEffect(()=>{
    const old=observed.current;
    let history=old.history;
    let lastOhmAt=old.lastOhmAt || 0;
    let lastNvmlAt=old.lastNvmlAt || 0;
    let lastOhmSequence=old.lastOhmSequence || 0;
    let lastNvmlSequence=old.lastNvmlSequence || 0;

    const ohmBatch:HardwareGeneration[]=[],libreBatch:HardwareGeneration[]=[],nvmlBatch:HardwareGeneration[]=[];
    for(const frame of observations){
      if(frame.sequence<=lastOhmSequence)continue;
      const prefix=hardwareProviderPrefix(frame.source);
      // Provider switch creates an explicit gap, never a merge.
      ohmBatch.push({sensors:prefix==="ohm:"&&frame.status==="ready"?frame.sensors:[],capturedAt:frame.capturedAt});
      libreBatch.push({sensors:prefix==="lhm:"&&frame.status==="ready"?frame.sensors:[],capturedAt:frame.capturedAt});
      lastOhmAt=frame.capturedAt;
      lastOhmSequence=frame.sequence;
    }
    for(const frame of nvidia.observations){
      if(frame.sequence<=lastNvmlSequence)continue;
      const sensors=frame.status==="ready"
        ? nvmlSensors(frame.devices).map(sensor=>({
            ...sensor,id:sensor.id.slice("nvml:".length),
          })):[];
      nvmlBatch.push({sensors,capturedAt:frame.capturedAt});
      lastNvmlAt=frame.capturedAt;
      lastNvmlSequence=frame.sequence;
    }
    history=appendHardwareHistoryBatch(history,ohmBatch,128,"ohm:");
    history=appendHardwareHistoryBatch(history,libreBatch,128,"lhm:");
    history=appendHardwareHistoryBatch(history,nvmlBatch,128,"nvml:");
    const next={snapshot,error,refresh,history,lastOhmAt,lastNvmlAt,
      lastOhmSequence,lastNvmlSequence};
    observed.current=next;
    publishHardwareTelemetry(next);
  },[snapshot,observations,error,refresh,nvidia.observations]);
  return null;
});
