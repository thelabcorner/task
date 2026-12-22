import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appendVitals, basePriorityLabel, nonNormalPriority, priorityClassLabel,
  resolveRelations, sumSelection, vitalsReady,
} from "../src/lib/process-vitals.ts";

const row = (extra = {}) => ({
  pid: 100, parentPid: 4, startedAt: 1000, name: "a.exe", executable: null,
  cpu: 1.5, cpuReady: true, memory: 1000, virtualMemory: 0,
  readBytesPerSec: 10, writtenBytesPerSec: 5, ...extra,
});

test("appendVitals builds an immutable series, one sample per capture", () => {
  const first = appendVitals(null, "100:1", row(), 10);
  assert.deepEqual(first, { key: "100:1", at: [10], cpu: [1.5], memory: [1000], io: [15] });
  const second = appendVitals(first, "100:1", row({ cpu: 2 }), 20);
  assert.notEqual(second, first);
  assert.deepEqual(first.at, [10], "previous series is never mutated");
  assert.deepEqual(second.cpu, [1.5, 2]);
  assert.deepEqual(second.at, [10, 20]);
});

test("same or older capturedAt returns the very same series", () => {
  const series = appendVitals(null, "k", row(), 50);
  assert.equal(appendVitals(series, "k", row({ cpu: 9 }), 50), series);
  assert.equal(appendVitals(series, "k", row({ cpu: 9 }), 49), series);
});

test("a different key starts a fresh series", () => {
  const series = appendVitals(appendVitals(null, "a", row(), 1), "a", row(), 2);
  const next = appendVitals(series, "b", row({ cpu: 7 }), 3);
  assert.equal(next.key, "b");
  assert.deepEqual(next.at, [3]);
  assert.deepEqual(next.cpu, [7]);
  // Even an older timestamp under a new key is a legitimate first sample.
  assert.deepEqual(appendVitals(series, "c", row(), 0).at, [0]);
});

test("unmeasured values are NaN, never zero", () => {
  const unready = appendVitals(null, "k", row({ cpuReady: false, cpu: 0 }), 1);
  assert.ok(Number.isNaN(unready.cpu[0]));
  const noIo = appendVitals(null, "k", row({ readBytesPerSec: Number.NaN }), 1);
  assert.ok(Number.isNaN(noIo.io[0]));
  const partial = appendVitals(null, "k", row({ writtenBytesPerSec: undefined }), 1);
  assert.ok(Number.isNaN(partial.io[0]));
  const noMemory = appendVitals(null, "k", row({ memory: Number.POSITIVE_INFINITY }), 1);
  assert.ok(Number.isNaN(noMemory.memory[0]));
  // A real zero stays a real zero.
  const zero = appendVitals(null, "k", row({ cpu: 0, readBytesPerSec: 0, writtenBytesPerSec: 0 }), 1);
  assert.equal(zero.cpu[0], 0);
  assert.equal(zero.io[0], 0);
});

test("capacity caps every channel and drops the oldest samples", () => {
  let series = null;
  for (let i = 1; i <= 10; i++) series = appendVitals(series, "k", row({ cpu: i }), i, 4);
  assert.deepEqual(series.at, [7, 8, 9, 10]);
  assert.deepEqual(series.cpu, [7, 8, 9, 10]);
  assert.equal(series.memory.length, 4);
  assert.equal(series.io.length, 4);
  let defaulted = null;
  for (let i = 1; i <= 200; i++) defaulted = appendVitals(defaulted, "k", row(), i);
  assert.equal(defaulted.at.length, 90);
  assert.equal(defaulted.at[0], 111);
});

test("trend needs two real samples for the matching key", () => {
  const one = appendVitals(null, "k", row(), 1);
  assert.equal(vitalsReady(one, "k"), false);
  const two = appendVitals(one, "k", row(), 2);
  assert.equal(vitalsReady(two, "k"), true);
  assert.equal(vitalsReady(two, "other"), false);
  assert.equal(vitalsReady(null, "k"), false);
});

test("parent must have started at or before the child; otherwise it is a reused PID", () => {
  const child = row({ pid: 200, parentPid: 50, startedAt: 2000 });
  const parent = row({ pid: 50, parentPid: 4, startedAt: 1500, name: "pwsh.exe" });
  assert.equal(resolveRelations(child, [child, parent]).parent, parent);
  const sameSecond = row({ pid: 50, startedAt: 2000 });
  assert.equal(resolveRelations(child, [child, sameSecond]).parent, sameSecond);
  const reused = row({ pid: 50, startedAt: 2500 });
  const relations = resolveRelations(child, [child, reused]);
  assert.equal(relations.parent, null);
  assert.equal(relations.parentUnavailable, false, "parent PID is known but exited");
  assert.equal(resolveRelations(row({ parentPid: null }), []).parentUnavailable, true);
});

test("children start at or after their parent and exclude the row itself", () => {
  const self = row({ pid: 10, parentPid: 4, startedAt: 1000 });
  const kid = row({ pid: 11, parentPid: 10, startedAt: 1001 });
  const sameSecond = row({ pid: 12, parentPid: 10, startedAt: 1000 });
  const orphanOfEarlierHolder = row({ pid: 13, parentPid: 10, startedAt: 900 });
  const selfParent = row({ pid: 10, parentPid: 10, startedAt: 1000 });
  const { children } = resolveRelations(self, [self, kid, sameSecond, orphanOfEarlierHolder, selfParent]);
  assert.deepEqual(children.map(child => child.pid), [11, 12]);
});

test("priority labels cover Windows classes and honest unavailable", () => {
  assert.equal(priorityClassLabel(0x20), "Normal");
  assert.equal(priorityClassLabel(0x4000), "Below normal");
  assert.equal(priorityClassLabel(0x8000), "Above normal");
  assert.equal(priorityClassLabel(0x80), "High");
  assert.equal(priorityClassLabel(0x100), "Realtime");
  assert.equal(priorityClassLabel(0x40), "Idle");
  assert.equal(priorityClassLabel(null), "Unavailable");
  assert.equal(priorityClassLabel(0x123), "0x123");
  assert.equal(basePriorityLabel(8), "Normal");
  assert.equal(basePriorityLabel(10), "Above normal");
  assert.equal(basePriorityLabel(13), "High");
  assert.equal(basePriorityLabel(24), "Realtime");
  assert.equal(basePriorityLabel(null), null);
  assert.equal(nonNormalPriority(8), null);
  assert.equal(nonNormalPriority(6), "Below normal");
});

test("selection totals skip unmeasured values instead of treating them as zero", () => {
  const rows = [
    row({ cpu: 1, memory: 100, readBytesPerSec: 1, writtenBytesPerSec: 2 }),
    row({ cpu: 5, cpuReady: false, memory: 50, readBytesPerSec: Number.NaN }),
  ];
  const totals = sumSelection(rows);
  assert.equal(totals.cpu, 1);
  assert.equal(totals.cpuUnmeasured, 1);
  assert.equal(totals.memory, 150);
  assert.equal(totals.io, 3);
  const none = sumSelection([row({ memory: Number.NaN, readBytesPerSec: Number.NaN })]);
  assert.equal(none.memory, null);
  assert.equal(none.io, null);
});
