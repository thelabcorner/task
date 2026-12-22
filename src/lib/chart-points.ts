/** Fixed-capacity chart time axis. Partial buffers anchor newest samples at
 *  the RIGHT (now), not to the left as if they were ancient history. */
export function historyX(index: number, count: number, width: number, capacity = 90): number {
  if (![index, count, width, capacity].every(Number.isFinite) ||
      count <= 0 || index < 0 || index >= count || width <= 0 || capacity < 2) return 0;
  const shown = Math.min(count, capacity);
  const position = capacity - shown + index - Math.max(0, count - capacity);
  return width * Math.max(0, Math.min(capacity - 1, position)) / (capacity - 1);
}