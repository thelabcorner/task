import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { compileProcessQuery } from "../src/lib/process-query.ts";
import { ProcessViewIndex } from "../src/lib/process-view.ts";
import { flattenProcessTree, includeAncestors, outlineGuideSegments } from "../src/lib/process-tree.ts";

const row = (pid, name, cpu, parentPid = null, startedAt = 1_700_000_000) => ({
  pid, name, cpu, parentPid, startedAt,
  executable: "C:\\Dev\\" + name, memory: pid * 1024 ** 3,
  virtualMemory: pid * 1024 ** 3 * 2,
  readBytesPerSec: pid * 1_000_000,
  writtenBytesPerSec: pid * 10_000,
});
const options = (now = 0, extras = {}) => ({
  query: "", sortKey: "cpu", descending: true,
  reorder: "stable", intervalMs: 5000, now, hold: false, ...extras,
});
test("query language: comparisons and units, including whitespace", () => {
  const items = [row(1, "alpha.exe", 5), row(2, "beta.exe", 15), row(3, "gamma.exe", 35)];
  const match = text => {
    const { predicate, error } = compileProcessQuery(text);
    assert.equal(error, null, text);
    return items.filter(predicate).map(item => item.pid);
  };
  assert.deepEqual(match("cpu > 10% memory >= 2GiB"), [2, 3]);
  assert.deepEqual(match("mem>2GiB"), [3]);
  assert.deepEqual(match("cpu<10 OR name:gamma"), [1, 3]);
  assert.deepEqual(match("-cpu>=15%"), [1]);
  assert.deepEqual(match("read>=2MB"), [2, 3]);
  assert.deepEqual(match('name:"beta.exe"'), [2]);
  assert.deepEqual(match("pid:3"), [3]);
  assert.deepEqual(match("path:DEV"), [1, 2, 3]);
});
test("unknown filters fail closed and do not masquerade as plain text", () => {
  for (const term of ["port:3000", "cpu>NaN", "memory>2XB", "cpu>5GB", "name:alpha OR", "name:alpha OR OR name:beta"]) {
    const result = compileProcessQuery(term);
    assert(result.error, "missing filter error: " + term);
    assert.equal(result.predicate(row(1, "port:3000", 5)), false);
  }
});
test("stable identity order does not jump as metrics change, but values do", () => {
  const index = new ProcessViewIndex();
  const initial = [row(1, "a", 50), row(2, "b", 20), row(3, "c", 5)];
  const first = index.update(initial, options(0));
  assert.deepEqual(first.rows.map(item => item.pid), [1, 2, 3]);
  const changed = [row(1, "a", 1), row(2, "b", 99), row(3, "c", 90)];
  const second = index.update(changed, options(10_000));
  assert.deepEqual(second.rows.map(item => item.pid), [1, 2, 3]);
  assert.deepEqual(second.rows.map(item => item.cpu), [1, 99, 90]);
  assert.equal(second.reorders, 1);
  assert.equal(second.held, true);
});
test("new roster array with identical visible rows preserves view identity",()=>{
  const index=new ProcessViewIndex();const rows=[row(1,"alpha",20),row(2,"beta",10)];
  const a=index.update(rows,options(0,{query:"alpha"}));
  const b=index.update([rows[0],{...rows[1],cpu:90}],options(1000,{query:"alpha"}));
  assert.equal(a.rows,b.rows);assert.equal(b.reorders,1);
});
test("process disappearance and PID reuse do not resurrect old order", () => {
  const index = new ProcessViewIndex();
  index.update([row(1, "a", 50), row(2, "b", 5)], options());
  const next = index.update([row(2, "b", 100), row(1, "new", 20, null, 1_700_010_000)], options(20));
  assert.deepEqual(next.rows.map(item => item.name), ["b", "new"]);
});
test("stable order treats same-second native FILETIME recycle as a new process", () => {
  const index = new ProcessViewIndex();
  const first = { ...row(1, "old.exe", 100), creationTicks: "133900000001000000" };
  const other = { ...row(2, "other.exe", 10), creationTicks: "133900000002000000" };
  const nextLife = { ...first, name: "new.exe", cpu: 3, creationTicks: "133900000001000001" };
  index.update([first, other], options(1));
  const next = index.update([nextLife, other], options(2));
  assert.deepEqual(next.rows.map(row => row.pid), [2, 1]);
  assert.deepEqual(next.rows.map(row => row.name), ["other.exe", "new.exe"]);
});
test("interval mode reorders only after deadline and never while user interacts", () => {
  const index = new ProcessViewIndex();
  index.update([row(1, "a", 60), row(2, "b", 10)], options(0, { reorder: "interval" }));
  const changed = [row(1, "a", 1), row(2, "b", 99)];
  assert.deepEqual(index.update(changed, options(10_000, { reorder: "interval", hold: true })).rows.map(r => r.pid), [1, 2]);
  assert.deepEqual(index.update(changed, options(10_001, { reorder: "interval" })).rows.map(r => r.pid), [2, 1]);
});
test("explicit epoch reorder overrides frozen rows", () => {
  const index = new ProcessViewIndex();
  index.update([row(1, "a", 60), row(2, "b", 10)], options());
  const shifted = [row(1, "a", 2), row(2, "b", 90)];
  assert.deepEqual(index.update(shifted, options(15_000, { epoch: 1, hold: true })).rows.map(r => r.pid), [2, 1]);
});
test("collapsed tree suppresses all descendants rather than re-rooting them", () => {
  const roots = [row(1, "root", 1), row(2, "child", 2, 1), row(3, "grandchild", 3, 2), row(4, "other", 4)];
  assert.deepEqual(flattenProcessTree(roots, new Set(["1:1700000000"])).map(item => item.row.pid), [1, 4]);
  assert.deepEqual(flattenProcessTree(roots, new Set()).map(item => [item.row.pid, item.depth]), [[1, 0], [2, 1], [3, 2], [4, 0]]);
});
test("tree connector rails represent ancestor siblings, not root branches", () => {
  const items = [row(1, "parent", 1), row(2, "first", 1, 1), row(3, "last", 1, 1),
    row(4, "grandchild", 1, 2), row(5, "another-root", 1)];
  const outline = flattenProcessTree(items, new Set());
  const first = outline.find(item => item.row.pid === 2);
  const grandchild = outline.find(item => item.row.pid === 4);
  const last = outline.find(item => item.row.pid === 3);
  assert.deepEqual(outlineGuideSegments(first.guides), []);
  assert.deepEqual(outlineGuideSegments(grandchild.guides), [true]);
  assert.equal(last.lastSibling, true);
  assert.equal(outline.find(item => item.row.pid === 1).childCount, 2);
});
test("tree tolerates cycles, invalid parents, and older process mapped to newer PID", () => {
  const rows = [
    row(1, "a", 1, 2), row(2, "b", 1, 1),
    row(3, "old-child", 1, 4, 1_700_000_000),
    row(4, "new-parent", 1, null, 1_800_000_000),
  ];
  assert.deepEqual(new Set(flattenProcessTree(rows, new Set()).map(x => x.row.pid)), new Set([1, 2, 3, 4]));
  assert.deepEqual(includeAncestors(rows, [rows[2]]).map(x => x.pid), [3]);
});
test("linear reconcile of 20,000 rows preserves sorting work while held", () => {
  const index = new ProcessViewIndex();
  const initial = Array.from({ length: 20_000 }, (_, i) => row(i + 100, "proc-" + i, i % 100));
  index.update(initial, options());
  const changed = initial.map(item => ({ ...item, cpu: 100 - item.cpu }));
  const begin = performance.now();
  const result = index.update(changed, options(1000));
  const elapsed = performance.now() - begin;
  assert.equal(result.rows.length, 20_000);
  assert.equal(result.reorders, 1);
  assert(elapsed < 2000, "unreasonable process reconciliation cost: " + elapsed);
  console.log("20,000-row stable reconciliation: " + elapsed.toFixed(2) + " ms");
});
