/** View-local, stable colors for the bounded set of visible contributors.
 * Native history IDs are deliberately not reduced modulo the palette size:
 * that makes unrelated live processes collide every few identities. */
export const COMPOSITION_SERIES_COUNT = 12;

// Hues for the CSS palette slots. Opposing hues are placed beside one another
// in contributor order so neighboring new layers stay visually distinct.
const COLOR_HUES = [0, 180, 90, 270, 30, 210, 120, 300, 60, 240, 150, 330] as const;
const hueDistance = (a: number, b: number) => {
  const distance = Math.abs(a - b) % 360;
  return Math.min(distance, 360 - distance);
};

export interface CompositionColorState {
  byIdentity: Map<string, number>;
  active: Set<string>;
}

export const createCompositionColorState = (): CompositionColorState => ({
  byIdentity: new Map(),
  active: new Set(),
});

function keyOf(id: number | string): string {
  return typeof id + ":" + String(id);
}

function preferredColor(key: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % COMPOSITION_SERIES_COUNT;
}

/** Keep currently visible identities fixed across rank changes and allocate a
 * distinct palette slot to every newly visible series while slots remain.
 * The chart displays at most nine process/tree/name contributors, leaving
 * enough of the 12-color palette to avoid same-color neighboring layers.
 * Recent identities stay cached in a bounded 512-entry LRU. */
export function assignCompositionColors<T extends { id: number | string; colorIndex: number }>(
  contributors: readonly T[],
  state: CompositionColorState,
): T[] {
  const series = contributors.filter(item =>
    item.id !== "other" && item.id !== "unattributed");
  const nextActive = new Set(series.map(item => keyOf(item.id)));
  const assigned = new Map<string, number>();
  const used = new Set<number>();

  // Existing visible layers win their colors before newcomers are allocated.
  for (const item of series) {
    const key = keyOf(item.id);
    const prior = state.byIdentity.get(key);
    if (state.active.has(key) && prior !== undefined && !used.has(prior)) {
      assigned.set(key, prior);
      used.add(prior);
    }
  }

  for (let index = 0; index < series.length; index++) {
    const item = series[index];
    const key = keyOf(item.id);
    if (assigned.has(key)) continue;
    const prior = state.byIdentity.get(key);
    if (prior !== undefined && !used.has(prior)) {
      assigned.set(key, prior);
      used.add(prior);
      continue;
    }

    // A new identity takes the free hue that best separates it from its
    // already-assigned neighbors in the visible stack. Existing identities
    // keep their colors through rank changes.
    const preferred = preferredColor(key);
    let chosen = preferred;
    let bestDistance = -1;
    for (let step = 0; step < COMPOSITION_SERIES_COUNT; step++) {
      const candidate = (preferred + step * 5) % COMPOSITION_SERIES_COUNT;
      if (used.has(candidate)) continue;
      let distance = 180;
      let hasNeighbor = false;
      for (const neighborIndex of [index - 1, index + 1]) {
        if (neighborIndex < 0 || neighborIndex >= series.length) continue;
        const neighborKey = keyOf(series[neighborIndex].id);
        const neighborColor = assigned.get(neighborKey);
        if (neighborColor === undefined) continue;
        distance = Math.min(distance, hueDistance(
          COLOR_HUES[candidate], COLOR_HUES[neighborColor],
        ));
        hasNeighbor = true;
      }
      const score = hasNeighbor ? distance : 180;
      if (score > bestDistance) {
        chosen = candidate;
        bestDistance = score;
      }
    }
    assigned.set(key, chosen);
    state.byIdentity.set(key, chosen);
    used.add(chosen);
  }

  // Preserve recently demoted identities so a short ranking change does not
  // change their color on return, while bounding long-running process churn.
  for (const key of nextActive) {
    const color = assigned.get(key);
    if (color !== undefined) {
      state.byIdentity.delete(key);
      state.byIdentity.set(key, color);
    }
  }
  while (state.byIdentity.size > 512) {
    const oldest = state.byIdentity.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    state.byIdentity.delete(oldest);
  }
  state.active = nextActive;

  return contributors.map(item => {
    const colorIndex = assigned.get(keyOf(item.id));
    return colorIndex === undefined || colorIndex === item.colorIndex
      ? item : { ...item, colorIndex };
  });
}
