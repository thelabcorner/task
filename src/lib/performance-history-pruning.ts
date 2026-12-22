import type { PhysicalDisk } from "../hooks/use-physical-disks";

/**
 * Remove disappeared disk/volume histories in O(series + observed volumes),
 * not O(series × disks × volume letters). This also retains valid volumes
 * supplied by the native volumes collection when volumeLetters is empty.
 */
export function pruneMissingDiskHistories(
  series: Record<string, number[]>,
  disks: readonly Pick<PhysicalDisk,"instance"|"volumeLetters"|"volumes">[],
): void {
  const liveDisks = new Set<string>();
  const liveVolumes = new Set<string>();
  for (const disk of disks) {
    liveDisks.add(disk.instance);
    for (const letter of disk.volumeLetters ?? [])
      liveVolumes.add("logical-disk:" + disk.instance + ":" + letter.toUpperCase() + ":");
    for (const volume of disk.volumes ?? [])
      liveVolumes.add("logical-disk:" + disk.instance + ":" + volume.letter.toUpperCase() + ":");
  }
  for (const key of Object.keys(series)) {
    if (key.startsWith("logical-disk:")) {
      const colon = key.lastIndexOf(":");
      if (colon < 0 || !liveVolumes.has(key.slice(0, colon + 1))) delete series[key];
      continue;
    }
    const instance = key.startsWith("disk:read:") ? key.slice(10)
      : key.startsWith("disk:write:") ? key.slice(11)
      : key.startsWith("time:disk:") ? key.slice(10)
      : key.startsWith("disk:") ? key.slice(5) : null;
    if (instance !== null && !liveDisks.has(instance)) delete series[key];
  }
}
