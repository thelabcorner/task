import test from "node:test";
import assert from "node:assert/strict";
import {matchingHistoricalProcess,observedProcessTrail} from "../src/lib/flight-recorder-process-focus.ts";
const historical=(seq,creationTicks)=>({sequence:seq,capturedAt:1000*seq,
  cpu:0,usedMemory:1,totalMemory:2,processCount:2,durationMs:5,totalIoBytesPerSec:0,
  topCpu:[{pid:700,name:"old.exe",creationTicks,startedAt:20,cpu:45,memory:100,ioBytesPerSec:10}],
  topIo:[]});
test("historical trajectory cannot confuse recycled PID and does not invent zero",()=>{
  const focus={pid:700,name:"old.exe",startedAt:20,creationTicks:"90071992547410001"};
  const frames=[historical(1,focus.creationTicks),
    historical(2,"90071992547410002"),
    {...historical(3,focus.creationTicks),topCpu:[]}];
  assert(matchingHistoricalProcess(frames[0],focus));
  assert.equal(matchingHistoricalProcess(frames[1],focus),null);
  const history=observedProcessTrail(frames,focus);
  assert.equal(history.length,3);
  assert.deepEqual(history.map(x=>x.process?.cpu??null),[45,null,null]);
});
