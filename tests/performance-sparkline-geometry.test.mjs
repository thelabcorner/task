import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PERFORMANCE_SPARK_MAX_SAMPLES,
  performanceSparklinePoints,
  advancingObservedTrace,
  observedTraceMotion,
  interpolateObservedMotion,
  sameSparkSamples,
} from "../src/lib/performance-sparkline-geometry.ts";
import {adaptiveHeaderTrace} from "../src/lib/adaptive-header-trend.ts";

const plot = (values, scale="percent", timestamps=undefined, reference=values) =>
  performanceSparklinePoints(values, 72, 48, scale, timestamps, reference);

test("two observed samples occupy the thumbnail width instead of leaving a gap", () => {
  for (const readings of [[0, 0], [0, 50], [25, 24], [100, 100]]) {
    const points = plot(readings);
    assert.equal(points.length, 2);
    assert.equal(points[0].x, 2);
    assert.equal(points[1].x, 70);
    assert(points.every(point => point.y >= 2 && point.y <= 46));
  }
});

test("short histories fit the observed window; newest always reaches right edge", () => {
  for (const count of [3, 5, 12, 20, 31, 40, 90]) {
    const readings = Array.from({ length: count }, (_, i) => i % 19);
    const points = plot(readings);
    assert.equal(points.length, count);
    assert.equal(points[0].x, 2);
    assert.equal(points.at(-1).x, 70);
    assert(points.every((point, i) => i === 0 || point.x >= points[i-1].x));
  }
});

test("no measurements means no ink; one measurement remains a single dot at now", () => {
  assert.deepEqual(plot([]), []);
  assert.deepEqual(plot([22]), [{x:70,y:46-22/100*44,sourceIndex:0}]);
});

test("observed timestamps preserve unequal acquisition gaps without adding readings", () => {
  const points = plot([10,20,30,40], "percent", [1000, 1100, 1200, 2000]);
  assert.equal(points.length, 4);
  assert.equal(points[0].x, 2);
  assert.equal(points.at(-1).x, 70);
  assert(Math.abs(points[1].x - 8.8) < 1e-8);
  assert(Math.abs(points[2].x - 15.6) < 1e-8);
  const fallback = plot([10,20,30], "percent", [1000,1000,2000]);
  assert.deepEqual(fallback.map(point => point.x), [2,36,70],
    "Invalid timestamps must fall back to actual sample order, not zero time");
});

test("hardware thumbnails preserve the same measured gaps as hardware details", () => {
  const readings = [50,51,52,53];
  const at = [1000, 4000, 7000, 23000];
  const points = performanceSparklinePoints(readings, 72, 48, "relative", at, readings, 9000);
  assert.equal(points.length,4);
  assert.deepEqual(points.map(p=>p.sourceIndex),[0,1,2,4],
    "16s missing interval must prevent the final connecting stroke");
  assert(points.at(-1).x > points[2].x);
  const contiguous = performanceSparklinePoints(readings, 72, 48,
    "relative", [1000,6400,11800,17200], readings, 15120);
  assert.deepEqual(contiguous.map(p=>p.sourceIndex),[0,1,2,3]);
  const explicitMissing = performanceSparklinePoints([50,NaN,52],72,48,
    "relative",[1000,4000,7000],[50,NaN,52],9000);
  assert.deepEqual(explicitMissing.map(p=>p.sourceIndex),[0,2]);
});

test("percent plots retain absolute 0 to 100 semantics independently of values", () => {
  assert.equal(plot([0, 0])[0].y, 46);
  assert.equal(plot([100, 100])[0].y, 2);
  assert.equal(plot([-100, 120])[0].y, 46);
  assert.equal(plot([-100, 120])[1].y, 2);
  assert.equal(plot([1, 2, 3])[0].y, 46 - .01 * 44);
});

test("relative throughput uses measured variation and a stable reference domain", () => {
  const first = plot([10,20,30],"relative");
  assert(Math.abs(first[0].y-48*.78)<1e-12);
  assert(Math.abs(first[1].y-48*(.78-.55*.5))<1e-12);
  assert(Math.abs(first[2].y-48*.23)<1e-12);
  assert(plot([0,0],"relative").every(point=>point.y===48*(.78-.55*.5)),
    "A constant observed rate uses exactly the same centered line as headers");
  const tween = plot([10,20,20],"relative",undefined,[10,20,30]);
  assert.equal(tween[0].y, 48*.78);
  assert.equal(tween[1].y, 48*(.78-.55*.5));
  assert.equal(tween[2].y, 48*(.78-.55*.5));
});

test("relative y values match Processes header exactly, including flat series",()=>{
  for(const values of [[0,0,0],[3,6,9,4,8],[25,25,25],[5,NaN,10,7]]){
    const thumbnail=plot(values,"relative");
    const header=adaptiveHeaderTrace(values,72,48);
    for(const point of thumbnail){
      const match=header.find(p=>p.sourceIndex===point.sourceIndex);
      assert(match);
      if(Number.isFinite(values[point.sourceIndex]))
        assert.equal(point.y,match.y);
    }
  }
});

test("observed-window arrival moves older points without synthesizing samples",()=>{
  const before=plot([20,30,40],"relative").slice().reverse();
  const after=plot([20,30,40,50],"relative").slice().reverse();
  const start=advancingObservedTrace(after,before,0);
  const finish=advancingObservedTrace(after,before,1);
  assert.equal(start.length,4);
  assert.equal(start[0].x,before[0].x);
  assert.equal(start[1].x,before[0].x);
  assert.deepEqual(finish,after);
  assert.deepEqual(start.map(point=>point.sourceIndex),after.map(point=>point.sourceIndex));
});

test("invalid samples are excluded without inventing zero measurements", () => {
  const points = plot([10,Number.NaN,20,Infinity,30]);
  assert.deepEqual(points.map(point=>point.sourceIndex),[0,2,4]);
  assert.equal(points[0].x, 2);
  assert.equal(points.at(-1).x, 70);
  assert(points.every(point=>Number.isFinite(point.x)&&Number.isFinite(point.y)));
  assert.deepEqual(performanceSparklinePoints([0,1],NaN,48,"percent"),[]);
  assert.deepEqual(performanceSparklinePoints([0,1],72,0,"percent"),[]);
  assert.deepEqual(performanceSparklinePoints([],72,48,"percent"),[]);
});

test("the window is bounded to 90 actual samples for every device", () => {
  const values = Array.from({length:20_000},(_,i)=>i%101);
  const points = performanceSparklinePoints(values,72,48,"percent");
  assert.equal(points.length,PERFORMANCE_SPARK_MAX_SAMPLES);
  assert.equal(points[0].sourceIndex,values.length-PERFORMANCE_SPARK_MAX_SAMPLES);
  assert.equal(points.at(-1).sourceIndex,values.length-1);
  assert.equal(points[0].x,2);
  assert.equal(points.at(-1).x,70);
});

const timedTrace = (values, at, gapMs) =>
  performanceSparklinePoints(values, 300, 24, "relative", at, values, gapMs).reverse();

test("rolling arrival maps retained points by acquisition timestamp, including the old y-domain", () => {
  const before = timedTrace([10, 20, 30, 40], [1, 2, 3, 4]);
  const after = timedTrace([20, 30, 40, 100], [2, 3, 4, 5]);
  const motion = observedTraceMotion(after, before);
  assert(motion?.arrival);
  const start = interpolateObservedMotion(motion, 0);
  for (const p of start.slice(1)) {
    const old = before.find(q => q.sampleAt === p.sampleAt);
    assert.equal(p.x, old.x);
    assert.equal(p.y, old.y);
  }
  assert.equal(start[0].x, before[0].x);
  assert.equal(start[0].y, before[0].y);
  assert.deepEqual(interpolateObservedMotion(motion, 1), after);
  for (const phase of [0, .1, .5, .9, 1]) {
    const frame = interpolateObservedMotion(motion, phase);
    assert(frame.every((p,i) => i === 0 || p.x <= frame[i-1].x));
  }
});

test("same-timestamp bucket corrections morph without replaying endpoint arrival", () => {
  const before = timedTrace([10, 20, 30], [1, 2, 3]);
  const after = timedTrace([10, 20, 80], [1, 2, 3]);
  const motion = observedTraceMotion(after, before);
  assert(motion && !motion.arrival);
  assert.deepEqual(interpolateObservedMotion(motion, 0), before);
  assert.deepEqual(interpolateObservedMotion(motion, 1), after);
  assert.equal(observedTraceMotion(before, before), null);
  assert(sameSparkSamples([NaN, 0, 4], [NaN, 0, 4]));
  assert(!sameSparkSamples([NaN, 0, 4], [0, 0, 4]));
});

test("missing observations do not shift retained identities or fabricate connecting segments", () => {
  const before = timedTrace([10, NaN, 20, 30], [1, 2, 3, 4], 5);
  const after = timedTrace([NaN, 20, 30, 40], [2, 3, 4, 5], 5);
  const motion = observedTraceMotion(after, before);
  assert(motion?.arrival);
  assert.equal(motion.from[2].sampleAt, 3);
  assert.equal(motion.from[2].x, before[1].x);
  assert.equal(observedTraceMotion(timedTrace([20,30,40], [3,4,20], 5), before), null);
  assert.equal(observedTraceMotion(timedTrace([10,15,20,30], [1,2,3,4], 5), before), null);
  assert.equal(observedTraceMotion(timedTrace([30,40,50], [4,5,6], 5), before), null);
  assert.equal(observedTraceMotion(timedTrace([10,20,30], [11,12,13]), before), null);
});

test("interrupted arrival continues from the displayed frame, not the previous target", () => {
  const a = timedTrace([10, 20, 30], [1,2,3]);
  const b = timedTrace([20, 30, 40], [2,3,4]);
  const c = timedTrace([30, 40, 60], [3,4,5]);
  const midway = interpolateObservedMotion(observedTraceMotion(b,a), .3);
  const interrupted = observedTraceMotion(c,midway);
  assert(interrupted?.arrival);
  assert.equal(interrupted.from[1].x, midway[0].x);
  assert.equal(interrupted.from[1].y, midway[0].y);
  assert.deepEqual(interpolateObservedMotion(interrupted,1),c);
});
