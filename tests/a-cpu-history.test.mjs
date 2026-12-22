import assert from "node:assert/strict";
import {test} from "node:test";
import {
  EMPTY_MONITOR_GRAPH_HISTORY as EMPTY,
  mergeMonitorGraphHistory as merge,
} from "../src/lib/monitor-graph-hydration.ts";
import {
  CPU_HISTORY_SOURCES,
  cpuHistoryProvenance,
  cpuHistorySeries,
} from "../src/lib/a-cpu-history.ts";
import {
  observedCountInWindow,
  timeWindowPoints,
} from "../src/lib/performance-timeline.ts";

const frame = (sequence, props = {}) => ({
  sequence,
  capturedAt: 1_790_000_000_000 + sequence * 1000,
  cpu: sequence * 2,
  usedMemory: 40,
  totalMemory: 100,
  readBytesPerSec: sequence * 100,
  writtenBytesPerSec: sequence * 50,
  logicalCpuUsage: [sequence, sequence + 1],
  capturedMonoMs: sequence * 900,
  reducedCadence: false,
  ...props,
});

const at = (series, sequence) => {
  const index = series.timestamps.findIndex(timestamp =>
    timestamp === 1_790_000_000_000 + sequence * 1000);
  assert.notEqual(index, -1, "missing sequence " + sequence);
  return index;
};

test("first-visit history preserves measured Utility without relabelling CPU time", () => {
  const history = merge(EMPTY, [
    frame(1, {cpuUtilityPercent: 10}),
    frame(2, {cpuUtilityPercent: 20}),
    frame(3, {cpuUtilityPercent: 30}),
  ]);
  const time = cpuHistorySeries(history, "time");
  const utility = cpuHistorySeries(history, "utility");
  assert.deepEqual(time.values, [2, 4, 6]);
  assert.deepEqual(utility.values, [10, 20, 30]);
  assert.equal(time.label, "CPU time");
  assert.equal(utility.label, "CPU utility (PDH)");
  assert.match(time.source, /legacy or unqualified/);
  assert.match(utility.source, /PDH % Processor Utility/);
  assert.equal(time.measured, 3);
  assert.equal(utility.measured, 3);
  assert.equal(utility.available, true);
  assert.deepEqual(utility.timestamps, history.capturedAt);
  // The two sources are genuinely distinct values, not a relabel.
  assert.notDeepEqual(time.values, utility.values);
});

test("utility history counts each native observation once and uses its own clock", () => {
  const first = {observedAt: 1_790_000_000_900, observedMonoMs: 900, intervalMs: 900};
  const second = {observedAt: 1_790_000_002_900, observedMonoMs: 2900, intervalMs: 2000};
  let history = merge(EMPTY, [
    frame(1, {cpuUtilityPercent: 124, cpuUtilityObservation: first}),
    frame(2, {cpuUtilityPercent: 124, cpuUtilityObservation: first}),
  ]);
  history = merge(history, [frame(3, {cpuUtilityPercent: 124, cpuUtilityObservation: second})]);
  const utility = cpuHistorySeries(history, "utility");
  assert.deepEqual(utility.values, [124,124]);
  assert.deepEqual(utility.timestamps, [first.observedAt,second.observedAt]);
  assert.deepEqual(utility.sourceIndices, [0,2]);
  assert.equal(utility.measured, 2);
  assert.equal(utility.legacyUnqualified, 0);
  assert.equal(cpuHistoryProvenance(history).utilityMeasured, 2);
  assert.equal(cpuHistorySeries(history, "time").measured, 3);
});

test("live plus replay and out-of-order dropped frames count each observation once", () => {
  const first = {observedAt: 1_790_000_000_900, observedMonoMs: 900, intervalMs: 900};
  const second = {observedAt: 1_790_000_002_900, observedMonoMs: 2900, intervalMs: 2000};
  // Sequence 3 arrives before sequence 1; sequence 2 is dropped entirely.
  let history = merge(EMPTY, [frame(3, {cpuUtilityPercent: 124, cpuUtilityObservation: second})]);
  history = merge(history, [
    frame(1, {cpuUtilityPercent: 124, cpuUtilityObservation: first}),
    frame(4, {cpuUtilityPercent: 124, cpuUtilityObservation: first}),
  ]);
  // Live+replay duplicate for sequence 1 must not manufacture another point.
  history = merge(history, [frame(1, {cpuUtilityPercent: 124, cpuUtilityObservation: first})]);
  const utility = cpuHistorySeries(history, "utility");
  assert.deepEqual(history.sequences, [1, 3, 4]);
  assert.deepEqual(utility.values, [124, 124]);
  assert.deepEqual(utility.timestamps, [first.observedAt, second.observedAt]);
  assert.deepEqual(utility.sourceIndices, [0, 1]);
  assert.equal(utility.measured, 2);
  assert.equal(utility.legacyUnqualified, 0);
  assert.equal(cpuHistoryProvenance(history).utilityMeasured, 2);
  assert.equal(cpuHistorySeries(history, "time").measured, 3);
});

test("measured zero with an observation is distinct; legacy values are explicitly unqualified", () => {
  const observation = {observedAt: 1_790_000_000_900, observedMonoMs: 900, intervalMs: 900};
  const qualified = merge(EMPTY, [
    frame(1, {cpuUtilityPercent: 0, cpuUtilityObservation: observation}),
    frame(2, {cpuUtilityPercent: 0, cpuUtilityObservation: observation}),
  ]);
  const qualifiedUtility = cpuHistorySeries(qualified, "utility");
  assert.deepEqual(qualifiedUtility.values, [0]);
  assert.deepEqual(qualifiedUtility.timestamps, [observation.observedAt]);
  assert.equal(qualifiedUtility.measured, 1);
  assert.equal(qualifiedUtility.legacyUnqualified, 0);

  const legacy = merge(EMPTY, [
    frame(1, {cpuUtilityPercent: 0}),
    frame(2, {cpuUtilityPercent: 142.5, cpuUtilityObservation: {observedAt: 0, observedMonoMs: 900, intervalMs: 900}}),
  ]);
  const legacyUtility = cpuHistorySeries(legacy, "utility");
  assert.deepEqual(legacyUtility.values, [0, 142.5]);
  assert.deepEqual(legacyUtility.timestamps, legacy.capturedAt);
  assert.equal(legacyUtility.measured, 2);
  assert.equal(legacyUtility.legacyUnqualified, 2);
  const provenance = cpuHistoryProvenance(legacy);
  assert.equal(provenance.utilityMeasured, 2);
  assert.equal(provenance.utilityLegacyUnqualified, 2);
});

test("unmeasured or invalid Utility is a gap, never a fabricated zero", () => {
  const history = merge(EMPTY, [
    frame(1, {cpuUtilityPercent: 12}),
    frame(2, {cpuUtilityPercent: undefined}),
    frame(3, {cpuUtilityPercent: Number.NaN}),
    frame(4, {cpuUtilityPercent: -1}),
    frame(5, {cpuUtilityPercent: 1001}),
    frame(6, {cpuUtilityPercent: 0}),
  ]);
  const utility = cpuHistorySeries(history, "utility");
  assert.equal(utility.values.length, 6);
  assert.equal(utility.values[0], 12);
  assert(Number.isNaN(utility.values[1]));
  assert(Number.isNaN(utility.values[2]));
  assert(Number.isNaN(utility.values[3]));
  assert(Number.isNaN(utility.values[4]));
  // A real measured 0 is preserved; only missing/invalid readings are gaps.
  assert.equal(utility.values[5], 0);
  assert.equal(utility.measured, 2);
  assert.equal(utility.available, true);
  const provenance = cpuHistoryProvenance(history);
  assert.equal(provenance.frames, 6);
  assert.equal(provenance.timeMeasured, 6);
  assert.equal(provenance.utilityMeasured, 2);
  assert.equal(provenance.utilityAvailable, true);
});

test("a history without any Utility channel is unavailable, not zero percent", () => {
  const history = merge(EMPTY, [frame(1), frame(2), frame(3)]);
  const legacy = {
    capturedAt: history.capturedAt,
    cpu: history.cpu,
    memory: history.memory,
    readBytesPerSec: history.readBytesPerSec,
    writtenBytesPerSec: history.writtenBytesPerSec,
    logicalCpu: history.logicalCpu,
    sequences: history.sequences,
  };
  for (const candidate of [history, legacy]) {
    const utility = cpuHistorySeries(candidate, "utility");
    assert.equal(utility.measured, 0);
    assert.equal(utility.available, false);
    assert.equal(utility.values.length, candidate.cpu.length);
    assert(utility.values.every(Number.isNaN));
    assert.equal(cpuHistorySeries(candidate, "time").measured, 3);
  }
  assert.equal(cpuHistoryProvenance(legacy).utilityMeasured, 0);
  assert.equal(cpuHistoryProvenance(legacy).utilityAvailable, false);
});

test("duplicate sequence replay cannot erase measured Utility or reduced cadence", () => {
  let history = merge(EMPTY, [frame(5, {
    cpuUtilityPercent: 33,
    capturedMonoMs: 4500,
    reducedCadence: true,
  })]);
  history = merge(history, [frame(5, {
    sequence: 5,
    cpu: 99,
    cpuUtilityPercent: null,
    capturedMonoMs: 0,
    reducedCadence: false,
  })]);
  const index = at(cpuHistorySeries(history, "utility"), 5);
  const utility = cpuHistorySeries(history, "utility");
  assert.equal(utility.values[index], 33);
  assert.equal(history.capturedMonoMs[index], 4500);
  assert.equal(history.reducedCadence[index], true);
  // CPU time is still allowed to advance for the same generation.
  assert.equal(cpuHistorySeries(history, "time").values[index], 99);
});

test("measured replay enriches an existing live frame without discarding per-core", () => {
  const base = {
    sequence: 7,
    capturedAt: 1_793_524_200_000,
    cpu: 23,
    usedMemory: 1000,
    totalMemory: 4000,
    readBytesPerSec: 0,
    writtenBytesPerSec: 0,
    logicalCpuUsage: [42, 37],
  };
  // Live frame first: measured per-core, but no Utility/cadence channel yet.
  let history = merge(EMPTY, [base], 120);
  // Later compact replay has the measured Utility/cadence/clock but no
  // per-core array. It must ENRICH the live point, not be skipped wholesale.
  history = merge(history, [{
    ...base,
    logicalCpuUsage: [],
    cpuUtilityPercent: 75.5,
    reducedCadence: true,
    capturedMonoMs: 123456,
  }], 120);
  assert.equal(history.cpuUtility[0], 75.5);
  assert.equal(history.reducedCadence[0], true);
  assert.equal(history.capturedMonoMs[0], 123456);
  assert.deepEqual(history.logicalCpu.map(series => series[0]), [42, 37]);

  // Reverse delivery order: replay Utility first, then a live frame with
  // per-core but no Utility must retain the measured Utility.
  let reverse = merge(EMPTY, [{
    ...base,
    logicalCpuUsage: [],
    cpuUtilityPercent: 75.5,
    reducedCadence: true,
    capturedMonoMs: 123456,
  }], 120);
  reverse = merge(reverse, [base], 120);
  assert.equal(reverse.cpuUtility[0], 75.5);
  assert.equal(reverse.reducedCadence[0], true);
  assert.equal(reverse.capturedMonoMs[0], 123456);
  assert.deepEqual(reverse.logicalCpu.map(series => series[0]), [42, 37]);
});

test("reduced cadence and monotonic clock stay aligned after capacity trimming", () => {
  const frames = Array.from({length: 100}, (_, index) => {
    const sequence = index + 1;
    return frame(sequence, {
      cpuUtilityPercent: sequence,
      capturedMonoMs: sequence * 900,
      reducedCadence: sequence % 10 === 0,
    });
  });
  const history = merge(EMPTY, frames);
  const utility = cpuHistorySeries(history, "utility");
  assert.equal(history.sequences.length, 90);
  assert.equal(history.sequences[0], 11);
  assert.equal(history.sequences.at(-1), 100);
  assert.equal(utility.timestamps.length, 90);
  assert.equal(history.capturedMonoMs.length, 90);
  assert.equal(history.reducedCadence.length, 90);
  assert.equal(utility.values[0], 11);
  assert.equal(history.capturedMonoMs[0], 9900);
  assert.equal(history.reducedCadence[0], false);
  const reducedIndex = history.sequences.indexOf(20);
  assert.equal(utility.values[reducedIndex], 20);
  assert.equal(history.capturedMonoMs[reducedIndex], 18000);
  assert.equal(history.reducedCadence[reducedIndex], true);
  const provenance = cpuHistoryProvenance(history);
  assert.equal(provenance.frames, 90);
  assert.equal(provenance.reducedCadencePoints, 9);
  assert.equal(utility.reducedCadence, 9);
});

test("invalid capture metadata becomes unknown; invalid metric frames are skipped", () => {
  const history = merge(EMPTY, [
    frame(1, {capturedMonoMs: Number.NaN}),
    frame(2, {capturedMonoMs: -5}),
    frame(3, {capturedMonoMs: 1.5}),
    frame(4, {capturedMonoMs: 7200}),
    frame(5, {cpu: Number.NaN}),
  ]);
  assert.deepEqual(history.sequences, [1, 2, 3, 4]);
  assert.deepEqual(history.capturedMonoMs, [0, 0, 0, 7200]);
  assert.equal(history.reducedCadence.filter(Boolean).length, 0);
});

test("source metadata distinguishes Time, Utility and legacy Task Manager versions", () => {
  const time = CPU_HISTORY_SOURCES.time;
  const utility = CPU_HISTORY_SOURCES.utility;
  assert.notEqual(time.source, utility.source);
  assert.notEqual(time.label, utility.label);
  assert.match(utility.detail, /23H2/);
  assert.match(utility.detail, /not a per-PID CPU Utility column/i);
  assert.match(utility.detail, /comparison must be build-specific/i);
  assert.match(utility.detail, /never shown as 0 percent/i);
  assert.match(time.detail, /not frequency-adjusted/i);
});

test("mismatched Utility length yields explicit gaps, not shifted values", () => {
  const history = {
    capturedAt: [1000, 2000, 3000],
    cpu: [1, 2, 3],
    memory: [10, 10, 10],
    readBytesPerSec: [0, 0, 0],
    writtenBytesPerSec: [0, 0, 0],
    logicalCpu: [],
    cpuUtility: [50],
  };
  const utility = cpuHistorySeries(history, "utility");
  assert.deepEqual(utility.values.map(value => Number.isFinite(value)), [true, false, false]);
  assert.equal(utility.values[0], 50);
  assert.equal(utility.measured, 1);
});

test("8s minimized cadence stays a timed gap; no interpolated 1s samples", () => {
  const base = 1_790_000_000_000;
  const times = [];
  let clock = base;
  for (let index = 0; index < 10; index++) {
    clock += 900;
    times.push(clock);
  }
  // The native sampler intentionally drops to ~8s while Task is minimized.
  for (let index = 0; index < 4; index++) {
    clock += 8000;
    times.push(clock);
  }
  const history = merge(EMPTY, times.map((capturedAt, index) => frame(index + 1, {
    capturedAt,
    capturedMonoMs: capturedAt - base,
    reducedCadence: index >= 10,
    cpuUtilityPercent: index >= 10 ? undefined : 40 + index,
    cpu: index + 1,
  })));
  assert.equal(history.reducedCadence.filter(Boolean).length, 4);
  assert.equal(history.cpuUtility.filter(value => Number.isFinite(value)).length, 10);
  const points = timeWindowPoints(history.cpu, history.capturedAt, 600, 60_000);
  assert.equal(points.length, 14);
  // Every reduced-cadence frame after a >6s interval is an explicit timed
  // gap, not a point placed one second after its predecessor.
  for (const point of points.filter(entry => entry.index >= 10)) {
    assert.equal(point.gapBefore, "time");
    assert.equal(point.startsSegment, true);
  }
  // Values are exactly the measured samples; no interpolated values appear.
  assert(points.every(point => point.value === history.cpu[point.index]));
  assert.equal(observedCountInWindow(history.cpu, history.capturedAt, 60_000), 14);
});

test("capacity contract still rejects invalid replay sizes", () => {
  assert.throws(() => merge(EMPTY, [frame(1)], 0), /Invalid monitor history capacity/);
  assert.throws(() => merge(EMPTY, [frame(1)], 361), /Invalid monitor history capacity/);
});
