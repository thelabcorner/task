import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HEADER_TREND_PITCH, HEADER_TREND_HEIGHT,
  adaptiveHeaderTrace, advancingHeaderTrace, headerTraceCapacity, headerTrendLane,
} from "../src/lib/adaptive-header-trend.ts";

test("narrow headers reserve the numeric text first, suppressing misleading micrographs", () => {
  assert.deepEqual(headerTrendLane(84, 53), {
    width: 0, height: HEADER_TREND_HEIGHT, enabled: false, visibleCapacity: 0,
  });
  assert.equal(headerTrendLane(110, 53).enabled, true);
  assert.equal(headerTrendLane(100, 70).enabled, false);
  assert.equal(headerTrendLane(NaN, 50).enabled, false);
  assert.equal(headerTrendLane(200, Infinity).enabled, false);
});

test("column resize crops/reveals time without stretching sample pitch or y heights", () => {
  const history = Array.from({ length: 90 }, (_, i) => 10 + Math.sin(i / 7) * 20);
  const narrow = adaptiveHeaderTrace(history, 50);
  const wide = adaptiveHeaderTrace(history, 150);
  assert(narrow.length >= 2 && narrow.length < wide.length);
  assert.equal(narrow[0].x, 48);
  assert.equal(wide[0].x, 148);
  assert.equal(narrow[0].x - narrow[1].x, HEADER_TREND_PITCH);
  assert.equal(wide[0].x - wide[1].x, HEADER_TREND_PITCH);
  assert.deepEqual(narrow.map(point => point.sourceIndex),
    wide.slice(0, narrow.length).map(point => point.sourceIndex));
  assert(narrow.every(point => point.x >= 0 && point.x <= 50
    && point.y >= 0 && point.y <= HEADER_TREND_HEIGHT));
});

test("visible viewport recent measured data drives relative scale, not invisible peaks", () => {
  const points = adaptiveHeaderTrace([100000, 10, 20, 30, 40, 50], 20, 28, 3.25);
  assert.deepEqual(points.map(point => point.sourceIndex), [5, 4, 3, 2, 1]);
  assert(Math.abs(points[0].y - 28 * .23) < 1e-9); // newest observed maximum
  assert(Math.abs(points.at(-1).y - 28 * .78) < 1e-9); // last visible minimum
});

test("reference domain stays stable during arrival tween with no synthetic observations", () => {
  const reference = [10, 20, 30, 40, 50, 60];
  const start = adaptiveHeaderTrace([10, 20, 30, 40, 50, 50], 80, 28, 3.25, reference);
  const finish = adaptiveHeaderTrace(reference, 80, 28, 3.25, reference);
  assert.equal(start.length, finish.length);
  assert.equal(start[0].x, finish[0].x);
  assert(start[0].y > finish[0].y);
  assert.deepEqual(start.slice(1).map(p => p.y), finish.slice(1).map(p => p.y));
});

test("each newly measured sample slides the earlier measurements left at fixed pitch", () => {
  const values = Array.from({ length: 90 }, () => 14);
  const points = adaptiveHeaderTrace(values, 90);
  const start = advancingHeaderTrace(points, HEADER_TREND_PITCH, 0);
  const halfway = advancingHeaderTrace(points, HEADER_TREND_PITCH, .5);
  const end = advancingHeaderTrace(points, HEADER_TREND_PITCH, 1);
  assert.equal(start.length, headerTraceCapacity(90));
  assert.equal(start[0].x, 88);
  assert.equal(start[1].x, 88);
  assert.equal(halfway[1].x, 88 - HEADER_TREND_PITCH / 2);
  assert.equal(end[1].x, 88 - HEADER_TREND_PITCH);
  assert.deepEqual(start.map(p => p.y), end.map(p => p.y),
    "Flat real measurements stay flat while their timestamps move");
  assert.deepEqual(advancingHeaderTrace(points, HEADER_TREND_PITCH, Infinity), end);
});

test("startup charts acquire genuine samples from left to right before scrolling", () => {
  const width = 50;
  const capacity = headerTraceCapacity(width);
  assert.equal(capacity, 15);
  const first = adaptiveHeaderTrace([28], width);
  assert.equal(first.length, 1, "First observation is drawn as one dot, never a fictional line");
  assert(first[0].x >= 2 && first[0].x < 2 + HEADER_TREND_PITCH);
  for (let count = 2; count <= capacity; count++) {
    const values = Array.from({ length: count }, (_, i) => 28 + i);
    const trace = adaptiveHeaderTrace(values, width);
    assert.equal(trace.length, count);
    assert.equal(trace.at(-1).x, first[0].x, "Early samples never shift while the lane is filling");
    assert(Math.abs(trace[0].x - (first[0].x + (count - 1) * HEADER_TREND_PITCH)) < 1e-9);
    assert(trace.every((point, i) => i === 0 || Math.abs(
      trace[i - 1].x - point.x - HEADER_TREND_PITCH) < 1e-9));
  }
  const full = adaptiveHeaderTrace(Array.from({ length: capacity }, (_, i) => i), width);
  const scrolling = adaptiveHeaderTrace(Array.from({ length: capacity + 1 }, (_, i) => i), width);
  assert.equal(full[0].x, width - 2);
  assert.equal(scrolling[0].x, width - 2);
  assert.equal(scrolling.length, capacity);
  assert.equal(scrolling.at(-1).sourceIndex, 1, "Oldest measured point is dropped only after full");
});

test("startup animation grows only the new endpoint; complete charts shift existing history", () => {
  const points = adaptiveHeaderTrace([10, 15, 20], 50);
  const start = advancingHeaderTrace(points, HEADER_TREND_PITCH, 0, true);
  const middle = advancingHeaderTrace(points, HEADER_TREND_PITCH, .5, true);
  const end = advancingHeaderTrace(points, HEADER_TREND_PITCH, 1, true);
  assert.equal(start[0].x, start[1].x);
  assert.equal(middle[0].x, start[1].x + HEADER_TREND_PITCH / 2);
  assert.equal(end[0].x, start[1].x + HEADER_TREND_PITCH);
  assert.deepEqual(start.slice(1), end.slice(1), "History must not drift before viewport is full");
  const scrolling = adaptiveHeaderTrace(Array.from({ length: 17 }, (_, i) => i), 50);
  const scrolledStart = advancingHeaderTrace(scrolling, HEADER_TREND_PITCH, 0, false);
  assert.equal(scrolledStart[1].x, scrolling[0].x,
    "In rolling mode the old newest sample begins on the right before sliding left");
});

test("header trend rejects invalid geometry and draws no invented line with one sample", () => {
  assert.deepEqual(adaptiveHeaderTrace([], 90), []);
  assert.equal(adaptiveHeaderTrace([33], 90).length, 1);
  assert.equal(adaptiveHeaderTrace([33], 90)[0].sourceIndex, 0);
  assert.deepEqual(adaptiveHeaderTrace([10, 20], 3), []);
  assert.deepEqual(adaptiveHeaderTrace([10, 20], 60, Infinity), []);
  assert.deepEqual(adaptiveHeaderTrace([10, 20], 60, 28, 0), []);
});
