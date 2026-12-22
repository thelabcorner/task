import assert from "node:assert/strict";
import test from "node:test";
import { applyProcessEnvelope, classifyProcessDeltaFailure, ProcessDeltaDesync, busyProcessSnapshot } from "../src/lib/process-delta.ts";

const sample = (pid,ticks="133712345678900001",cpu=1) => ({
  pid, parentPid:null, startedAt:10, creationTicks:ticks, name:"editor.exe",
  executable:"C:\\editor.exe", cpu,cpuReady:true,cycleCpu:null,
  memory:4000,workingSet:4100,virtualMemory:10000,readBytesPerSec:700,
  writtenBytesPerSec:300,readBytesTotal:70000,writtenBytesTotal:30000,
  threadCount:4,handleCount:70,basePriority:8,sessionId:1,pageFaults:5,
  peakWorkingSet:6000,peakVirtualMemory:15000,
});
const snapshot=(seq,rows)=>({
  sequence:seq, capturedAt:seq*900, totalMemory:100000,usedMemory:60000,
  processCount:rows.length,durationMs:2,logicalCpus:16,
  cpu:35,readBytesPerSec:5000,writtenBytesPerSec:500,rows,
});
const fields=["cpu","cpuReady","cycleCpu","memory","workingSet",
  "virtualMemory","readBytesPerSec","writtenBytesPerSec",
  "readBytesTotal","writtenBytesTotal","threadCount","handleCount",
  "basePriority","sessionId","pageFaults","peakWorkingSet","peakVirtualMemory"];
const metrics=(before,after)=>{
  let mask=0;
  const values=[];
  for(let i=0;i<fields.length;i++)if(before[fields[i]]!==after[fields[i]]){
    mask|=1<<i;
    values.push(after[fields[i]]);
  }
  return [after.pid,mask,...values];
};
const delta=(before,after,extra={})=>({
  kind:"delta",data:{
    schemaVersion:2,
    baseSequence:before.sequence,
    snapshot:{...after,rows:[]},
    updated:[],added:[],removed:[],...extra,
  },
});
test("metric-only change preserves metadata, process order and untouched identity",()=>{
  const old=snapshot(1,[sample(50),sample(60)]);
  const newer={...old.rows[0],cpu:8.5,workingSet:null,handleCount:null,
    cycleCpu:2.25,readBytesTotal:100000};
  const next=snapshot(2,[newer,old.rows[1]]);
  const applied=applyProcessEnvelope(old,delta(old,next,{updated:[metrics(old.rows[0],newer)]}));
  assert.deepEqual(applied,next);
  assert.notStrictEqual(applied.rows[0],old.rows[0]);
  assert.strictEqual(applied.rows[1],old.rows[1]);
  assert.equal(applied.rows[0].creationTicks,old.rows[0].creationTicks);
});
test("legacy idle row is excluded from the displayed roster without corrupting the native delta base",()=>{
  const idle={...sample(0,"0",73.7),name:"<system>"};
  const system={...sample(4,"133712345678900004",2.1),name:"System"};
  const worker=sample(50,"133712345678900050",5);
  const raw=snapshot(1,[idle,system,worker]);
  const decoded=applyProcessEnvelope(null,{kind:"full",data:raw});
  const visible=busyProcessSnapshot(decoded);
  assert.deepEqual(visible.rows,[system,worker]);
  assert.equal(visible.processCount,2);
  assert.equal(visible.cpu,raw.cpu);
  assert.equal(decoded.processCount,3);
  assert.strictEqual(decoded.rows[0],idle);
  assert.strictEqual(visible.rows[0],decoded.rows[1]);
  const newIdle={...idle,cpu:90};
  const newWorker={...worker,cpu:3};
  const next=snapshot(2,[newIdle,system,newWorker]);
  const decodedNext=applyProcessEnvelope(decoded,delta(decoded,next,{
    updated:[metrics(idle,newIdle),metrics(worker,newWorker)],
  }));
  assert.deepEqual(decodedNext,next);
  const visibleNext=busyProcessSnapshot(decodedNext);
  assert.deepEqual(visibleNext.rows,[system,newWorker]);
  assert.strictEqual(visibleNext.rows[0],visible.rows[0]);
  assert.equal(visibleNext.processCount,2);
  assert.equal(visibleNext.cpu,raw.cpu);
  // Migration to a fixed host may remove the idle row via an ordinary delta.
  const fixed=snapshot(3,[system,newWorker]);
  const fixedDecoded=applyProcessEnvelope(decodedNext,delta(decodedNext,fixed,{
    removed:[0],order:[4,50],
  }));
  assert.deepEqual(fixedDecoded,fixed);
  assert.strictEqual(busyProcessSnapshot(fixedDecoded),fixedDecoded,
    "corrected hosts should pay no extra roster allocation");
});

test("same-second recycled PID is replaced and old selection identity cannot survive",()=>{
  const old=snapshot(1,[sample(50,"100"),sample(60,"200")]);
  const fresh=sample(50,"101");
  const next=snapshot(2,[old.rows[1],fresh]);
  const result=applyProcessEnvelope(old,delta(old,next,{
    updated:[],added:[fresh],order:[60,50],
  }));
  assert.deepEqual(result,next);
  assert.notStrictEqual(result.rows[1],old.rows[0]);
  assert.equal(result.rows[1].creationTicks,"101");
});
test("additions, termination and reordered native enumeration roundtrip",()=>{
  const old=snapshot(1,[sample(10),sample(20),sample(30)]);
  const next=snapshot(2,[old.rows[2],sample(40),old.rows[0]]);
  assert.deepEqual(applyProcessEnvelope(old,delta(old,next,{
    added:[next.rows[1]],removed:[20],order:[30,40,10],
  })),next);
});
test("skipped native generations remain valid against exact client base; corrupted packets reject",()=>{
  const old=snapshot(1,[sample(1),sample(2)]);
  const next=snapshot(3,old.rows);
  assert.deepEqual(applyProcessEnvelope(old,delta(old,next)),next);
  assert.throws(()=>applyProcessEnvelope(snapshot(2,old.rows),delta(old,next)),ProcessDeltaDesync);
  const valid=snapshot(2,old.rows);
  assert.throws(()=>applyProcessEnvelope(null,delta(old,valid)),ProcessDeltaDesync);
  assert.throws(()=>applyProcessEnvelope(old,delta(old,valid,{order:[1,1]})),ProcessDeltaDesync);
  assert.throws(()=>applyProcessEnvelope(old,delta(old,valid,{removed:[500]})),ProcessDeltaDesync);
  assert.throws(()=>applyProcessEnvelope(old,delta(old,valid,{updated:[[1,1,null]]})),ProcessDeltaDesync);
  assert.throws(()=>applyProcessEnvelope(old,delta(old,valid,{updated:[[1,1<<17,1]]})),ProcessDeltaDesync);
  assert.throws(()=>applyProcessEnvelope(old,delta(old,valid,{updated:[[1,3,22]]})),ProcessDeltaDesync);
  assert.throws(()=>applyProcessEnvelope(old,delta(old,valid,{updated:[[1,2,4]]})),ProcessDeltaDesync);
});
test("full resync retains React structural sharing and never substitutes a missing zero",()=>{
  const before=snapshot(1,[sample(30),sample(40)]);
  const next=snapshot(9,[{...before.rows[0],threadCount:null},{...before.rows[1]}]);
  const applied=applyProcessEnvelope(before,{kind:"full",data:next});
  assert.strictEqual(applied.rows[1],before.rows[1]);
  assert.equal(applied.rows[0].threadCount,null);
});
test("older native 18-slot tuples remain valid during frontend HMR",()=>{
  const old=snapshot(1,[sample(1),sample(2)]);
  const fresh={...old.rows[0],cpu:4.5,cycleCpu:null,handleCount:null};
  const next=snapshot(2,[fresh,old.rows[1]]);
  const wire=fields.map(key=>fresh[key]);
  const result=applyProcessEnvelope(old,delta(old,next,{
    schemaVersion:undefined,updated:[[fresh.pid,...wire]],
  }));
  assert.deepEqual(result,next);
  assert.strictEqual(result.rows[1],old.rows[1]);
});
test("all 17 mask positions preserve exact values, nulls and unchanged row references",()=>{
  const old=snapshot(1,[sample(50),sample(60)]);
  const nextRow={...old.rows[0],cpu:3.25,cpuReady:false,cycleCpu:9.5,
    memory:7000,workingSet:null,virtualMemory:9000,readBytesPerSec:10,
    writtenBytesPerSec:20,readBytesTotal:1234,writtenBytesTotal:2345,
    threadCount:null,handleCount:null,basePriority:null,sessionId:null,
    pageFaults:null,peakWorkingSet:null,peakVirtualMemory:null};
  const next=snapshot(6,[nextRow,old.rows[1]]);
  const patch=metrics(old.rows[0],nextRow);
  assert.equal(patch[1],(1<<17)-1);
  assert.equal(patch.length,19);
  const result=applyProcessEnvelope(old,delta(old,next,{updated:[patch]}));
  assert.deepEqual(result,next);
  assert.strictEqual(result.rows[1],old.rows[1]);
});

test("v3 sparse IPC updates cumulative CPU time without retransmitting process metadata",()=>{
  const old=snapshot(1,[{...sample(40),cpuTimeMs:1000},sample(50)]);
  const nextRow={...old.rows[0],cpuTimeMs:7_200_500};
  const next=snapshot(2,[nextRow,old.rows[1]]);
  const wire=delta(old,next,{schemaVersion:3,
    updated:[[40,1<<17,7_200_500]]});
  const received=applyProcessEnvelope(old,wire);
  assert.deepEqual(received,next);
  assert.strictEqual(received.rows[1],old.rows[1]);
  assert.equal(received.rows[0].creationTicks,old.rows[0].creationTicks);
});
test("CPU time unknown is null, v2 sparse packets forbid v3 field and unknown bits",()=>{
  const old=snapshot(1,[{...sample(40),cpuTimeMs:null}]);
  const nextRow={...old.rows[0],cpuTimeMs:0};
  const next=snapshot(2,[nextRow]);
  const wire=delta(old,next,{schemaVersion:3,updated:[[40,1<<17,0]]});
  assert.equal(applyProcessEnvelope(old,wire).rows[0].cpuTimeMs,0);
  assert.throws(()=>applyProcessEnvelope(old,delta(old,next,{
    schemaVersion:2,updated:[[40,1<<17,0]],
  })),ProcessDeltaDesync);
  assert.throws(()=>applyProcessEnvelope(old,delta(old,next,{
    schemaVersion:3,updated:[[40,1<<18,12]],
  })),ProcessDeltaDesync);
  assert.throws(()=>applyProcessEnvelope(old,delta(old,next,{
    schemaVersion:4,updated:[],
  })),ProcessDeltaDesync);
});


test("delta resync classification escalates only repeated typed decode failures",()=>{
  const error = new ProcessDeltaDesync();
  assert.equal(error.name, "ProcessDeltaDesync");
  assert.equal(error.code, "PROCESS_DELTA_DESYNC");
  assert.deepEqual(classifyProcessDeltaFailure(error,0),{failures:1,fallbackToFull:false});
  assert.deepEqual(classifyProcessDeltaFailure(error,1),{failures:2,fallbackToFull:false});
  assert.deepEqual(classifyProcessDeltaFailure(error,2),{failures:3,fallbackToFull:true});
  assert.deepEqual(classifyProcessDeltaFailure(error,99),{failures:3,fallbackToFull:true});
  assert.deepEqual(classifyProcessDeltaFailure(error,-1),{failures:1,fallbackToFull:false});
  assert.deepEqual(classifyProcessDeltaFailure({name:"ProcessDeltaDesync",code:"PROCESS_DELTA_DESYNC"},0),
    {failures:1,fallbackToFull:false}, "constructor may change across hot reload");
  assert.equal(classifyProcessDeltaFailure({name:"ProcessDeltaDesync",code:"OTHER_ERROR"},0),null);
  assert.equal(classifyProcessDeltaFailure(new Error("native sampler unavailable"),2),null);
  assert.equal(classifyProcessDeltaFailure("native IPC failed",0),null);
});
