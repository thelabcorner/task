import {
  EMPTY_MONITOR_GRAPH_HISTORY as EMPTY,
  mergeMonitorGraphHistory as merge,
} from "../src/lib/monitor-graph-hydration.ts";

// Bounded dev-host measurement of the history merge used on every live tick
// and on first-visit hydration. No OS calls, no browser, no Task mutation.
const BASE = 1_793_524_000_000;

function frames(count, cores, latest = count) {
  return Array.from({length: count}, (_, index) => ({
    sequence: latest - count + index + 1,
    capturedAt: BASE + index * 1000,
    cpu: 20 + (index % 30),
    usedMemory: 30e9 + index * 1e6,
    totalMemory: 64e9,
    readBytesPerSec: index * 1000,
    writtenBytesPerSec: index * 200,
    logicalCpuUsage: Array.from({length: cores}, (_, core) => (index + core) % 100),
    cpuUtilityPercent: 50 + (index % 20),
    capturedMonoMs: index * 900,
    reducedCadence: index % 10 === 0,
  }));
}

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
}

function measure(label, work, iterations = 500) {
  for (let index = 0; index < 50; index++) work();
  const durations = [];
  for (let index = 0; index < iterations; index++) {
    const start = performance.now();
    work();
    durations.push((performance.now() - start) * 1000);
  }
  return {
    label,
    iterations,
    p50Us: Number(percentile(durations, 0.5).toFixed(2)),
    p95Us: Number(percentile(durations, 0.95).toFixed(2)),
    maxUs: Number(Math.max(...durations).toFixed(2)),
  };
}

for (const cores of [24, 256]) {
  const history = merge(EMPTY, frames(90, cores));
  const liveFrame = frames(1, cores, 91)[0];
  const bytes = Buffer.byteLength(JSON.stringify(history), "utf8");
  const hydration = measure("first-visit replay 90 frames / " + cores + " cores",
    () => merge(EMPTY, frames(90, cores)));
  const live = measure("live tick merge 90+1 / " + cores + " cores",
    () => merge(history, [liveFrame]));
  console.log(JSON.stringify({
    cores,
    historyBytes: bytes,
    bytesPerFrame: Math.round(bytes / 90),
    hydration,
    live,
  }));
}
