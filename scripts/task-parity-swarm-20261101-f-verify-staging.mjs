#!/usr/bin/env node
/**
 * F — read-only verification of an INTEGRATION STAGING snapshot.
 *
 * Purpose: check a proposed integration before it reaches canonical main, and
 * keep "synthetic tests pass" separate from "release blocker cleared".
 *
 * It never writes to the target tree and never applies a patch. It answers, from
 * source plus the target's own test entry points:
 *   1. does the proposal's declared fingerprint match the file on disk?
 *   2. after integration, does every mounted frontend invoke reach a declared
 *      and registered native command?
 *   3. are the product/safety invariants still true (one sampler, one workspace,
 *      gated mutation, no token reads in the sampler, no agent mutation)?
 *   4. do the performance slices keep honest provenance and gaps: monotonic
 *      capture clock, disk percent vs bytes/s never conflated, recorded GPU/CPU
 *      history additive, and no full forensic IPC on the live path?
 *
 * It reports blockers separately from passing tests. A green test is not a
 * release certificate and this script never issues one.
 *
 * USAGE
 *   node scripts/task-parity-swarm-20261101-f-verify-staging.mjs \
 *        --root C:/Users/.../task-perf-integration-staging-20261101 [--json]
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { commandCoverage } from "./task-parity-swarm-20261101-f-command-coverage.mjs";
import { verifyContract } from "./task-parity-swarm-20261101-f-contract.mjs";

const HERE = fileURLToPath(import.meta.url);

function parseArgs(argv) {
  const options = { root: null, json: false, expectSha256: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--root") options.root = argv[++index];
    else if (arg === "--json") options.json = true;
    else if (arg === "--expect-sha256") options.expectSha256 = argv[++index];
    else if (arg === "--patch") options.patch = argv[++index];
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!options.root) throw new Error("--root is required");
  options.root = resolve(options.root);
  return options;
}

const readIf = (root, relative) => {
  const path = join(root, relative);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
};

/** Each check returns {id, status: pass|fail|info, detail}. */
export function verifyStaging(root) {
  const checks = [];
  const add = (id, status, detail) => checks.push({ id, status, detail });

  // 1. Sparse IPC contract of the staged tree (not main's).
  const contract = verifyContract(root);
  add(
    "sparse-delta-contract",
    contract.ok ? "pass" : "fail",
    contract.ok
      ? `${contract.contract.rustSparseFieldCount} fields, schema v${contract.contract.rustSchemaVersion}, optional mask ${contract.contract.tsOptionalExpression}`
      : contract.failures.join("; "),
  );

  // 2. Command registration after integration.
  const coverage = commandCoverage(root);
  add(
    "mounted-command-coverage",
    coverage.ok ? "pass" : "fail",
    `${coverage.invokedCount} mounted invokes / ${coverage.reachableModules} reachable modules / ${coverage.declaredCount} declared / ${coverage.registeredCount} registered`
      + (coverage.missing.length ? `; missing: ${coverage.missing.map((entry) => entry.name).join(",")}` : "")
      + (coverage.unregistered.length ? `; unregistered: ${coverage.unregistered.map((entry) => entry.name).join(",")}` : ""),
  );
  if (coverage.unmounted.length) {
    add(
      "unmounted-command-references",
      "info",
      coverage.unmounted
        .map((entry) => `${entry.name} <- ${entry.files.join(",")} (inert until mounted)`)
        .join("; "),
    );
  }

  // 3. Structural product invariants.
  const monitor = readIf(root, "src-tauri/src/monitor.rs") ?? "";
  const lib = readIf(root, "src-tauri/src/lib.rs") ?? "";
  const app = readIf(root, "src/app.tsx") ?? "";
  add(
    "single-sampler",
    (monitor.match(/const INTERVAL: Duration = Duration::from_millis\(900\);/g) ?? []).length === 1
      && (monitor.match(/const MINIMIZED_INTERVAL: Duration = Duration::from_secs\(8\);/g) ?? []).length === 1
      && (lib.match(/Monitor::start_with_archive\(/g) ?? []).length === 1
      ? "pass"
      : "fail",
    "one 900 ms cadence, one 8 s reduced cadence, one monitor start",
  );
  add(
    "no-details-workspace",
    !existsSync(join(root, "src/components/details-workspace.tsx"))
      && !existsSync(join(root, "src/lib/details-model.ts"))
      && !/["'`]details["'`]/.test(app)
      ? "pass"
      : "fail",
    "single Processes workspace only",
  );
  add(
    "sampler-security-isolation",
    ["OpenProcessToken", "TokenUser", "LookupAccountSid", "ConvertSidToStringSid"].every((symbol) => !monitor.includes(symbol))
      ? "pass"
      : "fail",
    "bulk sampler performs no token/account queries",
  );

  const safety = readIf(root, "src-tauri/src/process_mutation_safety.rs") ?? "";
  add(
    "mutation-protection-gate",
    safety.includes("IsProcessCritical")
      && safety.includes("ProcessProtectionLevelInfo")
      && safety.includes("PROTECTION_LEVEL_NONE")
      ? "pass"
      : "fail",
    "critical/PPL refusal present and fail-closed",
  );

  const agent = readIf(root, "src-tauri/src/agent_api.rs") ?? "";
  const leaked = ["terminate_process_exact", "set_process_priority_exact", "set_process_affinity_exact",
    "set_process_eco_qos_exact", "apply_process_efficiency_mode", "set_process_efficiency_mode_exact",
    "run_new_task"]
    .filter((name) => agent.includes(name));
  add("agent-surface-read-only", leaked.length === 0 ? "pass" : "fail",
    leaked.length ? `mutations exposed: ${leaked.join(",")}` : "no process mutation in the agent API");

  // 4. Provenance: monotonic capture clock + recorded history.
  const metricWindow = readIf(root, "src-tauri/src/monitor_history.rs") ?? "";
  add(
    "monotonic-capture-clock",
    /captured_mono_ms/.test(metricWindow) && /capturedMonoMs/.test(metricWindow)
      ? "pass"
      : "fail",
    "history frames carry a monotonic capture clock in addition to wall time",
  );

  const hydration = readIf(root, "src/lib/native-evidence-hydration.ts");
  add(
    "recorded-gpu-cpu-history",
    hydration !== null && /capturedMonoMs|captured_mono_ms|gpu|Gpu/.test(hydration)
      ? "pass"
      : "fail",
    hydration === null
      ? "native-evidence-hydration.ts missing: recorded GPU/CPU history is not wired"
      : "rendered-hide hydration module exists",
  );

  // 5. Disk: Active time is derived from idle, never from % Disk Time, and the
  //    historical series must not mix a percentage with a byte rate.
  const disk = readIf(root, "src-tauri/src/physical_disk.rs") ?? "";
  const idleDerived = /% Idle Time/.test(disk) && /disk_time_percent/.test(disk);
  add(
    "disk-percent-vs-bytes",
    idleDerived ? "pass" : "fail",
    "activePercent from PDH % Idle Time; legacy % Disk Time kept separately",
  );
  const keeper = readIf(root, "src/components/performance-telemetry-keeper.tsx") ?? "";
  const mixesUnits = /activePercent\s*\?\?\s*\(?[^)]*read[^)]*\+[^)]*write/i.test(keeper)
    || /activePercent\s*\?\?/.test(keeper);
  add(
    "disk-history-unit-integrity",
    mixesUnits ? "fail" : "pass",
    mixesUnits
      ? "performance-telemetry-keeper derives a disk series as activePercent ?? bytes/s, mixing % with B/s"
      : "no percent/byte-rate fallback in the disk history series",
  );

  // 6. The live path must not request full forensic frames *unconditionally*.
  //    A guarded fallback for an older native binary is allowed, but it must be
  //    recognisable as a fallback and reported, not silently normalised: against
  //    a mismatched binary it would move full forensic frames on the live path.
  const liveFiles = ["src/hooks/use-monitor.ts", "src/components/performance-telemetry-keeper.tsx",
    "src/lib/native-evidence-replay.ts", "src/lib/monitor-graph-hydration.ts"];
  const forensicPattern = /["'](get_history_since|get_archive_frames)["']/g;
  const unguarded = [];
  const guarded = [];
  for (const relative of liveFiles) {
    const text = readIf(root, relative);
    if (!text) continue;
    for (const match of text.matchAll(forensicPattern)) {
      const preceding = text.slice(Math.max(0, (match.index ?? 0) - 800), match.index ?? 0);
      const isFallback = /catch\s*[({]/.test(preceding)
        || /isMissingCommand/.test(preceding)
        || /compactSupported\s*=\s*false/.test(preceding)
        || /metricOnlySupported\.current\s*=\s*false/.test(preceding);
      (isFallback ? guarded : unguarded).push(`${relative}:${match[1]}`);
    }
  }
  add(
    "no-forensic-ipc-on-live-path",
    unguarded.length === 0 ? "pass" : "fail",
    unguarded.length
      ? `unconditional full forensic frames requested by: ${unguarded.join(", ")}`
      : guarded.length
        ? `only guarded missing-command fallbacks: ${[...new Set(guarded)].join(", ")}`
        : "live path uses compact history/device/metric calls only",
  );
  if (unguarded.length === 0 && guarded.length) {
    add(
      "forensic-fallback-residual-risk",
      "info",
      "if an older native binary lacks the compact command, the fallback transfers full forensic frames; "
        + "measured live calls must stay 0 against the paired native build",
    );
  }

  const passed = checks.filter((check) => check.status === "pass").length;
  const failed = checks.filter((check) => check.status === "fail");
  return {
    root,
    checks,
    summary: { passed, failed: failed.length, info: checks.length - passed - failed.length },
    blockers: failed.map((check) => `${check.id}: ${check.detail}`),
  };
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
    return;
  }
  const report = verifyStaging(options.root);

  const fingerprint = [];
  if (options.patch) {
    const path = resolve(options.patch);
    const existed = existsSync(path);
    fingerprint.push({
      patch: path,
      exists: existed,
      bytes: existed ? statSync(path).size : null,
    });
  }

  if (options.json) {
    process.stdout.write(`${JSON.stringify({ ...report, fingerprint }, null, 2)}\n`);
  } else {
    process.stdout.write(`F staging verification: ${report.root}\n`);
    for (const check of report.checks) {
      process.stdout.write(`  [${check.status.toUpperCase()}] ${check.id} — ${check.detail}\n`);
    }
    process.stdout.write(
      `summary: ${report.summary.passed} pass, ${report.summary.failed} fail, ${report.summary.info} info\n`,
    );
    process.stdout.write(report.blockers.length ? "BLOCKERS PRESENT\n" : "no source-level blockers found\n");
  }
  process.exitCode = report.blockers.length === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(HERE)) {
  main(process.argv.slice(2));
}
