import assert from "node:assert/strict";
import {test} from "node:test";
import {createFrameScheduler} from "../src/lib/frame-scheduler.ts";

function fixture(){
  let next=0;const native=new Map();
  const scheduler=createFrameScheduler(cb=>{const id=next++;native.set(id,cb);return id;},id=>native.delete(id));
  const tick=time=>{const callbacks=[...native.values()];native.clear();for(const cb of callbacks)cb(time);};
  return {scheduler,native,tick};
}
test("six animations share one native frame and one timestamp",()=>{
  const {scheduler,native,tick}=fixture();const times=[];
  for(let i=0;i<6;i++)scheduler.request(t=>times.push(t));
  assert.equal(native.size,1);tick(42);assert.deepEqual(times,Array(6).fill(42));assert.equal(native.size,0);
});
test("cancel during flush, reentrant scheduling and idle teardown",()=>{
  const {scheduler,native,tick}=fixture();const calls=[];let b;
  scheduler.request(()=>{calls.push("a");scheduler.cancel(b);scheduler.request(()=>calls.push("next"));});
  b=scheduler.request(()=>calls.push("b"));
  tick(1);assert.deepEqual(calls,["a"]);assert.equal(native.size,1);
  tick(2);assert.deepEqual(calls,["a","next"]);assert.equal(native.size,0);
  const id=scheduler.request(()=>calls.push("cancelled"));scheduler.cancel(id);assert.equal(native.size,0);tick(3);assert.deepEqual(calls,["a","next"]);
});