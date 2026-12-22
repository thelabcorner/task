/**
 * F — no-regression invariants for the single-workspace Task product.
 *
 * These are cheap, source-level guards for claims that other lanes rely on and
 * that no ordinary unit test owns:
 *   - one Processes workspace, never a second Details presentation,
 *   - one native 900 ms sampler and one frontend roster poller,
 *   - the bulk sampler never reads security tokens,
 *   - every process mutation passes the shared fail-closed PPL/critical gate,
 *   - no process mutation leaks into the read-only agent/MCP surface,
 *   - every frontend `invoke()` name is declared and registered natively,
 *   - measurement provenance labels survive refactors.
 *
 * They are assertions over real files, not a style check: each one maps to a
 * product or safety invariant named in the parity contract. A failure means
 * the invariant regressed, not that formatting changed.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";

import { commandCoverage } from "../scripts/task-parity-swarm-20261101-f-command-coverage.mjs";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const read = (relative) => readFileSync(join(ROOT, relative), "utf8");
const exists = (relative) => existsSync(join(ROOT, relative));

test("the withdrawn separate Details workspace cannot return", () => {
  for (const path of [
    "src/components/details-workspace.tsx",
    "src/lib/details-model.ts",
    "src/details-workspace.css",
    "tests/details-model.test.mjs",
  ]) {
    assert.equal(exists(path), false, `${path} must not be reintroduced: one Processes view only`);
  }
  // The shell may describe the inspector as "process details" in prose, but it
  // must never carry a *route/view id* or module named details.
  const app = read("src/app.tsx");
  assert.equal(
    /["'`]details["'`]/.test(app),
    false,
    'src/app.tsx must not declare a route/view id "details"',
  );
  assert.equal(
    /details-(workspace|model)/.test(app),
    false,
    "src/app.tsx must not import a details workspace/model module",
  );
});

test("one native sampler cadence and one frontend roster poller", () => {
  const monitor = read("src-tauri/src/monitor.rs");
  const intervalDeclarations = monitor.match(/const INTERVAL: Duration = Duration::from_millis\(900\);/g) ?? [];
  assert.equal(intervalDeclarations.length, 1, "exactly one 900 ms sampler interval may be declared");
  assert.equal(
    (monitor.match(/const MINIMIZED_INTERVAL: Duration = Duration::from_secs\(8\);/g) ?? []).length,
    1,
    "exactly one reduced background cadence may be declared",
  );

  const lib = read("src-tauri/src/lib.rs");
  assert.equal(
    (lib.match(/Monitor::start_with_recorder\(/g) ?? []).length,
    1,
    "the single native monitor must use the Pcodec recorder",
  );
  assert.equal(
    (lib.match(/Monitor::start_with_archive\(/g) ?? []).length,
    0,
    "the replaced legacy archive must not be initialized",
  );

  // Exactly one frontend module may request the process roster stream.
  const monitorHook = read("src/hooks/use-monitor.ts");
  assert.ok(
    monitorHook.includes('"get_process_snapshot_delta"'),
    "use-monitor.ts must own the roster polling call",
  );
  assert.equal(
    /["']get_process_snapshot_delta["']|["']get_snapshot_since["']/.test(read("src/components/process-table.tsx")),
    false,
    "the process table must render a snapshot, never poll a second one",
  );
});

test("the 900 ms bulk sampler never reads security tokens", () => {
  const monitor = read("src-tauri/src/monitor.rs");
  for (const symbol of ["OpenProcessToken", "TokenUser", "LookupAccountSid", "ConvertSidToStringSid"]) {
    assert.equal(monitor.includes(symbol), false, `the bulk sampler must stay off ${symbol}`);
  }
  const lib = read("src-tauri/src/lib.rs");
  assert.ok(lib.includes("async fn get_process_security"), "security inspection must remain an on-demand command");
  const securityCommand = lib.slice(lib.indexOf("async fn get_process_security"));
  assert.ok(
    securityCommand.slice(0, 600).includes("spawn_blocking"),
    "on-demand token inspection must stay off the UI thread",
  );
});

test("every process mutation passes the shared fail-closed protection gate", () => {
  const safety = read("src-tauri/src/process_mutation_safety.rs");
  assert.ok(safety.includes("IsProcessCritical"), "critical-process refusal must exist");
  assert.ok(safety.includes("ProcessProtectionLevelInfo"), "PPL refusal must exist");
  assert.ok(safety.includes("PROTECTION_LEVEL_NONE"), "only unprotected processes may proceed");
  assert.ok(
    (safety.match(/return Err\(/g) ?? []).length >= 3,
    "every unreadable safety query must fail closed with an error",
  );

  // EcoQoS: query-first verification, then write-capable handle, both gated.
  const eco = read("src-tauri/src/process_eco_qos.rs");
  assert.ok(eco.includes("fn guarded_handle"), "EcoQoS must use the query-first guarded handle");
  const gates = eco.match(/require_unprotected_process\(/g) ?? [];
  assert.ok(gates.length >= 2, "the protection gate must run on both the query and write handles");
  const guarded = eco.slice(eco.indexOf("fn guarded_handle"), eco.indexOf("fn guarded_handle") + 1200);
  const queryOpen = guarded.indexOf("open(pid, false)");
  const firstGate = guarded.indexOf("require_unprotected_process(query.0)");
  const writeOpen = guarded.indexOf("open(pid, true)");
  const secondGate = guarded.indexOf("require_unprotected_process(write.0)");
  assert.ok(queryOpen >= 0 && firstGate > queryOpen, "the query-only handle must be checked first");
  assert.ok(firstGate < writeOpen, "no write-capable handle before the protection gate");
  assert.ok(secondGate > writeOpen, "the write-capable handle must be re-checked before mutation");

  // Affinity: the gate must precede the mutating call in source order.
  const affinity = read("src-tauri/src/process_affinity.rs");
  const gateAt = affinity.indexOf("require_unprotected_process(handle.0)");
  const setAt = affinity.indexOf("SetProcessAffinityMask(handle.0, target)");
  assert.ok(gateAt > 0 && setAt > 0, "affinity must gate and then mutate explicitly");
  assert.ok(gateAt < setAt, "affinity must refuse protected processes before writing");
});

test("process mutation is absent from the read-only agent surface", () => {
  const agent = read("src-tauri/src/agent_api.rs");
  for (const name of [
    "terminate_process_exact",
    "set_process_priority_exact",
    "set_process_affinity_exact",
    "set_process_eco_qos_exact",
    "apply_process_efficiency_mode",
    "run_new_task",
  ]) {
    assert.equal(agent.includes(name), false, `agent/MCP surface must not expose ${name}`);
  }
});

test("provenance labels for CPU, GPU and disk survive refactors", () => {
  const monitor = read("src-tauri/src/monitor.rs");
  assert.ok(monitor.includes('cpu_sample_source: "nt-kernel"'), "CPU must stay kernel-time sourced");
  assert.ok(monitor.includes('cycle_cpu_sample_source:'), "cycle approximation must stay separately labelled");

  const rail = read("src/lib/performance-gpu-rail.ts");
  assert.ok(rail.includes("busiestGpuEngine"), "GPU utilization must remain WDDM busiest-engine");
  assert.ok(/NVML fallback only/.test(rail) || rail.includes("NVIDIA NVML fallback"),
    "NVML must stay a labelled fallback, not the primary metric");

  const disk = read("src-tauri/src/physical_disk.rs");
  assert.ok(disk.includes("% Idle Time"), "disk Active time must derive from PDH idle time");
  assert.ok(disk.includes("disk_time_percent"), "legacy % Disk Time must stay separately labelled");
});

test("hydration merges per-field instead of skipping a whole duplicate generation", () => {
  // Regression guard for the CPU-Utility history defect: a compact replay that
  // lacks per-core samples must still contribute measured Utility, reduced-
  // cadence provenance and the monotonic clock. The old code skipped the whole
  // point (`if (... some(Number.isFinite) ...) { continue; }`), which silently
  // discarded those measured fields.
  const hydration = read("src/lib/monitor-graph-hydration.ts");
  assert.ok(
    /const logicalCpuUsage\s*=/.test(hydration),
    "hydration must compute a per-field logicalCpuUsage merge, not skip the point",
  );
  assert.equal(
    /if \(old\.logicalCpuUsage\.some\(Number\.isFinite\) &&\s*!point\.logicalCpuUsage\.some\(Number\.isFinite\)\) \{\s*continue;\s*\}/.test(hydration),
    false,
    "a duplicate sequence must not be skipped wholesale: measured Utility/cadence/monotonic fields would be lost",
  );
});

test("performance evidence scripts query the heading element the chart actually renders", () => {
  // Regression guard for the h2/h3 drift: the app renders one heading level and
  // scripts/ui-performance-cache.mjs queries another, so the suite times out on
  // a UI that is actually correct. This asserts the two agree, without
  // prescribing which level is right.
  const chart = read("src/components/performance-chart.tsx");
  const heading = chart.match(/<h([1-6])>\{props\.label\}/);
  assert.ok(heading, "the chart must render its label in a heading element");
  const chartLevel = heading[1];
  const script = read("scripts/ui-performance-cache.mjs");
  const locatorLevels = [...script.matchAll(/\.performance-graph h([1-6])/g)].map((match) => match[1]);
  assert.ok(locatorLevels.length > 0, "ui-performance-cache.mjs must locate the chart heading");
  const mismatched = locatorLevels.filter((level) => level !== chartLevel);
  assert.equal(
    mismatched.length,
    0,
    `ui-performance-cache.mjs queries .performance-graph h${mismatched[0]} but the chart renders <h${chartLevel}> `
      + `(${locatorLevels.length} locator sites). Update the script or restore the heading level; do not change the app to satisfy a stale locator without deciding the hierarchy.`,
  );
});

test("every frontend invoke reaches a declared, registered native command", () => {
  const report = commandCoverage(ROOT);
  const describe = (entries) =>
    entries.map((entry) => `${entry.name} <- ${entry.files.join(", ")}`).join("\n");
  const context = `\nsrc-tauri/src/lib.rs observed at ${report.libMtime} (${report.declaredCount} declared, ${report.registeredCount} registered)`;
  assert.equal(
    report.missing.length,
    0,
    `invoked but never declared as #[tauri::command]:\n${describe(report.missing)}${context}`,
  );
  assert.equal(
    report.unregistered.length,
    0,
    `declared but absent from generate_handler![]:\n${describe(report.unregistered)}${context}`,
  );
  assert.equal(report.ok, true, context);
});
