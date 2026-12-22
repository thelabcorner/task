import assert from "node:assert/strict";
import { test } from "node:test";
import { dashSparkSeries } from "../src/lib/dash-model.ts";

test("dashboard bucket identities remain stable through pruning and append", () => {
  const at = Array.from({length: 600}, (_,i)=> 1700000000000 + i*1000);
  const values = at.map((_,i)=>i%37);
  const first = dashSparkSeries({at:at.slice(0,500),values:values.slice(0,500)},90,900000);
  const next = dashSparkSeries({at:at.slice(1,501),values:values.slice(1,501)},90,900000);
  assert(first.at.length <= 90 && next.at.length <= 90);
  const old = new Map(first.at.map((time,i)=>[time,first.values[i]]));
  for (const [i,time] of next.at.entries()) {
    if (i>0 && i<next.at.length-1) assert.equal(next.values[i],old.get(time));
  }
  const sparse = dashSparkSeries({at:[100,200],values:[2,3]},90,900000);
  assert.deepEqual(sparse.at,[100,200]);
  const gaps = dashSparkSeries({at:[...at.slice(0,100),...at.slice(300)],values:[...values.slice(0,100),...values.slice(300)]},90,900000);
  assert(gaps.values.some(Number.isNaN));
});
