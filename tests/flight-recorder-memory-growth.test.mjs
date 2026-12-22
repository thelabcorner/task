import test from "node:test";
import assert from "node:assert/strict";
import {detectRecorderEvents} from "../src/lib/flight-recorder-model.ts";
const MiB=1024*1024;
const process=(pid,ticks,privateMiB)=>({
 pid,startedAt:100,creationTicks:ticks,name:"editor.exe",
 cpu:2,memory:privateMiB*MiB,ioBytesPerSec:0,
});
const frame=(sequence,time,rows)=>({
 sequence,capturedAt:1_000_000+time,capturedMonoMs:10_000+time,
 cpu:10,totalMemory:16*1024**3,usedMemory:4*1024**3,
 processCount:100,durationMs:3,totalIoBytesPerSec:0,
 topCpu:[],topIo:[],topMemory:rows,
});
test("recorded private working set growth is an observed, noncausal signal",()=>{
 const events=detectRecorderEvents([
  frame(1,0,[process(44,"a",140)]),
  frame(2,1000,[process(44,"a",250)]),
  frame(3,2000,[process(44,"a",420)]),
  frame(4,3000,[process(44,"a",421)]),
  frame(5,4000,[process(44,"a",720)]),
 ]);
 const growth=events.filter(x=>x.kind==="growth");
 assert.equal(growth.length,2);
 assert.deepEqual(growth.map(x=>x.sequence),[5,3]);
 assert.match(growth[0].description,/Not proof of a memory leak/);
 assert.equal(growth[0].value,300*MiB);
});
test("PID reuse, long gaps and missing top-eight appearances do not fake growth",()=>{
 const events=detectRecorderEvents([
  frame(1,0,[process(44,"old",140)]),
  frame(2,1000,[process(44,"new",800)]),
  frame(3,70_000,[process(44,"new",1100)]),
 ]);
 assert.equal(events.filter(x=>x.kind==="growth").length,0);
 const noEvidence=detectRecorderEvents([
  frame(1,0,[process(44,"old",140)]),
  frame(2,1000,[]),
  frame(3,2000,[process(44,"new",1000)]),
 ]);
 assert.equal(noEvidence.filter(x=>x.kind==="growth").length,0);
});
test("sysinfo fallback identifies resident rather than native private working set",()=>{
  const start=frame(1,0,[process(44,"p1",100)]);
  const end=frame(2,1000,[process(44,"p1",500)]);
  start.memoryKind="resident";end.memoryKind="resident";
  const growth=detectRecorderEvents([start,end]).find(x=>x.kind==="growth");
  assert.match(growth.title,/Resident working-set increase/);
  assert.match(growth.description,/resident working set/);
});
