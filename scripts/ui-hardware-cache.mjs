import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Isolated preview: no real WMI/NVML queries, fan writes, file modifications,
// or interaction with the user's live desktop.
const url="http://127.0.0.1:1442/?processes=20000";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1442","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let started=false;
  for(let i=0;i<100;i++){
    try{if((await fetch(url)).ok){started=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(started,"Hardware test server not ready");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({
    executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--no-first-run","--disable-extensions"],
  });
  const page=await browser.newPage({viewport:{width:1440,height:850}});
  const errors=[];
  page.on("pageerror",err=>errors.push(String(err)));
  await page.goto(url,{waitUntil:"domcontentloaded"});
  await page.getByRole("button",{name:"Hardware",exact:true}).click();
  await page.locator(".hardware-workspace").waitFor({timeout:30000});
  await page.evaluate(async()=>{
    const gpuStore=await import("/src/lib/nvidia-telemetry-store.ts");
    const gpu={
      index:0,name:"Fixture NVIDIA GPU",uuid:"fixture-gpu",
      utilizationPercent:27,temperatureCelsius:64,memoryControllerPercent:4,
      encoderPercent:null,decoderPercent:null,powerWatts:81,fanPercent:30,
      graphicsClockMhz:1530,memoryClockMhz:7000,memoryUsedBytes:2*1024**3,
      memoryTotalBytes:8*1024**3,driverVersion:"fixture",performanceState:0,
    };
    window.__hardwareFixture={gpu,now:Date.now()};
    const snapshot={sequence:1,capturedAt:Date.now(),durationMs:1,source:"NVIDIA NVML",
      status:"ready",message:null,devices:[gpu]};
    gpuStore.publishNvidiaTelemetry({...gpuStore.getNvidiaTelemetry(),
      snapshot,observations:[snapshot],error:null});
  });
  await page.waitForFunction(async()=>{
    const store=await import("/src/lib/hardware-telemetry-store.ts");
    return !!store.getHardwareTelemetry().history["nvml:fixture-gpu/temp"];
  },{timeout:10000});
  await page.evaluate(async()=>{
    const store=await import("/src/lib/hardware-telemetry-store.ts");
    const historyTools=await import("/src/lib/hardware-history.ts");
    const gpuTools=await import("/src/lib/hardware-nvml-sensors.ts");
    const {gpu,now}=window.__hardwareFixture;
    const sensors=Array.from({length:20},(_,i)=>({
      id:"/amdcpu/"+i+"/temperature/0",parent:"/amdcpu/"+i,
      kind:"Temperature",name:"CPU package "+i,unit:"°C",value:40+i,
    }));
    const gpuSensors=gpuTools.nvmlSensors([gpu]).map(sensor=>({
      ...sensor,id:sensor.id.slice("nvml:".length),
    }));
    let series={};
    for(let i=0;i<45;i++){
      const at=now-(44-i)*1000;
      series=historyTools.appendHardwareHistory(series,sensors.map(s=>({
        ...s,value:s.value+i*.02})),at,128,"ohm:");
      series=historyTools.appendHardwareHistory(series,gpuSensors,at,128,"nvml:");
    }
    const previous=store.getHardwareTelemetry();
    store.publishHardwareTelemetry({...previous,
      snapshot:{sequence:45,capturedAt:now,source:"OpenHardwareMonitor WMI",
        status:"ready",message:null,sensors},error:null,history:series});
    window.__hardwareFixture.sensors=sensors;
    window.__hardwareFixture.gpuSensors=gpuSensors;
  });
  const panel=page.locator(".hardware-workspace");
  await page.locator(".hardware-device").first().click();
  const count=page.locator(".hardware-stat-strip > div").last().locator("strong");
  await assert.equal(await count.innerText(),"45");
  const navigations=[];
  for(let i=0;i<5;i++){
    await page.getByRole("button",{name:"Processes",exact:true}).click();
    await panel.waitFor({state:"detached"});
    assert.equal(await page.locator(".hardware-chart canvas,.hardware-device .performance-sparkline").count(),0);
    await page.evaluate(async index=>{
      const store=await import("/src/lib/hardware-telemetry-store.ts");
      const tools=await import("/src/lib/hardware-history.ts");
      const previous=store.getHardwareTelemetry();
      const fixture=window.__hardwareFixture;
      const at=fixture.now+index*1000;
      let history=tools.appendHardwareHistory(previous.history,fixture.sensors,at,128,"ohm:");
      history=tools.appendHardwareHistory(history,fixture.gpuSensors,at,128,"nvml:");
      store.publishHardwareTelemetry({...previous,
        snapshot:{...previous.snapshot,sequence:45+index,capturedAt:at},
        history});
    },i+1);
    const start=Date.now();
    await page.getByRole("button",{name:"Hardware",exact:true}).click();
    await panel.waitFor();
    await count.waitFor();
    navigations.push(Date.now()-start);
    assert.equal(await count.innerText(),String(46+i),
      "Time-stamped sensor measurements reset on tab reentry");
  }
  const viewport=page.locator(".hardware-device-viewport");
  const offset=await viewport.evaluate(element=>{
    element.scrollTop=410;return element.scrollTop;
  });
  assert(offset>100,"Virtual rail didn't become scrollable");
  await page.getByRole("button",{name:"Processes",exact:true}).click();
  await panel.waitFor({state:"detached"});
  await page.getByRole("button",{name:"Hardware",exact:true}).click();
  await panel.waitFor();
  await page.evaluate(()=>new Promise(resolve=>
    requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const restored=await viewport.evaluate(element=>element.scrollTop);
  assert(Math.abs(restored-offset)<4,
    "Hardware virtual-rail scroll position was not restored");
  // Inspect the second native provider as well: its UUID-scoped series was
  // retained even while the Hardware tab and Canvas graph were detached.
  await viewport.evaluate(element=>{element.scrollTop=element.scrollHeight;});
  const gpuButton=page.locator(".hardware-device[title*='nvml:fixture-gpu']");
  await gpuButton.waitFor({timeout:10000});
  await gpuButton.click();
  assert.equal(await count.innerText(),"50","GPU history was not retained across tab switches");
  const currentGpu=await page.locator(".hardware-provider-label").innerText();
  assert.match(currentGpu,/NVIDIA NVML/);
  await page.getByRole("button",{name:"Processes",exact:true}).click();
  await panel.waitFor({state:"detached"});
  await page.getByRole("button",{name:"Hardware",exact:true}).click();
  await panel.waitFor();
  assert.match(await page.locator(".hardware-provider-label").innerText(),/NVIDIA NVML/,
    "Selected NVIDIA device did not survive navigation");
  assert.equal(await count.innerText(),"50");
  // Performance and Hardware must consume the same NVIDIA session provider.
  await page.getByRole("button",{name:"Performance",exact:true}).click();
  await page.locator(".performance-workspace").waitFor();
  await page.locator(".resource-item[title*='GPU']").first().waitFor({timeout:10000});
  await page.getByRole("button",{name:"Hardware",exact:true}).click();
  await panel.waitFor();
  assert.match(await page.locator(".hardware-provider-label").innerText(),/NVIDIA NVML/);
  assert.equal(await count.innerText(),"50",
    "Visiting Performance must not clear the Hardware GPU series");
  assert.equal(errors.length,0,"Browser exceptions: "+errors.join(" | "));
  console.log(JSON.stringify({result:"PASS",processes:20000,devices:21,
    sensorHistory:50,gpuHistory:50,cycles:5,navigationMs:navigations,
    railScrollRestored:restored,crossTabGpuShared:true,
    canvasReleased:true,errors:0}));
}finally{
  await browser?.close();
  server.kill();
}
