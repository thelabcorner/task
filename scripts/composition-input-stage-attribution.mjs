// Test-only attribution of exact Chromium EventLatency sub-stages.
// Uses only asynchronously paired per-input renderer stage timestamps;
// *not* a CPU profile, specific TASK JavaScript stack, OS scanout, or
// evidence that a displayed pixel changed.
import assert from "node:assert/strict";

export const INPUT_STAGE_SOURCE=
  "Chromium EventLatency nested asynchronous renderer stage timestamps";
export const INPUT_STAGE_LIMITS=
  "Stage duration partitions one matched Chromium EventLatency input root. " +
  "RendererMainProcessing includes browser/renderer work and cannot be assigned " +
  "entirely to TASK JavaScript; RendererCompositorToMain includes scheduling wait. " +
  "SwapEndToPresentationCompositorFrame includes display/presentation feedback " +
  "wait and is not a measured physical scanout. Missing/misaligned stage markers " +
  "produce partial coverage, never an imputed 0ms duration.";

export const INPUT_PIPELINE_STAGES=Object.freeze([
  "GenerationToBrowserMain",
  "BrowserMainToRendererCompositor",
  "RendererCompositorQueueingDelay",
  "RendererCompositorProcessing",
  "RendererCompositorToMain",
  "RendererMainProcessing",
  "RendererMainFinishedToCommit",
  "RendererMainFinishedToBeginImplFrame",
  "BeginImplFrameToSendBeginMainFrame",
  "SendBeginMainFrameToCommit",
  "Commit",
  "EndCommitToActivation",
  "Activation",
  "EndActivateToSubmitCompositorFrame",
  "SubmitToReceiveCompositorFrame",
  "ReceiveCompositorFrameToStartDraw",
  "StartDrawToSwapStart",
  "Swap",
  "SwapEndToPresentationCompositorFrame",
]);
export const OUTER_PRESENTATION_STAGE=
  "SubmitCompositorFrameToPresentationCompositorFrame";
export const ALTERNATE_DISPLAY_PRESENTATION_STAGE=
  "SubmitUpdateDisplayTreeToPresentationCompositorFrame";
const outerNames=new Set([
  OUTER_PRESENTATION_STAGE,ALTERNATE_DISPLAY_PRESENTATION_STAGE,
]);
const known=new Set([...INPUT_PIPELINE_STAGES,...outerNames]);
export const isQualifiedInputStageName=name=>known.has(name);

function validatedSpans(spans,rootStartUs,rootEndUs) {
  assert(Number.isSafeInteger(rootStartUs)&&rootStartUs>0&&
    Number.isSafeInteger(rootEndUs)&&rootEndUs>rootStartUs,
  "Input stage attribution requires canonical parent monotonic microseconds");
  assert(Array.isArray(spans)&&spans.length<=80,
    "Unbounded EventLatency per-input stage count");
  for(const s of spans){
    assert(s&&isQualifiedInputStageName(s.name)&&
      Number.isSafeInteger(s.startUs)&&Number.isSafeInteger(s.endUs)&&
      s.startUs>=rootStartUs&&s.endUs<=rootEndUs&&s.endUs>s.startUs,
    "Unqualified or out-of-root compositor stage");
  }
  return spans;
}
function gaps(spans,begin,end){
  assert(Number.isSafeInteger(begin)&&Number.isSafeInteger(end)&&end>begin);
  const ordered=[...spans].sort((a,b)=>a.startUs-b.startUs||
    a.endUs-b.endUs||a.name.localeCompare(b.name));
  let cursor=begin,overlapUs=0,gapUs=0;
  for(const span of ordered){
    if(span.startUs<begin||span.endUs>end)
      throw Error("Child EventLatency stage extends outside its boundary");
    if(span.startUs<cursor)overlapUs+=cursor-span.startUs;
    else gapUs+=span.startUs-cursor;
    cursor=Math.max(cursor,span.endUs);
  }
  gapUs+=end-cursor;
  return {gapUs,overlapUs,stageCount:ordered.length};
}
const asMs=us=>+(us/1000).toFixed(3);
export function attributeEventInputStages({
  generatedUs,terminatedUs,submitStartUs,submitEndUs,spans,
}){
  validatedSpans(spans,generatedUs,terminatedUs);
  assert(Number.isSafeInteger(submitStartUs)&&
    Number.isSafeInteger(submitEndUs)&&
    generatedUs<submitStartUs&&submitStartUs<submitEndUs&&
    submitEndUs<=terminatedUs,
  "Invalid input-to-outer-presentation boundaries");
  const outer=spans.filter(s=>outerNames.has(s.name));
  assert(outer.length===1&&outer[0].startUs===submitStartUs&&
    outer[0].endUs===submitEndUs,
  "Missing unique exact outer Chromium presentation-feedback stage");
  const unique=new Set();
  let duplicateStageNames=0;
  const pre=[],post=[];
  const recordedStages={};
  for(const s of spans){
    if(outerNames.has(s.name))continue;
    if(unique.has(s.name))duplicateStageNames++;
    unique.add(s.name);
    if(s.endUs<=submitStartUs)pre.push(s);
    else if(s.startUs>=submitStartUs&&s.endUs<=submitEndUs)
      post.push(s);
    else throw Error("Child pipeline stage crossed compositor submit boundary");
    recordedStages[s.name]=asMs(s.endUs-s.startUs);
  }
  const early=gaps(pre,generatedUs,submitStartUs);
  const late=gaps(post,submitStartUs,submitEndUs);
  const acceptable=(early.gapUs+late.gapUs)<=200&&
    early.overlapUs===0&&late.overlapUs===0&&
    duplicateStageNames===0&&pre.length>0&&post.length>0;
  const state=acceptable?"fully-resolved":
    (early.overlapUs||late.overlapUs||duplicateStageNames)?
      "ambiguous-overlap-or-reuse":"partial-missing-stage-coverage";
  return {
    state,fullyResolved:acceptable,
    source:INPUT_STAGE_SOURCE,
    preSubmissionStageCount:pre.length,
    postSubmissionStageCount:post.length,
    duplicateStageNames,
    inputToSubmitUs:submitStartUs-generatedUs,
    submitToFeedbackUs:submitEndUs-submitStartUs,
    preSubmissionGapUs:early.gapUs,
    postSubmissionGapUs:late.gapUs,
    preSubmissionOverlapUs:early.overlapUs,
    postSubmissionOverlapUs:late.overlapUs,
    // Numeric boundaries are retained so independent file revalidation
    // can recompute each observed interval and verify original percentiles.
    stageSpans:spans.map(s=>({
      name:s.name,startUs:s.startUs,endUs:s.endUs,
      durationMs:asMs(s.endUs-s.startUs),
    })),
    stageDurationsMs:acceptable?recordedStages:null,
  };
}
export function summarizeAttributedInputStages(inputRecords,minCount=60){
  assert(Array.isArray(inputRecords)&&inputRecords.length<=2500,
    "Unbounded input records for stage aggregation");
  const full=inputRecords.filter(r=>r.pipeline?.fullyResolved===true);
  const incomplete=inputRecords.filter(r=>r.pipeline?.fullyResolved===false);
  const unavailable=inputRecords.filter(r=>r.pipeline==null);
  const stats=values=>{
    const x=[...values].sort((a,b)=>a-b);
    if(!x.length)return {count:0};
    const q=p=>+x[Math.ceil(p*x.length)-1].toFixed(3);
    return {count:x.length,p50Ms:q(.5),p95Ms:q(.95),
      p99Ms:q(.99),maxMs:q(1)};
  };
  const names=new Set(INPUT_PIPELINE_STAGES);
  const perStage={};
  for(const name of names){
    const present=full.map(r=>r.pipeline.stageDurationsMs[name])
      .filter(n=>typeof n==="number"&&Number.isFinite(n)&&n>0);
    if(present.length)perStage[name]=stats(present);
  }
  return {
    source:INPUT_STAGE_SOURCE,coverageState:full.length>=minCount?
      "qualified-full-stage-breakdown":"insufficient-fully-resolved-inputs",
    totalPresentedInputs:inputRecords.length,
    fullyResolved:full.length,partial:incomplete.length,
    notCollected:unavailable.length,
    // Stage-level p95 is per independently observed named stage. Don't
    // sum percentile ranks or assume unobserved stage time is zero.
    perStage,
    preSubmissionGapUs:stats(full.map(r=>r.pipeline.preSubmissionGapUs)),
    postSubmissionGapUs:stats(full.map(r=>r.pipeline.postSubmissionGapUs)),
  };
}
