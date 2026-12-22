import {test} from "node:test";
import assert from "node:assert/strict";
import {
  attributeEventInputStages,summarizeAttributedInputStages,
  isQualifiedInputStageName,INPUT_STAGE_LIMITS,INPUT_PIPELINE_STAGES,
} from "../scripts/composition-input-stage-attribution.mjs";
import {extractEventToPresentation} from
  "../scripts/composition-event-to-presentation.mjs";

const BEGIN=1000000000;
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
const OUTER="SubmitCompositorFrameToPresentationCompositorFrame";
function actualFixture(shift=0){
  const spans=[];
  let cursor=BEGIN+shift;
  for(const [name,us] of PRE){
    spans.push({name,startUs:cursor,endUs:cursor+us});
    cursor+=us;
  }
  const submitStartUs=cursor;
  for(const [name,us] of POST){
    spans.push({name,startUs:cursor,endUs:cursor+us});
    cursor+=us;
  }
  const submitEndUs=cursor;
  spans.push({name:OUTER,startUs:submitStartUs,endUs:submitEndUs});
  return {generatedUs:BEGIN+shift,terminatedUs:cursor,
    submitStartUs,submitEndUs,spans};
}
test("verified real Chromium trace specimen has fully reconciled exclusive sub-stage partition",()=>{
  const a=attributeEventInputStages(actualFixture());
  assert.equal(a.state,"fully-resolved");
  assert.equal(a.fullyResolved,true);
  assert.equal(a.inputToSubmitUs,19712);
  assert.equal(a.submitToFeedbackUs,13286);
  assert.equal(a.preSubmissionGapUs,0);
  assert.equal(a.postSubmissionGapUs,0);
  assert.equal(a.preSubmissionOverlapUs,0);
  assert.equal(a.postSubmissionOverlapUs,0);
  assert.equal(a.stageDurationsMs.RendererCompositorToMain,16.405);
  assert.equal(a.stageDurationsMs.RendererMainProcessing,.313);
  assert.equal(a.stageDurationsMs.SwapEndToPresentationCompositorFrame,12.344);
  assert.equal(a.preSubmissionStageCount,11);
  assert.equal(a.postSubmissionStageCount,5);
  assert.match(INPUT_STAGE_LIMITS,/cannot be assigned entirely to TASK JavaScript/);
});
test("missing stage yields observable partial gap, not a fabricated zero cost",()=>{
  const f=actualFixture();
  f.spans=f.spans.filter(s=>s.name!=="RendererCompositorToMain");
  const a=attributeEventInputStages(f);
  assert.equal(a.fullyResolved,false);
  assert.equal(a.state,"partial-missing-stage-coverage");
  assert.equal(a.preSubmissionGapUs,16405);
  assert.equal(a.stageDurationsMs,null);
});
test("overlapping child timings never qualify as additive exclusive stage budget",()=>{
  const f=actualFixture();
  const s=f.spans.find(s=>s.name==="RendererCompositorQueueingDelay");
  s.startUs-=10;
  const a=attributeEventInputStages(f);
  assert.equal(a.state,"ambiguous-overlap-or-reuse");
  assert(a.preSubmissionOverlapUs>=10);
  assert.equal(a.fullyResolved,false);
});
test("duplicate named compositor stage must not get silently overwritten",()=>{
  const f=actualFixture();
  f.spans.push({...f.spans[3]});
  const a=attributeEventInputStages(f);
  assert.equal(a.fullyResolved,false);
  assert.equal(a.duplicateStageNames,1);
  assert.equal(a.stageDurationsMs,null);
});
test("cross-boundary child stage and malformed source are rejected",()=>{
  const f=actualFixture();
  f.spans.find(s=>s.name==="Commit").endUs=f.submitStartUs+1;
  assert.throws(()=>attributeEventInputStages(f),
    /crossed compositor submit boundary/);
  const invalid=actualFixture();
  invalid.spans[0].name="unknown browser event";
  assert.throws(()=>attributeEventInputStages(invalid),
    /Unqualified or out-of-root/);
  assert.equal(isQualifiedInputStageName("ArbitraryJSFunction"),false);
  assert.equal(isQualifiedInputStageName("RendererCompositorToMain"),true);
});
test("fully-resolved stage quantiles use matched events and pass minimum coverage",()=>{
  const events=Array.from({length:100},(_,i)=>({
    pipeline:attributeEventInputStages(actualFixture(i*100000)),
  }));
  const summary=summarizeAttributedInputStages(events);
  assert.equal(summary.coverageState,"qualified-full-stage-breakdown");
  assert.equal(summary.totalPresentedInputs,100);
  assert.equal(summary.fullyResolved,100);
  assert.equal(summary.partial,0);
  assert.equal(summary.notCollected,0);
  assert.equal(summary.perStage.RendererCompositorToMain.p95Ms,16.405);
  assert.equal(summary.perStage.RendererMainProcessing.p99Ms,.313);
  assert.equal(summary.perStage.SwapEndToPresentationCompositorFrame.p50Ms,12.344);
  assert.equal(summary.preSubmissionGapUs.maxMs,0);
  assert(INPUT_PIPELINE_STAGES.length>=16);
});
test("unknown/partial coverage is not included in sampled stage distributions",()=>{
  const complete=Array.from({length:59},(_,i)=>({
    pipeline:attributeEventInputStages(actualFixture(i*100000)),
  }));
  const broken=actualFixture();
  broken.spans=broken.spans.filter(s=>s.name!=="SwapEndToPresentationCompositorFrame");
  const values=[...complete,{pipeline:attributeEventInputStages(broken)},{pipeline:null}];
  const s=summarizeAttributedInputStages(values);
  assert.equal(s.coverageState,"insufficient-fully-resolved-inputs");
  assert.equal(s.fullyResolved,59);
  assert.equal(s.partial,1);
  assert.equal(s.notCollected,1);
  assert.equal(s.perStage.RendererCompositorToMain.count,59);
});
test("input root parser retains exact stage durations from a nested asynchronous trace",()=>{
  const spec=actualFixture();
  const role=[{id:777,type:"renderer"}];
  const marker=(name,ph,ts,extra={})=>({
    name,ph,ts,pid:777,tid:55,
    cat:"cc,benchmark,input,input.scrolling",
    id2:{local:"0x5"},args:extra,
  });
  const trace={traceEvents:[
    marker("EventLatency","b",spec.generatedUs,
      {event_latency:{event_type:"MOUSE_MOVED_EVENT"}}),
    ...spec.spans.flatMap(s=>[
      marker(s.name,"b",s.startUs),
      marker(s.name,"e",s.endUs),
    ]),
    marker("EventLatency","e",spec.terminatedUs),
  ]};
  const result=extractEventToPresentation(trace,role,"composition-a");
  assert.equal(result.mouseEvents,1);
  assert.equal(result.mousePresented,1);
  const a=result.streams[0].presentedInputs[0];
  assert.equal(a.durationMs,32.998);
  assert.equal(a.pipeline.state,"fully-resolved");
  assert.equal(a.pipeline.stageDurationsMs.RendererCompositorToMain,16.405);
  assert.equal(result.streams[0].pipelineStages.fullyResolved,1);
});

test("legitimate Chromium display-tree presentation branch remains recognized, never misclassified as termination",()=>{
  const f=actualFixture();
  const alternate="SubmitUpdateDisplayTreeToPresentationCompositorFrame";
  f.spans.find(s=>s.name===OUTER).name=alternate;
  assert.equal(isQualifiedInputStageName(alternate),true);
  const a=attributeEventInputStages(f);
  assert.equal(a.fullyResolved,true);
  assert.equal(a.submitToFeedbackUs,13286);
  const marker=(name,ph,ts)=>({
    name,ph,ts,pid:777,tid:55,
    cat:"cc,benchmark,input,input.scrolling",
    id2:{local:"0x5"},
    args:name==="EventLatency"&&ph==="b"?
      {event_latency:{event_type:"MOUSE_MOVED_EVENT"}}:{},
  });
  const result=extractEventToPresentation({
    traceEvents:[
      marker("EventLatency","b",f.generatedUs),
      ...f.spans.flatMap(s=>[
        marker(s.name,"b",s.startUs),marker(s.name,"e",s.endUs),
      ]),
      marker("EventLatency","e",f.terminatedUs),
    ],
  },[{id:777,type:"renderer"}],"composition-b");
  assert.equal(result.mousePresented,1);
  assert.equal(result.streams[0].presentedInputs[0].presentedStage,alternate);
  assert.equal(result.streams[0].presentedInputs[0].pipeline.fullyResolved,true);
});
