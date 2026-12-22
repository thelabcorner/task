import {test} from "node:test";
import assert from "node:assert/strict";
import {summarizePresentationReports} from "../scripts/summarize-composition-presentation.mjs";
import {SUBMIT_PRESENT_SOURCE} from "../scripts/composition-submit-presentation.mjs";

const names=["total-control-a","composition-a",
  "composition-b","total-control-b"];
const fixture=(run=1,slowPhase="")=>({
  passed:true,profileCleaned:true,
  startedAt:"2026-12-01T10:00:00.000Z",
  finishedAt:"2026-12-01T10:01:00.000Z",
  presentationQualification:{
    passed:true,source:SUBMIT_PRESENT_SOURCE,
    selectedStream:"renderer/100/1",
    browser:{userAgent:"Test WebView2",devicePixelRatio:1.5},
    rendererBirthFiletime:"134406473900522433",
    phases:names.map(name=>{
      const latenciesMs=Array.from({length:100},(_,i)=>
        name===slowPhase&&i>=80?30:16);
      return {
        stage:name,streamId:"renderer/100/1",
        pairedPresentations:latenciesMs.length,
        orphanBegins:0,orphanEnds:0,
        latenciesMs,
        submitToPresentationMs:{
          count:100,p50Ms:16,p95Ms:name===slowPhase?30:16,
          p99Ms:name===slowPhase?30:16,maxMs:name===slowPhase?30:16,
        },
      };
    }),
  },
});
test("independent comparison preserves per-run source, sample count, upper-tail clusters",()=>{
  const data=summarizePresentationReports([fixture(),fixture(2,"composition-b")]);
  assert.equal(data.runCount,2);
  assert.equal(data.measuredWindows,8);
  assert.equal(data.pairedRendererSubmissions,800);
  assert.equal(data.runs[1].phases[2].over25Ms,20);
  assert.deepEqual(data.runs[1].phases[2].worstQuarterOver25Ms,[0,0,0,20]);
  assert.equal(data.runs[0].phases[2].p99Ms,16);
  assert.equal(data.runs[1].phases[2].p99Ms,30);
  assert.match(data.releaseGate,/OPEN/);
});
test("incomplete diagnostic run cannot qualify cross-run comparison",()=>{
  const failed=fixture();failed.profileCleaned=false;
  assert.throws(()=>summarizePresentationReports([fixture(),failed]),
    /incomplete or left a profile/);
});
test("misleading rounded percentiles are rejected against saved source values",()=>{
  const malformed=fixture();
  malformed.presentationQualification.phases[2].submitToPresentationMs.p99Ms=0;
  assert.throws(()=>summarizePresentationReports([fixture(),malformed]),
    /quantile disagrees/);
});
test("refuses renderer source switch and unpaired frames",()=>{
  const wrong=fixture();
  wrong.presentationQualification.phases[2].streamId="renderer/200/2";
  assert.throws(()=>summarizePresentationReports([fixture(),wrong]),
    /stream switched/);
  const partial=fixture();
  partial.presentationQualification.phases[0].orphanEnds=1;
  assert.throws(()=>summarizePresentationReports([fixture(),partial]),
    /Partial asynchronous/);
});
test("competing browser-source metric must not be conflated with submitted GPU frame",()=>{
  const wrong=fixture();
  wrong.presentationQualification.source="PerformanceEventTiming input-to-next-paint";
  assert.throws(()=>summarizePresentationReports([fixture(),wrong]),
    /qualified compositor-feedback source/);
});
