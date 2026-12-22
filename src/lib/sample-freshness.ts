/** Account for intentional frontend polling cadence before declaring a stale sample. */
export function isSampleDelayed(now: number, capturedAt: number | undefined, pollMs: number): boolean {
  if (!capturedAt || !Number.isFinite(capturedAt) || !Number.isFinite(now)) return false;
  const interval = Number.isFinite(pollMs) && pollMs > 0 ? pollMs : 1000;
  return now - capturedAt > Math.max(3500, 2 * interval + 1000);
}
