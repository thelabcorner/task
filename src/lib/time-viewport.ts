/**
 * Shared time camera for the Performance and Hardware graphs.
 *
 * One mutable controller, outside React, owns {live, endAt, spanMs} and the
 * pan physics. Canvases subscribe per animation frame and redraw directly;
 * React subscribes only to coarse transitions (live ⇄ history, settle, span).
 * Pointer, wheel and key handlers never set React state.
 *
 * Time model
 * - live: every chart anchors its right edge at its own newest observation
 *   (unchanged behaviour), and new samples scroll the graph.
 * - history: every chart shares one absolute wall-clock `endAt`. New samples
 *   never move the view; they append off-screen to the right.
 * The right edge is magnetic: panning or flinging back to "now" re-attaches.
 *
 * Pure: no DOM, no React. `now`, `raf`, `caf` and reduced-motion are
 * injectable so the physics can be stepped deterministically in tests.
 */

export const SPAN_MIN_MS = 10_000;
export const SPAN_MAX_MS = 2 * 60 * 60 * 1000;
export const SPAN_PRESETS_MS = [60_000, 300_000, 900_000, 3_600_000] as const;
export const DRAG_THRESHOLD_PX = 4;
export const MAGNET_PX = 12;
export const FRICTION_TAU_MS = 320;
export const V_STOP_PX_PER_MS = 0.05;
export const V_MAX_PX_PER_MS = 6;
export const VELOCITY_WINDOW_MS = 100;
export const RELEASE_STALE_MS = 60;
export const RUBBER_C = 0.55;
export const OVERSHOOT_MAX_RIGHT_PX = 48;
export const SPRING_MS = 280;
export const GLIDE_MS = 240;
export const KEY_GLIDE_MS = 120;
export const FLING_LIVE_PX_PER_MS = 0.3;
export const WHEEL_IDLE_MS = 120;
export const SNAP_PRESET_RATIO = 0.08;
export const SNAP_IDLE_MS = 150;
export const SETTLE_MS = 150;

export type ViewportMotion = "idle" | "drag" | "wheel" | "inertia" | "spring" | "glide";

/** Everything a chart needs to place time on its x axis this frame. */
export type ViewportFrame = {
  live: boolean;
  /** Absolute right-edge time while in history (and during glides). */
  endAt: number;
  spanMs: number;
  motion: ViewportMotion;
};

/** Stable snapshot for React (`useSyncExternalStore`). */
export type ViewportSnapshot = Readonly<{
  live: boolean;
  /** Right edge of the viewed window; null while live (each series anchors itself). */
  endAt: number | null;
  spanMs: number;
  /** True while a gesture or animation is in flight. */
  moving: boolean;
  /** Increments on every publish; cheap equality for memo deps. */
  version: number;
}>;

export type ViewportBounds = {
  /** Oldest retained observation (recorder status or in-memory ring). */
  oldestAt: number | null;
  /** Newest observation the visible tab has received. */
  newestAt: number | null;
};

/** Per-gesture geometry supplied by the chart that receives the input. */
export type GestureContext = {
  widthPx: number;
  /** The chart's current live right edge (its newest sample time). */
  anchorAt?: number;
};

export type TimeViewportOptions = {
  spanMs?: number;
  now?: () => number;
  raf?: (callback: (time: number) => void) => number;
  caf?: (handle: number) => void;
  reducedMotion?: () => boolean;
  onSpanChange?: (spanMs: number) => void;
};

// ---------------------------------------------------------------- pure math

export const clampSpan = (spanMs: number): number =>
  Number.isFinite(spanMs) ? Math.max(SPAN_MIN_MS, Math.min(SPAN_MAX_MS, Math.round(spanMs))) : SPAN_PRESETS_MS[0];

/** iOS-style resistance: displacement grows sub-linearly and never exceeds width/c. */
export function rubberBand(overshootPx: number, widthPx: number, c = RUBBER_C): number {
  if (!Number.isFinite(overshootPx) || overshootPx === 0 || widthPx <= 0) return 0;
  const d = Math.abs(overshootPx);
  const shown = (d * c * widthPx) / (widthPx + c * d);
  return Math.sign(overshootPx) * shown;
}

export const decayVelocity = (velocity: number, dtMs: number, tauMs = FRICTION_TAU_MS): number =>
  velocity * Math.exp(-Math.max(0, dtMs) / tauMs);

/** Ease-out matching --wb-ease-out (cubic-bezier(.16,1,.3,1)) closely enough for motion. */
export const easeOut = (t: number): number => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 4);

/** Snap a continuous zoom to a preset when within SNAP_PRESET_RATIO of one. */
export function snapSpan(spanMs: number): number {
  for (const preset of SPAN_PRESETS_MS) {
    if (Math.abs(spanMs - preset) / preset <= SNAP_PRESET_RATIO) return preset;
  }
  return clampSpan(spanMs);
}

/** "−45s", "−4m 12s", "−1h 05m". Floors to whole seconds; never negative zero. */
export function formatOffset(behindMs: number): string {
  const seconds = Math.max(0, Math.floor(behindMs / 1000));
  if (seconds < 60) return "−" + seconds + "s";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return "−" + minutes + "m " + String(seconds % 60).padStart(2, "0") + "s";
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return "−" + hours + "h " + String(minutes % 60).padStart(2, "0") + "m";
  return "−" + Math.floor(hours / 24) + "d " + String(hours % 24).padStart(2, "0") + "h";
}

/** Human label for a span: 60s → "1m", 90s → "90s", 2m40s → "2m 40s". */
export function formatSpan(spanMs: number): string {
  const seconds = Math.round(spanMs / 1000);
  if (seconds < 60 || (seconds < 600 && seconds % 60 !== 0 && seconds % 30 === 0 && seconds < 120)) return seconds + "s";
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60), s = seconds % 60;
    return s ? m + "m " + s + "s" : m + "m";
  }
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60);
  return m ? h + "h " + m + "m" : h + "h";
}

// ------------------------------------------------------------- controller

export type TimeViewport = ReturnType<typeof createTimeViewport>;

export function createTimeViewport(options: TimeViewportOptions = {}) {
  const now = options.now ?? (() => Date.now());
  const raf = options.raf ?? ((cb: (t: number) => void) => requestAnimationFrame(cb));
  const caf = options.caf ?? ((h: number) => cancelAnimationFrame(h));
  const reduced = options.reducedMotion ?? (() =>
    typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);

  let live = true;
  let endAt = 0;
  let spanMs = clampSpan(options.spanMs ?? SPAN_PRESETS_MS[0]);
  let motion: ViewportMotion = "idle";
  let bounds: ViewportBounds = { oldestAt: null, newestAt: null };

  // Gesture state (time units are ms of data time; px only at the boundary).
  let msPerPx = 0;
  let widthPx = 0;
  let dragOriginX = 0;
  let dragOriginEnd = 0;
  let dragStarted = false;
  let dragFromLive = false;
  let samples: { x: number; t: number }[] = [];
  let velocity = 0; // data-ms per real-ms; + = toward newer
  let anim: { from: number; to: number; start: number; duration: number; toLive: boolean } | null = null;
  let frameHandle = 0;
  let lastTick = 0;
  let wheelIdle: ReturnType<typeof setTimeout> | null = null;
  let snapIdle: ReturnType<typeof setTimeout> | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let flushHandle = 0;

  const frameListeners = new Set<(frame: ViewportFrame) => void>();
  const coarseListeners = new Set<() => void>();
  let snapshot: ViewportSnapshot = { live: true, endAt: null, spanMs, moving: false, version: 0 };

  const newest = (): number => bounds.newestAt ?? now();
  /** Smallest permitted endAt: the oldest retained sample at the left edge. */
  const minEnd = (): number => {
    const top = newest();
    return bounds.oldestAt === null ? top : Math.min(top, bounds.oldestAt + spanMs);
  };
  const frame = (): ViewportFrame => ({ live, endAt: live ? newest() : endAt, spanMs, motion });

  function publishCoarse() {
    const moving = motion !== "idle";
    const nextEnd = live ? null : Math.round(endAt);
    if (snapshot.live === live && snapshot.endAt === nextEnd && snapshot.spanMs === spanMs &&
        snapshot.moving === moving) return;
    snapshot = { live, endAt: nextEnd, spanMs, moving, version: snapshot.version + 1 };
    for (const listener of coarseListeners) listener();
  }
  /** Coarse readouts update once motion has been quiet for SETTLE_MS. */
  function scheduleSettle() {
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => { settleTimer = null; if (motion === "idle") publishCoarse(); }, SETTLE_MS);
  }
  function emitFrame() {
    const f = frame();
    for (const listener of frameListeners) listener(f);
  }
  /** Coalesce non-animated changes into one frame notification. */
  function requestFlush() {
    if (flushHandle || frameHandle) return;
    flushHandle = raf(() => { flushHandle = 0; emitFrame(); });
  }

  function stopLoop() {
    if (frameHandle) caf(frameHandle);
    frameHandle = 0;
    anim = null;
  }
  function setIdle() {
    stopLoop();
    velocity = 0;
    motion = "idle";
    requestFlush();
    if (live) publishCoarse(); else scheduleSettle();
  }
  function attachLive() {
    stopLoop();
    velocity = 0;
    live = true;
    motion = "idle";
    endAt = newest();
    requestFlush();
    publishCoarse();
  }
  function detachAt(at: number) {
    if (live) {
      live = false;
      endAt = at;
      publishCoarse();
    }
  }

  function startLoop() {
    if (frameHandle) return;
    lastTick = 0;
    frameHandle = raf(tick);
  }
  function animateTo(target: number, duration: number, toLive: boolean, kind: ViewportMotion) {
    if (reduced() || duration <= 0) {
      if (toLive) { attachLive(); return; }
      stopLoop();
      endAt = target;
      setIdle();
      return;
    }
    if (flushHandle) { caf(flushHandle); flushHandle = 0; }
    anim = { from: endAt, to: target, start: -1, duration, toLive };
    motion = kind;
    startLoop();
  }
  /** Glide back to the live edge. A target further than two windows snaps. */
  function glideLive(duration = GLIDE_MS) {
    if (live) return;
    const distance = Math.abs(newest() - endAt);
    animateTo(newest(), distance > spanMs * 2 ? 0 : duration, true, "glide");
  }

  function tick(time: number) {
    frameHandle = 0;
    const dt = lastTick ? Math.min(32, Math.max(0, time - lastTick)) : 16;
    lastTick = time;
    if (anim) {
      if (anim.start < 0) anim.start = time;
      const t = Math.min(1, (time - anim.start) / anim.duration);
      // A glide to live tracks the newest sample as it arrives.
      const to = anim.toLive ? newest() : anim.to;
      endAt = anim.from + (to - anim.from) * easeOut(t);
      emitFrame();
      if (t >= 1) {
        if (anim.toLive) attachLive();
        else { anim = null; endAt = to; setIdle(); }
        return;
      }
      frameHandle = raf(tick);
      return;
    }
    if (motion === "inertia") {
      const low = minEnd(), high = newest();
      endAt += velocity * dt;
      const beyondOld = endAt < low;
      velocity = decayVelocity(velocity, dt, beyondOld ? FRICTION_TAU_MS / 3 : FRICTION_TAU_MS);
      const vPx = msPerPx > 0 ? Math.abs(velocity) / msPerPx : 0;
      if (endAt >= high) {
        // A fling into "now" attaches instead of overshooting.
        endAt = high;
        attachLive();
        return;
      }
      if (beyondOld) {
        const overshootPx = msPerPx > 0 ? (low - endAt) / msPerPx : 0;
        const maxPx = Math.min(96, widthPx * 0.2);
        if (overshootPx > maxPx) endAt = low - maxPx * msPerPx;
        if (vPx < V_STOP_PX_PER_MS || overshootPx >= maxPx) {
          animateTo(low, SPRING_MS, false, "spring");
          emitFrame();
          return;
        }
      }
      emitFrame();
      if (vPx < V_STOP_PX_PER_MS) {
        settleOrMagnet();
        return;
      }
      frameHandle = raf(tick);
    }
  }

  /** At rest: re-attach within the magnet, spring back from the old edge. */
  function settleOrMagnet() {
    const high = newest(), low = minEnd();
    const magnetMs = MAGNET_PX * (msPerPx || spanMs / 600);
    if (!live && endAt >= high - magnetMs) { glideLive(); return; }
    if (!live && endAt < low) { animateTo(low, SPRING_MS, false, "spring"); return; }
    setIdle();
  }

  function useGesture(context: GestureContext) {
    widthPx = Math.max(1, context.widthPx);
    msPerPx = spanMs / widthPx;
  }
  function liveAnchor(context: GestureContext) {
    return Number.isFinite(context.anchorAt) && (context.anchorAt ?? 0) > 0 ? context.anchorAt! : newest();
  }

  /** Data time displayed for a raw (unclamped) endAt, with rubber-banding. */
  function banded(raw: number): number {
    const high = newest(), low = minEnd();
    if (raw > high) {
      const px = rubberBand((raw - high) / msPerPx, widthPx);
      return high + Math.min(OVERSHOOT_MAX_RIGHT_PX, px) * msPerPx;
    }
    if (raw < low) {
      const maxPx = Math.min(96, widthPx * 0.2);
      const px = rubberBand((low - raw) / msPerPx, widthPx);
      return low - Math.min(maxPx, px) * msPerPx;
    }
    return raw;
  }

  return {
    /** Current frame (read during draw). */
    frame,
    snapshot: (): ViewportSnapshot => snapshot,
    subscribeFrame(listener: (frame: ViewportFrame) => void): () => void {
      frameListeners.add(listener);
      return () => { frameListeners.delete(listener); };
    },
    subscribe(listener: () => void): () => void {
      coarseListeners.add(listener);
      return () => { coarseListeners.delete(listener); };
    },
    bounds: (): ViewportBounds => bounds,
    /** Data owners report retention; a detached endAt never moves with new samples. */
    setBounds(next: ViewportBounds) {
      const oldest = next.oldestAt ?? bounds.oldestAt;
      const newestAt = next.newestAt === null ? bounds.newestAt
        : Math.max(next.newestAt, bounds.newestAt ?? 0);
      if (oldest === bounds.oldestAt && newestAt === bounds.newestAt) return;
      bounds = { oldestAt: oldest, newestAt };
      if (live) endAt = newest();
      else if (motion === "idle" && endAt < minEnd() - 1 && bounds.oldestAt !== null) {
        // Retention pruned the viewed window: settle on the oldest kept data.
        animateTo(minEnd(), SPRING_MS, false, "spring");
      }
    },
    /** Reset retention knowledge (e.g. recorder cleared). */
    resetBounds() { bounds = { oldestAt: null, newestAt: null }; },
    spanMs: () => spanMs,
    isLive: () => live,

    setSpan(next: number, anchor: "right" | { fraction: number } = "right") {
      const target = clampSpan(next);
      if (target === spanMs) return;
      if (!live) {
        const fraction = anchor === "right" ? 1 : Math.max(0, Math.min(1, anchor.fraction));
        const pivot = endAt - spanMs * (1 - fraction);
        endAt = pivot + target * (1 - fraction);
      }
      spanMs = target;
      if (!live) endAt = Math.max(minEnd(), Math.min(newest(), endAt));
      if (!live && endAt >= newest()) { live = true; endAt = newest(); }
      options.onSpanChange?.(spanMs);
      requestFlush();
      publishCoarse();
    },
    /** Ctrl+wheel / pinch. Anchored at the cursor in history, at the right edge live. */
    zoom(factor: number, anchorFraction: number) {
      if (!Number.isFinite(factor) || factor <= 0) return;
      const clamped = Math.max(0.8, Math.min(1.25, factor));
      this.setSpan(spanMs * clamped, live ? "right" : { fraction: anchorFraction });
      if (snapIdle) clearTimeout(snapIdle);
      snapIdle = setTimeout(() => {
        snapIdle = null;
        const snapped = snapSpan(spanMs);
        if (snapped !== spanMs) this.setSpan(snapped, live ? "right" : { fraction: anchorFraction });
      }, SNAP_IDLE_MS);
    },

    // ---- pointer drag ----
    dragStart(x: number, t: number, context: GestureContext) {
      stopLoop();
      useGesture(context);
      dragOriginX = x;
      dragFromLive = live;
      dragOriginEnd = live ? liveAnchor(context) : endAt;
      dragStarted = false;
      samples = [{ x, t }];
      velocity = 0;
    },
    /** Returns true once movement exceeded the drag threshold (suppress click). */
    dragMove(x: number, t: number): boolean {
      const dx = x - dragOriginX;
      if (!dragStarted) {
        if (Math.abs(dx) < DRAG_THRESHOLD_PX) return false;
        dragStarted = true;
        motion = "drag";
        // Absorb only the threshold itself: a fast first move (coalesced
        // pointer events) must still track the cursor 1:1 from here on.
        dragOriginX += Math.sign(dx) * DRAG_THRESHOLD_PX;
      }
      samples.push({ x, t });
      while (samples.length > 2 && t - samples[0].t > VELOCITY_WINDOW_MS) samples.shift();
      const raw = dragOriginEnd - (x - dragOriginX) * msPerPx;
      if (live) {
        // Live is sticky: only a leftward pan detaches.
        if (raw >= dragOriginEnd) { requestFlush(); return true; }
        detachAt(dragOriginEnd);
      }
      endAt = banded(raw);
      requestFlush();
      return true;
    },
    /** Release: fling, spring back, or magnetically re-attach. Returns whether it was a drag. */
    dragEnd(t: number): boolean {
      if (!dragStarted) { samples = []; return false; }
      dragStarted = false;
      if (live) { setIdle(); return true; }
      const first = samples[0], last = samples[samples.length - 1];
      const elapsed = last.t - first.t;
      let vPx = elapsed > 0 && t - last.t <= RELEASE_STALE_MS ? (last.x - first.x) / elapsed : 0;
      vPx = Math.max(-V_MAX_PX_PER_MS, Math.min(V_MAX_PX_PER_MS, vPx));
      samples = [];
      const high = newest();
      if (endAt >= high) { glideLive(); return true; }
      // Rightward fling toward now: glide rather than overshoot.
      const projected = endAt + (-vPx * msPerPx) * FRICTION_TAU_MS;
      if (vPx <= -FLING_LIVE_PX_PER_MS && projected >= high) { glideLive(); return true; }
      if (reduced() || Math.abs(vPx) < V_STOP_PX_PER_MS) { settleOrMagnet(); return true; }
      velocity = -vPx * msPerPx;
      motion = "inertia";
      startLoop();
      return true;
    },
    cancelDrag() {
      if (!dragStarted) return;
      dragStarted = false;
      samples = [];
      settleOrMagnet();
    },
    wasDragFromLive: () => dragFromLive,

    // ---- wheel ----
    /** Trackpad / precise pixel pan, 1:1, DOM scroll convention: positive
     * deltaPx scrolls toward newer data (content moves left). */
    panPixels(deltaPx: number, context: GestureContext) {
      if (!Number.isFinite(deltaPx) || deltaPx === 0) return;
      stopLoop();
      useGesture(context);
      if (live) {
        if (deltaPx > 0) { scheduleWheelIdle(); return; }
        detachAt(liveAnchor(context));
      }
      motion = "wheel";
      const raw = endAt + deltaPx * msPerPx;
      endAt = reduced() ? Math.max(minEnd(), Math.min(newest(), raw)) : banded(raw);
      requestFlush();
      scheduleWheelIdle();
    },
    /** Mouse-wheel notch: an inertial impulse rather than a jump (same sign as panPixels). */
    impulse(deltaPx: number, context: GestureContext) {
      if (!Number.isFinite(deltaPx) || deltaPx === 0) return;
      useGesture(context);
      if (reduced()) { this.panPixels(deltaPx, context); return; }
      if (live) {
        if (deltaPx > 0) return;
        detachAt(liveAnchor(context));
      }
      // A notch during a glide/spring continues from where the view is now.
      anim = null;
      const add = (deltaPx / 140) * msPerPx;
      const maxV = V_MAX_PX_PER_MS * msPerPx;
      velocity = Math.max(-maxV, Math.min(maxV, (motion === "inertia" ? velocity : 0) + add));
      motion = "inertia";
      startLoop();
    },

    // ---- keyboard / commands ----
    /** Pan by a fraction of the span (negative = older). Animated briefly. */
    step(fraction: number, context: GestureContext) {
      useGesture(context);
      const delta = fraction * spanMs;
      if (live) {
        if (delta >= 0) return;
        detachAt(liveAnchor(context));
      }
      const base = anim && !anim.toLive ? anim.to : endAt;
      const target = Math.max(minEnd(), base + delta);
      if (target >= newest()) { glideLive(KEY_GLIDE_MS); return; }
      animateTo(target, KEY_GLIDE_MS, false, "glide");
    },
    goLive() { if (!live) glideLive(); },
    goOldest(context: GestureContext) {
      useGesture(context);
      if (bounds.oldestAt === null) return;
      if (live) detachAt(liveAnchor(context));
      animateTo(minEnd(), Math.abs(endAt - minEnd()) > spanMs * 2 ? 0 : GLIDE_MS, false, "glide");
    },
    /** Pause == stop following at the current right edge. */
    pause(context: GestureContext) {
      if (!live) return;
      useGesture(context);
      detachAt(liveAnchor(context));
      setIdle();
      publishCoarse();
    },
    togglePause(context: GestureContext) {
      if (live) this.pause(context); else this.goLive();
    },
    /** Jump to an absolute time (Flight Recorder return, deep links). */
    goTo(at: number) {
      if (!Number.isFinite(at) || at <= 0) return;
      stopLoop();
      if (at >= newest()) { attachLive(); return; }
      live = false;
      endAt = Math.max(minEnd(), at);
      setIdle();
      publishCoarse();
    },
    /** Restore an actual recorder observation, even before retention metadata
     * arrives or when centring a recent sample would put the edge in the future. */
    goToObservation(at: number) {
      if (!Number.isFinite(at) || at <= 0) return;
      stopLoop();
      bounds = { oldestAt: Math.min(bounds.oldestAt ?? at, at), newestAt: Math.max(newest(), at) };
      live = false;
      endAt = Math.max(minEnd(), Math.min(newest(), at + spanMs / 2));
      setIdle();
      publishCoarse();
    },
    dispose() {
      stopLoop();
      if (flushHandle) caf(flushHandle);
      for (const timer of [wheelIdle, snapIdle, settleTimer]) if (timer) clearTimeout(timer);
      frameListeners.clear();
      coarseListeners.clear();
    },
  };

  function scheduleWheelIdle() {
    if (wheelIdle) clearTimeout(wheelIdle);
    wheelIdle = setTimeout(() => {
      wheelIdle = null;
      if (motion === "wheel") settleOrMagnet();
      else if (live) setIdle();
    }, WHEEL_IDLE_MS);
  }
}
