/**
 * Memory taxonomy — measured ingredients, truthful gaps, and narrow wiring.
 *
 * PDH page-list/cache/pool facts are not Task Manager's Cached value.
 * `GetPerformanceInfo.SystemCache` remains a separately labelled source.
 * Missing readings must stay Unavailable, while a measured zero stays zero.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  MEMORY_LABELS,
  MEMORY_TAXONOMY_LIMITATION,
  formatMemoryValue,
  memoryInUsePercent,
  memoryTaxonomyRows,
  memoryTaxonomyState,
} from "../src/lib/memory-taxonomy.ts";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const read = (relative) => readFileSync(join(ROOT, relative), "utf8");

const BASE = 1_790_000_000_000;

function snapshot(overrides = {}) {
  return {
    sequence: 1,
    capturedAt: BASE,
    capturedMonoMs: 1_000,
    durationMs: 2,
    status: "ready",
    source: "Windows PDH Memory counters + GlobalMemoryStatusEx",
    message: null,
    pdhAvailable: true,
    totalUsableBytes: 1_000,
    availableBytes: 400,
    inUseBytes: 600,
    installedBytes: 1_200,
    hardwareReservedBytes: 200,
    standbyNormalBytes: 100,
    standbyReserveBytes: 50,
    standbyCoreBytes: 50,
    standbyTotalBytes: 200,
    modifiedBytes: 30,
    freeZeroBytes: 170,
    cacheBytes: 90,
    committedBytes: 500,
    commitLimitBytes: 800,
    pagedPoolBytes: 20,
    nonpagedPoolBytes: 10,
    counterFailures: [],
    ...overrides,
  };
}

test("all measured ingredients keep distinct labels and PDH/SystemCache scopes", () => {
  const rows = memoryTaxonomyRows(snapshot(), 91);
  const byKey = new Map(rows.map((row) => [row.key, row]));

  assert.equal(byKey.get("standbyTotal").label, "Standby (all priorities)");
  assert.equal(byKey.get("modified").label, "Modified");
  assert.equal(byKey.get("freeZero").label, "Free + zero page list");
  assert.equal(byKey.get("cacheBytes").label, MEMORY_LABELS.cachePdh);
  assert.equal(byKey.get("systemCache").label, MEMORY_LABELS.systemCache);
  assert.equal(byKey.get("cacheBytes").value, 90);
  assert.equal(byKey.get("systemCache").value, 91);
  assert.notEqual(
    byKey.get("cacheBytes").value,
    byKey.get("systemCache").value,
    "PDH Cache Bytes and SystemCache must remain distinct measured values",
  );
  assert.match(byKey.get("cacheBytes").note, /not Task Manager Cached/i);
  assert.match(byKey.get("systemCache").note, /not Task Manager Cached/i);
  assert.match(byKey.get("inUse").note, /derived/i);
  assert.match(byKey.get("inUse").formatted, /\(60\.0%\)/);
  assert.equal(memoryInUsePercent(snapshot()), 60);
  assert.match(MEMORY_TAXONOMY_LIMITATION, /Task Manager Cached is not modelled/i);
  assert.match(MEMORY_TAXONOMY_LIMITATION, /Compressed memory is not inferred/i);
});

test("missing readings stay Unavailable while a measured zero stays zero", () => {
  assert.equal(formatMemoryValue(null), "Unavailable");
  assert.equal(formatMemoryValue(undefined), "Unavailable");
  assert.equal(formatMemoryValue(Number.NaN), "Unavailable");
  assert.equal(formatMemoryValue(Number.POSITIVE_INFINITY), "Unavailable");
  assert.equal(formatMemoryValue(-1), "Unavailable");
  assert.equal(formatMemoryValue(0), "0 B");

  const partial = snapshot({
    status: "partial",
    standbyTotalBytes: null,
    modifiedBytes: 0,
    freeZeroBytes: null,
  });
  const rows = memoryTaxonomyRows(partial, null);
  const byKey = new Map(rows.map((row) => [row.key, row]));
  assert.equal(byKey.get("standbyTotal").formatted, "Unavailable");
  assert.equal(byKey.get("modified").formatted, "0 B",
    "a measured zero must not be converted to unavailable");
  assert.equal(byKey.get("freeZero").formatted, "Unavailable");
  assert.equal(byKey.get("systemCache").formatted, "Unavailable");
  assert.equal(memoryTaxonomyState(partial, null, BASE + 1_000), "partial");
});

test("taxonomy state never promotes errors or missing samples to zero", () => {
  const complete = snapshot();
  assert.equal(memoryTaxonomyState(null, null, BASE), "waiting");
  assert.equal(memoryTaxonomyState(complete, null, BASE + 1_000), "ready");
  assert.equal(memoryTaxonomyState(complete, "PDH failed", BASE + 1_000), "unavailable");
  assert.equal(memoryTaxonomyState(complete, null, BASE + 30_000), "stale");
  assert.equal(
    memoryTaxonomyState(snapshot({ status: "unavailable" }), null, BASE + 1_000),
    "unavailable",
  );
  assert.equal(
    memoryTaxonomyState(snapshot({ status: "partial" }), null, BASE + 1_000),
    "partial",
  );
});

test("the workspace mounts the memory panel without touching CPU graph logic", () => {
  const workspace = read("src/components/performance-workspace.tsx");
  assert.match(workspace, /import \{ MemoryTaxonomyPanel \} from "\.\/memory-taxonomy-panel"/);
  assert.match(workspace, /\{memory && <MemoryTaxonomyPanel snapshot=\{snapshot\}\/>\}/);
  assert.doesNotMatch(workspace, /name="Cached"/,
    "the old unqualified Cached field must not remain");

  // The CPU worker's measured source switch, >100 scale, per-core focus and
  // pause behavior must survive this memory-only edit.
  assert.match(workspace, /aria-label="CPU graph source"/);
  assert.match(workspace, /disabled=\{!cpuUtilityHistory\.available\}/);
  assert.match(workspace, /const cpuPercentCeiling = useMemo\(\(\) => \{/);
  assert.match(workspace, /percentCeiling=\{cpu \? cpuPercentCeiling : undefined\}/);
  assert.match(workspace,
    /focusedLogicalCpu=\{cpu && effectiveCpuMetric!=="utility" \? graphFocus : null\}/);
  // Telemetry graphs pause by detaching the shared timeline; only the
  // per-process Composition surface keeps its own pause toggle.
  assert.match(workspace, /onPause=\{\(\)=>setPaused\(v=>!v\)\}/);
  assert.match(workspace, /const range = useRecorderRange\(rangeSpec, liveOldestAt, nativeRuntime\)/);
});

test("the hook polls the registered snapshot command at the active cadence", () => {
  const hook = read("src/hooks/use-system-memory.ts");
  assert.match(hook, /"get_system_memory_since"/);
  assert.match(hook, /SYSTEM_MEMORY_INTERVAL_MS = 5_000/);
  assert.match(hook, /useSystemMemory/);
  assert.match(hook, /createSharedSnapshotPoller<SystemMemorySnapshot>/);

  const component = read("src/components/memory-taxonomy-panel.tsx");
  assert.match(component, /useSystemMemory\(\)/);
  assert.match(component, /data-memory-state=\{state\}/);
  assert.match(component, /state === "unavailable" \? null : measured/);
  assert.match(component, /MEMORY_TAXONOMY_LIMITATION/);
});

test("native source uses one persistent English PDH query and exact counter names", () => {
  const rust = read("src-tauri/src/system_memory.rs");
  for (const path of [
    String.raw`\Memory\Standby Cache Normal Priority Bytes`,
    String.raw`\Memory\Standby Cache Reserve Bytes`,
    String.raw`\Memory\Standby Cache Core Bytes`,
    String.raw`\Memory\Modified Page List Bytes`,
    String.raw`\Memory\Free & Zero Page List Bytes`,
    String.raw`\Memory\Cache Bytes`,
    String.raw`\Memory\Committed Bytes`,
    String.raw`\Memory\Commit Limit`,
    String.raw`\Memory\Pool Paged Bytes`,
    String.raw`\Memory\Pool Nonpaged Bytes`,
  ]) {
    assert.ok(rust.includes(path), `missing PDH counter path ${path}`);
  }
  assert.equal((rust.match(/PdhOpenQueryW\(/g) ?? []).length, 1,
    "one persistent PDH query open site");
  assert.equal((rust.match(/PdhAddEnglishCounterW\(/g) ?? []).length, 1,
    "all counters are added to the same query");
  assert.equal((rust.match(/PdhCollectQueryData\(/g) ?? []).length, 1,
    "one query collection per aligned sample");
  assert.match(rust, /PdhGetFormattedCounterValue/);
  assert.match(rust, /Duration::from_secs\(5\)/);
  assert.match(rust, /Duration::from_secs\(30\)/);
  assert.match(rust, /#\[cfg\(not\(windows\)\)\]/);
  assert.match(rust, /pub fn since\(/, "the monitor must expose a sequence cursor");
  assert.doesNotMatch(rust, /unwrap_or\(0\)/,
    "counter failures must not fabricate a zero fallback");

  const lib = read("src-tauri/src/lib.rs");
  assert.match(lib, /mod system_memory;/);
  assert.match(lib, /fn get_system_memory_since\(/);
  assert.match(lib, /get_system_memory_since,/);
  assert.match(lib, /SystemMemoryMonitor::start\(\)/);
});
