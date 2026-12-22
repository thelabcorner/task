/** Task Manager-style accumulated process execution, not process uptime.
 * Multiple active CPU threads can accrue more time than elapsed wall time. */
export function formatProcessCpuTime(milliseconds: number | null | undefined): string {
  if (typeof milliseconds !== "number" || !Number.isFinite(milliseconds) || milliseconds < 0)
    return "—";
  const totalSeconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const seconds = totalSeconds % 60;
  return String(hours).padStart(2,"0") + ":" +
    String(minutes).padStart(2,"0") + ":" + String(seconds).padStart(2,"0");
}
