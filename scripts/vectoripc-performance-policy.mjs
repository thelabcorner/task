#!/usr/bin/env node
/**
 * Task × VectorIPC performance decision v2.
 *
 * This is a deterministic evaluator, NOT a release certificate. It re-derives
 * percentile metrics from raw timing samples rather than trusting the
 * benchmark's "comparison", "gate30Met", or aggregate pass fields.
 *
 * B1/B3/B4/B7/B8 source, security, packaging and application proofs are
 * independently required. This module cannot approve them.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

export const POLICY_VERSION = "task-vectoripc-performance-acceptance/2";
export const FROZEN_WORKLOADS = Object.freeze({
  status: 30,
  "findProcesses-proc-01": 20,
  "inspectProcess-5119": 20,
  "recentHistory-1": 20,
});
export const POLICY = Object.freeze({
  maxP95RelativeRegression: 0.10,
  maxP95AbsoluteRegressionUs: 250,
  maxP99RelativeRegression: 0.20,
  maxP99AbsoluteRegressionUs: 500,
  minMeaningfulP95Improvement: 0.15,
  minMeaningfullyImprovedWorkloads: 2,
  minReleaseCycles: 5,
  minReleaseSamplesPerModePerWorkload: 1000,
  minCycleConformanceFraction: 0.8,
});
const finite = x => typeof x === "number" && Number.isFinite(x);
const positive = x => finite(x) && x > 0;
const sha = b => createHash("sha256").update(b).digest("hex");
const median = values => {
  if (!values.length || values.some(x => !finite(x))) return null;
  const sorted = [...values].sort((a,b) => a-b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
// Mirrors Get-Pctile in bench-vectoripc-native-parity.ps1 (floor order statistic).
const percentile = (values, p) => {
  if (!values.length || values.some(x => !finite(x) || x < 0)) return null;
  const sorted = [...values].sort((a,b) => a-b);
  return sorted[Math.floor((sorted.length - 1) * p)];
};
const close = (a,b) => positive(a) && positive(b) && Math.abs(a-b) <= Math.max(0.0001, a*1e-7);
const bound = (base, rel, absolute) => base + Math.max(base*rel, absolute);
function assessArm(report, label, mode, expectedSamples, errors) {
  const reps = report?.contract?.repetitions;
  const rows = (report?.runs??[]).filter(x => x.label === label && x.mode === mode);
  const expectedBlocks = reps * 2; // ABBA: twice per arm per cycle.
  if (!Number.isSafeInteger(reps) || reps < 3 || rows.length !== expectedBlocks) {
    errors.push(`${label}/${mode}: expected ${expectedBlocks} ABBA blocks, found ${rows.length}`);
    return null;
  }
  const p95s = [], p99s = [], allLatencies = [], cycles = new Map();
  let samples = 0;
  for (const run of rows) {
    if (run.correct !== true || run.exitCode !== 0 || run.timedOut !== false ||
        run.driverTypedErrorCount !== 0 || run.driverMalformedCount !== 0 ||
        !Array.isArray(run.latenciesUs) || run.latenciesUs.length !== expectedSamples ||
        run.driverSuccessCount !== expectedSamples ||
        (run.driverInvariantFailures && Object.keys(run.driverInvariantFailures).length > 0) ||
        !Number.isSafeInteger(run.cycle) || run.cycle < 1 || run.cycle > reps) {
      errors.push(`${label}/${mode}: invalid block correctness/count/cycle`);
      return null;
    }
    const p95 = percentile(run.latenciesUs,.95), p99 = percentile(run.latenciesUs,.99);
    if (!positive(p95) || !positive(p99)) {
      errors.push(`${label}/${mode}: invalid raw latency samples`);
      return null;
    }
    p95s.push(p95); p99s.push(p99); allLatencies.push(...run.latenciesUs); samples += run.latenciesUs.length;
    if (!cycles.has(run.cycle)) cycles.set(run.cycle,[]);
    cycles.get(run.cycle).push(p95);
  }
  if (cycles.size !== reps || [...cycles.values()].some(xs => xs.length !== 2)) {
    errors.push(`${label}/${mode}: invalid or unpaired ABBA cycle`);
    return null;
  }
  const p95Us = median(p95s), p99Us = median(p99s);
  const agg = (report.aggregates??[]).filter(x=>x.mode===mode&&x.label===label);
  if (agg.length!==1 || !close(p95Us,agg[0].medianOfRepP95Us) ||
      !close(p99Us,agg[0].medianOfRepP99Us)) {
    errors.push(`${label}/${mode}: stored aggregate disagrees with independently recomputed samples`);
    return null;
  }
  return {p95Us,p99Us,pooledP95Us:percentile(allLatencies,.95),
    pooledP99Us:percentile(allLatencies,.99),samples,blocks:rows.length,cycles:Object.fromEntries(
    [...cycles].map(([n,v])=>[n,median(v)])
  )};
}
export function evaluateFrozenPerformance(frozen, {evidenceBound=false, releaseEvidenceVerified=false, expectedSamplesByWorkload=FROZEN_WORKLOADS}={}) {
  const errors=[];
  if (frozen?.schema !== "vectoripc-parity-performance/1" ||
      frozen?.correctnessGatePass !== true ||
      frozen?.crossTransportResponseEqualityVerified !== true ||
      frozen?.contract?.datasetEqualityMode !== "frozen" ||
      !Array.isArray(frozen?.failures) || frozen.failures.length) {
    errors.push("invalid/incorrect frozen exact parity report");
  }
  const labels = Object.keys(FROZEN_WORKLOADS);
  if (Object.keys(expectedSamplesByWorkload).length!==labels.length ||
      !labels.every(label=>Number.isSafeInteger(expectedSamplesByWorkload[label]) && expectedSamplesByWorkload[label]>=20))
    errors.push("unexpected/missing workload sample-count contract");
  const rows = [];
  for (const label of labels) {
    const count=expectedSamplesByWorkload[label];
    if (!Number.isSafeInteger(count) || count<20) continue;
    const legacy=assessArm(frozen,label,"legacy",count,errors);
    const native=assessArm(frozen,label,"vectoripc",count,errors);
    if (!legacy || !native) continue;
    const p95BoundUs = bound(legacy.p95Us,POLICY.maxP95RelativeRegression,POLICY.maxP95AbsoluteRegressionUs);
    const p99BoundUs = bound(legacy.p99Us,POLICY.maxP99RelativeRegression,POLICY.maxP99AbsoluteRegressionUs);
    const p95Noninferior = native.p95Us <= p95BoundUs;
    const p99Noninferior = native.p99Us <= p99BoundUs;
    // The median of 20-sample block p99s is not a release p99. Use pooled
    // measurements for the tail gate once sample size is adequate.
    const pooledP99BoundUs=bound(legacy.pooledP99Us,POLICY.maxP99RelativeRegression,POLICY.maxP99AbsoluteRegressionUs);
    const pooledP99Noninferior=native.pooledP99Us<=pooledP99BoundUs;
    const p95ImprovementPct=(1-native.p95Us/legacy.p95Us)*100;
    const cycles = Object.keys(legacy.cycles).map(c=>{
      const l=legacy.cycles[c],v=native.cycles[c];
      return {cycle:Number(c),legacyP95Us:l,vectoripcP95Us:v,
        withinP95Budget:positive(l)&&positive(v)&&v<=bound(l,POLICY.maxP95RelativeRegression,POLICY.maxP95AbsoluteRegressionUs)};
    });
    rows.push({label,legacyP95Us:legacy.p95Us,vectoripcP95Us:native.p95Us,
      legacyP99Us:legacy.p99Us,vectoripcP99Us:native.p99Us,
      legacyPooledP99Us:legacy.pooledP99Us,vectoripcPooledP99Us:native.pooledP99Us,
      pooledP99BoundUs,pooledP99Noninferior,
      p95BoundUs,p99BoundUs,p95ImprovementPct,
      p95Noninferior,p99Noninferior,
      meaningfulImprovement:p95ImprovementPct>=POLICY.minMeaningfulP95Improvement*100,
      legacy30PctReached:p95ImprovementPct>=30,
      samplesPerMode:legacy.samples,blocksPerMode:legacy.blocks,
      cycleConformanceFraction:cycles.filter(c=>c.withinP95Budget).length/cycles.length,
      cycles});
  }
  const integrityPass = errors.length===0 && rows.length===labels.length &&
    (frozen?.runs??[]).length===labels.length*frozen.contract.repetitions*4;
  const noninferior = integrityPass && rows.every(x=>x.p95Noninferior&&x.p99Noninferior);
  const meaningful = rows.filter(x=>x.meaningfulImprovement).length>=POLICY.minMeaningfullyImprovedWorkloads;
  const cycleStable = rows.every(x=>x.cycleConformanceFraction>=POLICY.minCycleConformanceFraction);
  const enoughSamples = rows.every(x=>x.samplesPerMode>=POLICY.minReleaseSamplesPerModePerWorkload);
  const enoughCycles = Number.isSafeInteger(frozen?.contract?.repetitions) &&
    frozen.contract.repetitions>=POLICY.minReleaseCycles;
  const provisionalPass = noninferior && meaningful;
  // Actual release evidence has to be verified separately; no value inside
  // an untrusted benchmark JSON can self-attest release/quiet-host status.
  const releaseQualityPass = provisionalPass && cycleStable && enoughCycles &&
    enoughSamples && rows.every(x=>x.pooledP99Noninferior) &&
    evidenceBound === true && releaseEvidenceVerified === true;
  const reasons=[
    ...errors,
    ...(!noninferior?["p95/p99 non-inferiority or evidence-integrity requirement unmet"]:[]),
    ...(!meaningful?["fewer than two operations have >=15% p95 improvement"]:[]),
    ...(!cycleStable?["ABBA-cycle stability <80% for at least one operation"]:[]),
    ...(!enoughCycles?["need >=5 independent ABBA cycles"]:[]),
    ...(!enoughSamples?["need >=1000 samples per arm/workload for interpretable pooled p99"]:[]),
    ...(rows.some(x=>!x.pooledP99Noninferior)?["pooled p99 exceeds the non-inferiority envelope"]:[]),
    ...(!evidenceBound?["source/equality proof not independently bound to the Task candidate"]:[]),
    ...(!releaseEvidenceVerified?["release binary, quiet host, p99, CPU, allocation, memory, and load evidence not independently certified"]:[])
  ];
  return {schema:POLICY_VERSION,releaseCertified:false,legacy30PctAllWorkloads:rows.length===labels.length&&rows.every(x=>x.legacy30PctReached),
    integrityPass,noninferior,meaningful,cycleStable,enoughCycles,enoughSamples,
    provisionalPass,releaseQualityPass,reasons,workloads:rows,
    scope:"Frozen headless benchmark assessment only; independent upstream/security/packaging/in-app gates remain mandatory"};
}
export function evaluateLiveDiagnostics(live) {
  const notes=[],comparisons=[];
  const reps=live?.contract?.repetitions;
  const labels=[...new Set((live?.runs??[]).map(r=>r.label))];
  let valid=live?.schema==="vectoripc-parity-performance/1" &&
    live?.correctnessGatePass===true &&
    live?.crossTransportResponseEqualityVerified===false &&
    live?.contract?.datasetEqualityMode==="normalized" &&
    Array.isArray(live?.failures) && live.failures.length===0 &&
    Number.isSafeInteger(reps) && reps>=3 &&
    labels.length>0 && labels.length<=8 &&
    live.runs.length===labels.length*reps*4;
  if (valid) for (const label of labels) {
    const pairs={};
    for (const mode of ["legacy","vectoripc"]) {
      const runs=live.runs.filter(r=>r.label===label&&r.mode===mode);
      const count=runs[0]?.driverSuccessCount;
      if(runs.length!==reps*2 || !Number.isSafeInteger(count) || count<20 ||
        runs.some(r=>r.correct!==true||r.exitCode!==0||r.timedOut!==false ||
          r.parityClaim!=="conformance-only" ||
          !Array.isArray(r.volatileFieldsNormalized)||r.volatileFieldsNormalized.length===0 ||
          r.driverTypedErrorCount!==0||r.driverMalformedCount!==0 ||
          (r.driverInvariantFailures&&Object.keys(r.driverInvariantFailures).length>0) ||
          !Array.isArray(r.latenciesUs)||r.latenciesUs.length!==count ||
          r.driverSuccessCount!==count||!Number.isSafeInteger(r.cycle)||
          r.cycle<1||r.cycle>reps ||
          r.latenciesUs.some(x=>!positive(x)))) {valid=false;break;}
      const cycles=new Map();
      for(const r of runs) cycles.set(r.cycle,(cycles.get(r.cycle)??0)+1);
      if(cycles.size!==reps || [...cycles.values()].some(n=>n!==2)){
        valid=false;break;
      }
      const value=median(runs.map(r=>percentile(r.latenciesUs,.95)));
      const aggs=(live.aggregates??[]).filter(a=>a.label===label&&a.mode===mode);
      if(aggs.length!==1||!close(value,aggs[0].medianOfRepP95Us)){
        valid=false;break;
      }
      pairs[mode]=value;
    }
    if(!valid)break;
    comparisons.push({label,legacyP95Us:pairs.legacy,vectoripcP95Us:pairs.vectoripc,
      p95ImprovementPct:100*(1-pairs.vectoripc/pairs.legacy)});
  }
  if(!valid)notes.push("live normalized run has invalid raw samples, ABBA cycles, aggregates or a false equality claim");
  return {valid,comparisons:valid?comparisons:[],notes,
    scope:"Live workload diagnostics; volatile snapshots are not exact-response equality"};
}
export function evaluateVectoripcPerformance({frozen,live,evidenceBound=false,releaseEvidenceVerified=false,expectedSamplesByWorkload=FROZEN_WORKLOADS}) {
  const frozenDecision=evaluateFrozenPerformance(frozen,{evidenceBound,releaseEvidenceVerified,expectedSamplesByWorkload});
  const liveDecision=evaluateLiveDiagnostics(live);
  return {schema:POLICY_VERSION,verdict:frozenDecision.releaseQualityPass&&liveDecision.valid
      ?"READY_FOR_INDEPENDENT_B6_REVIEW":"NOT_PERFORMANCE_RELEASE_CERTIFIED",
    policy:POLICY,performanceReleaseGatePass:frozenDecision.releaseQualityPass&&liveDecision.valid,
    frozen:frozenDecision,live:liveDecision};
}
function option(args,name,required=true) {
  const i=args.indexOf(name);
  if (i<0) {if(required)throw Error(`missing ${name}`);return null;}
  if(!args[i+1]||args[i+1].startsWith("--"))throw Error(`missing value for ${name}`);
  return resolve(args[i+1]);
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args=process.argv.slice(2), frozenPath=option(args,"--frozen"),livePath=option(args,"--live"),out=option(args,"--out");
    if (existsSync(out))throw Error("refusing to overwrite performance decision");
    const fb=readFileSync(frozenPath),lb=readFileSync(livePath);
    const frozen=JSON.parse(fb), live=JSON.parse(lb);
    let expectedSamplesByWorkload=FROZEN_WORKLOADS;
    const contractPath=option(args,"--contract",false);
    if (contractPath) {
      const raw=readFileSync(contractPath);
      if (sha(raw)!==frozen?.contract?.sha256) throw Error("contract digest mismatches benchmark report");
      const contract=JSON.parse(raw);
      const counts={};
      for (const label of Object.keys(FROZEN_WORKLOADS)) {
        const matched=(contract.workloads??[]).filter(w=>w.label===label);
        if (matched.length!==1 || !Number.isSafeInteger(matched[0].count) ||
            matched[0].count<20 || matched[0].params?.benchEquality!=="frozen" ||
            matched[0].params?.benchExpectedDigests?.length!==matched[0].count ||
            new Set(matched[0].params.benchExpectedDigests).size!==1)
          throw Error("invalid frozen workload oracle count or digest for "+label);
        counts[label]=matched[0].count;
      }
      expectedSamplesByWorkload=counts;
    }
    const result=evaluateVectoripcPerformance({frozen,live,expectedSamplesByWorkload});
    result.inputs={frozenSha256:sha(fb),liveSha256:sha(lb),
      policySourceSha256:sha(readFileSync(fileURLToPath(import.meta.url)))};
    writeFileSync(out,JSON.stringify(result,null,2)+"\n",{flag:"wx"});
    console.log(JSON.stringify({report:out,verdict:result.verdict,provisionalPass:result.frozen.provisionalPass,
      legacy30PctAllWorkloads:result.frozen.legacy30PctAllWorkloads,
      samplesAdequate:result.frozen.enoughSamples,integrityPass:result.frozen.integrityPass},null,2));
  } catch(e){console.error(String(e));process.exitCode=1;}
}
