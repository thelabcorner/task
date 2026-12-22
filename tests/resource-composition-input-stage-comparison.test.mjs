import {test} from "node:test";
import assert from "node:assert/strict";
import {summarizeCompositionStageRuns} from
  "../scripts/summarize-composition-input-stages.mjs";
import {
  extractEventToPresentation,qualifyCompositionInputPresentationStages,
} from "../scripts/composition-event-to-presentation.mjs";
import {INPUT_STAGE_SOURCE} from
  "../scripts/composition-input-stage-attribution.mjs";

const role=[{id:777,type:"renderer"}];
const birth="134406508785186857";
const stages=["total-control-a","composition-a","composition-b","total-control-b"];
const PRE=[
  ["GenerationToBrowserMain",54],
  ["BrowserMainToRendererCompositor",33],
  ["RendererCompositorQueueingDelay",2],
  ["RendererCompositorProcessing",1],
  ["RendererCompositorToMain",16405],
  ["RendererMainProcessing",313],
  ["RendererMainFinishedToCommit",2537],
  ["Commit",34],
  ["EndCommitToActivation",139],
  ["Activation",30],
  ["EndActivateToSubmitCompositorFrame",164],
];
const POST=[
  ["SubmitToReceiveCompositorFrame",156],
  ["ReceiveCompositorFrameToStartDraw",93],
  ["StartDrawToSwapStart",678],
  ["Swap",15],
  ["SwapEndToPresentationCompositorFrame",12344],
];
const marker=(name,ph,ts)=>({
  name,ph,ts,pid:777,tid:55,id2:{local:"0x5"},
  cat:"cc,benchmark,input,input.scrolling",
  args:name==="EventLatency"&&ph==="b"?
    {event_latency:{event_type:"MOUSE_MOVED_EVENT"}}:{},
});
const makeOne=(base,presented)=>{
  const events=[marker("EventLatency","b",base)];
  let at=base;
  if(presented){
    for(const [name,us] of PRE){
      events.push(marker(name,"b",at),marker(name,"e",at+us));
      at+=us;
    }
    const submitAt=at;
    for(const [name,us] of POST){
      events.push(marker(name,"b",at),marker(name,"e",at+us));
      at+=us;
    }
    events.push(marker(
      "SubmitCompositorFrameToPresentationCompositorFrame","b",submitAt));
    events.push(marker(
      "SubmitCompositorFrameToPresentationCompositorFrame","e",at));
  }else{
    events.push(marker("RendererMainFinishedToTermination","b",at+100));
    events.push(marker("RendererMainFinishedToTermination","e",at+12000));
    at+=12000;
  }
  events.push(marker("EventLatency","e",at));
  return events;
};
function fixture(){
  const windows=stages.map((stage,i)=>{
    const active=i===1||i===2;
    const events=Array.from({length:100},(_,k)=>makeOne(
      1e9+k*60000,active)).flat();
    const trace=extractEventToPresentation(
      {traceEvents:events},role,stage);
    return {
      stage,beforeBirth:[{pid:777,birthFiletime:birth}],
      afterBirth:[{pid:777,birthFiletime:birth}],
      inputPresentation:trace,
    };
  });
  const q=qualifyCompositionInputPresentationStages(
    windows.map(w=>w.inputPresentation));
  return {
    windows,
    report:{
      passed:true,profileCleaned:true,error:null,
      startedAt:"2026-12-02T02:00:00Z",
      finishedAt:"2026-12-02T02:01:00Z",
      inputLatencyQualification:{
        ...q,rendererBirthFiletime:birth,
      },
    },
  };
}
test("two independent fully paired active stage pipelines are replayed against exact numeric trace",()=>{
  const r=summarizeCompositionStageRuns([fixture(),fixture()]);
  assert.equal(r.runCount,2);
  assert.equal(r.fullyResolvedCompositorInputPaths,400);
  assert.equal(r.matchedTotalModeCausalComparisonQualified,false);
  const p=r.runs[0].phases;
  assert.equal(p[0].qualifiedLatency,null);
  assert.equal(p[0].terminatedWithoutPresentation,100);
  assert.equal(p[1].latencyMs.p95,32.998);
  assert.equal(p[1].fullyResolvedStagePaths,100);
  assert.equal(p[1].selectedStageP95Ms.RendererCompositorToMain,16.405);
  assert.equal(p[1].selectedStageP95Ms.RendererMainProcessing,.313);
  assert.equal(p[1].selectedStageP95Ms.SwapEndToPresentationCompositorFrame,12.344);
  assert.equal(p[1].upper5PercentLatencyCohort.completeStageCohort,100);
  assert.equal(p[1].upper5PercentLatencyCohort.medianMainProcessingMs,.313);
  assert.equal(p[2].over25MsLatencyCohort.cohortCount,100);
  assert.match(r.limit,/not causal attribution/);
  assert.equal(p[3].qualifiedLatency,null);
});
test("file cannot relabel missing input-to-visual feedback as 0ms Total",()=>{
  const good=fixture(),bad=fixture();
  bad.report.inputLatencyQualification.phases[0].p95Ms=0;
  assert.throws(()=>summarizeCompositionStageRuns([good,bad]),
    /Unqualified Total frame presentation misrepresented/);
});
test("altered stage boundaries cannot pass independent raw source replay",()=>{
  const good=fixture(),bad=fixture();
  const record=bad.windows[1].inputPresentation.streams[0].presentedInputs[0];
  record.pipeline.stageSpans[4].endUs+=1000;
  assert.throws(()=>summarizeCompositionStageRuns([good,bad]),
    /Cannot replay complete input stage path/);
});
test("numeric stage-duration forgery fails comparison",()=>{
  const bad=fixture();
  bad.windows[1].inputPresentation.streams[0].presentedInputs[0]
    .pipeline.stageSpans[0].durationMs=999;
  assert.throws(()=>summarizeCompositionStageRuns([fixture(),bad]),
    /Stored stage duration disagrees/);
});
test("input distribution cannot hide an inflated percentile",()=>{
  const bad=fixture();
  bad.report.inputLatencyQualification.phases[2].p99Ms=0;
  assert.throws(()=>summarizeCompositionStageRuns([fixture(),bad]),
    /Saved source percentile differs/);
});
test("unqualified source / recycled Win32 renderer generation fail closed",()=>{
  const bad=fixture();
  bad.windows[2].afterBirth[0].birthFiletime="134406508785186858";
  assert.throws(()=>summarizeCompositionStageRuns([fixture(),bad]),
    /recycled during/);
  const wrong=fixture();
  wrong.windows[1].inputPresentation.source="JavaScript requestAnimationFrame";
  assert.throws(()=>summarizeCompositionStageRuns([fixture(),wrong]),
    /Unqualified Chromium source/);
});
test("complete stage-path count requires each exact presented input, not a synthetic count",()=>{
  const bad=fixture();
  bad.windows[1].inputPresentation.streams[0].pipelineStages.fullyResolved=99;
  assert.throws(()=>summarizeCompositionStageRuns([fixture(),bad]),
    /Unqualified or partially covered/);
  const bad2=fixture();
  bad2.windows[1].inputPresentation.streams[0].presentedInputs.pop();
  assert.throws(()=>summarizeCompositionStageRuns([fixture(),bad2]),
    /Expected values to be strictly equal|Saved source percentile|Cannot/);
});
test("report cannot hide a trace that counts external or unknown process owners",()=>{
  const bad=fixture();
  bad.windows[1].inputPresentation.unknownPids=[9999];
  assert.throws(()=>summarizeCompositionStageRuns([fixture(),bad]),
    /Unqualified Chromium source/);
});
