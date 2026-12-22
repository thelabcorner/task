import type {PhysicalDisk} from "../hooks/use-physical-disks.ts";
export type VolumeMetric = "active" | "transfer" | "read" | "write";
export function volumeSeriesKey(instance:string,letter:string,metric:VolumeMetric):string {
  return "logical-disk:"+instance+":"+letter.toUpperCase()+":"+metric;
}
export function volumeUtilization(volume:NonNullable<PhysicalDisk["volumes"]>[number]):number|null{
  return volume.activePercent!==null && Number.isFinite(volume.activePercent)
    ? Math.max(0,volume.activePercent):null;
}
export function volumeTransfer(volume:NonNullable<PhysicalDisk["volumes"]>[number]):number|null{
  const a=volume.readBytesPerSec,b=volume.writeBytesPerSec;
  if(a===null||b===null||!Number.isFinite(a)||!Number.isFinite(b))return null;
  return Math.max(0,a)+Math.max(0,b);
}
/** Kept separate from native PhysicalDisk I/O: logical volumes can be spanned,
 * cached or otherwise non-additive. In particular don't sum percentages. */
export function extractVolumeMetric(volume:NonNullable<PhysicalDisk["volumes"]>[number],
  metric:VolumeMetric):number|null{
  if(metric==="active")return volumeUtilization(volume);
  if(metric==="transfer")return volumeTransfer(volume);
  const value=metric==="read"?volume.readBytesPerSec:volume.writeBytesPerSec;
  return value!==null&&Number.isFinite(value)?Math.max(0,value):null;
}
