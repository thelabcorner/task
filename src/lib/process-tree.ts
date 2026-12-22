import { processKey, type ProcessRow } from "./processes.ts";

/** Persistent path nodes keep arbitrarily deep trees O(n) in time and memory.
 * Never copy an ancestry-sized array for every process. */
export interface TreeGuide {
  readonly parent: TreeGuide | null;
  readonly continuing: boolean;
}

/** Connectors represent *ancestors which have following siblings*.
 * A depth-one child has no ancestor-guide slot; a depth-two grandchild has
 * one. Stop at the root marker and bound the DOM to a local visual budget. */
export function outlineGuideSegments(path: TreeGuide | null, limit = 32): boolean[] {
  const result: boolean[] = [];
  let cursor = path;
  while (cursor?.parent && result.length < limit) {
    result.push(cursor.continuing);
    cursor = cursor.parent;
  }
  return result.reverse();
}

export interface OutlineRow {
  row: ProcessRow;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
  childCount?: number;
  /** Whether each ancestor has a following sibling; used for tree guide rails. */
  guides?: TreeGuide | null;
  lastSibling?: boolean;
}

/** Confirm a same-roster parent candidate precedes the child. Windows FILETIME
 * is 64-bit and must be compared as decimal TEXT: Number would lose precision.
 * Portable/old snapshots retain the established second-level check. */
export function precedesChild(parent: ProcessRow, child: ProcessRow): boolean {
  if (parent.pid === child.pid || parent.startedAt > child.startedAt) return false;
  if (parent.creationTicks && child.creationTicks) {
    const a = parent.creationTicks, b = child.creationTicks;
    return a.length < b.length || (a.length === b.length && a <= b);
  }
  return true;
}

/**
 * Canonical parent links shared by the process tree and additive resource
 * rollups. Each child has at most one parent. A functional-graph cycle is
 * broken at the numerically smallest PID, independent of sort order.
 *
 * Uses linear iterative walks, not recursive traversal: 20k-long chains
 * cannot overflow a JS stack and corrupt cycles cannot hide processes.
 */
export function canonicalProcessParentIndices(ordered: readonly ProcessRow[]): Int32Array {
  const n = ordered.length;
  const byPid = new Map<number, number>();
  for (let i = 0; i < n; i++) byPid.set(ordered[i].pid, i);
  const parent = new Int32Array(n);
  parent.fill(-1);
  for (let i = 0; i < n; i++) {
    const candidate = ordered[i].parentPid == null ? undefined : byPid.get(ordered[i].parentPid!);
    if (candidate !== undefined && candidate !== i &&
        precedesChild(ordered[candidate], ordered[i])) parent[i] = candidate;
  }
  const color = new Uint8Array(n);
  for (let origin = 0; origin < n; origin++) {
    if (color[origin]) continue;
    const walked: number[] = [];
    let cursor = origin;
    while (cursor !== -1 && color[cursor] === 0) {
      color[cursor] = 1;
      walked.push(cursor);
      cursor = parent[cursor];
    }
    if (cursor !== -1 && color[cursor] === 1) {
      let cut = cursor;
      let current = parent[cursor];
      while (current !== cursor) {
        if (ordered[current].pid < ordered[cut].pid) cut = current;
        current = parent[current];
      }
      parent[cut] = -1;
    }
    for (const node of walked) color[node] = 2;
  }
  return parent;
}

/**
 * Process Explorer-style preorder. Input order defines sibling sort order;
 * the caller may sort by CPU, memory, name, etc. without flattening ancestry.
 * PID reuse is avoided by verifying that the parent is not younger than child.
 * An iterative visited traversal safely handles broken/cyclic parent data.
 */
export function flattenProcessTree(
  ordered: readonly ProcessRow[],
  collapsed: ReadonlySet<string>,
): OutlineRow[] {
  const parents = canonicalProcessParentIndices(ordered);
  const children = new Map<number, ProcessRow[]>();
  const roots: ProcessRow[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const row = ordered[i];
    const parentIndex = parents[i];
    if (parentIndex < 0) {
      roots.push(row);
      continue;
    }
    const parentPid = ordered[parentIndex].pid;
    const siblings = children.get(parentPid);
    if (siblings) siblings.push(row);
    else children.set(parentPid, [row]);
  }

  const visited = new Set<number>();
  // Suppressed children of collapsed nodes must NOT resurface as fake roots.
  const suppressed = new Set<number>();
  const result: OutlineRow[] = [];
  const hideDescendants = (pid: number) => {
    const pending = [...(children.get(pid) ?? [])];
    while (pending.length) {
      const child = pending.pop()!;
      if (suppressed.has(child.pid) || visited.has(child.pid)) continue;
      suppressed.add(child.pid);
      pending.push(...(children.get(child.pid) ?? []));
    }
  };
  function visit(root: ProcessRow) {
    const stack: Array<{ row: ProcessRow; depth: number; guides: TreeGuide | null; last: boolean }> = [
      { row: root, depth: 0, guides: null, last: true },
    ];
    while (stack.length) {
      const { row, depth, guides, last } = stack.pop()!;
      if (visited.has(row.pid) || suppressed.has(row.pid)) continue;
      visited.add(row.pid);
      const descendants = children.get(row.pid);
      const hasChildren = !!descendants?.length;
      const expanded = !collapsed.has(processKey(row));
      result.push({ row, depth, hasChildren, expanded, childCount: descendants?.length ?? 0,
        guides, lastSibling: last });
      if (expanded && descendants) {
        for (let i = descendants.length - 1; i >= 0; i--) {
          stack.push({ row: descendants[i], depth: depth + 1,
            guides: { parent: guides, continuing: !last },
            last: i === descendants.length - 1 });
        }
      } else if (!expanded && descendants) {
        hideDescendants(row.pid);
      }
    }
  }
  for (const root of roots) visit(root);
  // Corrupt cyclical relationships have no root. Still display each process,
  // rather than silently hiding critical processes from the operator.
  for (const row of ordered) {
    if (!visited.has(row.pid) && !suppressed.has(row.pid)) visit(row);
  }
  return result;
}

/** Keep ancestry visible when searching a process tree. */
export function includeAncestors(
  ordered: readonly ProcessRow[],
  matches: readonly ProcessRow[],
): ProcessRow[] {
  const byPid = new Map<number, number>();
  for (let i = 0; i < ordered.length; i++) byPid.set(ordered[i].pid, i);
  const parents = canonicalProcessParentIndices(ordered);
  const included = new Uint8Array(ordered.length);
  for (const match of matches) {
    let current = byPid.get(match.pid) ?? -1;
    // A stale query result must not match a recycled PID in the new roster.
    if (current >= 0 && ordered[current].startedAt !== match.startedAt) continue;
    if (current >= 0 && ordered[current].creationTicks && match.creationTicks &&
        ordered[current].creationTicks !== match.creationTicks) continue;
    while (current >= 0 && !included[current]) {
      included[current]=1;
      current = parents[current];
    }
  }
  // The native roster is PID-unique. Preserve the old last-PID semantics
  // for malformed external/fixture rosters rather than silently changing it.
  return byPid.size===ordered.length?ordered.filter((_,index)=>included[index]!==0):ordered.filter(row=>included[byPid.get(row.pid)!]!==0);
}
