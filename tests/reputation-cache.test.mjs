import test from "node:test";
import assert from "node:assert/strict";
import { AutoReputationCoordinator } from "../src/lib/reputation-batch.ts";

test("native content-hash cache hits drain a batch without consuming remote rate budget",async()=>{
  let now=0;const calls=[],timers=new Map();
  const queue=new AutoReputationCoordinator(
    async candidate=>{calls.push({pid:candidate.pid,time:now});return {
      sha256:"a".repeat(64),found:true,malicious:0,suspicious:0,engineTotal:80,cacheHit:true,
    };},()=>{},()=>now,
    (callback,delay)=>{timers.set(1,{callback,delay});return 1;},
    id=>timers.delete(id),
  );
  const rows=Array.from({length:8},(_,i)=>({
    pid:70000+i,startedAt:6000+i,creationTicks:String(133900000010000000n+BigInt(i)),
    name:"p"+i,executable:"C:\\Windows\\System32\\notepad.exe",
  }));
  queue.update(true,rows);
  for(let i=0;i<100;i++)await Promise.resolve();
  assert.equal(calls.length,8,"Cached hashes should finish without 22s network spacing");
  assert.equal(queue.stats.checked,8);
  assert.equal(timers.size,0);
  queue.stop();
});
