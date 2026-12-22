import assert from "node:assert/strict";
import { test } from "node:test";
import { headerTrendPoints, interpolatedLastSample } from "../src/lib/header-trend.ts";

test("header trends anchor the latest actual sample to the right, never invent history", () => {
  assert.deepEqual(headerTrendPoints([], 100, 50, "percent"), []);
  assert.deepEqual(headerTrendPoints([25], 89, 40, "percent"), [{ x: 89, y: 30 }]);
  const points = headerTrendPoints([10, 20], 89, 40, "percent");
  assert.equal(points.length, 2);
  assert.equal(points[0].x, 88);
  assert.equal(points[1].x, 89);
  assert.equal(points[1].y, 32);
});

test("arrival animation keeps the reference domain fixed so the newest dot actually moves", () => {
  const reference = [10, 20, 30];
  const before = headerTrendPoints([10, 20, 20], 80, 40, "percent", 90, "rtl",
    "observed", "relative", reference);
  const after = headerTrendPoints(reference, 80, 40, "percent", 90, "rtl",
    "observed", "relative", reference);
  assert.equal(before.at(-1).y, 20);
  assert.equal(after.at(-1).y, 9.6);
  assert.equal(before.at(-1).x, after.at(-1).x);
});

test("relative microtrend shows movement rather than hiding low utilization behind the label", () => {
  const points = headerTrendPoints([10, 20, 30], 80, 40, "percent", 90, "rtl", "observed", "relative");
  assert.deepEqual(points.map(point => point.y), [30.4, 20, 9.6]);
  assert.deepEqual(points.map(point => point.x), [80, 40, 0]);
  const stable = headerTrendPoints([18.3, 18.3, 18.3], 80, 40,
    "percent", 90, "rtl", "observed", "relative");
  assert.deepEqual(stable.map(point => point.y), [20, 20, 20]);
  const absolute = headerTrendPoints([10, 20, 30], 80, 40, "percent");
  assert.equal(absolute.at(-1).y, 28, "The opt-in scale must not alter fixed-scale consumers");
});

test("header microcharts show only measured points while using width immediately", () => {
  const early = headerTrendPoints([12, 15, 14], 80, 40, "percent", 90, "rtl", "observed");
  assert.deepEqual(early.map(point => point.x), [80, 40, 0]);
  assert.deepEqual(early.map(point => point.y), [35.2, 34, 34.4]);
  const one = headerTrendPoints([14], 80, 40, "percent", 90, "rtl", "observed");
  assert.deepEqual(one, [{x:0,y:34.4}]);
  const full = headerTrendPoints(Array.from({length:90}, (_, i) => i), 89, 40,
    "percent", 90, "rtl", "observed");
  assert.equal(full[0].x, 89);
  assert.equal(full.at(-1).x, 0);
});

test("right-to-left compact header charts place newest real sample on the left", () => {
  assert.deepEqual(headerTrendPoints([25], 89, 40, "percent", 90, "rtl"), [{ x: 0, y: 30 }]);
  const points = headerTrendPoints([10, 20, 30], 89, 40, "percent", 90, "rtl");
  assert.deepEqual(points.map(point => point.x), [2, 1, 0]);
  assert.deepEqual(points.map(point => point.y), [36, 32, 28]);
  assert.equal(headerTrendPoints([], 89, 40, "percent", 90, "rtl").length, 0);
  assert.equal(headerTrendPoints([1, 2], 89, 40, "percent", 90, "ltr").at(-1).x, 89);
});

test("percent header histories retain 0-100 metric scale", () => {
  const points = headerTrendPoints([-20, 23, 101, Infinity], 89, 45, "percent");
  assert.deepEqual(points.map(p => p.y), [45, 34.65, 0, 45]);
  assert(points.every(p => p.x >= 0 && p.x <= 89 && p.y >= 0 && p.y <= 45));
});

test("throughput history adapts to observed rates without synthetic bandwidth", () => {
  const points = headerTrendPoints([0, 1024, 4096], 90, 40, "throughput");
  assert.equal(points.length, 3);
  assert.equal(points[0].y, 40);
  assert(points[2].y > 0 && points[2].y < 5);
  assert(points[1].y > points[2].y);
});

test("arrival tween changes only the newest measured point", () => {
  assert.deepEqual(interpolatedLastSample([1, 2, 3], 1, 0), [1, 2, 1]);
  assert.deepEqual(interpolatedLastSample([1, 2, 3], 1, 1), [1, 2, 3]);
  assert.deepEqual(interpolatedLastSample([1, 2, 3], null, 0), [1, 2, 3]);
  assert.deepEqual(interpolatedLastSample([], null, 1), []);
  assert.deepEqual(interpolatedLastSample([1, 2, 3], 1, Infinity), [1, 2, 3]);
});

test("geometry rejects unavailable canvas dimensions", () => {
  assert.deepEqual(headerTrendPoints([10, 20], 0, 20, "percent"), []);
  assert.deepEqual(headerTrendPoints([10, 20], NaN, 20, "percent"), []);
  assert.deepEqual(headerTrendPoints([10, 20], 80, 30, "percent", 1), []);
});
