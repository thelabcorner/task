// Independent replay of real Windows WebView2 Total/Composition matched
// tooltip DOM-response evidence. No full-trace pixels, text or private process
// data are persisted. Equivalent pointer fractions are observed; distinct
// chart handlers mean the difference is observational, not causal overhead.
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {resolve,join} from "node:path";
import {fileURLToPath} from "node:url";
import {
  SOURCE,qualifyModeTooltipRows,qualifyModeTooltipWindows,
} from "./composition-mode-response.mjs";

const NAMES=["total-a","composition-a","composition-b","total-b"];
const MODES=["Total","Composition","Composition","Total"];
const SOURCE_ROW_KEYS=new Set([
  "seq","target","visible","contentChanged","positionChanged",
  "visibilityChanged","changed","validEventClock","handlerToDomMs",
  "inputToDomMs","rafObserved","handlerToNextRafMs",
]);
function verifyRows(rows){
  assert(Array.isArray(rows)&&rows.length>=190&&rows.length<=250);
  for(const r of rows){
    assert(r&&Object.keys(r).every(key=>SOURCE_ROW_KEYS.has(key)),
      "Unqualified private content/coordinates in raw tooltip events");
    assert(Object.values(r).every(v=>v===null||
      typeof v==="number"||typeof v==="boolean"),
    "Raw tooltip event includes unqualified private payload");
  }
}
const equal=(got,expected,label)=>{
  assert.deepEqual(got,expected,"Saved "+label+
    " disagrees with independently requalified event source");
};
function qualifyOne({report,windows},index){
  assert(report?.passed===true&&report.profileCleaned===true&&!report.error,
    "Unfinished native diagnostic-host run");
  const saved=report.modeResponseQualification;
  assert(saved?.passed===true&&saved.source===SOURCE&&
    Array.isArray(saved.phases)&&saved.phases.length===4,
    "Missing qualified real Total/Composition source");
  assert(Array.isArray(windows)&&windows.length===4,
    "Incomplete four-phase source file set");
  const computed=windows.map((w,i)=>{
    assert(w?.name===NAMES[i]&&w.mode===MODES[i]&&
      saved.phases[i].name===NAMES[i]&&saved.phases[i].mode===MODES[i],
    "Phase order or native chart mode changed");
    verifyRows(w.rows);
    const summary=qualifyModeTooltipRows(w.rows,w.mode);
    equal(summary,w.summary,"source summary");
    equal(summary,saved.phases[i].summary,"report summary");
    assert(w.attributionCalls===saved.phases[i].attributionCalls&&
      w.wallMs===saved.phases[i].wallMs,
    "Source and report disagree on actual host observation");
    assert(w.screenshotWitness?.physicalMonitorPresented===false&&
      w.screenshotWitness.screenshotsPersisted===false,
    "Tooltip screenshot was misrepresented as physical scanout");
    assert(w.stimulus?.pointerMoves===240&&
      w.stimulus?.delayMs===22&&
      w.stimulus.calibratedDistinctSamples>=2,
    "Unqualified or fabricated measured-tooltip position calibration");
    return {...w,summary};
  });
  const qualified=qualifyModeTooltipWindows(computed);
  equal(qualified.matchedPointerStimulus,
    saved.matchedPointerStimulus,"matched exact pointer source positions");
  equal(qualified.observations,
    saved.observations,"source-derived Total/Composition p95 contrasts");
  assert(qualified.eventCount===saved.eventCount&&
    qualified.causalIncrementQualified===false&&
    saved.causalIncrementQualified===false&&
    saved.matchedPhysicalPresentationQualified===false,
    "Unqualified claims of causal UI overhead or frame presentation");
  return {
    run:index+1,startedAt:report.startedAt,
    finishedAt:report.finishedAt,
    events:qualified.eventCount,
    matchedFractions:qualified.matchedPointerStimulus.normalizedXFractions,
    totalMeanP95Ms:qualified.observations.browserInputToDom.totalMeanOfP95Ms,
    compositionMeanP95Ms:qualified.observations.browserInputToDom.compositionMeanOfP95Ms,
    browserEventToDomP95DifferenceMs:
      qualified.observations.browserInputToDom.observationalDifferenceMs,
    handlerToDomP95DifferenceMs:
      qualified.observations.handlerEntryToDom.observationalDifferenceMs,
    phases:computed.map((p,i)=>({
      name:NAMES[i],mode:MODES[i],
      pointerEvents:p.summary.targeted,
      changedTooltipEvents:p.summary.changed,
      contentChanged:p.summary.contentChanged,
      browserEventToDomP95Ms:p.summary.inputToDomMs.p95Ms,
      handlerToDomP95Ms:p.summary.handlerToDomMs.p95Ms,
      afterEventRafP95Ms:p.summary.handlerToNextRafMs.p95Ms,
      nativeAttributionCalls:p.attributionCalls,
      distinctRenderedTooltipSnapshots:p.screenshotWitness.distinctPixels,
      // The screenshot buffers were intentionally discarded.
      screenshotPixelDataIndependentlyReplayable:false,
    })),
  };
}
export function summarizeModeResponseRuns(runs){
  assert(Array.isArray(runs)&&runs.length>=2&&runs.length<=10,
    "Require at least two independent accepted Total/Composition experiments");
  const passed=runs.map(qualifyOne);
  const arr=key=>passed.map(r=>r[key]);
  const signs=values=>({
    positives:values.filter(x=>x>0).length,
    negatives:values.filter(x=>x<0).length,
    zeros:values.filter(x=>x===0).length,
    minMs:Math.min(...values),
    maxMs:Math.max(...values),
  });
  return {
    schema:"task-resource-composition-matched-dom-response-v1",
    source:SOURCE,runCount:passed.length,
    targetedPointerEvents:passed.reduce((n,r)=>n+r.events,0),
    changedTooltipEvents:passed.reduce((n,r)=>n+r.phases.reduce((m,p)=>
      m+p.changedTooltipEvents,0),0),
    runs:passed,
    observedBrowserEventToDomContrast:{
      perRunP95DifferencesMs:arr("browserEventToDomP95DifferenceMs"),
      ...signs(arr("browserEventToDomP95DifferenceMs")),
    },
    observedHandlerToDomContrast:{
      perRunP95DifferencesMs:arr("handlerToDomP95DifferenceMs"),
      ...signs(arr("handlerToDomP95DifferenceMs")),
    },
    causalIncrementQualified:false,
    realMonitorPresentationQualified:false,
    limits:"Identical normalized pointer fractions and baseline offset are calibrated " +
      "against two real measured tooltip points in both Total and Composition. " +
      "The DOM input handlers are different and processing semantics are not " +
      "intervention-matched; differences are observational, not the isolated " +
      "incremental cost of Composition. Browser input timestamp is not a " +
      "hardware input event, DOM change is not frame presentation, and " +
      "screenshot witnesses cannot be independently replayed from preserved " +
      "numeric data. Release, installed-app and 24/72-hour gates remain open.",
  };
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const root=resolve("artifacts/resource-composition-mode-response");
  const dirs=["run-01","run-02","run-03"].map(name=>join(root,name));
  const runs=await Promise.all(dirs.map(async dir=>({
    report:JSON.parse(await readFile(join(dir,"report.json"),"utf8")),
    windows:await Promise.all(NAMES.map(async name=>
      JSON.parse(await readFile(join(dir,"mode-"+name+".json"),"utf8")))),
  })));
  const summary=summarizeModeResponseRuns(runs);
  const path=join(root,"qualification-summary.json");
  await writeFile(path,JSON.stringify(summary,null,2)+"\n");
  console.log(JSON.stringify({
    runCount:summary.runCount,
    pointerEvents:summary.targetedPointerEvents,
    changedTooltipEvents:summary.changedTooltipEvents,
    browserEventToDomP95Differences:
      summary.observedBrowserEventToDomContrast.perRunP95DifferencesMs,
    handlerToDomP95Differences:
      summary.observedHandlerToDomContrast.perRunP95DifferencesMs,
    causalQualified:false,
    output:path,
  },null,2));
}
