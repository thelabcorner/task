import assert from "node:assert/strict";
import { test } from "node:test";
import { performance } from "node:perf_hooks";
import { bytes, compareRows, filterAndSort, processKey } from "../src/lib/processes.ts";
import { compareRecordedRows } from "../src/lib/flight-recorder-presenters.ts";

const row = (pid, name, cpu, memory = 0, executable = "") => ({
  pid, startedAt: 1700000000 + pid, parentPid: null,
  name, executable, cpu, memory, virtualMemory: memory * 2,
  readBytesPerSec: 0, writtenBytesPerSec: 0,
});

test("process identities include creation time", () => {
  assert.notEqual(processKey(row(41, "a", 1)), processKey({ ...row(41, "a", 1), startedAt: 1700009999 }));
});
test("native FILETIME keeps same-second PID replacement distinct and precision intact", () => {
  const first = { ...row(41, "a", 1), creationTicks: "133900000001000000" };
  const second = { ...first, creationTicks: "133900000001000001" };
  assert.notEqual(processKey(first), processKey(second));
  assert.equal(processKey(first), "41:133900000001000000");
  assert.equal(processKey(second), "41:133900000001000001");
});
test("sorting is deterministic and non-mutating", () => {
  const sample = [row(3, "three", 10), row(1, "one", 50), row(2, "two", 50)];
  const result = filterAndSort(sample, "", "cpu", true);
  assert.deepEqual(result.map(r => r.pid), [1, 2, 3]);
  assert.deepEqual(sample.map(r => r.pid), [3, 1, 2]);
});
test("uptime ordering depends only on creation time, never current clock", () => {
  const older = {...row(3, "older", 1), startedAt: 1700000000};
  const newer = {...row(4, "newer", 1), startedAt: 1700000500};
  const same = {...row(5, "same", 1), startedAt: 1700000000};
  assert.deepEqual(filterAndSort([newer, same, older], "", "uptime", true)
    .map(row => row.pid), [3, 5, 4]);
  assert.deepEqual(filterAndSort([newer, older], "", "uptime", false)
    .map(row => row.pid), [4, 3]);
});
test("CPU sorting keeps unready samples below measured zero in both directions", () => {
  const warming = { ...row(1, "warming.exe", 0), cpuReady: false };
  const measuredZero = { ...row(2, "idle.exe", 0), cpuReady: true };
  const busy = { ...row(3, "busy.exe", 2.5), cpuReady: true };
  assert(compareRows(warming, measuredZero, "cpu", true) > 0,
    "unavailable CPU must not rank above a measured 0% (descending)");
  assert(compareRows(warming, measuredZero, "cpu", false) > 0,
    "unavailable CPU must not rank above a measured 0% (ascending)");
  assert(compareRows(warming, busy, "cpu", false) > 0);
  assert(compareRows(measuredZero, busy, "cpu", false) < 0);
  assert.deepEqual(filterAndSort([warming, busy, measuredZero], "", "cpu", true)
    .map(r => r.pid), [3, 2, 1]);
  assert.deepEqual(filterAndSort([warming, busy, measuredZero], "", "cpu", false)
    .map(r => r.pid), [2, 3, 1]);
});
test("optional counters sort unavailable below measured zero in both directions", () => {
  const missing = { ...row(1, "missing.exe", 1), threadCount: null, treeCpu: null, readBytesTotal: undefined };
  const zero = { ...row(2, "zero.exe", 1), threadCount: 0, treeCpu: 0, readBytesTotal: 0 };
  for (const key of ["threadCount", "treeCpu", "readBytesTotal"]) {
    assert(compareRows(missing, zero, key, true) > 0, key + " descending");
    assert(compareRows(missing, zero, key, false) > 0, key + " ascending");
  }
});
test("start-time and uptime sorting use full FILETIME precision within one second", () => {
  const base = 133900000001000000n;
  const first = { ...row(900, "first.exe", 1), startedAt: 1700000000, creationTicks: base.toString() };
  const second = { ...row(100, "second.exe", 1), startedAt: 1700000000, creationTicks: (base + 1n).toString() };
  const laterSecond = { ...row(50, "later.exe", 1), startedAt: 1700000001, creationTicks: (base + 10000000n).toString() };
  assert.deepEqual(filterAndSort([second, laterSecond, first], "", "startedAt", false)
    .map(r => r.pid), [900, 100, 50],
    "same-second starts keep FILETIME order, not PID order");
  assert.deepEqual(filterAndSort([first, second, laterSecond], "", "startedAt", true)
    .map(r => r.pid), [50, 100, 900]);
  assert.deepEqual(filterAndSort([first, second, laterSecond], "", "uptime", false)
    .map(r => r.pid), [50, 100, 900],
    "shortest uptime first means the genuinely newest process first");
  assert.deepEqual(filterAndSort([first, second, laterSecond], "", "uptime", true)
    .map(r => r.pid), [900, 100, 50]);
});
test("recorded CPU sorting respects readiness and exact creation ticks", () => {
  const warming = { ...row(1, "warming.exe", 0), cpuReady: false, startedAt: 1700000000, creationTicks: "133900000001000000" };
  const measuredZero = { ...row(2, "idle.exe", 0), cpuReady: true, startedAt: 1700000000, creationTicks: "133900000001000001" };
  assert(compareRecordedRows(warming, measuredZero, "cpu", true) > 0);
  assert(compareRecordedRows(warming, measuredZero, "cpu", false) > 0);
  const first = { ...row(900, "first.exe", 1), startedAt: 1700000000, creationTicks: "133900000001000000" };
  const second = { ...row(100, "second.exe", 1), startedAt: 1700000000, creationTicks: "133900000001000001" };
  assert(compareRecordedRows(first, second, "startedAt", false) < 0,
    "recorded start-time ties use FILETIME before PID");
});
test("case-insensitive name and path query, plus PID search", () => {
  const sample = [row(1, "OpenFork.exe", 1, 100, "C:\\Dev\\OpenFork.exe"), row(8123, "Chrome.exe", 2, 200, "C:\\Program Files\\Chrome.exe")];
  assert.equal(filterAndSort(sample, "openfork", "name", false)[0].pid, 1);
  assert.equal(filterAndSort(sample, "PROGRAM FILES", "name", false)[0].pid, 8123);
  assert.equal(filterAndSort(sample, "8123", "name", false)[0].pid, 8123);
  assert.equal(filterAndSort(sample, "no-such-process", "name", false).length, 0);
});
test("formats boundary quantities", () => {
  assert.equal(bytes(1024), "1.0 KiB");
  assert.equal(bytes(1024 ** 3), "1.0 GiB");
  assert.equal(bytes(Number.NaN), "0 B");
});
test("sort/filter handles 20,000 processes with bounded elapsed work", () => {
  const list = Array.from({ length: 20000 }, (_, i) => row(1000 + i, "process-" + i + ".exe", (i * 231.71) % 100, i * 1024, "C:\\Apps\\process-" + i + ".exe"));
  const started = performance.now();
  const all = filterAndSort(list, "", "cpu", true);
  const matched = filterAndSort(list, "process-199", "memory", true);
  const duration = performance.now() - started;
  assert.equal(all.length, 20000);
  assert(matched.length >= 10);
  assert(duration < 2000, "Unexpectedly slow JS sort/filter: " + duration.toFixed(1) + "ms");
  console.log("20,000-row sort + filtered sort: " + duration.toFixed(2) + " ms");
});
