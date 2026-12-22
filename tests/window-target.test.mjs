import test from "node:test";
import assert from "node:assert/strict";
import { resolveWindowTarget, resolveWindowTargetIndexed, indexWindowTargets, revealTargetAncestry } from "../src/lib/window-target.ts";
import { flattenProcessTree } from "../src/lib/process-tree.ts";
import { processKey } from "../src/lib/processes.ts";

const row = (pid, parentPid, startedAt, creationTicks) =>
  ({ pid, parentPid, startedAt, creationTicks, name: "process-" + pid });

test("live targeting reuses a PID index and rejects a stale creation token", () => {
  const first = row(432, null, 123, "133900000010000000");
  const second = row(432, null, 456, "133900000020000000");
  const index = indexWindowTargets([first]);
  const target = { pid: 432, creationTicks: first.creationTicks, title: "Example" };
  assert.equal(resolveWindowTargetIndexed(index, target), first);
  assert.equal(resolveWindowTargetIndexed(indexWindowTargets([second]), target), null);
  assert.equal(resolveWindowTargetIndexed(index, { ...target, pid: 0 }), null);
  assert.equal(resolveWindowTargetIndexed(index, { ...target, pid: 432.5 }), null);
});

test("indexed hover resolution is constant-time in process count", () => {
  const rows = Array.from({ length: 20_000 }, (_, i) => row(i + 10, null, i, String(i + 100)));
  const index = indexWindowTargets(rows);
  assert.equal(index.size, rows.length);
  for (let i = 0; i < 200_000; i++) {
    const pid = 10 + ((i * 7919) % rows.length);
    assert.equal(resolveWindowTargetIndexed(index, {
      pid, creationTicks: String(pid - 10 + 100), title: "",
    }), rows[pid - 10]);
  }
});

test("window target matches full FILETIME identity; recycled PID is never selected", () => {
  const rows = [row(80, null, 100, "133900000010000000")];
  assert.equal(resolveWindowTarget(rows, { pid: 80, creationTicks: "133900000010000000", title: "" }), rows[0]);
  assert.equal(resolveWindowTarget(rows, { pid: 80, creationTicks: "133900000000000000", title: "" }), null);
  assert.equal(resolveWindowTarget(rows, { pid: 81, creationTicks: null, title: "" }), null);
  assert.equal(resolveWindowTarget(rows, { pid: NaN, creationTicks: null, title: "" }), null);
  assert.equal(resolveWindowTarget(rows, { pid: 80, creationTicks: null, title: "" }), rows[0]);
  assert.equal(resolveWindowTarget([row(80, null, 100, undefined)],
    { pid: 80, creationTicks: "133900000010000000", title: "" }), null);
});

test("target reveal expands only the selected process ancestors", () => {
  const rows = [
    row(10, null, 1, "100"), row(11, 10, 2, "200"), row(12, 11, 3, "300"),
    row(30, null, 4, "400"), row(31, 30, 5, "500"),
  ];
  const collapsed = new Set([processKey(rows[0]), processKey(rows[1]), processKey(rows[3])]);
  const result = revealTargetAncestry(rows, processKey(rows[2]), collapsed);
  assert.deepEqual([...result], [processKey(rows[3])]);
  assert.equal(collapsed.size, 3, "existing state must not be mutated");
  assert(flattenProcessTree(rows, result).some(item => item.row.pid === 12));
});

test("unknown target and no collapsed ancestors retain original Set for fast bailout", () => {
  const rows = [row(1, null, 1, "100")];
  const collapsed = new Set(["unknown"]);
  assert.equal(revealTargetAncestry(rows, "absent", collapsed), collapsed);
  assert.equal(revealTargetAncestry(rows, processKey(rows[0]), collapsed), collapsed);
  const empty = new Set();
  assert.equal(revealTargetAncestry(rows, processKey(rows[0]), empty), empty);
});