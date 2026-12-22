import assert from "node:assert/strict";
import {test} from "node:test";
import {createEvidenceReplayGate,createDeviceEvidenceReader} from "../src/lib/native-evidence-replay.ts";
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test("one native replay on mount without a timer or repeated polling",async()=>{
  let reads=0;
  const observed=[];
  const gate=createEvidenceReplayGate(async()=>{reads++;return [1,2,3]},points=>observed.push(points));
  gate.wake();
  await flush();
  assert.equal(reads,1);
  assert.deepEqual(observed,[[1,2,3]]);
  await flush();await flush();
  assert.equal(reads,1,"no background JS polling");
  gate.close();
});

test("slow pre-minimize query cannot resurrect stale history after suspend",async()=>{
  const finish=[];
  const observed=[];
  const gate=createEvidenceReplayGate(
    ()=>new Promise(resolve=>finish.push(resolve)),
    points=>observed.push(points),
  );
  gate.wake();
  gate.suspend();
  finish[0]([1]);
  await flush();
  assert.deepEqual(observed,[]);
  gate.resume();
  finish[1]([2]);
  await flush();
  assert.deepEqual(observed,[[2]]);
  gate.close();
});

test("out-of-order asynchronous results never overwrite the latest resume",async()=>{
  const finish=[];
  const observed=[];
  const gate=createEvidenceReplayGate(()=>new Promise(resolve=>finish.push(resolve)),
    value=>observed.push(value));
  gate.wake();
  gate.resume();
  finish[1]("new");
  await flush();
  finish[0]("old");
  await flush();
  assert.deepEqual(observed,["new"]);
  gate.close();
});

test("read failures are contained and later valid refreshes remain possible",async()=>{
  let index=0;
  const observed=[];
  const gate=createEvidenceReplayGate(async()=>{
    if(index++===0)throw new Error("simulated native recorder unavailable");
    return 42;
  },value=>observed.push(value));
  gate.wake();await flush();
  gate.resume();await flush();
  assert.deepEqual(observed,[42]);
  gate.close();
});

test("unmounted React keeper cannot commit outstanding native results",async()=>{
  let finish;
  let count=0;
  const gate=createEvidenceReplayGate(()=>new Promise(resolve=>{finish=resolve}),()=>count++);
  gate.wake();gate.close();finish(42);await flush();
  assert.equal(count,0);
  gate.resume();gate.wake();await flush();
  assert.equal(count,0);
});

test("device graph replay requests compact native-only projection without full process history",async()=>{
  const names=[];
  const read=createDeviceEvidenceReader(async(command,args)=>{
    names.push([command,args]);
    return [{sequence:3,capturedAt:300,evidence:[]}];
  });
  assert.equal((await read())[0].sequence,3);
  assert.equal((await read())[0].sequence,3);
  assert.deepEqual(names,[
    ["get_device_evidence_since",{sequence:0,limit:180}],
    ["get_device_evidence_since",{sequence:0,limit:180}],
  ]);
});

test("old native Task executable gets a single compatibility probe then legacy fallback",async()=>{
  const names=[];
  const read=createDeviceEvidenceReader(async(command)=>{
    names.push(command);
    if(command==="get_device_evidence_since") throw new Error("unknown IPC command");
    return [{sequence:1,evidence:[{id:"disk:0"}]}];
  },90);
  assert.equal((await read())[0].sequence,1);
  assert.equal((await read())[0].sequence,1);
  assert.deepEqual(names,[
    "get_device_evidence_since","get_history_since","get_history_since"
  ]);
});

test("native permission, timeout and recorder errors never silently fallback to huge IPC frames",async()=>{
  for(const message of ["Access denied","Native history temporarily unavailable","IPC timed out"]){
    const names=[];
    const read=createDeviceEvidenceReader(async(command)=>{
      names.push(command);
      throw new Error(message);
    });
    await assert.rejects(read(),new RegExp(message));
    assert.deepEqual(names,["get_device_evidence_since"]);
  }
});

test("device reader rejects an unbounded native history transfer",()=>{
  for(const limit of [0,-1,361,Infinity,NaN,1.5])
    assert.throws(()=>createDeviceEvidenceReader(async()=>[],limit),RangeError);
});
