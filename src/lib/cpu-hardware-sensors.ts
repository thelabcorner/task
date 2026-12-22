import type { HardwareSensor } from "../hooks/use-hardware-monitor.ts";
const priority=new Map([["Temperature",0],["Power",1],["Clock",2],
  ["Fan",3],["Voltage",4],["Load",5],["Current",6]]);

/** OHM identities indicate an AMD/Intel CPU, not a GPU or motherboard.
 * Never infer CPU temperature from generic/mainboard thermal readings.
 * Hardware sensors are optional, and unknown readings remain unavailable.
 */
export function cpuHardwareSensors(sensors:readonly HardwareSensor[],limit=12):HardwareSensor[]{
  if(!Number.isFinite(limit)||limit<1)return [];
  const seen=new Set<string>();
  const matched:HardwareSensor[]=[];
  for(const sensor of sensors){
    const id=sensor.id.toLowerCase(),parent=sensor.parent.toLowerCase();
    if(!/(?:^|\/)(?:amdcpu|intelcpu|cpu)(?:\/|$)/.test(parent)
      && !/(?:^|\/)(?:amdcpu|intelcpu|cpu)(?:\/|$)/.test(id))continue;
    if(!priority.has(sensor.kind)||sensor.value===null||
      !Number.isFinite(sensor.value)||seen.has(sensor.id))continue;
    seen.add(sensor.id);matched.push(sensor);
  }
  matched.sort((a,b)=>(priority.get(a.kind)??100)-(priority.get(b.kind)??100)
    ||a.parent.localeCompare(b.parent)||a.name.localeCompare(b.name));
  // Many-core CPUs can publish dozens of individual thermal channels.
  // Do not allow those to crowd out package power and clock information.
  const quota=new Map([["Temperature",4],["Power",2],["Clock",3],
    ["Fan",2],["Voltage",1],["Load",1],["Current",1]]);
  const selected:HardwareSensor[]=[];
  const seenKind=new Map<string,number>();
  for(const sensor of matched){
    const used=seenKind.get(sensor.kind)??0;
    if(used>=(quota.get(sensor.kind)??1))continue;
    selected.push(sensor);seenKind.set(sensor.kind,used+1);
    if(selected.length>=Math.min(48,Math.floor(limit)))break;
  }
  return selected;
}
