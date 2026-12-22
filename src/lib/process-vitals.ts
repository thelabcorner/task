/**
 * Pure helpers for the process inspector (docs/ui-workbench-v2.md section 6.1).
 * No React, no I/O: everything here is unit-tested in tests/process-vitals.test.mjs.
 */
import type { ProcessRow } from "./processes";

/** Ring of live samples for ONE process identity. Always replaced, never mutated. */
export interface VitalsSeries {
  key: string;
  /** Snapshot capture time (ms) per sample; strictly increasing. */
  at: number[];
  /** Percent. NaN = not measured (first observation), never zero. */
  cpu: number[];
  /** Private memory bytes. NaN when not finite. */
  memory: number[];
  /** Read + written bytes/s. NaN unless both attributions are finite. */
  io: number[];
}

export const VITALS_CAPACITY = 90;
/** The sparkline needs two real samples before a trend is honest. */
export const VITALS_MIN_SAMPLES = 2;

const finiteOr = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : Number.NaN;

/**
 * Append the sample for `row` captured at `capturedAt` (once per snapshot).
 * - same or older capturedAt for the same key: the very same series object
 * - different key (or no series): a fresh one-sample series
 * - cpuReady === false: cpu is NaN (not measured, not zero)
 */
export function appendVitals(
  series: VitalsSeries | null | undefined,
  key: string,
  row: Pick<ProcessRow, "cpu" | "cpuReady" | "memory" | "readBytesPerSec" | "writtenBytesPerSec">,
  capturedAt: number,
  capacity = VITALS_CAPACITY,
): VitalsSeries {
  const limit = Math.max(1, Math.floor(capacity) || VITALS_CAPACITY);
  const sameKey = !!series && series.key === key;
  if (sameKey && series.at.length > 0 && !(capturedAt > series.at[series.at.length - 1])) return series;
  const read = finiteOr(row.readBytesPerSec), written = finiteOr(row.writtenBytesPerSec);
  const sample = {
    at: capturedAt,
    cpu: row.cpuReady === false ? Number.NaN : finiteOr(row.cpu),
    memory: finiteOr(row.memory),
    io: Number.isFinite(read) && Number.isFinite(written) ? read + written : Number.NaN,
  };
  const base = sameKey ? series : { key, at: [], cpu: [], memory: [], io: [] } as VitalsSeries;
  const trim = Math.max(0, base.at.length + 1 - limit);
  return {
    key,
    at: [...base.at.slice(trim), sample.at],
    cpu: [...base.cpu.slice(trim), sample.cpu],
    memory: [...base.memory.slice(trim), sample.memory],
    io: [...base.io.slice(trim), sample.io],
  };
}

/** True once the series holds enough real samples to draw a trend. */
export const vitalsReady = (series: VitalsSeries | null | undefined, key: string): boolean =>
  !!series && series.key === key && series.at.length >= VITALS_MIN_SAMPLES;

/* ---------------- Parent / children (PID reuse safe) ---------------- */

export interface ProcessRelations {
  /** parentPid is unknown (null). */
  parentUnavailable: boolean;
  /** Live, identity-plausible parent; null when exited / reused / unknown. */
  parent: ProcessRow | null;
  /** Rows with parentPid === pid that started at or after this process. */
  children: ProcessRow[];
}

/**
 * One pass over the roster. The parent is the row with `pid === parentPid`
 * whose `startedAt` is not later than the child's: a later-started holder of
 * that PID is a reused PID, not the parent. Children must start at or after
 * the process, otherwise they belong to an earlier holder of this PID.
 */
export function resolveRelations(row: ProcessRow, allRows: readonly ProcessRow[]): ProcessRelations {
  const parentPid = row.parentPid;
  let parent: ProcessRow | null = null;
  const children: ProcessRow[] = [];
  for (const candidate of allRows) {
    if (candidate === row) continue;
    if (parentPid != null && candidate.pid === parentPid && candidate.pid !== row.pid
      && candidate.startedAt <= row.startedAt) parent = candidate;
    if (candidate.parentPid === row.pid && candidate.pid !== row.pid
      && candidate.startedAt >= row.startedAt) children.push(candidate);
  }
  return { parentUnavailable: parentPid == null, parent, children };
}

/* ---------------- Labels ---------------- */

/** Windows priority class code (GetPriorityClass) to a label. */
export function priorityClassLabel(value: number | null | undefined): string {
  switch (value) {
    case 0x40: return "Idle";
    case 0x4000: return "Below normal";
    case 0x20: return "Normal";
    case 0x8000: return "Above normal";
    case 0x80: return "High";
    case 0x100: return "Realtime";
    case null: case undefined: return "Unavailable";
    default: return "0x" + value.toString(16);
  }
}

/** Scheduler base priority (row.basePriority, 8 = normal) to a label; null when unmapped. */
export function basePriorityLabel(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value <= 4) return "Idle";
  if (value <= 6) return "Below normal";
  if (value === 7 || value === 8) return "Normal";
  if (value <= 10) return "Above normal";
  if (value <= 13) return "High";
  return "Realtime";
}

/** Base priority worth a chip: anything other than Normal. */
export function nonNormalPriority(value: number | null | undefined): string | null {
  const label = basePriorityLabel(value);
  return label && label !== "Normal" ? label : null;
}

/* ---------------- Multi-selection ---------------- */

export interface SelectionTotals {
  cpu: number;
  /** null when no selected row has a measured value. */
  memory: number | null;
  io: number | null;
  /** Rows whose CPU was not yet measured; the sum excludes them. */
  cpuUnmeasured: number;
}

export function sumSelection(rows: readonly ProcessRow[]): SelectionTotals {
  let cpu = 0, cpuUnmeasured = 0, memory = 0, io = 0, hasMemory = false, hasIo = false;
  for (const row of rows) {
    if (row.cpuReady === false || !Number.isFinite(row.cpu)) cpuUnmeasured++; else cpu += row.cpu;
    if (Number.isFinite(row.memory)) { memory += row.memory; hasMemory = true; }
    if (Number.isFinite(row.readBytesPerSec) && Number.isFinite(row.writtenBytesPerSec)) {
      io += row.readBytesPerSec + row.writtenBytesPerSec; hasIo = true;
    }
  }
  return { cpu, cpuUnmeasured, memory: hasMemory ? memory : null, io: hasIo ? io : null };
}
