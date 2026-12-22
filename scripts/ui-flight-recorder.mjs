import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";
const origin="http://127.0.0.1:1459/";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1459","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let ready=false;
  for(let n=0;n<120;n++){
    try{if((await fetch(origin)).ok){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(ready,"Flight Recorder Vite server did not boot");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--no-first-run","--disable-extensions"]});
  const page=await browser.newPage({viewport:{width:1400,height:900}});
  await page.addInitScript(()=>{
    const now=Date.now();
    window.__recorderFixtureAt=now;
    const process={pid:1234,parentPid:null,startedAt:100,
      creationTicks:"132222222222222222",name:"recorder-fixture.exe",
      executable:"C:\\fixture.exe",cpu:82,cpuReady:true,memory:180*1024**2,
      workingSet:190*1024**2,virtualMemory:500*1024**2,
      readBytesPerSec:12000,writtenBytesPerSec:9000,
      readBytesTotal:125000,writtenBytesTotal:90000};
    const frames=Array.from({length:120},(_,i)=>({
      sequence:i+1,capturedAt:now-(119-i)*1000,capturedMonoMs:100000+i*1000,
      cpu:i<60?31:91,cpuUtilityPercent:79,
      usedMemory:(i<75?20:96)*1024**3,totalMemory:100*1024**3,
      processCount:20000,threadCount:200,handleCount:2000,
      durationMs:i===105?355:4,
      totalIoBytesPerSec:i<95?20000:140*1024**2,
      readBytesPerSec:6000,writtenBytesPerSec:2000,
      evidence:[
        {id:"disk:0",name:"Disk 0 · Active",group:"Disk",unit:"%",
          value:i<70?17:97,at:now-(119-i)*1000-(i%2)*1000,
          monoAtMs:100000+i*1000-(i%2)*1000,sourceSequence:Math.floor(i/2)+1,
          source:"Windows PDH"},
        {id:"net:Ethernet",name:"Ethernet",group:"Network",unit:"B/s",
          value:1280000,at:now-(119-i)*1000-(i%3)*1000,
          monoAtMs:100000+i*1000-(i%3)*1000,sourceSequence:Math.floor(i/3)+1,
          source:"Windows network counters"},
        {id:"ohm:/amdcpu/0/temperature/0",name:"CPU package",group:"Hardware",unit:"°C",
          value:63,at:now-(119-i)*1000-(i%3)*1000,
          monoAtMs:100000+i*1000-(i%3)*1000,sourceSequence:Math.floor(i/3)+1,
          source:"OpenHardwareMonitor WMI"},
        {id:"gpu:GPU-0",name:"GPU load",group:"GPU",unit:"%",
          value:i<55?19:97,at:now-(119-i)*1000-(i%2)*1000,
          monoAtMs:100000+i*1000-(i%2)*1000,sourceSequence:Math.floor(i/2)+1,
          source:"NVIDIA NVML"},
      ],
      topCpu:[{pid:1234,startedAt:100,creationTicks:"132222222222222222",
        name:"recorder-fixture.exe",cpu:82,memory:180*1024**2,ioBytesPerSec:21000}],
      topIo:[{pid:1234,startedAt:100,creationTicks:"132222222222222222",
        name:"recorder-fixture.exe",cpu:82,memory:180*1024**2,ioBytesPerSec:21000}],
      topMemory:[{pid:1234,startedAt:100,creationTicks:"132222222222222222",
        name:"recorder-fixture.exe",cpu:82,memory:180*1024**2,ioBytesPerSec:21000}],
    }));
    const previousSession=frames.map(frame=>({
      ...frame,recordingSession:"previous-session",capturedAt:frame.capturedAt-86400000,
      evidence:frame.evidence.map(item=>({...item,at:item.at-86400000})),
    }));
    const recorderSettings={diskEnabled:false,retentionHours:24,
      diskCapBytes:512*1024**2,ramBudgetBytes:64*1024**2};
    let recorderRangeCalls=0;
    let recorderSettingsWrites=0;
    let recorderStatusNewestAtOffset=0;
    window.__advanceRecorderStatusBounds=()=>{recorderStatusNewestAtOffset+=1000;};
    let holdRecorderStatus=false;
    let releaseRecorderStatus=null;
    window.__holdRecorderStatus=value=>{holdRecorderStatus=Boolean(value);};
    window.__releaseRecorderStatus=()=>{
      holdRecorderStatus=false;releaseRecorderStatus?.();releaseRecorderStatus=null;
    };
    window.__getRecorderRangeCalls=()=>recorderRangeCalls;
    window.__getRecorderSettingsWrites=()=>recorderSettingsWrites;
    const pcodecStatus=()=>({
      diskEnabled:recorderSettings.diskEnabled,
      retentionHours:recorderSettings.retentionHours,
      diskCapBytes:recorderSettings.diskCapBytes,
      ramBudgetBytes:recorderSettings.ramBudgetBytes,
      ramBytes:8*1024**2,ramFrames:frames.length,ramBlocks:2,
      diskBytes:recorderSettings.diskEnabled?64000:0,
      diskFrames:recorderSettings.diskEnabled?previousSession.length:0,
      diskBlocks:recorderSettings.diskEnabled?2:0,
      oldestAt:(recorderSettings.diskEnabled?previousSession[0]:frames[0]).capturedAt,
       newestAt:frames.at(-1).capturedAt+recorderStatusNewestAtOffset,
       droppedForBackpressure:0,pendingFrames:0,lastError:null,
    });
    window.__getRecorderSettings=()=>({...recorderSettings});
    window.__extendRecorderFixture=(count)=>{
      for(let n=0;n<count;n++){
        const previous=frames.at(-1);
        frames.push({...previous,sequence:previous.sequence+1,
          capturedAt:previous.capturedAt+1000,
          capturedMonoMs:previous.capturedMonoMs+1000,
          evidence:previous.evidence.map(item=>({...item,
            at:previous.capturedAt+1000,monoAtMs:previous.capturedMonoMs+1000,
            sourceSequence:item.sourceSequence+1})),
        });
      }
      while(frames.length>360)frames.shift();
    };
    window.__addClockShiftedFrame=()=>{
      window.__extendRecorderFixture(1);
      // Simulate a manual system-clock correction occurring between the
      // recorder process sample and independent device source publication.
      // Their shared monotonic clock remains correctly aligned.
      frames.at(-1).capturedAt-=90_000;
    };
    const snapshot={sequence:1,capturedAt:now,durationMs:5,
      cpu:91,totalMemory:100*1024**3,usedMemory:96*1024**3,
      cpuUtilityPercent:79,cpuBrand:"Fixture CPU",reportedCpuMhz:4200,
      logicalCpus:2,logicalCpuUsage:[80,90],physicalCores:1,
      processCount:1,rows:[process],readBytesPerSec:6000,writtenBytesPerSec:2000};
    let callbackID=1;
    // The native event bridge owns this in WebView2. The browser-only fixture
    // must supply its cleanup hook when navigating away from recorder views.
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
    window.__TAURI_INTERNALS__={
      transformCallback:()=>callbackID++,
      unregisterCallback:()=>{},
      convertFileSrc:path=>path,
      invoke:async(cmd,args)=>{
        if(cmd==="get_history_since")return frames.filter(f=>f.sequence>(args?.sequence??0));
        if(cmd==="get_pcodec_recorder_status"){
          if(holdRecorderStatus)await new Promise(resolve=>{releaseRecorderStatus=resolve;});
          return pcodecStatus();
        }
        if(cmd==="get_pcodec_recorder_settings")return window.__getRecorderSettings();
        if(cmd==="set_pcodec_recorder_settings"){
          recorderSettingsWrites++;
          Object.assign(recorderSettings,args?.settings??{});
          return pcodecStatus();
        }
        if(cmd==="clear_pcodec_recorder_history")return pcodecStatus();
        if(cmd==="get_recorder_range"){
          recorderRangeCalls++;
          let retained=[...previousSession,...frames];
          if(!recorderSettings.diskEnabled)retained=frames;
          const selected=retained.filter(f=>
            f.capturedAt>=args?.startAt&&f.capturedAt<=args?.endAt);
          return {frames:selected,gaps:[],
            oldestAt:selected[0]?.capturedAt??null,
            newestAt:selected.at(-1)?.capturedAt??null,truncated:false};
        }
        if(cmd==="get_recorder_health")return {
          retainedFrames:frames.length,totalRecorded:frames.at(-1).sequence,
          overwrittenFrames:Math.max(0,frames.at(-1).sequence-360),
          droppedForBackpressure:3,workerDisconnected:false,
          oldestSequence:frames[0].sequence,newestSequence:frames.at(-1).sequence,
          newestAt:frames.at(-1).capturedAt,
        };
         if(cmd==="get_process_snapshot_delta")return args?.sequence?null:{kind:"full",data:snapshot};
        if(cmd.includes("get_process_icons"))return {};
        if(cmd.includes("get_process_identity"))return process.creationTicks;
        if(cmd.includes("plugin:event"))return 0;
        return null;
      },
    };
  });
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  await page.goto(origin,{waitUntil:"domcontentloaded"});
  await page.getByRole("button",{name:"Flight Recorder",exact:true}).click();
  await page.locator(".flight-recorder-workspace").waitFor({timeout:30000});
  assert.equal(await page.locator(".fr-workbench-grid>.fr-signal-rail").count(),0);
  assert.equal(await page.locator(".fr-recorded-process-workspace").count(),1);
  assert.equal(await page.locator(".fr-chart-actions").getByRole("button",{name:"Processes"}).getAttribute("aria-pressed"),"true");
  assert.equal(await page.locator(".fr-workbench-grid>.fr-workbench-center").count(),1);
  assert.equal(await page.locator(".fr-workbench-grid>.fr-workbench-inspector").count(),1);
  assert.equal(await page.getByRole("tab",{name:"Summary"}).getAttribute("aria-selected"),"true");
  await page.getByRole("tab",{name:"Summary"}).focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.getByRole("tab",{name:"Devices"}).getAttribute("aria-selected"),"true");
  await page.getByRole("tab",{name:"Summary"}).click();
  // JetBrains-style width changes must preserve the main graph rather than
  // triggering repeated recorder collection or a React rerender per pointer move.
  const pane=page.getByRole("separator",{name:"Resize inspector"});
  const beforePane=await page.locator(".fr-workbench-inspector").evaluate(el=>el.offsetWidth);
  await pane.focus();
  await page.keyboard.press("ArrowLeft");
  const afterPane=await page.locator(".fr-workbench-inspector").evaluate(el=>el.offsetWidth);
  assert(afterPane>=beforePane,"Inspector keyboard splitter did not expand");
  await page.getByRole("button",{name:"Show signal explorer"}).click();
  await page.getByRole("button",{name:"More signal filters"}).click();
  await page.getByRole("menuitemradio",{name:"GPU"}).click();
  assert.match(await page.locator(".fr-events-list").innerText(),/High GPU utilization/);
  await page.getByRole("button",{name:"Reset filters"}).click();
  await page.getByRole("button",{name:"Reset filters"}).focus();
  await page.keyboard.press("Control+f");
  assert.equal(await page.getByRole("searchbox",{name:"Search recorder signals"}).evaluate(
    el=>document.activeElement===el),true);
  const signalSearchStyle=await page.locator(".fr-signal-search").evaluate(function(field){
    const style=getComputedStyle(field);
    return {height:field.getBoundingClientRect().height,outline:style.outlineStyle,
      font:getComputedStyle(field.querySelector("input")).fontSize};
  });
  assert.deepEqual(signalSearchStyle,{height:28,outline:"solid",font:"12px"});
  await page.getByRole("searchbox",{name:"Search recorder signals"}).fill("disk");
  assert.match(await page.locator(".fr-events-list").innerText(),/disk/i);
  await page.getByRole("button",{name:"Clear signal search"}).click();
  // Shared zinc tokens define both themes without altering shell geometry.
  const themeGeometry=await page.evaluate(()=>{
    const root=document.querySelector(".fr-workbench-grid");
    const size=()=>[root.clientWidth,root.clientHeight];
    document.documentElement.dataset.theme="light";
    const light=size();
    document.documentElement.dataset.theme="dark";
    const dark=size();
    return {light,dark};
  });
  assert.deepEqual(themeGeometry.light,themeGeometry.dark);
  await page.waitForFunction(()=>document.querySelector(".fr-facts")?.textContent?.includes("120"));
  assert.equal(await page.locator(".fr-timeline-canvas canvas").count(),1);
  assert.equal(await page.locator(".fr-chart-hover").count(),1);
  assert.equal(await page.locator(".fr-navigator").count(),0);
  for(const selector of [".fr-events-scroller",".fr-workbench-scroller",
    ".fr-inspector-scroller"])assert.equal(await page.locator(selector).count(),1);
  assert.match(await page.locator(".fr-facts").innerText(),/120/);
   assert.equal(await page.locator(".fr-overview-chart").count(),0,
     "The recorder keeps a single timeline instead of an archive overview");
   assert.equal(await page.getByRole("menuitem",{name:"Browse stored history"}).count(),0);
    await page.getByRole("tab",{name:"Devices"}).click();
    assert.equal(await page.locator(".fr-device-resource-rows .resource-item").count(),4);
    // Hosted browser regression: every thumbnail stays inside its own row
    // at the actual dock width, with no self-resizing canvas in this panel.
    const deviceGeometry=await page.locator(".fr-device-index").evaluate(index=>{
      const panel=index.getBoundingClientRect();
      const rows=[...index.querySelectorAll(".resource-item")];
      return {canvas:index.querySelectorAll("canvas").length,
        overflow:index.scrollWidth>index.clientWidth+1,
        valid:rows.every(row=>{
          const r=row.getBoundingClientRect();
          const spark=row.querySelector(".performance-sparkline");
          const s=spark?.getBoundingClientRect();
          const text=row.querySelector(".resource-item-copy")?.getBoundingClientRect();
          return s&&text&&s.width<=56&&s.height<=26&&s.width>0&&s.height>0&&
            s.left>=r.left&&s.right<=r.right+1&&s.top>=r.top&&s.bottom<=r.bottom+1&&
            text.right<=s.left+1&&r.left>=panel.left&&r.right<=panel.right+1;
        })};
    });
    assert.deepEqual(deviceGeometry,{canvas:0,overflow:false,valid:true});
   await page.getByRole("button",{name:"More recorder actions"}).click();
   await page.getByRole("menuitem",{name:"Recording options"}).click();
   const chooseStorage=async(label,choice)=>{
     await page.locator(".fr-storage-choice").filter({hasText:label}).getByRole("button").click();
     await page.getByRole("menuitemradio",{name:choice,exact:true}).click();
   };
   await chooseStorage("Disk retention","7 d");
   await chooseStorage("Disk cap","1 GiB");
   await chooseStorage("RAM budget","128 MiB");
   assert.deepEqual(await page.evaluate(()=>window.__getRecorderSettings()),{
     diskEnabled:false,retentionHours:168,diskCapBytes:1024*1024**2,
     ramBudgetBytes:128*1024**2});
   await page.getByRole("button",{name:"Enable local history"}).click();
   assert.match(await page.locator(".fr-storage-bar").innerText(),/Local disk history on/);
   await page.getByRole("button",{name:"Go to time"}).click();
   const yesterday=await page.evaluate(()=>{
     const at=Date.now()-86400000;
     return new Date(at-new Date(at).getTimezoneOffset()*60000).toISOString().slice(0,16);
   });
   await page.getByRole("textbox",{name:"Flight Recorder timestamp"}).fill(yesterday);
    await page.evaluate(()=>window.__holdRecorderStatus(true));
    await page.getByRole("button",{name:"Go",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector(".fr-facts")?.textContent?.includes("Retained time range"));

    assert.match(await page.locator(".fr-facts").innerText(),/120\s+in range/);
    await page.waitForFunction(()=>[...document.querySelectorAll(".fr-archive-navigator button")]
      .some(button=>button.textContent.includes("Newest retained")&&!button.disabled),{timeout:1500});
    await page.evaluate(()=>window.__releaseRecorderStatus());
    const rangeCallsBeforeBackgroundAdvance=await page.evaluate(()=>window.__getRecorderRangeCalls());
    const settingsWritesBefore=await page.evaluate(()=>window.__getRecorderSettingsWrites());
    await page.evaluate(()=>window.__advanceRecorderStatusBounds());
    if(!await page.locator(".fr-storage-bar").isVisible()){
      await page.getByRole("button",{name:"More recorder actions"}).click();
      await page.getByRole("menuitem",{name:"Recording options"}).click();
    }
    await chooseStorage("Disk retention","1 d");
    await page.waitForFunction(before=>window.__getRecorderSettingsWrites()>before,settingsWritesBefore);
     await page.waitForFunction(()=>[...document.querySelectorAll(".fr-archive-navigator button")]
       .some(button=>button.textContent.includes("Newest retained")&&!button.disabled));

    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(()=>window.__getRecorderRangeCalls()),rangeCallsBeforeBackgroundAdvance,
      "A live retention-bound update must not reissue the saved historical range query");
    await page.getByRole("button",{name:"Live",exact:true}).click();
   await page.waitForFunction(()=>document.querySelector(".fr-facts")?.textContent?.includes("Following live"));
   assert.equal(await page.locator(".fr-recorded-process-grid").isVisible(),true);
  await page.getByRole("button",{name:"Diagnostics",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector(".fr-health")?.textContent?.includes("3"));
  assert.match(await page.locator(".fr-health").innerText(),/Backpressure drops\s+3/);
  assert.match(await page.locator(".fr-health").innerText(),/Monotonic mode/);
  assert(await page.locator(".fr-event").count()>=1,"Expected virtualized threshold signals");
  assert.equal(await page.locator(".fr-signals-virtual").count(),1);
  await page.getByRole("searchbox",{name:"Search recorder signals"}).fill("High GPU utilization");
  assert.match(await page.locator(".fr-events-list").innerText(),/High GPU utilization/);
  await page.getByRole("searchbox",{name:"Search recorder signals"}).fill("High physical disk active time");
  assert.match(await page.locator(".fr-events-list").innerText(),/High physical disk active time/);
  await page.getByRole("button",{name:"Clear signal search"}).click();
  await page.evaluate(async()=>{
    const t=window.__recorderFixtureAt;
    const performance=await import("/src/lib/performance-telemetry-store.ts");
    const before=performance.getPerformanceTelemetry();
    performance.publishPerformanceTelemetry({...before,histories:{
      "time:disk:0":[t-1000,t],"disk:0":[12,39],
      "time:net:Ethernet":[t-1000,t],"net:Ethernet":[256000,1280000],
    }});
    const hardware=await import("/src/lib/hardware-telemetry-store.ts");
    const old=hardware.getHardwareTelemetry();
    hardware.publishHardwareTelemetry({...old,history:{
      "ohm:/amdcpu/0/temperature/0":{
        id:"ohm:/amdcpu/0/temperature/0",parent:"/amdcpu/0",kind:"Temperature",
        unit:"°C",misses:0,points:[{at:t-900,value:63}],
      },
    }});
  });
  await page.getByRole("tab",{name:"Devices"}).click();
  await page.waitForFunction(()=>document.querySelectorAll(".fr-device-resource-rows .resource-item").length===4);
  assert.match(await page.locator(".fr-device-index").innerText(),/63 °C/);
  assert.match(await page.locator(".fr-device-index").innerText(),/GPU load/);
  // All six real source domains must remain visible without toggling tabs.
  assert.equal(await page.locator(".fr-timeline-canvas .fr-track-label").count(),6);
  assert.equal(await page.locator(".fr-timeline-canvas canvas").count(),1);
  const timeline=page.locator(".fr-timeline-canvas");
  assert.equal(await timeline.locator(".fr-lane-primary b").count(),6);
  assert.match(await timeline.locator(".fr-lane-secondary").first().innerText(),/0%.*100%/s);
  assert(await timeline.locator(".fr-selected-observations i").count()>0);
  const detailScale=timeline.getByRole("button",{name:"Detail scale"});
  await detailScale.click();
  assert.equal(await detailScale.getAttribute("aria-pressed"),"true");
  await detailScale.click();
  const trace=timeline.locator("canvas");
  const bounds=await trace.boundingBox();
  await trace.hover({position:{x:Math.floor(bounds.width/2),y:Math.floor(bounds.height/12)}});
  await timeline.locator(".fr-lane-tooltip").waitFor({state:"visible"});
  assert.match(await timeline.locator(".fr-lane-tooltip").innerText(),/CPU time/);
  // Remove all browser-owned instrument histories: the recorded native
  // evidence must still be inspectable for older frames.
  await page.evaluate(async()=>{
    const perf=await import("/src/lib/performance-telemetry-store.ts");
    perf.publishPerformanceTelemetry({...perf.getPerformanceTelemetry(),histories:{}});
    const ohm=await import("/src/lib/hardware-telemetry-store.ts");
    ohm.publishHardwareTelemetry({...ohm.getHardwareTelemetry(),history:{}});
  });
  assert.equal(await page.locator(".fr-device-resource-rows .resource-item").count(),4);
  const channelModes=page.getByRole("group",{name:"Timeline channels",exact:true});
  await channelModes.getByRole("button",{name:"Hardware",exact:true}).click();
  assert.equal(await page.locator(".fr-timeline-canvas .fr-track-label").count(),2);
  assert.equal(await page.locator(".fr-timeline-canvas canvas").count(),1);
  await page.getByRole("button",{name:/^Channels/}).click();
  await page.getByRole("button",{name:"Remove CPU package from timeline",exact:true}).first().click();
  assert.equal(await page.locator(".fr-timeline-canvas .fr-track-label").count(),1);
  await page.getByRole("button",{name:"Add CPU package to timeline",exact:true}).click();
  assert.equal(await page.locator(".fr-timeline-canvas .fr-track-label").count(),2);
  await channelModes.getByRole("button",{name:"Combined",exact:true}).click();
  assert.equal(await page.locator(".fr-timeline-canvas .fr-track-label").count(),8);
  assert.equal(await page.locator(".fr-timeline-canvas canvas").count(),1);
  await page.getByRole("button",{name:"Reset to automatic",exact:true}).click();
  await channelModes.getByRole("button",{name:"System",exact:true}).click();
  assert.equal(await page.locator(".fr-timeline-canvas .fr-track-label").count(),6);
  await page.getByRole("tab",{name:"Summary"}).click();
  await page.locator(".fr-recorded-process-grid .process-row").first().click();
  await page.getByRole("button",{name:"Trace process"}).click();
  assert.match(await page.locator(".fr-process-focus").innerText(),/120 \/ 120/);
  await page.locator(".fr-process-appearances button").first().click();
  assert.match(await page.locator(".fr-facts").innerText(),/Inspecting history/);
  await page.getByRole("button",{name:"Clear focus"}).click();
  await page.setViewportSize({width:900,height:700});
  await page.waitForFunction(()=>document.querySelector(".fr-workbench-grid")?.classList
    .contains("fr-events-hidden"));
  await page.getByRole("button",{name:"Show signal explorer"}).click();
  assert.equal(await page.locator(".fr-events").isVisible(),true);
  assert.equal(await page.locator(".fr-signal-columns").count(),1);
  await page.getByRole("button",{name:"Hide signal explorer"}).click();
  // At the narrower overlay breakpoint the toolbar must remain clickable too.
  await page.setViewportSize({width:600,height:720});
  await page.getByRole("button",{name:"Show signal explorer"}).click();
  assert.equal(await page.locator(".fr-events").isVisible(),true);
  await page.getByRole("button",{name:"Hide signal explorer"}).click();
  await page.setViewportSize({width:900,height:700});
  const widths=await page.locator(".flight-recorder-workspace").evaluate(element=>({
    scroll:element.scrollWidth,client:element.clientWidth,
  }));
  assert(widths.scroll<=widths.client+2,
    "Flight Recorder introduced horizontal overflow at 900px");
  const slider=page.getByRole("slider",{name:"Select recorded frame on synchronized graphs"});
  const clickFrame=async(index,total=120)=>{
    const box=await slider.boundingBox();
    assert(box,"The graph must have an interactive measured width");
    await slider.click({position:{x:Math.max(1,box.width*index/(total-1)),
      y:Math.max(1,box.height/2)}});
  };
  await clickFrame(20);
  await page.getByRole("button",{name:"1 min"}).click();
  assert.match(await page.locator(".fr-facts").innerText(),/120/);
  assert.equal(await page.locator(".fr-navigator").count(),0);
  await page.getByRole("button",{name:"Full window"}).click();
  assert.match(await page.locator(".fr-facts").innerText(),/Inspecting history/);
  await page.getByRole("tab",{name:"Summary"}).click();
  const observed=await page.locator(".fr-metrics").innerText();
  assert.match(observed,/31.0%/);
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  assert.match(await page.locator(".fr-facts").innerText(),/Inspecting history/);
  await page.locator('button[title="Pin current recording sample for comparison"]').click();
  assert.match(await page.locator(".fr-comparison").innerText(),/Reference/);
  await page.getByRole("button",{name:"Live",exact:true}).click();
  assert.match(await page.locator(".fr-comparison").innerText(),/\+60 pp/);
  assert.equal(await page.locator(".fr-comparison-metric").count(),6);
  assert.equal(await page.locator(".fr-evidence-row").count(),5,
    "Reference comparison must join four exact historical source identities");
  assert.match(await page.locator(".fr-evidence-table").innerText(),/CPU package/);
  assert.match(await page.locator(".fr-evidence-table").innerText(),/\+80%/);
  assert.match(await page.locator(".fr-evidence-table").innerText(),/NVIDIA NVML/);
  await page.getByRole("button",{name:"Performance",exact:true}).click();
  await page.locator(".flight-recorder-workspace").waitFor({state:"detached"});
  await page.getByRole("button",{name:"Flight Recorder",exact:true}).click();
  await page.getByRole("tab",{name:"Compare"}).click();
  await page.locator(".fr-comparison-metric").first().waitFor();
  assert.match(await page.locator(".fr-comparison").innerText(),/\+60 pp/);
  await page.getByRole("button",{name:"Clear",exact:true}).click();
  assert.equal(await page.locator(".fr-comparison-metric").count(),0);
  assert.match(await page.locator(".fr-facts").innerText(),/Following live/);
  const downloadPromise=page.waitForEvent("download");
  await page.getByRole("button",{name:"Export incident"}).click();
  const downloaded=await downloadPromise;
  assert.match(downloaded.suggestedFilename(),/task-flight-recorder-.*\.json$/);
  const report=JSON.parse(await readFile(await downloaded.path(),"utf8"));
  assert.equal(report.schema,"task.flight-recorder.v1");
  assert.equal(report.scope,"incident");
  assert(report.frames.length>0&&report.frames.length<=61);
  assert.equal(report.selectedSequence,120);
  assert.equal(report.frames.at(-1).evidence.length,4);
  assert.equal(report.correlatedReadings.length,4);
  // A pinned frame that is evicted from the 360-entry native ring must NOT
  // silently display the newest recording under an old selection label.
  await clickFrame(20);
  await page.evaluate(()=>window.__extendRecorderFixture(400));
  await page.getByRole("button",{name:"Refresh recorder"}).click();
  await page.getByText(/Sample #21 was evicted from RAM/).waitFor();
  assert.equal(await page.locator(".fr-metrics").count(),0);
  await page.getByRole("button",{name:"Follow latest"}).click();
  // Pinning opens Compare. Following live changes the frame, not the
  // inspector tab; select Summary before asserting its metrics.
  await page.getByRole("tab",{name:"Summary"}).click();
  await page.locator(".fr-metrics").waitFor();
  assert.match(await page.locator(".fr-facts").innerText(),/Following live/);
  // Navigate away and back: native cursor retained, original frames retained.
  await page.getByRole("button",{name:"Performance",exact:true}).click();
  await page.locator(".flight-recorder-workspace").waitFor({state:"detached"});
  await page.getByRole("button",{name:"Flight Recorder",exact:true}).click();
  await page.locator(".flight-recorder-workspace").waitFor();
  assert.match(await page.locator(".fr-facts").innerText(),/360/);
  await page.evaluate(()=>window.__addClockShiftedFrame());
  await page.getByRole("button",{name:"Refresh recorder"}).click();
  await page.getByText(/Wall-clock and monotonic offsets differ/).waitFor();
  await page.getByRole("button",{name:"Diagnostics",exact:true}).click();
  assert.match(await page.locator(".fr-health").innerText(),/Discrepancy/);
  await page.getByRole("tab",{name:"Devices"}).click();
  assert.equal(await page.locator(".fr-device-resource-rows .resource-item").count(),4,
    "Monotonic source evidence survives a 90s wall-clock adjustment");
  const shiftedExportPromise=page.waitForEvent("download");
  await page.getByRole("button",{name:"Export incident"}).click();
  const shiftedExport=JSON.parse(await readFile(await (await shiftedExportPromise).path(),"utf8"));
  assert(shiftedExport.frames.length>10,
    "Incident export retains actual neighboring monotonic frames despite wall clock jump");
  // Exact historical PID+creation identity enables deep-link; recycled PIDs
  // must never navigate as the same process.
  await page.getByRole("tab",{name:"Summary"}).click();
  await page.locator(".fr-recorded-process-grid .process-row").first().click();
  await page.getByRole("button",{name:"Inspect live"}).click();
  await page.getByRole("button",{name:"Processes",exact:true}).waitFor();
  assert.equal(errors.length,0,"Page exceptions: "+errors.join(" | "));
  console.log(JSON.stringify({result:"PASS",frames:360,sixSynchronizedLanes:true,
    thresholdSignals:true,rewind:true,viewSwitchRetained:true,
    exactProcessNavigation:true,crossDomainAligned:true,processTrajectory:true,
    pinnedComparison:true,noHorizontalOverflow:true,nativeEvidencePersists:true,
     deviceTimeline:true,integratedGraphSeeking:true,zoomPreservesSelection:true,
     sharedScrollViews:true,keyboardScrubbing:true,expiredSampleSafe:true,
    wallClockAdjustmentSafe:true,monotonicIncidentExport:true,
    errors:errors.length}));
}finally{
  await browser?.close();
  server.kill();
}
