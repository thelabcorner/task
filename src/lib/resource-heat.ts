/** A bounded *relative visual cue*, not an observed utilization percentage.
 *  Numeric cell text is always the measurement of record. */
export function heatAlpha(value: number, peak: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(peak) || value <= 0 || peak <= 0) return 0;
  return Math.round(Math.min(0.36, Math.sqrt(value / peak) * 0.29 + 0.025) * 1000) / 1000;
}