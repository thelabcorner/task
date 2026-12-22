import type { MonitorGraphHistory } from "./monitor-graph-hydration";
import type { RecorderProcessFocus } from "./flight-recorder-process-focus";
import type { RecorderInspectionPoint } from "./performance-recorder-handoff";

export type ProcessRecorderReturnContext = {
  requestId: number;
  processKey: string;
  snapshotSequence: number;
  scrollTop: number;
  scrollLeft: number;
};

export type ProcessRecorderInspection = {
  requestId: number;
  focus: RecorderProcessFocus;
  point: RecorderInspectionPoint;
  returnContext: ProcessRecorderReturnContext;
};

/** Attach a session only when the graph history contains this exact sampler point. */
export function recorderPointForSnapshot(
  snapshot: { sequence: number; capturedAt: number },
  history: Pick<MonitorGraphHistory, "sequences" | "capturedAt" | "recordingSessions">,
): RecorderInspectionPoint {
  const point: RecorderInspectionPoint = { capturedAt: snapshot.capturedAt };
  if (!Number.isSafeInteger(snapshot.sequence) || snapshot.sequence <= 0) return point;
  point.sequence = snapshot.sequence;

  const sequences = history.sequences ?? [];
  for (let index = sequences.length - 1; index >= 0; index--) {
    if (sequences[index] !== snapshot.sequence ||
        history.capturedAt[index] !== snapshot.capturedAt) continue;
    const session = history.recordingSessions?.[index];
    if (typeof session === "string" && session.length > 0)
      point.recordingSession = session;
    break;
  }
  return point;
}
