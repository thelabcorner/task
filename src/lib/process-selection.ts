/** Process-table selection is keyed by PID + native creation identity, never PID alone.
 * Geometry is computed from the displayed/flattened rows by the table only for
 * explicit range gestures. Monitoring generations never rebuild selection ranges. */
export type ProcessSelectionState = {
  keys: ReadonlySet<string>;
  active: string | null;
  anchor: string | null;
};
export type ProcessSelectionGesture = {
  key: string;
  ctrl?: boolean;
  shift?: boolean;
  /** Inclusive range in currently displayed order. Empty when anchor is hidden. */
  range?: readonly string[];
};
export const EMPTY_PROCESS_SELECTION: ProcessSelectionState = {
  keys: new Set<string>(), active: null, anchor: null,
};

export function singleProcessSelection(key: string): ProcessSelectionState {
  return {keys: new Set([key]), active: key, anchor: key};
}

export function applyProcessSelection(
  current: ProcessSelectionState, gesture: ProcessSelectionGesture,
): ProcessSelectionState {
  const {key, ctrl = false, shift = false} = gesture;
  if (!shift && !ctrl) return singleProcessSelection(key);
  const next = new Set(current.keys);
  if (shift) {
    const range = gesture.range?.length ? gesture.range : [key];
    if (!ctrl) next.clear();
    for (const id of range) next.add(id);
    return {keys: next, active: key, anchor: current.anchor && range.includes(current.anchor)
      ? current.anchor : key};
  }
  if (next.has(key)) next.delete(key);
  else next.add(key);
  const active = next.has(key) ? key
    : current.active !== key && current.active && next.has(current.active) ? current.active
    : next.values().next().value ?? null;
  return {keys: next, active, anchor: key};
}

/** A collapsed subtree is NOT silently selected; only displayed rows count. */
export function visibleProcessRange(
  displayed: readonly string[], anchor: string | null, key: string,
): string[] {
  const end = displayed.indexOf(key);
  if (end < 0) return [];
  const start = anchor ? displayed.indexOf(anchor) : -1;
  return start < 0 ? [key] : displayed.slice(Math.min(start,end),Math.max(start,end)+1);
}

export function selectAllDisplayedProcesses(displayed: readonly string[]): ProcessSelectionState {
  const keys = new Set(displayed);
  const active = displayed[0] ?? null;
  return {keys, active, anchor: active};
}

/** Remove exited/replaced process identities without transferring to PID reuse. */
export function reconcileProcessSelection(
  current: ProcessSelectionState, liveKeys: ReadonlySet<string>,
): ProcessSelectionState {
  if (!current.keys.size) return current;
  let changed = false;
  const next = new Set<string>();
  for (const key of current.keys) {
    if (liveKeys.has(key)) next.add(key);
    else changed = true;
  }
  if (!changed) return current;
  const active = current.active && next.has(current.active) ? current.active
    : next.values().next().value ?? null;
  return {keys: next, active, anchor: current.anchor && next.has(current.anchor)
    ? current.anchor : active};
}
