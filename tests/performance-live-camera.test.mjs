import assert from "node:assert/strict";
import { test } from "node:test";
import {
  liveCameraEnd, retargetLiveCamera, liveCameraDuration, LIVE_CAMERA_MAX_DURATION_MS,
  timeWindowPoints, reduceTimedPoints, closestTimedPoint, timedGapAt,
} from "../src/lib/performance-timeline.ts";

test("live camera moves continuously and never morphs observed values", () => {
  const end=1_797_280_000_000;
  const old=retargetLiveCamera(null,end,0,true,1200,60_000);
  const camera=retargetLiveCamera(old,end+905,1000,true,1200,60_000);
  assert.equal(liveCameraEnd(camera,1000),end);
  assert.equal(liveCameraEnd(camera,1000+camera.duration/2),end+452.5);
  assert.equal(liveCameraEnd(camera,1000+camera.duration),end+905);
  assert(camera.duration>0&&camera.duration<=LIVE_CAMERA_MAX_DURATION_MS);
  const points=timeWindowPoints([90,10,80],[end-1000,end,end+905],1200,60_000,false,end+905);
  const oldX=points[1].x+905*1200/60_000;
  assert.equal(oldX,1200);
  assert.deepEqual(points.map(p=>p.value),[90,10,80]);
});

test("retargeting during an animation starts at its current camera position", () => {
  const a=retargetLiveCamera(null,10_000,0,true,1200,60_000);
  const b=retargetLiveCamera(a,11_000,100,true,1200,60_000);
  const c=retargetLiveCamera(b,12_000,130,true,1200,60_000);
  assert.equal(c.from,liveCameraEnd(b,130));
  assert.equal(retargetLiveCamera(c,12_000,150,true,1200,60_000),c);
  for(const [end,animate] of [[8_000,true],[99_000,true],[13_000,false]]){
    const next=retargetLiveCamera(c,end,300,animate,1200,60_000);
    assert.equal(next.from,end);
    assert.equal(next.to,end);
    assert.equal(next.duration,0);
    assert.equal(liveCameraEnd(next,300),end);
  }
});

test("live motion is short, displacement-aware and bypassed for tiny shifts and gaps", () => {
  assert.equal(liveCameraDuration(1000,1200,3_600_000),0);
  assert.equal(liveCameraDuration(1000,1200,300_000),36);
  assert.equal(liveCameraDuration(1000,1200,60_000),84);
  assert.equal(liveCameraDuration(1000,1200,30_000),LIVE_CAMERA_MAX_DURATION_MS);
  assert.equal(liveCameraDuration(1000,1200,10_000),0);
  assert.equal(liveCameraDuration(3000,1200,300_000),0);
  for(const delta of [0,-1,NaN,Infinity])
    assert.equal(liveCameraDuration(delta,1200,60_000),0);
  for(const width of [0,-1,NaN,Infinity])
    assert.equal(liveCameraDuration(1000,width,60_000),0);
  const a=retargetLiveCamera(null,1000,0,true,1200,3_600_000);
  const b=retargetLiveCamera(a,2000,1000,true,1200,3_600_000);
  assert.equal(b.duration,0);
  assert.equal(liveCameraEnd(b,1000),2000);
});

test("absolute window includes real neighbours even at epoch-millisecond precision", () => {
  const t=1_797_280_000_000;
  const points=timeWindowPoints([1,2,3,4,5],[t,t+1000,t+2000,t+3000,t+4000],100,2000,false,t+3000);
  assert.deepEqual(points.map(p=>p.index),[0,1,2,3,4]);
  assert.equal(points[3].x,100);
  assert.equal(closestTimedPoint(points,99,0,100)?.index,3);
  assert.equal(closestTimedPoint(points,0,1,100),null);
  assert.equal(closestTimedPoint(points,0,0,100)?.index,1);
});

test("render-only reduction preserves extrema, endpoints and gaps in chronological order", () => {
  const t=1_797_280_000_000;
  const samples=Array.from({length:4000},(_,i)=>({
    index:i,time:t+i,value:i===103?99:i===104?1:40,x:i/100,
    startsSegment:i===0||i===2000||i===3000,
    ...(i===2000?{gapBefore:"time"}:i===3000?{gapBefore:"missing"}:{})
  }));
  const reduced=reduceTimedPoints(samples,40,4000);
  assert(reduced.length<=40*4+12, String(reduced.length));
  for(const i of [0,103,104,1999,2000,2999,3000,3999])
    assert(reduced.includes(samples[i]),"missing sample "+i);
  assert(reduced.every((p,i)=>i===0||p.index>reduced[i-1].index));
  assert.equal(samples.length,4000);
  assert.equal(reduceTimedPoints(samples,2000,4000),samples);
  assert.equal(timedGapAt(samples,19.995)?.end.index,2000);
  assert.equal(timedGapAt(samples,20),null);
  assert.equal(timedGapAt(samples,29.995),null);
});
