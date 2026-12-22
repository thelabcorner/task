import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appendHardwareHistory, hardwareStats, hardwareAxis, hardwareContinuityGapMs,
  HARDWARE_HISTORY_LIMIT,
} from "../src/lib/hardware-history.ts";
import { sanitizeWorkspace } from "../src/lib/workspace-preferences.ts";

const sensor = (id, value, options = {}) => ({
  id, parent: "/amdcpu/0", name: "CPU Package", kind: "Temperature", unit: "°C",
  value, ...options,
});

test("hardware history appends actual native generations and never invents gaps or zeroes", () => {
  let history = appendHardwareHistory({}, [sensor("temp", 51)], 1000, 5, "ohm:");
  history = appendHardwareHistory(history, [sensor("temp", null)], 4000, 5, "ohm:");
  history = appendHardwareHistory(history, [sensor("temp", 53)], 7000, 5, "ohm:");
  assert.deepEqual(history["ohm:temp"].points, [
    { at: 1000, value: 51 }, { at: 4000, value: null }, { at: 7000, value: 53 },
  ]);
  const stats = hardwareStats(history["ohm:temp"].points, 6000);
  assert.deepEqual(stats, { count: 2, min: 51, max: 53, avg: 52 });
});

test("independent OHM and NVML generations never discard each other's history", () => {
  let history = appendHardwareHistory({}, [sensor("cpu", 48)], 1000, 3, "ohm:");
  history = appendHardwareHistory(history, [sensor("gpu", 65)], 1100, 3, "nvml:");
  history = appendHardwareHistory(history, [sensor("cpu", 49)], 4000, 3, "ohm:");
  assert.equal(history["nvml:gpu"].points.length, 1);
  assert.equal(history["ohm:cpu"].points.length, 2);
  history = appendHardwareHistory(history, [], 7000, 3, "ohm:");
  assert.equal(history["ohm:cpu"].points.at(-1).value, null);
  history = appendHardwareHistory(history, [sensor("cpu", 50)], 10000, 3, "ohm:");
  assert.deepEqual(history["ohm:cpu"].points.map(point => point.value), [49, null, 50]);
  history = appendHardwareHistory(history, [], 13000, 3, "ohm:");
  history = appendHardwareHistory(history, [], 16000, 3, "ohm:");
  history = appendHardwareHistory(history, [], 19000, 3, "ohm:");
  assert(!("ohm:cpu" in history));
  assert.equal(history["nvml:gpu"].points.length, 1);
});

test("hardware histories stay bounded and source removals release stale identities", () => {
  let history = {};
  for (let i = 1; i <= HARDWARE_HISTORY_LIMIT * 3; i++) {
    history = appendHardwareHistory(history, [sensor("cpu", i)], i * 3000,
      HARDWARE_HISTORY_LIMIT, "ohm:");
  }
  assert.equal(history["ohm:cpu"].points.length, HARDWARE_HISTORY_LIMIT);
  assert.equal(history["ohm:cpu"].points.at(-1).value, HARDWARE_HISTORY_LIMIT * 3);
  history = appendHardwareHistory(history, [sensor("gpu", 61)], 9999999,
    HARDWARE_HISTORY_LIMIT, "ohm:");
  assert.equal(history["ohm:cpu"].points.at(-1).value, null);
  history = appendHardwareHistory(history, [sensor("gpu", 62)], 10002999,
    HARDWARE_HISTORY_LIMIT, "ohm:");
  history = appendHardwareHistory(history, [sensor("gpu", 63)], 10005999,
    HARDWARE_HISTORY_LIMIT, "ohm:");
  assert(!("ohm:cpu" in history));
  assert.equal(history["ohm:gpu"].points.length, 3);
});

test("invalid values remain missing, and a device identity change resets its trace", () => {
  let history = appendHardwareHistory({}, [sensor("x", Infinity)], 1000, 10, "ohm:");
  assert.equal(history["ohm:x"].points[0].value, null);
  history = appendHardwareHistory(history, [sensor("x", 7, { parent: "/gpu/0" })], 2000, 10, "ohm:");
  assert.deepEqual(history["ohm:x"].points, [{ at: 2000, value: 7 }]);
  history = appendHardwareHistory(history, [sensor("x", 8)], 1500, 10, "ohm:");
  assert.deepEqual(history["ohm:x"].points, [{ at: 1500, value: 8 }]);
});

test("temperature axes are adaptive and percentage axes retain absolute semantics", () => {
  const points = [{ at: 1000, value: 46 }, { at: 2000, value: 49 }];
  const temperature = hardwareAxis(points, "Temperature", 60_000);
  assert(temperature.min < 46 && temperature.max > 49);
  assert.deepEqual(hardwareAxis(points, "Load", 60_000), { min: 0, max: 100 });
  assert.deepEqual(hardwareStats([{ at: 1000, value: null }], 60_000),
    { count: 0, min: null, max: null, avg: null });
});

test("adaptive gap timing keeps normal slow WMI samples connected", () => {
  const slowWmi = [0, 5400, 10800, 16200, 21600].map(at => ({at: at + 1000, value: 65}));
  const threshold = hardwareContinuityGapMs(slowWmi, "ohm:/amdcpu/0/temp");
  assert(threshold > 5400);
  assert(threshold < 20000, "missing 20 seconds should still break a healthy 5.4s cadence");
  assert.equal(hardwareContinuityGapMs([{at:1000,value:35}], "ohm:x"), 9000);
  assert.equal(hardwareContinuityGapMs([{at:1000,value:35}], "nvml:x"), 4500);
});

test("hardware navigation and graph controls survive preference restoration safely", () => {
  const saved = sanitizeWorkspace({
    hardwareDevice: "ohm:/amdcpu/0",
    hardwareSensor: "ohm:/amdcpu/0/temperature/0",
    hardwareKind: "Voltage",
    hardwareSpan: 180,
    hardwareGrid: false,
  });
  assert.equal(saved.hardwareDevice, "ohm:/amdcpu/0");
  assert.equal(saved.hardwareSensor, "ohm:/amdcpu/0/temperature/0");
  assert.equal(saved.hardwareKind, "Voltage");
  assert.equal(saved.hardwareSpan, 180);
  assert.equal(saved.hardwareGrid, false);
  const malformed = sanitizeWorkspace({
    hardwareDevice: 42, hardwareSensor: "x".repeat(600),
    hardwareKind: "not-an-option", hardwareSpan: 86400, hardwareGrid: "no",
  });
  assert.equal(malformed.hardwareDevice, "");
  assert.equal(malformed.hardwareSensor.length, 512);
  assert.equal(malformed.hardwareKind, "all");
  assert.equal(malformed.hardwareSpan, 60);
  assert.equal(malformed.hardwareGrid, true);
});
