import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  CPU_CYCLE_DETAIL,
  CPU_TIME_PROCESS_DETAIL,
  CPU_TIME_SYSTEM_DETAIL,
  CPU_UTILITY_DETAIL,
} from "../src/lib/cpu-metric-semantics.ts";
import { CPU_HISTORY_SOURCES } from "../src/lib/a-cpu-history.ts";
import { PROCESS_COLUMN_DEFINITIONS } from "../src/lib/process-columns.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => readFileSync(join(ROOT, relative), "utf8");
const processTable = read("src/components/process-table.tsx");
const performanceWorkspace = read("src/components/performance-workspace.tsx");
const cpuDiagnostics = read("src/components/cpu-diagnostics.tsx");

test("CPU time, Cycle, and PDH Utility copy preserve their exact distinctions", () => {
  assert.match(CPU_TIME_SYSTEM_DETAIL, /not\s+frequency-adjusted Processor Utility/i);
  assert.match(CPU_TIME_SYSTEM_DETAIL, /elapsed time and all\s+logical processors/i);

  // The inspected Windows 11 23H2 binary (10.0.22621.6133) clamped its
  // per-process time path to 99.0 and published 0.0 without an advanced
  // baseline. Task deliberately differs on both points.
  assert.match(CPU_TIME_PROCESS_DETAIL, /clamps to 99\.0%/);
  assert.match(CPU_TIME_PROCESS_DETAIL, /Task does not clamp/);
  assert.match(CPU_TIME_PROCESS_DETAIL, /shows — until a\s+valid baseline exists/);
  assert.match(CPU_TIME_PROCESS_DETAIL, /never with a grouped Processes row/i);

  assert.match(CPU_CYCLE_DETAIL, /`Cycle` basis/);
  assert.match(CPU_CYCLE_DETAIL, /10\.0\.22621\.6133/);
  assert.match(CPU_CYCLE_DETAIL, /not CPU Utility/i);
  assert.match(CPU_CYCLE_DETAIL, /no per-PID CPU Utility column/i);
  assert.match(CPU_CYCLE_DETAIL, /separate machine-wide counter/i);
  assert.match(CPU_CYCLE_DETAIL, /unclamped/i);
  assert.match(CPU_CYCLE_DETAIL, /where that\s+binary writes 0\.0%/);

  assert.match(CPU_UTILITY_DETAIL, /machine-wide Windows PDH % Processor Utility/);
  assert.match(CPU_UTILITY_DETAIL, /does not invent a\s+per-logical-CPU or per-process Utility value/);
  assert.match(CPU_UTILITY_DETAIL, /not a per-PID CPU Utility column/i);
  assert.match(CPU_UTILITY_DETAIL, /comparison must be build-specific/i);
  assert.match(CPU_UTILITY_DETAIL, /never shown as\s+0 percent/i);
});

test("history sources use the canonical semantics without relabeling", () => {
  assert.equal(CPU_HISTORY_SOURCES.time.detail, CPU_TIME_SYSTEM_DETAIL);
  assert.equal(CPU_HISTORY_SOURCES.utility.detail, CPU_UTILITY_DETAIL);
  assert.equal(CPU_HISTORY_SOURCES.time.source, "Windows NT kernel processor time");
  assert.equal(CPU_HISTORY_SOURCES.utility.source, "Windows PDH % Processor Utility");
  assert.notEqual(CPU_HISTORY_SOURCES.time.detail, CPU_HISTORY_SOURCES.utility.detail);
});

test("the Processes table exposes time and cycles, never a speculative per-PID Utility", () => {
  const keys = PROCESS_COLUMN_DEFINITIONS.map((column) => column.key);
  const labels = Object.fromEntries(PROCESS_COLUMN_DEFINITIONS.map((column) => [column.key, column.label]));
  assert.equal(labels.cpu, "CPU (time)");
  assert.equal(labels.cycleCpu, "CPU (cycles)");
  assert(!keys.includes("utility"), "there is no per-process Utility column to invent");
  assert(!keys.some((key) => /utility/i.test(key)));

  assert.match(processTable, /CPU_TIME_PROCESS_DETAIL/);
  assert.match(processTable, /CPU_CYCLE_DETAIL/);
  for (const removed of [
    /Same CPU-time metric as Task Manager Details/i,
    /legacy Processes view instead uses frequency-adjusted Processor Utility/i,
    /Exact legacy CPU Utility GUI parity/i,
    /Derived from Windows 11 23H2 Task Manager's process-monitor code/i,
    /GUI CPU Utility parity requires direct comparison/i,
  ]) {
    assert.doesNotMatch(processTable, removed, `stale overclaim remains: ${removed}`);
  }
  assert.match(processTable, /PID ancestry is not Windows Task Manager application grouping/i);
  assert.match(processTable, /data-layer root key is not reproduced here/i);
});

test("Utility availability uses finite checks, so NaN never poses as a measured sample", () => {
  assert.match(cpuDiagnostics, /Number\.isFinite\(snapshot\?\.\s*cpuUtilityPercent\)/);
  assert.match(performanceWorkspace, /Number\.isFinite\(snapshot\.cpuUtilityPercent\)/);
  assert.match(performanceWorkspace, /Number\.isFinite\(snapshot\?\.\s*cpuUtilityPercent\)/);
  for (const source of [cpuDiagnostics, performanceWorkspace]) {
    assert.doesNotMatch(source, /cpuUtilityPercent\s*!=\s*null/);
    assert.doesNotMatch(source, /cpuUtilityPercent\s*!==\s*undefined/);
  }
  assert.match(cpuDiagnostics, /Windows PDH · machine-wide/);
  assert.match(cpuDiagnostics, /not per-core Utility/i);
});
