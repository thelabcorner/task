import type { ProcessRow, Snapshot } from "./processes";
import { processKey } from "./processes.ts";


/**
 * Structural-sharing snapshot reconciliation.
 *
 * OS telemetry arrives as newly deserialized objects. Retain the exact
 * reference for identical processes so React.memo can bypass DOM work,
 * without mutating snapshots, using timers, or retaining terminated PIDs.
 *
 * Complexity: O(n) time; O(n) ephemeral key index; bounded storage by the
 * latest published snapshot. Incremental IPC/delta transport is a separate
 * future optimization and MUST NOT be claimed by this module.
 */
export function reconcileSnapshot(previous: Snapshot | null, incoming: Snapshot): Snapshot {
  if (!previous || previous.rows.length === 0 || incoming.rows.length === 0) return incoming;
  // PID is unique within one Windows process snapshot. Numeric keys avoid
  // allocating one composite-string key per process each sampling interval.
  // Creation time is explicitly compared below to reject PID reuse.
  const old = new Map<number, ProcessRow>();
  for (const row of previous.rows) old.set(row.pid, row);
  let reused = 0;
  const rows = incoming.rows.map(row => {
    const prior = old.get(row.pid);
    // Hot path: direct shape-stable field comparisons, no per-row closures
    // or dynamic field-name lookups. Preserve references only for exact data.
    if (!prior || prior.startedAt !== row.startedAt ||
      prior.name !== row.name || prior.creationTicks !== row.creationTicks || prior.parentPid !== row.parentPid ||
      prior.executable !== row.executable ||
         prior.cpu !== row.cpu || prior.cpuReady !== row.cpuReady ||
          prior.cycleCpu !== row.cycleCpu || prior.cpuTimeMs !== row.cpuTimeMs ||
          prior.memory !== row.memory ||
       prior.workingSet !== row.workingSet ||
      prior.virtualMemory !== row.virtualMemory ||
      prior.readBytesPerSec !== row.readBytesPerSec ||
      prior.writtenBytesPerSec !== row.writtenBytesPerSec ||
       prior.readBytesTotal !== row.readBytesTotal ||
       prior.writtenBytesTotal !== row.writtenBytesTotal ||
       prior.threadCount !== row.threadCount ||
       prior.handleCount !== row.handleCount ||
       prior.basePriority !== row.basePriority ||
       prior.sessionId !== row.sessionId ||
       prior.pageFaults !== row.pageFaults ||
       prior.peakWorkingSet !== row.peakWorkingSet ||
       prior.peakVirtualMemory !== row.peakVirtualMemory) return row;
    reused++;
    return prior;
  });
  // Preserve the same row array if the content and order did not change.
  // Still publish the new sequence/time/counters so freshness stays honest.
  const identicalOrder = reused === rows.length &&
    previous.rows.length === rows.length &&
    rows.every((row, index) => row === previous.rows[index]);
  return { ...incoming, rows: identicalOrder ? previous.rows : rows };
}

/**
 * Lookup by PID+creation time instead of repeatedly scanning every row for
 * inspector and potentially destructive operations. A new catalog is built
 * at the same time a new snapshot is published and holds no stale records.
 */
export function indexSnapshot(rows: readonly ProcessRow[]): ReadonlyMap<string, ProcessRow> {
  const map = new Map<string, ProcessRow>();
  for (const row of rows) map.set(processKey(row), row);
  return map;
}
