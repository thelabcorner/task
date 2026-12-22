import {test} from "node:test";
import assert from "node:assert/strict";
import {buildRecordedHardwareIndex,closestRecordedHardware,
  recordedHardwarePaths} from "../src/lib/recorded-hardware-history.ts";

const frame=(sequence,fields={})=>({sequence,capturedAt:sequence*1000,
  capturedMonoMs:sequence*1000,cpu:0,usedMemory:0,totalMemory:1,
  processCount:0,durationMs:0,totalIoBytesPerSec:0,topCpu:[],topIo:[],...fields});
const ohm=(sequence,at,sensors,status="ready")=>({
  sequence,capturedAt:at,capturedMonoMs:at+10,source:"OpenHardwareMonitor WMI",
  status,sensors,
});
const sensor=(id,value,kind="Temperature")=>({
  id,parent:"ohm:/amdcpu/0",name:id,kind,unit:kind==="Temperature"?"°C":"%",
  value,
});
test("records all 600 sensors from a source generation without artificial top-K truncation",()=>{
  const sensors=Array.from({length:600},(_,i)=>sensor("/amdcpu/0/temp/"+i,i/2));
  const captured=ohm(9,9000,sensors);
  const frames=[frame(9,{hardwareSnapshots:[captured]}),frame(10,{hardwareSnapshots:[captured]})];
  const result=buildRecordedHardwareIndex(frames);
  assert.equal(result.sensors.length,600);
  assert.equal(result.coverage.length,1);
  assert(result.sensors.every(series=>series.points.length===1));
  assert.equal(result.sensors.find(series=>series.id.endsWith("/599")).points[0].value,299.5);
});
test("null, legitimate zero and missing sensors never collapse into the same measurement",()=>{
  const frames=[
    frame(1,{hardwareSnapshots:[ohm(1,1000,[sensor("temp",58),sensor("voltage",0,"Load")])]}),
    frame(2,{hardwareSnapshots:[ohm(2,2000,[sensor("temp",null)])]}),
    frame(3,{hardwareSnapshots:[ohm(3,3000,[],"unavailable")]}),
    frame(4,{hardwareSnapshots:[ohm(4,4000,[sensor("temp",60)])]}),
  ];
  const out=buildRecordedHardwareIndex(frames);
  const t=out.sensors.find(s=>s.id==="temp");
  const v=out.sensors.find(s=>s.id==="voltage");
  assert.deepEqual(t.points.map(p=>p.value),[58,null,null,60]);
  assert.deepEqual(v.points.map(p=>p.value),[0,null,null,null]);
  assert.equal(out.coverage[2].status,"unavailable");
  assert.equal(closestRecordedHardware(t,frame(3)).quality,"unavailable");
});
test("historical hardware ignores stale source generations despite repeated process frames",()=>{
  const evidence={id:"ohm:/cpu/temp",name:"CPU temperature",group:"Hardware",unit:"°C",
    value:68,at:1000,sourceSequence:1,source:"OpenHardwareMonitor WMI"};
  const index=buildRecordedHardwareIndex([
    frame(1,{evidence:[evidence]}),frame(2,{evidence:[evidence]}),
    frame(10,{evidence:[{...evidence,at:10000,sourceSequence:2,value:72}]}),
  ]);
  const points=index.sensors[0].points;
  assert.equal(points.length,2);
  assert.equal(closestRecordedHardware(index.sensors[0],frame(6)),null);
  const plotted=recordedHardwarePaths(points,1000,10000);
  assert.equal(plotted.paths.length,2);
});
test("sparse native source data wins over duplicate legacy evidence",()=>{
  const index=buildRecordedHardwareIndex([frame(1,{
    hardwareSnapshots:[ohm(1,1000,[sensor("ohm:/cpu/temp",71)])],
    evidence:[{id:"ohm:/cpu/temp",name:"CPU temp",group:"Hardware",unit:"°C",
      value:70,at:1000,sourceSequence:1,source:"OpenHardwareMonitor WMI"}],
  })]);
  assert.equal(index.sensors.length,1);
  assert.equal(index.sensors[0].points.length,1);
  assert.equal(index.sensors[0].points[0].value,71);
});

test("recorded OHM and Libre identities never merge when their native paths overlap",()=>{
  const first="ohm:/amdcpu/0/temp",second="lhm:/amdcpu/0/temp";
  const frames=[
    frame(1,{hardwareSnapshots:[ohm(1,1000,[sensor(first,51)])]}),
    frame(2,{hardwareSnapshots:[{...ohm(2,2000,[sensor(second,62)]),source:"LibreHardwareMonitor WMI"}]}),
    frame(3,{hardwareSnapshots:[ohm(3,3000,[sensor(first,53)])]}),
  ];
  const out=buildRecordedHardwareIndex(frames);
  assert.equal(out.sensors.length,2);
  assert.deepEqual(out.sensors.find(s=>s.id===first).points.map(p=>p.value),[51,null,53]);
  assert.deepEqual(out.sensors.find(s=>s.id===second).points.map(p=>p.value),[62,null]);
});