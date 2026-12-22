/**
 * Measured Windows memory taxonomy.
 *
 * Task's legacy `usedMemory` is `total - available`, and `cachedBytes` is
 * `GetPerformanceInfo.SystemCache`. Neither is Windows Task Manager's Cached
 * value. This module keeps the newly measured PDH page-list/cache/pool facts
 * separate, preserves unavailable readings as null (never zero), and labels
 * every derived value.
 */
import { bytes } from "./processes.ts";

export interface MemoryCounterFailure {
  name: string;
  stage: string;
  status: number;
}

export interface SystemMemorySnapshot {
  sequence: number;
  capturedAt: number;
  capturedMonoMs: number;
  durationMs: number;
  status: "ready" | "partial" | "unavailable";
  source: string;
  message: string | null;
  pdhAvailable: boolean;
  totalUsableBytes: number | null;
  availableBytes: number | null;
  inUseBytes: number | null;
  installedBytes: number | null;
  hardwareReservedBytes: number | null;
  standbyNormalBytes: number | null;
  standbyReserveBytes: number | null;
  standbyCoreBytes: number | null;
  standbyTotalBytes: number | null;
  modifiedBytes: number | null;
  freeZeroBytes: number | null;
  cacheBytes: number | null;
  committedBytes: number | null;
  commitLimitBytes: number | null;
  pagedPoolBytes: number | null;
  nonpagedPoolBytes: number | null;
  counterFailures: MemoryCounterFailure[];
}

export type MemoryTaxonomyState =
  | "waiting"
  | "ready"
  | "partial"
  | "unavailable"
  | "stale";

export type MemoryRowGroup = "physical" | "pageLists" | "cacheCommit";
export type MemoryRowKind = "measured" | "derived";

export interface MemoryTaxonomyRow {
  key: string;
  label: string;
  value: number | null;
  formatted: string;
  note: string;
  kind: MemoryRowKind;
  group: MemoryRowGroup;
}

export const MEMORY_TAXONOMY_STALE_MS = 20_000;

export const MEMORY_TAXONOMY_LIMITATION =
  "Task Manager Cached is not modelled. PDH Cache Bytes and GetPerformanceInfo " +
  "SystemCache are different accounting scopes; neither is Task Manager Cached. " +
  "Compressed memory is not inferred from process working sets.";

export const MEMORY_LABELS = {
  inUse: "In use (derived)",
  available: "Available (Windows)",
  totalUsable: "Usable physical memory",
  installed: "Installed physical memory",
  hardwareReserved: "Hardware reserved",
  standbyTotal: "Standby (all priorities)",
  modified: "Modified",
  freeZero: "Free + zero page list",
  cachePdh: "Cache Bytes (PDH)",
  systemCache: "System cache (GetPerformanceInfo)",
  committed: "Committed",
  commitLimit: "Commit limit",
  pagedPool: "Paged pool",
  nonpagedPool: "Non-paged pool",
} as const;

export const MEMORY_GROUP_TITLES = {
  physical: "Physical memory",
  pageLists: "Windows page lists (PDH)",
  cacheCommit: "Cache, commit and kernel pools",
} as const;

export const MEMORY_GROUP_NOTES = {
  physical: "Same usable/available source as the native sampler; in-use and reserved are derived",
  pageLists: "PDH Memory counters; a failed counter stays Unavailable",
  cacheCommit: "PDH values and the sampler's separately measured SystemCache",
} as const;

const NOTES = {
  inUse:
    "Derived as usable total minus available. Task's existing usedMemory uses the same derivation.",
  available: "GlobalMemoryStatusEx available physical memory.",
  totalUsable: "GlobalMemoryStatusEx total physical memory available to Windows.",
  installed:
    "GetPhysicallyInstalledSystemMemory; includes firmware and hardware-reserved memory.",
  hardwareReserved:
    "Installed minus usable physical memory; only when both sources are valid.",
  standbyTotal:
    "Sum of PDH standby normal-priority, reserve and core counters. Unavailable unless all three are measured.",
  modified: "PDH \\Memory\\Modified Page List Bytes.",
  freeZero: "PDH \\Memory\\Free & Zero Page List Bytes.",
  cachePdh:
    "PDH \\Memory\\Cache Bytes. Not GetPerformanceInfo SystemCache and not Task Manager Cached.",
  systemCache:
    "GetPerformanceInfo SystemCache from the sampler snapshot. Not PDH Cache Bytes and not Task Manager Cached.",
  committed: "PDH \\Memory\\Committed Bytes.",
  commitLimit: "PDH \\Memory\\Commit Limit; supporting context, not the commit charge.",
  pagedPool: "PDH \\Memory\\Pool Paged Bytes.",
  nonpagedPool: "PDH \\Memory\\Pool Nonpaged Bytes.",
} as const;

const sanitize = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;

export function formatMemoryValue(value: number | null | undefined): string {
  const measured = sanitize(value);
  return measured === null ? "Unavailable" : bytes(measured);
}

export function memoryInUsePercent(
  snapshot: SystemMemorySnapshot | null,
): number | null {
  const total = sanitize(snapshot?.totalUsableBytes);
  const inUse = sanitize(snapshot?.inUseBytes);
  if (total === null || inUse === null || total <= 0) return null;
  return (inUse / total) * 100;
}

export function memorySnapshotAgeMs(
  snapshot: SystemMemorySnapshot | null,
  now = Date.now(),
): number | null {
  if (!snapshot || !Number.isFinite(snapshot.capturedAt) || snapshot.capturedAt <= 0) {
    return null;
  }
  return Math.max(0, now - snapshot.capturedAt);
}

export function memoryTaxonomyState(
  snapshot: SystemMemorySnapshot | null,
  error: string | null | undefined,
  now = Date.now(),
  staleAfterMs = MEMORY_TAXONOMY_STALE_MS,
): MemoryTaxonomyState {
  if (error) return "unavailable";
  if (!snapshot) return "waiting";
  if (snapshot.status === "unavailable") return "unavailable";
  const age = memorySnapshotAgeMs(snapshot, now);
  if (age === null) return "unavailable";
  if (age > staleAfterMs) return "stale";
  return snapshot.status === "ready"
    ? "ready"
    : snapshot.status === "partial"
      ? "partial"
      : "unavailable";
}

function row(
  key: string,
  label: string,
  value: number | null,
  note: string,
  kind: MemoryRowKind,
  group: MemoryRowGroup,
  suffix = "",
): MemoryTaxonomyRow {
  return {
    key,
    label,
    value,
    formatted: value === null ? "Unavailable" : bytes(value) + suffix,
    note,
    kind,
    group,
  };
}

export function memoryTaxonomyRows(
  measured: SystemMemorySnapshot | null,
  legacySystemCacheBytes?: number | null,
): MemoryTaxonomyRow[] {
  const inUse = sanitize(measured?.inUseBytes);
  const inUsePercent = memoryInUsePercent(measured);
  const inUseSuffix = inUsePercent === null ? "" : ` (${inUsePercent.toFixed(1)}%)`;
  return [
    row(
      "inUse",
      MEMORY_LABELS.inUse,
      inUse,
      NOTES.inUse,
      "derived",
      "physical",
      inUseSuffix,
    ),
    row(
      "available",
      MEMORY_LABELS.available,
      sanitize(measured?.availableBytes),
      NOTES.available,
      "measured",
      "physical",
    ),
    row(
      "totalUsable",
      MEMORY_LABELS.totalUsable,
      sanitize(measured?.totalUsableBytes),
      NOTES.totalUsable,
      "measured",
      "physical",
    ),
    row(
      "installed",
      MEMORY_LABELS.installed,
      sanitize(measured?.installedBytes),
      NOTES.installed,
      "measured",
      "physical",
    ),
    row(
      "hardwareReserved",
      MEMORY_LABELS.hardwareReserved,
      sanitize(measured?.hardwareReservedBytes),
      NOTES.hardwareReserved,
      "derived",
      "physical",
    ),
    row(
      "standbyTotal",
      MEMORY_LABELS.standbyTotal,
      sanitize(measured?.standbyTotalBytes),
      NOTES.standbyTotal,
      "measured",
      "pageLists",
    ),
    row(
      "modified",
      MEMORY_LABELS.modified,
      sanitize(measured?.modifiedBytes),
      NOTES.modified,
      "measured",
      "pageLists",
    ),
    row(
      "freeZero",
      MEMORY_LABELS.freeZero,
      sanitize(measured?.freeZeroBytes),
      NOTES.freeZero,
      "measured",
      "pageLists",
    ),
    row(
      "cacheBytes",
      MEMORY_LABELS.cachePdh,
      sanitize(measured?.cacheBytes),
      NOTES.cachePdh,
      "measured",
      "cacheCommit",
    ),
    row(
      "systemCache",
      MEMORY_LABELS.systemCache,
      sanitize(legacySystemCacheBytes),
      NOTES.systemCache,
      "measured",
      "cacheCommit",
    ),
    row(
      "committed",
      MEMORY_LABELS.committed,
      sanitize(measured?.committedBytes),
      NOTES.committed,
      "measured",
      "cacheCommit",
    ),
    row(
      "commitLimit",
      MEMORY_LABELS.commitLimit,
      sanitize(measured?.commitLimitBytes),
      NOTES.commitLimit,
      "measured",
      "cacheCommit",
    ),
    row(
      "pagedPool",
      MEMORY_LABELS.pagedPool,
      sanitize(measured?.pagedPoolBytes),
      NOTES.pagedPool,
      "measured",
      "cacheCommit",
    ),
    row(
      "nonpagedPool",
      MEMORY_LABELS.nonpagedPool,
      sanitize(measured?.nonpagedPoolBytes),
      NOTES.nonpagedPool,
      "measured",
      "cacheCommit",
    ),
  ];
}
