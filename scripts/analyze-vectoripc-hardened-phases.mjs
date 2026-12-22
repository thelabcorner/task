#!/usr/bin/env node
/**
 * Fail-closed analysis of phase-instrumented ABBA runs of the exact
 * frozen, hardened Task candidate. Never certifies a release.
 *
 * node scripts/analyze-vectoripc-hardened-phases.mjs
 *   --contract <generated frozen contract> --result <ABBA result>
 *   --out <new evidence.json>
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
function option(name) {
  const index = argv.indexOf(name);
  if (index < 0 || !argv[index + 1]) throw Error(name + " required");
  return resolve(argv[index + 1]);
}
function check(ok, why) { if (!ok) throw Error("REJECTED: " + why); }
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
function fileHash(p) { check(existsSync(p), "missing " + p); return sha(readFileSync(p)); }
const parse = p => JSON.parse(readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
const median = xs => {
  check(xs.length > 0 && xs.every(x => Number.isFinite(x) && x >= 0), "invalid sample array");
  const sorted = [...xs].sort((a,b) => a-b), i = Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[i] : (sorted[i-1]+sorted[i])/2;
};
const percentile = (xs,p) => {
  check(xs.length>0 && xs.every(x => Number.isFinite(x) && x>=0), "invalid percentile data");
  const a = [...xs].sort((x,y)=>x-y);
  // Match Get-Pctile in bench-vectoripc-native-parity.ps1 exactly:
  // floor((n - 1) * p), not nearest-rank/ceil(n*p).
  return a[Math.floor((a.length-1)*p)];
};
const phases = ["gateUs","queueUs","sendUs","recvUs","replyUs"];
function validatePhase(s) {
  check(s && typeof s === "object", "missing per-sample phase");
  for(const key of [...phases,"totalUs"])
    check(Number.isSafeInteger(s[key]) && s[key]>=0, "invalid phase " + key);
  // Individual timestamps are truncated to integral microseconds in Rust;
  // up to four lost fractional microseconds across five segments is valid.
  const roundingUs = s.totalUs - phases.reduce((sum,key)=>sum+s[key],0);
  check(roundingUs>=0 && roundingUs<=4 && s.totalUs>0, "incoherent or zero internal elapsed time");
  return s;
}
const contractPath = option("--contract");
const resultPath = option("--result");
const out = option("--out");
check(!existsSync(out), "evidence output already exists");
const c = parse(contractPath), r = parse(resultPath);
const knownNativeKinds = new Map([
  ["05007d5ba7f4d7bfd5de6baf1a962394e1e6db1057a4ceaa3d5049bfa6889a76", null],
  ["34971616ec93c03b888fa8c45da083d5f7a6d2e46da44c4bbbfed41bc528dc51",
    "W14_CHANNEL_OWNED_IO_STAGING_AND_POST_BUSY_POISON_GATES"],
  ["19587dff6f65071b5ed47595603450f2dfab8ae2611a4a942984bc2a34e5d88a",
    "W15_BOUNDED_GEOMETRIC_STAGING_PREFLIGHT_OOM"],
  ["02231a5afd6f7081156652657334aba0dfba43ccd798e3e86ae2d6ef6a508b37",
    "W16_COMPLETION_BOUNDS_AND_HEADER_PREFLIGHT"],
  ["f4bbbfe1682c7d6dd8ad4422aa9ef7568b15073e7968e2626ff038aa8867ce5a",
    "W17_SETTLED_COMPLETION_FAIL_CLOSED"]
]);
check(c.schema === "vectoripc-parity-fixture/1" && c.dataset?.equalityMode === "frozen" &&
      c.dataset.volatileFields?.length === 0 &&
      ["EXPERIMENTAL_UNCOMMITTED_NOT_UPSTREAM_RELEASE",
         "EXPERIMENTAL_COMMITTED_BRANCH_NOT_RELEASE"].includes(c.candidateProvenance?.status) &&
       knownNativeKinds.has(c.candidateProvenance.nativeSha256) &&
      c.candidateProvenance.phaseTimingEnabled === true,
      "not the phase-enabled exact frozen hardened candidate");
check(r.schema==="vectoripc-parity-performance/1" &&
      r.correctnessGatePass===true && r.crossTransportResponseEqualityVerified===true &&
      Array.isArray(r.failures) && r.failures.length===0,"incorrect or unverified ABBA run");
check(r.contract?.sha256 === fileHash(contractPath) && r.contract?.datasetEqualityMode === "frozen",
      "contract hash or dataset changed");
const stage = c.modes.legacy.server.argv[0];
check(stage===c.modes.vectoripc.server.argv[0] &&
      fileHash(stage)===c.candidateProvenance.fixtureExeSha256,"fixture executable changed");
for (const mode of ["legacy","vectoripc"]) {
  check(c.modes[mode].env.BENCH_MCP_EXE === c.modes.legacy.env.BENCH_MCP_EXE,
        "different MCP binaries");
}
check(fileHash(c.modes.legacy.env.BENCH_MCP_EXE)===c.candidateProvenance.mcpExeSha256,
  "MCP executable changed");
for (const [filename,prop] of [
  ["bench-vectoripc-native-parity-driver.mjs","driverSha256"],
  ["bench-vectoripc-engaged-hold.mjs","holderSha256"],
  ["bench-vectoripc-native-parity.ps1","qualificationHarnessSha256"]
]) check(fileHash(join(root,"scripts",filename))===c.candidateProvenance[prop],
  filename + " changed");
check(fileHash(join(root,"docs/coordination/vectoripc/integration-wave11-frozen-expected.json"))===
      c.candidateProvenance.oracleSha256 && c.dataset.fingerprint === c.candidateProvenance.oracleSha256,
      "oracle drift");
const candidateRoot = resolve(dirname(stage),"../../..");
const candidateReceipt = parse(join(candidateRoot,"candidate-stage.json"));
check((candidateReceipt.hardeningKind??null)===
  knownNativeKinds.get(c.candidateProvenance.nativeSha256),
  "phase candidate hardeningKind/source identity mismatch");
check(c.candidateProvenance.status===candidateReceipt.status &&
  c.candidateProvenance.sourceCommit===
    (candidateReceipt.sourceCommit??candidateReceipt.basedOnUpstreamCommit) &&
  (candidateReceipt.sourceCommit===undefined ||
    c.candidateProvenance.candidateBaseCommit===candidateReceipt.basedOnUpstreamCommit),
  "phase source commit or branch status claim disagrees with stage");
check(fileHash(join(candidateRoot,"candidate-stage.json"))===c.candidateProvenance.stageReceiptSha256,
  "hardened stage receipt drift");
check(fileHash(join(candidateRoot,"crates/vectoripc-sys/vendor/src/platform/win/vipc_win_pipe.c"))===
  c.candidateProvenance.nativeSha256,"native hardened source drift");
check(Number.isInteger(r.contract.repetitions) && r.contract.repetitions>=1 &&
      Array.isArray(r.runs) && r.runs.length===r.contract.repetitions*4*c.workloads.length,
      "incomplete ABBA blocks");
const modeRuns = {legacy:[],vectoripc:[]};
for (const run of r.runs) {
  const w = c.workloads.find(w=>w.label===run.label && w.op===run.op);
  check(w && ["legacy","vectoripc"].includes(run.mode),"unknown workload or transport");
  check(run.correct===true && run.exitCode===0 && run.timedOut===false &&
    run.parityClaim==="exact-frozen","incorrect workload run");
  check(Array.isArray(run.latenciesUs) && run.latenciesUs.length===w.count &&
    Array.isArray(run.driverSampleDigests) && run.driverSampleDigests.length===w.count,
    "missing timing or digest samples");
  for (let i=0;i<w.count;i++) {
    check(run.driverSampleDigests[i]===w.params.benchExpectedDigests[i],
          "frozen digest mismatch at sample "+i);
  }
  check(Number.isFinite(run.responseBytesMedian) && run.responseBytesMedian>0 &&
        Number.isFinite(run.requestBytesMedian) && run.requestBytesMedian>0,
        "missing real MCP wire bytes");
  check(Number.isFinite(run.driverClientCpuUs) && run.driverClientCpuUs>=0,
        "missing driver CPU accounting");
  if (run.mode==="vectoripc") {
    check(run.driverPhaseTimingRequested===true &&
      run.driverPhaseTimingCount===w.count &&
      Array.isArray(run.driverSamplePhases) && run.driverSamplePhases.length===w.count,
      "missing or incomplete VectorIPC phase sequence");
    for(const phase of run.driverSamplePhases) validatePhase(phase);
  } else {
    check(!run.driverPhaseTimingRequested, "legacy arm improperly instrumented");
  }
  modeRuns[run.mode].push(run);
}
const workloadResults=c.workloads.map(w=>{
  const legacy=modeRuns.legacy.filter(r=>r.label===w.label);
  const vector=modeRuns.vectoripc.filter(r=>r.label===w.label);
  check(legacy.length===2*r.contract.repetitions &&
      vector.length===legacy.length,"missing workload blocks");
  const blockP95 = runs => median(runs.map(r=>percentile(r.latenciesUs,.95)));
  const l=blockP95(legacy),v=blockP95(vector);
  const reported = r.comparison?.find(x=>x.label===w.label);
  check(reported && Math.abs(reported.legacyP95Us-l)<.0001 &&
      Math.abs(reported.vectoripcP95Us-v)<.0001,
      "p95 computation disagrees with benchmark harness");
  const perCycle=[];
  for(let cycle=1;cycle<=r.contract.repetitions;cycle++) {
    const cycleLegacy=legacy.filter(run=>run.cycle===cycle);
    const cycleNative=vector.filter(run=>run.cycle===cycle);
    check(cycleLegacy.length===2 && cycleNative.length===2,"incomplete ABBA pair in cycle "+cycle);
    const legacyP95=blockP95(cycleLegacy),nativeP95=blockP95(cycleNative);
    perCycle.push({cycle,legacyP95Us:legacyP95,vectoripcP95Us:nativeP95,
      improvementPct:100*(1-nativeP95/legacyP95)});
  }
  const perPhase={};
  for(const key of [...phases,"totalUs"]) {
    perPhase[key]={medianOfBlockMediansUs:median(vector.map(r=>
      median(r.driverSamplePhases.map(p=>p[key])))),
      p95OfBlockP95Us:median(vector.map(r=>percentile(r.driverSamplePhases.map(p=>p[key]),.95)))};
  }
  const outside = median(vector.map(r=>median(r.latenciesUs.map((latency,i)=>
    Math.max(0,latency-r.driverSamplePhases[i].totalUs)))));
  return {label:w.label,countPerBlock:w.count,blocksPerMode:legacy.length,
    legacyP95Us:l,vectoripcP95Us:v,improvementPct:100*(1-v/l),
    meets30PctArithmeticOnly:v/l<=.7,perCycle,
    medianWireRequestBytes:median(vector.map(r=>r.requestBytesMedian)),
    medianWireResponseBytes:median(vector.map(r=>r.responseBytesMedian)),
    driverCpuUsPerBlock:median(vector.map(r=>r.driverClientCpuUs)),
    serverMaxWorkingSetBytesMedian:median(vector.map(r=>r.serverMaxWorkingSetBytes).filter(Number.isFinite)),
    serverMaxPrivateBytesMedian:median(vector.map(r=>r.serverMaxPrivateBytes).filter(Number.isFinite)),
    outsideMcpClientMedianUs:outside,phases:perPhase};
});
const report={
  schema:"task-vectoripc-hardened-phase-attribution/1",
  verdict:"EXPERIMENTAL_PHASE_EVIDENCE_ONLY_NOT_RELEASE_CERTIFIED",
  releaseCertified:false,
  source:{contractPath,contractSha256:fileHash(contractPath),resultPath,
    resultSha256:fileHash(resultPath),binaryProvenance:c.candidateProvenance},
  samplesValidated:r.runs.reduce((n,r)=>n+r.latenciesUs.length,0),
  phaseSamplesValidated:modeRuns.vectoripc.reduce((n,r)=>n+r.driverSamplePhases.length,0),
  workloadResults,
  limitations:[
    "Phase timing is opt-in and adds instrumentation overhead; compare against independent uninstrumented runs.",
    "The external segment includes Node MCP stdio and IPC envelope framing; it does not isolate CPU scheduling from serialization.",
    "Latency p95 is median of small block p95s, not a p99/saturation certificate.",
    "Headless fixture is not the shipped Tauri WebView, no 300-second session claim is made here.",
    "Native shared/exclusive handle audit, upstream release, hosted UI and installer verification remain independent gates."
  ]
};
writeFileSync(out,JSON.stringify(report,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({out,samplesValidated:report.samplesValidated,
  phaseSamplesValidated:report.phaseSamplesValidated,
  workloadResults:workloadResults.map(({label,improvementPct,outsideMcpClientMedianUs,phases})=>({
    label,improvementPct,outsideMcpClientMedianUs,phases
  })),certified:false},null,2));
