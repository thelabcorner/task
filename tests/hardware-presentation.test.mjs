import test from "node:test";
import assert from "node:assert/strict";
import {
  HARDWARE_PIN_LIMIT, canPin, displayHardwareId, groupSensors, nextSensorIndex,
  providerStatus, sensorGroupId, sensorHasMeter, sensorMeter, sensorThreshold, togglePinned,
} from "../src/lib/hardware-presentation.ts";

test("sensors group in the spec order with empty groups omitted", () => {
  const sensors = [
    { id: "a", kind: "Fan" }, { id: "b", kind: "Temperature" }, { id: "c", kind: "Throughput" },
    { id: "d", kind: "Load" }, { id: "e", kind: "Level" }, { id: "f", kind: "Temperature" },
    { id: "g", kind: "Frequency" }, { id: "h", kind: "Current" }, { id: "i", kind: "Voltage" },
    { id: "j", kind: "Control" },
  ];
  const groups = groupSensors(sensors);
  assert.deepEqual(groups.map(group => group.id),
    ["temperature", "load", "clock", "power", "fan", "voltage", "data", "other"]);
  assert.deepEqual(groups[0].sensors.map(sensor => sensor.id), ["b", "f"]);
  assert.deepEqual(groups[4].sensors.map(sensor => sensor.id), ["a", "j"]);
  assert.deepEqual(groupSensors([{ kind: "Load" }]).map(group => group.label), ["Load"]);
  assert.deepEqual(groupSensors([]), []);
  assert.equal(sensorGroupId("SmallData"), "data");
});

test("temperature and load thresholds are paired with a label", () => {
  assert.equal(sensorThreshold("Temperature", 84.9, "°C").level, "normal");
  assert.equal(sensorThreshold("Temperature", 85, "°C").level, "warn");
  assert.equal(sensorThreshold("Temperature", 94.9, "°C").level, "warn");
  assert.equal(sensorThreshold("Temperature", 95, "°C").level, "danger");
  assert.match(sensorThreshold("Temperature", 99, "°C").label, /Critical/);
  assert.match(sensorThreshold("Temperature", 90, "°C").label, /High/);
  assert.equal(sensorThreshold("Load", 94.9, "%").level, "normal");
  assert.equal(sensorThreshold("Load", 95, "%").level, "warn");
  assert.equal(sensorThreshold("Load", 100, "%").level, "warn");
  assert.notEqual(sensorThreshold("Load", 100, "%").label, "");
});

test("thresholds never invent a state for unavailable or unrelated readings", () => {
  assert.equal(sensorThreshold("Temperature", null).level, "normal");
  assert.equal(sensorThreshold("Temperature", NaN).level, "normal");
  assert.equal(sensorThreshold("Fan", 9000, "RPM").level, "normal");
  assert.equal(sensorThreshold("Power", 400, "W").level, "normal");
  assert.equal(sensorThreshold("Temperature", 120, "RPM").level, "normal");
});

test("trend meters exist only for load, control and temperature", () => {
  assert.deepEqual(sensorMeter("Load", 42, "%"), { value: 42, max: 100 });
  assert.deepEqual(sensorMeter("Control", 30, "%"), { value: 30, max: 100 });
  assert.deepEqual(sensorMeter("Temperature", 61, "°C"), { value: 61, max: 100 });
  assert.equal(sensorMeter("Clock", 4000, "MHz"), null);
  assert.equal(sensorMeter("Power", 90, "W"), null);
  assert.equal(sensorMeter("Load", null, "%"), null);
  assert.equal(sensorHasMeter("Fan"), false);
  assert.equal(sensorHasMeter("Temperature"), true);
});

test("pinning preserves order, toggles off, and respects the cap", () => {
  assert.deepEqual(togglePinned([], "a"), ["a"]);
  assert.deepEqual(togglePinned(["a", "b"], "c"), ["a", "b", "c"]);
  assert.deepEqual(togglePinned(["a", "b", "c"], "b"), ["a", "c"]);
  const full = Array.from({ length: HARDWARE_PIN_LIMIT }, (_, index) => "s" + index);
  assert.equal(togglePinned(full, "extra"), full);
  assert.equal(canPin(full, "extra"), false);
  assert.equal(canPin(full, "s3"), true);
  assert.deepEqual(togglePinned(full, "s0").length, HARDWARE_PIN_LIMIT - 1);
});

test("roving keyboard navigation clamps at the ends", () => {
  assert.equal(nextSensorIndex("ArrowDown", 0, 3), 1);
  assert.equal(nextSensorIndex("ArrowDown", 2, 3), 2);
  assert.equal(nextSensorIndex("ArrowUp", 0, 3), 0);
  assert.equal(nextSensorIndex("ArrowUp", 2, 3), 1);
  assert.equal(nextSensorIndex("Home", 2, 3), 0);
  assert.equal(nextSensorIndex("End", 0, 3), 2);
  assert.equal(nextSensorIndex("ArrowDown", -1, 3), 0);
  assert.equal(nextSensorIndex("x", 0, 3), -1);
  assert.equal(nextSensorIndex("End", 0, 0), -1);
});

test("provider status is honest about connectivity", () => {
  assert.deepEqual(providerStatus({ providers: 2, connecting: false, native: true }),
    { tone: "ok", live: true, label: "Live · 2 providers" });
  assert.equal(providerStatus({ providers: 1, connecting: false, native: true }).label, "Live · 1 provider");
  assert.equal(providerStatus({ providers: 0, connecting: true, native: true }).label, "Connecting");
  assert.equal(providerStatus({ providers: 0, connecting: false, native: true }).tone, "warn");
  assert.equal(providerStatus({ providers: 0, connecting: false, native: false }).label, "Native telemetry only");
});

test("hardware ids drop the internal provider prefix", () => {
  assert.equal(displayHardwareId("ohm:/intelcpu/0"), "/intelcpu/0");
  assert.equal(displayHardwareId("lhm:/intelcpu/0"), "/intelcpu/0");
  assert.equal(displayHardwareId("nvml:GPU-1"), "GPU-1");
  assert.equal(displayHardwareId("/lpc/0"), "/lpc/0");
});
