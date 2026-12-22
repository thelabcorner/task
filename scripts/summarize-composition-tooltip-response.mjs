// Independently replay diagnostic-only WebView2 tooltip response with/without
// Chromium trace. Evidence is sanitized numeric DOM/frame-callback timings,
// not GPU-present pixels, hardware input or a causal tracer cost estimate.
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {resolve,join} from "node:path";
import {fileURLToPath} from "node:url";
import {
  summarizeTooltipRows,qualifyTooltipTraceWindows,
  TOOLTIP_SOURCE,
} from "./composition-tooltip-response.mjs";

const STAGES=["no-trace-a","trace-a","trace-b","no-trace-b"];
const ROW_KEYS=new Set([
  "seq","matchesTarget","visible","domChanged","rafObserved","rafMs",
  "eventToDomMs","captureToDocumentBubbleMs",
]);
const close=(a,b)=>Math.abs(a-b)<=.001;
const equalSummary=(got,expected)=>{
  assert.equal(got.source,TOOLTIP_SOURCE);
  assert.equal(got.deliveredPointerEvents,expected.deliveredPointerEvents);
  for(const field of [
    "targetCanvasEvents","visibleTooltipEvents","changedTooltipEvents",
    "invisibleOrUnchanged","eventTimestampQualified","nextRafObserved",
  ])assert.equal(got[field],expected[field],
    "Saved tooltip response count differs from actual DOM event source");
  for(const name of [
    "captureToDomMs","eventToDomMs","captureToNextRafMs",
  ]){
    assert.equal(got[name].count,expected[name].count);
    for(const field of ["p50Ms","p95Ms","p99Ms","maxMs"])
      assert(close(got[name][field],expected[name][field]),
        "Saved "+name+" percentile disagrees with actual browser event records");
  }
};
function verifyOneRun({report,windows},index){
  assert(report?.passed===true&&report.profileCleaned===true&&
    !report.error,"Unfinished or dirty diagnostic host");
  const q=report.tooltipResponseQualification;
  assert(q?.passed===true&&q.source===TOOLTIP_SOURCE&&
    Array.isArray(q.phases)&&q.phases.length===4,
  "Missing qualified WebView2 tooltip response source");
  assert(Array.isArray(windows)&&windows.length===4,
    "Missing four preserved ABBA response windows");
  const pixel=q.pixelWitness??null;
  if(pixel!==null){
    assert(pixel.passed===true&&pixel.captures>=2&&
      pixel.screenshotsPersisted===false&&
      pixel.physicalMonitorPresentationQualified===false,
    "Unqualified compositor screenshot pixel witness");
  }
  const independent=windows.map((window,i)=>{
    assert(window?.stage===STAGES[i]&&q.phases[i].stage===STAGES[i]&&
      window.tracing===(i===1||i===2),
    "Saved trace condition or ABBA order mismatched source");
    assert(Array.isArray(window.rows)&&window.rows.length<=260,
      "Missing bounded numeric tooltip event source");
    for(const row of window.rows){
      assert(Object.keys(row).every(key=>ROW_KEYS.has(key)),
        "Tooltip source stores private content/position or unknown fields");
      assert(Object.values(row).every(value=>value===null||
        typeof value==="number"||typeof value==="boolean"),
      "Tooltip source contains unexpected private payload");
    }
    const independentlyReplayed=summarizeTooltipRows(window.rows);
    equalSummary(window.summary,independentlyReplayed);
    equalSummary(q.phases[i].summary,independentlyReplayed);
    assert(q.phases[i].tracing===window.tracing&&
      q.phases[i].traceBytes===window.traceBytes,
      "Report source claims a different trace condition");
    assert(Number.isInteger(window.nativeAttributionCalls)&&
      window.nativeAttributionCalls>0,
      "Live native Composition acquisition was not active");
    assert(Number.isFinite(window.wallMs)&&window.wallMs>0,
      "Absent real mouse traversal duration");
    return {
      stage:window.stage,tracing:window.tracing,summary:independentlyReplayed,
      wallMs:window.wallMs,traceBytes:window.traceBytes,
      nativeAttributionCalls:window.nativeAttributionCalls,
    };
  });
  const qualified=qualifyTooltipTraceWindows(independent);
  assert(qualified.eventCount===q.eventCount,
    "Saved total input event count differs from raw pointer records");
  for(const metric of Object.keys(qualified.traceOverheadEvidence.estimates)){
    const got=q.traceOverheadEvidence.estimates[metric];
    const expected=qualified.traceOverheadEvidence.estimates[metric];
    for(const key of [
      "untracedMeanOfP95Ms","tracedMeanOfP95Ms","observedDifferenceMs",
    ])assert(close(got[key],expected[key]),
      "Saved ABBA traced/untraced contrast differs from raw source");
  }
  return {
    run:index+1,startedAt:report.startedAt,finishedAt:report.finishedAt,
    pointerEvents:qualified.eventCount,
    source:TOOLTIP_SOURCE,
    stages:independent.map(p=>({
      stage:p.stage,tracing:p.tracing,
      delivered:p.summary.targetCanvasEvents,
      visuallyVisibleDom:p.summary.visibleTooltipEvents,
      domChanged:p.summary.changedTooltipEvents,
      eventToDomP95Ms:p.summary.eventToDomMs.p95Ms,
      dispatchToDomP95Ms:p.summary.captureToDomMs.p95Ms,
      nextAnimationCallbackP95Ms:p.summary.captureToNextRafMs.p95Ms,
      traceBytes:p.traceBytes,
    })),
    p95Effects:qualified.traceOverheadEvidence.estimates,
    causalTracerCostQualified:false,
    pixelWitnessAvailable:pixel!==null,
    pixelWitness:pixel?{
      captures:pixel.captures,
      source:pixel.source,
      physicalMonitorPresentationQualified:false,
      screenshotBytesPreserved:false,
      independentlyReplayableFromSavedEvidence:false,
    }:null,
  };
}
export function summarizeTooltipTraceRuns(runs){
  assert(Array.isArray(runs)&&runs.length>=2&&runs.length<=12,
    "Require at least two preserved independent WebView2 tooltip runs");
  const verified=runs.map(verifyOneRun);
  const metrics=["captureToDomMs","eventToDomMs","captureToNextRafMs"];
  const contrasts={};
  for(const metric of metrics){
    const differences=verified.map(run=>
      run.p95Effects[metric].observedDifferenceMs);
    contrasts[metric]={
      perRunObservedP95DifferencesMs:differences,
      minimumMs:Math.min(...differences),
      maximumMs:Math.max(...differences),
      positiveRuns:differences.filter(x=>x>0).length,
      negativeRuns:differences.filter(x=>x<0).length,
      zeroRuns:differences.filter(x=>x===0).length,
      causalEffectQualified:false,
    };
  }
  return {
    schema:"task-composition-tooltip-chromium-trace-abba-v1",
    runCount:verified.length,
    totalPointerEvents:verified.reduce((n,r)=>n+r.pointerEvents,0),
    runs:verified,
    pixelWitnessRuns:verified.filter(run=>run.pixelWitnessAvailable).length,
    traceOverheadObservedContrasts:contrasts,
    source:TOOLTIP_SOURCE,
    boundary:
      "The measured DOM mutation is synchronous TASK tooltip response at the " +
      "document bubble phase, not a presented image. The first rAF runs before " +
      "a browser paint and is not a screen refresh measurement. Browser " +
      "Event.timeStamp is not physical input latency. Tracing contrast is " +
      "short ABBA observational with Chromium/CDP load and order effects.",
    matchedPhysicalPresentationQualified:false,
    causalTracerOverheadQualified:false,
    releaseGate:"OPEN: physical tooltip pixel presentation, installed-app " +
      "comparative p95, randomized matched trace-overhead and 24/72-hour QA.",
  };
}

const invoked=process.argv[1]&&resolve(process.argv[1])===
  fileURLToPath(import.meta.url);
if(invoked){
  const root=resolve("artifacts/resource-composition-tooltip-response");
  const names=["run-01","run-02","run-03"];
  const runs=await Promise.all(names.map(async name=>{
    const dir=join(root,name);
    return {
      report:JSON.parse(await readFile(join(dir,"report.json"),"utf8")),
      windows:await Promise.all(STAGES.map(async stage=>
        JSON.parse(await readFile(join(dir,"tooltip-"+stage+".json"),"utf8")))),
    };
  }));
  const q=summarizeTooltipTraceRuns(runs);
  const path=join(root,"qualification-summary.json");
  await writeFile(path,JSON.stringify(q,null,2)+"\n");
  console.log(JSON.stringify({
    runs:q.runCount,events:q.totalPointerEvents,
    tracerEventToDomDifferences:
      q.traceOverheadObservedContrasts.eventToDomMs.perRunObservedP95DifferencesMs,
    path,physicalFrameGate:q.matchedPhysicalPresentationQualified,
  },null,2));
}
