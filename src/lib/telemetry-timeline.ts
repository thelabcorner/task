/**
 * Shared telemetry timeline: ONE time camera for the Performance and Hardware
 * tabs plus bounded, on-demand Flight Recorder range channels.
 *
 * - The viewport survives tab switches (investigate CPU at 14:32, switch to
 *   Hardware, temperatures at 14:32 are already on screen). App restart is
 *   always live; only the zoom span persists.
 * - Range channels fetch `get_graph_range` only for the part of the visible
 *   window (plus prefetch padding) that is older than the live in-memory
 *   rings. Nothing polls while detached; requests are single-flight per
 *   channel, chunked, cancelled by suspension, and memory is pruned.
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { nativeRuntime } from "../hooks/use-monitor";
import { isTaskSuspended } from "./window-activity";
import { clampSpan, createTimeViewport, type ViewportFrame, type ViewportSnapshot } from "./time-viewport";
import {
  addCoverage, clipCoverage, mergeGraphFrames, missingIntervals, pruneGraphFrames,
  type CoverageInterval, type GraphFrame, type GraphRangeGap,
} from "./recorder-graph-merge";

const SPAN_KEY = "task.timeline.spanMs";
const MAX_REQUEST_MS = 60 * 60 * 1000;
const MIN_MISSING_MS = 1500;
const MAX_FRAMES = 9000;
const STATUS_PERIOD_MS = 30_000;
const PREFETCH_BEHIND = 0.5;
const PREFETCH_AHEAD = 1;

function readSpan(): number {
  try {
    const stored = Number(localStorage.getItem(SPAN_KEY));
    if (Number.isFinite(stored) && stored > 0) return clampSpan(stored);
    // First run after the 60|90 s presets: carry the old Performance choice.
    const legacy = localStorage.getItem("task.perf.span");
    return legacy === "90" ? 90_000 : 60_000;
  } catch { return 60_000; }
}

export const telemetryTimeline = createTimeViewport({
  spanMs: typeof localStorage === "undefined" ? 60_000 : readSpan(),
  onSpanChange: spanMs => { try { localStorage.setItem(SPAN_KEY, String(spanMs)); } catch { /* private mode */ } },
});

/** Coarse viewport state for React: live flips, settle and span changes only. */
export function useTimeline(): ViewportSnapshot {
  return useSyncExternalStore(telemetryTimeline.subscribe, telemetryTimeline.snapshot, telemetryTimeline.snapshot);
}

/** Right edge of the viewed window for drawing and stats: `null` = each series' own newest. */
export const viewEnd = (snapshot: ViewportSnapshot): number | undefined =>
  snapshot.live ? undefined : snapshot.endAt ?? undefined;

// ------------------------------------------------------- recorder retention

type RetentionState = { oldestAt: number | null; recorderAvailable: boolean | null };
let retention: RetentionState = { oldestAt: null, recorderAvailable: null };
let retentionTimer: number | undefined;
let retentionReaders = 0;
const retentionListeners = new Set<() => void>();

async function refreshRetention() {
  if (!nativeRuntime || isTaskSuspended()) return;
  try {
    const status = await invoke<{ oldestAt: number | null }>("get_pcodec_recorder_status");
    retention = { oldestAt: status.oldestAt ?? null, recorderAvailable: true };
  } catch {
    retention = { oldestAt: null, recorderAvailable: false };
  }
  for (const listener of retentionListeners) listener();
}
function retainRetention() {
  if (++retentionReaders === 1) {
    void refreshRetention();
    retentionTimer = window.setInterval(() => void refreshRetention(), STATUS_PERIOD_MS);
  }
  return () => {
    if (--retentionReaders === 0) window.clearInterval(retentionTimer);
  };
}
export function useRecorderRetention(): RetentionState {
  useEffect(retainRetention, []);
  return useSyncExternalStore(
    listener => { retentionListeners.add(listener); return () => { retentionListeners.delete(listener); }; },
    () => retention, () => retention);
}

// ----------------------------------------------------------- range channels

export type RangeSpec = {
  includeSystem: boolean;
  includeLogical: boolean;
  includeEvidence: boolean;
  hardwareSensorIds: readonly string[];
};
export type RangeState = Readonly<{
  frames: readonly GraphFrame[];
  /** Spans the recorder has answered for (absence inside = genuinely not recorded). */
  coverage: readonly CoverageInterval[];
  gaps: readonly GraphRangeGap[];
  loading: boolean;
  /** Missing interval currently being requested, for the "not loaded" overlay. */
  pending: CoverageInterval | null;
  pendingSince?: number;
  error: string | null;
  recorderAvailable: boolean | null;
}>;
type RangeResponse = {
  frames: GraphFrame[]; gaps: GraphRangeGap[];
  coveredFrom: number; coveredTo: number; truncated: boolean; recorderAvailable: boolean;
};

const EMPTY_RANGE: RangeState = {
  frames: [], coverage: [], gaps: [], loading: false, pending: null, error: null, recorderAvailable: null,
};

function createChannel(spec: RangeSpec) {
  let state: RangeState = EMPTY_RANGE;
  let need: CoverageInterval | null = null;
  let serial = 0;
  let inFlight = false;
  let failed: CoverageInterval | null = null;
  const listeners = new Set<() => void>();
  const publish = (patch: Partial<RangeState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  async function pump() {
    if (inFlight || !need || !nativeRuntime || isTaskSuspended()) return;
    const [from, to] = need;
    const missing = missingIntervals(failed ? addCoverage(state.coverage, failed) : state.coverage, from, to, MIN_MISSING_MS);
    if (!missing.length) return;
    // Newest-first: the part nearest the viewed right edge loads first.
    const [a, b] = missing[missing.length - 1];
    const startAt = Math.max(a, b - MAX_REQUEST_MS);
    // Never extend an old historical request to now: it can exceed the native
    // span limit and silently turn a small historical read into a huge query.
    const endAt = b;
    const ticket = ++serial;
    inFlight = true;
    publish({ loading: true, pending: [startAt, b], pendingSince: performance.now() });
    try {
      const range = await invoke<RangeResponse>("get_graph_range", { request: {
        startAt: Math.floor(startAt), endAt: Math.ceil(endAt), limit: 7200,
        includeSystem: spec.includeSystem, includeLogical: spec.includeLogical,
        includeEvidence: spec.includeEvidence, hardwareSensorIds: spec.hardwareSensorIds,
      } });
      if (ticket !== serial) return;
      let frames = mergeGraphFrames(state.frames, range.frames);
      // The answered span: requested window, or the honest part of it.
      const answered: CoverageInterval = range.truncated
        ? [Math.max(startAt, range.coveredFrom), Math.min(endAt, range.coveredTo)]
        : [startAt, endAt];
      let coverage = addCoverage(state.coverage, answered);
      if (range.truncated && answered[0] >= answered[1]) {
        // No usable coverage is not evidence of absence. Suppress retries
        // for this failed interval without polluting the coverage ledger.
        failed = [startAt, endAt];
      }
      let gaps = mergeGaps(state.gaps, range.gaps ?? []);
      if (frames.length > MAX_FRAMES && need) {
        const span = need[1] - need[0];
        const keepFrom = need[0] - span, keepTo = need[1] + span;
        frames = pruneGraphFrames(frames, keepFrom, keepTo);
        coverage = clipCoverage(coverage, keepFrom, keepTo);
        gaps = gaps.filter(gap => gap.endAt >= keepFrom && gap.startAt <= keepTo);
      }
      publish({ frames, coverage, gaps, error: failed ? "Recorder range incomplete" : null, recorderAvailable: range.recorderAvailable });
    } catch (error) {
      if (ticket !== serial) return;
      // Mark as answered (with an error) so a failing backend is not hammered;
      // the overlay shows "Couldn't load" until the user scrolls elsewhere.
      failed = [startAt, endAt];
      publish({ error: String(error) });
    } finally {
      if (ticket === serial) {
        inFlight = false;
        publish({ loading: false, pending: null });
        if (!failed) queueMicrotask(() => void pump());
      }
    }
  }
  return {
    get: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    ensure(from: number, to: number) {
      if (!(to > from)) return;
      if (failed && (to <= failed[0] || from >= failed[1])) { failed = null; publish({ error: null }); }
      need = [Math.floor(from), Math.ceil(to)];
      if (failed) return;
      void pump();
    },
    idle() { need = null; },
    /** Retry a failed span on explicit request. */
    retry() {
      if (!need) return;
      failed = null;
      publish({ error: null });
      void pump();
    },
    cancel() { serial++; inFlight = false; if (state.loading) publish({ loading: false, pending: null }); },
  };
}
type Channel = ReturnType<typeof createChannel>;

function mergeGaps(a: readonly GraphRangeGap[], b: readonly GraphRangeGap[]): GraphRangeGap[] {
  if (!b.length) return a as GraphRangeGap[];
  const seen = new Map<string, GraphRangeGap>();
  for (const gap of [...a, ...b]) seen.set(gap.recordingSession + ":" + gap.startAt + ":" + gap.endAt, gap);
  return [...seen.values()].sort((x, y) => x.startAt - y.startAt);
}

const channels = new Map<string, Channel>();
function channelFor(spec: RangeSpec): Channel {
  const key = JSON.stringify([spec.includeSystem, spec.includeLogical, spec.includeEvidence,
    [...spec.hardwareSensorIds].sort()]);
  let channel = channels.get(key);
  if (!channel) {
    channel = createChannel(spec);
    channels.set(key, channel);
    // Bound memory: at most four projections stay cached.
    while (channels.size > 4) {
      const oldest = channels.keys().next().value as string;
      channels.get(oldest)?.cancel();
      channels.delete(oldest);
    }
  } else {
    channels.delete(key);
    channels.set(key, channel);
  }
  return channel;
}

/**
 * Keep the recorder range for the viewed window loaded. `liveOldestAt` is the
 * first sample of the live in-memory ring: only older time needs a request.
 * Reacts to the viewport per frame (throttled) so prefetch leads a pan.
 */
export function useRecorderRange(spec: RangeSpec, liveOldestAt: number | null, enabled = true): RangeState {
  const sensorsKey = spec.hardwareSensorIds.join("\u0000");
  const channel = useMemo(() => channelFor(spec),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [spec.includeSystem, spec.includeLogical, spec.includeEvidence, sensorsKey]);
  const state = useSyncExternalStore(channel.subscribe, channel.get, channel.get);
  useEffect(() => {
    if (!enabled || !nativeRuntime) return;
    let last = 0, trailing = 0;
    const evaluate = (frame: ViewportFrame) => {
      const span = frame.spanMs;
      const end = frame.live ? Date.now() : frame.endAt;
      const start = end - span;
      const ahead = frame.live ? 0 : span * PREFETCH_AHEAD;
      const ceiling = liveOldestAt ?? Date.now();
      if (frame.live && start >= ceiling) { channel.idle(); return; }
      const from = start - span * PREFETCH_BEHIND;
      const to = Math.min(end + ahead, ceiling);
      if (to > from) channel.ensure(from, to); else channel.idle();
    };
    const onFrame = (frame: ViewportFrame) => {
      const now = performance.now();
      window.clearTimeout(trailing);
      if (now - last >= 200) { last = now; evaluate(frame); }
      else trailing = window.setTimeout(() => { last = performance.now(); evaluate(telemetryTimeline.frame()); }, 200);
    };
    evaluate(telemetryTimeline.frame());
    const offFrame = telemetryTimeline.subscribeFrame(onFrame);
    const offCoarse = telemetryTimeline.subscribe(() => evaluate(telemetryTimeline.frame()));
    return () => { offFrame(); offCoarse(); window.clearTimeout(trailing); };
  }, [channel, enabled, liveOldestAt]);
  return state;
}

/**
 * Feed retention bounds to the shared viewport: the oldest retained sample is
 * the earlier of the recorder's oldest and the live ring's first sample.
 */
export function useTimelineBounds(liveOldestAt: number | null, liveNewestAt: number | null): void {
  const { oldestAt: recorderOldest, recorderAvailable } = useRecorderRetention();
  useEffect(() => {
    const candidates = [recorderOldest, liveOldestAt, recorderAvailable === null ? telemetryTimeline.bounds().oldestAt : null].filter((v): v is number =>
      typeof v === "number" && Number.isFinite(v) && v > 0);
    telemetryTimeline.setBounds({
      oldestAt: candidates.length ? Math.min(...candidates) : null,
      newestAt: liveNewestAt && Number.isFinite(liveNewestAt) ? liveNewestAt : null,
    });
  }, [recorderOldest, recorderAvailable, liveOldestAt, liveNewestAt]);
}

/** Spans the chart may describe as loaded: recorder coverage plus the live ring. */
export function loadedSpans(range: RangeState, liveOldestAt: number | null): CoverageInterval[] {
  const live: CoverageInterval | null = liveOldestAt ? [liveOldestAt, Number.MAX_SAFE_INTEGER] : null;
  return live ? addCoverage(range.coverage, live) : [...range.coverage];
}
