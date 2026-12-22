import test from "node:test";
import assert from "node:assert/strict";
import { formatSize, formatRate, SIZE_MODES, RATE_MODES } from "../src/lib/unit-preferences.ts";

function oldFixed(value, units = false) {
  const digits = Math.abs(value) >= 100 ? 0 : 1;
  return value.toLocaleString("en-US", {
    maximumFractionDigits: digits,
    minimumFractionDigits: units && digits ? 1 : 0,
  });
}
function oldMagnitude(value, base, units) {
  let amount = value, index = 0;
  while (amount >= base && index < units.length - 1) { amount /= base; index++; }
  return oldFixed(amount, index !== 0) + " " + units[index];
}
function oldSize(value, mode = "iec") {
  if (!Number.isFinite(value) || value < 0) return "—";
  if (mode === "iec") return oldMagnitude(value, 1024, ["B","KiB","MiB","GiB","TiB","PiB"]);
  if (mode === "si") return oldMagnitude(value, 1000, ["B","kB","MB","GB","TB","PB"]);
  const factor = mode === "MiB" ? 1024 ** 2 : mode === "GiB" ? 1024 ** 3
    : mode === "MB" ? 1e6 : 1e9;
  return oldFixed(value / factor) + " " + mode;
}
function oldRate(value, mode = "iec-bytes") {
  if (!Number.isFinite(value) || value < 0) return "—";
  if (mode === "iec-bytes") return oldSize(value, "iec") + "/s";
  if (mode === "si-bytes") return oldSize(value, "si") + "/s";
  if (mode === "si-bits") return oldMagnitude(value * 8, 1000,
    ["bps","kbps","Mbps","Gbps","Tbps"]);
  const factor = mode === "MiBps" ? 1024 ** 2 : mode === "MBps" ? 1e6 : 1e6 / 8;
  return oldFixed(value / factor) + " " + (mode === "MiBps" ? "MiB/s" : mode === "MBps" ? "MB/s" : "Mbps");
}

test("cached Intl formatters match original locale formatting for every supported unit", () => {
  const values = [
    -1, -0, 0, 0.01, 0.05, 0.15, 0.25, 0.99, 1.05, 9.99, 99.99, 100,
    1023.95, 1024, 1024.05, 999999.5, 1e6, 1024 ** 3,
    Number.MAX_SAFE_INTEGER, Infinity, NaN,
  ];
  let seed = 123456789;
  for (let n = 0; n < 2048; n++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    values.push(seed / (n % 3 === 0 ? 1e5 : n % 3 === 1 ? 100 : 1));
  }
  for (const value of values) {
    for (const mode of SIZE_MODES) {
      assert.equal(formatSize(value, mode), oldSize(value, mode), `formatSize ${value} ${mode}`);
    }
    for (const mode of RATE_MODES) {
      assert.equal(formatRate(value, mode), oldRate(value, mode), `formatRate ${value} ${mode}`);
    }
  }
});
