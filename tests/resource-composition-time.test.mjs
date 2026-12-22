import {test} from "node:test";
import assert from "node:assert/strict";
import {
  COMPOSITION_MIN_SPAN_MS, COMPOSITION_MAX_SPAN_MS,
  earliestTimeEnd,zoomCompositionTime,panCompositionTime,
} from "../src/lib/resource-composition-time.ts";

const beginning=1_000_000;
const now=beginning+300_000;

test("temporal zoom is anchored to cursor when not limited by retained history",()=>{
  const initial={spanMs:60_000,endAt:now-50_000};
  for(const fraction of [0,.15,.5,.8,1]){
    const before=initial.endAt-(1-fraction)*initial.spanMs;
    const changed=zoomCompositionTime(initial,beginning,now,fraction,-450);
    const actual=(changed.endAt??now)-(1-fraction)*changed.spanMs;
    assert(Math.abs(actual-before)<=1,
      "timestamp below cursor should remain fixed, without vertical-axis zoom");
    assert(changed.spanMs<initial.spanMs);
  }
});

test("camera never navigates beyond retained history or into the future",()=>{
  const initial={spanMs:90_000,endAt:null};
  const expanded=zoomCompositionTime(initial,beginning,now,.5,10000);
  assert.equal(expanded.spanMs,COMPOSITION_MAX_SPAN_MS);
  assert.equal(expanded.endAt,null);
  const fullyZoomed=zoomCompositionTime(initial,beginning,now,.5,-10000);
  assert.equal(fullyZoomed.spanMs,COMPOSITION_MIN_SPAN_MS);
  assert(fullyZoomed.endAt===null||(fullyZoomed.endAt>=beginning+COMPOSITION_MIN_SPAN_MS&&fullyZoomed.endAt<now));
});

test("panning positive pointer delta moves toward older time, negative toward live",()=>{
  const initial={spanMs:30_000,endAt:now-70_000};
  const older=panCompositionTime(initial,beginning,now,100,300);
  assert.equal(older.endAt,now-80_000);
  const newer=panCompositionTime(initial,beginning,now,-100,300);
  assert.equal(newer.endAt,now-60_000);
  const boundedOld=panCompositionTime(initial,beginning,now,5000,300);
  assert.equal(boundedOld.endAt,beginning+30_000);
  const boundedNew=panCompositionTime(initial,beginning,now,-5000,300);
  assert.equal(boundedNew.endAt,null);
});

test("camera with fewer than one full viewport of recorded data stays at live",()=>{
  const late=beginning+12000;
  assert.equal(earliestTimeEnd(beginning,late,60_000),late);
  assert.equal(panCompositionTime({spanMs:60_000,endAt:null},beginning,late,10000,100).endAt,null);
  assert.equal(zoomCompositionTime({spanMs:60_000,endAt:null},beginning,late,.8,450).endAt,null);
});

test("invalid input and empty clocks do not produce NaN viewport state",()=>{
  const initial={spanMs:60_000,endAt:null};
  assert.deepEqual(zoomCompositionTime(initial,0,0,.5,200),initial);
  assert.deepEqual(zoomCompositionTime(initial,0,now,NaN,200),initial);
  assert.deepEqual(panCompositionTime(initial,beginning,now,100,0),initial);
  assert.deepEqual(panCompositionTime(initial,beginning,now,NaN,200),initial);
});
