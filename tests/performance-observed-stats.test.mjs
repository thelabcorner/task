import test from "node:test";
import assert from "node:assert/strict";
import { observedStats } from "../src/lib/performance-observed-stats.ts";

test("real time window statistics do not treat sample count as seconds",()=>{
  const start=1_800_000_000_000;
  const values=[12,23,NaN,44,56,81];
  const timestamps=[start,start+1000,start+2000,start+70000,start+74000,start+78000];
  const s=observedStats(values,timestamps,60000);
  assert.equal(s.count,3);
  assert.equal(s.current,81);
  assert.equal(s.min,44);
  assert.equal(s.max,81);
  assert.equal(s.avg,(44+56+81)/3);
  const wide=observedStats(values,timestamps,90000);
  assert.equal(wide.count,5);
  assert.equal(wide.min,12);
});

test("nonfinite values and stale timestamps do not fabricate measurements",()=>{
  assert.deepEqual(observedStats([NaN,null??NaN],[10,20],60000),
    {current:null,min:null,max:null,avg:null,count:0});
  assert.equal(observedStats([5,12],[1000],60000).count,0);
  assert.equal(observedStats([2,3],[1000,2000],1000).count,2);
});
