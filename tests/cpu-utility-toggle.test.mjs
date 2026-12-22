/**
 * CPU Time / Utility switch (#20) — data semantics and UI wiring guard.
 *
 * The Performance graph must offer both measured sources without inventing data:
 * Time is the kernel process CPU-time series; Utility is the independent Windows
 * PDH `% Processor Utility`, which is machine-wide and may legitimately exceed
 * 100 percent. Selecting Utility therefore must not relabel a per-core series or
 * flatten values at a hard-coded 100 percent ceiling.
 *
 * The generic series semantics are also covered by tests/a-cpu-history.test.mjs;
 * this file guards the switch integration: defaults, sparse/stale gaps, the
 * >100 percent chart scale, timeline pause semantics, per-core focus, and resource scope.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { DEFAULT_WORKSPACE } from "../src/lib/workspace-preferences.ts";
import {
  EMPTY_MONITOR_GRAPH_HISTORY as EMPTY,
  mergeMonitorGraphHistory as merge,
} from "../src/lib/monitor-graph-hydration.ts";
import {
  cpuHistoryProvenance,
  cpuHistorySeries,
} from "../src/lib/a-cpu-history.ts";
import { observedCountInWindow } from "../src/lib/performance-timeline.ts";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const workspace = readFileSync(join(ROOT, "src/components/performance-workspace.tsx"), "utf8");
const chart = readFileSync(join(ROOT, "src/components/performance-chart.tsx"), "utf8");

const frame = (sequence, props = {}) => ({
  sequence,
  capturedAt: 1_790_000_000_000 + sequence * 1000,
  cpu: 10 + sequence,
  usedMemory: 40,
  totalMemory: 100,
  readBytesPerSec: 0,
  writtenBytesPerSec: 0,
  logicalCpuUsage: [sequence, sequence + 1],
  capturedMonoMs: sequence * 900,
  reducedCadence: false,
  ...props,
});

test("the workspace selects a measured CPU source and defaults to Time", () => {
  assert.match(workspace, /from "\.\.\/lib\/a-cpu-history"/,
    "performance-workspace must import CPU_HISTORY_SOURCES / cpuHistorySeries");
  assert.match(workspace, /const \[cpuMetric,setCpuMetric\] = useWorkspacePreference\("performanceCpuMetric"\)/,
    "the CPU source must use the durable workspace preference");
  assert.equal(DEFAULT_WORKSPACE.performanceCpuMetric, "time",
    "new and legacy installations must default to measured CPU Time");
  assert.match(workspace,
    /const cpuTimeHistory = useMemo\(\(\) => cpuHistorySeries\(history, "time"\), \[history\]\)/);
  assert.match(workspace,
    /const cpuUtilityHistory = useMemo\(\(\) => cpuHistorySeries\(history, "utility"\), \[history\]\)/);
  assert.match(workspace,
    /const cpuGraphHistory = effectiveCpuMetric === "utility"\s*\? cpuUtilityHistory : cpuTimeHistory/,
    "the graph series must come from the selected measured source");
  assert.match(workspace,
    /values:cpuGraphHistory\.values,timestamps:cpuGraphHistory\.timestamps/,
    "the CPU resource must plot the selected series and its aligned timestamps");
});

test("missing Utility samples disable selection instead of implying zero percent", () => {
  const history = merge(EMPTY, [frame(1), frame(2)]);
  const utility = cpuHistorySeries(history, "utility");
  assert.equal(utility.available, false);
  assert.equal(utility.measured, 0);
  assert(utility.values.every(Number.isNaN));
  assert.match(workspace, /aria-label="CPU graph source"/);
  assert.match(workspace, /disabled=\{!cpuUtilityHistory\.available\}/,
    "Utility must be disabled until real PDH samples exist");
  assert.match(workspace, /No measured Windows PDH % Processor Utility samples yet/,
    "an unavailable Utility must explain itself instead of showing a zero");
  assert.match(workspace, /<DataField name="Utility samples" value=\{cpuProvenance\.utilityMeasured\}\/>/);
});

test("sparse Utility keeps exact timestamps and NaN gaps, including a measured zero", () => {
  const history = merge(EMPTY, [
    frame(1, {cpuUtilityPercent: 0}),
    frame(2, {cpuUtilityPercent: undefined}),
    frame(3, {cpuUtilityPercent: 142.5}),
    frame(4, {cpuUtilityPercent: null}),
    frame(5, {cpuUtilityPercent: undefined}),
  ]);
  const utility = cpuHistorySeries(history, "utility");
  assert.deepEqual(utility.timestamps, history.capturedAt,
    "every Utility point must stay aligned to its exact capture clock");
  assert.deepEqual(utility.values.map(Number.isFinite), [true, false, true, false, false]);
  assert.equal(utility.values[0], 0, "a measured 0 is not a missing sample");
  assert.equal(utility.values[2], 142.5, "PDH Utility above 100 is preserved");
  assert.equal(utility.measured, 2);
  assert.equal(utility.available, true);
  assert(Number.isNaN(utility.values.at(-1)));
  const provenance = cpuHistoryProvenance(history);
  assert.equal(provenance.frames, 5);
  assert.equal(provenance.utilityMeasured, 2);
  assert.equal(provenance.utilityAvailable, true);
  assert.equal(observedCountInWindow(utility.values, utility.timestamps, 60_000), 2,
    "only actual measurements may be counted as visible samples");
});

test("a stale Utility tail stays a gap while older measurements remain available", () => {
  const history = merge(EMPTY, [
    frame(1, {cpuUtilityPercent: 10}),
    frame(2, {cpuUtilityPercent: 20}),
    frame(3, {cpuUtilityPercent: 30}),
    frame(4, {cpuUtilityPercent: null}),
    frame(5, {cpuUtilityPercent: undefined}),
  ]);
  const utility = cpuHistorySeries(history, "utility");
  assert.equal(utility.available, true, "older real samples keep the source available");
  assert.equal(utility.measured, 3);
  assert.equal(utility.values.findIndex(Number.isNaN), 3,
    "the stale tail must not shift older values toward newer timestamps");
  assert(utility.values.slice(3).every(Number.isNaN));
  assert.deepEqual(utility.timestamps.slice(3), history.capturedAt.slice(3));
});

test("reduced-cadence samples stay flagged rather than interpolated to 1 Hz", () => {
  const history = merge(EMPTY, [
    frame(1, {cpuUtilityPercent: 20}),
    frame(2, {cpuUtilityPercent: undefined, capturedMonoMs: 1800, reducedCadence: true}),
    frame(3, {cpuUtilityPercent: 40, capturedMonoMs: 9800, reducedCadence: true}),
  ]);
  const utility = cpuHistorySeries(history, "utility");
  assert.equal(utility.reducedCadence, 2);
  assert.deepEqual(utility.values.map(Number.isFinite), [true, false, true]);
  assert.equal(utility.measured, 2);
  assert.equal(observedCountInWindow(utility.values, utility.timestamps, 60_000), 2);
  assert.equal(cpuHistoryProvenance(history).reducedCadencePoints, 2);
  assert.match(workspace, /reduced-cadence samples/);
});

test("Utility above 100 expands the chart scale instead of flattening at 100", () => {
  const history = merge(EMPTY, [
    frame(1, {cpuUtilityPercent: 130.4}),
    frame(2, {cpuUtilityPercent: 99}),
  ]);
  const utility = cpuHistorySeries(history, "utility");
  assert.deepEqual(utility.values, [130.4, 99]);

  // The workspace measures the displayed ceiling once per render and passes it
  // to the chart without adding a per-point scan to the chart hot path.
  assert.match(workspace, /const cpuPercentCeiling = useMemo\(\(\) => \{/);
  assert.match(workspace, /peak = Math\.max\(peak, value\)/);
  assert.match(workspace, /percentCeiling=\{cpu \? cpuPercentCeiling : undefined\}/);

  assert.match(chart, /percentCeiling\?: number/);
  assert.match(chart, /const percentScaleMax = \(p:Graph\):number => \{/);
  assert.match(chart, /Math\.max\(100,Math\.ceil\(ceiling\)\)/);
  assert.match(chart, /let max=p\.percent \? percentScaleMax\(p\) : 1/,
    "percent mode must use the measured ceiling");
  assert.match(chart, /percentMax>100\?"Peak "\+percentMax\+"%":"100%"/);
  assert.match(chart, /data-percent-max=/);
  assert.doesNotMatch(chart, /let max=100;\s*if\(!p\.percent\)/,
    "percent mode must not hard-code the plot maximum to 100");
});

test("per-logical-CPU focus never labels the machine-wide Utility series", () => {
  assert.match(workspace,
    /const graphFocus = cpu && effectiveCpuMetric==="utility" \? null : focusedCore/,
    "selecting Utility must clear per-logical-CPU focus");
  assert.match(workspace,
    /effectiveCpuMetric==="utility" \? " · machine-wide; not per logical CPU"/,
    "the Utility subtitle must state that it is machine-wide");
  assert.match(workspace,
    /focusedCore!==null\?" · selected logical processor":""/,
    "a selected logical processor may only annotate the Time series");
  assert.match(workspace,
    /logical=\{cpu && effectiveCpuMetric!=="utility" \? processorGraphs : undefined\}/,
    "per-core series must not be passed while Utility is selected");
  assert.match(workspace,
    /focusedLogicalCpu=\{cpu && effectiveCpuMetric!=="utility" \? graphFocus : null\}/);
  assert.match(workspace,
    /if\(id!==null && effectiveCpuMetric==="utility"\)setCpuMetric\("time"\)/,
    "inspecting a core while Utility is shown must return to measured CPU time");
});

test("changing the CPU source while paused re-reads the same viewed window", () => {
  // Pause detaches the shared timeline camera; it no longer copies a series.
  // A source switch therefore cannot render Time values under a Utility label:
  // the chart always draws the selected source's history at the viewed time.
  assert.doesNotMatch(workspace, /frozen\.current/,
    "no frozen series copy may outlive a CPU source switch");
  assert.match(workspace, /const graph = target;/,
    "the graph is always the selected resource's live-merged series");
  assert.match(workspace,
    /observedStats\(visibleGraphValues,graph\.timestamps,timeline\.spanMs,true,endAt\)/,
    "KPIs describe the viewed window of the selected source");
  assert.match(chart, /data-percent-max=/,
    "the browser proof can observe the effective percent ceiling");
});

test("the CPU source only affects the CPU resource; other resources keep their series", () => {
  assert.match(workspace,
    /\{id:"cpu",tone:"cpu",name:"CPU",detail:snapshot \? \(effectiveCpuMetric==="utility"/);
  assert.match(workspace, /\{id:"memory",tone:"memory",name:"Memory"[\s\S]*?values:history\.memory/);
  assert.match(workspace, /values:histories\["disk:" \+ disk\.instance\]/);
  assert.match(workspace, /values:histories\["net:" \+ adapter\.name\]/);
  assert.match(workspace,
    /const cpuSource = cpu && <div[^>]+aria-label="CPU graph source"/,
    "the source switch must only render for the CPU resource");
  assert.match(workspace, /cpuGraphHistory\.source/);
});

test("the source switch has explicit names, pressed state and a recovery announcement", () => {
  assert.match(workspace, /role="group" aria-label="CPU graph source"/);
  assert.match(workspace, /aria-pressed=\{effectiveCpuMetric==="time"\}/);
  assert.match(workspace, /aria-pressed=\{effectiveCpuMetric==="utility"\}/);
  assert.match(workspace,
    /aria-label=\{"Show CPU time history, "\+cpuProvenance\.timeMeasured\+" measured samples"\}/);
  assert.match(workspace,
    /"Show CPU utility \(PDH\) history, "\+cpuProvenance\.utilityMeasured\+" measured samples, machine-wide"/);
  assert.match(workspace, /"CPU utility \(PDH\) unavailable: no measured samples yet"/);
  assert.match(workspace, /className="gpu-matrix-accessible" role="status"/);
});

test("an emptied history recovers to Time and retains no Utility selection", () => {
  const empty = cpuHistorySeries(EMPTY, "utility");
  assert.equal(empty.available, false);
  assert(empty.values.every(Number.isNaN));
  assert.match(workspace,
    /const effectiveCpuMetric: CpuHistoryMetric = cpuMetric === "utility" &&\s*!cpuUtilityHistory\.available \? "time" : cpuMetric/,
    "a disappeared Utility channel must fall back to measured CPU time");
  assert.match(workspace, /Utility history is unavailable; showing measured CPU time\./);
});

test("Time selection keeps the distinct per-core CPU-time matrix available", () => {
  const history = merge(EMPTY, [frame(1, {cpuUtilityPercent: 120})]);
  const time = cpuHistorySeries(history, "time");
  const utility = cpuHistorySeries(history, "utility");
  assert.equal(time.values[0], 11);
  assert.equal(utility.values[0], 120);
  assert.notEqual(time.values[0], utility.values[0],
    "Time and Utility must remain separate measured facts");
  assert.match(workspace, /logical=\{cpu && effectiveCpuMetric!=="utility" \? processorGraphs : undefined\}/);
});
