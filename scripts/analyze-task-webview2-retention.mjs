/**
 * Retention-oriented read-only analysis of Task's full native+WebView2 family.
 * Never interpret a private-bytes increase alone as a proven memory leak.
 * Identity uses PID + exact *string* FILETIME, avoiding JS 53-bit precision loss.
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const median = (values) => {
  const sorted = values.filter(finite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const round = (v) => v === null ? null : Math.round(v * 10000) / 10000;
const identity = (p) => `${p.pid}/${p.birthFiletime}`;

function theilSenMiBPerMinute(samples) {
  const slopes = [];
  for (let i = 0; i < samples.length; i++) {
    for (let j = i + 1; j < samples.length; j++) {
      const seconds = samples[j].elapsedSeconds - samples[i].elapsedSeconds;
      if (seconds > 0) {
        slopes.push(60 * (samples[j].value - samples[i].value) / seconds);
      }
    }
  }
  return median(slopes);
}

function summarizeSeries(series, phaseSize) {
  const start = median(series.slice(0, phaseSize).map((p) => p.value));
  const end = median(series.slice(-phaseSize).map((p) => p.value));
  const delta = end - start;
  const slope = theilSenMiBPerMinute(series);
  return {
    initialMedianMiB: round(start),
    finalMedianMiB: round(end),
    medianDeltaMiB: round(delta),
    relativeDeltaPct: start > 0 ? round(100 * delta / start) : null,
    trendMiBPerMinute: round(slope),
    // A signal for investigation, never a diagnosis of a leak.
    growthSignal: delta > 10 && start > 0 && delta / start > 0.05 && slope > 0,
  };
}

export function analyzeRetention(raw) {
  if (raw?.schema !== "task-webview2-retention-v1") throw new Error("Unsupported evidence schema");
  if (raw.completed === false) {
    throw new Error(`Incomplete acquisition; cannot certify a retention trend: ${raw.abortReason ?? "unknown cause"}`);
  }
  if (!Number.isInteger(raw.taskPid) || raw.taskPid <= 0 ||
      typeof raw.taskBirthFiletime !== "string" ||
      !/^\d+$/.test(raw.taskBirthFiletime)) throw new Error("Invalid root identity");
  if (!Array.isArray(raw.samples) || raw.samples.length < 8) throw new Error("Need at least 8 samples");
  const roles = new Map();
  for (const p of raw.processRoles ?? []) {
    if (!Number.isInteger(p.pid) || typeof p.birthFiletime !== "string" ||
        !/^\d+$/.test(p.birthFiletime) || typeof p.role !== "string")
      throw new Error("Invalid process role identity");
    const key = identity(p);
    if (roles.has(key) && roles.get(key) !== p.role) throw new Error("Contradictory process role");
    roles.set(key, p.role);
  }

  let previousTime = -Infinity;
  const perSample = [];
  const occurrence = new Map();
  const values = new Map();
  let totalRejections = 0;
  for (const [index, sample] of raw.samples.entries()) {
    if (sample.index !== index || !finite(sample.elapsedSeconds) ||
        sample.elapsedSeconds <= previousTime ||
        !finite(sample.totalPrivateMiB) || sample.totalPrivateMiB < 0 ||
        !Number.isInteger(sample.rejected) || sample.rejected < 0 ||
        !Array.isArray(sample.members) || sample.processCount !== sample.members.length)
      throw new Error(`Invalid sample at index ${index}`);
    previousTime = sample.elapsedSeconds;
    const members = new Map();
    let memberSum = 0;
    for (const p of sample.members) {
      if (!Number.isInteger(p.pid) || p.pid <= 0 ||
          typeof p.birthFiletime !== "string" ||
          !/^\d+$/.test(p.birthFiletime) || !finite(p.privateMiB) ||
          p.privateMiB < 0) throw new Error(`Invalid member at sample ${index}`);
      const key = identity(p);
      if (members.has(key)) throw new Error(`Duplicate member ${key}`);
      members.set(key, p.privateMiB);
      memberSum += p.privateMiB;
      occurrence.set(key, (occurrence.get(key) ?? 0) + 1);
      if (!values.has(key)) values.set(key, []);
      values.get(key).push({ elapsedSeconds: sample.elapsedSeconds, value: p.privateMiB });
    }
    if (!members.has(`${raw.taskPid}/${raw.taskBirthFiletime}`)) {
      throw new Error(`Task root identity was absent at sample ${index}`);
    }
    // Counter data is rounded at emission; tolerate <=0.002 MiB per member.
    if (Math.abs(memberSum - sample.totalPrivateMiB) > Math.max(0.02, sample.members.length * 0.002)) {
      throw new Error(`Family memory total inconsistent at sample ${index}`);
    }
    totalRejections += sample.rejected;
    perSample.push({
      elapsedSeconds: sample.elapsedSeconds,
      value: sample.totalPrivateMiB,
      members,
      collectionMs: sample.enumerationMs,
    });
  }

  const stable = [...occurrence.keys()].filter((key) => occurrence.get(key) === raw.samples.length);
  const churned = [...occurrence.keys()].filter((key) => occurrence.get(key) !== raw.samples.length);
  const phaseSize = Math.max(3, Math.floor(raw.samples.length / 4));
  const groups = new Map();
  for (const key of stable) {
    const role = roles.get(key) ??
      (key === `${raw.taskPid}/${raw.taskBirthFiletime}` ? "native-host" : "unclassified");
    if (!groups.has(role)) groups.set(role, []);
    groups.get(role).push(key);
  }
  const roleSummaries = [];
  for (const [role, keys] of groups) {
    const series = perSample.map((sample) => ({
      elapsedSeconds: sample.elapsedSeconds,
      value: keys.reduce((total, key) => total + sample.members.get(key), 0),
    }));
    roleSummaries.push({
      role,
      stableProcesses: keys.length,
      ...summarizeSeries(series, phaseSize),
    });
  }
  roleSummaries.sort((a, b) => b.finalMedianMiB - a.finalMedianMiB);

  const stableSeries = perSample.map((sample) => ({
    elapsedSeconds: sample.elapsedSeconds,
    value: stable.reduce((total, key) => total + sample.members.get(key), 0),
  }));
  const warnings = [
    "PrivateUsage is committed private memory, not a unique resident footprint or proof of a leak.",
    "No equivalent-workload or release-build condition was enforced; growth signals require controlled repetitions.",
  ];
  if (churned.length) warnings.push("Process churn: family-total deltas mix allocation changes with processes starting or exiting.");
  if (totalRejections) warnings.push("Some process observations were rejected or inaccessible; measurements may undercount.");
  const unknownCount = stable.filter((key) => {
    if (key === `${raw.taskPid}/${raw.taskBirthFiletime}`) return false;
    const role = roles.get(key);
    return !role || role === "unclassified" || role.startsWith("unknown");
  }).length;
  if (unknownCount) warnings.push("Some stable process roles lack exact birth-verified metadata.");
  if (finite(raw.rootUptimeAtStartSeconds) && raw.rootUptimeAtStartSeconds < 120) {
    warnings.push("Task was less than two minutes old at the start; startup allocation/GC can dominate the trend.");
  }
  if (raw.discoveryWarnings?.length) warnings.push(...raw.discoveryWarnings);

  return {
    schema: "task-webview2-retention-analysis-v1",
    taskPid: raw.taskPid,
    taskBirthFiletime: raw.taskBirthFiletime,
    durationSeconds: round(previousTime - raw.samples[0].elapsedSeconds),
    rootUptimeAtStartSeconds: finite(raw.rootUptimeAtStartSeconds) ? raw.rootUptimeAtStartSeconds : null,
    windowMinimizedAtStart: raw.windowMinimizedAtStart ?? null,
    sampleCount: raw.samples.length,
    phaseSamples: phaseSize,
    collectionP50Ms: round(median(perSample.map((p) => p.collectionMs))),
    rejectedObservations: totalRejections,
    uniqueProcesses: occurrence.size,
    stableProcessCount: stable.length,
    churnedProcessCount: churned.length,
    family: summarizeSeries(perSample, phaseSize),
    stableProcessFamily: summarizeSeries(stableSeries, phaseSize),
    roles: roleSummaries,
    roleCoverage: { stableKnown: stable.length - unknownCount, stableUnknown: unknownCount },
    warnings,
  };
}

async function cli() {
  const [input, output] = process.argv.slice(2);
  if (!input) throw new Error("Usage: node scripts/analyze-task-webview2-retention.mjs <evidence.json> [summary.json]");
  const raw = JSON.parse(await readFile(resolve(input), "utf8"));
  const result = analyzeRetention(raw);
  const json = JSON.stringify(result, null, 2) + "\n";
  if (output) {
    await writeFile(resolve(output), json);
    console.log(`Analysis saved: ${resolve(output)}`);
  }
  console.log(json);
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  cli().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
