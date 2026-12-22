// Independent, lossless comparison of completed isolated Windows WebView2
// compositor submit-to-presentation diagnostics. Never infer physical
// scanout or a production release pass from these short sampled windows.
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {resolve,join} from "node:path";
import {fileURLToPath} from "node:url";
import {
  SUBMIT_PRESENT_SOURCE,qualifyPresentationRendererBirth,
} from "./composition-submit-presentation.mjs";

const PHASE_NAMES=["total-control-a","composition-a",
  "composition-b","total-control-b"];
const quantile=(values,p)=>{
  const sorted=[...values].sort((a,b)=>a-b);
  return +sorted[Math.ceil(sorted.length*p)-1].toFixed(3);
};
export function summarizePresentationReports(reports){
  assert(Array.isArray(reports)&&reports.length>=2&&reports.length<=12,
    "Need 2-12 independent matched WebView2 report runs");
  const all=[];
  let totalPresented=0;
  for(let runIndex=0;runIndex<reports.length;runIndex++){
    const report=reports[runIndex];
    assert(report?.passed===true&&report.profileCleaned===true&&
      !report.error,"One presentation run is incomplete or left a profile");
    const qualified=report.presentationQualification;
    assert(qualified?.passed===true&&qualified.source===SUBMIT_PRESENT_SOURCE,
      "Run lacks qualified compositor-feedback source evidence");
    assert(Array.isArray(qualified.phases)&&qualified.phases.length===4,
      "Invalid matched ABBA phase count");
    assert(qualified.phases.every((p,i)=>p.stage===PHASE_NAMES[i]),
      "Matched presentation phase order changed");
    assert(qualified.phases.every(p=>p.streamId===qualified.selectedStream),
      "Compositor stream switched within a single diagnostic run");
    assert(Number.isFinite(Date.parse(report.startedAt))&&
      Number.isFinite(Date.parse(report.finishedAt))&&
      Date.parse(report.finishedAt)>Date.parse(report.startedAt),
      "Invalid diagnostic report lifecycle timestamps");
    const phases=qualified.phases.map(p=>{
      const values=p.latenciesMs;
      assert(Array.isArray(values)&&values.length>=60&&
        values.length===p.pairedPresentations&&
        values.every(n=>Number.isFinite(n)&&n>0),
      "Unqualified or missing per-frame latency evidence");
      assert.equal(p.orphanBegins+p.orphanEnds,0,
        "Partial asynchronous compositor feedback spans in comparison");
      const observed=p.submitToPresentationMs;
      for(const [key,q] of [["p50Ms",.5],["p95Ms",.95],["p99Ms",.99]])
        assert.equal(quantile(values,q),observed[key],
          "Summary quantile disagrees with saved actual compositor feedback");
      totalPresented+=values.length;
      return {
        name:p.stage,
        presentedFrames:values.length,
        p50Ms:observed.p50Ms,p95Ms:observed.p95Ms,
        p99Ms:observed.p99Ms,maxMs:observed.maxMs,
        over16_7Ms:values.filter(n=>n>16.7).length,
        over25Ms:values.filter(n=>n>25).length,
        worstQuarterOver25Ms:Array.from({length:4},(_,i)=>{
          const start=Math.floor(i*values.length/4);
          const end=Math.floor((i+1)*values.length/4);
          return values.slice(start,end).filter(n=>n>25).length;
        }),
      };
    });
    all.push({
      run:runIndex+1,startedAt:report.startedAt,
      finishedAt:report.finishedAt,renderer:qualified.selectedStream,
      browserUserAgent:qualified.browser?.userAgent??null,
      devicePixelRatio:qualified.browser?.devicePixelRatio??null,
      exactBirthQualified:typeof qualified.rendererBirthFiletime==="string"&&
        /^[1-9][0-9]*$/.test(qualified.rendererBirthFiletime),
      phases,
    });
  }
  return {
    schema:"task-composition-presentation-cross-run-v1",
    source:SUBMIT_PRESENT_SOURCE,
    runCount:all.length,
    measuredWindows:all.length*4,
    pairedRendererSubmissions:totalPresented,
    runs:all,
    observation:
      "Substantial phase-to-phase upper-tail variation occurs in both Total and Composition windows; " +
      "these short runs do not establish a constant incremental Composition latency or the cause of the spikes.",
    releaseGate:
      "OPEN: source is browser compositor submission-to-reported-presentation feedback, not " +
      "input-to-photon or all scheduled frames; tracing adds overhead, OS conditions vary, " +
      "and 24/72-hour installed-app, multiple-DPI, presentation quality and GPU residency gates remain.",
  };
}

const invoked=process.argv[1]&&
  resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(invoked){
  const root=resolve("artifacts/resource-composition-presentation");
  const paths=[join(root,"run-01","report.json"),
    join(root,"run-02","report.json"),join(root,"report.json")];
  const reports=await Promise.all(paths.map(async (path,i)=>{
    const report=JSON.parse(await readFile(path,"utf8"));
    const dir=i===0?join(root,"run-01"):i===1?join(root,"run-02"):root;
    const windows=await Promise.all(PHASE_NAMES.map(async stage=>
      JSON.parse(await readFile(join(dir,"trace-"+stage+".json"),"utf8"))));
    const exact=qualifyPresentationRendererBirth(report.presentationQualification,windows);
    // Requalification of historical complete evidence is derivative only:
    // do not rewrite or falsely upgrade the original saved JSON report.
    return {...report,presentationQualification:{
      ...report.presentationQualification,...exact,
    }};
  }));
  const summary=summarizePresentationReports(reports);
  await writeFile(join(root,"qualification-summary.json"),
    JSON.stringify(summary,null,2)+"\n");
  console.log(JSON.stringify({
    runCount:summary.runCount,
    windows:summary.measuredWindows,
    pairedPresentations:summary.pairedRendererSubmissions,
    outcome:summary.observation,
    file:join(root,"qualification-summary.json"),
  },null,2));
}
