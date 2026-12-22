import type { ProcessRow } from "./processes.ts";
import { canonicalProcessParentIndices } from "./process-tree.ts";

/**
 * Additive PID-ancestry rollups built from the ENTIRE sampled roster.
 * O(n) time + space, including deep chains and corrupt parent cycles.
 *
 * These are parent-PID subtrees, NOT Task Manager app groups. Private resident
 * bytes may be summed across distinct PIDs; total working sets must not be
 * summed (shared pages would be double-counted).
 */
export interface ProcessSubtreeTotals {
  /** Machine-normalized time-based CPU%; null when any member is unmeasured. */
  cpu: number | null;
  /** Null if private bytes are unavailable, invalid, imprecise, or non-additive. */
  memory: number | null;
  /** Number of process identities in this subtree, including the root. */
  processes: number;
  unmeasuredCpu: number;
}

export function buildProcessSubtreeTotals(
  rows: readonly ProcessRow[], privateMemory = true,
): ReadonlyMap<number, ProcessSubtreeTotals> {
  const n = rows.length;
  // Exactly the same canonical parent links as the visual process tree.
  // Sorting the table cannot alter subtree ownership or cycle breaks.
  const parent = canonicalProcessParentIndices(rows);

  const pending = new Int32Array(n);
  const sumCpu = new Float64Array(n);
  // Portable/system fallback uses a non-additive working set. Avoid even
  // allocating memory rollup buffers when the caller forbids memory totals.
  const sumMemory = privateMemory ? new Float64Array(n) : null;
  const counts = new Uint32Array(n);
  const missing = new Uint32Array(n);
  // Unknown descendant memory must not silently become zero bytes.
  // Binary validity is sufficient; 20k processes need only 20 KiB here.
  const missingMemory = privateMemory ? new Uint8Array(n) : null;
  for (let i = 0; i < n; i++) {
    const row = rows[i];
    counts[i] = 1;
    if (row.cpuReady === false || !Number.isFinite(row.cpu) || row.cpu < 0) {
      missing[i] = 1;
    } else {
      sumCpu[i] = row.cpu;
    }
    if (sumMemory && missingMemory) {
      if (Number.isSafeInteger(row.memory) && row.memory >= 0) {
        sumMemory[i] = row.memory;
      } else {
        missingMemory[i] = 1;
      }
    }
    if (parent[i] !== -1) pending[parent[i]]++;
  }

  const queue = new Int32Array(n);
  let tail = 0;
  let head = 0;
  for (let i = 0; i < n; i++) if (pending[i] === 0) queue[tail++] = i;
  while (head < tail) {
    const node = queue[head++];
    const ancestor = parent[node];
    if (ancestor === -1) continue;
    sumCpu[ancestor] += sumCpu[node];
    if (sumMemory && missingMemory) {
      sumMemory[ancestor] += sumMemory[node];
      missingMemory[ancestor] |= missingMemory[node];
      // Doubles cannot represent every integer byte above MAX_SAFE_INTEGER.
      if (!Number.isSafeInteger(sumMemory[ancestor])) missingMemory[ancestor] = 1;
    }
    // A malformed but finite CPU value could otherwise overflow when enough
    // descendants are summed. Missing CPU is already propagated separately.
    if (!Number.isFinite(sumCpu[ancestor])) missing[ancestor] = 1;
    counts[ancestor] += counts[node];
    missing[ancestor] += missing[node];
    if (--pending[ancestor] === 0) queue[tail++] = ancestor;
  }

  const result = new Map<number, ProcessSubtreeTotals>();
  for (let i = 0; i < n; i++) {
    result.set(rows[i].pid, {
      cpu: missing[i] ? null : sumCpu[i],
      memory: sumMemory && missingMemory && !missingMemory[i] ? sumMemory[i] : null,
      processes: counts[i],
      unmeasuredCpu: missing[i],
    });
  }
  return result;
}

/** Only clone/enrich when a subtree column or sort order actually needs it. */
export function withProcessSubtreeMetrics(rows: readonly ProcessRow[], privateMemory = true): ProcessRow[] {
  const totals = buildProcessSubtreeTotals(rows, privateMemory);
  return rows.map(row => {
    const value = totals.get(row.pid)!;
    return {
      ...row,
      treeCpu: value.cpu,
      treeMemory: value.memory,
      treeProcessCount: value.processes,
      treeUnmeasuredCpu: value.unmeasuredCpu,
    };
  });
}
