#!/usr/bin/env node
// Read-only, source-identity-checked comparison of two serialized Task
// headless parity runs: shipping-pinned v0.1.3 versus isolated candidate
// v0.1.4. Distinguishes live/normalized conformance from exact frozen
// response equality. Never calls cargo, rewrites the vendor or declares
// a release/adoption verdict from unmatched sampler snapshots.
//
// Usage: node scripts/compare-vectoripc-parity-artifacts.mjs
//   --pinned <existing result.json> --candidate <existing result.json>
//   --out <new report.json>
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const argv=process.argv.slice(2);
function getOption(name){const i=argv.indexOf(name);if(i<0||!argv[i+1])throw Error(name+" is required");return resolve(argv[i+1]);}
function requireThat(cond,msg){if(!cond)throw Error(msg);}
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
function json(path){return JSON.parse(readFileSync(path,"utf8").replace(/^\uFEFF/,""));}
function readRun(path,label) {
  requireThat(existsSync(path),label+" result not found");
  const result=json(path);
  requireThat(result.schema==="vectoripc-parity-performance/1",label+" schema changed");
  requireThat(result.correctnessGatePass===true && Array.isArray(result.failures) && result.failures.length===0,
    label+" failed its actual on-wire correctness gate");
  requireThat(result.crossTransportResponseEqualityVerified===false,
    label+" unexpected exact parity status: this comparator accepts LIVE/normalized runs only");
  requireThat(result.contract?.datasetEqualityMode==="normalized" &&
    result.contract?.fixtureKind==="headless-process-fixture" &&
    result.contract?.fixtureTopology==="separate-server-and-client-processes",
    label+" is not a real Task live normalized separate-process fixture");
  requireThat(Number.isInteger(result.contract.repetitions) && result.contract.repetitions>=3,
    label+" requires at least 3 ABBA repetitions");
  const contractPath=result.contract.path;
  requireThat(contractPath && existsSync(contractPath),label+" contract file missing");
  const contractBytes=readFileSync(contractPath);
  requireThat(sha(contractBytes)===result.contract.sha256,
    label+" fixture contract drift since measurement");
  const contract=json(contractPath);
  requireThat(contract.dataset?.seed===result.contract.datasetSeed,
    label+" source fixture seed mismatch");
  requireThat(contract.dataset?.equalityMode==="normalized",
    label+" non-live fixture was substituted");
  requireThat(Array.isArray(contract.workloads) && contract.workloads.length>0,
    label+" workload list absent");
  requireThat(Array.isArray(result.aggregates) && Array.isArray(result.runs),
    label+" run/aggregate evidence absent");
  const expected=Number(result.contract.repetitions)*2*contract.workloads.length*2;
  requireThat(result.runs.length===expected,
    label+" missing ABBA runs (expected "+expected+", received "+result.runs.length+")");
  for(const workload of contract.workloads){
    for(const mode of ["legacy","vectoripc"]) {
      const runs=result.runs.filter(x=>x.mode===mode && x.label===workload.label);
      requireThat(runs.length===result.contract.repetitions*2,
        label+" incomplete repetitions for "+mode+"/"+workload.label);
      requireThat(runs.every(x=>x.correct && x.exitCode===0 && !x.timedOut &&
        Array.isArray(x.latenciesUs) && x.latenciesUs.length===workload.count),
        label+" missing/incorrect actual samples for "+mode+"/"+workload.label);
    }
  }
  return {result,contract,contractSha:sha(contractBytes),fileSha:sha(readFileSync(path))};
}
function agg(run,mode,label){
  const a=run.result.aggregates.find(x=>x.mode===mode&&x.label===label);
  requireThat(a && a.correctAllReps && a.reps===run.result.contract.repetitions*2 &&
    Number.isFinite(a.medianOfRepP95Us)&&a.medianOfRepP95Us>0,
    "invalid p95 aggregate "+mode+"/"+label);
  return a;
}
const pinnedPath=getOption("--pinned"),candidatePath=getOption("--candidate"),out=getOption("--out");
requireThat(!existsSync(out),"refusing to overwrite a previous comparison report");
const pinned=readRun(pinnedPath,"pinned");
const candidate=readRun(candidatePath,"candidate");
const candidateIdentity=candidate.contract.candidateProvenance;
requireThat(candidateIdentity?.status==="LOCAL_CANDIDATE_ONLY_NO_RELEASE" &&
  candidateIdentity?.sourceCommit==="ed040a3863985b13ce25989210472b4cab96bea7" &&
  candidateIdentity?.stageVersion==="0.1.4" && candidateIdentity?.shippingVersion==="0.1.3" &&
  candidateIdentity?.shippingUnchanged===true &&
  candidateIdentity?.nativeSha256==="0ed3fb02dce683bf9f645dac5ca024a20a8af57ec7a31d2773f8a17048d49727",
  "candidate source/version/provenance not approved for isolated experiment");
requireThat(!pinned.contract.candidateProvenance,
  "baseline unexpectedly uses a candidate, not the shipping pin");
// Validate the actual candidate binaries at comparison time, not just a
// source-commit string copied into the contract. Both arms must use the
// identical staged process pair, and the pair must match the hash-pinned
// artifacts recorded by the independent stage preparer.
const firstServer=candidate.contract.modes?.legacy?.server?.argv?.[0];
const secondServer=candidate.contract.modes?.vectoripc?.server?.argv?.[0];
const firstClient=candidate.contract.modes?.legacy?.env?.BENCH_MCP_EXE;
const secondClient=candidate.contract.modes?.vectoripc?.env?.BENCH_MCP_EXE;
requireThat(firstServer && firstServer===secondServer && existsSync(firstServer),
  "candidate arms do not reference one existing isolated Task fixture binary");
requireThat(firstClient && firstClient===secondClient && existsSync(firstClient),
  "candidate arms do not reference one existing isolated Task MCP binary");
requireThat(sha(readFileSync(firstServer))===candidateIdentity.fixtureExeSha256 &&
  sha(readFileSync(firstClient))===candidateIdentity.mcpExeSha256,
  "candidate executable drift after isolated binary hash pin");
const pinnedSys=readFileSync(join(ROOT,"crates","vectoripc-sys","Cargo.toml"),"utf8");
requireThat(/^version = "0\.1\.3"$/m.test(pinnedSys),
  "Task shipping sys dependency no longer pinned to 0.1.3");
requireThat(pinned.result.contract.datasetSeed===candidate.result.contract.datasetSeed &&
  JSON.stringify(pinned.contract.workloads)===JSON.stringify(candidate.contract.workloads),
  "not equivalent workload definitions");
requireThat(pinned.result.contract.repetitions===candidate.result.contract.repetitions,
  "repetition mismatch");
const rows=candidate.contract.workloads.map(workload=>{
  const label=workload.label;
  const pL=agg(pinned,"legacy",label).medianOfRepP95Us;
  const pV=agg(pinned,"vectoripc",label).medianOfRepP95Us;
  const cL=agg(candidate,"legacy",label).medianOfRepP95Us;
  const cV=agg(candidate,"vectoripc",label).medianOfRepP95Us;
  const candidateVsPinnedNative=1-cV/pV;
  const candidateVsLegacy=1-cV/cL;
  const legacyControlDrift=cL/pL-1;
  const normalizedGain=1-((cV/cL)/(pV/pL));
  return {label,samplesPerBlock:workload.count,blocksPerMode:pinned.result.contract.repetitions*2,
    pinnedLegacyP95Us:pL,pinnedNativeP95Us:pV,
    candidateLegacyP95Us:cL,candidateNativeP95Us:cV,
    candidateVsPinnedNativeP95ImprovementPct:100*candidateVsPinnedNative,
    candidateVsOwnLegacyP95ImprovementPct:100*candidateVsLegacy,
    controlAdjustedNativeImprovementPct:100*normalizedGain,
    legacyControlDriftPct:100*legacyControlDrift,
    within25PctLegacyControlDrift:Math.abs(legacyControlDrift)<=0.25,
    meets30PctNativeVsLegacyArithmeticOnly:cV/cL<=0.7,
    adoptionCertified:false};
});
const report={
  schema:"task-vectoripc-isolated-candidate-comparison/1",
  verdict:"ISOLATED_CANDIDATE_EXPERIMENT_ONLY_NO_ADOPTION_CERTIFICATION",
  sourceCommit:candidateIdentity.sourceCommit,
  shippingVersion:"0.1.3",candidateVersion:"0.1.4",
  exactFrozenResponseEqualityVerified:false,
  qualification300sAppIdleVerified:false,
  hostedUiVerified:false,
  sourceInputs:{
    pinned:{resultPath:pinnedPath,resultSha256:pinned.fileSha,contractSha256:pinned.contractSha},
    candidate:{resultPath:candidatePath,resultSha256:candidate.fileSha,
      contractSha256:candidate.contractSha,provenance:candidateIdentity}
  },
  methodology:"Independent serialized ABBAx3 or greater in real Task Monitor/AgentAccess headless fixture; same live workload names/params/counts; no frozen sequence or shared sampler across blocks. Native vs legacy each measured in the same candidate/pin build; normalized gain adjusts for drift in legacy controls but is not a causal certainty.",
  workloadResults:rows,
  limits:[
    "A correct normalized response shape is not exact response content equality.",
    "Legacy control drift and sampler volatility may confound cross-stage comparisons.",
    "Preliminary p95 includes Node MCP+Task dispatch overhead; not raw IPC latency.",
    "Official upstream tag/headers/version, full 300s Task engaged qualification, frozen dataset, allocations, saturation, and hosted UI remain release gates."
  ]
};
writeFileSync(out,JSON.stringify(report,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({report:out,sourceCommit:report.sourceCommit,rows,certified:false},null,2));
