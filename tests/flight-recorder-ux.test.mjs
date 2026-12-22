import test from "node:test";
import assert from "node:assert/strict";
import {filterRecorderEvents,validHistoricalTime} from "../src/lib/flight-recorder-ux.ts";
const base=[
  {sequence:2,capturedAt:1_000,kind:"cpu",
    title:"High CPU usage",description:"Application compilation peaked at 93%"},
  {sequence:4,capturedAt:2_000,kind:"disk",
    title:"Physical disk active",description:"Disk 0 busy at 98%"},
  {sequence:5,capturedAt:3_000,kind:"thermal",
    title:"High CPU temperature",description:"CPU Package 91°C"},
];
const label=at=>"T"+at;
test("signal search is case-insensitive and does not reorder recorded chronology",()=>{
  assert.deepEqual(filterRecorderEvents(base,"all"," cpu ",label).map(x=>x.sequence),[2,5]);
  assert.deepEqual(filterRecorderEvents(base,"disk"," 98% ",label).map(x=>x.sequence),[4]);
  assert.deepEqual(filterRecorderEvents(base,"all","t2000",label).map(x=>x.sequence),[4]);
  assert.deepEqual(filterRecorderEvents(base,"thermal","disk",label),[]);
  assert.equal(base.length,3);
});
test("historical jump validates local time without inventing or overflowing timestamps",()=>{
  assert.equal(validHistoricalTime(""),null);
  assert.equal(validHistoricalTime("anything"),null);
  assert.equal(validHistoricalTime("2026-13-99T16:40"),null);
  assert.equal(validHistoricalTime("bad-2026-10-14T13:15"),null);
  assert.equal(validHistoricalTime("2026-10-14T13:15"),new Date("2026-10-14T13:15").getTime());
});
