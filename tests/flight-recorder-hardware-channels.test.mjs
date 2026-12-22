import test from "node:test";
import assert from "node:assert/strict";
import {buildRecordedHardwareIndex,windowRecordedHardwareIndex,hardwareKey,closestRecordedHardware} from "../src/lib/recorded-hardware-history.ts";
import {buildRecorderPlot} from "../src/lib/flight-recorder-plot.ts";
import {composeRecorderTracks,defaultHardwareKeys,changeHardwareKey,normalizeRecorderChannels,MAX_HARDWARE_CHANNELS} from "../src/lib/recorder-hardware-channels.ts";

const frame=(sequence,hardwareSnapshots=[],extra={})=>({sequence,capturedAt:100000+sequence*1000,capturedMonoMs:sequence*1000,
  recordingSession:"A",cpu:20,usedMemory:50,totalMemory:100,totalIoBytesPerSec:0,hardwareSnapshots,...extra});
const snapshot=(seq,at,value,extra={})=>({sequence:seq,capturedAt:100000+at,capturedMonoMs:at,source:"OHM",
  status:"ready",sensors:[{id:"temp",name:"CPU package",parent:"cpu",kind:"Temperature",unit:"°C",value}],...extra});
const key=hardwareKey("OHM","temp");
const compose=(frames,mode="hardware",keys=[key])=>composeRecorderTracks(buildRecorderPlot(frames),buildRecordedHardwareIndex(frames),mode,keys);
test("all modes share the process-clock domain and real acquisition times",()=>{
  const frames=[frame(1),frame(2,[snapshot(1,1500,-5)]),frame(3,[snapshot(2,2500,0)])];
  const sys=compose(frames,"system"),hw=compose(frames),both=compose(frames,"combined");
  assert.equal(sys.tracks.length,6);assert.equal(hw.tracks.length,1);assert.equal(both.tracks.length,7);
  assert.deepEqual(hw.tracks[0].points.map(p=>p.x),[.25,.75]);
  assert.deepEqual(hw.tracks[0].points.map(p=>p.value),[-5,0]);
  assert(hw.tracks[0].min<-5);assert(hw.tracks[0].max>0);
  assert.equal(hw.start,sys.start);assert.equal(hw.end,sys.end);
  assert.deepEqual(both.tracks.slice(0,6),sys.tracks);
});
test("missing and unavailable source generations break segments; stale samples are not repeated",()=>{
  const repeated=snapshot(1,1000,45);
  const frames=[frame(1,[repeated]),frame(2,[repeated]),frame(3,[snapshot(2,3000,null)]),
    frame(4,[snapshot(3,4000,47)]),frame(20,[snapshot(4,20000,49)])];
  const track=compose(frames).tracks[0];
  assert.deepEqual(track.points.map(p=>p.value),[45,47,49]);
  assert(track.points.every(p=>p.startsSegment));
});
test("monotonic rollback ordering and separate native sessions",()=>{
  const mono=[frame(1,[snapshot(1,1000,1)]),frame(2,[snapshot(2,2000,2,{capturedAt:1})],{capturedAt:1}),frame(3)];
  assert.deepEqual(compose(mono).tracks[0].points.map(p=>p.value),[1,2]);
  const mixed=[frame(1,[snapshot(1,1000,1)]),frame(2,[snapshot(1,2000,2)],{recordingSession:"B"})];
  const plot=compose(mixed);
  assert.equal(plot.mono,false);assert(plot.tracks[0].points.every(p=>p.startsSegment));
  const series=buildRecordedHardwareIndex(mixed).sensors[0];
  assert.equal(closestRecordedHardware(series,mixed[1],3500,false).value,2);
});
test("channel persistence preserves actual native keys, empty selections, ordering, and bounds",()=>{
  const keys=Array.from({length:20},(_,i)=>hardwareKey("OHM","id"+i));
  const p=normalizeRecorderChannels({mode:"combined",keys:[key,key,...keys,42,"invalid"]});
  assert.equal(p.mode,"combined");assert.equal(p.keys.length,MAX_HARDWARE_CHANNELS);
  assert.equal(p.keys[0],key);
  assert.deepEqual(normalizeRecorderChannels({mode:"hardware",keys:[]}).keys,[]);
  assert.equal(normalizeRecorderChannels({mode:"bogus"}).keys,null);
  assert.deepEqual(changeHardwareKey([key,keys[0]],keys[0],"up"),[keys[0],key]);
  assert.deepEqual(changeHardwareKey([key],key,"toggle"),[]);
  assert.equal(changeHardwareKey(keys.slice(0,MAX_HARDWARE_CHANNELS),key,"toggle").length,MAX_HARDWARE_CHANNELS);
  assert.equal(compose([frame(1)],"hardware",[key]).tracks[0].points.length,0);
});
test("automatic channels select measured sensors without requiring live caches",()=>{
  const frames=[frame(1,[snapshot(1,1000,42)])];
  assert.deepEqual(defaultHardwareKeys(buildRecordedHardwareIndex(frames)),[key]);
  assert.deepEqual(defaultHardwareKeys(buildRecordedHardwareIndex([frame(1,[snapshot(1,1000,null)])])),[]);
});
test("late source generations are clipped by acquisition time, not carrier frame",()=>{
  const frames=[frame(1),frame(2),frame(3,[snapshot(1,1500,25)]),frame(4,[snapshot(2,3500,30)])];
  const plot=buildRecorderPlot(frames.slice(0,2));
  const index=windowRecordedHardwareIndex(buildRecordedHardwareIndex(frames),plot,"A");
  assert.equal(index.sensors.length,1);
  assert.deepEqual(composeRecorderTracks(plot,index,"hardware",[key]).tracks[0].points.map(p=>p.x),[.5]);
  assert.equal(windowRecordedHardwareIndex(buildRecordedHardwareIndex(frames),plot,"B").sensors.length,0);
});
test("omitted native source generations split otherwise adjacent observations",()=>{
  const frames=[frame(1,[snapshot(1,1000,25)]),frame(2,[snapshot(3,2000,28)])];
  assert(compose(frames).tracks[0].points.every(p=>p.startsSegment));
});
test("bounded acquisition lookup equals exact linear reference for both clocks and rollback",()=>{
  const frames=Array.from({length:360},(_,i)=>frame(i+1,[snapshot(i+1,(i+1)*1000,i%19===0?null:i)]));
  const index=buildRecordedHardwareIndex(frames),series=index.sensors[0];
  for(const points of [series.points,[...series.points].reverse(),series.points.map((p,i)=>i===200?{...p,monoAtMs:undefined}:p)]){
    const s={...series,points};const full={...index,sensors:[s]};
    for(const mono of [true,false]){
      const start=mono?150000:250000,end=start+10000;
      const expected=points.filter(p=>(!mono||p.recordingSession==="A")&&(mono?p.monoAtMs:p.at)>=start&&(mono?p.monoAtMs:p.at)<=end);
      assert.deepEqual(windowRecordedHardwareIndex(full,{start,end,mono},"A").sensors[0]?.points,expected);
      for(const f of [frames[0],frames[151],{...frames[200],recordingSession:"B"}]){
        const candidates=points.filter(p=>p.recordingSession===f.recordingSession&&(!mono||p.monoAtMs>0)).map(p=>({p,d:Math.abs(mono?p.monoAtMs-f.capturedMonoMs:p.at-f.capturedAt)})).filter(x=>x.d<=3500).sort((a,b)=>a.d-b.d||b.p.at-a.p.at);
        assert.equal(closestRecordedHardware(s,f,3500,mono),candidates[0]?.p??null);
      }
    }
  }
});
