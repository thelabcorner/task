/**
 * Deterministic data-plane microbenchmark. No privileged access or live
 * process operations. This measures Node.js algorithms, NOT WebView2 p99.
 * Usage: node scripts/bench-data.mjs
 */
import { performance } from "node:perf_hooks";
import { ProcessViewIndex } from "../src/lib/process-view.ts";
import { flattenProcessTree } from "../src/lib/process-tree.ts";
import { reconcileSnapshot, indexSnapshot } from "../src/lib/snapshot-index.ts";
import { filterAndSort } from "../src/lib/processes.ts";

const count = Number(process.argv[2] || 20_000);
if (!Number.isInteger(count) || count < 1 || count > 100_000) {
  throw new Error("Expected process count between 1 and 100000");
}

function makeRows(n) {
  const names = ["WebStorm", "Chrome", "OpenFork", "Vite", "Node", "Rust", "Windows", "System"];
  return Array.from({ length: n }, (_, i) => {
    const name = names[i & 7] + "-" + i + ".exe";
    return {
      pid: 3000 + i, parentPid: i % 11 ? 3000 + Math.floor(i / 11) : null,
      startedAt: 1_800_000_000 + Math.floor(i / 101), name,
      executable: "C:\\Dev\\Applications\\" + name,
      cpu: (i * 1_291 % 1000) / 10, memory: 30_000_000 + (i * 7_613_527 % 2_000_000_000),
      virtualMemory: 600_000_000 + i * 11_000,
      readBytesPerSec: i * 73 % 2_000_000,
      writtenBytesPerSec: i * 17 % 1_000_000,
    };
  });
}
const sample = makeRows(count);
const changed = sample.map((row, i) => ({ ...row, cpu: (row.cpu + 7 * i) % 100 }));
const snapshot = (sequence, rows) => ({
  sequence, capturedAt: sequence * 1000, durationMs: 4,
  totalMemory: 128 * 1024 ** 3, usedMemory: 24 * 1024 ** 3, cpu: 22,
  logicalCpus: 24, processCount: rows.length, readBytesPerSec: 1000,
  writtenBytesPerSec: 1000, rows,
});
const results = [];
function measure(name, makeOperation, iterations = 35) {
  const execute = makeOperation();
  for (let i = 0; i < 5; i++) execute(i);
  const values = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    execute(i);
    values.push(performance.now() - start);
  }
  values.sort((a, b) => a - b);
  const percentile = fraction => values[Math.min(values.length - 1, Math.ceil(fraction * values.length) - 1)];
  results.push({
    name, runs: values.length,
    medianMs: Number(percentile(.5).toFixed(3)),
    p95Ms: Number(percentile(.95).toFixed(3)),
    maxMs: Number(values.at(-1).toFixed(3)),
  });
}
measure("sort CPU descending", () => () => filterAndSort(sample, "", "cpu", true));
measure("structured query + stable update", () => {
  const index = new ProcessViewIndex();
  return i => index.update(i % 2 ? sample : changed, {
    query: "cpu>50%", sortKey: "cpu", descending: true,
    reorder: "stable", intervalMs: 5000, now: i * 900, hold: false,
  });
});
measure("live query + rerank", () => {
  const index = new ProcessViewIndex();
  return i => index.update(i % 2 ? sample : changed, {
    query: "cpu>50%", sortKey: "cpu", descending: true,
    reorder: "live", intervalMs: 5000, now: i * 900, hold: false,
  });
});
measure("ancestry traversal", () => () => flattenProcessTree(sample, new Set()));
measure("snapshot structural sharing", () => {
  let current = snapshot(1, sample);
  return i => { current = reconcileSnapshot(current, snapshot(i+2, i % 2 ? changed : sample)); };
});
measure("identity index construction", () => () => indexSnapshot(sample));
console.log(JSON.stringify({
  label: "Task data-plane microbenchmark — not native or overloaded UI evidence",
  node: process.version, processCount: count,
  platform: process.platform, architecture: process.arch,
  heapUsedMB: Number((process.memoryUsage().heapUsed / 1024 ** 2).toFixed(2)),
  results,
}, null, 2));
