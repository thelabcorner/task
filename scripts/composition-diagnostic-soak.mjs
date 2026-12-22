// Additional bounded acceptance on the isolated, synthetic TASK probe.
// This is not a 24/72-hour soak, a production profile or a GPU VRAM test.
// Role-resolved GPU-process private/working-set bytes are CPU-side process
// accounting; renderer JS heap is measured separately through WebView2 CDP.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {readFile} from "node:fs/promises";
import {join,resolve} from "node:path";

const MiB=1024**2;
const SAMPLE_COUNT=72;
const SAMPLE_INTERVAL_MS=1000;
const ADVANCE_CYCLES=48;
const FRAMES_PER_CYCLE=6;
const RETENTION_MAX_BYTES=24*MiB;
const percentiles=values=>{
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  if(!sorted.length)return {count:0};
  const at=q=>Math.round(sorted[Math.floor((sorted.length-1)*q)]*1000)/1000;
  return {count:sorted.length,p50:at(.5),p95:at(.95),max:at(1)};
};
const bytesByRole=(sample,roles)=>{
  const totals=Object.create(null);
  let summedPrivate=0,summedWorking=0;
  for(const member of sample.members){
    const role=roles.get(member.pid+"/"+member.birthFiletime)??"unclassified";
    const item=totals[role]??{count:0,privateBytes:0,workingSetBytes:0};
    item.count++;item.privateBytes+=member.privateBytes;
    item.workingSetBytes+=member.workingSetBytes;
    totals[role]=item;
    summedPrivate+=member.privateBytes;
    summedWorking+=member.workingSetBytes;
  }
  assert.equal(summedPrivate,sample.totalPrivateBytes,
    "exact process-family private-byte sum differs from native census");
  assert.equal(summedWorking,sample.totalWorkingSetBytes,
    "exact process-family working-set sum differs from native census");
  return totals;
};
const median=values=>percentiles(values).p50??null;

export async function runCompositionDiagnosticSoak({
  page,child,out,executable,launchedAfterUtc,invoke,cdp,heap,sleep,errors,
}){
  assert(Number.isSafeInteger(child.pid)&&child.pid>0,
    "Cannot sample an unknown diagnostic PID");
  const path=resolve(out,"process-family.json");
  const args=[
    "-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass",
    "-File",resolve("scripts/audit-composition-probe-memory.ps1"),
    "-ProbePid",String(child.pid),"-ExpectedPath",executable,
    "-LaunchedAfterUtc",launchedAfterUtc,
    "-Samples",String(SAMPLE_COUNT),
    "-IntervalMs",String(SAMPLE_INTERVAL_MS),
    "-OutputPath",path,
  ];
  const watcher=spawn("powershell.exe",args,{windowsHide:true,
    stdio:["ignore","pipe","pipe"]});
  let watcherOutput="",watcherDone=false;
  const watched=new Promise((ok,fail)=>{
    watcher.on("error",fail);
    for(const stream of [watcher.stdout,watcher.stderr]){
      stream.on("data",chunk=>{
        watcherOutput=(watcherOutput+chunk.toString()).slice(-4000);
      });
    }
    watcher.on("close",code=>{
      watcherDone=true;
      if(code!==0)fail(new Error(
        "Isolated read-only process-family observer exited "+code+": "+watcherOutput));
      else ok();
    });
  });
  // Attach a rejection handler before the long UI test; the original promise
  // is still awaited below and reports its complete failure.
  void watched.catch(()=>{});
  const milestones=[];
  let completed=false;
  try {
    const phase={inactiveBaseline:{start:new Date().toISOString()}};
    const sampleHeap=async()=>{
      const value=await heap();
      return {usedSize:value.usedSize,backingStorageSize:value.backingStorageSize,
        totalMeasured:value.usedSize+value.backingStorageSize};
    };
    await sleep(4800);
    phase.inactiveBaseline.end=new Date().toISOString();
    const baselineHeap=await sampleHeap();
    const source=page.locator(".performance-composition-source");
    phase.activeChurn={start:new Date().toISOString()};
    await page.getByRole("button",{name:"Composition",exact:true}).click();
    await page.locator("canvas.performance-composition-canvas").waitFor();
    const churnStart=await invoke("composition_probe_begin_churn");
    assert.equal(churnStart,374,
      "churn fixture must begin after the completed self-contained baseline");
    let latest=churnStart-1;
    for(let cycle=0;cycle<ADVANCE_CYCLES;cycle++){
      latest=await invoke("composition_probe_advance_fixture_batch",
        {count:FRAMES_PER_CYCLE});
      assert.equal(latest,churnStart+(cycle+1)*FRAMES_PER_CYCLE-1);
      if(cycle%6===5||cycle===0){
        const retention=await invoke("composition_probe_retention");
        assert(retention.frames>=1&&retention.frames<=360);
        assert(retention.estimatedBytes<=RETENTION_MAX_BYTES,
          "native retained attribution breached its 24MiB budget");
        assert(retention.identities>=1900,
          "stable process generations unexpectedly vanished from source ring");
        const reading=await source.innerText();
        assert(!reading.includes("composition is unavailable"),
          "chart became unavailable during deterministic process churn");
        const sample=await sampleHeap();
        milestones.push({cycle:cycle+1,sequence:latest,
          retention,heap:sample,reading:reading.slice(-200)});
      }
      await sleep(1100);
    }
    // The last source packet must become visible after the final poll,
    // even when several native samples arrived between two React polls.
    const expected=(30+(latest%100)*.2).toFixed(1);
    await page.waitForFunction(expected=>{
      return document.querySelector(".performance-composition-source")
        ?.textContent?.includes("Total "+expected+"%");
    },expected,{timeout:12000});
    phase.activeChurn.end=new Date().toISOString();
    const finalActiveHeap=await sampleHeap();
    const full=await invoke("composition_probe_retention");
    assert(full.estimatedBytes<=RETENTION_MAX_BYTES);
    const sourceHistory=await page.evaluate(async()=>{
      const bytes=await window.__TAURI_INTERNALS__.invoke(
        "get_process_attribution_synced_since",
        {sequence:0,limit:360,epoch:null,knownThrough:null});
      const view=new DataView(bytes);
      if(view.getUint32(0,false)!==0x54414332)
        throw Error("Churned source did not return TAC2");
      const len=view.getUint32(4,true);
      const header=JSON.parse(new TextDecoder()
        .decode(new Uint8Array(bytes,8,len)));
      return {
        frames:header.frames.length,identities:header.identities.length,
        first:header.frames[0]?.sequence,
        last:header.frames.at(-1)?.sequence,
        truncated:header.truncated,reset:header.reset,
        knownThrough:header.knownThrough,bytes:bytes.byteLength,
        rows:header.frames.reduce((sum,f)=>sum+f.rowCount,0),
      };
    });
    assert.equal(sourceHistory.last,latest);
    assert(sourceHistory.frames>=100&&sourceHistory.frames<=360);
    assert(sourceHistory.identities>=1900);
    assert(sourceHistory.reset);
    phase.inactiveAfter={start:new Date().toISOString()};
    await page.getByRole("button",{name:"Total",exact:true}).click();
    await page.locator("canvas.performance-canvas").waitFor();
    const callsBefore=(await invoke("composition_probe_evidence")).callCount;
    await sleep(10500);
    assert.equal((await invoke("composition_probe_evidence")).callCount,callsBefore,
      "Attribution polling continued after Composition deactivation");
    const inactiveHeap=await sampleHeap();
    phase.inactiveAfter.end=new Date().toISOString();
    assert(inactiveHeap.totalMeasured<finalActiveHeap.totalMeasured,
      "Closing Composition must release active sample buffers");
    assert.deepEqual(errors,[],"No uncaught WebView2 errors during fixture churn");
    await watched;
    const family=JSON.parse(await readFile(path,"utf8"));
    assert.equal(family.schema,"task-composition-diagnostic-family-v1");
    assert.equal(family.probePid,child.pid);
    assert(family.completed&&family.sampleCount===SAMPLE_COUNT,
      "Root process identity lost or native-memory census incomplete");
    const roles=new Map(family.processRoles.map(m=>[
      m.pid+"/"+m.birthFiletime,m.role]));
    const familySummaries=family.samples.map(s=>{
      const groups=bytesByRole(s,roles);
      return {at:s.timestampUtc,elapsedSeconds:s.elapsedSeconds,
        processCount:s.processCount,rejected:s.rejected,
        totalPrivateMiB:s.totalPrivateBytes/MiB,
        totalWorkingSetMiB:s.totalWorkingSetBytes/MiB,
        cpuPct:s.normalizedCpuPct,
        rootHandleCount:s.rootHandleCount,rootThreadCount:s.rootThreadCount,
        roles:Object.fromEntries(Object.entries(groups).map(([key,value])=>
          [key,{processes:value.count,privateMiB:value.privateBytes/MiB,
            workingSetMiB:value.workingSetBytes/MiB}])),
      };
    });
    const between=(start,end)=>familySummaries.filter(s=>
      s.at>=start&&s.at<=end);
    const summarize=arr=>({
      samples:arr.length,
      totalPrivateMiB:percentiles(arr.map(s=>s.totalPrivateMiB)),
      totalWorkingSetMiB:percentiles(arr.map(s=>s.totalWorkingSetMiB)),
      normalizedCpuPct:percentiles(arr.map(s=>s.cpuPct)),
      rootHandles:percentiles(arr.map(s=>s.rootHandleCount)),
      rootThreads:percentiles(arr.map(s=>s.rootThreadCount)),
      rendererPrivateMiB:percentiles(arr.map(s=>s.roles.renderer?.privateMiB)),
      gpuProcessPrivateMiB:percentiles(arr.map(s=>s.roles["gpu-process"]?.privateMiB)),
      gpuProcessWorkingSetMiB:percentiles(arr.map(s=>s.roles["gpu-process"]?.workingSetMiB)),
      unclassifiedPrivateMiB:percentiles(arr.map(s=>
        (s.roles["unknown-webview2"]?.privateMiB??0)+
        (s.roles.unclassified?.privateMiB??0))),
    });
    const active=between(phase.activeChurn.start,phase.activeChurn.end);
    const inactive=between(phase.inactiveAfter.start,phase.inactiveAfter.end);
    const baseline=between(phase.inactiveBaseline.start,phase.inactiveBaseline.end);
    assert(active.length>=30&&inactive.length>=3,
      "The observer did not cover both active churn and inactive recovery");
    completed=true;
    return {
      passed:true,kind:"accelerated source churn plus timed native-process family sampling",
      limitations:"Not a 24/72-hour soak or installed-app test. GPU-process private memory is not GPU VRAM; only exact-generation live descendants are measured. External desktops are uncontrolled.",
      fixture:{processesPerSample:2000,rotatingRows:100,
        initialSequence:churnStart,finalSequence:latest,
        generatedFrames:ADVANCE_CYCLES*FRAMES_PER_CYCLE,
        generatedProcessGenerations:100*ADVANCE_CYCLES*FRAMES_PER_CYCLE,
        endRetention:full,sourceHistory},
      phases:phase,
      renderer:{baselineHeap,finalActiveHeap,inactiveHeap,milestones},
      nativeFamily:{rootBirthFiletime:family.probeBirthFiletime,
        samples:family.sampleCount,
        durationSeconds:family.samples.at(-1).elapsedSeconds,
        roles:family.processRoles.reduce((count,row)=>{
          count[row.role]=(count[row.role]??0)+1;return count;
        },{}),
        warnings:family.warnings,
        baseline:summarize(baseline),active:summarize(active),
        inactive:summarize(inactive),
        activeFirstTen:summarize(active.slice(0,10)),
        activeLastTen:summarize(active.slice(-10)),
        processFamilyPrivateTrendMiB:
          median(active.slice(-10).map(s=>s.totalPrivateMiB))-
          median(active.slice(0,10).map(s=>s.totalPrivateMiB)),
        maxRejected:Math.max(...family.samples.map(s=>s.rejected)),
        evidenceFile:"process-family.json",
      },
      passedWithoutGpuMemoryClaim:true,
    };
  }finally{
    // Kill only our known child observer if an earlier assertion prevented
    // the bounded measurement from completing. The source probe's main
    // teardown is owned separately by native-composition-probe.mjs.
    if(!completed&&!watcherDone)watcher.kill();
    // Prevent an unhandled observer rejection during a separate test failure.
    await watched.catch(error=>{if(completed)throw error});
  }
}