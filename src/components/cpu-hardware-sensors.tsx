import { memo, useEffect, useMemo, useState } from "react";
import { Zap } from "lucide-react";
import { useHardwareTelemetry } from "../lib/hardware-telemetry-store";
import { useWorkspacePreference } from "../lib/workspace-preferences";
import { cpuHardwareSensors } from "../lib/cpu-hardware-sensors";
import { formatTemperature, useUnits } from "../lib/unit-preferences";
import { nativeRuntime } from "../hooks/use-monitor";
import type { HardwareSensor } from "../hooks/use-hardware-monitor";
import { isTaskSuspended } from "../lib/window-activity";
import { BusyLabel, GroupHeader, WbButton } from "./ui/workbench";

function reading(sensor:HardwareSensor,units:ReturnType<typeof useUnits>):string{
  if(sensor.value===null||!Number.isFinite(sensor.value))return "Unavailable";
  if(sensor.kind==="Temperature")return formatTemperature(sensor.value,units.temperature);
  return sensor.value.toLocaleString("en-US",
    {maximumFractionDigits:["Clock","Fan"].includes(sensor.kind)?0:2})+
    (sensor.unit?" "+sensor.unit:"");
}
/** Mounted ONLY after explicit opt-in. Do not subscribe to the OHM store or
 * format hardware sensors while the user has left them disabled. */
function CpuSensorReadings(){
  const telemetry=useHardwareTelemetry();
  const units=useUnits();
  const [,setAgeUpdate]=useState(0);
  const sampledAt=telemetry.snapshot?.capturedAt??0;
  // One-shot freshness expiry, not a running clock. If OHM stalls, a stale
  // CPU temperature must stop being presented as a live measurement.
  useEffect(()=>{
    if(!sampledAt)return;
    const delay=Math.max(5,sampledAt+15000-Date.now()+5);
    const timer=window.setTimeout(()=>{
      if(!isTaskSuspended())setAgeUpdate(old=>old+1);
    },delay);
    return()=>window.clearTimeout(timer);
  },[sampledAt]);
  const measured=useMemo(()=>cpuHardwareSensors(
    telemetry.snapshot?.status==="ready"?telemetry.snapshot.sensors:[],12),
    [telemetry.snapshot]);
  const fresh=telemetry.snapshot?.status==="ready"&&!telemetry.error
    &&telemetry.snapshot.capturedAt>0
    &&Date.now()-telemetry.snapshot.capturedAt<15000;
  if(fresh&&measured.length){
    return <div className="cpu-hardware-grid">
      {measured.map(sensor=><div key={sensor.id} className="cpu-hardware-stat"
        title={sensor.name+" · "+sensor.parent+" · "+telemetry.snapshot?.source}>
        <span>{sensor.name}</span>
        <strong>{reading(sensor,units)}</strong>
        <small>{sensor.kind}</small>
      </div>)}
    </div>;
  }
  if(telemetry.snapshot?.status==="initializing"||!telemetry.snapshot){
    return <p className="cpu-sensor-note" aria-busy="true">
      <BusyLabel reveal>Waiting for a hardware WMI provider to report CPU sensors</BusyLabel></p>;
  }
  return <p className="cpu-sensor-note" role="status">
    {telemetry.error?"Hardware sensor service is unavailable.":
      telemetry.snapshot.status==="unavailable"
        ?(telemetry.snapshot.message??"Hardware WMI provider unavailable. Task will not invent CPU temperatures.")
        :fresh?"No CPU-specific sensor measurements are published by the active provider."
          :"CPU sensor measurements are stale; no live temperature is displayed."}
  </p>;
}
/** Optional OHM WMI source uses the existing native worker, not an extra
 * per-core sampler. The user's preference controls the shared frontend
 * keeper's activation and its foreground polling interval.
 */
export const CpuHardwareSensors=memo(function CpuHardwareSensors(){
  const [enabled,setEnabled]=useWorkspacePreference("performanceCpuSensors");
  return <section className="cpu-hardware" aria-label="Optional CPU hardware sensors">
    <GroupHeader label="Hardware sensors" actions={
      <WbButton variant="outline" size="sm" aria-pressed={enabled} disabled={!nativeRuntime}
        onClick={()=>setEnabled(old=>!old)}>
        {enabled?"Disable live sensors":"Enable live sensors"}
      </WbButton>}/>
    {enabled?<CpuSensorReadings/>:<p className="cpu-sensor-note">
      Optional WMI CPU temperature, clock, power and voltage readings.
      Turn on to use Task's existing shared sensor provider; no new sampler is created.
    </p>}
    {enabled&&<div className="cpu-sensor-source">
      <Zap size={12}/>
      <span>Provider: OHM / LibreHardwareMonitor WMI · CPU identity only · no fan control or external requests</span>
    </div>}
  </section>;
});
