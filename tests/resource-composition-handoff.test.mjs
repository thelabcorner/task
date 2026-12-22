import {test} from "node:test";
import assert from "node:assert/strict";
import {resolveRecorderInspection} from "../src/lib/flight-recorder-process-focus.ts";
const t=1796148000000;
const frames=[
  {sequence:100,capturedAt:t+1000},
  {sequence:101,capturedAt:t+1950},
  {sequence:102,capturedAt:t+3100},
];
test("exact process composition handoff resolves the native recorder generation",()=>{
  assert.deepEqual(resolveRecorderInspection(frames,101,t+1900),frames[1]);
  assert.deepEqual(resolveRecorderInspection(frames,101,undefined),frames[1]);
});
test("frame sequence reuse across a restarted recorder cannot hijack a timestamp",()=>{
  assert.equal(resolveRecorderInspection(frames,101,t+60000),null);
  assert.deepEqual(resolveRecorderInspection(frames,101,t+3000),frames[1]);
});
test("a missing/evicted native frame navigates only to a genuinely nearby observation",()=>{
  assert.deepEqual(resolveRecorderInspection(frames,99,t+2180),frames[1]);
  assert.equal(resolveRecorderInspection(frames,99,t-10000),null);
  assert.equal(resolveRecorderInspection(frames,99,undefined),null);
  assert.equal(resolveRecorderInspection([],101,t+1950),null);
});
