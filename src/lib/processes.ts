import { formatRate, formatSize, getUnitPreferences } from "./unit-preferences.ts";
import { getProcessReputation } from "./process-reputation-store.ts";

export interface ProcessRow {
  pid: number;
  parentPid: number | null;
  startedAt: number;
  /** Exact NT FILETIME decimal text, if available; never convert to JS Number. */
  creationTicks?: string | null;
  name: string;
  executable: string | null;
  cpu: number;
  /** Delta kernel process CycleTime / NT thread reference cycles / logical CPUs. */
  cycleCpu?: number | null;
  /** Cumulative kernel + user CPU execution across threads, in milliseconds.
   * Distinct from CPU % and from elapsed wall-clock uptime. */
  cpuTimeMs?: number | null;
  /** False on the first observation of this exact process identity. */
  cpuReady?: boolean;
  /** Private working set on native Windows; Task Manager Processes parity. */
  memory: number;
  /** Recorded aggregate process I/O when read/write attribution was not captured. */
  recordedIoBytesPerSec?: number;
  /** Complete resident working set including shared pages. */
  workingSet?: number | null;
  /** Frontend-only PID-ancestry subtree metrics; not Task Manager app groups. */
  treeCpu?: number | null;
  treeMemory?: number | null;
  treeProcessCount?: number;
  treeUnmeasuredCpu?: number;
  virtualMemory: number;
  readBytesPerSec: number;
  writtenBytesPerSec: number;
  /** Optional for older native snapshots; missing measurements are unavailable, not zero. */
  readBytesTotal?: number;
  writtenBytesTotal?: number;
  threadCount?: number | null;
  handleCount?: number | null;
  basePriority?: number | null;
  sessionId?: number | null;
  pageFaults?: number | null;
  peakWorkingSet?: number | null;
  peakVirtualMemory?: number | null;
}
export interface Snapshot {
  sequence: number;
  capturedAt: number;
  durationMs: number;
  /** Actual denominator interval for per-PID CPU and I/O deltas. */
  cpuSampleIntervalMs?: number;
  /** 'nt-kernel' time-based Windows collector or 'sysinfo' fallback. */
  cpuSampleSource?: string;
  /** Provenance of the independent machine-wide and per-logical-CPU measurements. */
  systemCpuSource?: string;
  systemCpuReady?: boolean | null;
  systemCpuObservation?: {observedAt:number;observedMonoMs:number;intervalMs:number}|null;
  systemCpuWindowAligned?: boolean|null;
  /** Native Windows PDH `% Processor Utility`, sampled separately; null when unavailable. */
  cpuUtilityPercent?: number | null;
  /** PDH observation identity and source clock; may be reused across process frames. */
  cpuUtilityObservation?: { observedAt: number; observedMonoMs: number; intervalMs: number } | null;
  /** Version-qualified recovered reference basis; older snapshots used midpoint timing. */
  cycleCpuSampleSource?: string;
  totalMemory: number;
  usedMemory: number;
  cpu: number;
  logicalCpus: number;
  logicalCpuUsage?: number[];
  cpuBrand?: string;
  reportedCpuMhz?: number;
  physicalCores?: number | null;
  uptimeSeconds?: number;
  socketCount?: number | null;
  numaNodes?: number | null;
  virtualizationAvailable?: boolean | null;
  l1CacheBytes?: number | null;
  l2CacheBytes?: number | null;
  l3CacheBytes?: number | null;
  threadCount?: number | null;
  handleCount?: number | null;
  availableMemoryBytes?: number | null;
  committedBytes?: number | null;
  commitLimitBytes?: number | null;
  cachedBytes?: number | null;
  pagedPoolBytes?: number | null;
  nonpagedPoolBytes?: number | null;
  processCount: number;
  readBytesPerSec: number;
  writtenBytesPerSec: number;
  rows: ProcessRow[];
}
/** Full-resolution identity when native FILETIME is present; legacy preview/fallback keeps seconds. */
export const processKey = (row: ProcessRow) => row.pid + ":" + (row.creationTicks ?? row.startedAt);
export function bytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0 B";
  return formatSize(value, getUnitPreferences().size);
}
export const rate = (value: number) => formatRate(value, getUnitPreferences().rate);
export const percent = (value: number) => Number.isFinite(value) ? value.toFixed(1) + "%" : "—";
/** An explicit false readiness bit means the numeric wire value is not a measurement. */
export function systemCpuValue(frame?: {cpu:number;systemCpuReady?:boolean|null}|null):number {
  return frame && frame.systemCpuReady!==false && Number.isFinite(frame.cpu)
    && frame.cpu>=0 && frame.cpu<=100 ? frame.cpu : NaN;
}
export type SortKey = "name" | "pid" | "parentPid" | "executable" | "startedAt" | "cpu" | "cycleCpu" | "cpuTimeMs" | "treeCpu" | "memory" | "treeMemory" | "workingSet" | "memoryPercent" | "virtualMemory" | "readBytesPerSec" | "writtenBytesPerSec" | "ioBytesPerSec" | "readBytesTotal" | "writtenBytesTotal" | "ioBytesTotal" | "uptime" | "threadCount" | "handleCount" | "basePriority" | "sessionId" | "pageFaults" | "peakWorkingSet" | "peakVirtualMemory" | "virusTotal";
/** Relational numeric order: subtraction can overflow or lose the sign for
 * very large cumulative counters, and NaN must never leak into a comparator. */
const compareNumbers = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);
const finiteNumber = (value: number | null | undefined): number =>
  typeof value === "number" && Number.isFinite(value) ? value : Number.NaN;
const nonnegativeNumber = (value: number | null | undefined): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : Number.NaN;

/**
 * Compare measured numeric values. An unavailable (non-finite) measurement
 * is not measured zero and always sorts after measured values, in both
 * directions. This preserves the display distinction between "—" and a real
 * 0 for CPU time, cycle CPU, cumulative CPU time, subtree totals, and every
 * other optional counter.
 */
function compareAvailableNumbers(a: number, b: number, descending: boolean): number {
  const aReady = Number.isFinite(a);
  const bReady = Number.isFinite(b);
  if (aReady !== bReady) return aReady ? -1 : 1;
  if (!aReady) return 0;
  const order = compareNumbers(a, b);
  return descending ? -order : order;
}

function trimmedDecimal(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !value) return null;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 48 || code > 57) return null;
  }
  let start = 0;
  while (start < value.length - 1 && value.charCodeAt(start) === 48) start++;
  return value.slice(start);
}

/** Exact FILETIME order without converting a 64-bit tick count to Number. */
function compareCreationTicks(
  a: string | null | undefined, b: string | null | undefined,
): number | null {
  const left = trimmedDecimal(a), right = trimmedDecimal(b);
  if (left === null || right === null) return null;
  if (left.length !== right.length) return left.length < right.length ? -1 : 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareCreation(a: ProcessRow, b: ProcessRow): number {
  return compareCreationTicks(a.creationTicks, b.creationTicks)
    ?? compareNumbers(a.startedAt, b.startedAt);
}

function compareIdentity(a: ProcessRow, b: ProcessRow): number {
  return compareNumbers(a.pid, b.pid) || compareCreation(a, b);
}

function numericSortValue(row: ProcessRow, key: SortKey): number {
  switch (key) {
    case "cpu":
      // cpuReady === false is displayed as unavailable; it is not a measured 0%.
      return row.cpuReady === false ? Number.NaN : nonnegativeNumber(row.cpu);
    case "cycleCpu": return nonnegativeNumber(row.cycleCpu);
    case "cpuTimeMs": return nonnegativeNumber(row.cpuTimeMs);
    case "treeCpu": return nonnegativeNumber(row.treeCpu);
    case "treeMemory": return nonnegativeNumber(row.treeMemory);
    case "memory": case "memoryPercent": return nonnegativeNumber(row.memory);
    case "workingSet": return nonnegativeNumber(row.workingSet);
    case "virtualMemory": return nonnegativeNumber(row.virtualMemory);
    case "readBytesPerSec": return nonnegativeNumber(row.readBytesPerSec);
    case "writtenBytesPerSec": return nonnegativeNumber(row.writtenBytesPerSec);
    case "ioBytesPerSec": {
      const recorded = nonnegativeNumber(row.recordedIoBytesPerSec);
      if (Number.isFinite(recorded)) return recorded;
      const read = nonnegativeNumber(row.readBytesPerSec);
      const written = nonnegativeNumber(row.writtenBytesPerSec);
      return Number.isFinite(read) && Number.isFinite(written) ? read + written : Number.NaN;
    }
    case "readBytesTotal": return nonnegativeNumber(row.readBytesTotal);
    case "writtenBytesTotal": return nonnegativeNumber(row.writtenBytesTotal);
    case "ioBytesTotal": {
      const read = nonnegativeNumber(row.readBytesTotal);
      const written = nonnegativeNumber(row.writtenBytesTotal);
      return Number.isFinite(read) && Number.isFinite(written) ? read + written : Number.NaN;
    }
    case "threadCount": return nonnegativeNumber(row.threadCount);
    case "handleCount": return nonnegativeNumber(row.handleCount);
    case "basePriority": return finiteNumber(row.basePriority);
    case "sessionId": return nonnegativeNumber(row.sessionId);
    case "pageFaults": return nonnegativeNumber(row.pageFaults);
    case "peakWorkingSet": return nonnegativeNumber(row.peakWorkingSet);
    case "peakVirtualMemory": return nonnegativeNumber(row.peakVirtualMemory);
    case "virusTotal": return nonnegativeNumber(getProcessReputation(processKey(row))?.detections);
    case "pid": return finiteNumber(row.pid);
    default: return Number.NaN;
  }
}

export function compareRows(a: ProcessRow, b: ProcessRow, key: SortKey, descending: boolean): number {
  if (key === "name") {
    const order = a.name.localeCompare(b.name);
    return (descending ? -order : order) || compareIdentity(a, b);
  }
  if (key === "executable") {
    const order = (a.executable ?? "").localeCompare(b.executable ?? "");
    return (descending ? -order : order) || compareIdentity(a, b);
  }
  if (key === "parentPid") {
    // A null parent is a root (ranked as -1), not an unavailable measurement.
    return compareAvailableNumbers(
      finiteNumber(a.parentPid ?? -1), finiteNumber(b.parentPid ?? -1), descending,
    ) || compareIdentity(a, b);
  }
  if (key === "startedAt") {
    const order = compareCreation(a, b);
    return (descending ? -order : order) || compareIdentity(a, b);
  }
  if (key === "uptime") {
    // Ascending uptime is newest-first; full FILETIME keeps same-second
    // processes in their true creation order instead of falling back to PID.
    const order = -compareCreation(a, b);
    return (descending ? -order : order) || compareIdentity(a, b);
  }
  return compareAvailableNumbers(
    numericSortValue(a, key), numericSortValue(b, key), descending,
  ) || compareIdentity(a, b);
}
export function filterAndSort(rows: readonly ProcessRow[], query: string, key: SortKey, descending: boolean): ProcessRow[] {
  const needle = query.trim().toLocaleLowerCase();
  const found = needle
    ? rows.filter(row => row.name.toLocaleLowerCase().includes(needle) ||
      String(row.pid).includes(needle) ||
      (row.executable?.toLocaleLowerCase().includes(needle) ?? false))
    : [...rows];
  return found.sort((a, b) => compareRows(a, b, key, descending));
}
