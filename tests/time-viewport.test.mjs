/**
 * Shared telemetry camera (Performance + Hardware): live is the right edge
 * of one tape, it is sticky, and every way back to it works.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  SPAN_MAX_MS, SPAN_MIN_MS, clampSpan, createTimeViewport, decayVelocity, formatOffset,
  formatSpan, rubberBand, snapSpan,
} from "../src/lib/time-viewport.ts";
import { absoluteTicks, clockLabel, relativeLabels } from "../src/lib/time-axis.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Deterministic camera: manual clock and frames, reduced motion (no animation). */
function camera(spanMs = 60_000) {
  let clock = NOW;
  const frames = new Map();
  let handle = 0;
  const vp = createTimeViewport({
    spanMs, now: () => clock, reducedMotion: () => true,
    raf: callback => { frames.set(++handle, callback); return handle; },
    caf: id => { frames.delete(id); },
  });
  vp.setBounds({ oldestAt: NOW - 24 * HOUR, newestAt: NOW });
  const flush = () => {
    let time = 0;
    for (let i = 0; i < 500 && frames.size; i++) {
      const [id, callback] = frames.entries().next().value;
      frames.delete(id);
      callback(time += 16);
    }
  };
  return { vp, flush, setClock: value => { clock = value; } };
}
const ctx = { widthPx: 600, anchorAt: NOW };

test("the camera starts live and reports no absolute edge to React", () => {
  const { vp } = camera();
  assert.equal(vp.isLive(), true);
  assert.equal(vp.snapshot().live, true);
  assert.equal(vp.snapshot().endAt, null);
  assert.equal(vp.frame().endAt, NOW);
  assert.equal(vp.frame().motion, "idle");
  vp.dispose();
});

test("live is sticky: a drag toward newer data never detaches", () => {
  const { vp } = camera();
  vp.dragStart(300, 0, ctx);
  assert.equal(vp.dragMove(260, 10), true, "past the threshold it is a drag (click suppressed)");
  assert.equal(vp.isLive(), true);
  vp.dragEnd(20);
  assert.equal(vp.isLive(), true);
  vp.dispose();
});

test("a drag toward older data detaches at the chart's newest sample and pans 1:1", async () => {
  const { vp } = camera();
  vp.dragStart(300, 0, ctx);
  assert.equal(vp.dragMove(302, 5), false, "below the 4px threshold nothing moves");
  vp.dragMove(404, 10);
  assert.equal(vp.isLive(), false);
  // 60 s over 600 px = 100 ms per px; 100 px past the threshold point.
  assert.equal(vp.frame().endAt, NOW - 100 * 100);
  vp.dragEnd(400);
  assert.equal(vp.isLive(), false, "a slow release stays where it was put");
  await wait(200);
  assert.equal(vp.snapshot().endAt, NOW - 10_000, "React readouts update once the view settles");
  vp.dispose();
});

test("releasing within the 12px magnet of now re-attaches", () => {
  const { vp } = camera();
  vp.dragStart(300, 0, ctx);
  vp.dragMove(312, 10);
  assert.equal(vp.isLive(), false);
  vp.dragEnd(400);
  assert.equal(vp.isLive(), true, "8 px behind now snaps back to live");
  vp.dispose();
});

test("scrolling back over the right edge returns to live", async () => {
  const { vp } = camera();
  vp.panPixels(-300, ctx);
  assert.equal(vp.isLive(), false);
  assert.equal(vp.frame().endAt, NOW - 30_000);
  vp.panPixels(+1000, ctx);
  await wait(200);
  assert.equal(vp.isLive(), true);
  vp.dispose();
});

test("panning toward newer data while live is ignored, not an error", () => {
  const { vp } = camera();
  vp.panPixels(+50, ctx);
  assert.equal(vp.isLive(), true);
  vp.dispose();
});

test("history is bounded by the oldest retained sample", async () => {
  const { vp } = camera();
  vp.setBounds({ oldestAt: NOW - 10 * 60_000, newestAt: NOW });
  vp.panPixels(-1_000_000, ctx);
  await wait(200);
  assert.equal(vp.frame().endAt, NOW - 10 * 60_000 + 60_000,
    "the left edge rests on the oldest sample, never before it");
  vp.dispose();
});

test("Pause detaches at now; Play and goLive return", () => {
  const { vp } = camera();
  vp.togglePause(ctx);
  assert.equal(vp.isLive(), false);
  assert.equal(vp.frame().endAt, NOW);
  vp.togglePause(ctx);
  assert.equal(vp.isLive(), true);
  vp.pause(ctx);
  vp.goLive();
  assert.equal(vp.isLive(), true);
  vp.dispose();
});

test("goTo jumps to an absolute time (Flight Recorder return) and clamps to now", () => {
  const { vp } = camera();
  vp.goTo(NOW - HOUR);
  assert.equal(vp.isLive(), false);
  assert.equal(vp.snapshot().endAt, NOW - HOUR);
  vp.goTo(NOW + 5_000);
  assert.equal(vp.isLive(), true, "a time at or after now is live");
  vp.goTo(Number.NaN);
  assert.equal(vp.isLive(), true);
  vp.dispose();
});

test("restoring a recorder observation stays detached, even near live or before retention loads", () => {
  const { vp } = camera();
  vp.setBounds({ oldestAt: NOW - 60_000, newestAt: NOW });
  vp.goToObservation(NOW - HOUR);
  assert.equal(vp.isLive(), false);
  assert.equal(vp.frame().endAt, NOW - HOUR + 60_000);
  vp.goToObservation(NOW - 1000);
  assert.equal(vp.isLive(), false);
  assert.equal(vp.frame().endAt, NOW);
  vp.dispose();
});

test("the detached edge does not move as new samples arrive", () => {
  const { vp, setClock } = camera();
  vp.goTo(NOW - 120_000);
  setClock(NOW + 30_000);
  vp.setBounds({ oldestAt: null, newestAt: NOW + 30_000 });
  assert.equal(vp.frame().endAt, NOW - 120_000);
  vp.dispose();
});

test("span changes keep the right edge in history and persist via onSpanChange", () => {
  const spans = [];
  const vp = createTimeViewport({ spanMs: 60_000, now: () => NOW, reducedMotion: () => true,
    raf: () => 0, caf: () => {}, onSpanChange: value => spans.push(value) });
  vp.setBounds({ oldestAt: NOW - 24 * HOUR, newestAt: NOW });
  vp.goTo(NOW - HOUR);
  vp.setSpan(300_000);
  assert.equal(vp.spanMs(), 300_000);
  assert.equal(vp.frame().endAt, NOW - HOUR);
  vp.setSpan(1);
  assert.equal(vp.spanMs(), SPAN_MIN_MS);
  vp.setSpan(10 * HOUR);
  assert.equal(vp.spanMs(), SPAN_MAX_MS);
  assert.deepEqual(spans, [300_000, SPAN_MIN_MS, SPAN_MAX_MS]);
  vp.dispose();
});

test("coarse snapshots change only on live flips, settle and span changes", async () => {
  const { vp } = camera();
  let notified = 0;
  vp.subscribe(() => notified++);
  const before = vp.snapshot().version;
  vp.panPixels(-10, ctx);
  vp.panPixels(-10, ctx);
  vp.panPixels(-10, ctx);
  assert.equal(notified, 1, "detaching publishes once; per-event pans do not");
  await wait(320);
  assert.ok(vp.snapshot().version > before);
  assert.equal(vp.snapshot().moving, false);
  vp.dispose();
});

test("pure helpers: offsets, spans, snapping, resistance and friction", () => {
  assert.equal(formatOffset(0), "−0s");
  assert.equal(formatOffset(45_900), "−45s");
  assert.equal(formatOffset(252_000), "−4m 12s");
  assert.equal(formatOffset(3_900_000), "−1h 05m");
  assert.equal(formatOffset(-5), "−0s", "never a negative offset");
  assert.equal(formatSpan(60_000), "1m");
  assert.equal(formatSpan(90_000), "90s");
  assert.equal(formatSpan(900_000), "15m");
  assert.equal(formatSpan(HOUR), "1h");
  assert.equal(snapSpan(62_000), 60_000);
  assert.equal(snapSpan(200_000), 200_000);
  assert.equal(clampSpan(Number.NaN), 60_000);
  assert.equal(rubberBand(0, 600), 0);
  const near = rubberBand(10, 600), far = rubberBand(10_000, 600);
  assert.ok(near > 0 && near < 10, "resistance from the first pixel");
  assert.ok(far > near && far < 600, "bounded by the plot width");
  assert.equal(rubberBand(-10, 600), -near);
  assert.ok(Math.abs(decayVelocity(1, 320) - Math.exp(-1)) < 1e-12);
});

test("axis labels: relative while live, locale clock ticks at a readable pitch in history", () => {
  assert.deepEqual(relativeLabels(60_000), ["−60s", "−30s", "now"]);
  assert.deepEqual(relativeLabels(HOUR), ["−60m", "−30m", "now"]);
  const ticks = absoluteTicks(NOW, 60_000, 600);
  assert.ok(ticks.length >= 2);
  for (let i = 1; i < ticks.length; i++) assert.ok(ticks[i].x - ticks[i - 1].x >= 72);
  for (const tick of ticks) assert.ok(tick.x >= 0 && tick.x <= 600);
  assert.doesNotMatch(clockLabel(NOW, 5_000), /AM|PM|\s$/i, "dense ticks drop the day period");
});
