import type { PhysicalDisk } from "../hooks/use-physical-disks.ts";
import type { DiskVolume } from "../hooks/use-device-monitor.ts";

/** The index is a PDH PhysicalDisk index, not a mounted-volume ordinal. */
export function diskTitle(disk:PhysicalDisk):string {
  const index=disk.diskIndex;
  const prefix="Disk "+(index===null?disk.instance:index);
  const letters=diskLetters(disk);
  return letters.length?prefix+" ("+letters.join(" ")+")":prefix;
}
export function diskLetters(disk:PhysicalDisk):string[]{
  const provided=disk.volumeLetters??[];
  const fallback=disk.volumeMappingSource==="windows-ioctl" ? [] :
    disk.instance.split(/\s+/).slice(1);
  const raw=provided.length?provided:fallback;
  return [...new Set(raw.map(x=>x.replace(/[(),]/g,"").toUpperCase())
    .filter(x=>/^[A-Z]:$/.test(x)))].sort();
}
export function diskMediaLabel(disk:PhysicalDisk):string {
  const parts=[disk.mediaType?.trim(),disk.busType?.trim()].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Physical disk";
}
export function diskModelLabel(disk:PhysicalDisk):string {
  return disk.model?.trim() || diskMediaLabel(disk);
}
/** Capacity always belongs to the given mounted volume; mapping to a physical
 * disk is a relationship, not proof that its bytes can be added to disk size. */
export function matchingMountedVolumes(disk:PhysicalDisk,volumes:readonly DiskVolume[]):DiskVolume[]{
  const letters=new Set(diskLetters(disk));
  return volumes.filter(volume=>{
    const prefix=volume.mountPoint.slice(0,2).toUpperCase();
    return letters.has(prefix) && /^[A-Z]:$/.test(prefix);
  }).sort((a,b)=>a.mountPoint.localeCompare(b.mountPoint));
}
