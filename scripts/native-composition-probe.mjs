// Live native IPC + real WebView2 renderer acceptance in the diagnostics-only
// host. This script never launches task.exe or accesses its production profile.
import assert from "node:assert/strict";
import {spawn,execFile} from "node:child_process";
import {promisify} from "node:util";
import {existsSync} from "node:fs";
import {createHash} from "node:crypto";
import {mkdir,mkdtemp,rm,writeFile,realpath,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {basename,join,resolve} from "node:path";
import {createServer} from "node:net";
import {chromium} from "playwright-core";
import {runCompositionDiagnosticSoak} from "./composition-diagnostic-soak.mjs";
import {runCompositionRetentionCycles} from "./composition-retention-cycles.mjs";
import {runCompositionNormalSampling} from "./composition-normal-sampling.mjs";
import {qualifyGpuDxgiMapping} from "./composition-gpu-adapter-mapping.mjs";
import {runCompositionPresentation} from "./composition-webview2-presentation.mjs";
import {runCompositionTooltipTraceOverhead} from "./composition-tooltip-response.mjs";
import {runModeResponseComparison} from "./composition-mode-response.mjs";

const fullWindow=process.argv.includes("--full-window");
const soak=process.argv.includes("--soak");
const retentionCycles=process.argv.includes("--retention-cycles");
const normalSampling=process.argv.includes("--normal-sampling");
const gpuAdapterMap=process.argv.includes("--gpu-adapter-map");
const gpuMemory=process.argv.includes("--gpu-memory")||gpuAdapterMap;
const gpuEngine=process.argv.includes("--gpu-engines");
const modeResponse=process.argv.includes("--mode-response");
const tooltipResponse=process.argv.includes("--tooltip-response");
const inputStages=process.argv.includes("--input-stages");
const inputLatency=process.argv.includes("--input-latency")||inputStages;
const presentation=process.argv.includes("--presentation")||inputLatency;
assert(!modeResponse||(!tooltipResponse&&!presentation&&!gpuEngine&&!gpuMemory&&
  !normalSampling&&!fullWindow&&!soak&&!retentionCycles),
  "Matched mode response requires a standalone diagnostic host");
assert(!tooltipResponse||(!presentation&&!gpuEngine&&!gpuMemory&&
  !normalSampling&&!fullWindow&&!soak&&!retentionCycles),
  "Tooltip response requires an isolated diagnostic-only host");
assert(!presentation||(!gpuEngine&&!gpuMemory&&!normalSampling&&!fullWindow&&!soak&&!retentionCycles),
  "WebView2 compositor presentation trace requires an isolated standalone diagnostic run");
const adapterCensus=gpuAdapterMap||gpuEngine;
assert(!gpuEngine||(!gpuMemory&&!normalSampling&&!fullWindow&&!soak&&!retentionCycles),
  "GPU engine qualification needs its own isolated live diagnostic host");
assert(!gpuMemory||(!normalSampling&&!fullWindow&&!soak&&!retentionCycles),
  "GPU memory qualification runs only in its own live diagnostic host");
assert(!normalSampling||(!fullWindow&&!soak&&!retentionCycles),
  "Ordinary native sampling must not run in a synthetic fixture");
assert((!soak&&!retentionCycles)||(fullWindow&&!(soak&&retentionCycles)),
  "Retention diagnostics require one explicit isolated --full-window fixture mode");
const executable=await realpath(resolve(process.argv.slice(2).find(arg=>
  arg!=="--full-window"&&arg!=="--soak"&&arg!=="--retention-cycles"&&arg!=="--normal-sampling"&&arg!=="--gpu-memory"&&arg!=="--gpu-adapter-map"&&arg!=="--gpu-engines"&&arg!=="--presentation"&&arg!=="--input-latency"&&arg!=="--input-stages"&&arg!=="--tooltip-response"&&arg!=="--mode-response")??
  "src-tauri/target/debug/task-composition-probe.exe"));
assert.equal(basename(executable).toLowerCase(),"task-composition-probe.exe",
  "Refuse to launch an installed or ordinary TASK executable");
assert(existsSync(executable));
const out=resolve(modeResponse?"artifacts/resource-composition-mode-response":
  tooltipResponse?"artifacts/resource-composition-tooltip-response":
  inputStages?"artifacts/resource-composition-input-stages":
  inputLatency&&process.env.TASK_INPUT_STAGE_PROBE?
    "artifacts/resource-composition-input-stage-probe":
  inputLatency?"artifacts/resource-composition-input-latency":
  presentation?"artifacts/resource-composition-presentation":
  gpuEngine?"artifacts/resource-composition-gpu-engines":
  gpuAdapterMap?"artifacts/resource-composition-gpu-adapter-map":
  gpuMemory?"artifacts/resource-composition-gpu-memory":
  normalSampling?"artifacts/resource-composition-normal-sampling":
  retentionCycles?"artifacts/resource-composition-retention-cycles":
  soak?"artifacts/resource-composition-soak":
  fullWindow?"artifacts/resource-composition-full-window":"artifacts/resource-composition-native");
await mkdir(out,{recursive:true});
const listen=createServer();
await new Promise((ok,fail)=>{listen.once("error",fail);listen.listen(0,"127.0.0.1",ok)});
const port=listen.address().port;
await new Promise(ok=>listen.close(ok));
const endpoint="http://127.0.0.1:"+port;
const profile=await mkdtemp(join(tmpdir(),"task-composition-probe-"));
const env={...process.env,
  TASK_COMPOSITION_PROBE_DATA:profile,
  TASK_COMPOSITION_PROBE_PORT:String(port),
  WEBVIEW2_USER_DATA_FOLDER:join(profile,"webview"),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
    "--remote-debugging-address=127.0.0.1 --remote-debugging-port="+port,
};
delete env.TASK_BRIDGE_READY_EVENT;
delete env.TASK_COMPOSITION_PROBE_FIXTURE;
if(fullWindow)env.TASK_COMPOSITION_PROBE_FIXTURE="full-window";
const launchedAfterUtc=new Date().toISOString();
const child=spawn(executable,[],{env,windowsHide:true,stdio:["ignore","pipe","pipe"]});
let output="",spawnError=null;
child.on("error",error=>{spawnError=error});
for(const stream of [child.stdout,child.stderr])stream.on("data",chunk=>{
  output=(output+chunk.toString()).slice(-6000);
});
const sleep=ms=>new Promise(ok=>setTimeout(ok,ms));
let browser,page,verified=false;
const report={passed:false,scope:fullWindow
  ?"SYNTHETIC 2000-process/360-frame Rust store; production frontend and real Windows WebView2 IPC; no native sampling, archives or installed app"
  :modeResponse?"diagnostic host; real Total and Composition tooltip DOM response using calibrated distinct measured sample points; no causal production UI/GPU timing or installed app"
  :tooltipResponse?"diagnostic host; TASK Composition tooltip DOM response and ABBA Chromium tracing on/off observation, not GPU presentation or hardware input latency"
  :inputLatency?"diagnostic host; opt-in WebView2 Chromium EventLatency source qualification under matched Total/Composition pointer sweeps; no ETW, installed app or renderer code changes"
  :presentation?"diagnostic host; actual WebView2 compositor presentation-feedback timestamps under matched Total/Composition pointer sweeps; no ETW, installed app or renderer code changes"
  :gpuEngine?"diagnostic host; live WDDM per-process GPU Engine utilization and bookended read-only DXGI adapter census; no VRAM residency, frame present timing, ETW, archive or installed app"
  :gpuAdapterMap?"diagnostic host; live WDDM process allocation counters and bookended read-only DXGI adapter census; no physical VRAM residency, ETW, archive or installed app"
  :gpuMemory?"diagnostic host; live native monitor plus opt-in read-only WDDM GPU Process Memory counters; no ETW, archive or installed app"
  :"diagnostic host; production frontend, real Windows WebView2 and native read-only sampler; no optional collectors, archive or installed app",
  startedAt:new Date().toISOString()};
const execFileAsync=promisify(execFile);
const captureDxgi=async(stage)=>{
  const {stdout}=await execFileAsync("powershell.exe",[
    "-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass",
    "-File",resolve("scripts/composition-dxgi-adapters.ps1"),
  ],{windowsHide:true,timeout:30000,maxBuffer:262144});
  const census=JSON.parse(stdout.trim());
  await writeFile(join(out,"dxgi-"+stage+".json"),JSON.stringify(census,null,2));
  return census;
};
const stats=values=>{
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  if(!sorted.length)return {count:0};
  const q=p=>+sorted[Math.floor((sorted.length-1)*p)].toFixed(3);
  return {count:sorted.length,p50Ms:q(.5),p95Ms:q(.95),p99Ms:q(.99),maxMs:q(1)};
};
try{
  let connected=false;
  for(let i=0;i<120;i++){
    if(spawnError)throw spawnError;
    assert.equal(child.exitCode,null,"Probe exited before WebView2: "+output);
    try{
      if((await fetch(endpoint+"/json/version",{signal:AbortSignal.timeout(500)})).ok){
        connected=true;break;
      }
    }catch{}
    await sleep(250);
  }
  assert(connected,"Test-owned WebView2 endpoint did not become ready: "+output);
  browser=await chromium.connectOverCDP(endpoint,{timeout:15000});
  const isApp=url=>{
    try{const parsed=new URL(url);return parsed.hostname==="tauri.localhost"||
      parsed.protocol==="tauri:"&&parsed.hostname==="localhost"}catch{return false}
  };
  for(let i=0;i<60;i++){
    page=browser.contexts().flatMap(context=>context.pages()).find(p=>isApp(p.url()));
    if(page)break;
    await sleep(250);
  }
  assert(page,"No application page in the test-owned WebView2 runtime");
  page.setDefaultTimeout(20000);
  await page.waitForFunction(()=>typeof window.__TAURI_INTERNALS__?.invoke==="function");
  const identity=await page.evaluate(()=>window.__TAURI_INTERNALS__.invoke("composition_probe_identity"));
  assert.equal(identity.pid,child.pid,"CDP page must belong to the exact child we started");
  assert.equal(identity.identifier,"dev.thelabcorner.task.composition-probe");
  const expectedFrontendHash=createHash("sha256")
    .update(await readFile(resolve("dist/index.html"))).digest("hex");
  assert.equal(identity.frontendIndexSha256,expectedFrontendHash,
    "stale native diagnostic frontend: rebuild Rust after the Vite build");
  assert.equal(identity.scope,fullWindow?"synthetic-full-window-no-archive":"read-only-monitor-no-archive");
  if(!fullWindow){
    const denied=await page.evaluate(async()=>{
      const commands=[
        ["composition_probe_begin_churn",{}],
        ["composition_probe_advance_fixture_batch",{count:1}],
      ];
      const results=[];
      for(const [command,args] of commands){
        try{
          await window.__TAURI_INTERNALS__.invoke(command,args);
          results.push(false);
        }catch(error){
          results.push(String(error).includes("unavailable in live mode"));
        }
      }
      return results;
    });
    assert.deepEqual(denied,[true,true],
      "synthetic fixture mutation commands must be unavailable in live native mode");
  }
  verified=true;
  console.log("Verified isolated native diagnostic identity",identity.identifier);
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.evaluate(()=>{
    const p=window.__compositionProbe={paints:[],rafIntervals:[]};
    // Time the synchronous canvas-paint callback, not GPU presentation.
    // The microtask executes after the current JS callback returns.
    const fill=CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.fillRect=function(x,y,...args){
      if(this.canvas.classList.contains("performance-composition-canvas")&&x===0&&y===0){
        const start=performance.now();
        queueMicrotask(()=>{
          p.paints.push(performance.now()-start);
          if(p.paints.length>512)p.paints.shift();
        });
      }
      return fill.call(this,x,y,...args);
    };
  });
  if(modeResponse){
    const invoke=(command,args={})=>page.evaluate(({command,args})=>
      window.__TAURI_INTERNALS__.invoke(command,args),{command,args});
    const measurement=await runModeResponseComparison({
      page,out,sleep,invoke,errors,
    });
    report.modeResponseQualification=measurement;
    report.passed=measurement.passed;
    report.checks=[
      "Verified exact diagnostic Tauri host PID, app identity and production frontend hash",
      "Two distinct genuine CPU sample tooltip identities calibrated in each mode",
      "Real untraced Total A/Composition A/Composition B/Total B pointer responses",
      "Browser event-to-DOM and handler-entry-to-DOM clocks kept distinct",
      "Visible updated tooltips verified via in-memory WebView2 pixel screenshots",
      "Total never runs active native Composition attribution; Composition does",
      "Observational DOM comparison only; no implied physical monitor presentation or causal incremental cost",
      "No installed TASK, production profile, ETW, registry or archive changes",
    ];
  }else if(tooltipResponse){
    const invoke=(command,args={})=>page.evaluate(({command,args})=>
      window.__TAURI_INTERNALS__.invoke(command,args),{command,args});
    report.tooltipResponseQualification=await runCompositionTooltipTraceOverhead({
      page,browser,out,sleep,invoke,errors,
    });
    report.passed=report.tooltipResponseQualification.passed;
    report.checks=[
      "Exact identity verified: test-owned Windows WebView2/Tauri diagnostic host",
      "Real Composition chart tooltip visibility, text/position DOM response",
      "Live Canvas pointermove capture/document bubble and next requestAnimationFrame",
      "Identical input pattern in untraced/traced/traced/untraced windows",
      "No fabricated GPU-present, input-to-photon or randomized causal tracer cost",
      "No production app/profile, ETW, registry or archive mutation",
    ];
  }else if(presentation){
    const invoke=(command,args={})=>page.evaluate(({command,args})=>
      window.__TAURI_INTERNALS__.invoke(command,args),{command,args});
    const measurement=await runCompositionPresentation({
      page,browser,out,sleep,invoke,errors,inputLatency,
      strictStageAttribution:inputStages,
    });
    report[inputLatency?"inputLatencyQualification":"presentationQualification"]=measurement;
    report.passed=measurement.passed;
    report.checks=["verified test-owned WebView2 compositor CDP process rosters",
      "exact Win32 PID+creation-FILETIME matching before/after every trace",
      ...(inputLatency?[
        "Chromium EventLatency MOUSE_MOVED_EVENT to nested presentation feedback, not input-to-photon",
        ...(inputStages?["At least 60 fully resolved exclusive input pipeline stage paths in each Composition window"]:[]),
        "Composition A/B require same exact renderer input thread and >=60 presented frames each",
        "Total mode without input-caused presentation is NULL/unknown, never zero",
        "NO matched Total-to-Composition visual latency delta claimed",
      ]:[
        "Chromium CompositorFrameReporter async submit-to-presentation feedback, not JS requestAnimationFrame",
        "one same-process compositor stream across matched Total/Composition phases",
      ]),
      "real Canvas pointer activity and active/inactive native attribution",
      "no external archive, ETW, installed process or registry changes"];
  }else if(normalSampling||gpuMemory||gpuEngine){
    const invoke=(command,args={})=>page.evaluate(({command,args})=>
      window.__TAURI_INTERNALS__.invoke(command,args),{command,args});
    const dxgiBefore=adapterCensus?await captureDxgi("before"):null;
    const measurement=await runCompositionNormalSampling({
      page,child,out,executable,launchedAfterUtc,invoke,sleep,errors,gpuMemory,gpuEngine,
    });
    report[gpuEngine?"gpuEngineQualification":gpuMemory?"gpuMemoryQualification":"normalSampling"]=measurement;
    if(adapterCensus){
      const dxgiAfter=await captureDxgi("after");
      report.gpuAdapterQualification=qualifyGpuDxgiMapping(dxgiBefore,dxgiAfter,measurement.phases,
        {counterSource:gpuEngine?"gpuEngine":"gpuMemory"});
    }
    report.passed=measurement.passed;
    report.checks=["native exact-generation per-role CPU", "ordinary sampler tick durations",
      "matched Total/Composition active-inactive controls", "no application or archive mutation",
      ...(gpuMemory?["qualified WDDM process GPU memory counter readings"]:[]),
      ...(gpuEngine?["qualified per-process WDDM GPU Engine readings (not additive)"]:[]),
      ...(adapterCensus?["bookended DXGI GetDesc1 exact LUID adapter identity joins"]:[])];
  }else if(fullWindow){
    const invoke=(command,args={})=>page.evaluate(({command,args})=>window.__TAURI_INTERNALS__.invoke(command,args),{command,args});
    const cdp=await page.context().newCDPSession(page);
    const heap=async()=>{
      await cdp.send("HeapProfiler.collectGarbage");
      return await cdp.send("Runtime.getHeapUsage");
    };
    report.heapBefore=await heap();
    report.retentionBefore=await invoke("composition_probe_retention");
    assert.equal(report.retentionBefore.frames,360,"fixture must populate the entire ring");
    assert.equal(report.retentionBefore.identities,2000);
    assert(report.retentionBefore.estimatedBytes<=24*1024*1024);
    await page.getByRole("button",{name:"Performance",exact:true}).click();
    await page.locator("canvas.performance-canvas").waitFor();
    const start=performance.now();
    await page.getByRole("button",{name:"Composition",exact:true}).click();
    const canvas=page.locator("canvas.performance-composition-canvas");
    const source=page.locator(".performance-composition-source");
    await canvas.waitFor();
    const observationCount=async()=>Number(/(\d+) measured observations/.exec(await source.innerText())?.[1]??0);
    const waitCount=async(min)=>page.waitForFunction(min=>{
      const label=document.querySelector(".performance-composition-source")?.textContent??"";
      return Number(/(\d+) measured observations/.exec(label)?.[1]??0)>=min;
    },min,{timeout:30000});
    await waitCount(66);
    report.defaultWindowMs=+(performance.now()-start).toFixed(2);
    const zoom=performance.now();
    for(let i=0;i<3;i++)await page.getByRole("button",{name:"Zoom out on time",exact:true}).click();
    await waitCount(333);
    assert.match(await source.innerText(),/5m/);
    assert.equal(await observationCount(),334,"300s inclusive at 900ms cadence");
    assert.match(await source.innerText(),/Total 42\.0%/);
    report.fullWindowMs=+(performance.now()-zoom).toFixed(2);
    report.visibleObservations=await observationCount();
    console.log("Five-minute synthetic backfill rendered",report.visibleObservations,report.fullWindowMs,"ms");
    await page.screenshot({path:join(out,"cpu-full-window.png")});
    report.heapFull=await heap();
    const updates=[];
    for(let i=0;i<12;i++){
      const at=performance.now();
      const sequence=await invoke("composition_probe_advance_fixture");
      assert.equal(sequence,361+i);
      const expected=(30+(sequence%100)*.2).toFixed(1);
      await page.waitForFunction(expected=>{
        const label=document.querySelector(".performance-composition-source")?.textContent??"";
        return label.includes("Total "+expected+"%");
      },expected,{timeout:15000});
      updates.push(performance.now()-at);
      assert.equal(await observationCount(),334);
    }
    report.advanceToVisible=stats(updates);
    report.retentionAfter=await invoke("composition_probe_retention");
    assert.deepEqual(report.retentionAfter,report.retentionBefore,"stable roster must remain bounded through ring eviction");
    report.heapAfterUpdates=await heap();
    const measured=await invoke("composition_probe_evidence");
    assert.equal(measured.syncedCallCount,measured.callCount,
      "the production chart must use acknowledged TAC2, not silently fall back to TAC1/JSON");
    assert.equal(measured.packedCallCount,0,
      "TAC1 is compatibility-only on the modern diagnostic host");
    const incrementalIdentityCounts=measured.calls.filter(c=>c.sequence!==0&&c.frames>0);
    assert(incrementalIdentityCounts.every(c=>c.identities===0),
      "stable-roster incremental updates must transmit no repeated metadata");
    assert(measured.calls.some(c=>c.sequence===0&&c.frames>=334),"real backfill IPC did not occur");
    assert(measured.calls.filter(c=>c.sequence!==0&&c.frames>0).length>=12,
      "expected distinct incremental IPC updates");
    assert(Object.values(measured.frames).every(f=>f.rows===2000&&!f.idle));
    report.queryHandler={method:"native query duration before serialization; excludes JS/UI",
      backfill:stats(measured.calls.filter(c=>c.sequence===0&&c.frames>0).map(c=>c.elapsed)),
      incremental:stats(measured.calls.filter(c=>c.sequence!==0&&c.frames>0).map(c=>c.elapsed)),
      maxFrames:Math.max(...measured.calls.map(c=>c.frames))};
    await page.getByRole("button",{name:"Pause history",exact:true}).click();
    const bounds=await canvas.boundingBox();
    assert(bounds&&bounds.width>100);
    await page.evaluate(()=>{
      const p=window.__compositionProbe;p.paints.length=0;p.rafIntervals.length=0;
      let last=performance.now(),count=0;
      const tick=now=>{
        p.rafIntervals.push(now-last);last=now;
        if(++count<120)requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    for(let i=0;i<72;i++){
      await page.mouse.move(bounds.x+60+(bounds.width-80)*i/71,bounds.y+bounds.height*.5);
      await sleep(14);
    }
    await page.waitForFunction(()=>window.__compositionProbe.rafIntervals.length>=120);
    const timing=await page.evaluate(()=>({paint:window.__compositionProbe.paints,raf:window.__compositionProbe.rafIntervals.slice(1)}));
    assert(timing.paint.length>=24);
    report.interaction={paintCallbackToMicrotask:stats(timing.paint),rendererRafIntervals:stats(timing.raf),
      method:"frozen full-window chart, CDP pointer events; not GPU presentation"};
    // Deactivate while paused, then advance the native fixture. Reentry
    // must reconstruct the saved historical camera, not silently jump live.
    assert.match(await source.innerText(),/Inspecting history/);
    assert.match(await source.innerText(),/Total 44\.4%/);
    await page.getByRole("button",{name:"Total",exact:true}).click();
    await page.locator("canvas.performance-canvas").waitFor();
    await sleep(200);
    const idleCalls=(await invoke("composition_probe_evidence")).callCount;
    await sleep(1800);
    assert.equal((await invoke("composition_probe_evidence")).callCount,idleCalls);
    report.heapInactive=await heap();
    // Modern attribution frames deliberately keep their samples in compact
    // ArrayBuffer storage. CDP accounts that separately from V8 usedSize,
    // so only summing JS heap would incorrectly treat a successful off-heap
    // compaction as a failure to release history on deactivation.
    const footprint=sample=>sample.usedSize+sample.backingStorageSize;
    const released=footprint(report.heapAfterUpdates)-footprint(report.heapInactive);
    const activeGrowth=footprint(report.heapAfterUpdates)-footprint(report.heapBefore);
    report.historyFootprint={
      method:"CDP Runtime.getHeapUsage usedSize + backingStorageSize; excludes GPU and native process allocator",
      before:footprint(report.heapBefore),
      active:footprint(report.heapAfterUpdates),
      inactive:footprint(report.heapInactive),
      released,
    };
    assert(activeGrowth>0&&released>activeGrowth*.5,
      "Inactive view must release most of the fixture's added JS heap");
    assert.equal(await invoke("composition_probe_advance_fixture"),373);
    const reenteredAt=performance.now();
    await page.getByRole("button",{name:"Composition",exact:true}).click();
    await canvas.waitFor();
    await waitCount(334);
    assert.match(await source.innerText(),/Inspecting history/);
    assert.match(await source.innerText(),/Total 44\.4%/);
    const resumedEvidence=await invoke("composition_probe_evidence");
    assert(resumedEvidence.calls.some(c=>c.sequence===0&&c.frames===360),
      "restored detached camera must backfill the full retained native ring");
    report.rehydratePausedMs=+(performance.now()-reenteredAt).toFixed(2);
    await page.getByRole("button",{name:"Resume history",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector(".performance-composition-source")?.textContent?.includes("Total 44.6%"));
    assert.match(await source.innerText(),/Live/);
    await page.getByRole("button",{name:"Total",exact:true}).click();
    await page.locator("canvas.performance-canvas").waitFor();
    await sleep(200);
    const inactiveAgain=(await invoke("composition_probe_evidence")).callCount;
    await sleep(1800);
    assert.equal((await invoke("composition_probe_evidence")).callCount,inactiveAgain);
    report.heapInactiveAgain=await heap();
    assert(footprint(report.heapAfterUpdates)-footprint(report.heapInactiveAgain)>activeGrowth*.5,
      "Repeated activation/deactivation must release the history again");
    // Compare both real IPC paths on the exact same immutable fixture.
    // Do not transfer any raw packet through CDP. Independently inspect
    // every packed row and all metadata against the legacy JSON response.
    const direct=async(sequence,limit)=>page.evaluate(async({sequence,limit})=>{
      const start=performance.now();
      const packet=await window.__TAURI_INTERNALS__.invoke("get_process_attribution_since",{sequence,limit});
      const elapsed=performance.now()-start;
      const bytes=new TextEncoder().encode(JSON.stringify(packet)).byteLength;
      const packedStart=performance.now();
      const raw=await window.__TAURI_INTERNALS__.invoke("get_process_attribution_packed_since",{sequence,limit});
      const packedElapsed=performance.now()-packedStart;
      if(!(raw instanceof ArrayBuffer))throw Error("Expected native ArrayBuffer, received "+Object.prototype.toString.call(raw));
      const verifyStart=performance.now();
      const view=new DataView(raw);
      if(view.getUint32(0,false)!==0x54414331)throw Error("Invalid TAC1 magic");
      const headerLength=view.getUint32(4,true);
      let offset=8+headerLength;
      const meta=JSON.parse(new TextDecoder().decode(new Uint8Array(raw,8,headerLength)));
      if(meta.frames.length!==packet.frames.length||meta.truncated!==packet.truncated||
        meta.droppedHistory!==packet.droppedHistory||
        JSON.stringify(meta.identities)!==JSON.stringify(packet.identities))throw Error("Packed header differs");
      let verifiedRows=0;
      for(let i=0;i<packet.frames.length;i++){
        const {processes,reducedCadence=false,...expected}=packet.frames[i];
        const {rowCount,...actual}=meta.frames[i];
        if(rowCount!==processes.length||actual.reducedCadence!==reducedCadence||
          Object.keys(expected).some(key=>actual[key]!==expected[key]))
          throw Error("Packed frame differs at "+i);
        for(const row of processes){
          const flags=view.getUint32(offset,true);
          const id=meta.identities[flags&0x7fffffff].id;
          const cpu=view.getFloat32(offset+4,true);
          const memory=view.getUint32(offset+8,true)+view.getUint32(offset+12,true)*0x100000000;
          // The legacy JSON float is a shortest round-trip decimal; compare
          // the original native f32 precision, not its decimal spelling.
          if(id!==row[0]||!Object.is(cpu,Math.fround(row[1]))||
            memory!==row[2]||(flags>>>31)!==row[3])throw Error("Packed row differs");
          offset+=16;verifiedRows++;
        }
      }
      if(offset!==raw.byteLength)throw Error("Packed response contains trailing bytes");
      return {elapsed,bytes,packedElapsed,packedBytes:raw.byteLength,verifiedRows,
        parityCheckMs:performance.now()-verifyStart,
        frames:packet.frames.length,identities:packet.identities.length,
        rows:packet.frames.reduce((sum,frame)=>sum+frame.processes.length,0),
        first:packet.frames[0]?.sequence,last:packet.frames.at(-1)?.sequence};
    },{sequence,limit});
    report.directFull=await direct(0,360);
    assert.equal(report.directFull.frames,360);
    assert.equal(report.directFull.rows,720000);
    assert.equal(report.directFull.verifiedRows,720000);
    assert(report.directFull.packedBytes<report.directFull.bytes*.8,
      "packed full-history payload must be at least 20% smaller");
    assert.equal(report.directFull.first,14);
    assert.equal(report.directFull.last,373);
    report.directIncremental=[];
    for(let i=0;i<5;i++)report.directIncremental.push(await direct(372,1));
    assert(report.directIncremental.every(p=>p.frames===1&&p.rows===2000&&p.verifiedRows===2000));
    // TAC2 replaces every packet-local identity index with the immutable
    // recorder identity ID, and only emits metadata beyond an acknowledged
    // watermark. Compare all samples against the legacy JSON native result
    // and prove that a lost reply, a wider backfill or a wrong recorder epoch
    // never requires guessing an owner.
    const directSynced=async(sequence,limit,epoch=null,knownThrough=null)=>page.evaluate(
      async({sequence,limit,epoch,knownThrough})=>{
        const packet=await window.__TAURI_INTERNALS__.invoke(
          "get_process_attribution_since",{sequence,limit});
        const start=performance.now();
        const raw=await window.__TAURI_INTERNALS__.invoke(
          "get_process_attribution_synced_since",{sequence,limit,epoch,knownThrough});
        const elapsed=performance.now()-start;
        if(!(raw instanceof ArrayBuffer))throw Error("TAC2 must arrive as a raw ArrayBuffer");
        const view=new DataView(raw);
        if(view.getUint32(0,false)!==0x54414332)throw Error("Missing TAC2 version");
        const metadataBytes=view.getUint32(4,true);
        const h=JSON.parse(new TextDecoder().decode(new Uint8Array(raw,8,metadataBytes)));
        if(packet.frames.length!==h.frames.length||
          packet.droppedHistory!==h.droppedHistory||
          packet.truncated!==h.truncated)throw Error("Synchronized header parity failed");
        const known=new Map(packet.identities.map(identity=>[identity.id,identity]));
        for(const identity of h.identities)
          if(JSON.stringify(known.get(identity.id))!==JSON.stringify(identity))
            throw Error("Synchronized identity metadata differs");
        let offset=8+metadataBytes,rows=0;
        for(let i=0;i<packet.frames.length;i++){
          const {processes,reducedCadence=false,...expected}=packet.frames[i];
          const {rowCount,...observed}=h.frames[i];
          if(rowCount!==processes.length||observed.reducedCadence!==reducedCadence||
            Object.keys(expected).some(key=>expected[key]!==observed[key]))
            throw Error("Synchronized frame metadata differs at "+i);
          for(const row of processes){
            const flags=view.getUint32(offset,true);
            const id=flags&0x7fffffff;
            const cpu=view.getFloat32(offset+4,true);
            const memory=view.getUint32(offset+8,true)+view.getUint32(offset+12,true)*0x100000000;
            if(id!==row[0]||!Object.is(cpu,Math.fround(row[1]))||
              memory!==row[2]||(flags>>>31)!==row[3])
              throw Error("Synchronized process sample differs from native JSON");
            rows++;offset+=16;
          }
        }
        if(offset!==raw.byteLength)throw Error("Synchronized frame contains trailing bytes");
        return {elapsed,bytes:raw.byteLength,metadataBytes,identities:h.identities.length,
          reset:h.reset,epoch:h.epoch,knownThrough:h.knownThrough,
          frames:h.frames.length,rows};
      },{sequence,limit,epoch,knownThrough});
    report.syncedHandshake=await directSynced(0,360);
    assert(report.syncedHandshake.reset);
    assert.equal(report.syncedHandshake.identities,2000);
    assert.equal(report.syncedHandshake.rows,720000);
    assert(report.syncedHandshake.bytes<report.directFull.bytes*.8);
    report.syncedIncremental=[];
    for(let i=0;i<5;i++){
      report.syncedIncremental.push(await directSynced(372,1,
        report.syncedHandshake.epoch,report.syncedHandshake.knownThrough));
    }
    assert(report.syncedIncremental.every(r=>!r.reset&&r.identities===0&&
      r.frames===1&&r.rows===2000&&r.bytes<40_000),
      "steady incremental TAC2 must send just one direct-ID sample block");
    report.syncedBackfill=await directSynced(0,360,
      report.syncedHandshake.epoch,report.syncedHandshake.knownThrough);
    assert(!report.syncedBackfill.reset&&report.syncedBackfill.identities===0);
    assert.equal(report.syncedBackfill.rows,720000);
    report.syncedRestartGuard=await directSynced(372,1,"invalid-stale-epoch",
      report.syncedHandshake.knownThrough);
    assert(report.syncedRestartGuard.reset&&report.syncedRestartGuard.identities===2000,
      "unrecognized epoch must trigger a retained dictionary reset");
    report.syncedInvalidAck=await directSynced(372,1,
      report.syncedHandshake.epoch,report.syncedHandshake.knownThrough+1);
    assert(report.syncedInvalidAck.reset&&report.syncedInvalidAck.identities===2000);
    report.heapAfterDirect=await heap();
    if(soak){
      report.soak=await runCompositionDiagnosticSoak({
        page,child,out,executable,launchedAfterUtc,invoke,heap,sleep,errors,
      });
    }
    if(retentionCycles){
      report.retentionCycles=await runCompositionRetentionCycles({
        page,child,out,executable,launchedAfterUtc,invoke,heap,sleep,errors,
      });
    }
    await cdp.detach();
    assert.deepEqual(errors,[],"No uncaught renderer errors");
    report.overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    assert(report.overflow<=1);
    report.passed=true;
    report.checks=["bounded synthetic 360-frame Rust ring","334 actual five-minute observations",
       "12 incremental updates and ring eviction","real WebView2 raw TAC1/TAC2 and exact full-row JSON parity",
       "zero repeat identities on incremental TAC2, safe reset on bad epoch/ACK",
      "frozen full-window canvas timing","post-GC JS heap release on both deactivations",
      "paused historical reentry after native advance; resume reaches live","inactive polling stopped"];
  }else{
  await page.getByRole("button",{name:"Performance",exact:true}).click();
  await page.locator("canvas.performance-canvas").waitFor();
  await page.getByRole("button",{name:"Composition",exact:true}).click();
  const canvas=page.locator("canvas.performance-composition-canvas");
  const source=page.locator(".performance-composition-source");
  await canvas.waitFor();
  const evidence=()=>page.evaluate(()=>window.__TAURI_INTERNALS__.invoke("composition_probe_evidence"));
  // Poll the awaited boolean explicitly: the Playwright browser-side
  // waitForFunction predicate can accept a pending Promise as truthy.
  let warm=false;
  for(let attempt=0;attempt<180;attempt++){
    warm=await page.evaluate(async()=>{
      const observed=await window.__TAURI_INTERNALS__.invoke("composition_probe_evidence");
      const f=Object.values(observed.frames).filter(
        f=>f.cpuSource==="nt-kernel"&&f.systemCpuSource==="nt-processor-time");
      const label=document.querySelector(".performance-composition-source")?.textContent??"";
      const count=Number(/(\d+) measured observations/.exec(label)?.[1]??0);
      return f.length>=24&&count>=24&&label.includes("Assigned");
    });
    if(warm)break;
    await sleep(250);
  }
  assert(warm,"Fewer than 24 rendered, native-compatible observations");
  // No synthetic packet substitution: compare the displayed reconciliation
  // against one of the observed native samples, allowing a live update race.
  const check=await page.evaluate(async()=>{
    const text=document.querySelector(".performance-composition-source").textContent;
    const m=/Total ([\d.]+)%.*Assigned ([\d.]+)%.*Unassigned ([\d.]+)%/.exec(text);
    const frames=Object.values((await window.__TAURI_INTERNALS__.invoke("composition_probe_evidence")).frames);
    const matches=m?frames.filter(f=>f.cpuSource==="nt-kernel"&&f.systemCpuSource==="nt-processor-time"&&
      f.cpu.toFixed(1)===Number(m[1]).toFixed(1)&&
      f.assigned.toFixed(1)===Number(m[2]).toFixed(1)&&
      f.unassigned.toFixed(1)===Number(m[3]).toFixed(1)):[];
    return {text,matches:matches.map(f=>f.sequence),frames,viewport:[innerWidth,innerHeight],
      dpr:devicePixelRatio,visibility:document.visibilityState};
  });
  assert(check.matches.length>0,"Visible CPU accounting must match actual native history: "+check.text);
  assert(Number(/(\d+) measured observations/.exec(check.text)?.[1]??0)>=24);
  assert(check.frames.every(f=>!f.idle),"Native history unexpectedly contains idle PID 0");
  assert(check.frames.some(f=>f.rows>0&&f.ready>0));
  report.initial={text:check.text,measuredObservations:Number(/(\d+) measured observations/.exec(check.text)?.[1]??0),
    matchedSequences:check.matches,viewport:check.viewport,
    dpr:check.dpr,visibility:check.visibility,frameCount:check.frames.length,
    rosterRows:check.frames.at(-1).rows,readyRows:check.frames.at(-1).ready};
  console.log("Native reconciliation verified",report.initial);
  await page.screenshot({path:join(out,"cpu-composition-dark.png")});
  // Freeze the window, then exercise interactive canvas drawing. The real
  // sampler continues independently; this is not a synthetic CPU workload.
  await page.getByRole("button",{name:"Pause history",exact:true}).click();
  const bounds=await canvas.boundingBox();
  assert(bounds&&bounds.width>100&&bounds.height>100);
  await page.evaluate(()=>{
    const p=window.__compositionProbe;p.paints.length=0;p.rafIntervals.length=0;
    let last=performance.now(),count=0;
    const tick=now=>{
      p.rafIntervals.push(now-last);last=now;
      if(++count<90)requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  for(let i=0;i<48;i++){
    await page.mouse.move(bounds.x+60+(bounds.width-80)*i/47,bounds.y+bounds.height*.5);
    await sleep(14);
  }
  await page.waitForFunction(()=>window.__compositionProbe.rafIntervals.length>=90,null,{timeout:10000});
  const timings=await page.evaluate(()=>({paint:window.__compositionProbe.paints,
    raf:window.__compositionProbe.rafIntervals.slice(1)}));
  assert(timings.paint.length>0,"No chart paint observed during interaction");
  report.interaction={paintCallbackToMicrotask:stats(timings.paint),rendererRafIntervals:stats(timings.raf),
    method:"CDP pointer movement, frozen chart; debug native host; not GPU frame presentation"};
  const beforeTheme=await canvas.evaluate(el=>[...el.getContext("2d").getImageData(3,3,1,1).data]);
  await page.getByRole("button",{name:"Switch to light mode"}).click();
  await page.waitForFunction(before=>{
    const el=document.querySelector("canvas.performance-composition-canvas");
    return el&&JSON.stringify([...el.getContext("2d").getImageData(3,3,1,1).data])!==JSON.stringify(before);
  },beforeTheme);
  await page.screenshot({path:join(out,"cpu-composition-light.png")});
  await page.getByRole("button",{name:"Resume history",exact:true}).click();
  await page.getByRole("button",{name:"Relative",exact:true}).click();
  assert.match(await source.innerText(),/Share of measured process usage/);
  const group=page.getByRole("button",{name:"Group resource composition contributors"});
  await group.click();
  assert(await page.getByRole("menuitemradio",{name:/^Applications/}).isDisabled());
  await page.getByRole("menuitemradio",{name:/^Parent trees/}).click();
  await page.waitForFunction(()=>document.querySelector(".performance-composition h3")?.textContent?.includes("parent tree"));
  assert.match(await source.innerText(),/qualified parent links/);
  await page.locator(".performance-rail .resource-item").nth(1).click();
  await page.waitForFunction(()=>document.querySelector(".performance-composition h3")?.textContent?.includes("Private resident memory"));
  assert(Object.values((await evidence()).frames).some(f=>f.memoryKind==="private"));
  await page.getByRole("button",{name:"Composition",exact:true}).click();
  await page.waitForFunction(()=>{
    const value=document.querySelector(".performance-composition .performance-chart-reading")?.textContent;
    return value&&value!=="—";
  });
  await page.screenshot({path:join(out,"memory-composition.png")});
  await page.getByRole("button",{name:"Total",exact:true}).click();
  await page.locator("canvas.performance-canvas").waitFor();
  await sleep(200);
  const calls=(await evidence()).callCount;
  await sleep(1800);
  assert.equal((await evidence()).callCount,calls,
    "Composition must stop polling after returning to Total");
  const collected=await evidence();
  const measuredFrames=Object.values(collected.frames);
  report.ipc={method:"native read-only handler duration; excludes serialization, IPC delivery, and React",
    all:stats(collected.calls.map(c=>c.elapsed)),
    initial:stats(collected.calls.filter(c=>c.sequence===0).map(c=>c.elapsed)),
    incremental:stats(collected.calls.filter(c=>c.sequence!==0).map(c=>c.elapsed)),
    maxFrames:Math.max(...collected.calls.map(c=>c.frames)),maxRows:Math.max(...measuredFrames.map(f=>f.rows)),
    observations:measuredFrames.length};
  report.overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
  assert(report.overflow<=1);
  assert.deepEqual(errors,[],"No uncaught renderer errors");
  report.passed=true;
  report.checks=["real native CPU reconciliation","PID 0 excluded from native history","live private memory",
    "paused canvas recolors","relative and parent tree grouping","application grouping unavailable",
    "pointer-driven WebView2 paint","inactive attribution polling stops","no horizontal overflow"];
  }
}catch(error){
  report.error=String(error);
  if(verified&&page){
    try{
      report.diagnostic=await page.evaluate(async()=>{
        let observed;
        try{observed=await window.__TAURI_INTERNALS__.invoke("composition_probe_evidence")}catch{}
        const status=document.querySelector(".performance-composition-source")?.textContent;
        let native;
        try{
          const packet=await window.__TAURI_INTERNALS__.invoke("get_process_attribution_since",{sequence:0,limit:12});
          native={frameCount:packet.frames.length,identityCount:packet.identities.length,
            sources:[...new Set(packet.frames.map(f=>f.cpuSource+"/"+f.systemCpuSource+"/"+f.memoryKind))],
            idle:packet.identities.some(i=>i.pid===0)};
        }catch(error){native={error:String(error)}}
        return {visibility:document.visibilityState,status,empty:document.querySelector(".performance-plot-empty")?.textContent,
          issue:document.querySelector(".performance-composition-status")?.textContent,
          callCount:observed?.callCount,
          observedFrameCount:Object.keys(observed?.frames??{}).length,native};
      });
    }catch{}
  }
  if(output)report.childOutput=output;
  throw error;
}finally{
  // Only close the verified test browser; never close a foreign endpoint.
  if(verified)await browser?.close().catch(()=>{});
  if(child.exitCode===null&&child.signalCode===null){
    child.kill();
    for(let i=0;i<40&&child.exitCode===null&&child.signalCode===null;i++)await sleep(100);
  }
  try{await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250});report.profileCleaned=true}
  catch{report.profileCleaned=false;report.retainedTestProfile=profile}
  report.finishedAt=new Date().toISOString();
  await writeFile(join(out,"report.json"),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
}