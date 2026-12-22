#!/usr/bin/env node
/**
 * Evidence-based B1–B8 release gate ledger for Task x VectorIPC.
 *
 * All inspection is READ ONLY. No system modifications, no release tag,
 * vendor replacement, installer, process launch or build. Any missing,
 * stale, unverified or incomplete proof BLOCKS release certification.
 *
 * node scripts/audit-vectoripc-release-readiness.mjs
 *   --stage <isolated Task stage> --frozen <ABBAx3.json>
 *   --live <ABBAx3.json> --idle <300s.json> --out <new report.json>
 *
 * Results remain exploratory even if a future runner passes all numeric
 * thresholds: official upstream ratification and hosted CI must be
 * separately verified and explicitly supplied by authoritative proofs.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, realpathSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateVectoripcPerformance } from "./vectoripc-performance-policy.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
function option(name) {
  const i = args.indexOf(name);
  if (i < 0 || !args[i + 1] || args[i + 1].startsWith("--")) {
    throw new Error(name + " requires an explicit existing file or directory");
  }
  return resolve(args[i + 1]);
}
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const read = path => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
const evidence = [];
function record(id, pass, description, details = {}) {
  evidence.push({ id, status: pass ? "PASS" : "BLOCKED", description, ...details });
  return pass;
}
function safeRead(path) {
  try { return existsSync(path) ? read(path) : null; } catch { return null; }
}
const sourceKinds=new Map([
  ["05007d5ba7f4d7bfd5de6baf1a962394e1e6db1057a4ceaa3d5049bfa6889a76",null],
  ["34971616ec93c03b888fa8c45da083d5f7a6d2e46da44c4bbbfed41bc528dc51",
    "W14_CHANNEL_OWNED_IO_STAGING_AND_POST_BUSY_POISON_GATES"],
  ["19587dff6f65071b5ed47595603450f2dfab8ae2611a4a942984bc2a34e5d88a",
    "W15_BOUNDED_GEOMETRIC_STAGING_PREFLIGHT_OOM"],
  ["02231a5afd6f7081156652657334aba0dfba43ccd798e3e86ae2d6ef6a508b37",
    "W16_COMPLETION_BOUNDS_AND_HEADER_PREFLIGHT"],
  ["f4bbbfe1682c7d6dd8ad4422aa9ef7568b15073e7968e2626ff038aa8867ce5a",
    "W17_SETTLED_COMPLETION_FAIL_CLOSED"]
]);
const shippingSha="d387773a6ff510a866d5d4c3c1c768de4e7b19b359c67a8d161664aeb4def1ee";
const stage=option("--stage"), frozenPath=option("--frozen"),
  livePath=option("--live"), idlePath=option("--idle"), out=option("--out");
if (existsSync(out)) throw new Error("refusing to overwrite a previous release-gate report");

const stageReceipt=safeRead(join(stage,"candidate-stage.json"));
const hardenedSha=stageReceipt?.hardenedNativeSha256??null;
const stagedC=join(stage,"crates/vectoripc-sys/vendor/src/platform/win/vipc_win_pipe.c");
const shippingC=join(root,"crates/vectoripc-sys/vendor/src/platform/win/vipc_win_pipe.c");
const stageValid=!!stageReceipt &&
  stageReceipt.schema==="task-vectoripc-isolated-hardening/1" &&
  ["EXPERIMENTAL_UNCOMMITTED_NOT_UPSTREAM_RELEASE",
    "EXPERIMENTAL_COMMITTED_BRANCH_NOT_RELEASE"].includes(stageReceipt.status) &&
  sourceKinds.has(hardenedSha) &&
  (stageReceipt.hardeningKind??null)===sourceKinds.get(hardenedSha) &&
  stageReceipt.shippingVersion==="0.1.3" &&
  stageReceipt.shippingUnchanged===true &&
  existsSync(stagedC) && sha(readFileSync(stagedC))===hardenedSha &&
  existsSync(shippingC) && sha(readFileSync(shippingC))===shippingSha &&
  realpathSync(stage).toLowerCase()!==realpathSync(root).toLowerCase();
record("B3.isolated-source-and-unchanged-vendor",stageValid,
  "The experimental candidate is source-pinned and the shipping vendor is unchanged",
  { experimentalNativeSha256:existsSync(stagedC)?sha(readFileSync(stagedC)):null,
    shippingNativeSha256:existsSync(shippingC)?sha(readFileSync(shippingC)):null,
    experimentalRelease:false });
const fixture=join(stage,"src-tauri/target/debug/task-vectoripc-fixture.exe");
const client=join(stage,"agent-mcp/target/debug/task-mcp.exe");
const binaries=stageValid && existsSync(fixture) && existsSync(client);
const fixtureSha=binaries?sha(readFileSync(fixture)):null;
const clientSha=binaries?sha(readFileSync(client)):null;
record("B3.test-binaries",binaries,
  "Both Task test binaries exist in isolated stage; not installer/shipping proof",
  {fixtureSha256:fixtureSha,clientSha256:clientSha});

const oraclePath=join(root,"docs/coordination/vectoripc/integration-wave11-frozen-expected.json");
const oracle=safeRead(oraclePath);
const expected=oracle?.expectedDigestsSha256??{};
const frozen=safeRead(frozenPath);
function pinnedContract(report, reportPath) {
  // Missing 300s evidence is an ordinary BLOCKED gate, never an audit crash.
  if (!report?.contract?.sha256) return null;
  const path=report.contract.path;
  const sibling=reportPath.endsWith("-result.json")
    ? reportPath.slice(0,-"-result.json".length)+"-contract.json" : null;
  for (const candidate of [path,sibling]) {
    if (candidate && existsSync(candidate) &&
        sha(readFileSync(candidate))===report.contract.sha256) return safeRead(candidate);
  }
  return null;
}
function sourceMatches(p) {
  return !!p && !!stageReceipt && p.nativeSha256===hardenedSha &&
    p.status===stageReceipt.status &&
    p.sourceCommit===(stageReceipt.sourceCommit??stageReceipt.basedOnUpstreamCommit) &&
    (stageReceipt.sourceCommit===undefined ||
      p.candidateBaseCommit===stageReceipt.basedOnUpstreamCommit);
}
const frozenContract=pinnedContract(frozen,frozenPath);
const frozenProv=frozenContract?.candidateProvenance??frozenContract?.hardeningProvenance;
const exactWorkloads=[
  ["status",30,expected.status],
  ["findProcesses-proc-01",20,expected["findProcesses proc-01"]],
  ["inspectProcess-5119",20,expected["inspectProcess pid5119"]],
  ["recentHistory-1",20,expected["recentHistory limit1"]]
];
let exactSamples=0, exactRuns=0;
let exactValid=stageValid && binaries &&
  oracle?.schema==="task-vectoripc-frozen-expected/1" &&
  frozen?.schema==="vectoripc-parity-performance/1" &&
  frozen?.correctnessGatePass===true &&
  frozen?.crossTransportResponseEqualityVerified===true &&
  frozen?.contract?.repetitions>=3 &&
  frozen?.contract?.datasetEqualityMode==="frozen" &&
  frozen?.failures?.length===0 &&
  frozenContract?.dataset?.equalityMode==="frozen" &&
  sourceMatches(frozenProv) &&
  frozenContract?.modes?.legacy?.server?.argv?.[0]===fixture &&
  frozenContract?.modes?.vectoripc?.server?.argv?.[0]===fixture &&
  frozenContract?.modes?.legacy?.env?.BENCH_MCP_EXE===client &&
  frozenContract?.modes?.vectoripc?.env?.BENCH_MCP_EXE===client &&
  frozenProv?.fixtureExeSha256===fixtureSha &&
  frozenProv?.mcpExeSha256===clientSha &&
  frozenProv?.stageReceiptSha256===sha(readFileSync(join(stage,"candidate-stage.json"))) &&
  frozenContract?.dataset?.fingerprint===sha(readFileSync(oraclePath)) &&
  exactWorkloads.every(([label,count,digest])=>
    /^[0-9a-f]{64}$/.test(digest??"") &&
    frozenContract?.workloads?.some(w=>w.label===label &&
      w.count===count && w.params?.benchEquality==="frozen" &&
      w.params?.benchVolatileKeys?.length===0 &&
      w.params?.benchExpectedDigests?.length===count &&
      w.params.benchExpectedDigests.every(d=>d===digest)));
if (exactValid) {
  const countPerArm=frozen.contract.repetitions*2;
  for (const [label,count,digest] of exactWorkloads) {
    for (const mode of ["legacy","vectoripc"]) {
      const rows=frozen.runs.filter(r=>r.mode===mode && r.label===label);
      if (rows.length!==countPerArm) exactValid=false;
      for (const row of rows) {
        exactRuns++;
        if (row.correct!==true || row.exitCode!==0 || row.timedOut ||
            row.parityClaim!=="exact-frozen" ||
            row.driverSuccessCount!==count ||
            row.driverTypedErrorCount!==0 ||
            row.driverMalformedCount!==0 ||
            row.driverSampleDigests?.length!==count ||
            !row.driverSampleDigests.every(d=>d===digest)) exactValid=false;
        else exactSamples+=count;
      }
    }
  }
}
const expectedSamples=frozen?.contract?.repetitions
  ? frozen.contract.repetitions*4*exactWorkloads.reduce((s,[,n])=>s+n,0)
  : 0;
record("B6.exact-frozen-MCP-response-equality",
  !!exactValid && exactSamples===expectedSamples &&
    exactRuns===frozen.contract.repetitions*4*exactWorkloads.length,
  "Real separate-process Task dispatcher verified identical SHA-256 response digests under a frozen dataset",
  {verifiedSamples:exactSamples,expectedSamples,verifiedWorkloadRuns:exactRuns,
    scope:"headless diagnostics fixture only; not production sampler or WebView"});

function readPerformance(path, mode) {
  const report=safeRead(path);
  const props=report?.contract;
  const isOk=report?.schema==="vectoripc-parity-performance/1" &&
    report?.correctnessGatePass && report?.failures?.length===0 &&
    props?.repetitions>=3 &&
    report?.runs?.length===props.repetitions*4*(
      new Set(report.runs.map(r=>r.label)).size);
  const valid=isOk && report.runs.every(r=>r.correct && !r.timedOut &&
    r.exitCode===0 && r.driverTypedErrorCount===0 &&
    r.driverMalformedCount===0);
  return {report,valid,mode};
}
const live=readPerformance(livePath,"live");
const liveContract=pinnedContract(live.report,livePath);
const liveProv=liveContract?.candidateProvenance??liveContract?.hardeningProvenance;
record("B6.real-live-workload-conformance",!!live.valid &&
  sourceMatches(liveProv) &&
  liveProv?.stageReceiptSha256===sha(readFileSync(join(stage,"candidate-stage.json"))) &&
  liveProv?.fixtureExeSha256===fixtureSha && liveProv?.mcpExeSha256===clientSha &&
  live.report?.contract?.datasetEqualityMode==="normalized" &&
  live.report?.crossTransportResponseEqualityVerified===false &&
  live.report?.contract?.serverArgv0?.vectoripc===fixture,
  "LIVE Task Monitor ABBAx3 runs are correct but not exact response equality",
  {blocks:live.report?.runs?.length??0});
const performance=readPerformance(frozenPath,"frozen");
const performanceDecision=evaluateVectoripcPerformance({
  frozen:performance.report,
  live:live.report,
  // This verifies only the immutable diagnostic source and frozen oracle.
  // Actual release-binary/quiet-host/resource certification is NOT supplied
  // to the evaluator by a fixture or by merely setting a flag in its JSON.
  evidenceBound:stageValid && binaries && !!exactValid && !!performance.valid &&
    !!live.valid && sourceMatches(frozenProv) && sourceMatches(liveProv),
  releaseEvidenceVerified:false
});
record("B6.performance-policy-v2-production-qualification",
  performanceDecision.performanceReleaseGatePass,
  "Policy v2: p95/p99 non-inferiority plus meaningful benefit and production-grade repeatability/resources. The historical 30% on EVERY workload is diagnostic only.",
  {
    policy:performanceDecision.policy,
    frozenIntegrityPass:performanceDecision.frozen.integrityPass,
    provisionalFrozenPass:performanceDecision.frozen.provisionalPass,
    historical30PctAllWorkloads:performanceDecision.frozen.legacy30PctAllWorkloads,
    liveConformance:performanceDecision.live.valid,
    productionEvidenceQualified:performanceDecision.frozen.releaseQualityPass,
    reasons:performanceDecision.frozen.reasons,
    measurements:performanceDecision.frozen.workloads,
    sampleScope:"Headless debug fixture; no production p99, CPU, allocation, memory or packaged Task claims"
  });

const idle=safeRead(idlePath);
const idleRows=idle?.idleResults??[];
const idleContract=pinnedContract(idle,idlePath);
const idleProv=idleContract?.candidateProvenance??idleContract?.hardeningProvenance;
const idleBoundToStage=!!idleContract &&
  idle?.schema==="vectoripc-parity-performance/1" &&
  idle?.contract?.repetitions>=1 &&
  idle?.contract?.datasetEqualityMode==="frozen" &&
  idle?.contract?.fixtureTopology==="separate-server-and-client-processes" &&
  idle?.contract?.benchScratch?.aclRestricted===true &&
  sourceMatches(idleProv) &&
  idleProv?.stageReceiptSha256===sha(readFileSync(join(stage,"candidate-stage.json"))) &&
  idleProv?.fixtureExeSha256===fixtureSha &&
  idleProv?.mcpExeSha256===clientSha &&
  idleContract?.modes?.legacy?.server?.argv?.[0]===fixture &&
  idleContract?.modes?.vectoripc?.server?.argv?.[0]===fixture &&
  idleContract?.dataset?.equalityMode==="frozen" &&
  idle?.runs?.length===4*exactWorkloads.length*idle.contract.repetitions &&
  idle.runs.every(r => {
    const oracleRow=exactWorkloads.find(([label])=>label===r.label);
    const required=oracleRow?.[1],digest=oracleRow?.[2];
    return !!oracleRow && ["legacy","vectoripc"].includes(r.mode) &&
      r.parityClaim==="exact-frozen" && r.correct===true &&
      r.exitCode===0 && r.timedOut===false &&
      r.driverSuccessCount===required && r.driverTypedErrorCount===0 &&
      r.driverMalformedCount===0 &&
      r.driverSampleDigests?.length===required &&
      r.driverSampleDigests.every(d=>d===digest);
  });
const idleValid=idleBoundToStage &&
  idle?.correctnessGatePass===true &&
  idle?.crossTransportResponseEqualityVerified===true &&
  idle?.failures?.length===0 &&
  idleRows.length===2 &&
  ["legacy","vectoripc"].every(mode=>{
    const row=idleRows.find(x=>x.mode===mode);
    return row?.kind==="engaged-mcp" &&
      row?.engagedAuthenticated===true &&
      row?.qualifying===true &&
      row?.requestedSeconds>=300 &&
      row?.wallMs>=300000 &&
      row?.successfulHeartbeats>=50 &&
      row?.heartbeatIntervalMs<=20000 &&
      Number.isFinite(row?.mcpClientCpuDeltaSec) &&
      Number.isFinite(row?.serverCpuDeltaSec) &&
      row?.proofReadFailures===0;
  });
record("B6.application-engaged-300s-both-transports",!!idleValid,
  "Headless real MCP sessions maintained authenticated 5s heartbeats for >=300s each; NOT full desktop app or zero-traffic idle",
  {rows:idleRows.map(({mode,qualifying,wallMs,successfulHeartbeats,
    serverCpuDeltaSec,mcpClientCpuDeltaSec,maxHeartbeatAgeMs})=>({
    mode,qualifying,wallMs,successfulHeartbeats,serverCpuDeltaSec,
    mcpClientCpuDeltaSec,maxHeartbeatAgeMs
  }))});

const unverified=[
  ["B1.canonical-upstream-tag-ratified","Official native commit, semantic contract and version/tag independent ratification"],
  ["B3.shipping-vendor-release-pin-and-installer","Reproducible vendor re-pin and signed/packaged installer proof"],
  ["B4.production-contention-saturation-and-H5-H6","Production 4-client saturation, shutdown, crash and generation-fence under load"],
  ["B6.release-quality-p99-CPU-allocations","Quiet-host long-run p99, CPU, allocations and memory regression envelope"],
  ["B7.in-app-E2E","Shipped Tauri/WebView2 app tested end-to-end instead of headless diagnostics"],
  ["B8.hosted-CI-green","Windows hosted CI actually executed and passed for the exact release candidate"],
];
for (const [id,description] of unverified) record(id,false,description,{
  reason:"No authoritative same-source production or hosted release artifact supplied; cannot infer certification"
});
const failures=evidence.filter(x=>x.status!=="PASS");
const report={
  schema:"task-vectoripc-release-gate-ledger/1",
  verdict: failures.length===0?"READY_FOR_INDEPENDENT_RELEASE_SIGNOFF":"NOT_RELEASE_CERTIFIED",
  readyForShipping:false,
  stage,
  experimentalSourceSha256:hardenedSha,
  shippingSourceSha256:shippingSha,
  testsPassed:evidence.length-failures.length,
  gatesBlocked:failures.length,
  gates:evidence,
  provenance:{
    stageSource:stageReceipt?.status??"UNKNOWN_SOURCE",
    officialUpstreamTagVerified:false,
    shippingVendorModified:false,
    noNetworkOrAppChanges:true,
    auditRunnerSha256:sha(readFileSync(fileURLToPath(import.meta.url))),
    performancePolicySourceSha256:sha(readFileSync(join(root,"scripts/vectoripc-performance-policy.mjs"))),
    frozenInputSha256:existsSync(frozenPath)?sha(readFileSync(frozenPath)):null,
    liveInputSha256:existsSync(livePath)?sha(readFileSync(livePath)):null,
    idleInputSha256:existsSync(idlePath)?sha(readFileSync(idlePath)):null,
  }
};
writeFileSync(out,JSON.stringify(report,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({
  report:out,verdict:report.verdict,testsPassed:report.testsPassed,
  gatesBlocked:report.gatesBlocked,failedGates:failures.map(x=>x.id)
},null,2));
