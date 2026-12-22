// Test-owned WebView2 comparison of real Total vs Composition tooltip DOM
// response. Four untraced alternating controls: Total A, Composition A,
// Composition B, Total B. Never implies identical tooltip semantics,
// input-to-photon, physical scanout or an isolated causal resource cost.
import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
import {join} from "node:path";

export const SOURCE="TASK real Total/Composition Canvas pointermove to visible tooltip DOM response in isolated Windows WebView2";
export const LIMITS="Browser PointerEvent.timeStamp to synchronous DOM tooltip check " +
  "is not hardware input-to-photon. A document bubble listener follows the " +
  "respective native Total or React Composition pointer handler; the handlers " +
  "do different work and control p95 differences are observational, not " +
  "the causal incremental cost of Resource Composition. Next rAF runs " +
  "before browser paint; no compositor presentation is claimed.";
const WINDOWS=Object.freeze([
  {name:"total-a",mode:"Total"},
  {name:"composition-a",mode:"Composition"},
  {name:"composition-b",mode:"Composition"},
  {name:"total-b",mode:"Total"},
]);
const POINTS=240;
const DELAY_MS=22;
const FXS=Object.freeze([.16,.25,.37,.51,.64,.76,.83,.88,.92,.955,.975]);
// Composition is stacked from the bottom up. At 11% CPU occupancy a
// mid-height pointer is above EVERY layer, despite fully valid native data.
// Target just inside the plotted baseline (PLOT.bottom = 27px), not the
// visually empty middle of the Canvas. Keep this offset equal for Total.
export const responseProbeY=rect=>{
  assert(rect&&Number.isFinite(rect.y)&&Number.isFinite(rect.height)&&
    rect.height>100,"Missing bounded real Canvas height");
  return rect.y+rect.height-29;
};
const quantile=(values,p)=>{
  assert(values.length>0&&values.every(n=>Number.isFinite(n)&&n>=0&&n<1000));
  const x=[...values].sort((a,b)=>a-b);
  return +x[Math.ceil(x.length*p)-1].toFixed(3);
};
const stats=values=>values.length?{
  count:values.length,
  p50Ms:quantile(values,.5),p95Ms:quantile(values,.95),
  p99Ms:quantile(values,.99),maxMs:quantile(values,1),
}:{count:0};
export function qualifyModeTooltipRows(rows,mode){
  assert(mode==="Total"||mode==="Composition");
  assert(Array.isArray(rows)&&rows.length>=180&&rows.length<=250,
    "Insufficient real Canvas pointermove event coverage");
  const seen=new Set();
  for(const r of rows){
    assert(Number.isInteger(r.seq)&&r.seq>=0&&!seen.has(r.seq),
      "Invalid/recycled tooltip response event sequence");
    seen.add(r.seq);
    for(const field of ["target","visible","contentChanged","positionChanged",
      "visibilityChanged","changed","rafObserved","validEventClock"])
      assert(typeof r[field]==="boolean","Missing bounded browser response state "+field);
    for(const field of ["handlerToDomMs","inputToDomMs","handlerToNextRafMs"])
      assert(r[field]===null||Number.isFinite(r[field])&&r[field]>=0&&
        r[field]<1000,"Unqualified browser response timing "+field);
    assert(r.changed===(r.contentChanged||r.positionChanged||
      r.visibilityChanged),"Inconsistent tooltip DOM state");
    if(r.rafObserved)assert(r.handlerToNextRafMs!==null,
      "Missing next animation callback timing");
    if(r.validEventClock)assert(r.inputToDomMs!==null,
      "Invalid browser event timestamp designated qualified");
  }
  const targeted=rows.filter(r=>r.target);
  const visible=targeted.filter(r=>r.visible);
  const changed=visible.filter(r=>r.changed);
  const content=visible.filter(r=>r.contentChanged);
  const input=changed.filter(r=>r.validEventClock);
  const raf=changed.filter(r=>r.rafObserved);
  return {
    mode,source:SOURCE,
    delivered:rows.length,targeted:targeted.length,
    visible:visible.length,changed:changed.length,
    contentChanged:content.length,unchanged:visible.length-changed.length,
    hidden:targeted.length-visible.length,
    qualifiedInputEventClock:input.length,
    nextRafObserved:raf.length,
    handlerToDomMs:stats(changed.map(r=>r.handlerToDomMs)),
    inputToDomMs:stats(input.map(r=>r.inputToDomMs)),
    handlerToNextRafMs:stats(raf.map(r=>r.handlerToNextRafMs)),
  };
}
export function qualifyModeTooltipWindows(phases){
  assert(Array.isArray(phases)&&phases.length===4,
    "Need all four matched Total/Composition DOM-response windows");
  const summarized=phases.map((p,i)=>{
    const expected=WINDOWS[i];
    assert(p.name===expected.name&&p.mode===expected.mode,
      "Mismatched Total/Composition mode or phase order");
    assert(p.summary?.source===SOURCE&&p.summary.mode===expected.mode&&
      p.summary.delivered>=190&&p.summary.targeted>=190&&
      p.summary.visible>=190&&p.summary.changed>=175&&
      p.summary.contentChanged>=175&&
      p.summary.qualifiedInputEventClock>=175&&
      p.summary.nextRafObserved>=170,
    "Insufficient actual Total/Composition tooltip DOM updates");
    assert(Number.isInteger(p.attributionCalls)&&
      (expected.mode==="Total"?p.attributionCalls===0:p.attributionCalls>0),
    "Native Composition attribution active in wrong chart mode");
    assert(Number.isFinite(p.wallMs)&&p.wallMs>0&&p.wallMs<30000,
      "Unbounded or missing live WebView2 pointer sweep");
    assert(Array.isArray(p.stimulus?.fractions)&&
      p.stimulus.fractions.length===2&&
      p.stimulus.fractions.every(x=>Number.isFinite(x)&&x>=.1&&x<=.99)&&
      p.stimulus.fractions[1]-p.stimulus.fractions[0]>=.08&&
      p.stimulus.pointerMoves===POINTS&&p.stimulus.delayMs===DELAY_MS&&
      p.stimulus.calibratedDistinctSamples>=2,
    "Missing strictly matched measured-sample pointer stimulus");
    assert(p.screenshotWitness?.distinctContents>=2&&
      p.screenshotWitness?.distinctPixels>=2&&
      p.screenshotWitness?.screenshotsPersisted===false,
    "No independently distinguishable in-memory tooltip pixel images");
    return {
      name:p.name,mode:p.mode,summary:p.summary,
      wallMs:p.wallMs,attributionCalls:p.attributionCalls,
      fractions:p.stimulus.fractions,
      screenshotWitness:p.screenshotWitness,
    };
  });
  const matching=summarized[0].fractions;
  assert(summarized.every(p=>p.fractions.length===matching.length&&
    p.fractions.every((x,i)=>x===matching[i])),
  "Total/Composition phases used different pointer positions; invalid matched comparison");
  const a=summarized;
  const event=a.map(p=>p.summary.inputToDomMs.p95Ms);
  const handler=a.map(p=>p.summary.handlerToDomMs.p95Ms);
  assert(event.every(Number.isFinite)&&handler.every(Number.isFinite),
    "Missing qualified comparable browser response distributions");
  const contrast=(x)=>({
    totalMeanOfP95Ms:+((x[0]+x[3])/2).toFixed(3),
    compositionMeanOfP95Ms:+((x[1]+x[2])/2).toFixed(3),
    observationalDifferenceMs:+(((x[1]+x[2]-x[0]-x[3])/2)).toFixed(3),
    p95SequenceMs:x,
    causalIncrementQualified:false,
  });
  return {
    passed:true,source:SOURCE,limitations:LIMITS,
    eventCount:summarized.reduce((n,p)=>n+p.summary.targeted,0),
    comparedModes:["Total","Composition"],
    matchedPointerStimulus:{
      normalizedXFractions:matching,
      yPosition:"29 CSS px above bottom of Canvas, inside Composition CPU stack baseline",
      movesPerPhase:POINTS,delayMs:DELAY_MS,
      imageCheckInMemoryOnly:true,
    },
    observations:{
      browserInputToDom:contrast(event),
      handlerEntryToDom:contrast(handler),
    },
    matchedPhysicalPresentationQualified:false,
    causalIncrementQualified:false,
    phases:summarized,
  };
}

const canvasSelector=mode=>mode==="Total"?
  "canvas.performance-canvas":"canvas.performance-composition-canvas";
const tooltipSelector=mode=>mode==="Total"?
  ".performance-plot-wrap > .performance-plot-tooltip":
  ".performance-composition-plot > .performance-plot-tooltip";

const activate=async(page,mode)=>{
  const total=page.getByRole("button",{name:"Total",exact:true});
  const comp=page.getByRole("button",{name:"Composition",exact:true});
  // Reset to the same measured-history baseline at every ABBA phase.
  // Clicking an already active Composition selection is not equivalent to
  // unmounting/re-entering the heavy history surface and can preserve a stale
  // camera/selection. Both active windows must use fresh source context.
  await total.click();
  await page.locator("canvas.performance-canvas").waitFor({state:"visible"});
  if(mode==="Composition")await comp.click();
  const canvas=page.locator(canvasSelector(mode));
  await canvas.waitFor({state:"visible"});
  assert.equal(await total.getAttribute("aria-pressed"),String(mode==="Total"));
  assert.equal(await comp.getAttribute("aria-pressed"),String(mode==="Composition"));
  if(mode==="Composition"){
    await page.waitForFunction(()=>(
      (document.querySelector(".performance-composition-source")?.textContent??"")
        .includes("measured observations")
    ),null,{timeout:15000});
  }
  return canvas;
};

// Probe two real visible tooltip *sample identities* per mode, in-memory.
// Sample labels are never extracted. Total legitimately short-circuits when
// the nearest historical point did not change, which a naive 240-position
// sweep would incorrectly report as 0-ms / missing events.
const selectStimuli=async({page,canvas,mode,sleep,requiredFractions=null})=>{
  const rect=await canvas.boundingBox();
  assert(rect&&rect.width>300&&rect.height>100,
    "No useful chart geometry for comparable pointer responses");
  const candidates=[];
  let hidden=0,notLayer=0,notTime=0;
  for(const fx of FXS){
    const x=rect.x+rect.width*fx,y=responseProbeY(rect);
    await page.mouse.move(x,y);
    await sleep(45);
    const data=await page.evaluate(({selector})=>{
      const e=document.querySelector(selector);
      if(!(e instanceof HTMLElement)||e.hidden||!e.textContent)return {state:"hidden"};
      const t=e.textContent;
      if(t.startsWith("No attributable"))return {state:"outside-stack"};
      if(t.startsWith("No measurement")||t.startsWith("No measured"))
        return {state:"no-time-observation"};
      let h=2166136261;
      for(let i=0;i<t.length;i++)h=Math.imul(h^t.charCodeAt(i),16777619)>>>0;
      return {state:"measured",token:h,len:t.length};
    },{selector:tooltipSelector(mode)});
    if(data?.state==="measured")candidates.push({fx,token:data.token});
    else if(data?.state==="outside-stack")notLayer++;
    else if(data?.state==="no-time-observation")notTime++;
    else hidden++;
  }
  // Pick a large separation between two genuinely different, visible
  // sampled labels. No process names or values cross into Node evidence.
  const pairs=[];
  for(let i=0;i<candidates.length;i++)
    for(let j=i+1;j<candidates.length;j++){
      const x=candidates[i],y=candidates[j];
      if(x.token!==y.token&&y.fx-x.fx>=.08)
        pairs.push({a:x.fx,b:y.fx,separation:y.fx-x.fx});
    }
  pairs.sort((a,b)=>b.separation-a.separation);
  const chosen=requiredFractions?
    pairs.find(pair=>pair.a===requiredFractions[0]&&
      pair.b===requiredFractions[1]):pairs[0];
  if(!chosen){
    const evidence=await page.evaluate(async()=>{
      let frames=[];
      try{
        const p=await window.__TAURI_INTERNALS__.invoke(
          "get_process_attribution_since",{sequence:0,limit:120});
        frames=p.frames??[];
      }catch{}
      const last=frames.at(-1)?.capturedAt??null;
      const compatible=frames.filter(f=>
        f.cpuSource==="nt-kernel"&&f.systemCpuSource==="nt-processor-time"&&
        typeof f.totalCpu==="number"&&Number.isFinite(f.totalCpu));
      const latest=compatible.at(-1)?.capturedAt??null;
      const issue=document.querySelector(".performance-composition-status")?.textContent??"";
      const empty=document.querySelector(".performance-plot-empty")?.textContent??"";
      return {
        frames:frames.length,compatible:compatible.length,
        latestAgeMs:typeof last==="number"?Date.now()-last:null,
        compatibleAgeMs:typeof latest==="number"?Date.now()-latest:null,
        lastCompatibilityGapMs:typeof last==="number"&&typeof latest==="number"?
          last-latest:null,
        hasIssue:issue.length>0,hasEmpty:empty.length>0,
      };
    });
    throw Error("Source lacks required two different measured "+mode+
      " sample labels; measured="+candidates.length+
      ",unique="+new Set(candidates.map(c=>c.token)).size+
      ",outsideStack="+notLayer+",noTimeObservation="+notTime+",hidden="+hidden+
      ",numericSource="+JSON.stringify(evidence));
  }
  return {rect,fractions:[chosen.a,chosen.b],
    distinctCalibrationSamples:new Set(candidates.map(x=>x.token)).size,
    // In-memory source tokens, not persisted. Test only compares whether
    // two pointer positions target different real measured sample labels.
    measurements:candidates};
};

const install=async(page,{mode})=>page.evaluate(({selector,tooltipSelector})=>{
  if(window.__taskModeResponse)throw Error("Nested diagnostic browser response listener");
  const canvas=document.querySelector(selector);
  const tip=document.querySelector(tooltipSelector);
  if(!(canvas instanceof HTMLCanvasElement)||!(tip instanceof HTMLElement))
    throw Error("Verified Total/Composition DOM tooltip source unavailable");
  const rows=[],start=new WeakMap();let seq=0;
  const snapshot=()=>({
    text:tip.textContent,hidden:tip.hidden,
    x:tip.style.left,y:tip.style.top,
  });
  const capture=e=>{
    if(e.target!==canvas)return;
    start.set(e,{seq:seq++,stamp:e.timeStamp,now:performance.now(),
      before:snapshot()});
  };
  const bubble=e=>{
    const a=start.get(e);if(!a)return;start.delete(e);
    const after=snapshot(),now=performance.now();
    const eventDelay=now-a.stamp;
    const validClock=Number.isFinite(eventDelay)&&eventDelay>=0&&eventDelay<1000;
    const contentChanged=after.text!==a.before.text;
    const positionChanged=after.x!==a.before.x||after.y!==a.before.y;
    const visibilityChanged=after.hidden!==a.before.hidden;
    const row={
      seq:a.seq,target:e.target===canvas,
      visible:!after.hidden&&typeof after.text==="string"&&after.text.length>0,
      contentChanged,positionChanged,visibilityChanged,
      changed:contentChanged||positionChanged||visibilityChanged,
      validEventClock:validClock,
      handlerToDomMs:+(now-a.now).toFixed(3),
      inputToDomMs:validClock?+eventDelay.toFixed(3):null,
      rafObserved:false,handlerToNextRafMs:null,
    };
    rows.push(row);
    requestAnimationFrame(()=>{
      row.rafObserved=true;
      row.handlerToNextRafMs=+(performance.now()-a.now).toFixed(3);
    });
  };
  canvas.addEventListener("pointermove",capture,true);
  document.addEventListener("pointermove",bubble);
  window.__taskModeResponse={
    stop:()=>{
      canvas.removeEventListener("pointermove",capture,true);
      document.removeEventListener("pointermove",bubble);
      delete window.__taskModeResponse;
      return rows;
    },
  };
},{selector:canvasSelector(mode),tooltipSelector:tooltipSelector(mode)});
const collect=async page=>page.evaluate(()=>{
  if(!window.__taskModeResponse)throw Error("No diagnostic DOM response listener");
  return window.__taskModeResponse.stop();
});
const cleanup=async page=>page.evaluate(()=>{
  if(window.__taskModeResponse)window.__taskModeResponse.stop();
}).catch(()=>{});

// Pixel witness outside timed observation; use only distinct pixel hashes and
// content tokens, never persist screenshots or tooltip text.
const pixelWitness=async({page,canvas,mode,rect,fractions,sleep})=>{
  const tip=page.locator(tooltipSelector(mode));
  const {createHash}=await import("node:crypto");
  const contents=new Set(),pixels=new Set();
  for(const fx of fractions){
    await page.mouse.move(rect.x+rect.width*fx,responseProbeY(rect));
    await sleep(100);
    const data=await tip.evaluate(el=>{
      if(el.hidden||!el.textContent)return null;
      let h=2166136261;
      for(const char of el.textContent)h=Math.imul(h^char.charCodeAt(0),16777619)>>>0;
      return h;
    });
    if(data==null)continue;
    const screenshot=await tip.screenshot({timeout:10000,animations:"disabled"});
    assert(screenshot.length>100,"No actual WebView2 tooltip pixels");
    contents.add(data);
    pixels.add(createHash("sha256").update(screenshot).digest("hex"));
  }
  return {
    source:"test-owned WebView2 tooltip locator pixel screenshot, compared only in memory",
    distinctContents:contents.size,distinctPixels:pixels.size,
    screenshotsPersisted:false,physicalMonitorPresented:false,
  };
};

export async function runModeResponseComparison({page,out,sleep,invoke,errors}){
  assert(page&&out&&typeof invoke==="function"&&Array.isArray(errors));
  const phases=[];
  await page.getByRole("button",{name:"Performance",exact:true}).click();
  await page.locator("canvas.performance-canvas").waitFor({state:"visible"});
  // Both modes use the current observed CPU history; the first Total control
  // can need a small measured native history before two distinct points exist.
  await sleep(4500);
  try{
    const preflight=[];
    for(const mode of ["Total","Composition"]){
      const c=await activate(page,mode);
      await sleep(800);
      preflight.push(await selectStimuli({page,canvas:c,mode,sleep}));
    }
    const totalMap=new Map(preflight[0].measurements.map(x=>[x.fx,x.token]));
    const compMap=new Map(preflight[1].measurements.map(x=>[x.fx,x.token]));
    const common=[];
    for(let i=0;i<FXS.length;i++)for(let j=i+1;j<FXS.length;j++){
      const a=FXS[i],b=FXS[j];
      if(b-a<.08)continue;
      if(totalMap.has(a)&&totalMap.has(b)&&totalMap.get(a)!==totalMap.get(b)&&
        compMap.has(a)&&compMap.has(b)&&compMap.get(a)!==compMap.get(b))
        common.push([a,b]);
    }
    common.sort((a,b)=>(b[1]-b[0])-(a[1]-a[0]));
    assert(common.length>0,
      "No exact shared normalized Canvas pointer fractions reached distinct measured sample labels in both Total and Composition; matched comparison cannot qualify");
    const matchedFractions=common[0];
    console.log("Matched Total/Composition response stimulus",JSON.stringify({
      fractions:matchedFractions,totalDistinct:preflight[0].distinctCalibrationSamples,
      compositionDistinct:preflight[1].distinctCalibrationSamples,
    }));
    for(const {name,mode} of WINDOWS){
      const canvas=await activate(page,mode);
      await sleep(1000);
      const calibration=await selectStimuli({page,canvas,mode,sleep,
        requiredFractions:matchedFractions});
      // Selectors are distinct and verify exact live DOM modes; don't reuse
      // previous page references after React unmount/remount.
      const callsBefore=(await invoke("composition_probe_evidence")).callCount;
      await install(page,{mode});
      const start=Date.now();
      try{
        for(let i=0;i<POINTS;i++){
          const fx=calibration.fractions[i%2];
          await page.mouse.move(
            calibration.rect.x+calibration.rect.width*fx,
            responseProbeY(calibration.rect),
          );
          await sleep(DELAY_MS);
        }
        await sleep(100);
      }catch(error){await cleanup(page);throw error}
      const rows=await collect(page);
      const summary=qualifyModeTooltipRows(rows,mode);
      const attributionCalls=(await invoke("composition_probe_evidence")).callCount-
        callsBefore;
      assert.deepEqual(errors,[],"Uncaught TASK renderer errors during Total/Composition comparison");
      const witness=await pixelWitness({page,canvas,mode,
        rect:calibration.rect,fractions:calibration.fractions,sleep});
      const phase={
        name,mode,summary,wallMs:Date.now()-start,
        attributionCalls,screenshotWitness:witness,
        // The sampled positions are viewport-relative fractions, not actual
        // input coordinates or screen location.
        stimulus:{pointerMoves:POINTS,delayMs:DELAY_MS,
          fractions:calibration.fractions,
          calibratedDistinctSamples:calibration.distinctCalibrationSamples},
        rows,
      };
      await writeFile(join(out,"mode-"+name+".json"),
        JSON.stringify(phase,null,2)+"\n");
      phases.push(phase);
      console.log("TASK real Total/Composition tooltip response",name,JSON.stringify({
        events:summary.targeted,visible:summary.visible,changed:summary.changed,
        contentChanged:summary.contentChanged,eventToDomP95Ms:summary.inputToDomMs.p95Ms,
        handlerP95Ms:summary.handlerToDomMs.p95Ms,
        calibration:phase.stimulus,
        nativeCalls:attributionCalls,
      }));
    }
    return qualifyModeTooltipWindows(phases);
  }finally{await cleanup(page)}
}
