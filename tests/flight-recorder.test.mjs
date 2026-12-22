import test from "node:test";
import assert from "node:assert/strict";
import {mergeRecorderFrames,detectRecorderEvents,findCurrentIdentity,busyRecorderFrame} from "../src/lib/flight-recorder-model.ts";
import {closestReading,correlateFrame} from "../src/lib/flight-recorder-correlation.ts";
import {makeRecorderExport} from "../src/lib/flight-recorder-export.ts";
const sample=(seq,changes={})=>({
  sequence:seq,capturedAt:seq*1000,cpu:20,usedMemory:20,totalMemory:100,
  processCount:10,durationMs:3,totalIoBytesPerSec:200,
  topCpu:[],topIo:[],...changes,
});
test("recorder merge preserves monotone unique bounded frames",()=>{
  const old=Array.from({length:300},(_,i)=>sample(i+1));
  const fresh=Array.from({length:150},(_,i)=>sample(i+251));
  const merged=mergeRecorderFrames(old,fresh);
  assert.equal(merged.length,360);
  assert.equal(merged[0].sequence,41);
  assert.equal(merged.at(-1).sequence,400);
  assert.equal(new Set(merged.map(f=>f.sequence)).size,360);
  assert.deepEqual(mergeRecorderFrames(merged,[],360),merged);
  assert.deepEqual(mergeRecorderFrames(merged,[sample(399)],360),merged);
  assert.equal(mergeRecorderFrames(merged,[],360),merged);
  assert.equal(mergeRecorderFrames(merged,[sample(399)],360),merged);
});
test("legacy Flight Recorder leaders exclude PID 0 without rewriting recorded evidence",()=>{
  const idle={pid:0,creationTicks:"0",startedAt:0,name:"<system>",cpu:73.7,memory:1024,ioBytesPerSec:10};
  const system={...idle,pid:4,creationTicks:"10",name:"System",cpu:2.1};
  const raw=sample(1,{cpu:25.9,topCpu:[idle,system],topMemory:[idle,system],topIo:[idle]});
  const corrected=busyRecorderFrame(raw);
  assert.deepEqual(corrected.topCpu,[system]);
  assert.deepEqual(corrected.topMemory,[system]);
  assert.deepEqual(corrected.topIo,[]);
  assert.equal(corrected.legacyIdleExcluded,true);
  assert.equal(corrected.cpu,25.9);
  assert.equal(corrected.processCount,raw.processCount);
  assert.deepEqual(raw.topCpu,[idle,system]);
  assert.strictEqual(busyRecorderFrame(corrected),corrected);
  assert.strictEqual(busyRecorderFrame(sample(2)).legacyIdleExcluded,undefined);
  assert.deepEqual(mergeRecorderFrames([], [raw]),[corrected]);
  assert.equal(findCurrentIdentity(idle,[idle]),null);
  const exported=makeRecorderExport([corrected],corrected,[],[],"window");
  assert.equal(exported.frames[0].legacyIdleExcluded,true,
    "a view-derived historical export retains correction provenance");
});
test("signals fire on threshold crossing and native collection gap, not every high sample",()=>{
  const frames=[
    sample(1),sample(2,{cpu:86,totalIoBytesPerSec:110*1024*1024}),
    sample(3,{cpu:90,totalIoBytesPerSec:111*1024*1024,
      usedMemory:96,durationMs:350}),
    sample(10,{cpu:30,usedMemory:30,durationMs:5}),
  ];
  const events=detectRecorderEvents(frames);
  assert.deepEqual(events.map(x=>x.kind).sort(),["cpu","gap","io","memory","sampler"]);
  assert.equal(events.filter(x=>x.kind==="cpu").length,1);
  assert.equal(detectRecorderEvents([sample(1,{cpu:95,usedMemory:98,
    totalIoBytesPerSec:200*1024*1024,durationMs:400})]).length,0,
    "A high first sample cannot establish a threshold transition");
});
test("strict historical identity prevents PID recycling and machine-wide errors",()=>{
  const old={pid:1337,creationTicks:"13371337133713371",startedAt:1000};
  assert.equal(findCurrentIdentity(old,[{pid:1337,creationTicks:"13371337133713372",startedAt:1000}]),null);
  assert(findCurrentIdentity(old,[{pid:1337,creationTicks:"13371337133713371",startedAt:1000}]));
  assert.equal(findCurrentIdentity({pid:3,startedAt:1000},
    [{pid:3,startedAt:1001}]),null);
});
test("temporal join uses closest observed sample, not future/current value",()=>{
  assert.deepEqual(closestReading([1,2],[1000,7000],1500,3500),
    {value:1,at:1000,offsetMs:-500});
  assert.equal(closestReading([1,2],[1000,7000],4500,1000),null);
  assert.equal(closestReading([1,NaN],[1000,1900],1900,3500)?.value,1);
  assert.equal(closestReading([1],[1000,2000],1000),null);
  const correlated=correlateFrame(10000,{
    "time:disk:0":[7000,9800,16000],"disk:0":[10,31,50],
    "time:net:eth":[1000,9000],"net:eth":[10,2048],
  },{
    "ohm:/amdcpu/0/temperature/0":{
      id:"ohm:/amdcpu/0/temperature/0",parent:"/amdcpu/0",
      kind:"Temperature",unit:"°C",misses:0,
      points:[{at:9800,value:58},{at:23000,value:80}],
    },
    "ohm:/lpc/temperature/0":{
      id:"ohm:/lpc/temperature/0",parent:"/lpc",
      kind:"Temperature",unit:"°C",misses:0,points:[{at:10000,value:99}],
    },
  });
  assert.deepEqual(correlated.map(c=>c.group).sort(),["Disk","Hardware","Network"]);
  assert(correlated.every(c=>Math.abs(c.offsetMs)<=3500));
  assert.equal(correlated.find(c=>c.group==="Hardware").value,58);
});
test("incident export is bounded, versioned and includes only observed time window",()=>{
  const frames=Array.from({length:130},(_,i)=>sample(i+1));
  const selected=frames[65];
  const incident=makeRecorderExport(frames,selected,[],[],"incident",
    new Date("2026-10-13T18:00:00Z"));
  assert.equal(incident.schema,"task.flight-recorder.v1");
  assert.equal(incident.frames.length,61);
  assert.equal(incident.frames[0].sequence,36);
  assert.equal(incident.frames.at(-1).sequence,96);
  assert.equal(incident.source.toleranceMs,3500);
  assert.equal(incident.selectedSequence,66);
  assert.equal(incident.exportedAt,"2026-10-13T18:00:00.000Z");
  assert.equal(makeRecorderExport(frames,selected,[],[],"window").frames.length,130);
});
