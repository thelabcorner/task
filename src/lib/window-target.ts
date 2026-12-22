import { canonicalProcessParentIndices } from "./process-tree.ts";
import { processKey, type ProcessRow } from "./processes.ts";

export interface WindowTarget {
  pid: number;
  /** Native process creation FILETIME, serialized as lossless decimal text. */
  creationTicks: string | null;
  title: string;
}

/** Build once per immutable native snapshot; hover lookups are O(1). */
export function indexWindowTargets(rows: readonly ProcessRow[]): ReadonlyMap<number, ProcessRow> {
  const index = new Map<number, ProcessRow>();
  for (const row of rows) index.set(row.pid, row);
  return index;
}

export function resolveWindowTargetIndexed(
  byPid: ReadonlyMap<number, ProcessRow>, target: WindowTarget,
): ProcessRow | null {
  if (!Number.isSafeInteger(target.pid) || target.pid <= 0) return null;
  const row = byPid.get(target.pid);
  if (!row) return null;
  if (target.creationTicks && row.creationTicks !== target.creationTicks) return null;
  return row;
}

/** Never select a recycled PID just because it has the same numeric value. */
export function resolveWindowTarget(
  rows: readonly ProcessRow[], target: WindowTarget,
): ProcessRow | null {
  return resolveWindowTargetIndexed(indexWindowTargets(rows), target);
}

/** Expand only ancestors on the target path; preserve every other branch. */
export function revealTargetAncestry(
  rows: readonly ProcessRow[], targetKey: string, collapsed: ReadonlySet<string>,
): ReadonlySet<string> {
  if (!collapsed.size) return collapsed;
  const targetIndex = rows.findIndex(row => processKey(row) === targetKey);
  if (targetIndex === -1) return collapsed;
  const parent = canonicalProcessParentIndices(rows);
  let ancestor = parent[targetIndex];
  let next: Set<string> | undefined;
  while (ancestor !== -1) {
    const key = processKey(rows[ancestor]);
    if (collapsed.has(key)) {
      next ??= new Set(collapsed);
      next.delete(key);
    }
    ancestor = parent[ancestor];
  }
  return next ?? collapsed;
}