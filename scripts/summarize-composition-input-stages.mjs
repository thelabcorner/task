// Replay and independently validate diagnostic-only Windows WebView2
// EventLatency sub-stage source evidence. Compare runs WITHOUT conflating
// separate process generations, mismatched controls or p95 ranks.
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {INPUT_PRESENT_SOURCE} from "./composition-event-to-presentation.mjs";
import {
  attributeEventInputStages,INPUT_STAGE_SOURCE,
  INPUT_PIPELINE_STAGES,
} from "./composition-input-stage-attribution.mjs";
import {qualifyPresentationRendererBirth} from "./composition-submit-presentation.mjs";

const STAGES=["total-control-a","composition-a",
  "composition-b","total-control-b"];
const MIN_STAGE_COUNT=60;
const PROFILE_NAMES=[
  "RendererCompositorToMain",
  "RendererMainProcessing",
  "RendererMainFinishedToCommit",
  "SwapEndToPresentationCompositorFrame",
];
const quantile=(values,p)=>{
  assert(Array.isArray(values)&&values.length>0&&
    values.every(x=>Number.isFinite(x)&&x>=0),
  "Invalid stage percentile inputs");
  const sorted=[...values].sort((a,b)=>a-b);
  return +sorted[Math.ceil(p*sorted.length)-1].toFixed(3);
};
const stats=values=>values.length?{
  count:values.length,
  p50:quantile(values,.5),p95:quantile(values,.95),
  p99:quantile(values,.99),max:quantile(values,1),
}:{count:0};
const normalize=(a,b)=>assert.equal(a,b,
  "Saved source percentile differs from independently replayed trace");
const ensureOneRun=({report,windows},index)=>{
  assert(report?.passed===true&&report.profileCleaned===true&&!report.error,
    "Incomplete diagnostic-host Stage pipeline run");
  const q=report.inputLatencyQualification;
  assert(q?.passed===true&&q.source===INPUT_PRESENT_SOURCE&&
    q.matchedControlEffectQualified===false,
    "Unqualified input-to-compositor-feedback source");
  assert(Array.isArray(q.phases)&&q.phases.length===4&&
    Array.isArray(windows)&&windows.length===4);
  const exact=qualifyPresentationRendererBirth(q,windows);
  normalize(exact.rendererBirthFiletime,q.rendererBirthFiletime);
  assert(q.selectedStream.startsWith("renderer/"+exact.rendererPid+"/"),
    "Source PID/role not qualified");
  const phases=q.phases.map((phase,j)=>{
    const window=windows[j],active=j===1||j===2;
    assert(phase.stage===STAGES[j]&&phase.active===active&&
      window.stage===STAGES[j],
    "Native stage qualification ABBA control state changed");
    const input=window.inputPresentation;
    assert(input?.source===INPUT_PRESENT_SOURCE&&
      input.stage===phase.stage&&input.malformed===0&&
      input.unknownPids.length===0&&input.otherRole===0,
    "Unqualified Chromium source / process ownership");
    normalize(input.mouseEvents,phase.totalMouseEvents);
    normalize(input.mousePresented,phase.totalPresented);
    normalize(input.mouseTerminatedWithoutPresentation,
      phase.totalTerminatedWithoutPresentation);
    normalize(input.mouseUnknownDisposition,phase.totalUnknownDisposition);
    assert(input.mouseEvents>=MIN_STAGE_COUNT,"Missing real pointer source evidence");
    const stream=input.streams.find(s=>s.streamId===q.selectedStream);
    const sourceCount=stream?.presentedCount??0;
    normalize(sourceCount,phase.exactStreamPresented);
    if(!active){
      // Matching diagnostic input cursor motion is not a matched
      // presentation-feedback source on the Total charts.
      assert(phase.sourceState==="insufficient-feedback-not-zero"&&
        phase.p50Ms===null&&phase.p95Ms===null&&phase.p99Ms===null,
      "Unqualified Total frame presentation misrepresented as zero");
      return {
        phase:phase.stage,active:false,mouseEvents:input.mouseEvents,
        presented:input.mousePresented,
        terminatedWithoutPresentation:input.mouseTerminatedWithoutPresentation,
        unknownDisposition:input.mouseUnknownDisposition,
        qualifiedLatency:null,
      };
    }
    assert(phase.sourceState==="qualified-input-to-reported-presentation"&&
      sourceCount>=MIN_STAGE_COUNT&&
      stream?.pipelineStages?.source===INPUT_STAGE_SOURCE&&
      stream.pipelineStages.coverageState==="qualified-full-stage-breakdown"&&
      stream.pipelineStages.fullyResolved===sourceCount&&
      stream.pipelineStages.partial===0&&
      stream.pipelineStages.notCollected===0,
    "Unqualified or partially covered active input stage attribution");
    const items=stream.presentedInputs;
    normalize(items.length,sourceCount);
    assert(phase.pipelineStages?.fullyResolved===sourceCount&&
      phase.pipelineStages.coverageState==="qualified-full-stage-breakdown",
    "Output report not reconciled with raw active source");
    const durations=[],replayedItems=[];
    for(const item of items){
      assert(Number.isSafeInteger(item.generatedUs)&&
        Number.isSafeInteger(item.terminatedUs)&&
        item.terminatedUs>item.generatedUs,
      "Malformed qualified input monotonic clock sample");
      const p=item.pipeline;
      assert(p?.fullyResolved===true&&p.state==="fully-resolved"&&
        Array.isArray(p.stageSpans)&&p.stageSpans.length>0,
      "Incomplete event stage path cannot become a complete sample");
      const {inputToSubmitUs,submitToFeedbackUs}=p;
      const regenerated=attributeEventInputStages({
        generatedUs:item.generatedUs,terminatedUs:item.terminatedUs,
        submitStartUs:item.generatedUs+inputToSubmitUs,
        submitEndUs:item.generatedUs+inputToSubmitUs+submitToFeedbackUs,
        spans:p.stageSpans,
      });
      assert(regenerated.fullyResolved&&regenerated.state===p.state&&
        regenerated.preSubmissionGapUs===p.preSubmissionGapUs&&
        regenerated.postSubmissionGapUs===p.postSubmissionGapUs&&
        regenerated.preSubmissionOverlapUs===0&&
        regenerated.postSubmissionOverlapUs===0,
      "Cannot replay complete input stage path from stored numeric boundaries");
      assert.deepEqual(regenerated.stageDurationsMs,p.stageDurationsMs,
        "Per-stage duration changed on independent numeric replay");
      assert(p.stageSpans.every(s=>
        s.durationMs===+((s.endUs-s.startUs)/1000).toFixed(3)),
      "Stored stage duration disagrees with exact Chromium timestamps");
      const durationMs=+((item.terminatedUs-item.generatedUs)/1000).toFixed(3);
      normalize(durationMs,item.durationMs);
      durations.push(durationMs);
      replayedItems.push({durationMs,stages:regenerated.stageDurationsMs});
    }
    normalize(quantile(durations,.5),phase.p50Ms);
    normalize(quantile(durations,.95),phase.p95Ms);
    normalize(quantile(durations,.99),phase.p99Ms);
    for(const name of INPUT_PIPELINE_STAGES){
      const values=replayedItems.map(x=>x.stages[name])
        .filter(v=>Number.isFinite(v)&&v>=0);
      const reported=phase.pipelineStages.perStage[name];
      if(reported){
        normalize(values.length,reported.count);
        for(const [key,p] of [["p50Ms",.5],["p95Ms",.95],["p99Ms",.99]])
          normalize(quantile(values,p),reported[key]);
      }else{
        assert(values.length===0,
          "An observed exact stage was omitted from the stage source report");
      }
    }
    const p95=quantile(durations,.95);
    const upper5=replayedItems.filter(x=>x.durationMs>=p95);
    const slower25=replayedItems.filter(x=>x.durationMs>25);
    const contributions=chosen=>{
      const complete=chosen.filter(item=>PROFILE_NAMES.every(
        name=>Number.isFinite(item.stages[name])));
      const portions=complete.map(item=>({
        handoffMs:item.stages.RendererCompositorToMain,
        mainProcessingMs:item.stages.RendererMainProcessing,
        mainFinishedToCommitMs:item.stages.RendererMainFinishedToCommit,
        presentationFeedbackWaitMs:
          item.stages.SwapEndToPresentationCompositorFrame,
        handoffPlusPresentationSharePercent:
          (item.stages.RendererCompositorToMain+
           item.stages.SwapEndToPresentationCompositorFrame)/
          item.durationMs*100,
      }));
      return {
        cohortCount:chosen.length,completeStageCohort:portions.length,
        medianHandoffMs:stats(portions.map(x=>x.handoffMs)).p50??null,
        medianMainProcessingMs:stats(portions.map(x=>x.mainProcessingMs)).p50??null,
        medianMainFinishedToCommitMs:
          stats(portions.map(x=>x.mainFinishedToCommitMs)).p50??null,
        medianPresentationFeedbackWaitMs:
          stats(portions.map(x=>x.presentationFeedbackWaitMs)).p50??null,
        medianCombinedHandoffAndFeedbackSharePercent:
          stats(portions.map(x=>x.handoffPlusPresentationSharePercent)).p50??null,
      };
    };
    return {
      phase:phase.stage,active:true,
      mouseEvents:input.mouseEvents,presented:sourceCount,
      latencyMs:stats(durations),
      fullyResolvedStagePaths:stream.pipelineStages.fullyResolved,
      missingStageCoverage:stream.pipelineStages.partial,
      stagedRole:"Chromium renderer EventLatency, not TASK JavaScript profiler",
      selectedStageP95Ms:Object.fromEntries(PROFILE_NAMES.map(name=>[
        name,phase.pipelineStages.perStage[name]?.p95Ms??null,
      ])),
      upper5PercentLatencyCohort:contributions(upper5),
      over25MsLatencyCohort:contributions(slower25),
      sourceName:INPUT_STAGE_SOURCE,
    };
  });
  return {
    run:index+1,
    startedAt:report.startedAt,finishedAt:report.finishedAt,
    selectedStream:q.selectedStream,
    rendererBirthFiletime:exact.rendererBirthFiletime,
    matchedControlEffectQualified:false,
    phases,
  };
};

export function summarizeCompositionStageRuns(runs){
  assert(Array.isArray(runs)&&runs.length>=2&&runs.length<=8,
    "Need 2-8 independently restarted Windows WebView2 Stage runs");
  const accepted=runs.map(ensureOneRun);
  return {
    schema:"task-composition-event-stage-qualification-v1",
    source:INPUT_STAGE_SOURCE,
    runs:accepted,runCount:accepted.length,
    fullyResolvedCompositorInputPaths:accepted.flatMap(r=>r.phases)
      .filter(p=>p.active).reduce((sum,p)=>sum+p.fullyResolvedStagePaths,0),
    matchedTotalModeCausalComparisonQualified:false,
    limit:
      "Stage breakdown covers Chromium browser-generated mouse input through " +
      "reported compositor presentation feedback, not hardware input-to-photon " +
      "or TASK-specific JavaScript. Percentile rows belong to different events " +
      "and cannot be added. Upper-tail cohort values describe co-occurrence, " +
      "not causal attribution. Missing Total presentation is unknown, never 0ms.",
    releaseGate:"OPEN: no app-specific causal performance conclusion, " +
      "no independent physical scanout or untraced installed-app 24/72-hour QA.",
  };
}

const invoked=process.argv[1]&&
  resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(invoked){
  const root=resolve("artifacts/resource-composition-input-stages");
  const runs=await Promise.all(["run-01","run-02"].map(async name=>{
    const dir=join(root,name);
    return {
      report:JSON.parse(await readFile(join(dir,"report.json"),"utf8")),
      windows:await Promise.all(STAGES.map(async phase=>JSON.parse(
        await readFile(join(dir,"trace-"+phase+".json"),"utf8")))),
    };
  }));
  const result=summarizeCompositionStageRuns(runs);
  await writeFile(join(root,"qualification-summary.json"),
    JSON.stringify(result,null,2)+"\n");
  console.log(JSON.stringify({
    runs:result.runCount,
    fullStagePaths:result.fullyResolvedCompositorInputPaths,
    matchedTotalEffect:result.matchedTotalModeCausalComparisonQualified,
    source:result.source,
    output:join(root,"qualification-summary.json"),
  },null,2));
}
