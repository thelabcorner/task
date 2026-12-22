import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {recordedDeviceKey,recordedDeviceSeries} from "../src/lib/recorded-device-series.ts";

const observation=(n,extra={})=>({group:"GPU",id:"gpu:1",name:"GPU load",
  unit:"%",source:"NVML",value:n,at:n*1000,monoAtMs:n*1000,sourceSequence:n,...extra});
const frame=(evidence,recordingSession="A")=>({evidence,recordingSession});
const match=observation(1);
const series=(frames,item=match,session="A")=>
  recordedDeviceSeries([item],frames,session).get(recordedDeviceKey(item));

test("source generations are deduplicated, independent of process ticks",()=>{
  assert.deepEqual(series([frame([observation(3)]),frame([observation(1)]),
    frame([observation(1)]),frame([observation(2)])]),{
    values:[1,2,3],timestamps:[1000,2000,3000]});
});
test("session, provider, unit and full measurement identity are isolated",()=>{
  assert.deepEqual(series([frame([observation(1)]),
    frame([observation(2)],"B"),frame([observation(3,{source:"WDDM"}),
      observation(4,{unit:"W"}),observation(5,{name:"GPU power"}),
      observation(6,{group:"Hardware"}),observation(7,{value:NaN})])]).values,[1]);
  assert.notEqual(recordedDeviceKey({...match,id:"x|y",name:"z"}),
    recordedDeviceKey({...match,id:"x",name:"y|z"}));
});
test("thumbnail work is bounded and native monotonic order survives a wall clock jump",()=>{
  const frames=Array.from({length:180},(_,i)=>frame([observation(i+1,{at:180000-i*1000})]));
  const result=series(frames);
  assert.equal(result.values.length,90);
  assert.equal(result.values[0],91);
  assert.equal(result.values.at(-1),180);
  assert.equal(result.timestamps.at(-1),180000);
});
test("legacy source observations and isolated fallback are not duplicated",()=>{
  const item=observation(7,{source:undefined,monoAtMs:undefined});
  assert.deepEqual(series([frame([observation(6)])],item),{values:[7],timestamps:[7000]});
  const legacy=observation(2,{monoAtMs:undefined});
  assert.deepEqual(series([frame([legacy]),frame([legacy])]).values,[2]);
});
test("historical rail has fixed geometry and cannot mount live canvas observers",()=>{
  const read=path=>readFileSync(new URL(path,import.meta.url),"utf8");
  const row=read("../src/components/performance-resource-rail.tsx");
  const list=read("../src/components/recorded-device-list.tsx");
  const spark=read("../src/components/recorded-device-sparkline.tsx");
  const css=read("../src/performance.css");
  const recorder=read("../src/flight-recorder-workbench.css");
  assert.match(list,/<PerformanceResourceItem key=\{id\} resource=\{resource\} historical/);
  assert.match(row,/\{historical\s*\? <RecordedDeviceSparkline[\s\S]*?: <span className="resource-item-preview"[\s\S]*?<PerformanceSparkline/);
  assert.match(spark,/viewBox="0 0 56 26" width="56" height="26"/);
  assert.doesNotMatch(spark,/<canvas|requestAnimationFrame|new ResizeObserver|new MutationObserver/);
  assert.match(css,/\.fr-device-index \.performance-sparkline\s*\{[^}]*width: 56px;[^}]*height: 26px;/);
  assert.match(recorder,/\.fr-device-index\.performance-workspace \.resource-item\s*\{[^}]*display:grid;[^}]*overflow:hidden;contain:layout paint;/);
  assert.match(recorder,/@container fr-device-index \(max-width:260px\)/);
});