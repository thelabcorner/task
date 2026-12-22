#!/usr/bin/env node
// bench-vectoripc-native-wave11-analysis.mjs — performance-lane OFFLINE
// attribution analysis for the Wave11 pinned-v0.1.3 vs isolated-candidate-v0.1.4
// reps3 parity artifacts. Read-only over its inputs; writes only the --out
// report (refuses overwrite). No cargo, no fixture/driver execution, no
// vendor/comparator modification, and no adoption/B6 certification: the
// inputs are live/normalized conformance runs with legacy-control drift.
//
// Usage:
//   node scripts/bench-vectoripc-native-wave11-analysis.mjs \
//     --pinned  %TEMP%\task-vipc-pinned-wave11-reps3.json \
//     --candidate %TEMP%\task-vipc-candidate-wave11-reps3.json \
//     [--comparison %TEMP%\task-vipc-controlled-comparison-wave11.json] \
//     --out task/docs/coordination/vectoripc/performance-wave11-analysis.json
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const argv = process.argv.slice(2);
function opt(name) { const i = argv.indexOf(name); if (i < 0 || !argv[i + 1]) throw new Error(name + " is required"); return resolve(argv[i + 1]); }
function optOrNull(name) { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? resolve(argv[i + 1]) : null; }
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
  return {
    n: v.length,
    p50Us: pctile(v, 0.5), p95Us: pctile(v, 0.95), p99Us: pctile(v, 0.99),
    meanUs: v.reduce((a, b) => a + b, 0) / v.length,
    minUs: Math.min(...v), maxUs: Math.max(...v),
  };
}
function summarizeBuild(result, label) {
  const out = {};
  for (const mode of ["legacy", "vectoripc"]) {
    for (const a of result.aggregates.filter((x) => x.mode === mode)) {
      const runs = result.runs.filter((r) => r.mode === mode && r.label === a.label);
      const pooled = runs.flatMap((r) => r.latenciesUs ?? []);
      const repP50 = [], repP95 = [], repP99 = [];
      for (const r of runs) {
        const s = summarize(r.latenciesUs ?? []);
        if (s.n) { repP50.push(s.p50Us); repP95.push(s.p95Us); repP99.push(s.p99Us); }
      }
      const repP95Median = median(repP95);
      const key = `${label}:${mode}:${a.label}`;
      out[key] = {
        build: label, mode, workload: a.label, reps: a.reps,
        aggregateMedianOfRepMediansUs: a.medianOfRepMediansUs ?? null,
        aggregateMedianOfRepP95Us: a.medianOfRepP95Us ?? null,
        aggregateMedianOfRepP99Us: a.medianOfRepP99Us ?? null,
        pooledRecomputed: summarize(pooled),
        perRepP95Us: repP95,
        perRepP95SpreadPctOfMedian: repP95Median ? (100 * (Math.max(...repP95) - Math.min(...repP95))) / repP95Median : null,
        attachUsPooledMedian: median(runs.flatMap((r) => r.attachUs ?? [])),
        attachUsFirstSamples: runs.map((r) => (r.attachUs ?? []).find((x) => x !== null && x !== undefined) ?? null),
        serverCpuSecSampledPerInvocationMean: a.serverCpuSecSampledPerInvocationMean ?? null,
        serverMaxWorkingSetBytes: a.serverMaxWorkingSetBytes ?? null,
        serverMaxPrivateBytes: a.serverMaxPrivateBytes ?? null,
        allocCountMedianOfRepMedians: a.allocCountMedianOfRepMedians ?? null,
        allocBytesMedianOfRepMedians: a.allocBytesMedianOfRepMedians ?? null,
        driverClientCpuUsMedian: a.driverClientCpuUsMedian ?? null,
        requestBytesMedian: a.requestBytesMedian ?? null,
        responseBytesMedian: a.responseBytesMedian ?? null,
        correctAllReps: a.correctAllReps ?? null,
        runCount: runs.length,
        runSuccess: runs.map((r) => r.driverSuccessCount ?? null),
        runTypedErrors: runs.map((r) => r.driverTypedErrorCount ?? null),
        runMalformed: runs.map((r) => r.driverMalformedCount ?? null),
        parityClaims: [...new Set(runs.map((r) => r.parityClaim ?? null))],
      };
    }
  }
  return out;
}

const pinnedPath = opt("--pinned"), candidatePath = opt("--candidate"), outPath = opt("--out");
const comparisonPath = optOrNull("--comparison");
if (existsSync(outPath)) throw new Error("refusing to overwrite previous analysis report: " + outPath);
const pinned = readJson(pinnedPath), candidate = readJson(candidatePath);
for (const [name, r] of [["pinned", pinned], ["candidate", candidate]]) {
  if (r.schema !== "vectoripc-parity-performance/1") throw new Error(name + " schema mismatch");
  if (r.correctnessGatePass !== true) throw new Error(name + " correctness gate not PASS");
}
const comparison = comparisonPath ? readJson(comparisonPath) : null;
const perBuild = { ...summarizeBuild(pinned, "pinned"), ...summarizeBuild(candidate, "candidate") };
const labels = [...new Set(pinned.aggregates.map((a) => a.label))];
function agg(build, mode, label) { return perBuild[`${build}:${mode}:${label}`]; }
const rows = labels.map((label) => {
  const pL = agg("pinned", "legacy", label), pV = agg("pinned", "vectoripc", label);
  const cL = agg("candidate", "legacy", label), cV = agg("candidate", "vectoripc", label);
  const pinnedLegacyP95 = pL.aggregateMedianOfRepP95Us, pinnedNativeP95 = pV.aggregateMedianOfRepP95Us;
  const candLegacyP95 = cL.aggregateMedianOfRepP95Us, candNativeP95 = cV.aggregateMedianOfRepP95Us;
  return {
    label,
    pinnedLegacyP95Us: pinnedLegacyP95, pinnedNativeP95Us: pinnedNativeP95,
    candidateLegacyP95Us: candLegacyP95, candidateNativeP95Us: candNativeP95,
    legacyControlDriftPct: 100 * (candLegacyP95 / pinnedLegacyP95 - 1),
    nativePinnedToCandidateDeltaUs: pinnedNativeP95 - candNativeP95,
    nativePinnedToCandidateImprovementPct: 100 * (1 - candNativeP95 / pinnedNativeP95),
    pinnedResidualVsLegacyUs: pinnedNativeP95 - pinnedLegacyP95,
    candidateResidualVsLegacyUs: candNativeP95 - candLegacyP95,
    candidateOverheadVsOwnLegacyPct: 100 * (candNativeP95 / candLegacyP95 - 1),
    controlAdjustedNativeImprovementPct: 100 * (1 - (candNativeP95 / candLegacyP95) / (pinnedNativeP95 / pinnedLegacyP95)),
    candidateResponseBytesMedian: cV.responseBytesMedian,
    pinnedResponseBytesMedian: pV.responseBytesMedian,
    candidateAttachUsPooledMedian: cV.attachUsPooledMedian,
    pinnedAttachUsPooledMedian: pV.attachUsPooledMedian,
  };
});
const statusRow = rows.find((r) => /status/i.test(r.label));
const findRow = rows.find((r) => /find/i.test(r.label));
const report = {
  schema: "performance-wave11-analysis/1",
  verdict: "ANALYSIS_ONLY_NO_B6_OR_ADOPTION_CLAIM",
  inputs: {
    pinned: { path: pinnedPath, sha256: sha(readFileSync(pinnedPath)) },
    candidate: { path: candidatePath, sha256: sha(readFileSync(candidatePath)) },
    comparison: comparisonPath ? { path: comparisonPath, sha256: sha(readFileSync(comparisonPath)), verdict: comparison?.verdict ?? null, certified: comparison?.certified ?? null } : null,
  },
  runsVerification: {
    pinned: { runs: pinned.runs?.length ?? null, failures: pinned.failures ?? null, contractRepetitions: pinned.contract?.repetitions ?? null, crossTransportResponseEqualityVerified: pinned.crossTransportResponseEqualityVerified ?? null },
    candidate: { runs: candidate.runs?.length ?? null, failures: candidate.failures ?? null, contractRepetitions: candidate.contract?.repetitions ?? null, crossTransportResponseEqualityVerified: candidate.crossTransportResponseEqualityVerified ?? null },
  },
  perBuildSummaries: perBuild,
  attributionRows: rows,
  marginalProcessSearchUs: (statusRow && findRow) ? {
    candidateFindResidualMinusStatusResidualUs: findRow.candidateResidualVsLegacyUs - statusRow.candidateResidualVsLegacyUs,
    pinnedFindResidualMinusStatusResidualUs: findRow.pinnedResidualVsLegacyUs - statusRow.pinnedResidualVsLegacyUs,
    note: "Find residual minus status residual estimates marginal process-search dispatcher + row-serialization cost at the measured limit, after fixed per-call overhead cancels (same build).",
  } : null,
  interpretation: [
    "Pinned native residual vs legacy is dominated by the tick-rounded readiness poll (removed in candidate); the pinned->candidate native delta is an upper-bound estimate of that wait component, confounded by legacy-control drift and live-sampler evolution between serialized runs.",
    "Candidate residual vs own legacy is the remaining overhead to isolate: fixed per-call costs (client scheduling/channel wake, framed receive, MCP stdio JSON framing, minimal Task dispatch) visible already on status, plus marginal process-search/serialization cost visible only on findProcesses.",
    "Native wake primitive measurements (~0.02ms class) bound the transport floor far below the candidate residual; the gap is adapter/client/dispatch/serialization work in the real Task path, not native readiness waiting. Raw synthetic ping numbers must not be subtracted as exact components - they only bound the floor.",
    `Status-label candidate residual is the fixed-overhead floor estimate; find-label candidate residual minus status-label candidate residual is the marginal search+serialization estimate (see marginalProcessSearchUs).`,
    "UI overhead is unmeasured by these artifacts (headless fixture; no uiStatus/openView workload in reps3): no UI attribution is claimed.",
    "Allocations remain null; CPU means are 200ms-polled samples on short invocations and under-sample. p95 values are median-of-rep-p95s over 6 blocks/mode; per-rep spread is reported per summary.",
  ],
  nextDiscriminatingExperiments: [
    "Vary findProcesses limit (1/5/25/100) in an owned fixture contract follow-up: regress candidate find residual against rows returned and responseBytes to separate snapshot-scan cost (rows-independent) from row serialization (rows-proportional).",
    "Add driver-side phase splits in the owned driver (request serialize/write, response parse+normalize excluded from latency) and, with client-lane cooperation, agent-mcp internal timestamps (lock acquire, channel send, reply receive) behind an env flag - client scheduling vs MCP-stdio framing discriminator.",
    "Single-row inspectProcess control workload: isolates dispatcher+serialization for one row vs search-over-snapshot for findProcesses.",
    "Repeat reps3 pinned/candidate back-to-back inside one quiet window with legacy interleaved to shrink drift confound; keep normalized/live conformance (no frozen equality claim) and 300s engaged qualification separate.",
  ],
  limits: [
    "Live/normalized conformance only; crossTransportResponseEqualityVerified=false in inputs; no exact response parity claimed.",
    "Candidate is isolated LOCAL 0.1.4 (commit ed040a3863985b13ce25989210472b4cab96bea7), never an official tag; shipping pin remains 0.1.3; default transport unchanged.",
    "Offline recomputation from serialized artifacts; performance lane did not rerun the fixture for this analysis.",
  ],
};
writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
console.log(JSON.stringify({ out: outPath, rows, marginalProcessSearchUs: report.marginalProcessSearchUs }, null, 2));
