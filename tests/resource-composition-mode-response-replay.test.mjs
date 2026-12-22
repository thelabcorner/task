import {test} from "node:test";
import assert from "node:assert/strict";
import {summarizeModeResponseRuns} from
  "../scripts/summarize-composition-mode-response.mjs";
import {qualifyModeTooltipRows,qualifyModeTooltipWindows} from
  "../scripts/composition-mode-response.mjs";

const names=["total-a","composition-a","composition-b","total-b"];
const modes=["Total","Composition","Composition","Total"];
const makeRun=()=> {
  const windows=names.map((name,i)=>{
    const mode=modes[i];
    const rows=Array.from({length:240},(_,seq)=>({
      seq,target:true,visible:true,
      contentChanged:true,positionChanged:true,
      visibilityChanged:false,changed:true,validEventClock:true,
      inputToDomMs:mode==="Total"?14:15,
      handlerToDomMs:mode==="Total"?.2:.6,
      rafObserved:true,handlerToNextRafMs:1.7,
    }));
    return {
      name,mode,summary:qualifyModeTooltipRows(rows,mode),
      wallMs:6500,attributionCalls:mode==="Total"?0:6,
      stimulus:{fractions:[.88,.975],pointerMoves:240,
        delayMs:22,calibratedDistinctSamples:6},
      screenshotWitness:{distinctContents:2,distinctPixels:2,
        screenshotsPersisted:false,physicalMonitorPresented:false},
      rows,
    };
  });
  const qualification=qualifyModeTooltipWindows(windows);
  return {
    windows,
    report:{
      passed:true,profileCleaned:true,
      startedAt:"2026-12-02T02:00:00.000Z",
      finishedAt:"2026-12-02T02:01:00.000Z",
      modeResponseQualification:qualification,
    },
  };
};
test("independent numeric replay preserves two exact matched-position Total/Composition runs",()=>{
  const q=summarizeModeResponseRuns([makeRun(),makeRun()]);
  assert.equal(q.runCount,2);
  assert.equal(q.targetedPointerEvents,1920);
  assert.equal(q.changedTooltipEvents,1920);
  assert.equal(q.runs[0].browserEventToDomP95DifferenceMs,1);
  assert.equal(q.runs[0].handlerToDomP95DifferenceMs,.4);
  assert.deepEqual(q.runs[0].matchedFractions,[.88,.975]);
  assert.equal(q.runs[0].phases[0].nativeAttributionCalls,0);
  assert.equal(q.runs[0].phases[1].nativeAttributionCalls,6);
  assert.equal(q.observedBrowserEventToDomContrast.positives,2);
  assert.equal(q.causalIncrementQualified,false);
  assert.equal(q.realMonitorPresentationQualified,false);
});
test("private process names and actual input coordinates must not appear in source",()=>{
  const good=makeRun(),bad=makeRun();
  bad.windows[2].rows[4].processName="private.exe";
  assert.throws(()=>summarizeModeResponseRuns([good,bad]),
    /private content\/coordinates/);
  delete bad.windows[2].rows[4].processName;
  bad.windows[2].rows[4].clientX=471;
  assert.throws(()=>summarizeModeResponseRuns([good,bad]),
    /private content\/coordinates/);
});
test("source-to-report p95 manipulation fails independent comparison",()=>{
  const bad=makeRun();
  bad.report.modeResponseQualification.observations.browserInputToDom.observationalDifferenceMs=0;
  assert.throws(()=>summarizeModeResponseRuns([makeRun(),bad]),
    /disagrees/);
});
test("raw changed tooltip event count and numeric latency cannot be falsified",()=>{
  const bad=makeRun();
  bad.windows[0].rows.pop();
  assert.throws(()=>summarizeModeResponseRuns([makeRun(),bad]),/disagrees/);
  const forged=makeRun();
  forged.windows[1].rows[8].inputToDomMs=900;
  assert.throws(()=>summarizeModeResponseRuns([makeRun(),forged]),/disagrees/);
});
test("different normalized pointer fractions across modes fail closed",()=>{
  const bad=makeRun();bad.windows[2].stimulus.fractions=[.76,.975];
  assert.throws(()=>summarizeModeResponseRuns([makeRun(),bad]),
    /different pointer positions/);
});
test("incomplete native run and stopped live attribution are unacceptable",()=>{
  const bad=makeRun();bad.report.profileCleaned=false;
  assert.throws(()=>summarizeModeResponseRuns([makeRun(),bad]),
    /Unfinished native/);
  const none=makeRun();none.windows[1].attributionCalls=0;
  assert.throws(()=>summarizeModeResponseRuns([makeRun(),none]),
    /Source and report disagree|attribution active/);
});
test("screenshot witness remains unpersisted and is not a physical monitor signal",()=>{
  const bad=makeRun();
  bad.windows[1].screenshotWitness.physicalMonitorPresented=true;
  assert.throws(()=>summarizeModeResponseRuns([makeRun(),bad]),
    /physical scanout/);
  const ok=summarizeModeResponseRuns([makeRun(),makeRun()]);
  assert(ok.runs.every(run=>run.phases.every(p=>
    p.screenshotPixelDataIndependentlyReplayable===false)));
});
test("requires two independent complete source runs",()=>{
  assert.throws(()=>summarizeModeResponseRuns([makeRun()]),
    /at least two independent/);
});
