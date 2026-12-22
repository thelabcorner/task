import type { SortKey } from "./processes";

/** Tool-window column preferences: explicit values only, never pixel widths
 * inferred from a previous display scaling or a missing CSS layout. */
export type ColumnWidths = Partial<Record<SortKey, number>>;
export const COLUMN_KEYS = [
  "name", "pid", "parentPid", "executable", "startedAt", "cpu", "memory", "workingSet", "memoryPercent", "virtualMemory", "readBytesPerSec", "writtenBytesPerSec", "ioBytesPerSec", "readBytesTotal", "writtenBytesTotal", "ioBytesTotal", "uptime", "threadCount", "handleCount", "basePriority", "sessionId", "pageFaults", "peakWorkingSet", "peakVirtualMemory", "virusTotal",
] as const satisfies readonly SortKey[];

export function clampColumnWidth(key: SortKey, width: number): number {
  const floor = key === "name" ? 160 : 52;
  const ceiling = key === "name" || key === "executable" ? 720 : 260;
  if (!Number.isFinite(width)) return floor;
  return Math.max(floor, Math.min(ceiling, Math.round(width)));
}

export function readColumnWidths(raw: string | null): ColumnWidths {
  if (!raw || raw.length > 1024) return {};
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || Array.isArray(data) || typeof data !== "object") return {};
    const found: ColumnWidths = {};
    for (const key of COLUMN_KEYS) {
      const value = (data as Record<string, unknown>)[key];
      if (typeof value === "number" && Number.isFinite(value)
        && value >= (key === "name" ? 160 : 52) && value <= (key === "name" || key === "executable" ? 720 : 260)) {
        found[key] = Math.round(value);
      }
    }
    return found;
  } catch {
    return {};
  }
}

export function columnStyle(widths: ColumnWidths): Record<string, string> {
  const style: Record<string, string> = {};
  for (const key of COLUMN_KEYS) {
    const width = widths[key];
    if (width !== undefined) style[`--task-column-${key}`] = `${clampColumnWidth(key, width)}px`;
  }
  return style;
}
