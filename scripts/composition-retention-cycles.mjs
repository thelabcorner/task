// Controlled, read-only process-family and renderer-memory experiment on the
// isolated Windows WebView2 diagnostic host. No Task.exe, production profile,
// ETW, registry, elevation, installed app, or GPU device-memory collection.
//
// An unchanged-roster, no-advance Composition control precedes two waves of
// source process-identity churn. The long post-wave idle distinguishes
// immediate JS-history release from Win32 private-commit high-watermarks.
// This remains a short acceptance experiment, NOT a 24h/72h stability test.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {readFile} from "node:fs/promises";
import {resolve} from "node:path";

const MIB=1024**2;
const SAMPLES=235;
const INTERVAL_MS=1000;
const RING_BYTES=24*MIB;
const CYCLES_PER_WAVE=30;
const FRAMES_PER_CYCLE=6;
const round=value=>Math.round(value*1000)/1000;
export const stats=values=>{
  const ordered=values.filter(Number.isFinite).sort((a,b)=>a-b);
  if(!ordered.length)return {count:0};
  const at=q=>round(ordered[Math.floor((ordered.length-1)*q)]);
  return {count:ordered.length,p50:at(.5),p95:at(.95),max:at(1)};
};
export function groupExactMembers(sample,roles){
  const grouped=Object.create(null);
  let privateTotal=0,workingTotal=0;
  for(const member of sample.members){
    const key=member.pid+"/"+member.birthFiletime;
    const role=roles.get(key)??"unknown";
    const item=grouped[role]??{privateMiB:0,workingSetMiB:0,count:0};
    item.privateMiB+=member.privateBytes/MIB;
    item.workingSetMiB+=member.workingSetBytes/MIB;
    item.count++;
    grouped[role]=item;
    privateTotal+=member.privateBytes;
    workingTotal+=member.workingSetBytes;
  }
  assert.equal(privateTotal,sample.totalPrivateBytes,
    "Process-private total must reconcile to exact native member rows");
  assert.equal(workingTotal,sample.totalWorkingSetBytes,
    "Working-set total must reconcile to exact native member rows");
  return grouped;
}
export const summarize=rows=>({
  samples:rows.length,
  nativeFamilyPrivateMiB:stats(rows.map(r=>r.privateMiB)),
  nativeFamilyWorkingSetMiB:stats(rows.map(r=>r.workingSetMiB)),
  normalizedFamilyCpuPct:stats(rows.map(r=>r.cpuPct)),
  hostPrivateMiB:stats(rows.map(r=>r.roles["diagnostic-host"]?.privateMiB)),
  rendererPrivateMiB:stats(rows.map(r=>r.roles.renderer?.privateMiB)),
  gpuProcessPrivateMiB:stats(rows.map(r=>r.roles["gpu-process"]?.privateMiB)),
  gpuProcessWorkingSetMiB:stats(rows.map(r=>r.roles["gpu-process"]?.workingSetMiB)),
  unknownWebViewPrivateMiB:stats(rows.map(r=>
    r.roles["unknown-webview2"]?.privateMiB??0)),
  unclassifiedPrivateMiB:stats(rows.map(r=>
    r.roles.unknown?.privateMiB??0)),
  rootHandles:stats(rows.map(r=>r.handles)),
  rootThreads:stats(rows.map(r=>r.threads)),
  rejected:rows.reduce((sum,r)=>sum+r.rejected,0),
});

export async function runCompositionRetentionCycles({
  page,child,out,executable,launchedAfterUtc,invoke,heap,sleep,errors,
}){
  assert(Number.isSafeInteger(child.pid)&&child.pid>0,
    "Native memory observer requires an exact diagnostic child PID");
  const observerPath=resolve(out,"process-family.json");
  const args=[
    "-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass",
    "-File",resolve("scripts/audit-composition-probe-memory.ps1"),
    "-ProbePid",String(child.pid),"-ExpectedPath",executable,
    "-LaunchedAfterUtc",launchedAfterUtc,
    "-Samples",String(SAMPLES),"-IntervalMs",String(INTERVAL_MS),
    "-OutputPath",observerPath,
  ];
  const observer=spawn("powershell.exe",args,{windowsHide:true,
    stdio:["ignore","pipe","pipe"]});
  let observerOutput="",done=false;
  const observerFinished=new Promise((resolveFinished,reject)=>{
    observer.on("error",reject);
    for(const stream of [observer.stdout,observer.stderr]){
      stream.on("data",chunk=>{
        observerOutput=(observerOutput+chunk.toString()).slice(-5000);
      });
    }
    observer.on("close",code=>{
      done=true;
      if(code===0)resolveFinished();
      else reject(new Error(
        "Exact-generation diagnostic observer failed ("+code+"): "+observerOutput));
    });
  });
  void observerFinished.catch(()=>{});
  const stages={};
  const memoryCheckpoints=[];
  const phaseName=[];
  let success=false;
  const canvas=page.locator("canvas.performance-composition-canvas");
  const source=page.locator(".performance-composition-source");
  const stamp=()=>new Date().toISOString();
  const rendererHeap=async()=>{
    const h=await heap();
    return {usedHeapBytes:h.usedSize,backingBytes:h.backingStorageSize,
      combinedBytes:h.usedSize+h.backingStorageSize};
  };
  const retention=async()=>{
    const current=await invoke("composition_probe_retention");
    assert(current.frames>0&&current.frames<=360,
      "Source retention never extends beyond its 360-frame ring");
    assert(current.estimatedBytes<=RING_BYTES,
      "Source retention exceeded the conservative native 24MiB cap");
    return current;
  };
  const capture=async(label)=>{
    const item={
      at:stamp(),label,rendererHeap:await rendererHeap(),
      retained:await retention(),
      nativeCallCount:(await invoke("composition_probe_evidence")).callCount,
    };
    memoryCheckpoints.push(item);
    return item;
  };
  const phase=async(name,fn)=>{
    const start=stamp();
    phaseName.push(name);
    const result=await fn();
    const end=stamp();
    stages[name]={start,end,...(result??{})};
  };
  const open=async()=>{
    const before=(await invoke("composition_probe_evidence")).callCount;
    await page.getByRole("button",{name:"Composition",exact:true}).click();
    await canvas.waitFor();
    await page.waitForFunction(()=>(
      document.querySelector(".performance-composition-source")
        ?.textContent??"").includes("measured observations"),
    null,{timeout:15000});
    await sleep(1050);
    const after=(await invoke("composition_probe_evidence")).callCount;
    assert(after>before,"Active Composition must acquire source history");
  };
  const close=async()=>{
    await page.getByRole("button",{name:"Total",exact:true}).click();
    await page.locator("canvas.performance-canvas").waitFor();
    await sleep(350);
    const after=(await invoke("composition_probe_evidence")).callCount;
    return after;
  };
  const checkIdlePolls=async(calls)=>{
    const after=(await invoke("composition_probe_evidence")).callCount;
    assert.equal(after,calls,
      "Native Composition IPC cannot continue while the chart is closed");
  };
  const controlActive=async(name)=>{
    await phase(name,async()=>{
      const before=await retention();
      await open();
      await sleep(6500);
      const sample=await capture(name+"-active");
      assert.deepEqual(await retention(),before,
        "Control opening is not permitted to synthesize source samples");
      return {sample};
    });
  };
  const controlInactive=async(name,waitMs)=>{
    await phase(name,async()=>{
      const count=await close();
      await sleep(waitMs);
      await checkIdlePolls(count);
      return {sample:await capture(name+"-idle")};
    });
  };
  const churn=async(name,startExpected)=>{
    await phase(name,async()=>{
      const before=await retention();
      const sourceStart=await invoke("composition_probe_begin_churn");
      assert.equal(sourceStart,374,
        "Repeated churn arming must preserve the first source generation");
      await open();
      let sequence=0;
      const marks=[];
      for(let i=0;i<CYCLES_PER_WAVE;i++){
        sequence=await invoke("composition_probe_advance_fixture_batch",
          {count:FRAMES_PER_CYCLE});
        assert.equal(sequence,startExpected+(i+1)*FRAMES_PER_CYCLE-1);
        if(i%6===5){
          marks.push(await capture(name+"-source-"+sequence));
          assert(!/composition is unavailable/i.test(await source.innerText()),
            "Chart must not mistake a source budget eviction for unavailable CPU");
        }
        await sleep(900);
      }
      const expected=(30+(sequence%100)*.2).toFixed(1);
      await page.waitForFunction(expected=>
        document.querySelector(".performance-composition-source")
          ?.textContent?.includes("Total "+expected+"%"),
      expected,{timeout:15000});
      assert.deepEqual(errors,[],"No renderer errors under native identity churn");
      const after=await retention();
      assert(after.identities>before.identities || after.frames<before.frames,
        "Churning history must register new generations or evict frames");
      return {sourceStart,sourceEnd:sequence,marks,
        sourceBefore:before,sourceAfter:after,heap:await rendererHeap()};
    });
  };
  const churnInactive=async(name,waitMs)=>{
    await phase(name,async()=>{
      const count=await close();
      const first=await capture(name+"-immediate");
      const interval=10_000;
      const checkpoints=[];
      let elapsed=0;
      while(elapsed+interval<=waitMs){
        await sleep(interval);
        elapsed+=interval;
        await checkIdlePolls(count);
        checkpoints.push(await capture(name+"-idle-"+elapsed/1000+"s"));
      }
      if(elapsed<waitMs){
        await sleep(waitMs-elapsed);
        await checkIdlePolls(count);
      }
      const last=await capture(name+"-end");
      return {first,last,checkpoints,requestedIdleMs:waitMs};
    });
  };
  try{
    await phase("baselineInactive",async()=>{
      await sleep(8500);
      return {sample:await capture("baseline-inactive")};
    });
    await controlActive("controlActiveOne");
    await controlInactive("controlInactiveOne",11_000);
    await controlActive("controlActiveTwo");
    await controlInactive("controlInactiveTwo",12_000);
    await churn("churnActiveOne",374);
    await churnInactive("churnInactiveOne",26_000);
    await churn("churnActiveTwo",374+CYCLES_PER_WAVE*FRAMES_PER_CYCLE);
    await churnInactive("churnInactiveLong",66_000);
    assert.deepEqual(errors,[],"Uncaught renderer exceptions during retention cycle trial");
    const baseline=stages.baselineInactive.sample.rendererHeap.combinedBytes;
    const final=stages.churnInactiveLong.last.rendererHeap.combinedBytes;
    const active=stages.churnActiveTwo.heap.combinedBytes;
    assert(active>baseline,
      "Churn must actually materialize the active history being measured");
    assert(final<active,
      "Closing the chart must release JS history and external backing storage");
    // The family observer may continue briefly after the phase schedule;
    // its exact start/stop times remain evident in the exported JSON.
    await observerFinished;
    const native=JSON.parse(await readFile(observerPath,"utf8"));
    assert.equal(native.schema,"task-composition-diagnostic-family-v1");
    assert.equal(native.probePid,child.pid);
    assert(native.completed&&native.sampleCount===SAMPLES,
      "Missing process census samples invalidate the experiment");
    assert.equal(native.abortReason,null);
    const roles=new Map(native.processRoles.map(member=>
      [member.pid+"/"+member.birthFiletime,member.role]));
    const samples=native.samples.map(sample=>({
      at:sample.timestampUtc,
      privateMiB:sample.totalPrivateBytes/MIB,
      workingSetMiB:sample.totalWorkingSetBytes/MIB,
      cpuPct:sample.normalizedCpuPct,
      handles:sample.rootHandleCount,
      threads:sample.rootThreadCount,
      rejected:sample.rejected,
      roles:groupExactMembers(sample,roles),
    }));
    const phaseSamples={};
    const summaries={};
    for(const name of phaseName){
      const {start,end}=stages[name];
      const selected=samples.filter(row=>row.at>=start&&row.at<=end);
      phaseSamples[name]=selected;
      summaries[name]=summarize(selected);
    }
    assert(summaries.baselineInactive.samples>=4);
    for(const name of ["controlActiveOne","controlActiveTwo","churnActiveOne",
      "churnActiveTwo","churnInactiveOne","churnInactiveLong"]){
      assert(summaries[name].samples>=4,"No exact-native process samples for "+name);
    }
    const late=phaseSamples.churnInactiveLong;
    assert(late.length>=35,"Insufficient native idle recovery to assess a trend");
    const window=12;
    const firstTwelve=summarize(late.slice(0,window));
    const lastTwelve=summarize(late.slice(-window));
    const changes={};
    for(const field of ["nativeFamilyPrivateMiB","hostPrivateMiB",
      "rendererPrivateMiB","gpuProcessPrivateMiB","rootHandles"]){
      const a=firstTwelve[field].p50,b=lastTwelve[field].p50;
      changes[field]={firstMedian:a,lastMedian:b,
        delta:b===undefined||a===undefined?null:round(b-a)};
    }
    success=true;
    return {
      passed:true,
      scope:"one isolated diagnostic WebView2 process family; fixed native 2k roster, no-churn control, two 18k-generation source churn waves, extended inactivity",
      limitations:"This is short single-host observational evidence. GPU subprocess private commit is not GPU VRAM. No automatic leak classification, production installed-app qualification, allocator attribution or 24/72-hour soak.",
      fixture:{unchangedControl:true,rotatingRows:100,
        waves:2,framesPerWave:CYCLES_PER_WAVE*FRAMES_PER_CYCLE,
        newGenerations:CYCLES_PER_WAVE*FRAMES_PER_CYCLE*100*2,
        nativeBudgetBytes:RING_BYTES},
      stages,
      checkpoints:memoryCheckpoints,
      nativeFamily:{
        sampleCount:native.sampleCount,durationSeconds:native.samples.at(-1).elapsedSeconds,
        rootBirthFiletime:native.probeBirthFiletime,
        warnings:native.warnings,
        roles:native.processRoles.reduce((count,row)=>{
          count[row.role]=(count[row.role]??0)+1;return count;
        },{}),
        summedRejected:samples.reduce((n,row)=>n+row.rejected,0),
        phaseSummaries:summaries,
        longIdleFirstTwelve:firstTwelve,
        longIdleLastTwelve:lastTwelve,
        longIdleTrend:changes,
        evidenceFile:"process-family.json",
      },
      comparisons:{
        inactiveRendererUsedAndBackingBeforeBytes:baseline,
        inactiveRendererUsedAndBackingAfterBytes:final,
        lastActiveRendererUsedAndBackingBytes:active,
      },
    };
  }finally{
    if(!done&&!success)observer.kill();
    await observerFinished.catch(error=>{if(success)throw error});
  }
}