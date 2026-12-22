// Derivative, read-only qualification of independent real Windows WebView2
// EventLatency -> compositor presentation feedback runs. Source traces hold
// only explicitly whitelisted numeric timestamps and event classifications.
// A Total-mode source gap is NULL, not a 0-ms input-to-visible-frame sample.
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {
  INPUT_PRESENT_SOURCE,
} from "./composition-event-to-presentation.mjs";
import {qualifyPresentationRendererBirth} from "./composition-submit-presentation.mjs";

const STAGES=["total-control-a","composition-a",
  "composition-b","total-control-b"];
const nearest=(arr,p)=>{
  const sorted=[...arr].sort((a,b)=>a-b);
  assert(sorted.length>0,"Cannot derive percentile from absent feedback");
  return +sorted[Math.ceil(p*sorted.length)-1].toFixed(3);
};
function checkQuantiles(records,phase){
  const list=records.map(e=>e.durationMs);
  assert(list.length===phase.exactStreamPresented&&
    list.length>=60,
  "Qualified source lacks 60 matched input-to-presentation records");
  for(const sample of records){
    assert(Number.isSafeInteger(sample.generatedUs)&&sample.generatedUs>0&&
      Number.isSafeInteger(sample.terminatedUs)&&
      sample.terminatedUs>sample.generatedUs&&
      Number.isFinite(sample.durationMs)&&sample.durationMs>0,
    "Bad per-event Chromium input timing source");
    assert(Math.abs((sample.terminatedUs-sample.generatedUs)/1000-
      sample.durationMs)<=.001,
    "Input presentation latency disagrees with source timestamps");
  }
  for(const [key,p] of [["p50Ms",.5],["p95Ms",.95],["p99Ms",.99]]){
    assert.equal(phase[key],nearest(list,p),
      "Saved input latency percentile disagrees with actual source events");
  }
  const decomposed=records.every(e=>Number.isFinite(e.inputToSubmitMs)&&
    Number.isFinite(e.submitToFeedbackMs)&&
    Number.isFinite(e.feedbackToEventTerminationMs));
  const partiallyDecomposed=records.some(e=>
    e.inputToSubmitMs!==undefined||
    e.submitToFeedbackMs!==undefined||
    e.feedbackToEventTerminationMs!==undefined);
  assert(decomposed||!partiallyDecomposed,
    "Source mix of decomposed and undecomposed input records");
  if(!decomposed)return {available:false};
  for(const e of records){
    assert(e.inputToSubmitMs>=0&&e.submitToFeedbackMs>0&&
      e.feedbackToEventTerminationMs>=0&&
      Math.abs(e.durationMs-e.inputToSubmitMs-e.submitToFeedbackMs-
        e.feedbackToEventTerminationMs)<=.003,
    "Submitted-frame stage boundaries do not reconcile to input latency");
  }
  assert.equal(phase.inputToSubmitP95Ms,
    nearest(records.map(e=>e.inputToSubmitMs),.95));
  assert.equal(phase.submitToFeedbackP95Ms,
    nearest(records.map(e=>e.submitToFeedbackMs),.95));
  return {
    available:true,
    inputToSubmitP50Ms:nearest(records.map(e=>e.inputToSubmitMs),.5),
    inputToSubmitP95Ms:phase.inputToSubmitP95Ms,
    inputToSubmitP99Ms:nearest(records.map(e=>e.inputToSubmitMs),.99),
    submitToFeedbackP50Ms:nearest(records.map(e=>e.submitToFeedbackMs),.5),
    submitToFeedbackP95Ms:phase.submitToFeedbackP95Ms,
    submitToFeedbackP99Ms:nearest(records.map(e=>e.submitToFeedbackMs),.99),
  };
}

export function summarizeCompositionInputLatencyRuns(runs){
  assert(Array.isArray(runs)&&runs.length>=2&&runs.length<=10,
    "Requires 2-10 independently restarted accepted input-latency runs");
  let totalActiveInputs=0,totalActivePresentations=0;
  const results=runs.map(({report,windows},i)=>{
    assert(report?.passed===true&&report.profileCleaned===true&&
      !report.error,"Incomplete native host/profile run");
    const q=report.inputLatencyQualification;
    assert(q?.passed===true&&q.source===INPUT_PRESENT_SOURCE&&
      q.matchedControlEffectQualified===false,
    "Input-to-visible-frame source/causality qualification missing");
    assert(Array.isArray(q.phases)&&q.phases.length===4&&
      Array.isArray(windows)&&windows.length===4,
    "Missing matched source windows");
    const {rendererPid,rendererBirthFiletime}=
      qualifyPresentationRendererBirth(q,windows);
    assert.equal(rendererBirthFiletime,q.rendererBirthFiletime,
      "Saved renderer generation mismatches independently requalified evidence");
    assert(q.selectedStream.startsWith("renderer/"+rendererPid+"/"),
      "Source renderer PID/role mismatch");
    const phaseMetrics=q.phases.map((phase,j)=>{
      const window=windows[j],isActive=j===1||j===2;
      assert(phase.stage===STAGES[j]&&window.stage===STAGES[j]&&
        phase.active===isActive,
      "Native diagnostic phase order/control activity changed");
      assert(window.inputPresentation?.source===INPUT_PRESENT_SOURCE&&
        window.inputPresentation.stage===phase.stage,
      "Missing exact native Chromium EventLatency source");
      const input=window.inputPresentation;
      assert(input.malformed===0&&input.unknownPids?.length===0&&
        input.otherRole===0,"Unqualified input process or event source");
      assert(input.mouseEvents===phase.totalMouseEvents&&
        input.mousePresented===phase.totalPresented&&
        input.mouseTerminatedWithoutPresentation===
          phase.totalTerminatedWithoutPresentation&&
        input.mouseUnknownDisposition===phase.totalUnknownDisposition,
      "Report silently changed source input/presentation counts");
      assert(input.mouseEvents>=60,"No sufficient real pointer input stimulus");
      const source=input.streams.find(s=>s.streamId===q.selectedStream);
      const count=source?.presentedCount??0;
      assert(count===phase.exactStreamPresented,
        "Selected event stream presented count mismatches report");
      assert((source?.matchedMouseInputs??0)===phase.exactStreamMouseEvents,
        "Selected event stream mouse count mismatches report");
      const qualified=isActive||phase.sourceState===
        "qualified-input-to-reported-presentation";
      let latency=null,breakdown={available:false};
      if(isActive){
        assert(phase.sourceState==="qualified-input-to-reported-presentation",
          "Composition source was not genuinely qualified");
        latency={p50Ms:phase.p50Ms,p95Ms:phase.p95Ms,p99Ms:phase.p99Ms,
          maxMs:phase.maxMs};
        breakdown=checkQuantiles(source.presentedInputs,phase);
        totalActiveInputs+=phase.totalMouseEvents;
        totalActivePresentations+=count;
      }else if(!qualified){
        assert(phase.sourceState==="insufficient-feedback-not-zero"&&
          phase.p50Ms===null&&phase.p95Ms===null&&phase.p99Ms===null&&
          phase.maxMs===null&&phase.inputToSubmitP95Ms==null&&
          phase.submitToFeedbackP95Ms==null,
        "Unmeasured Total input cannot masquerade as low visual latency");
      }else{
        latency={p50Ms:phase.p50Ms,p95Ms:phase.p95Ms,
          p99Ms:phase.p99Ms,maxMs:phase.maxMs};
        breakdown=checkQuantiles(source.presentedInputs,phase);
      }
      return {
        name:phase.stage,active:isActive,
        mouseEvents:phase.totalMouseEvents,
        inputAssociatedPresentationEvents:phase.totalPresented,
        terminatedWithoutPresentation:phase.totalTerminatedWithoutPresentation,
        unknownDisposition:phase.totalUnknownDisposition,
        sourceState:phase.sourceState,
        latency,
        breakdown,
      };
    });
    return {
      run:i+1,startedAt:report.startedAt,finishedAt:report.finishedAt,
      rendererPid,rendererBirthFiletime,
      stream:q.selectedStream,
      matchedControlPresentationSourceQualified:
        q.matchedControlPresentationSourceQualified,
      matchedControlEffectQualified:false,
      phases:phaseMetrics,
    };
  });
  return {
    schema:"task-composition-input-to-presentation-cross-run-v1",
    source:INPUT_PRESENT_SOURCE,
    comparison:"Composition-only event-associated feedback, no matched Total-mode visual latency effect",
    runs:results,
    runCount:runs.length,
    compositionInputEvents:totalActiveInputs,
    qualifiedCompositionPresentations:totalActivePresentations,
    releaseGate:"OPEN: source is browser-generated CDP mouse movement to Chromium reported presentation feedback, not physical input-to-photon or verified TASK tooltip pixel update. Unqualified Total source never counted as zero; 24/72-hour, installed-app, independent hardware input, trace-overhead and reference-system load gates remain.",
  };
}

const invoked=process.argv[1]&&
  resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(invoked){
  const root=resolve("artifacts/resource-composition-input-latency");
  const dirs=[join(root,"run-01"),join(root,"run-02")];
  const runs=await Promise.all(dirs.map(async dir=>({
    report:JSON.parse(await readFile(join(dir,"report.json"),"utf8")),
    windows:await Promise.all(STAGES.map(async phase=>
      JSON.parse(await readFile(join(dir,"trace-"+phase+".json"),"utf8")))),
  })));
  const summary=summarizeCompositionInputLatencyRuns(runs);
  await writeFile(join(root,"qualification-summary.json"),
    JSON.stringify(summary,null,2)+"\n");
  console.log(JSON.stringify({
    runCount:summary.runCount,
    qualifiedCompositionPresentations:summary.qualifiedCompositionPresentations,
    activeInputEvents:summary.compositionInputEvents,
    source:summary.source,
    saved:"artifacts/resource-composition-input-latency/qualification-summary.json",
  },null,2));
}
