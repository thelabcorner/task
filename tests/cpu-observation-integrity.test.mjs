import assert from "node:assert/strict";
import {test} from "node:test";
import {systemCpuValue} from "../src/lib/processes.ts";
import {EMPTY_MONITOR_GRAPH_HISTORY,mergeMonitorGraphHistory} from "../src/lib/monitor-graph-hydration.ts";
import {cpuHistorySeries} from "../src/lib/a-cpu-history.ts";
import {timeWindowPoints} from "../src/lib/performance-timeline.ts";
import {observedStats} from "../src/lib/performance-observed-stats.ts";
import {inspectionPointForSample,resolveRecorderHistoryInspection} from "../src/lib/performance-recorder-handoff.ts";
import {detectRecorderEvents} from "../src/lib/flight-recorder-model.ts";
const frame=(sequence,extra={})=>({sequence,capturedAt:sequence*1000,
  cpu:30,usedMemory:40,totalMemory:100,readBytesPerSec:0,writtenBytesPerSec:0,
  logicalCpuUsage:[30,30],...extra});
test("unready system CPU does not discard other valid telemetry or imply measured zero",()=>{
  const unready=frame(1,{cpu:0,systemCpuReady:false});
  const ready=frame(2,{cpu:0,systemCpuReady:true});
  assert(Number.isNaN(systemCpuValue(unready)));
  assert.equal(systemCpuValue(ready),0);
  const h=mergeMonitorGraphHistory(EMPTY_MONITOR_GRAPH_HISTORY,[unready,ready]);
  assert(Number.isNaN(h.cpu[0]));
  assert.equal(h.cpu[1],0);
  assert.deepEqual(h.memory,[40,40]);
  assert(Number.isNaN(h.logicalCpu[0][0]));
  assert.equal(cpuHistorySeries(h,"time").measured,1);
});
test("legacy replay cannot overwrite explicit system CPU readiness or provenance",()=>{
  let h=mergeMonitorGraphHistory(EMPTY_MONITOR_GRAPH_HISTORY,[
    frame(1,{cpu:0,systemCpuReady:false,systemCpuSource:"unavailable"}),
    frame(2,{systemCpuReady:true,systemCpuSource:"sysinfo"}),
  ]);
  h=mergeMonitorGraphHistory(h,[frame(1,{cpu:0}),frame(2,{cpu:99})]);
  assert(Number.isNaN(h.cpu[0]));
  assert.equal(h.cpu[1],30);
  assert.match(cpuHistorySeries(h,"time").source,/sysinfo/);
  h=mergeMonitorGraphHistory(h,[frame(3,{systemCpuReady:true,systemCpuSource:"nt-processor-time"})]);
  assert.match(cpuHistorySeries(h,"time").source,/mixed/);
});
test("late PDH observation replaces overlapping placeholders without retiming real samples",()=>{
  const h=mergeMonitorGraphHistory(EMPTY_MONITOR_GRAPH_HISTORY,[
    frame(1,{cpuUtilityPercent:20,cpuUtilityObservation:{observedAt:900,observedMonoMs:900,intervalMs:900}}),
    frame(2),
    frame(3,{cpuUtilityPercent:40,cpuUtilityObservation:{observedAt:1900,observedMonoMs:1900,intervalMs:1000}}),
  ]);
  const u=cpuHistorySeries(h,"utility");
  assert.deepEqual(u.timestamps,[900,1900]);
  assert.deepEqual(u.values,[20,40]);
  assert.deepEqual(u.sourceIndices,[0,2]);
  assert.equal(timeWindowPoints(u.values,u.timestamps,100,60000).length,2);
});
test("clock rollback recovery preserves newest epoch and original indices",()=>{
  const times=[10000,11000,5000,6000],values=[90,80,10,20];
  assert.deepEqual(timeWindowPoints(values,times,100,60000),[]);
  assert.deepEqual(timeWindowPoints(values,times,100,60000,true).map(p=>p.index),[2,3]);
  assert.equal(observedStats(values,times,60000,true).avg,15);
});
test("PDH chart click joins recorder frame identity, not its independent wall time",()=>{
  const point=inspectionPointForSample(0,900,[1000],[42],["session-a"]);
  assert.deepEqual(point,{capturedAt:1000,sequence:42,recordingSession:"session-a"});
  const result=resolveRecorderHistoryInspection([{capturedAt:1000,sequence:42,recordingSession:"session-a"}],point);
  assert.equal(result?.match,"exact");
});
test("unready system CPU cannot create a false high CPU threshold crossing",()=>{
  const a={...frame(1,{cpu:0,systemCpuReady:false}),durationMs:1,totalIoBytesPerSec:0,topCpu:[],topIo:[]};
  const b={...a,sequence:2,capturedAt:2000,cpu:90,systemCpuReady:true};
  assert(!detectRecorderEvents([a,b]).some(e=>e.kind==="cpu"));
});