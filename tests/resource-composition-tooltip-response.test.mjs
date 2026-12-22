import {test} from "node:test";
import assert from "node:assert/strict";
import {
  summarizeTooltipRows,qualifyTooltipTraceWindows,
  qualifyTooltipPixelEvidence,TOOLTIP_SOURCE,TOOLTIP_LIMITS,
} from "../scripts/composition-tooltip-response.mjs";

const roles=["no-trace-a","trace-a","trace-b","no-trace-b"];
const makeRows=({count=240,visible=240,changed=240,
  raf=240,eventClock=240,domMs=.6,rafMs=14.3}={})=>
  Array.from({length:count},(_,i)=>({
    seq:i,matchesTarget:true,visible:i<visible,
    domChanged:i<changed,
    rafObserved:i<raf,rafMs:i<raf?rafMs:null,
    eventToDomMs:i<eventClock?domMs:null,
    captureToDocumentBubbleMs:Math.min(domMs,.4),
  }));
const phase=(i,overrides={})=>{
  const tracing=i===1||i===2;
  return {
    stage:roles[i],tracing,
    summary:summarizeTooltipRows(makeRows(overrides)),
    traceBytes:tracing?1024*1024:null,wallMs:6000,
  };
};

test("one true tooltip event contributes capture-to-bubble, event-to-DOM and next-rAF timing",()=>{
  const data=summarizeTooltipRows(makeRows({visible:238,changed:220,raf:237}));
  assert.equal(data.source,TOOLTIP_SOURCE);
  assert.equal(data.deliveredPointerEvents,240);
  assert.equal(data.targetCanvasEvents,240);
  assert.equal(data.visibleTooltipEvents,238);
  assert.equal(data.changedTooltipEvents,220);
  assert.equal(data.invisibleOrUnchanged,20);
  assert.equal(data.nextRafObserved,237);
  assert.equal(data.captureToDomMs.p95Ms,.4);
  assert.equal(data.eventToDomMs.p99Ms,.6);
  assert.equal(data.captureToNextRafMs.p50Ms,14.3);
  assert.match(TOOLTIP_LIMITS,/before browser paint/);
});
test("ABBA validates source coverage, ordered conditions and distinguishes observational tracing",()=>{
  const a=[phase(0,{domMs:.5,rafMs:12}),
    phase(1,{domMs:1.4,rafMs:18}),
    phase(2,{domMs:1.1,rafMs:20}),
    phase(3,{domMs:.7,rafMs:11})];
  const result=qualifyTooltipTraceWindows(a);
  assert.equal(result.passed,true);
  assert.equal(result.eventCount,960);
  assert.equal(result.traceOverheadEvidence.qualifiedCausalEffect,false);
  assert.equal(result.traceOverheadEvidence.estimates.eventToDomMs.untracedMeanOfP95Ms,.6);
  assert.equal(result.traceOverheadEvidence.estimates.eventToDomMs.tracedMeanOfP95Ms,1.25);
  assert.equal(result.traceOverheadEvidence.estimates.eventToDomMs.observedDifferenceMs,.65);
  assert.deepEqual(result.phases.map(x=>x.tracing),[false,true,true,false]);
});
test("missing visible tooltip is not accepted as a fast response",()=>{
  const a=[phase(0,{visible:10}),phase(1),phase(2),phase(3)];
  assert.throws(()=>qualifyTooltipTraceWindows(a),/Insufficient real TASK tooltip/);
});
test("intermittently unchanged tooltip locations are visible as missing updates, not zero",()=>{
  const a=[phase(0,{changed:180}),phase(1),phase(2),phase(3)];
  assert.throws(()=>qualifyTooltipTraceWindows(a),/Insufficient real TASK tooltip/);
});
test("trace contamination in untraced controls and empty trace in traced controls fail closed",()=>{
  const a=[phase(0),phase(1),phase(2),phase(3)];
  a[0].traceBytes=42;
  assert.throws(()=>qualifyTooltipTraceWindows(a),
    /Untraced control was accidentally recorded/);
  a[0].traceBytes=null;a[1].traceBytes=0;
  assert.throws(()=>qualifyTooltipTraceWindows(a),
    /Traced control missing/);
});
test("misordered or falsified condition labels are rejected",()=>{
  const a=[phase(0),phase(1),phase(2),phase(3)];
  a[1].tracing=false;
  assert.throws(()=>qualifyTooltipTraceWindows(a),/ABBA control ordering/);
  a[1].tracing=true;a[2].stage="bad-stage";
  assert.throws(()=>qualifyTooltipTraceWindows(a),/ABBA control ordering/);
});
test("bad, reused or missing event clocks cannot be hidden in summary",()=>{
  const rows=makeRows();
  rows[10].seq=rows[11].seq;
  assert.throws(()=>summarizeTooltipRows(rows),/Repeated or invalid/);
  rows[10].seq=10;rows[10].captureToDocumentBubbleMs=-10;
  assert.throws(()=>summarizeTooltipRows(rows),
    /Missing synchronous/);
  rows[10].captureToDocumentBubbleMs=.1;rows[10].rafObserved=true;
  rows[10].rafMs=null;
  assert.throws(()=>summarizeTooltipRows(rows),/Frame callback marked observed/);
});
test("no browser event-timestamp clock qualification rejects experimental comparison",()=>{
  const a=[phase(0,{eventClock:5}),phase(1),phase(2),phase(3)];
  assert.throws(()=>qualifyTooltipTraceWindows(a),
    /Cannot qualify browser event-to-DOM latency clock/);
});

test("pixel witness requires two unique tooltip contents and distinct WebView2 screenshot bytes",()=>{
  const source={
    captureMethod:"Playwright locator screenshot over verified diagnostic WebView2 CDP",
    candidatePositions:11,distinctVisibleTooltipContents:2,
    competingRenderedPixelHashes:2,screenshotsPersisted:false,
  };
  const qualified=qualifyTooltipPixelEvidence(source);
  assert.equal(qualified.passed,true);
  assert.equal(qualified.physicalMonitorPresentationQualified,false);
  assert.equal(qualified.screenshotsPersisted,false);
  assert.throws(()=>qualifyTooltipPixelEvidence({
    ...source,competingRenderedPixelHashes:1,
  }),/No two distinct/);
  assert.throws(()=>qualifyTooltipPixelEvidence({
    ...source,screenshotsPersisted:true,
  }),/No two distinct/);
});
