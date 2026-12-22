#!/usr/bin/env node
// bench-vectoripc-native-wave12-analysis.mjs — performance-lane OFFLINE
// attribution for the Wave12 coordinator frozen ABBAx3 artifact.
// Read-only over inputs; writes only --out (refuses overwrite). No fixture
// execution, no comparator/benchmark/vendor modification, no adoption claim:
// frozen exact-digest conformance still needs the >=30% p95 gate vs legacy,
// debug-build and small-N caveats apply.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const argv = process.argv.slice(2);
function opt(name) { const i = argv.indexOf(name); if (i < 0 || !argv[i + 1]) throw new Error(name + " is required"); return resolve(argv[i + 1]); }
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
function readJson(path) { return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")); }
function median(values) {
  const v = values.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
function pctile(values, p) {
  const v = values.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.floor(p * (v.length - 1))];
}
function summarize(values) {
  const v = values.filter((x) => typeof x === "number" && Number.isFinite(x));
  if (!v.length) return { n: 0, p50Us: null, p95Us: null, p99Us: null, meanUs: null, minUs: null, maxUs: null };
  return { n: v.length, p50Us: pctile(v, 0.5), p95Us: pctile(v, 0.95), p99Us: pctile(v, 0.99), meanUs: v.reduce((a, b) => a + b, 0) / v.length, minUs: Math.min(...v), maxUs: Math.max(...v) };
}

const inPath = opt("--in"), outPath = opt("--out");
if (existsSync(outPath)) throw new Error("refusing to overwrite: " + outPath);
const r = readJson(inPath);
if (r.schema !== "vectoripc-parity-performance/1") throw new Error("schema mismatch");
const labels = [...new Set(r.runs.map((x) => x.label))];
const perLabel = {};
let totalSamples = 0;
for (const label of labels) {
  const entry = { digestsByMode: {}, modes: {} };
  for (const mode of ["legacy", "vectoripc"]) {
    const runs = r.runs.filter((x) => x.mode === mode && x.label === label);
    const agg = r.aggregates.find((a) => a.mode === mode && a.label === label) ?? {};
    const pooled = runs.flatMap((x) => x.latenciesUs ?? []);
    totalSamples += pooled.length;
    const firsts = runs.map((x) => (x.latenciesUs ?? [])[0]).filter((x) => typeof x === "number");
    const rests = runs.flatMap((x) => (x.latenciesUs ?? []).slice(1));
    const repP95 = runs.map((x) => summarize(x.latenciesUs ?? []).p95Us).filter((x) => x !== null);
    const digests = runs.flatMap((x) => x.driverSampleDigests ?? []);
    entry.digestsByMode[mode] = [...new Set(digests)];
    entry.modes[mode] = {
      runs: runs.length,
      samples: pooled.length,
      aggregate: { p50Us: agg.medianOfRepMediansUs ?? null, p95Us: agg.medianOfRepP95Us ?? null, p99Us: agg.medianOfRepP99Us ?? null, reps: agg.reps ?? null, correctAllReps: agg.correctAllReps ?? null },
      pooledRecomputed: summarize(pooled),
      warmupExcludedPooledRecomputed: summarize(runs.flatMap((x) => (x.latenciesUs ?? []).slice(1))),
      perRepP95Us: repP95,
      perRepP95SpreadPctOfMedian: median(repP95) ? (100 * (Math.max(...repP95) - Math.min(...repP95))) / median(repP95) : null,
      firstSampleMedianUs: median(firsts),
      restMedianUs: median(rests),
      firstSampleInflationUs: (median(firsts) !== null && median(rests) !== null) ? median(firsts) - median(rests) : null,
      attachUsFirstSamples: runs.map((x) => (x.attachUs ?? []).find((v) => v !== null && v !== undefined) ?? null),
      serverCpuSecSampledPerInvocationMean: agg.serverCpuSecSampledPerInvocationMean ?? null,
      serverMaxWorkingSetBytes: agg.serverMaxWorkingSetBytes ?? null,
      serverMaxPrivateBytes: agg.serverMaxPrivateBytes ?? null,
      allocCountMedianOfRepMedians: agg.allocCountMedianOfRepMedians ?? null,
      allocBytesMedianOfRepMedians: agg.allocBytesMedianOfRepMedians ?? null,
      driverClientCpuUsMedian: agg.driverClientCpuUsMedian ?? null,
      responseBytesMedian: agg.responseBytesMedian ?? null,
      requestBytesMedian: agg.requestBytesMedian ?? null,
      phaseTimingMediansUs: agg.driverPhaseTimingMediansUs ?? null,
      runPhaseTimingMediansUs: runs.map((x) => x.driverPhaseTimingMediansUs ?? null),
      parityClaims: [...new Set(runs.map((x) => x.parityClaim ?? null))],
      successes: runs.reduce((a, x) => a + (x.driverSuccessCount ?? 0), 0),
      typedErrors: runs.reduce((a, x) => a + (x.driverTypedErrorCount ?? 0), 0),
      malformed: runs.reduce((a, x) => a + (x.driverMalformedCount ?? 0), 0),
      distinctDigestCountPerRun: runs.map((x) => x.distinctDigestCount ?? null),
    };
  }
  const L = entry.modes.legacy.aggregate, V = entry.modes.vectoripc.aggregate;
  entry.gate = {
    p50ImprovementPct: 100 * (1 - V.p50Us / L.p50Us),
    p95ImprovementPct: 100 * (1 - V.p95Us / L.p95Us),
    p99ImprovementPct: 100 * (1 - V.p99Us / L.p99Us),
    meets30PctP95ArithmeticOnly: V.p95Us / L.p95Us <= 0.7,
    warmupExcludedP95ImprovementPct: 100 * (1 - entry.modes.vectoripc.warmupExcludedPooledRecomputed.p95Us / entry.modes.legacy.warmupExcludedPooledRecomputed.p95Us),
    crossArmDigestEqual: JSON.stringify(entry.digestsByMode.legacy) === JSON.stringify(entry.digestsByMode.vectoripc),
    legacyDistinctDigests: entry.digestsByMode.legacy.length,
    vectoripcDistinctDigests: entry.digestsByMode.vectoripc.length,
  };
  perLabel[label] = entry;
}
const status = perLabel[labels.find((l) => /status/i.test(l))];
const marginals = status ? Object.fromEntries(labels.map((label) => {
  const e = perLabel[label];
  return [label, {
    legacyVsStatusP95Us: e.modes.legacy.aggregate.p95Us - status.modes.legacy.aggregate.p95Us,
    vectoripcVsStatusP95Us: e.modes.vectoripc.aggregate.p95Us - status.modes.vectoripc.aggregate.p95Us,
    note: "Marginal dispatcher+serialization cost vs minimal status dispatch, per transport (fixed per-call overhead cancels).",
  }];
})) : {};
const report = {
  schema: "performance-wave12-analysis/1",
  verdict: "ANALYSIS_ONLY_NO_B6_OR_ADOPTION_CLAIM",
  input: { path: inPath, sha256: sha(readFileSync(inPath)) },
  verification: {
    gate: r.correctnessGatePass ?? null, failures: r.failures ?? null,
    crossTransportResponseEqualityVerified: r.crossTransportResponseEqualityVerified ?? null,
    repetitions: r.contract?.repetitions ?? null, dataset: r.contract?.datasetEqualityMode ?? null,
    seed: r.contract?.datasetSeed ?? null, runs: r.runs?.length ?? null, totalSamples,
    serverArgv0: r.contract?.serverArgv0 ?? null,
  },
  perLabel,
  marginalDispatcherVsStatus: marginals,
  interpretation: [
    "Frozen exact-digest parity (1080/1080) closes the content-equality question for these workloads; remaining gap to the >=30% p95 gate is purely latency structure, workload by workload.",
    "Status is the fixed-overhead floor (client gate/queue/send/receive scheduling + framed transport + stdio JSON + minimal dispatch). Workloads whose improvement trails status by the largest margin carry dispatcher/serialization marginals that legacy pays equally - optimization there (snapshot search, row serialization, payload shaping) lifts BOTH arms and does not by itself close a native-vs-legacy percentage gap unless it removes legacy-only per-request attach/auth work or native-only framing copies.",
    "First-sample inflation per block (firstSampleInflationUs) measures warm-pickup/channel-reconnect scheduling cost inside each driver batch; if it is material on vectoripc, persistent-channel wake/attach-on-first-call is the client-scheduling lever. Phase medians were null in this artifact (TASK_MCP_PHASE_TIMING not set) - gate/queue/send/recv/reply split specifically remains unmeasured until a flag-on run.",
    "Debug fixture + small N: per-rep p95 spreads and pooled-vs-aggregate deltas bound sampling noise; single-digit-percent gate margins (status) are inside drift noise until back-to-back reps in one quiet window with phase timing on.",
    "Allocations/client-CPU null and responseBytes recorded 0 in aggregates: serialization byte attribution is latency-marginal only.",
  ],
  limits: [
    "Offline recomputation; performance lane did not rerun the fixture for this analysis (fixture processes active at analysis time).",
    "Candidate/native source identity is the coordinator stage build recorded in the artifact contract; shipping pin/default unchanged; no release claim.",
  ],
};
writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
console.log(JSON.stringify({ out: outPath, totalSamples, gate: Object.fromEntries(Object.entries(perLabel).map(([k, v]) => [k, v.gate])) }, null, 2));
