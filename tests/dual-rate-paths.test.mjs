import assert from "node:assert/strict";
import { test } from "node:test";
import { timeWindowPoints } from "../src/lib/performance-timeline.ts";
import { dualRatePaths } from "../src/lib/dual-rate-paths.ts";

test("disk/network dual-rate graph never paints solid across unmeasured 8-second gap",()=>{
  const observations=timeWindowPoints([10,20,30,40],
    [1_000,2_000,10_000,11_000],1_000,60_000);
  const result=dualRatePaths(observations,128,100);
  assert.equal((result.observed.match(/(?:^| )M/g)||[]).length,2);
  assert.equal((result.observed.match(/ L/g)||[]).length,2);
  assert.equal((result.unobserved.match(/(?:^| )M/g)||[]).length,1);
  assert.equal((result.unobserved.match(/ L/g)||[]).length,1);
});
test("non-finite samples are not bridged even by dashed stroke",()=>{
  const observations=timeWindowPoints([10,NaN,30],[1_000,2_000,3_000],1_000,60_000);
  const result=dualRatePaths(observations,128,100);
  assert.equal((result.observed.match(/(?:^| )M/g)||[]).length,2);
  assert.equal(result.unobserved,"");
});
test("isolated sample, invalid geometry and no observations fail closed",()=>{
  const single=timeWindowPoints([10],[1000],1000,60_000);
  assert.match(dualRatePaths(single,128,100).observed,/^M/);
  assert.equal(dualRatePaths(single,0,100).observed,"");
  assert.equal(dualRatePaths(single,128,0).observed,"");
  assert.equal(dualRatePaths([],128,100).unobserved,"");
});
