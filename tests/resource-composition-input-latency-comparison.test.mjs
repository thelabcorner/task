import {test} from "node:test";
import assert from "node:assert/strict";
import {summarizeCompositionInputLatencyRuns} from
  "../scripts/summarize-composition-input-latency.mjs";
import {INPUT_PRESENT_SOURCE} from
  "../scripts/composition-event-to-presentation.mjs";

const STAGES=["total-control-a","composition-a",
  "composition-b","total-control-b"];
const birth="134406489502975622";
const source="renderer/777/42";
const records=()=>Array.from({length:100},(_,i)=>({
  generatedUs:1e9+i*50000,terminatedUs:1e9+i*50000+12000,
  durationMs:12,presentedStage:"SubmitCompositorFrameToPresentationCompositorFrame",
  inputToSubmitMs:2,submitToFeedbackMs:10,
  feedbackToEventTerminationMs:0,
}));
const makeRun=()=> {
  const phases=STAGES.map((stage,i)=>({
    stage,active:i===1||i===2,streamId:source,
    role:"renderer",pid:777,threadId:42,totalMouseEvents:100,
    totalPresented:i===1||i===2?100:0,
    totalTerminatedWithoutPresentation:i===1||i===2?0:100,
    totalUnknownDisposition:0,exactStreamMouseEvents:100,
    exactStreamPresented:i===1||i===2?100:0,
    sourceState:i===1||i===2?
      "qualified-input-to-reported-presentation":
      "insufficient-feedback-not-zero",
    p50Ms:i===1||i===2?12:null,
    p95Ms:i===1||i===2?12:null,
    p99Ms:i===1||i===2?12:null,
    maxMs:i===1||i===2?12:null,
    inputToSubmitP95Ms:i===1||i===2?2:null,
    submitToFeedbackP95Ms:i===1||i===2?10:null,
  }));
  return {
    report:{
      passed:true,profileCleaned:true,
      startedAt:"2026-12-02T01:00:00Z",
      finishedAt:"2026-12-02T01:01:00Z",
      inputLatencyQualification:{
        passed:true,source:INPUT_PRESENT_SOURCE,
        selectedStream:source,
        rendererBirthFiletime:birth,
        matchedControlPresentationSourceQualified:false,
        matchedControlEffectQualified:false,
        phases,
      },
    },
    windows:STAGES.map((stage,i)=>({
      stage,
      beforeBirth:[{pid:777,birthFiletime:birth}],
      afterBirth:[{pid:777,birthFiletime:birth}],
      inputPresentation:{
        stage,source:INPUT_PRESENT_SOURCE,malformed:0,
        unknownPids:[],otherRole:0,mouseEvents:100,
        mousePresented:i===1||i===2?100:0,
        mouseTerminatedWithoutPresentation:i===1||i===2?0:100,
        mouseUnknownDisposition:0,
        streams:[{streamId:source,matchedMouseInputs:100,
          presentedCount:i===1||i===2?100:0,
          presentedInputs:i===1||i===2?records():[]}],
      },
    })),
  };
};
test("retains unmeasured Total controls while verifying real active-phase source percentiles",()=>{
  const summary=summarizeCompositionInputLatencyRuns([makeRun(),makeRun()]);
  assert.equal(summary.runCount,2);
  assert.equal(summary.compositionInputEvents,400);
  assert.equal(summary.qualifiedCompositionPresentations,400);
  assert.equal(summary.runs[0].rendererBirthFiletime,birth);
  assert.equal(summary.runs[0].phases[0].latency,null);
  assert.equal(summary.runs[0].phases[0].sourceState,
    "insufficient-feedback-not-zero");
  assert.equal(summary.runs[0].phases[1].latency.p95Ms,12);
  assert.equal(summary.runs[0].phases[1].breakdown.inputToSubmitP95Ms,2);
  assert.equal(summary.runs[0].phases[1].breakdown.submitToFeedbackP95Ms,10);
  assert.match(summary.releaseGate,/OPEN/);
});
test("mismatched raw event percentile cannot be promoted into accepted source report",()=>{
  const good=makeRun(),bad=makeRun();
  bad.report.inputLatencyQualification.phases[1].p99Ms=0;
  assert.throws(()=>summarizeCompositionInputLatencyRuns([good,bad]),
    /percentile disagrees/);
});
test("changed renderer generation during a window rejects comparison",()=>{
  const good=makeRun(),bad=makeRun();
  bad.windows[2].afterBirth[0].birthFiletime="134406489502975623";
  assert.throws(()=>summarizeCompositionInputLatencyRuns([good,bad]),
    /recycled during/);
});
test("misidentified event source or incomplete native diagnostic is rejected",()=>{
  const bad=makeRun();bad.windows[2].inputPresentation.source="JS rAF";
  assert.throws(()=>summarizeCompositionInputLatencyRuns([makeRun(),bad]),
    /Missing exact native Chromium EventLatency source/);
  const broken=makeRun();broken.report.profileCleaned=false;
  assert.throws(()=>summarizeCompositionInputLatencyRuns([makeRun(),broken]),
    /Incomplete native host\/profile/);
});
test("Total missing feedback must not become numeric p95/p99 zero",()=>{
  const bad=makeRun();bad.report.inputLatencyQualification.phases[0].p95Ms=0;
  assert.throws(()=>summarizeCompositionInputLatencyRuns([makeRun(),bad]),
    /Unmeasured Total input cannot masquerade/);
});
test("timing decomposition must match exact per-event parent interval",()=>{
  const bad=makeRun();
  bad.windows[1].inputPresentation.streams[0].presentedInputs[0].
    submitToFeedbackMs=4;
  assert.throws(()=>summarizeCompositionInputLatencyRuns([makeRun(),bad]),
    /Submitted-frame stage boundaries do not reconcile/);
});
test("historical input source without stage decomposition is explicitly unavailable",()=>{
  const old=makeRun();
  for(const s of old.windows){
    for(const stream of s.inputPresentation.streams){
      for(const item of stream.presentedInputs){
        delete item.inputToSubmitMs;
        delete item.submitToFeedbackMs;
        delete item.feedbackToEventTerminationMs;
      }
    }
  }
  for(const phase of old.report.inputLatencyQualification.phases){
    delete phase.inputToSubmitP95Ms;
    delete phase.submitToFeedbackP95Ms;
  }
  const result=summarizeCompositionInputLatencyRuns([old,makeRun()]);
  assert.equal(result.runs[0].phases[1].breakdown.available,false);
  assert.equal(result.runs[1].phases[1].breakdown.available,true);
});
