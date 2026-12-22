// Opt-in WebView2 compositor presentation-feedback diagnostic. Only the
// verified task-composition-probe WebView2 CDP browser is instrumented.
// Never attach tracing to another browser, enable ETW, use an installed TASK
// profile or turn JS requestAnimationFrame into a fake presentation signal.
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {writeFile} from "node:fs/promises";
import {
  extractEventToPresentation,qualifyCompositionInputPresentationStages,
} from "./composition-event-to-presentation.mjs";
import {join,resolve} from "node:path";
import {
  extractSubmitPresentationEvents,qualifySubmitPresentationStages,
  qualifyPresentationRendererBirth,
} from "./composition-submit-presentation.mjs";

const execFileAsync=promisify(execFile);
const MAX_TRACE_BYTES=24*1024*1024;
const POINTER_MOVES=240;
const POINTER_DELAY_MS=22;
const stages=[
  {stage:"total-control-a",active:false},
  {stage:"composition-a",active:true},
  {stage:"composition-b",active:true},
  {stage:"total-control-b",active:false},
];

const getProcesses=async cdp=>{
  const {processInfo}=await cdp.send("SystemInfo.getProcessInfo");
  assert(Array.isArray(processInfo)&&processInfo.length>0,
    "Target-owned CDP browser did not expose a process roster");
  const relevant=processInfo.filter(p=>p.type==="browser"||p.type==="renderer");
  assert(relevant.length>=1&&relevant.length<=64,
    "No bounded compositor process roles in target-owned CDP");
  assert(relevant.every(p=>Number.isInteger(p.id)&&p.id>0&&p.id<=0xffffffff),
    "Unexpected CDP process identifiers");
  const csv=[...new Set(relevant.map(p=>p.id))].sort((a,b)=>a-b).join(",");
  const {stdout}=await execFileAsync("powershell.exe",[
    "-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass",
    "-File",resolve("scripts/composition-cdp-identity.ps1"),
    "-ProcessIdCsv",csv,
  ],{windowsHide:true,timeout:30000,maxBuffer:131072});
  const identity=JSON.parse(stdout.trim());
  assert.equal(identity.schema,"task-composition-cdp-birth-v1");
  assert(Array.isArray(identity.members)&&identity.members.length===new Set(csv.split(",")).size,
    "Win32 birth identity did not cover every compositor PID");
  const byPid=new Map(identity.members.map(m=>[m.pid,m.birthFiletime]));
  for(const process of relevant){
    const birth=byPid.get(process.id);
    assert(typeof birth==="string"&&/^[1-9][0-9]*$/.test(birth),
      "CDP compositor PID missing exact Win32 creation FILETIME");
  }
  return {processInfo,identity};
};

export async function readTraceFromCdp(cdp,activity,{categories="benchmark,viz"}={}){
  assert(typeof activity==="function");
  assert(categories==="benchmark,viz"||
    categories==="benchmark,viz,input,input.scrolling,latencyInfo",
  "Unsupported input/compositor trace-category selection");
  const availableCategories=(await cdp.send("Tracing.getCategories")).categories;
  assert(Array.isArray(availableCategories),
    "WebView2 CDP returned malformed trace categories");
  // Some embedded WebView2 CDP builds expose only the registered category
  // subset in getCategories; it is NOT proof that an enabled compound
  // cc,benchmark FramePresented marker is present. Test actual recorded
  // FramePresented evidence and fail closed on an empty/unsupported stream.
  if(!availableCategories.includes("cc")||!availableCategories.includes("benchmark")){
    console.log("CDP compositor category discovery partial:",
      availableCategories.filter(c=>/cc|bench|viz|frame/i.test(c)).slice(0,30));
  }
  let started=false,finished=false;
  let resolveFinished,rejectFinished;
  const completion=new Promise((ok,fail)=>{
    resolveFinished=ok;
    rejectFinished=fail;
  });
  // Tracing.start/activity can reject before Promise.race has attached its
  // handler. A failed diagnostic must not leave an unhandled rejection.
  void completion.catch(()=>{});
  // Register before Tracing.start, otherwise a short trace could finish before
  // the completion listener is ready. Browser CDP session is test-owned.
  const onComplete=data=>{finished=true;resolveFinished(data)};
  cdp.on("Tracing.tracingComplete",onComplete);
  let activityResult;
  let traceBuffer;
  try{
    await cdp.send("Tracing.start",{
      // benchmark carries compositor FramePresented markers. viz adds
      // independently observable display/swap feedback, without recording
      // the very verbose entire cc pipeline in this bounded trace.
      categories,
      options:"record-as-much-as-possible",
      transferMode:"ReturnAsStream",streamFormat:"json",
    });
    started=true;
    try{
      activityResult=await activity();
    }finally{
      if(started)await cdp.send("Tracing.end");
      started=false;
    }
    const timeout=new Promise((_,reject)=>{
      const timer=setTimeout(()=>reject(Error("CDP compositor tracing completion timed out")),30000);
      completion.finally(()=>clearTimeout(timer)).catch(()=>{});
    });
    const done=await Promise.race([completion,timeout]);
    assert(finished&&typeof done.stream==="string"&&done.stream.length>0,
      "WebView2 CDP did not return a compositor trace stream");
    const chunks=[];
    let bytes=0,readCount=0;
    try{
      for(;;){
        assert(++readCount<=256,"CDP trace stream exhausted bounded chunk budget");
        const result=await cdp.send("IO.read",{handle:done.stream,size:262144});
        const chunk=result.base64Encoded?
          Buffer.from(result.data??"","base64"):
          Buffer.from(result.data??"","utf8");
        bytes+=chunk.length;
        assert(bytes<=MAX_TRACE_BYTES,"CDP trace exceeded bounded 24 MiB diagnostics budget");
        chunks.push(chunk);
        if(result.eof)break;
        assert(chunk.length>0,"CDP trace stream stalled without EOF");
      }
    }finally{
      await cdp.send("IO.close",{handle:done.stream}).catch(()=>{});
    }
    assert(bytes>0,"Empty WebView2 compositor trace");
    traceBuffer=Buffer.concat(chunks,bytes);
    return {trace:JSON.parse(traceBuffer.toString("utf8")),
      bytes,readCount,activityResult};
  }finally{
    if(started)await cdp.send("Tracing.end").catch(()=>{});
    cdp.off("Tracing.tracingComplete",onComplete);
    // Prevent a promise rejection from surfacing after this CDP session closes.
    if(!finished)rejectFinished(Error("CDP trace stopped without completion"));
  }
}

export async function runCompositionPresentation({
  page,browser,out,sleep,invoke,errors,inputLatency=false,
  strictStageAttribution=false,
}){
  assert(!strictStageAttribution||inputLatency,
    "Sub-stage attribution cannot run without qualified Chromium input source");
  assert(page&&browser);
  const cdp=await browser.newBrowserCDPSession();
  const results=[];
  const inputResults=[];
  const total=page.getByRole("button",{name:"Total",exact:true});
  const comp=page.getByRole("button",{name:"Composition",exact:true});
  const canvasTotal=page.locator("canvas.performance-canvas");
  const canvasComp=page.locator("canvas.performance-composition-canvas");
  const ensureSelection=async active=>{
    assert.equal(await total.getAttribute("aria-pressed"),String(!active),
      "Total control does not reflect expected presentation state");
    assert.equal(await comp.getAttribute("aria-pressed"),String(active),
      "Composition control does not reflect expected presentation state");
    assert.equal(await canvasComp.isVisible(),active,
      "Composition canvas visibility contaminated benchmark mode");
  };
  try{
    await page.getByRole("button",{name:"Performance",exact:true}).click();
    await canvasTotal.waitFor({state:"visible"});
    // Explicitly establish the initial Total baseline, independent of any
    // preferences saved elsewhere, before starting trace instrumentation.
    await total.click();
    await canvasTotal.waitFor({state:"visible"});
    await ensureSelection(false);
    await sleep(2500);
    const runtime=await page.evaluate(()=>({
      userAgent:navigator.userAgent,
      devicePixelRatio:window.devicePixelRatio,
      screenWidth:screen.width,screenHeight:screen.height,
      innerWidth,innerHeight,
    }));
    for(const {stage,active} of stages){
      const sourceProbeStage=process.env.TASK_INPUT_SOURCE_PROBE||
        process.env.TASK_INPUT_STAGE_PROBE;
      if(inputLatency&&sourceProbeStage&&stage!==sourceProbeStage)continue;
      await total.click();
      await canvasTotal.waitFor({state:"visible"});
      await canvasComp.waitFor({state:"hidden"});
      if(active){
        await comp.click();
        await canvasComp.waitFor({state:"visible"});
        await page.waitForFunction(()=>(
          (document.querySelector(".performance-composition-source")?.textContent??"")
            .includes("measured observations")
        ),null,{timeout:20000});
      }
      await ensureSelection(active);
      await sleep(1800);
      await ensureSelection(active);
      const canvas=active?canvasComp:canvasTotal;
      const bounds=await canvas.boundingBox();
      assert(bounds&&bounds.width>200&&bounds.height>80,
        "Canvas bounding geometry invalid for real WebView2 pointer sweep");
      const beforeProcess=await getProcesses(cdp);
      const sourceCallsBefore=(await invoke("composition_probe_evidence")).callCount;
      const traceStartedAt=new Date().toISOString();
      const {trace,bytes,readCount,activityResult}=await readTraceFromCdp(cdp,async()=>{
        const started=Date.now();
        // Actually move the CDP pointer over the real TASK Canvas. Avoid
        // switching windows, causing process actions or initiating archives.
        for(let i=0;i<POINTER_MOVES;i++){
          const t=(i%120)/119;
          const wave=Math.floor(i/120)%2===0?t:1-t;
          const x=bounds.x+18+wave*(bounds.width-36);
          const y=bounds.y+bounds.height*(0.4+0.08*Math.sin(i/8));
          await page.mouse.move(x,y);
          await sleep(POINTER_DELAY_MS);
        }
        return {pointerMoves:POINTER_MOVES,
          wallMs:Date.now()-started,bounds:{
            width:+bounds.width.toFixed(2),height:+bounds.height.toFixed(2),
          }};
      },{categories:inputLatency?"benchmark,viz,input,input.scrolling,latencyInfo":"benchmark,viz"});
      const traceFinishedAt=new Date().toISOString();
      const afterProcess=await getProcesses(cdp);
      const byBirthBefore=new Map(beforeProcess.identity.members.map(m=>[
        m.pid,m.birthFiletime]));
      const byBirthAfter=new Map(afterProcess.identity.members.map(m=>[
        m.pid,m.birthFiletime]));
      const qualified=extractSubmitPresentationEvents(trace,
        beforeProcess.processInfo,stage);
      const inputQualified=inputLatency?
        extractEventToPresentation(trace,beforeProcess.processInfo,stage):null;
      if(inputQualified){
        inputResults.push(inputQualified);
        console.log("Real Chromium input-to-presentation classification",stage,
          JSON.stringify({events:inputQualified.mouseEvents,
            presented:inputQualified.mousePresented,
            terminated:inputQualified.mouseTerminatedWithoutPresentation,
            unknown:inputQualified.mouseUnknownDisposition,
            streams:inputQualified.streams.map(s=>({
              stream:s.streamId,presented:s.presentedCount,
              p95Ms:s.presentedInputToFeedbackMs.p95Ms,
            })),
          }));
      }
      const eventLatency=trace.traceEvents.filter(e=>e?.name==="EventLatency");
      const inputCandidates=new Map();
      for(const event of trace.traceEvents){
        const name=String(event?.name??"");
        if(/eventlatency|inputlatency|inputhandler|inputdispatch|mouse.*event/i.test(name)
            &&/^[a-zA-Z0-9:_ .<>/-]{1,120}$/.test(name)){
          inputCandidates.set(name,(inputCandidates.get(name)??0)+1);
        }
      }
      const inputEventSummary=[...inputCandidates].sort((a,b)=>b[1]-a[1])
        .slice(0,40).map(([name,count])=>({name,count}));
      const inputEventSamples=eventLatency.slice(0,20).map(e=>({
        pid:e.pid,tid:e.tid,ph:e.ph,ts:e.ts,dur:e.dur,cat:e.cat,
        id:e.id,id2:e.id2,scope:e.scope,
        keys:Object.keys(e).slice(0,24),
        argKeys:Object.keys(e.args??{}).slice(0,20),
        dataKeys:Object.keys(e.args?.data??{}).slice(0,20),
        eventLatencyKeys:Object.keys(e.args?.event_latency??{}).slice(0,20),
        eventLatencyType:e.args?.event_latency?.event_type??null,
        eventLatencyHigh:e.args?.event_latency?.has_high_latency??null,
        eventLatencyFlowKeys:Object.keys(e.args?.event_latency??{}).filter(k=>
          /frame|trace|id|type/i.test(k)).slice(0,18),
        // Whitelist only event-type metadata; never persist CDP
        // pointer coordinates, text, URLs, browsing contents or raw trace.
        eventType:typeof e.args?.event==="string"&&
          /^[a-zA-Z0-9_.]{1,60}$/.test(e.args.event)?e.args.event:null,
      }));
      const firstBegin=eventLatency.find(e=>e.ph==="b");
      const firstEnd=eventLatency.find(e=>e.ph==="e"&&e.ts>=firstBegin?.ts);
      const relatedSpanNames=firstBegin&&firstEnd?
        trace.traceEvents.filter(e=>e.pid===firstBegin.pid&&
          e.ts>=firstBegin.ts&&e.ts<=firstEnd.ts&&
          typeof e.name==="string"&&e.name.length<=100&&
          /^[a-zA-Z0-9:_ .<>/-]+$/.test(e.name))
          .slice(0,80).map(e=>({
            name:e.name,ph:e.ph,ts:e.ts,tid:e.tid,
            id2:e.id2?.local??e.id2?.global??null,
          })):[];
      const stageProbe=inputLatency&&Boolean(process.env.TASK_INPUT_STAGE_PROBE);
      let stageNameSummary=[],sampleStageSequences=[];
      if(stageProbe&&inputQualified){
        const validRosters=new Set(inputQualified.streams.map(s=>s.streamId));
        const counts=new Map();
        const spanMatches=[];
        for(const e of trace.traceEvents){
          if(!["b","e"].includes(e?.ph)||typeof e.name!=="string"||
             !/^[A-Za-z][A-Za-z0-9:_. /<>-]{0,120}$/.test(e.name)||
             !Number.isSafeInteger(e.pid)||!Number.isSafeInteger(e.tid)||
             !Number.isSafeInteger(e.ts)||e.ts<=0)continue;
          const role=beforeProcess.processInfo.find(p=>p.id===e.pid)?.type;
          if(!validRosters.has(role+"/"+e.pid+"/"+e.tid))continue;
          const id=e.id2?.local??e.id2?.global;
          if(typeof id!=="string"||!/^0x[0-9a-f]+$/i.test(id))continue;
          counts.set(e.name,(counts.get(e.name)??0)+1);
          spanMatches.push({name:e.name,phase:e.ph,atUs:e.ts,
            pid:e.pid,tid:e.tid,id:id.toLowerCase()});
        }
        stageNameSummary=[...counts].sort((a,b)=>b[1]-a[1]).slice(0,75)
          .map(([name,count])=>({name,count}));
        const sources=inputQualified.streams.flatMap(s=>
          s.presentedInputs.slice(0,3).map(item=>({s,item}))).slice(0,6);
        sampleStageSequences=sources.map(({s,item})=>{
          const entries=spanMatches.filter(e=>
            e.pid===Number(s.streamId.split("/")[1])&&
            e.tid===Number(s.streamId.split("/")[2])&&
            e.atUs>=item.generatedUs&&e.atUs<=item.terminatedUs);
          const starts=entries.filter(e=>e.name==="EventLatency"&&
            e.phase==="b"&&e.atUs===item.generatedUs);
          const startId=starts.length===1?starts[0].id:null;
          return {
            durationMs:item.durationMs,startId,
            stages:entries.filter(e=>e.id===startId).slice(0,100).map(e=>({
              name:e.name,phase:e.phase,atOffsetUs:e.atUs-item.generatedUs,
            })),
          };
        });
        console.log("Qualified EventLatency nested compositor stage roster",stage,
          JSON.stringify(stageNameSummary.slice(0,40)));
      }
      if(inputLatency)console.log("Input latency events",stage,
        JSON.stringify({count:eventLatency.length,names:inputEventSummary.slice(0,12),
          samples:inputEventSamples.slice(0,5)}));
      const targetSpanName="SubmitCompositorFrameToPresentationCompositorFrame";
      const targetSpans=trace.traceEvents.filter(event=>
        event?.name===targetSpanName);
      const targetSpanSamples=targetSpans.slice(0,12).map(e=>({
        pid:e.pid,tid:e.tid,ph:e.ph,cat:e.cat,ts:e.ts,dur:e.dur,
        id:e.id,id2:e.id2,scope:e.scope,
        keys:Object.keys(e).slice(0,18),
        argKeys:Object.keys(e.args??{}).slice(0,15),
      }));
      const spanStreamCounts=Object.entries(Object.groupBy(targetSpans,
        e=>String(e.pid)+"/"+String(e.tid))).map(([stream,items])=>({
          stream,count:items.length,ph:Object.fromEntries(
            [...new Set(items.map(e=>e.ph))].map(ph=>[ph,items.filter(e=>e.ph===ph).length])),
        })).sort((a,b)=>b.count-a.count).slice(0,30);
      console.log("WebView2 measured submit-to-presentation trace spans",
        stage,targetSpans.length,JSON.stringify(spanStreamCounts.slice(0,6)));
      // Only category/event type aggregates are retained. Never save
      // compositor trace payloads, URLs, frame pixels or user page data.
      const candidateNames=new Map();
      const categories=new Map();
      for(const e of trace.traceEvents){
        const cat=String(e?.cat??"");
        if(/benchmark|viz|cc/.test(cat)){
          const group=cat.slice(0,100);
          categories.set(group,(categories.get(group)??0)+1);
        }
        const name=String(e?.name??"");
        if(/frame|present|swap|compositor|surface|draw/i.test(name)&&
          /^[a-zA-Z0-9:_ .<>/-]{1,120}$/.test(name)){
          candidateNames.set(name,(candidateNames.get(name)??0)+1);
        }
      }
      const candidateSummary=[...candidateNames].sort((a,b)=>b[1]-a[1])
        .slice(0,70).map(([name,count])=>({name,count}));
      console.log("WebView2 compositor feedback candidates",stage,
        JSON.stringify(candidateSummary.slice(0,14)));

      const sameBirthFrames=qualified.events.every(row=>
        byBirthBefore.has(row.pid)&&
        byBirthBefore.get(row.pid)===byBirthAfter.get(row.pid));
      assert(sameBirthFrames,
        "WebView2 FramePresented source changed PID generation during live trace");
      assert.equal(qualified.unknownProcessIds.length,0,
        "Compositor trace contains FramePresented from unverified CDP PID");
      assert.equal(qualified.malformed,0,
        "Compositor FramePresented markers malformed or lacking timestamp");
      const sourceCallsAfter=(await invoke("composition_probe_evidence")).callCount;
      await ensureSelection(active);
      if(active)assert(sourceCallsAfter>sourceCallsBefore,
        "Composition canvas was not receiving real native attribution polling");
      else assert.equal(sourceCallsAfter,sourceCallsBefore,
        "Total canvas unexpectedly polled Composition attribution");
      assert.deepEqual(errors,[],"Uncaught error during WebView2 presented-frame trace");
      const saved={
        ...qualified,startedAt:traceStartedAt,finishedAt:traceFinishedAt,
        directFramePresentedMarkerCount:trace.traceEvents.filter(e=>
          e?.name==="FramePresented").length,
        traceBytes:bytes,traceReadCount:readCount,
        traceFormat:"CDP ReturnAsStream json; only sanitized FramePresented markers retained",
        activity:activityResult,
        candidateSummary,
        inputEventSummary,inputEventSamples,inputEventCount:eventLatency.length,
        ...(stageProbe?{stageNameSummary,sampleStageSequences}:{}),
        ...(inputQualified?{inputPresentation:inputQualified}:{}),
        relatedSpanNames,
        targetSpanSamples,spanStreamCounts,
        traceCategoryCounts:Object.fromEntries([...categories].sort((a,b)=>b[1]-a[1]).slice(0,20)),
        sourceCalls:sourceCallsAfter-sourceCallsBefore,
        beforeBirth:beforeProcess.identity.members,
        afterBirth:afterProcess.identity.members,
      };
      results.push(saved);
      await writeFile(join(out,"trace-"+stage+".json"),JSON.stringify(saved,null,2));
      if((inputLatency&&(process.env.TASK_INPUT_SOURCE_PROBE||
        process.env.TASK_INPUT_STAGE_PROBE))||
        process.env.TASK_PRESENTATION_PROBE==="1")return {
        passed:false,sourceProbeOnly:true,reason:"Single-stage trace source discovery; not latency qualification",
        inputPresentation:inputQualified,
        ...(stageProbe?{stageNameSummary,sampleStageSequences}:{}),
        inputEventCount:eventLatency.length,inputEventSummary,inputEventSamples,relatedSpanNames,
        candidateSummary,targetSpanSamples,spanStreamCounts,
        traceCategoryCounts:saved.traceCategoryCounts,
        selectedCount:qualified.selectedCount,traceEventCount:qualified.traceEventCount,
      };
    }
    const summary=inputLatency?
      qualifyCompositionInputPresentationStages(inputResults):
      qualifySubmitPresentationStages(results);
    if(strictStageAttribution){
      const actives=summary.phases.filter(p=>p.active);
      assert.equal(actives.length,2,"Expected two active Composition stage windows");
      assert(actives.every(p=>p.pipelineStages?.coverageState===
        "qualified-full-stage-breakdown"&&p.pipelineStages.fullyResolved>=60),
      "Insufficient fully resolved Chromium input-to-presentation pipeline paths");
    }
    const exactBirth=qualifyPresentationRendererBirth(summary,results);
    return {
      ...summary,...exactBirth,
      scope:inputLatency?
        (strictStageAttribution?
          "Stage-complete Chromium EventLatency input-to-presentation feedback in test-owned WebView2, with no causal TASK JS cost inference":
          "Actual Chromium browser-generated MOUSE_MOVED_EVENT to event-associated compositor presentation-feedback stages in test-owned WebView2"):
        "Actual test-owned Windows WebView2 Chromium compositor submit-to-presentation feedback stages during matched Canvas pointer sweeps",
      browser:runtime,
      traceWindows:results.map(x=>({
        stage:x.stage,startedAt:x.startedAt,finishedAt:x.finishedAt,
        traceBytes:x.traceBytes,traceEventCount:x.traceEventCount,
        selectedCount:x.selectedCount,sourceSpanEvents:x.sourceSpanEvents,
        directFramePresentedMarkerCount:x.directFramePresentedMarkerCount,
        ...(inputLatency?{inputPresentation:x.inputPresentation}:{}),
        otherRole:x.otherRole,malformed:x.malformed,
        activity:x.activity,sourceCalls:x.sourceCalls,
      })),
    };
  }finally{
    await cdp.detach().catch(()=>{});
  }
}
