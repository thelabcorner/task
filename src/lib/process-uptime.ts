/** Windows system process uptime presentation. All times are UTC Unix seconds. */
export function uptimeSeconds(startedAt: number, nowMs: number): number | null {
  if (!Number.isFinite(startedAt) || !Number.isFinite(nowMs) || startedAt <= 0 || nowMs < 0) return null;
  const elapsed = Math.floor(nowMs / 1000) - Math.floor(startedAt);
  // Reject accidental future dates from clocks, JS stale-data artifacts.
  return elapsed < 0 ? null : elapsed;
}
export function formatUptime(seconds: number | null): string {
  if (seconds === null || !Number.isSafeInteger(seconds) || seconds < 0) return "Unavailable";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds % 86400 / 3600);
  const mins = Math.floor(seconds % 3600 / 60);
  const secs = seconds % 60;
  if (days) return `${days}d ${String(hours).padStart(2,"0")}h ${String(mins).padStart(2,"0")}m ${String(secs).padStart(2,"0")}s`;
  if (hours) return `${hours}h ${String(mins).padStart(2,"0")}m ${String(secs).padStart(2,"0")}s`;
  if (mins) return `${mins}m ${String(secs).padStart(2,"0")}s`;
  return `${seconds}s`;
}
