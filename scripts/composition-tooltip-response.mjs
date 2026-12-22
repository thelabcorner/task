// Diagnostic-only response of TASK's actual Composition tooltip to real
// WebView2 pointer events. This is a renderer DOM-response/next-rAF timing,
// deliberately NOT frame-present, physical pixels, GPU latency or input-to-photon.
// The installed TASK app, production chart and profile are never instrumented.
import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
import {join} from "node:path";
import {readTraceFromCdp} from "./composition-webview2-presentation.mjs";

export const TOOLTIP_SOURCE=
  "WebView2 DOM pointermove capture to TASK Composition tooltip update at document bubble";
export const TOOLTIP_LIMITS=
  "DOM tooltip update is directly observed after the React pointer handler, " +
  "before browser paint; next requestAnimationFrame callback precedes rendering " +
  "and does not prove an image was physically presented. Event.timeStamp is " +
  "browser input event time, not a hardware interrupt. CDP input and page " +
  "listeners add overhead; traced vs untraced runs are short observational " +
  "comparisons, not isolated causal tracer cost.";
const POINTS=240,DELAY_MS=22;
const WINDOWS=Object.freeze([
  {stage:"no-trace-a",tracing:false},
  {stage:"trace-a",tracing:true},
  {stage:"trace-b",tracing:true},
  {stage:"no-trace-b",tracing:false},
]);
const numericPercentiles=values=>{
  const sorted=[...values].sort((a,b)=>a-b);
  if(!sorted.length)return {count:0};
  assert(sorted.every(x=>Number.isFinite(x)&&x>=0&&x<=5000),
    "Invalid diagnostic response time");
  const q=p=>+sorted[Math.ceil(p*sorted.length)-1].toFixed(3);
  return {count:sorted.length,p50Ms:q(.5),p95Ms:q(.95),
    p99Ms:q(.99),maxMs:q(1)};
};
export function summarizeTooltipRows(rows){
  assert(Array.isArray(rows)&&rows.length>=190&&rows.length<=260,
    "Missing bounded input events from real Composition Canvas: "+
      (Array.isArray(rows)?rows.length:"not-array")+"/"+POINTS);
  const ids=new Set();
  for(const r of rows){
    assert(Number.isInteger(r.seq)&&r.seq>=0&&!ids.has(r.seq),
      "Repeated or invalid pointer event sequence");
    ids.add(r.seq);
    assert(Number.isFinite(r.captureToDocumentBubbleMs)&&
      r.captureToDocumentBubbleMs>=0&&r.captureToDocumentBubbleMs<1000,
      "Missing synchronous document bubble response");
    assert(typeof r.visible==="boolean"&&typeof r.domChanged==="boolean"&&
      typeof r.rafObserved==="boolean"&&typeof r.matchesTarget==="boolean",
    "Unqualified tooltip DOM response");
    assert(r.eventToDomMs===null||
      Number.isFinite(r.eventToDomMs)&&r.eventToDomMs>=0&&r.eventToDomMs<1000,
    "Browser input event timestamp cannot be independently qualified");
    assert(r.rafMs===null||
      Number.isFinite(r.rafMs)&&r.rafMs>=0&&r.rafMs<5000,
    "Missing bounded post-event animation callback timestamp");
    if(r.rafObserved)assert(r.rafMs!==null,
      "Frame callback marked observed without timing");
  }
  const seen=rows.filter(r=>r.matchesTarget);
  assert(seen.length>=190,
    "Real mouse move event did not target the Composition Canvas");
  const visible=seen.filter(r=>r.visible);
  const changed=visible.filter(r=>r.domChanged);
  const eventClock=seen.filter(r=>r.eventToDomMs!==null);
  const raf=seen.filter(r=>r.rafObserved);
  return {
    source:TOOLTIP_SOURCE,
    deliveredPointerEvents:rows.length,
    targetCanvasEvents:seen.length,
    visibleTooltipEvents:visible.length,
    changedTooltipEvents:changed.length,
    // Invisibility is never classified as a 0ms response.
    invisibleOrUnchanged:seen.length-changed.length,
    eventTimestampQualified:eventClock.length,
    nextRafObserved:raf.length,
    captureToDomMs:numericPercentiles(visible.map(r=>r.captureToDocumentBubbleMs)),
    eventToDomMs:numericPercentiles(eventClock.filter(r=>r.visible).map(r=>r.eventToDomMs)),
    captureToNextRafMs:numericPercentiles(raf.map(r=>r.rafMs)),
  };
}
export function qualifyTooltipTraceWindows(phases){
  assert(Array.isArray(phases)&&phases.length===4,
    "Require four matched ABBA tooltip windows");
  for(let i=0;i<phases.length;i++){
    const phase=phases[i],control=WINDOWS[i];
    assert(phase.stage===control.stage&&phase.tracing===control.tracing,
      "Tooltip tracing ABBA control ordering changed");
    assert(phase.summary?.source===TOOLTIP_SOURCE&&
      phase.summary.targetCanvasEvents>=190&&
      phase.summary.visibleTooltipEvents>=190&&
      phase.summary.changedTooltipEvents>=185&&
      phase.summary.nextRafObserved>=180,
    "Insufficient real TASK tooltip DOM/animation-frame coverage");
    assert(phase.summary.eventTimestampQualified>=190,
      "Cannot qualify browser event-to-DOM latency clock");
    if(control.tracing){
      assert(Number.isInteger(phase.traceBytes)&&phase.traceBytes>0&&
        phase.traceBytes<=24*1024*1024,
      "Traced control missing bounded native Chromium trace");
    }else{
      assert(phase.traceBytes===null,
        "Untraced control was accidentally recorded with Chromium tracing");
    }
  }
  const p=key=>phases.map(x=>x.summary[key].p95Ms);
  const effects={
    captureToDomMs:p("captureToDomMs"),
    eventToDomMs:p("eventToDomMs"),
    captureToNextRafMs:p("captureToNextRafMs"),
  };
  const estimates={};
  for(const [name,values] of Object.entries(effects)){
    assert(values.every(Number.isFinite),"No qualified tooltip timing percentile");
    const untraced=(values[0]+values[3])/2;
    const traced=(values[1]+values[2])/2;
    estimates[name]={
      untracedMeanOfP95Ms:+untraced.toFixed(3),
      tracedMeanOfP95Ms:+traced.toFixed(3),
      observedDifferenceMs:+(traced-untraced).toFixed(3),
      sequenceP95Ms:values,
    };
  }
  return {
    passed:true,source:TOOLTIP_SOURCE,limits:TOOLTIP_LIMITS,
    eventCount:phases.reduce((n,p)=>n+p.summary.targetCanvasEvents,0),
    traceOverheadEvidence:{
      kind:"ABBA observational, 4 within-host windows, not randomized",
      qualifiedCausalEffect:false,
      estimates,
    },
    phases:phases.map(({stage,tracing,summary,traceBytes,wallMs})=>({
      stage,tracing,summary,traceBytes,wallMs,
    })),
  };
}

export function qualifyTooltipPixelEvidence(probe){
  assert(probe&&probe.captureMethod==="Playwright locator screenshot over verified diagnostic WebView2 CDP"&&
    Number.isInteger(probe.candidatePositions)&&probe.candidatePositions>=2&&
    probe.candidatePositions<=30&&
    probe.distinctVisibleTooltipContents>=2&&
    probe.competingRenderedPixelHashes>=2&&
    probe.screenshotsPersisted===false,
  "No two distinct, qualified tooltip render snapshots; do not claim pixel evidence");
  return {
    passed:true,
    source:"Actual test-owned WebView2 CDP tooltip element screenshot pixel change after two distinct pointer responses",
    captures:probe.competingRenderedPixelHashes,
    candidatePositions:probe.candidatePositions,
    screenshotsPersisted:false,
    physicalMonitorPresentationQualified:false,
    caveat:"Screenshot pixels prove WebView2's compositor produced distinguishable DOM tooltip images; they do NOT prove monitor scanout, input-to-photon latency or that an installed TASK app behaved identically.",
  };
}
export async function captureTooltipPixelWitness({page,canvas,tooltip,sleep}){
  const rect=await canvas.boundingBox();
  assert(rect&&rect.width>240&&rect.height>100);
  const candidates=[];
  const seen=new Map();
  const hashBytes=async value=>{
    const {createHash}=await import("node:crypto");
    return createHash("sha256").update(value).digest("hex");
  };
  const fractions=[
    [.98,.42],[.94,.53],[.89,.33],[.80,.55],[.70,.42],
    [.60,.52],[.50,.38],[.42,.60],[.32,.42],[.22,.58],
    [.92,.65],[.85,.72],[.75,.25],[.63,.75],[.40,.27],
    [.26,.35],[.12,.5],[.96,.75],[.55,.65],[.08,.31],
  ];
  let inspected=0;
  for(const [fx,fy] of fractions){
    inspected++;
    await page.mouse.move(rect.x+rect.width*fx,rect.y+rect.height*fy);
    await sleep(85);
    const state=await tooltip.evaluate(el=>{
      const text=el.textContent??"";
      let id=2166136261;
      for(let i=0;i<text.length;i++){
        id=Math.imul(id^text.charCodeAt(i),16777619)>>>0;
      }
      return {visible:!el.hidden&&text.length>0,
        contentToken:id,characterCount:text.length};
    });
    if(!state.visible)continue;
    if(seen.has(state.contentToken))continue;
    // Both content and actual compositor screenshot bytes are obtained
    // after the pointer-driven DOM update, outside the latency windows.
    // Screenshot bytes are never written to disk or included in reports.
    const pixels=await tooltip.screenshot({timeout:10000,animations:"disabled"});
    assert(Buffer.isBuffer(pixels)&&pixels.length>=128,
      "CDP tooltip screenshot returned no rendered pixels");
    const checksum=await hashBytes(pixels);
    seen.set(state.contentToken,checksum);
    candidates.push({contentToken:state.contentToken,pixelChecksum:checksum});
    if(candidates.length>=2)break;
  }
  return qualifyTooltipPixelEvidence({
    captureMethod:"Playwright locator screenshot over verified diagnostic WebView2 CDP",
    candidatePositions:inspected,
    distinctVisibleTooltipContents:seen.size,
    competingRenderedPixelHashes:new Set([...seen.values()]).size,
    screenshotsPersisted:false,
  });
}

const install=async(page,phase)=>page.evaluate(phase=>{
  if(window.__taskTooltipResponseObserver)
    throw Error("Nested experimental tooltip observer");
  const canvas=document.querySelector("canvas.performance-composition-canvas");
  const tooltip=document.querySelector(
    ".performance-composition-plot .performance-plot-tooltip");
  if(!(canvas instanceof HTMLCanvasElement)||!(tooltip instanceof HTMLElement))
    throw Error("Diagnostic tooltip source missing from actual Composition DOM");
  const rows=[],starts=new WeakMap();
  let seq=0;
  const snapshot=()=>({
    hidden:tooltip.hidden,content:tooltip.textContent,
    left:tooltip.style.left,top:tooltip.style.top,
  });
  const capture=e=>{
    if(e.target!==canvas)return;
    const now=performance.now(),before=snapshot();
    starts.set(e,{seq:seq++,before,capture:now,eventStamp:e.timeStamp});
  };
  const bubble=e=>{
    const entry=starts.get(e);
    if(!entry)return;
    starts.delete(e);
    const now=performance.now();
    const after=snapshot();
    const elapsed=now-entry.eventStamp;
    const timestampQualified=Number.isFinite(elapsed)&&
      elapsed>=0&&elapsed<1000;
    const row={
      seq:entry.seq,matchesTarget:e.target===canvas,
      visible:!after.hidden&&Boolean(after.content),
      domChanged:after.hidden!==entry.before.hidden||
        after.content!==entry.before.content||
        after.left!==entry.before.left||after.top!==entry.before.top,
      captureToDocumentBubbleMs:+(now-entry.capture).toFixed(3),
      eventToDomMs:timestampQualified?+elapsed.toFixed(3):null,
      rafObserved:false,rafMs:null,
    };
    rows.push(row);
    requestAnimationFrame(()=>{
      row.rafObserved=true;
      row.rafMs=+(performance.now()-entry.capture).toFixed(3);
    });
  };
  canvas.addEventListener("pointermove",capture,true);
  document.addEventListener("pointermove",bubble,false);
  window.__taskTooltipResponseObserver={
    phase,rows,
    stop:()=>{
      canvas.removeEventListener("pointermove",capture,true);
      document.removeEventListener("pointermove",bubble,false);
      delete window.__taskTooltipResponseObserver;
      // Only numeric responses and counts cross into Node. Never send
      // tooltip strings, pointer coordinates, frame pixels or URLs.
      return rows;
    },
  };
},phase);

const collect=async(page)=>page.evaluate(()=>{
  const obs=window.__taskTooltipResponseObserver;
  if(!obs)throw Error("Missing diagnostic tooltip response observer");
  return obs.stop();
});
const cleanup=async(page)=>page.evaluate(()=>{
  if(window.__taskTooltipResponseObserver)
    window.__taskTooltipResponseObserver.stop();
}).catch(()=>{});

export async function runCompositionTooltipTraceOverhead({
  page,browser,out,sleep,invoke,errors,
}){
  assert(page&&browser&&Array.isArray(errors));
  const total=page.getByRole("button",{name:"Total",exact:true});
  const comp=page.getByRole("button",{name:"Composition",exact:true});
  const canvas=page.locator("canvas.performance-composition-canvas");
  const tooltip=page.locator(".performance-composition-plot .performance-plot-tooltip");
  const cdp=await browser.newBrowserCDPSession();
  const phases=[];
  try{
    await page.getByRole("button",{name:"Performance",exact:true}).click();
    await page.locator("canvas.performance-canvas").waitFor({state:"visible"});
    await total.click();
    await canvas.waitFor({state:"hidden"});
    await comp.click();
    await canvas.waitFor({state:"visible"});
    await page.waitForFunction(()=>(
      (document.querySelector(".performance-composition-source")?.textContent??"")
        .includes("measured observations")
    ),null,{timeout:20000});
    const verifyComposition=async()=>{
      assert.equal(await total.getAttribute("aria-pressed"),"false");
      assert.equal(await comp.getAttribute("aria-pressed"),"true");
      assert(await canvas.isVisible());
    };
    await verifyComposition();
    await sleep(1400);
    for(const {stage,tracing} of WINDOWS){
      await verifyComposition();
      const rect=await canvas.boundingBox();
      assert(rect&&rect.width>240&&rect.height>100,
        "Composition Canvas cannot receive qualified pointer sweep");
      // Warm up a pointer position outside the measured chart area and
      // allow pending React/rAF work to settle before installing listeners.
      await page.mouse.move(rect.x+22,rect.y+22);
      await sleep(350);
      await install(page,stage);
      let traceBytes=null,traceEventCount=null;
      const startCalls=(await invoke("composition_probe_evidence")).callCount;
      const sweep=async()=>{
        const start=Date.now();
        for(let i=0;i<POINTS;i++){
          const t=(i%120)/119;
          const wave=Math.floor(i/120)%2===0?t:1-t;
          const x=rect.x+18+wave*(rect.width-36);
          const y=rect.y+rect.height*(.4+.08*Math.sin(i/8));
          await page.mouse.move(x,y);
          await sleep(DELAY_MS);
        }
        return Date.now()-start;
      };
      let wallMs;
      try{
        if(tracing){
          const result=await readTraceFromCdp(cdp,sweep,{
            categories:"benchmark,viz,input,input.scrolling,latencyInfo",
          });
          wallMs=result.activityResult;
          traceBytes=result.bytes;
          traceEventCount=result.trace.traceEvents?.length??null;
        }else{
          wallMs=await sweep();
        }
        await sleep(90);
      }finally{
        // Even a failed trace must not leave document listeners installed.
        // Preserve rows only on a successful, fully bounded acquisition.
        if(!Number.isFinite(wallMs))await cleanup(page);
      }
      const rows=await collect(page);
      let summary;
      try{summary=summarizeTooltipRows(rows)}
      catch(error){
        await writeFile(join(out,"rejected-tooltip-"+stage+"-coverage.json"),
          JSON.stringify({stage,tracing,reason:String(error),
            deliveredPointerEvents:rows.length,expectedPointerMoves:POINTS,
            traceBytes,traceEventCount,wallMs,
            source:"uncertified coverage of real Composition canvas pointer events",
            // Capture only the same whitelisted numeric fields used in
            // accepted evidence; never save tooltip text or coordinates.
            rows:rows.slice(0,260),
          },null,2)+"\n");
        throw error;
      }
      const afterCalls=(await invoke("composition_probe_evidence")).callCount;
      assert(afterCalls>startCalls,"Live native Composition attribution stopped");
      assert.deepEqual(errors,[],"Renderer error during tooltip response qualification");
      assert(await tooltip.count()===1);
      await verifyComposition();
      const sanitized={stage,tracing,summary,wallMs,
        traceBytes,traceEventCount,nativeAttributionCalls:afterCalls-startCalls,
        // Source rows contain no tooltip text, pixels, coordinates, URLs or
        // potentially private process-name content.
        rows,
      };
      await writeFile(join(out,"tooltip-"+stage+".json"),
        JSON.stringify(sanitized,null,2)+"\n");
      phases.push(sanitized);
      console.log("Composition tooltip response",stage,JSON.stringify({
        events:summary.targetCanvasEvents,visible:summary.visibleTooltipEvents,
        changed:summary.changedTooltipEvents,domP95:summary.eventToDomMs.p95Ms,
        rafP95:summary.captureToNextRafMs.p95Ms,traceBytes,
      }));
    }
    const qualified=qualifyTooltipTraceWindows(phases);
    const pixelWitness=await captureTooltipPixelWitness({
      page,canvas,tooltip,sleep,
    });
    return {...qualified,pixelWitness};
  }finally{
    await cleanup(page);
    await cdp.detach().catch(()=>{});
  }
}
