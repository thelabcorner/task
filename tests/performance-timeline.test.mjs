import assert from "node:assert/strict";
import {test} from "node:test";
import {timeWindowPoints,closestTimedPoint,joinsObservedArea,timedGapAt} from "../src/lib/performance-timeline.ts";

test("wall-clock time axis anchors newest at right, never fabricates older history",()=>{
  const points=timeWindowPoints([20,30,40],[1000,2000,3000],600,60_000);
  assert.equal(points.length,3);
  assert.equal(points[2].x,600);
  assert.equal(points[0].x,580);
  assert(points.every(point=>point.x>=0&&point.x<=600));
});
test("5s refresh is NOT stretched into a fictitious 1s cadence",()=>{
  const points=timeWindowPoints(Array.from({length:90},(_,i)=>i),
    Array.from({length:90},(_,i)=>1_000_000+i*5000),600,60_000);
  assert.equal(points.length,13);
  assert.equal(points[0].x,0);
  assert.equal(points[12].x,600);
});
test("missing observation intervals create breaks rather than implied utilization",()=>{
  const points=timeWindowPoints([10,20,30,40],[1000,2000,10_000,11_000],600,60_000);
  assert.equal(points.length,4);
  assert.deepEqual(points.map(point=>point.startsSegment),[true,false,true,false]);
  assert.equal(points[2].gapBefore,"time");
  assert.equal(joinsObservedArea(points[2]),true,
    "Long capture gaps retain the area's silhouette, marked with a subdued dashed bridge");
  const gap=timedGapAt(points,(points[1].x+points[2].x)/2);
  assert.equal(gap?.durationMs,8000);
  assert.equal(timedGapAt(points,points[0].x),null);
});
test("ordinary Windows sampler pauses never tear all 24 logical CPU graphs",()=>{
  const times=[1000,2000,3000,6400,7400,8400];
  for(let cpu=0;cpu<24;cpu++){
    const data=times.map((_,i)=>20+cpu+i);
    const points=timeWindowPoints(data,times,300,60_000);
    assert.equal(points.length,data.length);
    assert.deepEqual(points.map(p=>p.startsSegment),[true,false,false,false,false,false]);
    assert.equal(points[3].x-points[2].x,3400*300/60_000,
      "A delayed capture keeps its honest wall-clock position");
    assert(points.every((p,i)=>i===0||joinsObservedArea(p)));
  }
});
test("invalid, duplicate and reversed timestamps fail closed",()=>{
  assert.deepEqual(timeWindowPoints([1,2],[10,10],200,60_000),[]);
  assert.deepEqual(timeWindowPoints([1,2],[20,10],200,60_000),[]);
  assert.deepEqual(timeWindowPoints([1,2],[20,NaN],200,60_000),[]);
  assert.deepEqual(timeWindowPoints([1,2],[10],200,60_000),[]);
  assert.deepEqual(timeWindowPoints([1,2],[10,20],-1,60_000),[]);
});
test("cursor inspection snaps to actual observations on a nonuniform time axis",()=>{
  const points=timeWindowPoints([10,20,30],[1000,2000,5500],600,6000);
  // Window begins at -500ms, giving x=150,250,600. Midpoints are
  // 200 and 425; nearest-sample selection must respect their actual x.
  assert.equal(closestTimedPoint(points,180)?.value,10);
  assert.equal(closestTimedPoint(points,310)?.value,20);
  assert.equal(closestTimedPoint(points,470)?.value,30);
  assert.equal(closestTimedPoint(points,590)?.value,30);
  assert.equal(closestTimedPoint([],200),null);
  assert.equal(closestTimedPoint(points,NaN),null);
});
test("non-finite samples never introduce a rendered fake zero",()=>{
  const points=timeWindowPoints([10,Infinity,30],[1000,2000,3000],600,60_000);
  assert.deepEqual(points.map(p=>p.value),[10,30]);
  assert.deepEqual(points.map(p=>p.startsSegment),[true,true]);
  assert.equal(points[1].gapBefore,"missing");
  assert.equal(joinsObservedArea(points[1]),false);
  assert.equal(timedGapAt(points,(points[0].x+points[1].x)/2),null);
});
