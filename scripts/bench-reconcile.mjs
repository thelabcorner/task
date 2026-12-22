/**
 * Same-process A/B benchmark of snapshot structural sharing.
 * The baseline is the original composite-string-key + dynamic field-loop
 * implementation. Keep it only here as an optimization oracle, never on
 * Task's production hot path.
 */
import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";
import { reconcileSnapshot } from "../src/lib/snapshot-index.ts";
const sizes = [2000, 20000, 50000];
const ITERATIONS = 55;
const keys = ["cpu", "memory", "virtualMemory", "readBytesPerSec", "writtenBytesPerSec"];
const processKey = r => r.pid + ":" + r.startedAt;
function baseline(previous, incoming) {
  if (!previous || !previous.rows.length || !incoming.rows.length) return incoming;
  const old = new Map();
  for (const row of previous.rows) old.set(processKey(row), row);
  let reused = 0;
  const rows = incoming.rows.map(row => {
    const prior = old.get(processKey(row));
    if (!prior || prior.name !== row.name || prior.parentPid !== row.parentPid ||
      prior.executable !== row.executable || keys.some(key => prior[key] !== row[key])) return row;
    reused++; return prior;
  });
  const same = reused === rows.length && previous.rows.length === rows.length &&
    rows.every((row, index) => row === previous.rows[index]);
  return { ...incoming, rows: same ? previous.rows : rows };
}
function fixture(n) {
  const previous = Array.from({ length: n }, (_, i) => ({
    pid: 1234 + i, startedAt: 1770000000 + i % 100, parentPid: i % 7 ? 1234 : null,
    name: "process-" + i, executable: "C:\\Task\\" + i + ".exe",
    cpu: i * 0.125, memory: i * 10_000, virtualMemory: i * 50_000,
    readBytesPerSec: i * 50, writtenBytesPerSec: i * 20,
  }));
  const next = previous.map((row, i) => ({
    ...row, cpu: i % 13 ? row.cpu : row.cpu + 1,
  }));
  return [{ sequence:1, rows:previous }, { sequence:2, rows:next }];
}
function resultTimes(times) {
  times.sort((a,b) => a-b);
  const pick = p => Number(times[Math.ceil(p * times.length)-1].toFixed(3));
  return {medianMs:pick(.5),p95Ms:pick(.95)};
}
const results = [];
for(const n of sizes) {
  const [before, after] = fixture(n);
  for(let warm=0;warm<8;warm++) {
    baseline(before,after);
    reconcileSnapshot(before,after);
  }
  const base=[],newer=[];
  for(let i=0;i<ITERATIONS;i++) {
    const sequence = i % 2 ? ["new","old"] : ["old","new"];
    for(const variant of sequence) {
      const started=performance.now();
      const updated=variant==="old"?baseline(before,after):reconcileSnapshot(before,after);
      (variant==="old"?base:newer).push(performance.now()-started);
      // Both must share the same set of unchanged source objects.
      assert.equal(updated.rows.length,n);
      assert.strictEqual(updated.rows[1],before.rows[1]);
      assert.notStrictEqual(updated.rows[0],before.rows[0]);
    }
  }
  const legacy=resultTimes(base),optimized=resultTimes(newer);
  results.push({
    rows:n,baseline:legacy,optimized,
    medianSpeedupX:Number((legacy.medianMs/optimized.medianMs).toFixed(2)),
    p95SpeedupX:Number((legacy.p95Ms/optimized.p95Ms).toFixed(2)),
  });
}
console.log(JSON.stringify({label:"Task structural-sharing A/B (Node microbenchmark, not Windows UI)",node:process.version,iterations:ITERATIONS,results},null,2));
