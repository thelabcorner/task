import {test} from "node:test";
import assert from "node:assert/strict";
import {mergeRecorderFrames,detectRecorderEvents} from "../src/lib/flight-recorder-model.ts";
import {correlateRecordedFrame} from "../src/lib/flight-recorder-correlation.ts";
import {makeRecorderExport} from "../src/lib/flight-recorder-export.ts";

const sample=(sequence,fields={})=>({
  sequence,capturedAt:sequence*1000,cpu:20,usedMemory:200,totalMemory:1000,
  processCount:10,durationMs:3,totalIoBytesPerSec:100,topCpu:[],topIo:[],...fields,
});
test("native captured evidence persists even after every frontend chart history is evicted",()=>{
  const at=500_000;
  const evidence=[
    {id:"disk:0",name:"Disk 0 · Active",group:"Disk",unit:"%",
      value:90,at:at-1800,source:"Windows PDH"},
    {id:"net:Ethernet",name:"Ethernet",group:"Network",unit:"B/s",
      value:1_250_000,at:at+400,source:"Windows network counters"},
    {id:"gpu:GPU-1",name:"GPU load",group:"GPU",unit:"%",
      value:82,at:at-500,source:"NVIDIA NVML"},
    {id:"ohm:/amdcpu/0/temperature/0",name:"CPU package",group:"Hardware",
      unit:"°C",value:69,at:at-1200,source:"OpenHardwareMonitor WMI"},
  ];
  const frame=sample(500,{capturedAt:at,evidence});
  const found=correlateRecordedFrame(frame,{},{});
  assert.equal(found.length,4);
  assert.deepEqual(new Set(found.map(x=>x.group)),new Set(["Disk","Network","GPU","Hardware"]));
  assert.equal(found.find(x=>x.group==="Disk").offsetMs,-1800);
  assert(found.every(x=>x.source));
  const outdated=correlateRecordedFrame(frame,{
    "time:disk:0":[at],"disk:0":[5],
  },{});
  assert.equal(outdated.find(x=>x.group==="Disk").value,90);
  const merged=mergeRecorderFrames([],[frame]);
  assert.deepEqual(merged[0].evidence,evidence);
  const report=makeRecorderExport([frame],frame,[],found,"incident");
  assert.equal(report.frames[0].evidence.length,4);
  assert.equal(report.correlatedReadings.length,4);
});
test("correlation is bounded and fair across source families",()=>{
  const frame=sample(250,{capturedAt:250000,evidence:[
    ...Array.from({length:12},(_,i)=>({
      id:"disk:"+i,name:"Disk "+i,group:"Disk",unit:"%",
      value:i*7,at:250000,source:"PDH",
    })),
    {id:"gpu:1",name:"GPU",group:"GPU",unit:"%",value:75,at:250000,source:"NVML"},
    {id:"net:0",name:"Ethernet",group:"Network",unit:"B/s",value:10,at:246499,source:"Network"},
    {id:"ohm:/cpu",name:"Thermal",group:"Hardware",unit:"°C",value:55,at:250000,source:"OHM"},
    {id:"gpu:2",name:"Stale",group:"GPU",unit:"%",value:95,at:240000,source:"NVML"},
  ]});
  const result=correlateRecordedFrame(frame,{},{});
  assert.equal(result.filter(x=>x.group==="Disk").length,6);
  assert(result.some(x=>x.group==="GPU"&&x.value===75));
  assert(result.some(x=>x.group==="Hardware"));
  assert(!result.some(x=>x.name==="Stale"));
  assert(!result.some(x=>x.group==="Network"));
});
test("8-second minimized cadence is not reported as unexpected collection failure",()=>{
  const minimized=detectRecorderEvents([
    sample(1,{capturedAt:1000,reducedCadence:true}),
    sample(2,{capturedAt:9000,reducedCadence:true}),
  ]);
  assert.equal(minimized.length,1);
  assert.equal(minimized[0].kind,"cadence");
  assert.equal(detectRecorderEvents([
    sample(1,{capturedAt:1000}),sample(2,{capturedAt:9000}),
  ])[0].kind,"gap");
});
test("device signals require two distinct observed source generations, not replayed frame values",()=>{
  const evidence=(at,disk,gpu,temperature)=>[
    {id:"disk:0",name:"Disk 0 · Active",group:"Disk",unit:"%",
      value:disk,at,source:"PDH"},
    {id:"gpu:GPU0",name:"GPU · GPU load",group:"GPU",unit:"%",
      value:gpu,at,source:"NVML"},
    {id:"ohm:/amdcpu/0/temp",name:"/amdcpu/0 · CPU Package",
      group:"Hardware",unit:"°C",value:temperature,at,source:"OHM"},
  ];
  const frames=[
    sample(1,{evidence:evidence(1000,90,75,79)}),
    sample(2,{evidence:evidence(1000,90,75,79)}), // duplicate source acquisition
    sample(3,{evidence:evidence(3000,96,97,91)}),
    sample(4,{evidence:evidence(3000,96,97,91)}), // re-used provider snapshot
    sample(5,{evidence:evidence(5000,96,97,91)}),
  ];
  const events=detectRecorderEvents(frames);
  assert.deepEqual(events.map(event=>event.kind).sort(),["disk","gpu","thermal"]);
  assert.equal(new Set(events.map(event=>event.id)).size,3);
  assert(events.every(event=>event.capturedAt===3000));
  assert(events.every(event=>event.description.includes("not proof of a fault")));
});
