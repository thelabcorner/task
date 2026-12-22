import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {observedDiskActivePercent,appendPhysicalDiskActiveHistory}
  from "../src/lib/disk-active-history.ts";
test("physical disk active time is a real bounded percent, not throughput",()=>{
  assert.equal(observedDiskActivePercent(0),0);
  assert.equal(observedDiskActivePercent(100),100);
  assert.equal(observedDiskActivePercent(73.25),73.25);
  for(const value of [null,undefined,NaN,Infinity,-1,100.01])
    assert(Number.isNaN(observedDiskActivePercent(value)),
      "unavailable/out-of-range native PDH metric must produce gap");
});
test("read/write bytes per second cannot fill an unavailable active percentage",()=>{
  const before=[23,42,16];
  const next=appendPhysicalDiskActiveHistory(before,null);
  assert.equal(next.length,4);
  assert(Number.isNaN(next[3]));
  assert.deepEqual(before,[23,42,16]);
  const measured=appendPhysicalDiskActiveHistory(next,0);
  assert.equal(measured[4],0);
  assert(Number.isNaN(measured[3]));
});
test("ring preserves exactly 90 measured/native generations and missing gaps",()=>{
  let result=[];
  for(let i=0;i<125;i++)
    result=appendPhysicalDiskActiveHistory(result,i%7===0?null:i%100);
  assert.equal(result.length,90);
  assert(Number.isNaN(result.at(-1))===false);
  assert(result.some(Number.isNaN));
  assert.throws(()=>appendPhysicalDiskActiveHistory([],0,0),/capacity/);
  assert.throws(()=>appendPhysicalDiskActiveHistory([],0,361),/capacity/);
});
test("source does not mix physical disk % utilization with B/s rates",()=>{
  const keeper=readFileSync(new URL("../src/components/performance-telemetry-keeper.tsx",
    import.meta.url),"utf8");
  const panel=readFileSync(new URL("../src/components/physical-disk-panel.tsx",
    import.meta.url),"utf8");
  assert(keeper.includes('appendPhysicalDiskActiveHistory('));
  assert(keeper.includes('disk.activePercent,HISTORY'));
  assert(!keeper.includes('disk.activePercent ?? ((disk.readBytesPerSec'));
  assert(!keeper.includes('if (disk.activePercent !== null || disk.readBytesPerSec !== null'),
    "Every observed native disk generation, including all-null, must append a graph gap and timestamp");
  assert(keeper.includes('disk.readBytesPerSec);'));
  assert(keeper.includes('disk.writeBytesPerSec);'));
  assert(panel.includes('["active", "Active time"]'));
  assert(!panel.includes('["active", "Disk time"]'));
});
