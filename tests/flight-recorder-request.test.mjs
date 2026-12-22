import {test} from "node:test";
import assert from "node:assert/strict";
import {createLatestRequest} from "../src/lib/latest-request.ts";

test("range navigation bounds native work to running and latest pending requests",async()=>{
  const queue=createLatestRequest();const started=[];let finish;
  const first=queue.submit(()=>{started.push(1);return new Promise(resolve=>{finish=resolve;});});
  const discarded=queue.submit(async()=>{started.push(2);return 2;});
  const latest=queue.submit(async()=>{started.push(3);return 3;});
  assert.equal(await discarded,null);assert.deepEqual(started,[1]);
  finish(1);assert.equal(await first,1);assert.equal(await latest,3);assert.deepEqual(started,[1,3]);
});
test("cancel pending, and release the lane after a native error",async()=>{
  const queue=createLatestRequest();let reject;
  const first=queue.submit(()=>new Promise((_,r)=>{reject=r;}));
  const discarded=queue.submit(async()=>{throw Error("must not run");});
  queue.cancelPending();assert.equal(await discarded,null);
  const latest=queue.submit(async()=>42);
  const failed=assert.rejects(first,/native failure/);reject(Error("native failure"));
  await failed;assert.equal(await latest,42);
});