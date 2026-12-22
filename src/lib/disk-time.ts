/**
 * Legacy PDH `% Disk Time` formatting.
 *
 * `% Disk Time` is queue-derived (Avg. Disk Queue Length x 100) and may exceed
 * 100%. It is a DIFFERENT counter from Task Manager's disk Active time, which
 * this app derives as 100 - PDH `% Idle Time`. The two must never share a
 * label: this helper exists so the legacy value is only ever rendered with its
 * own name, and so the formatting can be tested without a DOM.
 */
export const DISK_TIME_LABEL = "Disk time";

export function formatDiskTime(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  const rendered = value.toLocaleString("en-US", { maximumFractionDigits: 1 });
  return `${DISK_TIME_LABEL} ${rendered}%`;
}
