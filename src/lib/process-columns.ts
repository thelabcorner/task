import type { SortKey } from "./processes.ts";
import { insertTableColumnByOrder, moveTableColumn, normalizeTableColumnOrder } from "./table-columns.ts";
export { columnInsertionIndex } from "./table-columns.ts";

/** One process surface, with column arrangements instead of duplicate pages. */
export const PROCESS_COLUMN_DEFINITIONS = [
  { key: "name", group: "Process image", label: "Process name", width: 200 },
  { key: "pid", group: "Process image", label: "PID", width: 69 },
  { key: "parentPid", group: "Process image", label: "Parent PID", width: 88 },
  { key: "executable", group: "Process image", label: "Image path", width: 245 },
  { key: "startedAt", group: "Process image", label: "Start time", width: 151 },
  { key: "uptime", group: "Process image", label: "Uptime", width: 112 },
  { key: "sessionId", group: "Process image", label: "Session ID", width: 85 },
  { key: "cpu", group: "Process performance", label: "CPU (time)", width: 91 },
  { key: "cycleCpu", group: "Process performance", label: "CPU (cycles)", width: 103 },
  { key: "cpuTimeMs", group: "Process performance", label: "CPU time (total)", width: 125 },
  { key: "treeCpu", group: "Process performance", label: "Subtree CPU", width: 106 },
  { key: "threadCount", group: "Process performance", label: "Threads", width: 83 },
  { key: "handleCount", group: "Process performance", label: "Handle count", width: 105 },
  { key: "basePriority", group: "Process performance", label: "Base priority", width: 107 },
  { key: "readBytesPerSec", group: "Process I/O", label: "I/O read/s", width: 97 },
  { key: "writtenBytesPerSec", group: "Process I/O", label: "I/O write/s", width: 97 },
  { key: "ioBytesPerSec", group: "Process I/O", label: "I/O total/s", width: 101 },
  { key: "readBytesTotal", group: "Process I/O", label: "Read bytes", width: 118 },
  { key: "writtenBytesTotal", group: "Process I/O", label: "Write bytes", width: 118 },
  { key: "ioBytesTotal", group: "Process I/O", label: "Total I/O bytes", width: 120 },
  { key: "memory", group: "Process memory", label: "Memory (private)", width: 111 },
  { key: "treeMemory", group: "Process memory", label: "Subtree memory", width: 122 },
  { key: "workingSet", group: "Process memory", label: "Working set (total)", width: 128 },
  { key: "memoryPercent", group: "Process memory", label: "Physical memory %", width: 122 },
  { key: "peakWorkingSet", group: "Process memory", label: "Peak working set", width: 132 },
  { key: "virtualMemory", group: "Process memory", label: "Virtual size", width: 104 },
  { key: "peakVirtualMemory", group: "Process memory", label: "Peak virtual size", width: 134 },
  { key: "pageFaults", group: "Process memory", label: "Page faults", width: 104 },
  { key: "virusTotal", group: "Security & reputation", label: "VirusTotal", width: 104 },
] as const satisfies readonly { key: SortKey; group: string; label: string; width: number }[];

export const PROCESS_COLUMN_PRESETS = {
  essential: ["name", "pid", "cpu", "memory"],
  diagnostics: ["name", "pid", "cpu", "memory", "virtualMemory", "readBytesPerSec", "writtenBytesPerSec", "uptime"],
  io: ["name", "pid", "cpu", "memory", "readBytesPerSec", "writtenBytesPerSec"],
  // Advanced Task Manager fields belong in the ONE Processes table,
  // not in a second Details view and never in a second sampler.
  advanced: [
    "name", "pid", "parentPid", "cpu", "cycleCpu", "cpuTimeMs", "memory", "workingSet",
    "threadCount", "handleCount", "basePriority", "sessionId", "executable",
    "startedAt", "readBytesPerSec", "writtenBytesPerSec", "virtualMemory",
    "pageFaults", "peakWorkingSet",
  ],
} as const satisfies Record<string, readonly SortKey[]>;

const known = new Set<SortKey>(PROCESS_COLUMN_DEFINITIONS.map(column => column.key));
const allProcessColumns = PROCESS_COLUMN_DEFINITIONS.map(column => column.key);
export const DEFAULT_PROCESS_COLUMN_ORDER = normalizeTableColumnOrder(
  null, allProcessColumns, PROCESS_COLUMN_PRESETS.essential,
);

export function normalizeProcessColumnOrder(
  raw: unknown,
  leading: readonly SortKey[] = PROCESS_COLUMN_PRESETS.essential,
): SortKey[] {
  return normalizeTableColumnOrder(raw, allProcessColumns, leading);
}

export function normalizeProcessColumns(raw: unknown): SortKey[] {
  if (!Array.isArray(raw) || raw.length > 64) {
    return [...PROCESS_COLUMN_PRESETS.essential];
  }
  const selection: SortKey[] = [];
  const seen = new Set<SortKey>();
  for (const item of raw) {
    if (typeof item === "string" && known.has(item as SortKey) && !seen.has(item as SortKey)) {
      selection.push(item as SortKey);
      seen.add(item as SortKey);
    }
  }
  // Name must remain visible, but it is freely reorderable like every other column.
  if (!seen.has("name")) selection.unshift("name");
  return selection;
}

export function readProcessColumns(raw: string | null, legacyPower = false): SortKey[] {
  if (raw === null) return [...(legacyPower ? PROCESS_COLUMN_PRESETS.diagnostics : PROCESS_COLUMN_PRESETS.essential)];
  if (raw.length > 1024) return [...PROCESS_COLUMN_PRESETS.essential];
  try { return normalizeProcessColumns(JSON.parse(raw)); }
  catch { return [...PROCESS_COLUMN_PRESETS.essential]; }
}

export function toggleProcessColumn(
  columns: readonly SortKey[], key: SortKey,
  order: readonly SortKey[] = DEFAULT_PROCESS_COLUMN_ORDER,
): SortKey[] {
  if (key === "name" || !known.has(key)) return [...columns];
  return normalizeProcessColumns(columns.includes(key)
    ? columns.filter(column => column !== key)
    : insertTableColumnByOrder(columns, key, order));
}

/** Insert a visible column at a final zero-based index, without touching sampling. */
export function moveProcessColumn(columns: readonly SortKey[], key: SortKey, index: number): SortKey[] {
  return known.has(key) ? moveTableColumn(columns, key, index) : [...columns];
}

export function processColumnPreset(columns: readonly SortKey[]): keyof typeof PROCESS_COLUMN_PRESETS | "custom" {
  for (const [name, keys] of Object.entries(PROCESS_COLUMN_PRESETS)) {
    if (keys.length === columns.length && keys.every((key, index) => key === columns[index])) {
      return name as keyof typeof PROCESS_COLUMN_PRESETS;
    }
  }
  return "custom";
}

export function processColumnGrid(columns: readonly SortKey[], widths: Partial<Record<SortKey, number>>) {
  let minimum = 24; // grid horizontal padding
  const tracks = columns.map(key => {
    const definition = PROCESS_COLUMN_DEFINITIONS.find(column => column.key === key)!;
    const width = widths[key] ?? definition.width;
    minimum += width;
    return key === "name"
      ? `var(--task-column-name,minmax(180px,1fr))`
      : `var(--task-column-${key},${definition.width}px)`;
  });
  return { tracks: tracks.join(" "), minWidth: Math.max(400, minimum) };
}