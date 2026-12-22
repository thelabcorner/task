/**
 * Flight Recorder ↔ live ring merge for the scrollable graphs: recorded rows
 * only extend history to the left, gaps stay gaps, and coverage bookkeeping
 * never re-requests what the recorder already answered.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  addCoverage, clipCoverage, isCovered, mergeDeviceHistories, mergeHardwarePoints,
  mergeRecordedHistory, missingIntervals, recordedDeviceColumns, recordedHardwarePoints,
} from "../src/lib/recorder-graph-merge.ts";
import { observedStats } from "../src/lib/performance-observed-stats.ts";
import { timeWindowPoints } from "../src/lib/performance-timeline.ts";
import { hardwareStats } from "../src/lib/hardware-history.ts";

const T = 1_800_000_000_000;

test("coverage is a coalesced union and missing intervals are what is left", () => {
  let list = addCoverage([], [100, 200]);
  list = addCoverage(list, [300, 400]);
  list = addCoverage(list, [201, 250]);
  assert.deepEqual(list, [[100, 250], [300, 400]]);
  assert.deepEqual(missingIntervals(list, 0, 500), [[0, 99], [251, 299], [401, 500]]);
  assert.deepEqual(missingIntervals(list, 0, 500, 60), [[0, 99], [401, 500]], "slivers are ignored");
  assert.equal(isCovered(list, 120, 240), true);
  assert.equal(isCovered(list, 120, 260), false);
  assert.deepEqual(clipCoverage(list, 220, 320), [[220, 250], [300, 320]]);
  assert.deepEqual(addCoverage(list, [50, 10]), list, "inverted intervals are ignored");
});

const frame = (sequence, capturedAt, cpu, extra = {}) => ({
  sequence, capturedAt, cpu, usedMemory: 4, totalMemory: 16,
  readBytesPerSec: 0, writtenBytesPerSec: 0, recordingSession: "s1", ...extra,
});
const live = times => ({
  sequences: times.map((_, i) => 100 + i), recordingSessions: times.map(() => "s1"),
  capturedAt: times, cpu: times.map(() => 50), systemCpuSources: times.map(() => null),
  systemCpuReadiness: times.map(() => true), memory: times.map(() => 25),
  readBytesPerSec: times.map(() => 0), writtenBytesPerSec: times.map(() => 0),
  logicalCpu: [times.map(() => 40), times.map(() => 60)],
  cpuUtility: times.map(() => Number.NaN), cpuUtilityObservations: times.map(() => null),
  capturedMonoMs: times.map(() => 0), reducedCadence: times.map(() => false),
});

test("recorded system frames prepend strictly older rows; live rows win", () => {
  const ring = live([T, T + 1000, T + 2000]);
  const merged = mergeRecordedHistory([
    frame(97, T - 3000, 10), frame(98, T - 2000, 11), frame(98, T - 2000, 99),
    frame(99, T - 1000, 12), frame(100, T, 77), frame(101, T + 500, 77),
  ], ring);
  assert.deepEqual(merged.capturedAt, [T - 3000, T - 2000, T - 1000, T, T + 1000, T + 2000]);
  assert.deepEqual(merged.cpu, [10, 11, 12, 50, 50, 50], "duplicates and overlap never replace live rows");
  assert.equal(merged.logicalCpu.length, 2);
  assert.ok(Number.isNaN(merged.logicalCpu[0][0]), "unrecorded logical CPUs are gaps, never zero");
  assert.equal(merged.logicalCpu[1][4], 60);
  for (const column of [merged.memory, merged.sequences, merged.recordingSessions])
    assert.equal(column.length, merged.capturedAt.length);
  assert.equal(mergeRecordedHistory([], ring), ring, "no recorded rows returns the live ring itself");
});

test("a backward wall-clock step drops the out-of-order recorded row", () => {
  const merged = mergeRecordedHistory([frame(1, T - 2000, 1), frame(2, T - 3000, 2)], live([T]));
  assert.deepEqual(merged.capturedAt, [T - 2000, T]);
});

test("device evidence maps to live series keys with NaN gaps per generation", () => {
  const ev = (id, at, value) => ({ id, group: "x", unit: "%", value, at, sourceSequence: 1, source: "pdh" });
  const columns = recordedDeviceColumns([
    { ...frame(1, T, 1), evidence: [ev("disk:0 C:", T - 900, 5), ev("disk:read:0 C:", T - 900, 1024)] },
    { ...frame(2, T + 1000, 1), evidence: [ev("disk:0 C:", T + 100, 6), ev("gpu:GPU-abc", T + 120, 33)] },
    { ...frame(3, T + 2000, 1), evidence: [ev("disk:0 C:", T + 100, 6), ev("net:Ethernet", T + 150, -1)] },
  ], new Map([["GPU-abc", 0]]));
  assert.deepEqual(columns["time:disk:0 C:"], [T - 900, T + 100], "one source generation counts once");
  assert.deepEqual(columns["disk:0 C:"], [5, 6]);
  assert.equal(columns["disk:read:0 C:"][0], 1024);
  assert.ok(Number.isNaN(columns["disk:read:0 C:"][1]), "a direction absent from a generation is a gap");
  assert.deepEqual(columns["gpu:0"], [33], "recorder GPU UUIDs map to the live NVML index");
  assert.equal(columns["time:net:Ethernet"], undefined, "negative rates are rejected");

  const merged = mergeDeviceHistories({
    "time:disk:0 C:": [T + 100, T + 1100], "disk:0 C:": [60, 61],
  }, columns);
  assert.deepEqual(merged["time:disk:0 C:"], [T - 900, T + 100, T + 1100]);
  assert.deepEqual(merged["disk:0 C:"], [5, 60, 61]);
  assert.equal(merged["disk:read:0 C:"].length, 3, "a value family stays aligned with its time key");
});

test("archived utilization never moves live-only GPU readings onto old timestamps", () => {
  const history = {
    "time:gpu:0": [T, T+1000], "gpu:0": [30, 40], "gpu:used:0": [100, 200],
    "gpu:encode:0": [5, 6], "time:wddm:a:b": [T,T+1000],
    "wddm:overall-proxy:a:b": [20,30], "wddm:node:2:Copy:a:b": [7,8],
    "wddm:shared:a:b": [1000,2000],
  };
  const archive = { "time:gpu:0": [T-2000,T-1000], "gpu:0": [10,20],
    "time:wddm:a:b": [T-1000], "wddm:overall-proxy:a:b": [9] };
  const merged = mergeDeviceHistories(history, archive);
  assert.deepEqual(merged["gpu:used:0"], [NaN,NaN,100,200]);
  assert.deepEqual(merged["gpu:encode:0"], [NaN,NaN,5,6]);
  assert.deepEqual(merged["wddm:node:2:Copy:a:b"], [NaN,7,8]);
  assert.deepEqual(merged["wddm:shared:a:b"], [NaN,1000,2000]);
  assert.equal(merged["gpu:used:0"].length, merged["time:gpu:0"].length);
});

test("hardware generations: outages are visible breaks and only older points prepend", () => {
  const points = recordedHardwarePoints([
    { ...frame(1, T, 1), hardware: [{ source: "OpenHardwareMonitor WMI", sequence: 1, capturedAt: T - 4000,
      status: "ready", readings: [{ id: "ohm:/cpu/temp/0", value: 61 }, { id: "ohm:/other", value: 1 }] }] },
    { ...frame(2, T + 1000, 1), hardware: [{ source: "OpenHardwareMonitor WMI", sequence: 2, capturedAt: T - 2000,
      status: "unavailable", readings: [] }] },
    { ...frame(3, T + 2000, 1), hardware: [{ source: "OpenHardwareMonitor WMI", sequence: 1, capturedAt: T - 4000,
      status: "ready", readings: [{ id: "ohm:/cpu/temp/0", value: 61 }] }] },
  ], ["ohm:/cpu/temp/0"]);
  assert.deepEqual(points["ohm:/cpu/temp/0"], [{ at: T - 4000, value: 61 }, { at: T - 2000, value: null }]);
  assert.equal(points["ohm:/other"], undefined, "only requested sensors are returned");
  const ring = [{ at: T - 2500, value: 62 }, { at: T - 1500, value: 63 }];
  assert.deepEqual(mergeHardwarePoints(points["ohm:/cpu/temp/0"], ring),
    [{ at: T - 4000, value: 61 }, ...ring]);
  assert.equal(mergeHardwarePoints([], ring), ring);
});

test("viewed-window stats and points use the camera's right edge, never interpolation", () => {
  const times = [T - 30_000, T - 20_000, T - 10_000, T];
  const values = [10, 20, 30, 40];
  const live = observedStats(values, times, 15_000);
  assert.deepEqual([live.current, live.min, live.max, live.count], [40, 30, 40, 2]);
  const viewed = observedStats(values, times, 15_000, false, T - 15_000);
  assert.deepEqual([viewed.current, viewed.min, viewed.max, viewed.count], [20, 10, 20, 2],
    "current is the newest real sample at or before the right edge; the left edge is inclusive");
  const points = timeWindowPoints(values, times, 300, 20_000, false, T - 15_000);
  assert.ok(points.some(p => p.time === T - 20_000), "the viewed sample is drawn");
  assert.ok(points.every(p => p.time >= T - 35_000 - 10_000 && p.time <= T - 15_000 + 10_000),
    "at most one real neighbour beyond each edge");
  const hw = [{ at: T - 30_000, value: 50 }, { at: T - 10_000, value: 70 }, { at: T, value: 90 }];
  assert.deepEqual(hardwareStats(hw, 25_000, T - 5_000), { min: 50, max: 70, avg: 60, count: 2 },
    "the sample after the right edge is excluded");
});

test("switching OHM and Libre leaves explicit breaks in the inactive sensor stream", () => {
  const first="ohm:/cpu/temp",second="lhm:/cpu/temp";
  const gen=(source,sequence,capturedAt,id,value)=>({source,sequence,capturedAt,status:"ready",readings:[{id,value}]});
  const frames=[
    {...frame(1,T,1),hardware:[gen("OpenHardwareMonitor WMI",1,T-6000,first,51)]},
    {...frame(2,T+1000,1),hardware:[gen("LibreHardwareMonitor WMI",2,T-3000,second,62)]},
    {...frame(3,T+2000,1),hardware:[gen("OpenHardwareMonitor WMI",3,T,first,53)]},
  ];
  const points=recordedHardwarePoints(frames,[first,second]);
  assert.deepEqual(points[first].map(p=>p.value),[51,null,53]);
  assert.deepEqual(points[second].map(p=>p.value),[null,62,null]);
});