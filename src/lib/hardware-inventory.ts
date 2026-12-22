import type {ObservedHardwareSensor} from "./hardware-nvml-sensors";

type Sensor=ObservedHardwareSensor;
type InventoryEntry={sensor:Sensor;search:string};
export type HardwareInventory={sensors:Sensor[];byId:ReadonlyMap<string,InventoryEntry>;entries:InventoryEntry[]};
const sameMetadata=(a:Sensor,b:Sensor)=>a.id===b.id&&a.parent===b.parent&&a.name===b.name&&a.kind===b.kind&&a.unit===b.unit&&a.source===b.source&&a.device===b.device;
/** Preserve unchanged rows and search metadata across measurement generations. */
export function reconcileHardwareInventory(incoming:readonly Sensor[],prior?:HardwareInventory):HardwareInventory {
  const sensors:Sensor[]=[],entries:InventoryEntry[]=[],byId=new Map<string,InventoryEntry>();
  let unchanged=!!prior&&incoming.length===prior.sensors.length;
  for(const next of incoming){
    const old=prior?.byId.get(next.id);
    const metadata=!!old&&sameMetadata(old.sensor,next);
    const sensor=metadata&&Object.is(old.sensor.value,next.value)?old.sensor:next;
    const entry=old&&sensor===old.sensor?old:{sensor,search:metadata?old.search:(next.name+" "+next.parent+" "+next.kind+" "+next.device).toLocaleLowerCase()};
    if(sensor!==prior?.sensors[sensors.length])unchanged=false;
    sensors.push(sensor);entries.push(entry);byId.set(sensor.id,entry);
  }
  return unchanged&&prior?prior:{sensors,byId,entries};
}
export function filterHardwareInventory(inventory:HardwareInventory,query:string,matches:(sensor:Sensor)=>boolean):Sensor[]{
  const needle=query.trim().toLocaleLowerCase();
  const result:Sensor[]=[];
  for(const {sensor,search} of inventory.entries)if(matches(sensor)&&(!needle||search.includes(needle)))result.push(sensor);
  return result;
}