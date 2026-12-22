import type { HardwareSensor } from "../hooks/use-hardware-monitor";
import type { NvidiaGpu } from "../hooks/use-nvidia-monitor";

export type ObservedHardwareSensor=HardwareSensor&{
  source:"OpenHardwareMonitor WMI"|"LibreHardwareMonitor WMI"|"NVIDIA NVML";
  device:string;
};

/** UUID identity survives GPU index reordering; never associate a temperature
 * with the wrong physical device after the driver re-enumerates.
 */
export function nvmlSensors(gpus:readonly NvidiaGpu[]):ObservedHardwareSensor[]{
  const sensors:ObservedHardwareSensor[]=[];
  for(const gpu of gpus){
    const key=gpu.uuid || gpu.name+"#"+gpu.index;
    const parent="nvml:"+key;
    const entries:readonly [string,string,string,string,number|null][]=[
      ["temp","GPU temperature","Temperature","°C",gpu.temperatureCelsius],
      ["load","GPU utilization","Load","%",gpu.utilizationPercent],
      ["memory-controller","Memory controller","Load","%",gpu.memoryControllerPercent],
      ["encoder","Video encoder","Load","%",gpu.encoderPercent],
      ["decoder","Video decoder","Load","%",gpu.decoderPercent],
      ["power","Board power","Power","W",gpu.powerWatts],
      ["fan","Fan duty cycle","Control","%",gpu.fanPercent],
      ["graphics-clock","Graphics clock","Clock","MHz",gpu.graphicsClockMhz],
      ["memory-clock","Memory clock","Clock","MHz",gpu.memoryClockMhz],
      ["vram","Dedicated memory used","Data","GiB",
        gpu.memoryUsedBytes===null?null:gpu.memoryUsedBytes/1024**3],
    ];
    for(const [metric,name,kind,unit,value] of entries){
      sensors.push({id:"nvml:"+key+"/"+metric,parent,name,kind,unit,value,
        source:"NVIDIA NVML",device:gpu.name||"NVIDIA GPU "+gpu.index});
    }
  }
  return sensors;
}
