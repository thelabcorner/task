import test from "node:test";
import assert from "node:assert/strict";
import { processKey } from "../src/lib/processes.ts";
import { getProcessReputation, getReputationWorkState, setProcessReputation,
  setReputationWorkState, subscribeReputationIdentity } from "../src/lib/process-reputation-store.ts";

const score={sha256:"b".repeat(64),found:true,detections:0,engines:78,provider:"sigcheck"};

test("manual inspector and virtualized column use the same exact FILETIME identity",()=>{
  const row={pid:83123,startedAt:1790000000,creationTicks:"134069393931238888"};
  const key=processKey(row);
  assert.equal(key,"83123:134069393931238888");
  setProcessReputation(key,score);
  assert.equal(getProcessReputation(key),score);
  assert.equal(getProcessReputation("83123:1790000000"),undefined,
    "seconds are intentionally not equivalent to a full Windows creation token");
});

test("only mounted cells subscribed to the changed identity are notified",()=>{
  const a="83124:134069393931238889",b="83125:134069393931238890";
  let aCalls=0,bCalls=0;
  const offA=subscribeReputationIdentity(a,()=>aCalls++);
  const offB=subscribeReputationIdentity(b,()=>bCalls++);
  setReputationWorkState(a,{status:"queued"});
  assert.equal(getReputationWorkState(a)?.status,"queued");
  assert.equal(aCalls,1);
  assert.equal(bCalls,0);
  setReputationWorkState(a,{status:"checking"});
  assert.equal(aCalls,2);
  setProcessReputation(a,score);
  assert.equal(getReputationWorkState(a),undefined);
  assert.equal(aCalls,3);
  assert.equal(bCalls,0);
  offA();offB();
  setReputationWorkState(b,{status:"queued"});
  assert.equal(bCalls,0);
});
