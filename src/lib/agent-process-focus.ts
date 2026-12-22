import type { ProcessRow } from "./processes";

export type AgentProcessFocus = {
  pid: number;
  creationTicks: string;
};

export type AgentProcessFocusEvent = {
  requestId: number;
  view: "processes";
  focus: AgentProcessFocus;
  /**
   * Oldest native generation this focus may be applied against.
   *
   * Optional by contract: a missing (or zero/negative) floor means "no
   * generation requirement", NOT a malformed request. Treating absence as
   * malformed silently discarded the whole focus request - no selection, no
   * acknowledgment, and nothing for the bridge to reject - which is precisely
   * the `task_focus_process` stuck-pending failure. A present value that is not
   * a safe integer is still rejected, because that can only be a malformed epoch.
   */
  minimumSequence?: number;
};

type FocusSnapshot = { sequence: number; rows: readonly ProcessRow[] };
export type ProcessFocusResolution =
  | { state: "invalid" | "waiting" | "not_found"; row: null }
  | { state: "found"; row: ProcessRow };

// Never turn an agent-provided PID alone into a live selection. Wait until
// the renderer has observed at least the native generation that authorized
// the focus, then match exact 64-bit FILETIME text without JS number coercion.
export function resolveAgentProcessFocus(
  event: AgentProcessFocusEvent,
  snapshot: FocusSnapshot | null,
): ProcessFocusResolution {
  const floorPresent = event.minimumSequence !== undefined && event.minimumSequence !== null;
  if (!Number.isSafeInteger(event.requestId) || event.requestId <= 0
    || event.view !== "processes"
    || (floorPresent && !Number.isSafeInteger(event.minimumSequence))
    || !Number.isSafeInteger(event.focus?.pid) || event.focus.pid <= 4
    || typeof event.focus.creationTicks !== "string"
    || !/^\d{1,20}$/.test(event.focus.creationTicks)) {
    return { state: "invalid", row: null };
  }
  const minimumSequence = floorPresent ? Math.max(0, event.minimumSequence as number) : 0;
  if (!snapshot || snapshot.sequence < minimumSequence) {
    return { state: "waiting", row: null };
  }
  const row = snapshot.rows.find(row =>
    row.pid === event.focus.pid
    && row.creationTicks === event.focus.creationTicks,
  );
  return row ? { state: "found", row } : { state: "not_found", row: null };
}