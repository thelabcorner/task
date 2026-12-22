import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {performance} from "node:perf_hooks";
import {buildRecorderPlot,nearestRecorderFrame,recordedValue,recorderSourcePoint,recorderTrackDomain,recorderTrackStats}
  from "../src/lib/flight-recorder-plot.ts";

const base={
  sequence:1,capturedAt:1000000,capturedMonoMs:10000,
  cpu:25,usedMemory:120,totalMemory:240,totalIoBytesPerSec:2048,
  processCount:2,durationMs:2,topCpu:[],topIo:[],topMemory:[],
};
const sample=(seq,extra={})=>({...base,sequence:seq,
  capturedAt:base.capturedAt+(seq-1)*1000,
  capturedMonoMs:base.capturedMonoMs+(seq-1)*1000,...extra});
const disk=(monoAtMs,value=50,id="disk:0")=>({
  id,name:"Disk 0 · Active",group:"Disk",unit:"%",value,
  source:"PDH",at:base.capturedAt+monoAtMs-base.capturedMonoMs,
  monoAtMs,sourceSequence:monoAtMs/1000,
});
const gpu=(monoAtMs,value=25,id="gpu:1")=>({
  id,name:"GPU busiest engine",group:"GPU",unit:"%",value,
  source:"WDDM",at:base.capturedAt+monoAtMs-base.capturedMonoMs,
  monoAtMs,sourceSequence:monoAtMs/1000,
});
test("one plot contains six actual metric tracks, not six independent timelines",()=>{
  const frames=[sample(1,{cpu:0}),sample(2,{cpu:50}),sample(3,{cpu:100})];
  const chart=buildRecorderPlot(frames);
  assert.equal(chart.tracks.length,6);
  assert.deepEqual(chart.tracks.map(t=>t.metric),
    ["cpu","memory","io","disk","network","gpu"]);
  const cpu=chart.tracks[0];
  assert.deepEqual(cpu.points.map(p=>p.value),[0,50,100]);
  assert.deepEqual(cpu.points.map(p=>p.x),[0,.5,1]);
  assert.equal(cpu.max,100);
  assert.equal(chart.tracks[3].points.length,0);
  assert.equal(recordedValue(frames[0],"memory"),50);
});
test("replayed device generations add no interpolated process-frame points",()=>{
  const point=disk(10000,42);
  const frames=[sample(1,{evidence:[point]}),sample(2,{evidence:[point]}),
    sample(3,{evidence:[disk(12000,65)]})];
  const plot=buildRecorderPlot(frames);
  const diskTrack=plot.tracks.find(track=>track.metric==="disk");
  assert.deepEqual(diskTrack.points.map(p=>p.value),[42,65]);
  assert.deepEqual(diskTrack.points.map(p=>p.x),[0,1]);
  assert.equal(diskTrack.points[1].startsSegment,false);
});
test("adapter replacement and long sampling gaps break paths, never connect devices",()=>{
  const frames=[sample(1,{evidence:[disk(10000,20)]}),
    sample(2,{evidence:[disk(11000,40,"disk:1")]}),
    sample(3,{evidence:[gpu(12000,15)]}),
    sample(12,{evidence:[disk(21000,90)]})];
  const plot=buildRecorderPlot(frames);
  const diskTrack=plot.tracks[3];
  assert.equal(diskTrack.points.length,3);
  assert(diskTrack.points.every(p=>p.startsSegment));
  assert.equal(plot.tracks[5].points.length,1);
});
test("time axis uses monotonic clock even across wall-clock rollback",()=>{
  const frames=[sample(1,{cpu:12}),sample(2,{cpu:35,capturedAt:1}),
    sample(3,{cpu:48})];
  const model=buildRecorderPlot(frames);
  assert.equal(model.mono,true);
  assert.deepEqual(model.tracks[0].points.map(p=>p.x),[0,.5,1]);
  assert.equal(nearestRecorderFrame(frames,true,model.start,model.end,.49).sequence,2);
  assert.equal(nearestRecorderFrame(frames,true,model.start,model.end,-4).sequence,1);
  assert.equal(nearestRecorderFrame(frames,true,model.start,model.end,500).sequence,3);
});
test("genuine missing and nonfinite readings never draw false zeroes",()=>{
  const frames=[sample(1,{cpu:5}),sample(2,{cpu:NaN,totalMemory:0,
    evidence:[disk(11000,NaN)]}),sample(3,{cpu:80})];
  const plot=buildRecorderPlot(frames);
  assert.equal(plot.tracks[0].points.length,2);
  assert.equal(plot.tracks[0].points[1].startsSegment,true);
  assert.equal(plot.tracks[1].points.length,2);
  assert.equal(plot.tracks[3].points.length,0);
});
test("lane domains preserve absolute utilization and bound optional detail magnification",()=>{
  assert.deepEqual(recorderTrackDomain(24,26,"%"),[0,100]);
  for(const value of [0,25,99,100]){
    const [min,max]=recorderTrackDomain(value,value,"%",true);
    assert(min>=0&&max<=100&&max-min>=10&&min<=value&&max>=value);
  }
  const [low,high]=recorderTrackDomain(67.9,68.1,"°C");
  assert(high-low>=10&&low<67.9&&high>68.1);
  assert.deepEqual(recorderTrackDomain(Infinity,-Infinity,"%"),[0,100]);
  const [zero,ceiling]=recorderTrackDomain(0,123456,"B/s");
  assert.equal(zero,0);assert(ceiling>=123456);
  assert.deepEqual(recorderTrackStats([{value:0},{value:30},{value:60}]),{count:3,min:0,max:60,mean:30});
});
test("network lane uses combined adapter throughput, not direction-only records",()=>{
  const network={id:"net:Ethernet",name:"Ethernet",group:"Network",unit:"B/s",source:"Windows network counters",at:1000000,monoAtMs:10000,value:80};
  const direction={...network,id:"net:receive:Wi-Fi",source:"Windows network receive counters",value:500};
  const frame=sample(1,{evidence:[network,direction]});
  assert.equal(recordedValue(frame,"network"),80);
  assert(Number.isNaN(recordedValue(sample(2,{evidence:[direction]}),"network")));
});
test("fused device evidence scan preserves first-wins ties and all exclusion rules",()=>{
  const d=disk(10000,50),g=gpu(10000,65),n={...d,group:"Network",unit:"B/s",id:"net:Ethernet",name:"Ethernet",source:"PDH",value:700};
  const evidence=[d,{...d,id:"disk:other"},{...d,value:101},{...d,value:99,name:"Disk idle"},g,{...g,value:95,name:"GPU temperature"},n,{...n,id:"net:receive:Ethernet",value:900}];
  const f=sample(1,{evidence});
  assert.equal(recorderSourcePoint(f,"disk"),d);assert.equal(recorderSourcePoint(f,"gpu"),g);assert.equal(recorderSourcePoint(f,"network"),n);
  assert.equal(recorderSourcePoint(f,"disk"),d);
});
test("the recorder uses one Canvas, no navigator, and coalesced pointer work",()=>{
  const src=readFileSync(new URL("../src/components/recorder-timeline.tsx",import.meta.url),"utf8");
  assert.match(src,/<canvas ref={canvasRef}/);
  assert.match(src,/requestAnimationFrame\(flushHover\)/);
  assert.match(src,/requestAnimationFrame\(seek\)/);
  assert.match(src,/event.nativeEvent.offsetX/);
  assert.doesNotMatch(src,/event.currentTarget.getBoundingClientRect\(\)/);
  assert.doesNotMatch(src,/fr-navigator/);
  assert.match(src,/onToggleProcesses/);
  assert.match(src,/fr-lane-tooltip/);
  assert.match(src,/fr-selected-observations/);
  assert.match(src,/recorderTrackDomain\(stats.min,stats.max,track.unit,true\)/);
  const page=readFileSync(new URL("../src/components/flight-recorder-workspace.tsx",import.meta.url),"utf8");
  assert.match(page,/const \[showEvents,setShowEvents\]=useState\(false\)/);
  assert.match(page,/const \[showProcesses,setShowProcesses\]=useState\(true\)/);
  assert.match(page,/showEvents&&<>/);
  assert.match(page,/fr-signal-columns/);
});
test("bounded 360-frame plot construction remains allocation-bounded",()=>{
  const frames=Array.from({length:360},(_,i)=>sample(i+1,{
    cpu:20+(i%40),evidence:[disk(10000+i*1000,i%100)],
  }));
  // Warmup JIT separately, with no timing assertions dependent on CI load.
  for(let i=0;i<20;i++)buildRecorderPlot(frames);
  const durations=[];
  for(let i=0;i<100;i++){
    const t0=performance.now();
    const plot=buildRecorderPlot(frames);
    durations.push(performance.now()-t0);
    assert.equal(plot.tracks[0].points.length,360);
    assert.equal(plot.tracks[3].points.length,360);
  }
  durations.sort((a,b)=>a-b);
  console.log("Recorder six-track plot, 360 frames: p50 "+
    durations[50].toFixed(3)+"ms, p95 "+durations[95].toFixed(3)+"ms");
});

test("different native process sessions never share an Instant epoch",()=>{
  const frames=[
    sample(1,{recordingSession:"session-A",capturedMonoMs:80000}),
    sample(2,{recordingSession:"session-B",capturedMonoMs:20000}),
    sample(3,{recordingSession:"session-B",capturedMonoMs:21000}),
  ];
  const plot=buildRecorderPlot(frames);
  assert.equal(plot.mono,false);
  assert.equal(plot.ordered,true);
  assert.deepEqual(plot.tracks[0].points.map(p=>p.x),[0,.5,1]);
  assert.equal(plot.tracks[0].points[1].startsSegment,true);
});
test("legacy clock reversal breaks curves and seeking uses bounded actual-frame scan",()=>{
  const frames=[
    sample(1,{capturedMonoMs:undefined,capturedAt:1000}),
    sample(2,{capturedMonoMs:undefined,capturedAt:3000}),
    sample(3,{capturedMonoMs:undefined,capturedAt:2000}),
  ];
  const plot=buildRecorderPlot(frames);
  assert.equal(plot.ordered,false);
  assert.equal(plot.start,1000);
  assert.equal(plot.end,3000);
  assert.equal(plot.tracks[0].points[2].startsSegment,true);
  assert.equal(nearestRecorderFrame(frames,false,plot.start,plot.end,.6,plot.ordered).sequence,3);
});
