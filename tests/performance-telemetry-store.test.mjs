import test from "node:test";
import assert from "node:assert/strict";
import {
  getPerformanceTelemetry, publishPerformanceTelemetry, subscribePerformanceTelemetry,
} from "../src/lib/performance-telemetry-store.ts";
import { observedCountInWindow } from "../src/lib/performance-timeline.ts";

const disk=(sequence)=>({sequence,status:"ready",capturedAt:sequence*1_000,
  disks:[{instance:"0 C:",activePercent:7}]});
const base=()=>{
  const prev=getPerformanceTelemetry();
  return {disks:prev.disks,devices:prev.devices,nvidia:prev.nvidia,
    wddm:prev.wddm,histories:prev.histories};
};

test("renderless telemetry store keeps disk, ethernet and GPU history across view unmounts",()=>{
  const records=[];
  const a=subscribePerformanceTelemetry(()=>records.push(getPerformanceTelemetry()));
  const samples={"disk:0 C:":[1,2,3],"net:Ethernet":[1400,1800,1300],
    "gpu:0":[8,13,16],"time:net:Ethernet":[1,2,3]};
  const state={...base(),disks:{snapshot:disk(1),error:null},histories:samples};
  publishPerformanceTelemetry(state);
  assert.equal(getPerformanceTelemetry().histories,samples);
  assert.equal(records.length,1);
  // Simulate the visual PerformanceWorkspace unsubscribing on navigation.
  a();
  const frames={"disk:0 C:":[1,2,3,4],"net:Ethernet":[1400,1800,1300,900],
    "gpu:0":[8,13,16,11],"time:net:Ethernet":[1,2,3,4]};
  publishPerformanceTelemetry({...state,disks:{snapshot:disk(2),error:null},histories:frames});
  assert.equal(records.length,1,"off-tab renderer must not be notified");
  let remounted=0;
  const b=subscribePerformanceTelemetry(()=>remounted++);
  assert.deepEqual(getPerformanceTelemetry().histories["net:Ethernet"],[1400,1800,1300,900]);
  assert.deepEqual(getPerformanceTelemetry().histories["disk:0 C:"],[1,2,3,4]);
  assert.deepEqual(getPerformanceTelemetry().histories["gpu:0"],[8,13,16,11]);
  publishPerformanceTelemetry(getPerformanceTelemetry());
  assert.equal(remounted,0,"unchanged snapshots must not trigger a React redraw");
  b();
});

test("no retained subscriber after leaving Performance view",()=>{
  let calls=0;
  const stop=subscribePerformanceTelemetry(()=>calls++);
  stop();stop();
  publishPerformanceTelemetry({...base(),histories:{"net:Ethernet":[7]}});
  assert.equal(calls,0);
});

test("graph labels count measured observations in time, not buffer capacity",()=>{
  const t=1800000000000;
  const samples=[1,2,3,NaN,4,5];
  const times=[t-120000,t-90000,t-60000,t-45000,t-20000,t];
  assert.equal(observedCountInWindow(samples,times,60_000),3);
  assert.equal(observedCountInWindow(samples,times,90_000),4);
  assert.equal(observedCountInWindow([],[],60_000),0);
  assert.equal(observedCountInWindow([1,2],[t-5000,t],60_000),2);
});
