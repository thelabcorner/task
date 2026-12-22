/** Windows CPU Sets are identified by exact u32 IDs, not JS bitmasks.
 * A CPU Set ID maps to one processor group and a group-relative logical
 * processor. Empty process-default IDs mean Windows-managed state (no explicit
 * process default), never "all CPUs" or "no CPUs".
 * Microsoft CPU Sets documentation: a restrictive process affinity mask is
 * honored above conflicting CPU Sets, so process-default IDs are not effective
 * affinity. */
export type CpuSetInfo = {
  id: number;
  group: number;
  logicalProcessorIndex: number;
  coreIndex: number;
  lastLevelCacheIndex: number;
  numaNodeIndex: number;
  efficiencyClass: number;
  parked: boolean;
  /** Core Reservation flag, not "selected". */
  allocated: boolean;
  allocatedToTargetProcess: boolean;
  realTime: boolean;
};

export type ProcessCpuSetsSnapshot = {
  creationTicks: string;
  processorGroupCount: number;
  cpuSetCount: number;
  mutable: boolean;
  defaultCpuSetIds: number[];
  cpuSets: CpuSetInfo[];
  processAffinityMask: string | null;
  systemAffinityMask: string | null;
  affinityRestrictsCpuSets: boolean;
  note: string | null;
};

export type CpuSetGroup = {group: number; sets: CpuSetInfo[]};

const U32_MAX = 0xFFFF_FFFF;

export function assertCpuSetId(id: number): void {
  if (!Number.isSafeInteger(id) || id < 0 || id > U32_MAX)
    throw new Error("CPU Set ID must be an exact unsigned 32-bit integer");
}

/** Sorted, duplicate-free identity form used for exact comparisons. Duplicate
 * IDs are rejected because they are not a meaningful Windows assignment. */
export function canonicalCpuSetIds(ids: readonly number[]): number[] {
  const seen = new Set<number>();
  for (const id of ids) {
    assertCpuSetId(id);
    if (seen.has(id)) throw new Error("Duplicate CPU Set ID");
    seen.add(id);
  }
  return [...seen].sort((left, right) => left - right);
}

export function cpuSetSelectionKey(ids: readonly number[]): string {
  return canonicalCpuSetIds(ids).join(",");
}

export function cpuSetSelectionEquals(left: readonly number[], right: readonly number[]): boolean {
  return cpuSetSelectionKey(left) === cpuSetSelectionKey(right);
}

/** Empty selection is a real user choice: clear to Windows-managed state. */
export function toggleCpuSetId(selected: readonly number[], id: number): number[] {
  assertCpuSetId(id);
  return selected.includes(id) ? selected.filter(current => current !== id) : [...selected, id];
}

export function groupCpuSets(sets: readonly CpuSetInfo[]): CpuSetGroup[] {
  const groups = new Map<number, CpuSetInfo[]>();
  for (const set of sets) {
    const current = groups.get(set.group);
    if (current) current.push(set);
    else groups.set(set.group, [set]);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left - right)
    .map(([group, members]) => ({
      group,
      sets: [...members].sort((left, right) =>
        left.logicalProcessorIndex - right.logicalProcessorIndex || left.id - right.id),
    }));
}

/** Parked and foreign-reserved CPU Sets are refused by the native layer
 * because Windows can ignore those assignments. */
export function isCpuSetSelectable(set: CpuSetInfo): boolean {
  return !set.parked && !(set.allocated && !set.allocatedToTargetProcess);
}

export function describeCpuSetFlags(set: CpuSetInfo): string {
  const flags: string[] = [];
  if (set.parked) flags.push("parked");
  if (set.allocated && set.allocatedToTargetProcess) flags.push("reserved for this process");
  else if (set.allocated) flags.push("reserved for another process");
  if (set.realTime) flags.push("real-time");
  return flags.join(", ");
}

export function describeCpuSetSelection(ids: readonly number[]): string {
  const canonical = canonicalCpuSetIds(ids);
  if (canonical.length === 0) return "Windows-managed (no explicit process default)";
  return canonical.map(id => "Set " + id).join(", ");
}

export function validateCpuSetSelection(
  next: readonly number[],
  topology: readonly CpuSetInfo[],
): string | null {
  let canonical: number[];
  try {
    canonical = canonicalCpuSetIds(next);
  } catch (error) {
    return String(error);
  }
  for (const id of canonical) {
    const found = topology.find(set => set.id === id);
    if (!found) return "CPU Set ID " + id + " is not present in the current Windows topology";
    if (found.parked) return "CPU Set ID " + id + " is parked; refresh CPU topology";
    if (found.allocated && !found.allocatedToTargetProcess)
      return "CPU Set ID " + id + " is reserved for another process";
  }
  return null;
}
