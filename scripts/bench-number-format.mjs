// Repeatable Node-only microbenchmark for the per-cell formatting hot path.
// This does not measure React rendering or native process sampling.
import { performance } from "node:perf_hooks";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0, minimumFractionDigits: 0 });
const optionalTenth = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1, minimumFractionDigits: 0 });
const mandatoryTenth = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
function baseline(value, units) {
  const digits = Math.abs(value) >= 100 ? 0 : 1;
  return value.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: units && digits ? 1 : 0 });
}
function optimized(value, units) {
  return Math.abs(value) >= 100 ? integer.format(value) :
    units ? mandatoryTenth.format(value) : optionalTenth.format(value);
}
const values = Array.from({ length: 5000 }, (_, i) => (i * 987.12345) % 99123.3 / (i % 3 === 0 ? 10000 : i % 3 === 1 ? 10 : 1));
for (const value of [...values, -0, -0.1, -1.45, -99.99, -100, 0.04, 0.05, 0.25, 99999999999.99]) {
  for (const units of [false, true]) {
    const before = baseline(value, units);
    const after = optimized(value, units);
    if (before !== after) throw new Error(`Format mismatch for ${value} (units=${units}): ${before} != ${after}`);
  }
}
function bench(fn) {
  const trials = [];
  let checksum = 0;
  for (let round = 0; round < 12; round++) {
    const start = performance.now();
    for (let i = 0; i < values.length; i++) checksum += fn(values[i], i % 2 === 0).length;
    if (round >= 2) trials.push(performance.now() - start);
  }
  trials.sort((a,b) => a-b);
  return {medianMs: Math.round(trials[trials.length/2] * 1000)/1000,
    p90Ms: Math.round(trials[Math.floor(trials.length*.9)] * 1000)/1000, checksum};
}
const first=bench(baseline), second=bench(optimized);
console.log(JSON.stringify({kind:"Task number formatting A/B", inputCount:values.length,
  samples:10, baseline:first, optimized:second, speedupX:+(first.medianMs/second.medianMs).toFixed(2),
  semanticParity:true}, null, 2));
