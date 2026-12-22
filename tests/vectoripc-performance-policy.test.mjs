import test from "node:test";
import assert from "node:assert/strict";
import {
  POLICY_VERSION, FROZEN_WORKLOADS,
  evaluateFrozenPerformance, evaluateLiveDiagnostics,
  evaluateVectoripcPerformance
} from "../scripts/vectoripc-performance-policy.mjs";

const median = xs => {const a=[...xs].sort((a,b)=>a-b);const m=a.length>>1;return a.length%2?a[m]:(a[m-1]+a[m])/2;};
const quantile = (xs,p) => [...xs].sort((a,b)=>a-b)[Math.floor((xs.length-1)*p)];
function makeReport({nativeFor=()=>800,legacyFor=()=>1000,reps=3,counts=FROZEN_WORKLOADS}={}) {
  const runs=[],aggregates=[];
  for (const [label,n] of Object.entries(counts)) {
    for (const mode of ["legacy","vectoripc"]) {
      const arm=[];
      for (let cycle=1;cycle<=reps;cycle++)for(let duplicate=0;duplicate<2;duplicate++) {
        const us=(mode==="legacy"?legacyFor:nativeFor)(label,cycle,duplicate);
        const latenciesUs=Array.isArray(us)?us:Array(n).fill(us);
        const r={label,mode,cycle,latenciesUs,driverSuccessCount:n,
          driverMalformedCount:0,driverTypedErrorCount:0,
          driverInvariantFailures:{},correct:true,exitCode:0,timedOut:false};
        runs.push(r);arm.push(r);
      }
      aggregates.push({label,mode,
        medianOfRepP95Us:median(arm.map(r=>quantile(r.latenciesUs,.95))),
        medianOfRepP99Us:median(arm.map(r=>quantile(r.latenciesUs,.99)))});
    }
  }
  return {schema:"vectoripc-parity-performance/1",correctnessGatePass:true,
    crossTransportResponseEqualityVerified:true,failures:[],
    contract:{repetitions:reps,datasetEqualityMode:"frozen"},runs,aggregates,
    comparison:Object.keys(FROZEN_WORKLOADS).map(label=>({label,gate30Met:true,p95ImprovementPct:99}))};
}
test("30% on every operation is not required when two operations improve and the remainder are noninferior",()=>{
  const r=makeReport({nativeFor:label=>label==="status"||label==="inspectProcess-5119"?800:1010});
  const d=evaluateFrozenPerformance(r);
  assert.equal(d.schema,POLICY_VERSION);
  assert.equal(d.integrityPass,true);
  assert.equal(d.provisionalPass,true);
  assert.equal(d.legacy30PctAllWorkloads,false);
  assert.equal(d.releaseQualityPass,false);
  assert.equal(d.enoughSamples,false);
});
test("forged comparison gate30Met and supplied aggregates cannot override raw timing",()=>{
  const r=makeReport();
  r.aggregates.find(x=>x.mode==="vectoripc"&&x.label==="status").medianOfRepP95Us=10;
  const d=evaluateFrozenPerformance(r);
  assert.equal(d.integrityPass,false);
  assert.equal(d.provisionalPass,false);
  assert.match(d.reasons.join(" "),/disagrees/);
});
test("one severe p95 regression blocks provisional adoption despite other improvements",()=>{
  const r=makeReport({nativeFor:label=>label==="findProcesses-proc-01"?1400:800});
  const d=evaluateFrozenPerformance(r);
  assert.equal(d.integrityPass,true);
  assert.equal(d.noninferior,false);
  assert.equal(d.provisionalPass,false);
  assert.equal(d.workloads.find(x=>x.label==="findProcesses-proc-01").p95Noninferior,false);
});
test("p99 regression blocks even if p95 improves",()=>{
  const r=makeReport({nativeFor:(label)=>{
    if(label!=="status")return 800;
    // With 30 measurements p95 is index 27; p99 is index 28.
    return [...Array(28).fill(800),5000,5000];
  }});
  const d=evaluateFrozenPerformance(r);
  const status=d.workloads.find(x=>x.label==="status");
  assert.equal(status.p95Noninferior,true);
  assert.equal(status.p99Noninferior,false);
  assert.equal(d.provisionalPass,false);
});
test("pooled p99 catches a rare tail that per-block 20-sample p99 misses",()=>{
  const r=makeReport({nativeFor:(label)=>{
    const n=FROZEN_WORKLOADS[label];
    return label==="status" ? [...Array(n-1).fill(800),10000] : 800;
  }});
  const d=evaluateFrozenPerformance(r);
  const status=d.workloads.find(x=>x.label==="status");
  assert.equal(status.p99Noninferior,true,"short-block p99 does not see the one tail sample");
  assert.equal(status.pooledP99Noninferior,false,"pooling reveals the real tail");
  assert.equal(d.releaseQualityPass,false);
});
test("synthetic boolean success with malformed rows or cycles fails evidence integrity",()=>{
  const r=makeReport();
  r.runs.find(x=>x.mode==="vectoripc").cycle=99;
  assert.equal(evaluateFrozenPerformance(r).integrityPass,false);
  const r2=makeReport();
  r2.runs[0].driverTypedErrorCount=1;
  assert.equal(evaluateFrozenPerformance(r2).integrityPass,false);
});
test("five repetitions alone do not conjure production p99 or independently verified source",()=>{
  const r=makeReport({reps:5});
  const d=evaluateFrozenPerformance(r,{evidenceBound:true,releaseEvidenceVerified:true});
  assert.equal(d.enoughCycles,true);
  assert.equal(d.enoughSamples,false);
  assert.equal(d.releaseQualityPass,false);
});
test("release-sized paired raw samples require external evidence before qualification",()=>{
  const counts=Object.fromEntries(Object.keys(FROZEN_WORKLOADS).map(label=>[label,100]));
  const r=makeReport({reps:5,counts});
  const untrusted=evaluateFrozenPerformance(r,{expectedSamplesByWorkload:counts,evidenceBound:true});
  assert.equal(untrusted.integrityPass,true);
  assert.equal(untrusted.enoughCycles,true);
  assert.equal(untrusted.enoughSamples,true);
  assert.equal(untrusted.cycleStable,true);
  assert.equal(untrusted.releaseQualityPass,false,"report cannot self-certify a release build");
  const independentlyVerified=evaluateFrozenPerformance(r,{
    expectedSamplesByWorkload:counts,evidenceBound:true,releaseEvidenceVerified:true});
  assert.equal(independentlyVerified.releaseQualityPass,true,
    "pure evaluator may qualify only after a separate trusted evidence verifier attests release conditions");
  assert.equal(evaluateFrozenPerformance(r).integrityPass,false,
    "100-sample blocks must not masquerade as the historical 20/30-sample pinned contract");
});
function makeLiveReport() {
  const report=makeReport();
  report.runs=report.runs.filter(r=>["status","findProcesses-proc-01"].includes(r.label));
  report.aggregates=report.aggregates.filter(r=>["status","findProcesses-proc-01"].includes(r.label));
  report.contract.datasetEqualityMode="normalized";
  report.crossTransportResponseEqualityVerified=false;
  for(const r of report.runs){
    r.parityClaim="conformance-only";
    r.volatileFieldsNormalized=["capturedAt","sequence"];
  }
  return report;
}
test("a normalised live report is not permitted to assert exact cross-transport equality",()=>{
  const live=makeLiveReport();
  assert.equal(evaluateLiveDiagnostics(live).valid,true);
  live.crossTransportResponseEqualityVerified=true;
  assert.equal(evaluateLiveDiagnostics(live).valid,false);
});
test("live normalized timing is independently validated against raw samples and cycle counts",()=>{
  const live=makeLiveReport();
  assert.equal(evaluateLiveDiagnostics(live).valid,true);
  live.comparison=[{label:"status",p95ImprovementPct:99}];
  assert.ok(Math.abs(evaluateLiveDiagnostics(live).comparisons[0].p95ImprovementPct-20)<1e-9);
  live.runs[0].latenciesUs[0]=NaN;
  assert.equal(evaluateLiveDiagnostics(live).valid,false);
});
test("aggregate decision remains non-certifying despite valid exploratory inputs",()=>{
  const live=makeLiveReport();
  const d=evaluateVectoripcPerformance({frozen:makeReport(),live});
  assert.equal(d.frozen.provisionalPass,true);
  assert.equal(d.live.valid,true);
  assert.equal(d.performanceReleaseGatePass,false);
  assert.equal(d.verdict,"NOT_PERFORMANCE_RELEASE_CERTIFIED");
});
