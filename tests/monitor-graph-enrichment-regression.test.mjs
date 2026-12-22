import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_MONITOR_GRAPH_HISTORY, mergeMonitorGraphHistory } from "../src/lib/monitor-graph-hydration.ts";

const frame = (overrides={})=>({
  sequence:17,capturedAt:1793500000000,cpu:23,usedMemory:42,
  totalMemory:100,readBytesPerSec:100,writtenBytesPerSec:200,
  ...overrides,
});

test("a replay cannot erase live per-core readings, but must enrich PDH Utility and cadence",()=>{
  const live=mergeMonitorGraphHistory(EMPTY_MONITOR_GRAPH_HISTORY,[
    frame({logicalCpuUsage:[16,29],cpuUtilityPercent:null,
      capturedMonoMs:0,reducedCadence:false}),
  ]);
  const replay=mergeMonitorGraphHistory(live,[
    frame({logicalCpuUsage:undefined,cpuUtilityPercent:148.5,
      capturedMonoMs:543210,reducedCadence:true}),
  ]);
  assert.deepEqual(replay.sequences,[17]);
  assert.deepEqual(replay.logicalCpu,[[16],[29]]);
  assert.deepEqual(replay.cpuUtility,[148.5],
    "missing core data must not discard measured Utility");
  assert.deepEqual(replay.capturedMonoMs,[543210]);
  assert.deepEqual(replay.reducedCadence,[true]);
});
test("a later old-format replay does not downgrade measured Utility, cadence or monotonic time",()=>{
  const rich=mergeMonitorGraphHistory(EMPTY_MONITOR_GRAPH_HISTORY,[
    frame({logicalCpuUsage:[12,18],cpuUtilityPercent:130,
      capturedMonoMs:43210,reducedCadence:true}),
  ]);
  const legacy=mergeMonitorGraphHistory(rich,[frame({logicalCpuUsage:undefined})]);
  assert.deepEqual(legacy.logicalCpu,[[12],[18]]);
  assert.deepEqual(legacy.cpuUtility,[130]);
  assert.deepEqual(legacy.capturedMonoMs,[43210]);
  assert.deepEqual(legacy.reducedCadence,[true]);
});
test("a real 0 percent Utility is preserved and not confused with an unknown NaN",()=>{
  const sampled=mergeMonitorGraphHistory(EMPTY_MONITOR_GRAPH_HISTORY,[
    frame({logicalCpuUsage:[1],cpuUtilityPercent:0}),
  ]);
  assert.deepEqual(sampled.cpuUtility,[0]);
  const unknown=mergeMonitorGraphHistory(sampled,[frame({logicalCpuUsage:undefined,
    cpuUtilityPercent:null})]);
  assert.deepEqual(unknown.cpuUtility,[0]);
});
