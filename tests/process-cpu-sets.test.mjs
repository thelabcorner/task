import assert from "node:assert/strict";
import {test} from "node:test";
import {
  canonicalCpuSetIds,
  cpuSetSelectionEquals,
  describeCpuSetFlags,
  describeCpuSetSelection,
  groupCpuSets,
  isCpuSetSelectable,
  toggleCpuSetId,
  validateCpuSetSelection,
} from "../src/lib/process-cpu-sets.ts";

function set(id, group, logical, overrides = {}) {
  return {
    id, group, logicalProcessorIndex: logical, coreIndex: logical, lastLevelCacheIndex: logical,
    numaNodeIndex: 0, efficiencyClass: 0, parked: false, allocated: false,
    allocatedToTargetProcess: false, realTime: false, ...overrides,
  };
}

test("CPU Set IDs stay exact u32 values with no bitmask loss", () => {
  assert.deepEqual(canonicalCpuSetIds([0xFFFF_FFFF, 256, 4_000_000_000]), [256, 4_000_000_000, 0xFFFF_FFFF]);
  assert.throws(() => canonicalCpuSetIds([2 ** 32]), /unsigned 32-bit/);
  assert.throws(() => canonicalCpuSetIds([1.5]), /unsigned 32-bit/);
  assert.throws(() => canonicalCpuSetIds([-1]), /unsigned 32-bit/);
  assert.throws(() => canonicalCpuSetIds([Number.MAX_SAFE_INTEGER]), /unsigned 32-bit/);
});

test("duplicate lists are rejected instead of silently normalized", () => {
  assert.throws(() => canonicalCpuSetIds([257, 257]), /Duplicate/);
});

test("selection comparison is order-insensitive and identity-exact", () => {
  assert.ok(cpuSetSelectionEquals([258, 256], [256, 258]));
  assert.ok(!cpuSetSelectionEquals([256], [256, 257]));
  assert.ok(!cpuSetSelectionEquals([], [256]));
  assert.ok(cpuSetSelectionEquals([], []));
});

test("toggle supports adding, removing, and clearing to Windows-managed state", () => {
  assert.deepEqual(toggleCpuSetId([], 256), [256]);
  assert.deepEqual(toggleCpuSetId([256], 257), [256, 257]);
  assert.deepEqual(toggleCpuSetId([256, 257], 256), [257]);
  assert.deepEqual(toggleCpuSetId([256], 256), []);
  assert.throws(() => toggleCpuSetId([], 2 ** 32), /unsigned 32-bit/);
});

test("topology groups are ordered by group and logical processor", () => {
  const groups = groupCpuSets([
    set(300, 1, 1), set(258, 0, 2), set(257, 0, 1), set(299, 1, 0),
  ]);
  assert.deepEqual(groups.map(group => group.group), [0, 1]);
  assert.deepEqual(groups[0].sets.map(item => item.id), [257, 258]);
  assert.deepEqual(groups[1].sets.map(item => item.id), [299, 300]);
});

test("selection validation refuses unknown, parked, and foreign-reserved sets", () => {
  const topology = [
    set(256, 0, 0), set(257, 0, 1, {parked: true}), set(258, 0, 2, {allocated: true}),
    set(259, 0, 3, {allocated: true, allocatedToTargetProcess: true}),
  ];
  assert.equal(validateCpuSetSelection([], topology), null);
  assert.equal(validateCpuSetSelection([256, 259], topology), null);
  assert.match(validateCpuSetSelection([999], topology), /not present/);
  assert.match(validateCpuSetSelection([257], topology), /parked/);
  assert.match(validateCpuSetSelection([258], topology), /reserved for another process/);
  assert.match(validateCpuSetSelection([256, 256], topology), /Duplicate/);
  assert.equal(isCpuSetSelectable(set(256, 0, 0)), true);
  assert.equal(isCpuSetSelectable(set(257, 0, 1, {parked: true})), false);
  assert.equal(isCpuSetSelectable(set(258, 0, 2, {allocated: true})), false);
  assert.equal(isCpuSetSelectable(set(259, 0, 3, {allocated: true, allocatedToTargetProcess: true})), true);
});

test("empty default IDs are described as Windows-managed, not all CPUs", () => {
  assert.match(describeCpuSetSelection([]), /Windows-managed/);
  assert.doesNotMatch(describeCpuSetSelection([]), /all CPUs/i);
  assert.equal(describeCpuSetSelection([257, 256]), "Set 256, Set 257");
});

test("reservation flags are labeled as reservations, not selection", () => {
  assert.equal(describeCpuSetFlags(set(256, 0, 0)), "");
  assert.match(describeCpuSetFlags(set(257, 0, 1, {parked: true})), /parked/);
  assert.match(describeCpuSetFlags(set(258, 0, 2, {allocated: true})), /reserved for another process/);
  assert.match(describeCpuSetFlags(set(259, 0, 3, {allocated: true, allocatedToTargetProcess: true})),
    /reserved for this process/);
});
