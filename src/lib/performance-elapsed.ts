/** Human-readable elapsed time from actual OS capture timestamps. */
export function elapsedSampleLabel(capturedAt: number | undefined, now: number): string {
  if (!Number.isFinite(capturedAt) || !Number.isFinite(now)
    || capturedAt === undefined || capturedAt <= 0) return "Time unavailable";
  const seconds = Math.max(0,(now - capturedAt) / 1000);
  if (seconds < .5) return "just now";
  if (seconds < 10) return seconds.toFixed(1).replace(/\.0$/,"") + "s ago";
  if (seconds < 60) return Math.round(seconds) + "s ago";
  if (seconds < 3600) {
    const minutes=Math.floor(seconds/60);
    const remain=Math.floor(seconds%60);
    return minutes + "m" + (remain ? " " + remain + "s" : "") + " ago";
  }
  if (seconds < 86400) {
    const hours=Math.floor(seconds/3600);
    const minutes=Math.floor(seconds/60)%60;
    return hours + "h" + (minutes ? " " + minutes + "m" : "") + " ago";
  }
  return Math.floor(seconds / 86400) + "d ago";
}
