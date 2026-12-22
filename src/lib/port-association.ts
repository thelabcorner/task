/** Joining live socket owners to processes by PID alone is not safe: PIDs recycle.
 * TCP IP Helper itself has no process creation token, so Task associates only
 * when the Windows creation timestamp observed during enumeration matches. */
export function portsForProcess<T extends { pid: number; startedAt: number | null }>(
  entries: readonly T[], process: { pid: number; startedAt: number },
): T[] {
  return entries.filter(port => port.pid === process.pid && port.startedAt === process.startedAt);
}

/** Browser actions are exposed only for an HTML-classified listener owned by
 * this exact process generation. An unchecked port or recycled PID must never
 * acquire an Open in browser action. The backend re-verifies ownership again
 * immediately before opening the default browser. */
export function htmlPortsForProcess<T extends {
  pid: number; startedAt: number | null; port: number;
  http: {state: string; url: string} | null;
}>(entries: readonly T[], process: {pid: number; startedAt: number}): T[] {
  return portsForProcess(entries,process)
    .filter(entry => entry.http?.state === "html" && !!entry.http.url)
    .sort((a,b) => a.port-b.port);
}
