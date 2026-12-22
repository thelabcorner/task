export type RecorderInspectionPoint = {
  capturedAt: number;
  sequence?: number;
  recordingSession?: string;
};

export type PerformanceInspectionPoint = RecorderInspectionPoint;

/** Chart timestamps may be from an independent device/PDH counter. Exact
 * recorder identity always uses the containing process frame's clock. */
export function inspectionPointForSample(
  index: number, observedAt: number,
  frameTimes?: readonly number[], sequences?: readonly number[],
  recordingSessions?: readonly (string|null)[],
): PerformanceInspectionPoint | null {
  const frameTime = frameTimes?.[index];
  const capturedAt = Math.round(frameTime ?? observedAt);
  if (!Number.isSafeInteger(capturedAt) || capturedAt <= 0) return null;
  const sequence = sequences?.[index], recordingSession = recordingSessions?.[index];
  return {capturedAt,
    ...(typeof recordingSession==="string" && recordingSession.length &&
      typeof sequence==="number" && Number.isSafeInteger(sequence) && sequence>0
      ? {recordingSession,sequence} : {})};
}

export type PerformanceCpuMetric = "time" | "utility";
export type PerformanceCpuMode = "overall" | "logical";

export type PerformanceReturnContext = PerformanceInspectionPoint & {
  requestId: number;
  resourceId: string;
  resourceName: string;
  /** Timeline span in seconds at the moment of inspection. */
  span: number;
  cpuMetric?: PerformanceCpuMetric;
  cpuMode?: PerformanceCpuMode;
  cpuFocus?: number | null;
};

export type PerformanceRecorderInspection = {
  requestId: number;
  resourceId: string;
  resourceName: string;
  point: PerformanceInspectionPoint;
  returnContext: PerformanceReturnContext;
};

let nextRequestId = 0;

/** Build a one-shot cross-view request. Exact identity is a session + sequence
 * pair; a sequence without its Pcodec epoch is intentionally reduced to time. */
export function createPerformanceRecorderInspection(input: {
  point: PerformanceInspectionPoint;
  resourceId: string;
  resourceName: string;
  /** Timeline span in seconds at the moment of inspection. */
  span: number;
  cpuMetric: PerformanceCpuMetric;
  cpuMode: PerformanceCpuMode;
  cpuFocus: number | null;
}): PerformanceRecorderInspection {
  const requestId = ++nextRequestId;
  const capturedAt = Math.round(input.point.capturedAt);
  const point: PerformanceInspectionPoint = { capturedAt };
  if (typeof input.point.recordingSession === "string" &&
      input.point.recordingSession.length > 0 &&
      Number.isSafeInteger(input.point.sequence) &&
      (input.point.sequence ?? 0) > 0) {
    point.recordingSession = input.point.recordingSession;
    point.sequence = input.point.sequence;
  }
  const returnContext: PerformanceReturnContext = {
    ...point,
    requestId,
    resourceId: input.resourceId,
    resourceName: input.resourceName,
    span: input.span,
    ...(input.resourceId==="cpu"?{
      cpuMetric:input.cpuMetric,cpuMode:input.cpuMode,cpuFocus:input.cpuFocus,
    }:{}),
  };
  return {
    requestId,
    resourceId: input.resourceId,
    resourceName: input.resourceName,
    point,
    returnContext,
  };
}

export type RecorderInspectionResolution<T> = {
  frame: T;
  match: "exact" | "time";
  deltaMs: number;
};
export type PerformanceInspectionResolution<T> = RecorderInspectionResolution<T>;

export function resolveRecorderHistoryInspection<
  T extends { sequence: number; capturedAt: number; recordingSession?: string }
>(
  frames: readonly T[],
  point: RecorderInspectionPoint,
): RecorderInspectionResolution<T> | null {
  if (!frames.length || !Number.isSafeInteger(point.capturedAt) ||
      point.capturedAt <= 0) return null;

  const hasExactIdentity = typeof point.recordingSession === "string" &&
    point.recordingSession.length > 0 &&
    Number.isSafeInteger(point.sequence) && (point.sequence ?? 0) > 0;
  if (hasExactIdentity) {
    const exact = frames.find(frame =>
      frame.recordingSession === point.recordingSession &&
      frame.sequence === point.sequence &&
      frame.capturedAt === point.capturedAt);
    if (exact) return { frame: exact, match: "exact", deltaMs: 0 };
  }

  let nearest: T | null = null;
  for (const frame of frames) {
    if (point.recordingSession &&
        frame.recordingSession !== point.recordingSession) continue;
    if (!Number.isFinite(frame.capturedAt)) continue;
    if (!nearest || Math.abs(frame.capturedAt - point.capturedAt) <
        Math.abs(nearest.capturedAt - point.capturedAt)) nearest = frame;
  }
  if (!nearest) return null;
  const deltaMs = Math.abs(nearest.capturedAt - point.capturedAt);
  return deltaMs <= 3500 ? { frame: nearest, match: "time", deltaMs } : null;
}

export function resolvePerformanceRecorderInspection<
  T extends { sequence: number; capturedAt: number; recordingSession?: string }
>(
  frames: readonly T[],
  point: PerformanceInspectionPoint,
): PerformanceInspectionResolution<T> | null {
  return resolveRecorderHistoryInspection(frames, point);
}
