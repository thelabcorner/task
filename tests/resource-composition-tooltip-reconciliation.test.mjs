import {test} from "node:test";
import assert from "node:assert/strict";
import {
  summarizeTooltipTraceRuns,
} from "../scripts/summarize-composition-tooltip-response.mjs";
import {
  summarizeTooltipRows,qualifyTooltipTraceWindows,TOOLTIP_SOURCE,
} from "../scripts/composition-tooltip-response.mjs";

const stages=["no-trace-a","trace-a","trace-b","no-trace-b"];
const fixture=()=>{
  const windows=stages.map((stage,i)=>{
    const tracing=i===1||i===2;
    const rows=Array.from({length:240},(_,seq)=>({
      seq,matchesTarget:true,
      visible:true,domChanged:true,
      rafObserved:true,rafMs:tracing?16:12,
      eventToDomMs:tracing?15:13,
      captureToDocumentBubbleMs:.3,
    }));
    return {
      stage,tracing,summary:summarizeTooltipRows(rows),
      traceBytes:tracing?10*1024*1024:null,
      wallMs:5900,nativeAttributionCalls:5,rows,
    };
  });
  const q=qualifyTooltipTraceWindows(windows);
  return {
    windows,
    report:{
      passed:true,profileCleaned:true,
      startedAt:"2026-12-01T20:00:00Z",
      finishedAt:"2026-12-01T20:01:00Z",
      tooltipResponseQualification:q,
    },
  };
};

test("replays two independently accepted ABBA Windows runs from per-input numeric timing evidence",()=>{
  const q=summarizeTooltipTraceRuns([fixture(),fixture()]);
  assert.equal(q.runCount,2);
  assert.equal(q.totalPointerEvents,1920);
  assert.equal(q.causalTracerOverheadQualified,false);
  assert.equal(q.matchedPhysicalPresentationQualified,false);
  assert.equal(q.runs[0].stages[0].delivered,240);
  assert.equal(q.runs[0].stages[0].traceBytes,null);
  assert.equal(q.runs[0].stages[1].traceBytes,10*1024*1024);
  assert.equal(q.runs[0].stages[1].eventToDomP95Ms,15);
  assert.equal(q.traceOverheadObservedContrasts.eventToDomMs.positiveRuns,2);
  assert.match(q.boundary,/before a browser paint/);
});
test("persists no tooltip strings, mouse locations or private source fields",()=>{
  const bad=fixture();bad.windows[0].rows[0].tooltipText="private process label";
  assert.throws(()=>summarizeTooltipTraceRuns([fixture(),bad]),
    /private content\/position/);
  const other=fixture();other.windows[1].rows[0].x=245;
  assert.throws(()=>summarizeTooltipTraceRuns([fixture(),other]),
    /private content\/position/);
});
test("saved percentile tampering is rejected against exact captured inputs",()=>{
  const bad=fixture();
  bad.windows[2].summary.eventToDomMs.p95Ms=999;
  assert.throws(()=>summarizeTooltipTraceRuns([fixture(),bad]),
    /percentile disagrees/);
});
test("incomplete run, missing profile cleanup or invalid native acquisition fail closed",()=>{
  const bad=fixture();bad.report.profileCleaned=false;
  assert.throws(()=>summarizeTooltipTraceRuns([fixture(),bad]),
    /Unfinished or dirty/);
  const noCalls=fixture();noCalls.windows[2].nativeAttributionCalls=0;
  assert.throws(()=>summarizeTooltipTraceRuns([fixture(),noCalls]),
    /Live native Composition/);
});
test("tracer cannot be silently enabled in an untraced control",()=>{
  const bad=fixture();bad.windows[0].traceBytes=500;
  assert.throws(()=>summarizeTooltipTraceRuns([fixture(),bad]),
    /different trace condition|Untraced control was accidentally recorded/);
});
test("raw numeric input events cannot be fabricated after the report",()=>{
  const bad=fixture();bad.windows[1].rows.pop();
  assert.throws(()=>summarizeTooltipTraceRuns([fixture(),bad]),
    /response count differs|240 !== 239/);
});
test("report cannot misrepresent source or accidentally claim causal trace overhead",()=>{
  const bad=fixture();bad.report.tooltipResponseQualification.source="JavaScript paint";
  assert.throws(()=>summarizeTooltipTraceRuns([fixture(),bad]),
    /Missing qualified WebView2 tooltip response/);
});
test("source runner evidence must be >=2 independent complete acquisitions",()=>{
  assert.throws(()=>summarizeTooltipTraceRuns([fixture()]),
    /at least two preserved/);
});

test("compositor screenshot pixel witness is separately reported and never upgraded to physical scanout",()=>{
  const a=fixture(),b=fixture();
  b.report.tooltipResponseQualification.pixelWitness={
    passed:true,captures:2,
    source:"Actual test-owned WebView2 CDP tooltip element screenshot pixel change after two distinct pointer responses",
    screenshotsPersisted:false,physicalMonitorPresentationQualified:false,
  };
  const q=summarizeTooltipTraceRuns([a,b]);
  assert.equal(q.pixelWitnessRuns,1);
  assert.equal(q.runs[0].pixelWitnessAvailable,false);
  assert.equal(q.runs[1].pixelWitnessAvailable,true);
  assert.equal(q.runs[1].pixelWitness.independentlyReplayableFromSavedEvidence,false);
  assert.equal(q.matchedPhysicalPresentationQualified,false);
  b.report.tooltipResponseQualification.pixelWitness.screenshotsPersisted=true;
  assert.throws(()=>summarizeTooltipTraceRuns([a,b]),
    /Unqualified compositor screenshot pixel witness/);
});
