import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ACTIVITY_FLOOD_LIMIT, appendSample, bucketSeries, busiestDisk, diffProcesses, diskThroughput, EMPTY_SERIES,
  dashConsumers, dashWindowBounds, evaluateAlert, formatUptime, indexProcesses, metricValue, niceDomain, primaryAdapter, seriesGapMs, seriesStats,
  thermalReadings, thermalSlot, topConsumers, windowLabel, windowOf,
} from "../src/lib/dash-model.ts";

const keyOf = row => row.pid + ":" + row.startedAt;
const row = (pid, name, extra = {}) => ({
  pid, name, executable: "C:\\Apps\\" + name, startedAt: 1000 + pid, cpu: 0, memory: 0,
  readBytesPerSec: 0, writtenBytesPerSec: 0, virtualMemory: 0, ...extra,
});

test("appendSample keeps order, retention and cap, and records missing values as gaps", () => {
  let series = EMPTY_SERIES;
  series = appendSample(series, 1000, 10, 5000);
  series = appendSample(series, 2000, null, 5000);
  series = appendSample(series, 2000, 99, 5000); // duplicate time: ignored
  series = appendSample(series, 1500, 99, 5000); // out of order: ignored
  series = appendSample(series, 3000, 30, 5000);
  assert.deepEqual(series.at, [1000, 2000, 3000]);
  assert.equal(series.values[0], 10);
  assert.ok(Number.isNaN(series.values[1]), "missing is a gap, never 0");
  series = appendSample(series, 7500, 75, 5000);
  assert.deepEqual(series.at, [3000, 7500], "older than retention is dropped");
  let capped = EMPTY_SERIES;
  for (let i = 1; i <= 10; i++) capped = appendSample(capped, i * 1000, i, 1e9, 4);
  assert.deepEqual(capped.values, [7, 8, 9, 10]);
});

test("windowOf, seriesGapMs, seriesStats", () => {
  const series = { at: [1000, 2000, 3000, 4000, 5000], values: [1, 2, Number.NaN, 4, 5] };
  assert.deepEqual(windowOf(series, 5000, 2000).at, [3000, 4000, 5000]);
  assert.equal(windowOf(series, 5000, 60_000), series, "a window covering everything returns the same series");
  assert.equal(seriesGapMs(series), 4000, "floor applies to a 1 s cadence");
  assert.equal(seriesGapMs({ at: [0, 2000, 4000, 6000] }, 1000), 6000, "3x median interval");
  const stats = seriesStats(series);
  assert.equal(stats.count, 4);
  assert.equal(stats.latest, 5);
  assert.equal(stats.min, 1);
  assert.equal(stats.max, 5);
  assert.equal(stats.mean, 3);
  assert.ok(Number.isNaN(seriesStats(EMPTY_SERIES).mean));
});

test("bucketSeries averages per time bucket and keeps sampling gaps as gaps", () => {
  const at = [], values = [];
  for (let i = 0; i < 100; i++) { if (i >= 40 && i < 60) continue; at.push(i * 1000); values.push(i < 50 ? 10 : 30); }
  const bucketed = bucketSeries({ at, values }, 10);
  assert.equal(bucketed.at.length, 10);
  assert.equal(bucketed.values[0], 10);
  assert.ok(Number.isNaN(bucketed.values[4]) && Number.isNaN(bucketed.values[5]), "empty buckets are NaN, not bridged");
  assert.equal(bucketed.values[9], 30);
  const short = { at: [1, 2], values: [1, 2] };
  assert.equal(bucketSeries(short, 90), short);
});

test("metricValue never turns an unmeasured value into zero", () => {
  assert.ok(Number.isNaN(metricValue(row(5, "a", { cpu: 40, cpuReady: false }), "cpu")));
  assert.equal(metricValue(row(5, "a", { cpu: 40 }), "cpu"), 40);
  assert.ok(Number.isNaN(metricValue(row(5, "a", { readBytesPerSec: 10, writtenBytesPerSec: Number.NaN }), "io")));
  assert.equal(metricValue(row(5, "a", { readBytesPerSec: 10, writtenBytesPerSec: 5 }), "io"), 15);
});

test("topConsumers ranks without System Idle or zeros, and groups apps by name", () => {
  const rows = [
    row(0, "System Idle Process", { cpu: 90 }),
    row(10, "chrome.exe", { cpu: 5, memory: 300 }),
    row(11, "Chrome.exe", { cpu: 7, memory: 200 }),
    row(12, "code.exe", { cpu: 9, memory: 900 }),
    row(13, "idle.exe", { cpu: 0, memory: 1 }),
    row(14, "new.exe", { cpu: 50, cpuReady: false, memory: 2 }),
  ];
  const cpu = topConsumers(rows, "cpu", 8, false, keyOf);
  assert.deepEqual(cpu.map(item => item.pid), [12, 11, 10]);
  assert.ok(cpu.every(item => item.count === 1 && item.rowKey === item.key));
  const grouped = topConsumers(rows, "cpu", 8, true, keyOf);
  assert.equal(grouped[0].name, "chrome.exe");
  assert.equal(grouped[0].count, 2);
  assert.equal(grouped[0].value, 12);
  assert.equal(grouped[0].pid, 11, "the group's largest member is the reveal target");
  assert.equal(grouped[0].rowKey, keyOf(rows[2]));
  assert.equal(grouped[0].key, "app:chrome.exe");
  assert.deepEqual(grouped[0].memberKeys, [keyOf(rows[1]), keyOf(rows[2])],
    "group context actions target the measured identities, not a PID or representative alone");
  assert.equal(cpu[0].memberKeys, undefined);
  assert.deepEqual(topConsumers(rows, "memory", 2, false, keyOf).map(item => item.pid), [12, 10]);
  assert.deepEqual(topConsumers(rows, "cpu", 0, false, keyOf), []);
});

test("combined consumer ranking preserves independent rankings and IO totals under churn",()=>{
  const rows=Array.from({length:750},(_,i)=>row(i,i%2===0?`APP-${i%47}.exe`:`app-${i%47}.exe`,{
    cpu:i%17===0?NaN:i%11,cpuReady:i%13!==0,memory:i%19===0?NaN:(i%23)*1000,
    readBytesPerSec:i%29===0?NaN:i%31,writtenBytesPerSec:i%37,executable:i%5===0?null:`C:\\app-${i}.exe`
  }));
  for(const group of [false,true]) for(const limit of [0,1,8,100]) {
    const actual=dashConsumers(rows,limit,group,keyOf);
    assert.deepEqual(actual.consumers,["cpu","memory","io"].map(metric=>topConsumers(rows,metric,limit,group,keyOf)));
    assert.equal(actual.ioTotal,rows.map(r=>metricValue(r,"io")).filter(Number.isFinite).reduce((a,b)=>a+b,0));
  }
});

test("window bounds include both endpoints and exclude future observations",()=>{
  const at=[100,200,200,300,400];
  assert.deepEqual(dashWindowBounds(at,300,100),[1,4]);
  assert.deepEqual(dashWindowBounds(at,50,100),[0,0]);
  assert.deepEqual(dashWindowBounds(at,600,100),[5,5]);
  assert.deepEqual(dashWindowBounds([],600,100),[0,0]);
});

test("diffProcesses: baseline frame, folded starts and exits, and a flood summary", () => {
  const first = indexProcesses([row(1, "a.exe"), row(2, "svchost.exe")], keyOf);
  assert.deepEqual(diffProcesses(null, first, 1), [], "first frame is only a baseline");
  assert.deepEqual(diffProcesses(first, first, 2), []);
  const second = indexProcesses([row(1, "a.exe"), row(3, "svchost.exe"), row(4, "svchost.exe"), row(0, "System Idle Process")], keyOf);
  assert.equal(second.size, 3, "pid 0 is never indexed");
  const events = diffProcesses(first, second, 3);
  assert.equal(events.length, 2);
  assert.equal(events[0].kind, "started");
  assert.equal(events[0].title, "svchost.exe ×2 started");
  assert.equal(events[0].detail, "PIDs 3, 4");
  assert.equal(events[0].rowKey, keyOf(row(3, "svchost.exe")));
  assert.equal(events[1].kind, "exited");
  assert.equal(events[1].title, "svchost.exe exited");
  assert.equal(events[1].rowKey, undefined, "an exited process has nothing to reveal");
  const many = indexProcesses(Array.from({ length: ACTIVITY_FLOOD_LIMIT + 5 }, (_, i) => row(100 + i, "w" + i + ".exe")), keyOf);
  const flood = diffProcesses(first, many, 4);
  assert.equal(flood.length, 1);
  assert.equal(flood[0].kind, "summary");
});

test("evaluateAlert needs a sustained crossing and recovers only below the exit threshold", () => {
  const rule = { id: "cpu", enter: 90, exit: 70, sustainMs: 10_000, tone: "warn", title: "Hot", recoveredTitle: "Calm",
    describe: value => value + "%" };
  let step = evaluateAlert(undefined, rule, 0, 95);
  assert.equal(step.track.active, false);
  assert.equal(step.event, undefined);
  assert.equal(evaluateAlert(step.track,rule,1000,95).track,step.track,"pending observation is identity-stable");
  step = evaluateAlert(step.track, rule, 5000, 85);
  assert.equal(step.track.pendingSince, null, "a dip below enter restarts the sustain clock");
  assert.equal(evaluateAlert(step.track,rule,5500,80).track,step.track,"steady normal observation is identity-stable");
  assert.equal(evaluateAlert(step.track,rule,5600,NaN).track,step.track,"normal missing sample is identity-stable");
  step = evaluateAlert(step.track, rule, 6000, 95);
  step = evaluateAlert(step.track, rule, 16_000, 96);
  assert.equal(step.track.active, true);
  assert.equal(step.event?.kind, "alert");
  assert.equal(step.event?.detail, "96%");
  step = evaluateAlert(step.track, rule, 17_000, 80);
  assert.equal(step.track.active, true, "hysteresis: still active between exit and enter");
  assert.equal(step.event, undefined);
  step = evaluateAlert(step.track, rule, 18_000, Number.NaN);
  assert.equal(step.track.active, true, "an unavailable reading is not a recovery");
  step = evaluateAlert(step.track, rule, 19_000, 60);
  assert.equal(step.track.active, false);
  assert.equal(step.event?.kind, "recovered");
  assert.equal(step.event?.tone, "ok");
});

test("thermal slots and readings stay honest", () => {
  assert.equal(thermalSlot("/intelcpu/0"), "cpu");
  assert.equal(thermalSlot("/nvidiagpu/0"), "gpu");
  assert.equal(thermalSlot("nvml:0"), "gpu");
  assert.equal(thermalSlot("/nvme/1"), "drive");
  assert.equal(thermalSlot("/lpc/nct6798d"), "board");
  const sensor = (id, parent, name, value, unit = "°C", kind = "Temperature") => ({ id, parent, name, kind, unit, value });
  const readings = thermalReadings([
    sensor("1", "/intelcpu/0", "CPU Core #1", 71),
    sensor("2", "/intelcpu/0", "CPU Package", 64),
    sensor("3", "/nvidiagpu/0", "GPU Core", 55),
    sensor("4", "/nvme/0", "Temperature", 41),
    sensor("5", "/nvme/1", "Temperature", 47),
    sensor("6", "/lpc/nct", "Temperature #1", 38),
    sensor("7", "/intelcpu/0", "Bogus", 400),
    sensor("8", "/intelcpu/0", "Fahrenheit", 160, "°F"),
    sensor("9", "/intelcpu/0", "Load", 99, "%", "Load"),
  ]);
  const bySlot = Object.fromEntries(readings.map(reading => [reading.slot, reading]));
  assert.equal(bySlot.cpu.value, 64, "CPU package wins over a hotter core");
  assert.equal(bySlot.gpu.value, 55);
  assert.equal(bySlot.drive.value, 47);
  assert.equal(bySlot.drive.label, "Hottest drive");
  assert.equal(bySlot.board, undefined, "board only stands in when there is no CPU reading");
  const coresOnly = thermalReadings([sensor("1", "/amdcpu/0", "Core #1", 60), sensor("2", "/amdcpu/0", "Core #2", 66)]);
  assert.equal(coresOnly[0].value, 66);
  assert.match(coresOnly[0].source, /^Hottest core/);
  const boardOnly = thermalReadings([sensor("6", "/lpc/nct", "Temperature #1", 38)]);
  assert.deepEqual(boardOnly.map(reading => [reading.slot, reading.label]), [["board", "Board"]]);
  assert.deepEqual(thermalReadings([]), []);
});

test("network and disk aggregates avoid double counting and keep unmeasured as null", () => {
  const adapter = (name, rx, tx, totalRx, totalTx) => ({ name, receiveBytesPerSec: rx, transmitBytesPerSec: tx,
    totalReceiveBytes: totalRx, totalTransmitBytes: totalTx });
  const wifi = adapter("Wi-Fi", 100, 50, 9e9, 1e9);
  const vswitch = adapter("vEthernet", 100, 50, 1e9, 1e8);
  const down = adapter("Ethernet", null, null, 5e10, 5e10);
  assert.equal(primaryAdapter([vswitch, down, wifi]), wifi, "most traffic since boot among measured adapters");
  assert.equal(primaryAdapter([]), null);
  const disk = (instance, active, read, write) => ({ instance, activePercent: active, readBytesPerSec: read, writeBytesPerSec: write });
  const disks = [disk("0 C:", 12, 100, null), disk("1 D:", 40, 50, 10), disk("2 E:", null, null, null), disk("3", 140, 0, 0)];
  assert.equal(busiestDisk(disks)?.instance, "1 D:", "an impossible active time is ignored");
  assert.equal(busiestDisk([disk("x", null, 1, 1)]), null);
  assert.deepEqual(diskThroughput(disks), { read: 150, write: 10 });
  assert.deepEqual(diskThroughput([disk("x", null, null, null)]), { read: null, write: null });
});

test("niceDomain, formatUptime, windowLabel", () => {
  assert.deepEqual(niceDomain(41, 47, 30, 10), [30, 60]);
  assert.deepEqual(niceDomain(30, 92, 30, 10), [30, 100]);
  assert.deepEqual(niceDomain(Number.NaN, 5, 30, 10), [0, 30]);
  assert.equal(formatUptime(59), "0m");
  assert.equal(formatUptime(3 * 3600 + 7 * 60), "3h 7m");
  assert.equal(formatUptime(2 * 86400 + 5 * 3600), "2d 5h");
  assert.equal(formatUptime(null), "—");
  assert.equal(windowLabel(60), "1m");
  assert.equal(windowLabel(900), "15m");
});

test("Dash is a first-class view: preference, navigation, shortcut and command", () => {
  const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
  const preferences = read("../src/lib/workspace-preferences.ts");
  assert.match(preferences, /"dash"/);
  assert.match(preferences, /dashWindow/);
  const app = read("../src/app.tsx");
  assert.match(app, /label="Dash" icon=\{LayoutDashboard\}/);
  assert.match(app, /"0": "dash"/);
  assert.match(app, /recordDashSample\(snapshot, history\)/);
  assert.match(app, /SurfaceLoading title="Opening Dash"/);
  assert.match(read("../src/lib/command-registry.ts"), /id: "dash", label: "Show Dash"[^\n]*shortcut: "Ctrl 0"/);
  const workspace = read("../src/components/dash-workspace.tsx");
  assert.match(workspace, /import "\.\.\/dash\.css"/);
  assert.match(workspace, /onProcessContext=|onProcessContext:/);
  assert.match(app, /onProcessContext=\{openDashProcessContext\}/);
  assert.doesNotMatch(workspace, /innerHTML/, "tooltips and labels are text only");
  assert.doesNotMatch(read("../src/components/dash-charts.tsx"), /innerHTML/);
  assert.doesNotMatch(read("../src/dash.css"), /#[0-9a-f]{3,8}\b/i, "colours come from tokens only");
});
