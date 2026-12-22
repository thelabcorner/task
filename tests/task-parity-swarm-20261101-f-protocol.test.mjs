/**
 * F — independent cross-language protocol tests for the 900 ms process sampler.
 *
 * These tests exist because the two halves of Task's sparse-delta IPC are
 * maintained separately and their ordinary suites cannot see each other:
 *   - Rust producer: src-tauri/src/process_delta.rs (bit numbers, schema v3)
 *   - TS consumer:  src/lib/process-delta.ts      (ordered field list, masks)
 * A reordered or renamed metric keeps both suites green and silently
 * mislabels a real measurement in the UI. This file drives the *real* decoder
 * with a packet constructed from the *Rust source's own declaration*, and it
 * mutation-tests the verifier so "PASS" cannot mean "checked nothing".
 *
 * No native sampler, Task.exe or Taskmgr.exe is touched: this is a pure
 * in-process protocol test plus source parsing.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";

import { applyProcessEnvelope, ProcessDeltaDesync } from "../src/lib/process-delta.ts";
import {
  IDENTITY_FIELDS,
  RUST_SOURCES,
  TS_DELTA_SOURCE,
  compareContracts,
  parseRustProcessRow,
  parseRustSparseFields,
  snakeToCamel,
  verifyContract,
} from "../scripts/task-parity-swarm-20261101-f-contract.mjs";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const readSource = (relative) => readFileSync(join(ROOT, relative), "utf8");
const liveSources = () => ({
  delta: readSource(RUST_SOURCES.delta),
  monitor: readSource(RUST_SOURCES.monitor),
  ts: readSource(TS_DELTA_SOURCE),
});

/** Bit order as *the producer source* declares it, never hardcoded here. */
const rustBitOrder = () => {
  const contract = verifyContract(ROOT);
  assert.equal(contract.ok, true, `live contract must be green: ${contract.failures.join("; ")}`);
  return contract.contract.bitOrder;
};

const row = (pid, ticks, overrides = {}) => ({
  pid,
  parentPid: null,
  startedAt: 1_700_000_000,
  creationTicks: ticks,
  name: "editor.exe",
  executable: "C:\\editor.exe",
  cpu: 1,
  cpuReady: true,
  cycleCpu: 1.5,
  cpuTimeMs: 1_000,
  memory: 4_000,
  workingSet: 4_100,
  virtualMemory: 10_000,
  readBytesPerSec: 700,
  writtenBytesPerSec: 300,
  readBytesTotal: 70_000,
  writtenBytesTotal: 30_000,
  threadCount: 4,
  handleCount: 70,
  basePriority: 8,
  sessionId: 1,
  pageFaults: 5,
  peakWorkingSet: 6_000,
  peakVirtualMemory: 15_000,
  ...overrides,
});

const snapshot = (sequence, rows) => ({
  sequence,
  capturedAt: sequence * 900,
  capturedMonoMs: sequence * 900,
  totalMemory: 100_000,
  usedMemory: 60_000,
  processCount: rows.length,
  durationMs: 2,
  logicalCpus: 16,
  cpu: 35,
  readBytesPerSec: 5_000,
  writtenBytesPerSec: 500,
  rows,
});

/** Exactly the producer's `changed!` walk, driven by the parsed bit order. */
const metricsFrom = (bitOrder, prior, next) => {
  let mask = 0;
  const values = [];
  for (const { bit, ts } of bitOrder) {
    if (prior[ts] !== next[ts]) {
      mask |= 1 << bit;
      values.push(next[ts]);
    }
  }
  return [next.pid, mask, ...values];
};

const deltaEnvelope = (before, after, extra) => ({
  kind: "delta",
  data: {
    schemaVersion: 3,
    baseSequence: before.sequence,
    snapshot: { ...after, rows: [] },
    updated: [],
    added: [],
    removed: [],
    ...extra,
  },
});

test("live producer and live decoder agree on order, optionality and schema", () => {
  const result = verifyContract(ROOT);
  assert.deepEqual(result.failures, []);
  assert.equal(result.ok, true);
  assert.equal(result.contract.rustSparseFieldCount, 18);
  assert.equal(result.contract.tsFieldCount, 18);
  assert.equal(result.contract.rustSchemaVersion, 3);
  assert.deepEqual(result.contract.tsAcceptedVersions, [2, 3]);
  assert.equal(result.contract.tsLegacySparseFieldCount, 17);

  // The optional set must be exactly the nullable bits, and identity columns
  // must never appear in the metric order.
  const optionalBits = result.contract.bitOrder
    .filter(
      ({ rust }) =>
        result.contract.rustOptionalFields.includes(rust) && !IDENTITY_FIELDS.includes(rust),
    )
    .map(({ bit }) => bit);
  assert.deepEqual(optionalBits, [2, 4, 10, 11, 12, 13, 14, 15, 16, 17]);
  for (const { rust } of result.contract.bitOrder) {
    assert.equal(IDENTITY_FIELDS.includes(rust), false, `${rust} must not be a sparse metric`);
  }
});

test("verifier detects real drift: order, name, width, optionality, bits, schema", () => {
  const sources = liveSources();
  const cases = [
    {
      label: "reordered Rust metric",
      expected: /field-order: bit 2 rust=memory \(memory\) ts=cycleCpu/,
      apply: (input) => input.delta.replace("changed!(2, cycle_cpu)", "changed!(2, memory)"),
      field: "delta",
    },
    {
      label: "renamed TS decoder field",
      expected: /field-order: bit 17 rust=cpu_time_ms \(cpuTimeMs\) ts=cpuTimeMS/,
      apply: (input) => input.ts.replace('"cpuTimeMs",', '"cpuTimeMS",'),
      field: "ts",
    },
    {
      label: "removed Rust metric",
      expected: /field-count: rust declares 17 sparse metrics, ts decodes 18/,
      apply: (input) => input.delta.replace("        changed!(17, cpu_time_ms);\n", ""),
      field: "delta",
    },
    {
      label: "non-Option Rust metric that the decoder treats as nullable",
      expected: /optionality: bit 2 cycle_cpu rust=measured ts=nullable/,
      apply: (input) => input.monitor.replace("pub cycle_cpu: Option<f32>,", "pub cycle_cpu: f32,"),
      field: "monitor",
    },
    {
      label: "duplicated bit number",
      expected: /bit sequence broken at declaration 3/,
      apply: (input) => input.delta.replace("changed!(3, memory)", "changed!(4, memory)"),
      field: "delta",
    },
    {
      label: "metric that is not a ProcessRow field",
      expected: /sparse field page_faultz is not a ProcessRow field/,
      apply: (input) => input.delta.replace("changed!(14, page_faults)", "changed!(14, page_faultz)"),
      field: "delta",
    },
    {
      label: "producer schema bumped without a decoder change",
      expected: /schema: producer emits v4/,
      apply: (input) => input.delta.replace("schema_version: 3,", "schema_version: 4,"),
      field: "delta",
    },
    {
      label: "decoder stopped accepting the emitted schema",
      expected: /schema: producer emits v3, decoder accepts \[2\]/,
      apply: (input) => input.ts.replace("version !== 2 && version !== 3", "version !== 2 && version !== 2"),
      field: "ts",
    },
  ];

  for (const testCase of cases) {
    const mutated = { ...sources };
    const before = mutated[testCase.field];
    const after = testCase.apply(mutated);
    assert.notEqual(after, before, `${testCase.label}: mutation did not apply (source drifted?)`);
    mutated[testCase.field] = after;

    const result = compareContracts(mutated);
    assert.equal(result.ok, false, `${testCase.label}: drift must be detected, not accepted`);
    assert.ok(
      result.failures.some((failure) => testCase.expected.test(failure)),
      `${testCase.label}: expected ${testCase.expected} in:\n${result.failures.join("\n")}`,
    );
  }
});

test("real decoder applies a packet built from the producer's declared bit order", () => {
  const bitOrder = rustBitOrder();
  const before = snapshot(1, [
    row(40, "133712345678900001", { cpuReady: false, cpu: 0 }),
    row(41, "133712345678900002", { cpuReady: false, cpu: 0 }),
  ]);
  const nextRow = row(40, "133712345678900001", {
    cpu: 7.25,
    cpuReady: true,
    cycleCpu: null,
    memory: 5_000,
    workingSet: null,
    virtualMemory: 11_000,
    readBytesPerSec: 800,
    writtenBytesPerSec: 350,
    readBytesTotal: 71_000,
    writtenBytesTotal: 31_000,
    threadCount: null,
    handleCount: 71,
    basePriority: null,
    sessionId: 2,
    pageFaults: null,
    peakWorkingSet: 6_500,
    peakVirtualMemory: null,
    cpuTimeMs: 7_200_500,
  });
  const next = snapshot(2, [nextRow, before.rows[1]]);
  const patch = metricsFrom(bitOrder, before.rows[0], nextRow);

  // The packet really exercises every bit, including v3 bit 17.
  assert.equal(patch[1], (1 << 18) - 1, "all 18 metrics must change in this fixture");
  assert.equal(patch.length, 20);
  assert.equal(patch[19], 7_200_500, "cumulative CPU ms must travel in bit 17, last on the wire");

  const applied = applyProcessEnvelope(before, deltaEnvelope(before, next, { updated: [patch] }));
  assert.deepEqual(applied, next);
  assert.strictEqual(applied.rows[1], before.rows[1], "untouched row keeps structural identity");
  assert.equal(applied.rows[0].creationTicks, before.rows[0].creationTicks);
});

test("decoder still accepts the pre-v3 17-slot packet and refuses v3 data inside it", () => {
  const bitOrder = rustBitOrder();
  const legacyBits = bitOrder.filter(({ bit }) => bit < 17);
  const before = snapshot(1, [row(50, "133712345678900003")]);
  const nextRow = row(50, "133712345678900003", { cpu: 9.5, threadCount: null });
  const next = snapshot(2, [nextRow]);
  const wire = [nextRow.pid, ...legacyBits.map(({ ts }) => nextRow[ts])];

  const applied = applyProcessEnvelope(
    before,
    deltaEnvelope(before, next, { schemaVersion: undefined, updated: [wire] }),
  );
  assert.deepEqual(applied, next);

  const withV3 = deltaEnvelope(before, next, {
    schemaVersion: 2,
    updated: [[nextRow.pid, 1 << 17, 5_000]],
  });
  assert.throws(() => applyProcessEnvelope(before, withV3), ProcessDeltaDesync);
});

test("decoder rejects packets the producer cannot emit", () => {
  const bitOrder = rustBitOrder();
  const before = snapshot(1, [row(60, "133712345678900004"), row(61, "133712345678900005")]);
  const unchanged = snapshot(2, before.rows);
  const reject = (extra) =>
    assert.throws(
      () => applyProcessEnvelope(before, deltaEnvelope(before, unchanged, extra)),
      ProcessDeltaDesync,
      JSON.stringify(extra),
    );

  // bit 1 (cpuReady) is a boolean on the wire; a number is a decode bug.
  reject({ updated: [[60, 1 << 1, 1]] });
  // A null inside a measured metric would fabricate "unknown" for a real value.
  reject({ updated: [[60, 1, null]] });
  // Unknown bit beyond the declared width.
  reject({ updated: [[60, 1 << 18, 1]] });
  // Truncated value list for the declared mask.
  reject({ updated: [[60, (1 << 0) | (1 << 3)]] });
  // Trailing value that no mask bit claims.
  reject({ updated: [[60, 1 << 0, 5, 6]] });
  // Mask claims nothing: producer never emits an empty update row.
  reject({ updated: [[60, 0]] });
  // Unknown schema version must not be guessed at.
  reject({ schemaVersion: 4, updated: [[60, 1, 5]] });
  // A delta must be based on the exact published generation.
  reject({ baseSequence: before.sequence - 1, updated: [[60, 1, 5]] });
  // Header rows are never duplicated inside a delta.
  reject({ updated: [[60, 1, 5]], added: [row(60, "133712345678900004")] });
  // Removed PID must exist in the baseline.
  reject({ removed: [999] });

  // Sanity: a legal packet for the same fixture still applies.
  const legal = applyProcessEnvelope(
    before,
    deltaEnvelope(before, unchanged, { updated: [[60, 1, 3.5]] }),
  );
  assert.equal(legal.rows[0].cpu, 3.5);
  assert.equal(legal.rows[1], before.rows[1]);
  assert.ok(bitOrder.length === 18);
});

test("identity fields cannot be smuggled into a sparse patch", () => {
  const rowFields = parseRustProcessRow(readSource(RUST_SOURCES.monitor));
  const sparse = parseRustSparseFields(readSource(RUST_SOURCES.delta));
  for (const field of IDENTITY_FIELDS) {
    assert.equal(
      sparse.some((entry) => entry.field === field),
      false,
      `${field} must be transported as remove+add, not patched`,
    );
  }
  // Every identity field still exists in the native row, so the guard is real.
  assert.ok(rowFields, "ProcessRow must be parseable");
  for (const field of ["pid", "name", "creation_ticks"]) {
    assert.ok(rowFields.has(field), `${field} must remain a ProcessRow field`);
  }
  // And the camelCase mapping used by the decoder is exact for all 18 metrics.
  assert.deepEqual(
    sparse.map((entry) => snakeToCamel(entry.field)),
    verifyContract(ROOT).contract.bitOrder.map((entry) => entry.ts),
  );
});
