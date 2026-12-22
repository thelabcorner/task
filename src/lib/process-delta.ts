import type { ProcessRow, Snapshot } from "./processes";
import { reconcileSnapshot } from "./snapshot-index.ts";

/** Present busy-process accounting consistently even when a newer frontend
 * is attached to an older native binary that still publishes PID 0.
 * Keep the wire snapshot intact: its original order, count and PID 0 are
 * required to apply the old host's next sparse delta correctly. */
export function busyProcessSnapshot(snapshot: Snapshot): Snapshot {
  if (!snapshot.rows.some(row => row.pid === 0)) return snapshot;
  const rows = snapshot.rows.filter(row => row.pid !== 0);
  return {...snapshot, rows, processCount: rows.length};
}

/** Native sparse packet: [pid, versioned changed-fields mask, ...changed scalars].
 * Bit positions are part of the Rust/TS transport protocol. */
export type ProcessMetricTuple = [
  pid: number, mask: number, ...values: (number | boolean | null)[],
];
const METRIC_FIELDS = [
  "cpu", "cpuReady", "cycleCpu", "memory", "workingSet",
  "virtualMemory", "readBytesPerSec", "writtenBytesPerSec",
  "readBytesTotal", "writtenBytesTotal", "threadCount",
  "handleCount", "basePriority", "sessionId", "pageFaults",
  "peakWorkingSet", "peakVirtualMemory", "cpuTimeMs",
] as const;
const OPTIONAL_METRICS = (1 << 2) | (1 << 4) | (0x7f << 10) | (1 << 17);
const LEGACY_SPARSE_FIELD_COUNT = 17;
export type ProcessEnvelope =
  | { kind: "full"; data: Snapshot }
  | { kind: "delta"; data: {
    /** Version 2 uses 17 sparse fields; v3 appends total CPU milliseconds. */
    schemaVersion?: number;
    baseSequence: number;
    snapshot: Snapshot;
    updated: ProcessMetricTuple[];
    added: ProcessRow[];
    removed: number[];
    order?: number[];
  }};
export class ProcessDeltaDesync extends Error {
  readonly code = "PROCESS_DELTA_DESYNC";
  constructor() {
    super("Process generation changed; resynchronizing full native snapshot");
    this.name = "ProcessDeltaDesync";
  }
}

/** A rejected delta is recoverable; a malformed full snapshot is not.
 * After three delta rejects without one successful delta, stop requesting
 * incremental packets and use the existing full-snapshot IPC compatibility
 * path. The native sampler remains available during this transition. */
export function classifyProcessDeltaFailure(cause: unknown, previousFailures: number):
  { failures: number; fallbackToFull: boolean } | null {
  // HMR may have replaced the constructor since an async invoke began.
  // Require BOTH the stable code and name for the cross-module case;
  // never classify an arbitrary native IPC error by matching its message.
  const typed = cause instanceof ProcessDeltaDesync ||
    (cause !== null && typeof cause === "object" &&
      "name" in cause && cause.name === "ProcessDeltaDesync" &&
      "code" in cause && cause.code === "PROCESS_DELTA_DESYNC");
  if (!typed) return null;
  const failures = Number.isSafeInteger(previousFailures) && previousFailures >= 0
    ? Math.min(3, previousFailures + 1) : 1;
  return { failures, fallbackToFull: failures >= 3 };
}
function changedMetrics(prior: ProcessRow, values: ProcessMetricTuple,
  fieldCount: number): ProcessRow {
  const allowedMask = (1 << fieldCount) - 1;
  if (!Array.isArray(values) || values.length < 3 || values[0] !== prior.pid ||
      !Number.isInteger(values[1]) || values[1] <= 0 ||
      (values[1] & ~allowedMask) !== 0) {
    throw new ProcessDeltaDesync();
  }
  const next: ProcessRow = { ...prior };
  const writable = next as unknown as Record<string, number | boolean | null>;
  const mask = values[1];
  let offset = 2;
  for (let index = 0; index < fieldCount; index++) {
    const bit = 1 << index;
    if (!(mask & bit)) continue;
    if (offset >= values.length) throw new ProcessDeltaDesync();
    const value = values[offset++];
    if (index === 1 ? typeof value !== "boolean"
        : value !== null ? typeof value !== "number" || !Number.isFinite(value)
        : (OPTIONAL_METRICS & bit) === 0) throw new ProcessDeltaDesync();
    writable[METRIC_FIELDS[index]] = value;
  }
  if (offset !== values.length) throw new ProcessDeltaDesync();
  return next;
}
/** Interpret the previous native binary's full 18-field tuple during HMR. */
function legacyMetrics(prior: ProcessRow, values: ProcessMetricTuple): ProcessRow {
  if (!Array.isArray(values) || values.length !== 18 || values[0] !== prior.pid)
    throw new ProcessDeltaDesync();
  const next: ProcessRow = { ...prior };
  const writable = next as unknown as Record<string, number | boolean | null>;
  for (let i = 0; i < LEGACY_SPARSE_FIELD_COUNT; i++) {
    const value = values[i + 1], bit = 1 << i;
    if (i === 1 ? typeof value !== "boolean"
        : value !== null ? typeof value !== "number" || !Number.isFinite(value)
        : (OPTIONAL_METRICS & bit) === 0) throw new ProcessDeltaDesync();
    writable[METRIC_FIELDS[i]] = value;
  }
  return next;
}
/** Never apply a delta on a missed or reordered base generation. */
export function applyProcessEnvelope(previous: Snapshot | null, envelope: ProcessEnvelope): Snapshot {
  if (envelope.kind === "full") {
    if (!envelope.data?.rows || !Array.isArray(envelope.data.rows)) throw new ProcessDeltaDesync();
    return reconcileSnapshot(previous, envelope.data);
  }
  if (envelope.kind !== "delta" || !previous ||
      previous.sequence !== envelope.data.baseSequence ||
      envelope.data.snapshot.sequence <= previous.sequence ||
      envelope.data.snapshot.rows.length !== 0) throw new ProcessDeltaDesync();

  const { updated, added, removed, order, snapshot } = envelope.data;
  const version = envelope.data.schemaVersion;
  if (version !== undefined && version !== 2 && version !== 3) throw new ProcessDeltaDesync();
  const decode = version === 3
    ? (row: ProcessRow, change: ProcessMetricTuple) => changedMetrics(row,change,METRIC_FIELDS.length)
    : version === 2
      ? (row: ProcessRow, change: ProcessMetricTuple) => changedMetrics(row,change,LEGACY_SPARSE_FIELD_COUNT)
      : legacyMetrics;
  if (snapshot.processCount !== (order?.length ?? previous.rows.length + added.length - removed.length)) {
    // Recycled PIDs are represented as additions without removals. The
    // slower ordered route below accounts for those replacements precisely.
    if (!order) throw new ProcessDeltaDesync();
  }
  // Hot path: the Rust producer traverses rows in unchanged native order.
  // Therefore patches are in matching row order whenever 'order' is absent.
  // No PID map, no hash buckets, no temporary change map, just one linear
  // traversal and allocations for genuinely changed React row objects.
  if (!order && !added.length && !removed.length) {
    let cursor = 0;
    const rows = updated.length ? new Array<ProcessRow>(previous.rows.length) : previous.rows;
    for (let i = 0; i < previous.rows.length; i++) {
      const old = previous.rows[i];
      const patch = updated[cursor];
      if (patch && patch[0] === old.pid) {
        rows[i] = decode(old, patch);
        cursor++;
      } else if (updated.length) {
        rows[i] = old;
      }
    }
    if (cursor !== updated.length || snapshot.processCount !== previous.rows.length)
      throw new ProcessDeltaDesync();
    return { ...snapshot, rows };
  }
  const rowsByPid = new Map<number, ProcessRow>();
  for (const row of previous.rows) {
    if (rowsByPid.has(row.pid)) throw new ProcessDeltaDesync();
    rowsByPid.set(row.pid, row);
  }
  for (const pid of removed) {
    if (!rowsByPid.delete(pid)) throw new ProcessDeltaDesync();
  }
  const changed = new Map<number, ProcessRow>();
  for (const row of added) {
    // May legitimately replace an exact PID that has new creation ticks.
    if (changed.has(row.pid)) throw new ProcessDeltaDesync();
    changed.set(row.pid, row);
    rowsByPid.set(row.pid, row);
  }
  for (const values of updated) {
    const pid = values[0];
    const original = rowsByPid.get(pid);
    if (!original || changed.has(pid)) throw new ProcessDeltaDesync();
    const next = decode(original, values);
    changed.set(pid, next);
    rowsByPid.set(pid, next);
  }
  let rows: ProcessRow[];
  if (order) {
    if (order.length !== rowsByPid.size) throw new ProcessDeltaDesync();
    rows = order.map(pid => {
      const row = rowsByPid.get(pid);
      if (!row) throw new ProcessDeltaDesync();
      return row;
    });
    if (new Set(order).size !== order.length) throw new ProcessDeltaDesync();
  } else {
    if (rowsByPid.size !== previous.rows.length || added.length || removed.length) {
      throw new ProcessDeltaDesync();
    }
    rows = changed.size
      ? previous.rows.map(prior => changed.get(prior.pid) ?? prior)
      : previous.rows;
  }
  if (snapshot.processCount !== rows.length) throw new ProcessDeltaDesync();
  return { ...snapshot, rows };
}
