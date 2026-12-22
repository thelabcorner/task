/** Shared, pure column ordering used by Processes and Services. */
export function moveTableColumn<K extends string>(columns: readonly K[], key: K, index: number): K[] {
  if (!columns.includes(key) || !Number.isInteger(index)) return [...columns];
  const remaining = columns.filter(column => column !== key);
  remaining.splice(Math.max(0, Math.min(remaining.length, index)), 0, key);
  return remaining;
}

/** Keep a complete order for hidden columns while placing currently visible ones first. */
export function normalizeTableColumnOrder<K extends string>(
  raw: unknown,
  allColumns: readonly K[],
  leading: readonly K[] = [],
): K[] {
  const known = new Set(allColumns);
  const result: K[] = [];
  const seen = new Set<K>();
  const append = (values: readonly unknown[]) => {
    for (const value of values) {
      if (typeof value === "string" && known.has(value as K) && !seen.has(value as K)) {
        seen.add(value as K);
        result.push(value as K);
      }
    }
  };
  if (Array.isArray(raw) && raw.length <= 128) append(raw);
  append(leading);
  append(allColumns);
  return result;
}

/** Insert a newly visible column according to its remembered position in the full order. */
export function insertTableColumnByOrder<K extends string>(
  columns: readonly K[], key: K, order: readonly K[],
): K[] {
  if (columns.includes(key)) return [...columns];
  const keyIndex = order.indexOf(key);
  const index = keyIndex < 0
    ? columns.length
    : columns.findIndex(column => {
      const columnIndex = order.indexOf(column);
      return columnIndex >= 0 && columnIndex > keyIndex;
    });
  const result = [...columns];
  result.splice(index < 0 ? result.length : index, 0, key);
  return result;
}

/** Reorder only the visible slots in a full order, leaving hidden columns in place. */
export function reorderVisibleColumnSlots<K extends string>(
  order: readonly K[], previousVisible: readonly K[], nextVisible: readonly K[],
): K[] {
  const previousSet = new Set(previousVisible);
  if (previousVisible.length !== nextVisible.length ||
      nextVisible.some(column => !previousSet.has(column))) return [...order];
  let nextIndex = 0;
  return order.map(column => previousSet.has(column) ? nextVisible[nextIndex++] : column);
}

export function isSingleColumnVisibilityChange<K extends string>(
  previous: readonly K[], next: readonly K[],
): boolean {
  if (Math.abs(previous.length - next.length) !== 1) return false;
  const previousSet = new Set(previous);
  const nextSet = new Set(next);
  const smaller = previous.length < next.length ? previousSet : nextSet;
  const larger = previous.length < next.length ? nextSet : previousSet;
  let differences = 0;
  for (const column of larger) if (!smaller.has(column)) differences++;
  return differences === 1;
}

/** Final drop slot from header centers; never assumes uniform column widths. */
export function columnInsertionIndex(source: number, centers: readonly number[], pointerX: number): number {
  if (source < 0 || source >= centers.length || !Number.isFinite(pointerX)) return source;
  let boundary = 0;
  while (boundary < centers.length && pointerX >= centers[boundary]) boundary++;
  return Math.max(0, Math.min(centers.length - 1, boundary - (source < boundary ? 1 : 0)));
}
