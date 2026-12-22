import {test} from "node:test";
import assert from "node:assert/strict";
import {SOURCE,qualifyModeTooltipRows,qualifyModeTooltipWindows,LIMITS,responseProbeY} from
  "../scripts/composition-mode-response.mjs";

const windows=["total-a","composition-a","composition-b","total-b"];
const modes=["Total","Composition","Composition","Total"];
const rows=({count=240,changed=240,hidden=0,raf=240,invalid=0,
  inputMs=14,handlerMs=.4}={})=>Array.from({length:count},(_,seq)=>({
  seq,target:true,visible:seq>=hidden,
  contentChanged:seq<changed,positionChanged:seq<changed,
  visibilityChanged:false,changed:seq<changed,
  validEventClock:seq>=invalid,inputToDomMs:seq>=invalid?inputMs:null,
  handlerToDomMs:handlerMs,rafObserved:seq<raf,
  handlerToNextRafMs:seq<raf?1.8:null,
}));
const sample=(index,extra={})=>{
  const mode=modes[index];
  return {
    name:windows[index],mode,
    summary:qualifyModeTooltipRows(rows(extra),mode),
    wallMs:6100,attributionCalls:mode==="Composition"?8:0,
    stimulus:{fractions:[.76,.975],pointerMoves:240,delayMs:22,
      calibratedDistinctSamples:4},
    screenshotWitness:{
      distinctContents:2,distinctPixels:2,
      screenshotsPersisted:false,physicalMonitorPresented:false,
    },
  };
};
test("preserves both real tooltip modes and separate browser input and handler clocks",()=>{
  const a=qualifyModeTooltipRows(rows({inputMs:14,handlerMs:.3}),"Total");
  const b=qualifyModeTooltipRows(rows({inputMs:15,handlerMs:.4}),"Composition");
  assert.equal(a.source,SOURCE);
  assert.equal(a.targeted,240);
  assert.equal(a.contentChanged,240);
  assert.equal(a.inputToDomMs.p95Ms,14);
  assert.equal(b.inputToDomMs.p95Ms,15);
  assert.equal(b.handlerToDomMs.p95Ms,.4);
  assert.match(LIMITS,/not hardware input-to-photon/);
});
test("qualified control order supports only observational DOM p95, not causal incremental cost",()=>{
  const phases=[sample(0,{inputMs:14,handlerMs:.3}),
    sample(1,{inputMs:16,handlerMs:.4}),
    sample(2,{inputMs:15,handlerMs:.5}),
    sample(3,{inputMs:13,handlerMs:.3})];
  const result=qualifyModeTooltipWindows(phases);
  assert.equal(result.passed,true);
  assert.equal(result.eventCount,960);
  assert.equal(result.observations.browserInputToDom.totalMeanOfP95Ms,13.5);
  assert.equal(result.observations.browserInputToDom.compositionMeanOfP95Ms,15.5);
  assert.equal(result.observations.browserInputToDom.observationalDifferenceMs,2);
  assert.equal(result.causalIncrementQualified,false);
  assert.deepEqual(result.matchedPointerStimulus.normalizedXFractions,[.76,.975]);
  assert.equal(result.matchedPhysicalPresentationQualified,false);
});
test("Total legitimate tooltip reuse is observed but not counted as a fast DOM change",()=>{
  const r=qualifyModeTooltipRows(rows({changed:190}),"Total");
  assert.equal(r.changed,190);
  assert.equal(r.unchanged,50);
  assert.equal(r.inputToDomMs.count,190);
  const notEnough=[sample(0,{changed:160}),sample(1),sample(2),sample(3)];
  assert.throws(()=>qualifyModeTooltipWindows(notEnough),/Insufficient actual/);
});
test("Total cannot poll Composition native attribution and Composition cannot silently stop",()=>{
  const a=[sample(0),sample(1),sample(2),sample(3)];
  a[0].attributionCalls=2;
  assert.throws(()=>qualifyModeTooltipWindows(a),/attribution active/);
  a[0].attributionCalls=0;a[1].attributionCalls=0;
  assert.throws(()=>qualifyModeTooltipWindows(a),/attribution active/);
});
test("insufficient source events, hidden tooltip and recycled event ID fail closed",()=>{
  assert.throws(()=>qualifyModeTooltipRows(rows({count:150}),"Total"),
    /Insufficient real Canvas/);
  const r=rows();
  r[10].seq=9;
  assert.throws(()=>qualifyModeTooltipRows(r,"Total"),/Invalid\/recycled/);
  assert.throws(()=>qualifyModeTooltipWindows([
    sample(0,{hidden:80}),sample(1),sample(2),sample(3),
  ]),/Insufficient actual/);
});
test("two different visible tooltip pixel images required, not only DOM words",()=>{
  const a=[sample(0),sample(1),sample(2),sample(3)];
  a[1].screenshotWitness.distinctPixels=1;
  assert.throws(()=>qualifyModeTooltipWindows(a),/pixel images/);
  a[1].screenshotWitness.distinctPixels=2;
  a[1].screenshotWitness.screenshotsPersisted=true;
  assert.throws(()=>qualifyModeTooltipWindows(a),/pixel images/);
});
test("next animation callbacks are not accepted as reported pixels or physical scanout",()=>{
  const a=[sample(0),sample(1,{raf:40}),sample(2),sample(3)];
  assert.throws(()=>qualifyModeTooltipWindows(a),/Insufficient actual/);
  const full=[sample(0),sample(1),sample(2),sample(3)];
  assert.equal(qualifyModeTooltipWindows(full).matchedPhysicalPresentationQualified,false);
});

test("low occupancy stacked CPU chart is targeted just inside baseline, not midheight empty region",()=>{
  const rect={x:100,y:240,width:600,height:250};
  assert.equal(responseProbeY(rect),461);
  // The old 47%-height path is at y=357.5 and above an 11% CPU stack.
  // With PLOT.bottom=27 and content height=210 the live 11% stack only
  // reaches up to y ~ 439.9, so pointer at y=461 is inside it.
  const stackTop=rect.y+rect.height-27-.11*(rect.height-40);
  assert(stackTop<responseProbeY(rect));
  assert(responseProbeY(rect)<rect.y+rect.height-27);
  assert.throws(()=>responseProbeY({y:0,height:0}),/real Canvas height/);
});

test("no Total-versus-Composition effect when actual Canvas pointer positions differ",()=>{
  const a=[sample(0),sample(1),sample(2),sample(3)];
  a[1].stimulus.fractions=[.37,.975];
  assert.throws(()=>qualifyModeTooltipWindows(a),
    /different pointer positions/);
  a[1].stimulus.fractions=[.76,.975];
  a[2].stimulus.calibratedDistinctSamples=1;
  assert.throws(()=>qualifyModeTooltipWindows(a),
    /strictly matched measured-sample pointer stimulus/);
});
