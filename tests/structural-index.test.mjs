import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { reconcileSnapshot, indexSnapshot } from "../src/lib/snapshot-index.ts";
import { flattenProcessTree, includeAncestors } from "../src/lib/process-tree.ts";
import { processKey } from "../src/lib/processes.ts";

const row = (pid, parentPid = null, startedAt = 10, cpu = 1) => ({
  pid, parentPid, startedAt, cpu, name: "task-" + pid,
  executable: "C:\\Program Files\\task-" + pid,
  memory: pid * 1024, virtualMemory: pid * 4096,
  readBytesPerSec: 1000, writtenBytesPerSec: 2000,
});
const snap = (sequence, rows) => ({
  sequence, capturedAt: sequence * 1000, durationMs: 1,
  totalMemory: 80000, usedMemory: 1000, cpu: 1, logicalCpus: 4,
  processCount: rows.length, readBytesPerSec: 0, writtenBytesPerSec: 0, rows,
});

test("snapshot reconciliation retains identity of unchanged rows", () => {
  const before = snap(1, [row(20), row(21), row(22)]);
  const after = reconcileSnapshot(before, snap(2, [row(20), row(21, null, 10, 4), row(22)]));
  assert.strictEqual(after.rows[0], before.rows[0]);
  assert.notStrictEqual(after.rows[1], before.rows[1]);
  assert.strictEqual(after.rows[2], before.rows[2]);
  assert.equal(after.sequence, 2);
  assert.equal(after.capturedAt, 2000);
  assert.equal(after.rows[1].cpu, 4);
});
test("all optional Windows counters invalidate stale shared rows", () => {
  const counters = {
    workingSet: 4096, readBytesTotal: 1024, writtenBytesTotal: 2048,
    threadCount: 8, handleCount: 41, basePriority: 8, sessionId: 1,
    pageFaults: 15, peakWorkingSet: 2048, peakVirtualMemory: 8192,
  };
  const original = { ...row(77), ...counters };
  for (const field of Object.keys(counters)) {
    const updated = { ...original, [field]: counters[field] + 1 };
    const result = reconcileSnapshot(snap(1, [original]), snap(2, [updated]));
    assert.notStrictEqual(result.rows[0], original, "stale " + field);
    assert.equal(result.rows[0][field], updated[field]);
  }
  // Availability transitions must also update the visible value, not retain
  // either a previous measurement or a stale null.
  for (const replacement of [null, undefined]) {
    const result = reconcileSnapshot(snap(1, [original]),
      snap(2, [{ ...original, threadCount: replacement }]));
    assert.notStrictEqual(result.rows[0], original);
    assert.strictEqual(result.rows[0].threadCount, replacement);
  }
  const retained = reconcileSnapshot(snap(1, [original]), snap(2, [{ ...original }]));
  assert.strictEqual(retained.rows[0], original);
});
test("CPU readiness transitions invalidate the row without inventing zero utilization", () => {
  const waiting = { ...row(54), cpu: 0, cpuReady: false };
  const measured = { ...waiting, cpuReady: true }; // still zero, but now genuinely measured
  const updated = reconcileSnapshot(snap(1, [waiting]), snap(2, [measured]));
  assert.notStrictEqual(updated.rows[0], waiting);
  assert.equal(updated.rows[0].cpuReady, true);
  assert.equal(updated.rows[0].cpu, 0);
  const same = reconcileSnapshot(snap(2, [measured]), snap(3, [{ ...measured }]));
  assert.strictEqual(same.rows[0], measured);
});
test("native cycle-based CPU updates invalidate memoized process rows", () => {
  const original={...row(54),cycleCpu:7.5};
  const next=reconcileSnapshot(snap(1,[original]),snap(2,[{...original,cycleCpu:null}]));
  assert.notStrictEqual(next.rows[0],original);
  assert.equal(next.rows[0].cycleCpu,null);
});
test("native exact process creation token changes invalidate shared rows", () => {
  const prior = { ...row(7, null, 200), creationTicks: "133900000001000000" };
  const changed = { ...prior, creationTicks: "133900000009000000" };
  const updated = reconcileSnapshot(snap(1, [prior]), snap(2, [changed]));
  assert.notStrictEqual(updated.rows[0], prior);
  assert.equal(updated.rows[0].creationTicks, changed.creationTicks);
});
test("same-second PID replacement receives a distinct native selection key", () => {
  const older = { ...row(918, null, 123), creationTicks: "133900000001000000" };
  const newer = { ...older, creationTicks: "133900000001000001" };
  assert.notEqual(processKey(older), processKey(newer));
  assert.deepEqual([...indexSnapshot([newer]).keys()], [processKey(newer)]);
  assert.equal(indexSnapshot([newer]).has(processKey(older)), false);
  assert.deepEqual(flattenProcessTree(
    [older, { ...row(919, 918, 124), creationTicks: "133900000001000002" }],
    new Set([processKey(older)]),
  ).map(node => node.row.pid), [918]);
  assert.deepEqual(flattenProcessTree(
    [newer, { ...row(919, 918, 124), creationTicks: "133900000001000002" }],
    new Set([processKey(older)]),
  ).map(node => node.row.pid), [918, 919],
  "Recycled parents must not inherit collapsed-state by PID and second");
});

test("snapshot merger forbids PID-reuse aliasing and prunes terminated identity", () => {
  const prior = snap(1, [row(42, null, 10)]);
  const newLife = reconcileSnapshot(prior, snap(2, [row(42, null, 20)]));
  assert.notStrictEqual(newLife.rows[0], prior.rows[0]);
  assert.equal(indexSnapshot(newLife.rows).has("42:10"), false);
  assert.equal(indexSnapshot(newLife.rows).has("42:20"), true);
});
test("identical snapshots share entire row array", () => {
  const prior = snap(1, [row(42), row(99)]);
  const next = reconcileSnapshot(prior, snap(2, [row(42), row(99)]));
  assert.strictEqual(prior.rows, next.rows);
});
test("tree collapse hides descendants while preserving unrelated process", () => {
  const rows = [row(1), row(2, 1), row(3, 2), row(4)];
  assert.deepEqual(flattenProcessTree(rows, new Set(["1:10"])).map(n => n.row.pid), [1, 4]);
  assert.deepEqual(flattenProcessTree(rows, new Set()).map(n => [n.row.pid,n.depth]), [[1,0],[2,1],[3,2],[4,0]]);
});
test("process ancestry handles invalid, self and recycled-parent links", () => {
  const rows = [row(10, 11), row(11, 10), row(12, 12), row(20, 10, 9)];
  const nodes = flattenProcessTree(rows, new Set());
  assert.deepEqual(new Set(nodes.map(n => n.row.pid)), new Set([10,11,12,20]));
  assert.equal(nodes.length, rows.length);
});
test("ancestor closure keeps parent even when only grandchild matches", () => {
  const rows = [row(1), row(2,1), row(3,2), row(4)];
  assert.deepEqual(includeAncestors(rows, [rows[2]]).map(x => x.pid), [1,2,3]);
});
test("large tree and indexed snapshots avoid recursive traversal", () => {
  const N = 20000;
  const chain = Array.from({length:N}, (_, i) => row(i+10, i ? i+9 : null));
  const start = performance.now();
  assert.equal(flattenProcessTree(chain, new Set()).length, N);
  assert.equal(includeAncestors(chain, [chain[N-1]]).length, N);
  const next = reconcileSnapshot(snap(1,chain), snap(2,chain.map(item => ({...item}))));
  assert.strictEqual(next.rows, chain);
  const took = performance.now() - start;
  assert(took < 2500, "Pathological 20k process chain took " + took.toFixed(1) + "ms");
  console.log("20k chain tree + ancestors + snapshot sharing: " + took.toFixed(2) + " ms");
});
