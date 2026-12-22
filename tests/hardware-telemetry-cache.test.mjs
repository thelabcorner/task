import test from "node:test";
import assert from "node:assert/strict";
import { appendHardwareHistory, hardwareStats, HARDWARE_HISTORY_LIMIT } from "../src/lib/hardware-history.ts";
import { nvmlSensors } from "../src/lib/hardware-nvml-sensors.ts";
import { getHardwareTelemetry, publishHardwareTelemetry, subscribeHardwareTelemetry }
  from "../src/lib/hardware-telemetry-store.ts";
import { getNvidiaTelemetry, publishNvidiaTelemetry, subscribeNvidiaTelemetry }
  from "../src/lib/nvidia-telemetry-store.ts";

const cpuSensor={id:"/amdcpu/0/temperature/0",parent:"/amdcpu/0",
  kind:"Temperature",name:"CPU Package",unit:"°C",value:48};
const gpu={
  index:0,name:"NVIDIA sample",uuid:"GPU-0001",temperatureCelsius:61,
  utilizationPercent:12,memoryControllerPercent:7,encoderPercent:null,decoderPercent:null,
  powerWatts:85,fanPercent:23,graphicsClockMhz:1400,memoryClockMhz:7000,
  memoryUsedBytes:2*1024**3,
};
const capture=(sequence,at,sensors=[cpuSensor])=>({
  sequence,capturedAt:at,status:"ready",source:"WMI",message:null,sensors,
});

test("Hardware store retains bounded time-stamped CPU and GPU samples across subscriptions",()=>{
  const start=1_700_000_000_000;
  let history={};
  const nvidia=nvmlSensors([gpu]);
  for(let i=0;i<190;i++){
    const at=start+i*1500;
    history=appendHardwareHistory(history,[{...cpuSensor,value:40+i*.1}],at,
      HARDWARE_HISTORY_LIMIT,"ohm:");
    history=appendHardwareHistory(history,nvidia.map(s=>({
      ...s,id:s.id.slice("nvml:".length)})),at,HARDWARE_HISTORY_LIMIT,"nvml:");
  }
  const key="ohm:"+cpuSensor.id;
  const gpuKey="nvml:GPU-0001/temp";
  assert.equal(history[key].points.length,128);
  assert.equal(history[gpuKey].points.length,128);
  assert(Math.abs(history[key].points.at(-1).value-58.9)<1e-9);
  assert.equal(history[key].points.at(-1).at,start+189*1500);
  let calls=0;
  const unsubscribe=subscribeHardwareTelemetry(()=>calls++);
  const state={snapshot:capture(190,start+189*1500),error:null,history,refresh:async()=>{}};
  publishHardwareTelemetry(state);
  assert.equal(calls,1);
  unsubscribe();
  const appended=appendHardwareHistory(history,[cpuSensor],start+190*1500,128,"ohm:");
  publishHardwareTelemetry({...state,history:appended});
  assert.equal(calls,1,"off-tab chart may not remain subscribed");
  assert.equal(getHardwareTelemetry().history[key].points.length,128);
  assert.equal(getHardwareTelemetry().history[key].points.at(-1).value,48);
  assert.equal(getHardwareTelemetry().history[gpuKey].points.length,128);
});

test("GPU UUID is stable when NVML enumeration index changes",()=>{
  assert.equal(nvmlSensors([gpu])[0].id,nvmlSensors([{...gpu,index:3}])[0].id);
  assert.equal(nvmlSensors([{...gpu,uuid:null,index:0}])[0].id,
    "nvml:NVIDIA sample#0/temp");
});

test("missing readings are null, disappeared sensors are pruned, and stats exclude nulls",()=>{
  let history=appendHardwareHistory({},[cpuSensor],1000,128,"ohm:");
  history=appendHardwareHistory(history,[{...cpuSensor,value:null}],2000,128,"ohm:");
  const key="ohm:"+cpuSensor.id;
  assert.deepEqual(history[key].points.map(p=>p.value),[48,null]);
  assert.equal(hardwareStats(history[key].points,60000).count,1);
  history=appendHardwareHistory(history,[],3000,128,"ohm:");
  history=appendHardwareHistory(history,[],4000,128,"ohm:");
  history=appendHardwareHistory(history,[],5000,128,"ohm:");
  assert.equal(history[key],undefined,"sensor evicted after three missing generations");
});

test("unchanged Native snapshot does not wake hardware or shared GPU UI subscribers",()=>{
  const h=getHardwareTelemetry();
  const n=getNvidiaTelemetry();
  let count=0;
  const unsubH=subscribeHardwareTelemetry(()=>count++);
  const unsubN=subscribeNvidiaTelemetry(()=>count++);
  publishHardwareTelemetry({...h});
  publishNvidiaTelemetry({...n});
  assert.equal(count,0);
  unsubH();unsubN();
});
