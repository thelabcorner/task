import { performance } from "node:perf_hooks";
import { ProcessViewIndex } from "../src/lib/process-view.ts";
import { compareRows } from "../src/lib/processes.ts";

const count = Number(process.argv[2] || 20_000);
const passes = Number(process.argv[3] || 80);
const rows = Array.from({ length: count }, (_, i) => ({
  pid: i + 700, startedAt: 1760000000 + i, parentPid: null,
  name: "app-" + (i % 257), executable: "C:\\Apps\\process-" + (i % 257),
  cpu: i % 100, memory: i * 512,
  virtualMemory: i * 1024, readBytesPerSec: i * 5, writtenBytesPerSec: i * 7,
}));
const next = rows.map((row, i) => ({ ...row, cpu: (i * 67) % 100 }));
const alternate = rows.map((row, i) => ({ ...row, cpu: (i * 47) % 100 }));
const options = { query: "", sortKey: "cpu", descending: true,
  reorder: "stable", intervalMs: 5000, now: 10_000, hold: false };
const samples = {
  numeric: [],
  string: [],
};
function baselineFactory(initial) {
  const order = initial.map(r => r.pid + ":" + r.startedAt);
  return function reconcile(items) {
    const lookup = new Map();
    for (const row of items) lookup.set(row.pid + ":" + row.startedAt, row);
    const kept = order.filter(key => lookup.has(key));
    const known = new Set(kept);
    const newcomers = [];
    for (const [key, row] of lookup) if (!known.has(key)) newcomers.push(row);
    newcomers.sort((a, b) => compareRows(a, b, "cpu", true));
    kept.push(...newcomers.map(row => row.pid + ":" + row.startedAt));
    return kept.map(key => lookup.get(key));
  };
}
const numeric = new ProcessViewIndex();
numeric.update(rows, { ...options, now: 0 });
const baseline = baselineFactory(numeric.update(rows, options).rows);
function measure(fn, values) {
  for (let i = 0; i < passes; i++) {
    const begin = performance.now();
    const result = fn(i & 1 ? next : alternate);
    values.push(performance.now() - begin);
    if (result.length !== count) throw new Error("incorrect row count");
  }
}
for (let trial = 0; trial < 2; trial++) {
  measure(items => numeric.update(items, options).rows, trial ? samples.numeric : []);
  measure(items => baseline(items), trial ? samples.string : []);
}
function stats(arr) {
  const sorted = [...arr].sort((a, b) => a - b);
  const quant = p => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
  return { minMs: quant(0), medianMs: quant(.5), p95Ms: quant(.95), p99Ms: quant(.99) };
}
const a=stats(samples.numeric), b=stats(samples.string);
console.log(JSON.stringify({
  rows: count, passes,
  numeric: a, string: b,
  medianSpeedup: Number((b.medianMs / a.medianMs).toFixed(2)),
}, null, 2));
