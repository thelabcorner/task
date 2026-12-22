import { compareRows, type ProcessRow, type SortKey } from "./processes.ts";
import { compileProcessQuery } from "./process-query.ts";

export type ReorderMode = "stable" | "interval" | "live";
interface Key { pid: number; startedAt: number; creationTicks: string | null }
const keyFor = (row: ProcessRow): Key => ({
  pid: row.pid, startedAt: row.startedAt, creationTicks: row.creationTicks ?? null,
});
const matches = (key: Key, row: ProcessRow): boolean =>
  key.pid === row.pid && key.startedAt === row.startedAt &&
  key.creationTicks === (row.creationTicks ?? null);

export interface ViewOptions {
  /** Alternate domain-specific comparator without duplicating the view index.
   * Historical frames need unavailable-value ordering and aggregate I/O. */
  compare?: (a: ProcessRow, b: ProcessRow, key: SortKey, descending: boolean) => number;
  query: string;
  sortKey: SortKey;
  descending: boolean;
  reorder: ReorderMode;
  intervalMs: number;
  now: number;
  hold: boolean;
  epoch?: number;
}
export interface ViewResult {
  rows: ProcessRow[];
  error: string | null;
  reorders: number;
  held: boolean;
}

/**
 * Identity-indexed process ordering.
 *
 * Storage: numeric PID-keyed map per sample + stable [PID, creation time]
 * tokens. Avoid constructing and hashing thousands of concatenated key
 * strings every polling cycle. Membership and reconciliation are O(n);
 * sorting is O(n log n) only when a user or allowed deadline requests it.
 *
 * The row objects are always from the newest snapshot. A "held" order does
 * not hold stale CPU, memory, or I/O measurements. Returned arrays have no
 * expired or recycled process identities.
 */
export class ProcessViewIndex {
  private order: Key[] = [];
  private previousKey = "";
  private lastReorder = -Infinity;
  private reorders = 0;
  private lastQuery = "";
  private lastPredicate = compileProcessQuery("");
  private lastSample: readonly ProcessRow[] | null = null;
  private lastView: ProcessRow[] = [];

  reset(): void {
    this.order = [];
    this.previousKey = "";
    this.lastReorder = -Infinity;
    this.lastSample = null;
    this.lastView = [];
  }

  update(sample: readonly ProcessRow[], options: ViewOptions): ViewResult {
    if (this.lastQuery !== options.query) {
      this.lastQuery = options.query;
      this.lastPredicate = compileProcessQuery(options.query);
    }
    const config = options.sortKey + ":" + options.descending + ":" +
      options.query + ":" + (options.epoch ?? 0);
    const configChanged = config !== this.previousKey;
    const allowed = !options.hold && options.reorder !== "stable";
    const periodElapsed = options.reorder === "live" ||
      options.now - this.lastReorder >= Math.max(options.intervalMs, 250);
    const rerank = configChanged || this.order.length === 0 ||
      (allowed && periodElapsed);
    // Preserve whole-array identity when an unchanged sample is republished.
    if (!rerank && sample === this.lastSample) {
      return { rows: this.lastView, error: this.lastPredicate.error,
        reorders: this.reorders, held: options.hold || options.reorder === "stable" };
    }

    const { predicate, error } = this.lastPredicate;
    const lookup = new Map<number, ProcessRow>();
    for (const row of sample) {
      if (predicate(row)) lookup.set(row.pid, row);
    }

    let rows: ProcessRow[];
    if (rerank) {
      const sorted = Array.from(lookup.values());
      sorted.sort((a, b) => (options.compare ?? compareRows)(a, b, options.sortKey, options.descending));
      this.order = sorted.map(keyFor);
      rows = sorted;
      this.lastReorder = options.now;
      this.reorders++;
    } else {
      const kept: Key[] = [];
      rows = [];
      for (const id of this.order) {
        const candidate = lookup.get(id.pid);
        if (!candidate || !matches(id, candidate)) continue;
        kept.push(id);
        rows.push(candidate);
        lookup.delete(id.pid);
      }
      if (lookup.size) {
        const newcomers = Array.from(lookup.values());
        newcomers.sort((a, b) => (options.compare ?? compareRows)(a, b, options.sortKey, options.descending));
        for (const row of newcomers) {kept.push(keyFor(row));rows.push(row);}
      }
      this.order = kept;
    }

    // A new source array can contain the same visible immutable row objects.
    // Preserve the view identity so downstream topology/virtualization bail out.
    if(rows.length===this.lastView.length&&rows.every((row,i)=>row===this.lastView[i])) rows=this.lastView;
    this.lastSample = sample;
    this.lastView = rows;
    this.previousKey = config;
    return { rows, error, reorders: this.reorders,
      held: options.hold || options.reorder === "stable" };
  }
}
