// Matched ordinary-cadence acquisition on the isolated, live Windows
// diagnostic host. All phases retain the same native sampler: inactive vs
// Composition measures *view overhead*, not a sampler-on/off experiment.
// The exact-generation host CPU is an upper bound on sampler CPU, not a
// decomposition of its independent threads.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {stats} from "./composition-retention-cycles.mjs";
import {summarizeGpuMemoryPhase} from "./composition-gpu-memory.mjs";
import {summarizeGpuEnginePhase} from "./composition-gpu-engines.mjs";

const MIB=1024**2;
const SAMPLES=132;
const PHASE_MS=23_000;
const normalize=(ticks,seconds,processors)=>
  Number(ticks)/(10_000_000*seconds*processors)*100;
const roleKey=member=>String(member.pid)+"/"+member.birthFiletime;
const finite=number=>Number.isFinite(number)?number:null;

export function summarizeNormalPhase(samples,roles,stage,processors){
  assert(Number.isInteger(processors)&&processors>0);
  const beginning=Date.parse(stage.measuredStart);
  const ending=Date.parse(stage.measuredEnd);
  assert(Number.isFinite(beginning)&&Number.isFinite(ending)&&ending>beginning);
  const aligned=samples.filter(row=>{
    const stamp=Date.parse(row.timestampUtc);
    return stamp>=beginning&&stamp<=ending;
  });
  const host=[],renderer=[],gpu=[],family=[],unassigned=[],reconciliation=[];
  const hostPrivate=[],rendererPrivate=[],gpuPrivate=[],familyPrivate=[];
  let intervalCount=0,invalidIntervals=0,missingIdentity=0,unknownRoleIntervals=0;
  let incompleteFamilyIntervals=0;
  for(const sample of aligned){
    familyPrivate.push(sample.totalPrivateBytes/MIB);
    const groups=new Map();
    for(const member of sample.members){
      const role=roles.get(roleKey(member))??"unknown";
      groups.set(role,(groups.get(role)??0)+member.privateBytes/MIB);
    }
    if(groups.has("diagnostic-host"))hostPrivate.push(groups.get("diagnostic-host"));
    if(groups.has("renderer"))rendererPrivate.push(groups.get("renderer"));
    if(groups.has("gpu-process"))gpuPrivate.push(groups.get("gpu-process"));
  }
  for(let i=1;i<aligned.length;i++){
    const prev=aligned[i-1],curr=aligned[i];
    const elapsed=curr.elapsedSeconds-prev.elapsedSeconds;
    // The Win32 observer may catch up in <500ms after optional WDDM work.
    // Those short intervals are not representative of 1Hz sampling and
    // rounding the observation clock would distort CPU reconciliation.
    // Report them as invalid coverage; never tune the identity tolerance.
    if(!(elapsed>=0.5&&elapsed<5)||!Number.isFinite(curr.normalizedCpuPct)){
      invalidIntervals++;continue;
    }
    const previous=new Map(prev.members.map(member=>[roleKey(member),member]));
    const totals=new Map();
    let allTicks=0n,unknown=0n,missingInInterval=0;
    for(const member of curr.members){
      const earlier=previous.get(roleKey(member));
      if(!earlier){missingIdentity++;missingInInterval++;continue;}
      const now=BigInt(member.cpu100ns),before=BigInt(earlier.cpu100ns);
      if(now<before)throw new Error("CPU counter regressed within a qualified process generation");
      const ticks=now-before,role=roles.get(roleKey(member))??"unknown";
      totals.set(role,(totals.get(role)??0n)+ticks);
      allTicks+=ticks;
      if(role==="unknown"||role==="unknown-webview2")unknown+=ticks;
    }
    const computed=normalize(allTicks,elapsed,processors);
    // The native observer's own independent process identity map and
    // normalization must reconcile with this per-member implementation.
    assert(Math.abs(computed-curr.normalizedCpuPct)<0.02,
      "Family CPU disagrees with summed exact-generation member counters");
    intervalCount++;
    // The observer sums only generations present at BOTH endpoints. If a
    // generation is new, its interval CPU is unknown, not measured zero.
    if(missingInInterval===0)family.push(curr.normalizedCpuPct);
    else incompleteFamilyIntervals++;
    reconciliation.push(Math.abs(computed-curr.normalizedCpuPct));
    if(totals.has("diagnostic-host"))
      host.push(normalize(totals.get("diagnostic-host"),elapsed,processors));
    if(totals.has("renderer"))
      renderer.push(normalize(totals.get("renderer"),elapsed,processors));
    if(totals.has("gpu-process"))
      gpu.push(normalize(totals.get("gpu-process"),elapsed,processors));
    if(unknown!==0n)unknownRoleIntervals++;
    unassigned.push(normalize(unknown,elapsed,processors));
  }
  return {
    measurement:{start:stage.measuredStart,end:stage.measuredEnd},
    samples:aligned.length,qualifiedIntervals:intervalCount,invalidIntervals,
    missingProcessGenerations:missingIdentity,incompleteFamilyIntervals,
    unknownRoleCpuIntervals:unknownRoleIntervals,
    cpuMachinePercent:{
      diagnosticHost:stats(host),renderer:stats(renderer),
      gpuProcess:stats(gpu),wholeFamily:stats(family),
      unclassifiedWebViewOrDescendant:stats(unassigned),
      reconciliationAbsPct:stats(reconciliation),
    },
    privateMiB:{
      diagnosticHost:stats(hostPrivate),renderer:stats(rendererPrivate),
      gpuProcess:stats(gpuPrivate),wholeFamily:stats(familyPrivate),
    },
  };
}

// GPU-engine wildcard queries can take multiple seconds. Keep optional GPU
// counter acquisition OUTSIDE the one-second CPU observer, otherwise test
// instrumentation destroys the CPU intervals it is meant to measure. Both
// processes are TEST-ONLY and independently verify diagnostic-host identity.
const GPU_ENGINE_SAMPLES=67;
const GPU_ENGINE_INTERVAL_MS=2000;
export function makeCompositionObserverCommands({
  pid,executable,launchedAfterUtc,out,gpuMemory=false,gpuEngine=false,
}){
  assert(Number.isInteger(pid)&&pid>0);
  assert(!(gpuMemory&&gpuEngine),"GPU engine and memory modes must not mix");
  const base=["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass",
    "-File",resolve("scripts/audit-composition-probe-memory.ps1"),
    "-ProbePid",String(pid),"-ExpectedPath",executable,
    "-LaunchedAfterUtc",launchedAfterUtc];
  return {
    primary:[...base,"-Samples",String(SAMPLES),"-IntervalMs","1000",
      "-OutputPath",resolve(out,"process-family.json"),
      ...(gpuMemory?["-GpuMemoryCounters"]:[])],
    engine:gpuEngine?[...base,"-Samples",String(GPU_ENGINE_SAMPLES),
      "-IntervalMs",String(GPU_ENGINE_INTERVAL_MS),
      "-OutputPath",resolve(out,"gpu-engine-process-family.json"),
      "-GpuEngineCounters"]:null,
  };
}
function startObserver(command,description){
  const child=spawn("powershell.exe",command,{
    windowsHide:true,stdio:["ignore","pipe","pipe"],
  });
  let output="",done=false;
  const finished=new Promise((ok,fail)=>{
    child.on("error",fail);
    for(const stream of [child.stdout,child.stderr]){
      stream.on("data",data=>{output=(output+data).slice(-5000);});
    }
    child.on("close",code=>{
      done=true;
      if(code===0)ok();
      else fail(Error(description+" failed "+code+" "+output));
    });
  });
  void finished.catch(()=>{});
  return {child,finished,get done(){return done}};
}

export async function runCompositionNormalSampling({
  page,child,out,executable,launchedAfterUtc,invoke,sleep,errors,
  gpuMemory=false,gpuEngine=false,
}){
  const commands=makeCompositionObserverCommands({
    pid:child.pid,executable,launchedAfterUtc,out,gpuMemory,gpuEngine,
  });
  const primary=startObserver(commands.primary,"Read-only process-family observer");
  const extra=commands.engine?
    startObserver(commands.engine,"Independent diagnostic GPU-engine observer"):null;
  const observerPath=resolve(out,"process-family.json");
  const enginePath=resolve(out,"gpu-engine-process-family.json");
  const stages=[];
  const ticks=[];
  let sequence=0;
  try{
    await page.getByRole("button",{name:"Performance",exact:true}).click();
    await page.locator("canvas.performance-canvas").waitFor();
    await sleep(5000);
    const totalButton=page.getByRole("button",{name:"Total",exact:true});
    const compositionButton=page.getByRole("button",{name:"Composition",exact:true});
    const totalCanvas=page.locator("canvas.performance-canvas");
    const compositionCanvas=page.locator("canvas.performance-composition-canvas");
    const assertPresentation=async active=>{
      assert.equal(await totalButton.getAttribute("aria-pressed"),String(!active),
        "Total/Composition selected state disagrees with expected control");
      assert.equal(await compositionButton.getAttribute("aria-pressed"),String(active),
        "Composition selected state disagrees with expected control");
      assert.equal(await compositionCanvas.isVisible(),active,
        "Composition chart visibility changed unexpectedly");
    };
    // A fresh test profile alone is not proof of default visualization state:
    // explicitly establish the matched Total baseline before phase A.
    await totalButton.click();
    await totalCanvas.waitFor({state:"visible"});
    await compositionCanvas.waitFor({state:"hidden"});
    await assertPresentation(false);
    for(const [name,active] of [
      ["total-control-a",false],
      ["composition-a",true],
      ["composition-b",true],
      ["total-control-b",false],
    ]){
      // Always set Total explicitly. A source/editor preference change must
      // never contaminate an inactive control with Composition polling.
      await totalButton.click();
      await totalCanvas.waitFor({state:"visible"});
      await compositionCanvas.waitFor({state:"hidden"});
      if(active){
        await compositionButton.click();
        await compositionCanvas.waitFor({state:"visible"});
        await page.waitForFunction(()=>(
          (document.querySelector(".performance-composition-source")?.textContent??"")
            .includes("measured observations")
        ),null,{timeout:20_000});
      }
      await assertPresentation(active);
      // Exclude transition/backfill and observer warm-up from each window.
      await sleep(3000);
      await assertPresentation(active);
      const before=(await invoke("composition_probe_evidence")).callCount;
      const stage={name,active,measuredStart:new Date().toISOString(),ticks:0};
      const deadline=Date.now()+PHASE_MS;
      while(Date.now()<deadline){
        await sleep(950);
        const tick=await invoke("composition_probe_sampler_tick",{since:sequence});
        if(tick){
          assert(tick.sequence>sequence,"Native sampler must advance monotonically");
          assert(tick.durationMs>=0&&tick.processCount>0);
          assert(!tick.reducedCadence,
            "Diagnostic ordinary-sampling benchmark cannot mix reduced-cadence ticks");
          assert.equal(tick.cpuSampleSource,"nt-kernel",
            "Native Windows CPU source must remain kernel-measured");
          sequence=tick.sequence;
          ticks.push({...tick,phase:name,at:new Date().toISOString()});
          stage.ticks++;
        }
      }
      stage.measuredEnd=new Date().toISOString();
      stage.ipcBefore=before;
      stage.ipcAfter=(await invoke("composition_probe_evidence")).callCount;
      await assertPresentation(active);
      if(active)assert(stage.ipcAfter>before,
        "Visible Composition must poll actual native attribution");
      else assert.equal(stage.ipcAfter,before,
        "Inactive Composition must not poll attribution");
      assert(stage.ticks>=12,
        "Insufficient native sampling ticks in a controlled phase");
      stages.push(stage);
    }
    assert.deepEqual(errors,[],"No uncaught errors during native cadence qualification");
    await primary.finished;
    if(extra)await extra.finished;
    const observed=JSON.parse(await readFile(observerPath,"utf8"));
    assert(observed.completed&&observed.sampleCount===SAMPLES&&
      observed.probePid===child.pid&&observed.abortReason===null,
    "Incomplete or mismatched exact-birth native observer");
    assert(Number.isInteger(observed.logicalProcessors)&&observed.logicalProcessors>0);
    assert(!observed.gpuEngineCountersEnabled,
      "One-second CPU observer must never query GPU Engine counters");
    let gpuObserved=null;
    if(gpuEngine){
      gpuObserved=JSON.parse(await readFile(enginePath,"utf8"));
      assert(gpuObserved.completed&&gpuObserved.sampleCount===GPU_ENGINE_SAMPLES&&
        gpuObserved.probePid===child.pid&&gpuObserved.abortReason===null&&
        gpuObserved.gpuEngineCountersEnabled&&
        !gpuObserved.gpuMemoryCountersEnabled,
      "Separate GPU observer failed exact-host/coverage verification");
    }
    const roles=new Map(observed.processRoles.map(row=>[
      String(row.pid)+"/"+row.birthFiletime,row.role,
    ]));
    assert([...roles.values()].includes("diagnostic-host"));
    const results=stages.map(stage=>({
      name:stage.name,active:stage.active,
      measuredStart:stage.measuredStart,measuredEnd:stage.measuredEnd,
      ipcCalls:stage.ipcAfter-stage.ipcBefore,
      nativeSamplerTicks:stage.ticks,
      nativeSamplerDurationMs:stats(ticks.filter(t=>t.phase===stage.name).map(t=>t.durationMs)),
      nativeSamplerProcessCount:stats(ticks.filter(t=>t.phase===stage.name).map(t=>t.processCount)),
      ...summarizeNormalPhase(observed.samples,roles,stage,observed.logicalProcessors),
      ...(gpuMemory?{gpuMemory:summarizeGpuMemoryPhase(observed.samples,roles,stage)}:{}),
      ...(gpuEngine?{gpuEngine:summarizeGpuEnginePhase(gpuObserved.samples,roles,stage)}:{}),
    }));
    assert(results.every(result=>result.qualifiedIntervals>=12),
      "Insufficient exact-generation native CPU intervals in a phase");
    assert(results.every(result=>result.cpuMachinePercent.diagnosticHost.count>=12),
      "Lost exact host PID+birth CPU observation");
    if(gpuMemory)assert(results.every(result=>result.gpuMemory.measuredPolls>=3),
      "Insufficient identity-qualified WDDM GPU memory observations per phase");
    if(gpuEngine)assert(results.every(result=>result.gpuEngine.measuredPolls>=2),
      "Insufficient identity-qualified WDDM GPU engine observations per phase");
    return {
      passed:true,
      scope:"Live native Windows monitor + real WebView2; same sampler in all ABBA phases",
      comparison:"Total vs Composition estimates incremental chart/IPC costs, NOT sampler on/off CPU",
      cpuBasis:"Exact Windows process birth+PID and GetProcessTimes kernel+user, normalized to logical-machine capacity",
      samplerDurationBasis:"Native Snapshot.durationMs: sampler tick wall duration, not process CPU time",
      processRoleCaveat:"GPU-process Win32 private bytes are not GPU device allocations",
      ...(gpuMemory?{gpuMemoryBasis:"Opt-in WDDM GPU Process Memory Dedicated/Shared Usage per exact-birth-qualified PID and unverified adapter LUID; arithmetic process allocation subtotals may double-count shared memory and are NOT physical VRAM residency or compositor cost"}:{}),
      ...(gpuEngine?{gpuEngineBasis:"WDDM GPU Engine per-process per-engine utilization percent, exact PID+FILETIME and DXGI LUID qualified. Per-poll per-role maximum process-engine usage, not additive adapter GPU utilization, GPU presentation time or total-system GPU capacity."}:{}),
      observer:{samples:observed.sampleCount,intervalMs:observed.requestedIntervalMs,
        gpuMemoryCountersEnabled:observed.gpuMemoryCountersEnabled,
        gpuEngineCountersEnabled:observed.gpuEngineCountersEnabled,
        separateGpuEngineObserver:gpuObserved?{
          samples:gpuObserved.sampleCount,
          intervalMs:gpuObserved.requestedIntervalMs,
          gpuEngineCountersEnabled:gpuObserved.gpuEngineCountersEnabled,
          rejectedIdentitySampling:gpuObserved.samples.reduce((sum,row)=>sum+row.rejected,0),
          pollCount:gpuObserved.samples.filter(row=>row.gpuEngine!==null).length,
          measuredCount:gpuObserved.samples.filter(row=>row.gpuEngine?.state==="measured").length,
          warnings:gpuObserved.warnings,
        }:null,
        logicalProcessors:observed.logicalProcessors,
        rejectedIdentitySampling:observed.samples.reduce((sum,row)=>sum+row.rejected,0),
        unqualifiedRoles:observed.processRoles.filter(row=>
          row.role==="unknown-webview2").length,
        warnings:observed.warnings},
      phases:results,
      samplerTicks:ticks.length,
    };
  }finally{
    if(!primary.done)primary.child.kill();
    if(extra&&!extra.done)extra.child.kill();
    await primary.finished.catch(()=>{});
    if(extra)await extra.finished.catch(()=>{});
  }
}
