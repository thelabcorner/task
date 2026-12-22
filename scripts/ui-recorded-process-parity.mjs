import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";
const origin="http://127.0.0.1:1461/";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1461","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let ready=false;
  for(let n=0;n<130;n++){
    try{if((await fetch(origin)).ok){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(ready,"Vite fixture not available");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--no-first-run","--disable-extensions"]});
  const page=await browser.newPage({viewport:{width:1350,height:850}});
  await page.addInitScript(()=>{
    const now=Date.now();
    const live={pid:1234,parentPid:null,startedAt:100,
      creationTicks:"133700000000001234",name:"running-fixture.exe",
      executable:"C:\\running-fixture.exe",cpu:24,cpuReady:true,memory:320000000,
      virtualMemory:500000000,readBytesPerSec:12000,writtenBytesPerSec:10000};
    const ended={...live,pid:4321,creationTicks:"133700000000004321",
      name:"ended-fixture.exe",executable:"C:\\ended-fixture.exe",cpu:7};
    const frames=Array.from({length:24},(_,i)=>({
      sequence:i+1,capturedAt:now-(23-i)*1000,
      capturedMonoMs:100000+i*1000,recordingSession:"focused-ui",
      cpu:20+i,usedMemory:(25+i)*100000000,totalMemory:10000000000,
      readBytesPerSec:10000+i*1000,writtenBytesPerSec:5000+i*500,
      totalIoBytesPerSec:15000+i*1500,
      durationMs:3,processCount:2,memoryKind:"private",
      topCpu:[{...live,cpu:20+i,ioBytesPerSec:22000},{...ended,ioBytesPerSec:3000}],
      topMemory:[],topIo:[],evidence:[],
    }));
    const snapshot={sequence:1,capturedAt:now,durationMs:2,
      cpu:42,totalMemory:10000000000,usedMemory:5000000000,
      cpuBrand:"Fixture",reportedCpuMhz:4200,
      logicalCpus:2,logicalCpuUsage:[20,40],physicalCores:1,
      processCount:1,rows:[live],readBytesPerSec:12000,writtenBytesPerSec:10000};
    let callback=0;
    window.__TAURI_INTERNALS__={
      transformCallback:()=>++callback,unregisterCallback:()=>{},
      convertFileSrc:path=>path,
      invoke:async(cmd,args)=>{
        if(cmd==="get_history_since")return frames.filter(f=>f.sequence>(args?.sequence??0));
        if(cmd==="get_process_snapshot_delta")return args?.sequence?null:{kind:"full",data:snapshot};
        if(cmd==="get_process_priority")return {priorityClass:"normal",creationTicks:live.creationTicks};
        if(cmd==="get_recorder_health")return null;
        if(cmd==="get_archive_status")return null;
        if(cmd.includes("get_process_icons"))return {};
        if(cmd.includes("plugin:event"))return 0;
        return null;
      },
    };
  });
  const pageErrors=[];
  page.on("pageerror",error=>pageErrors.push(error.message));
  await page.goto(origin,{waitUntil:"domcontentloaded"});
  await page.getByRole("button",{name:"Flight Recorder",exact:true}).click();
  const grid=page.locator(".fr-recorded-process-grid");
  await grid.locator(".process-row").first().waitFor({timeout:20000});
  const running=grid.locator('[data-process="1234:133700000000001234"]');
  const ended=grid.locator('[data-process="4321:133700000000004321"]');
  assert.equal(await running.count(),1);
  assert.equal(await ended.count(),1);
  assert.match(await page.locator(".fr-recorded-status-summary").innerText(),/1 still running · 1 ended/);
  assert.equal(await ended.getAttribute("class").then(c=>c.includes("process-historical-ended")),true);
  assert.match(await ended.innerText(),/Ended/);
  await running.click({button:"right"});
  const liveMenu=page.getByRole("menu",{name:"Actions for running-fixture.exe"});
  await liveMenu.waitFor();
  for(const id of ["reveal","ports","priority","end-process"]){
    const action=liveMenu.locator('[data-desktop-menu-action="'+id+'"]');
    assert.equal(await action.isEnabled(),true,
      "Verified live process should expose action "+id);
  }
  assert.equal(await liveMenu.locator('[data-desktop-menu-action="trace"]').isEnabled(),true);
  await page.keyboard.press("Escape");
  await ended.click({button:"right"});
  const oldMenu=page.getByRole("menu",{name:"Actions for ended-fixture.exe"});
  await oldMenu.waitFor();
  for(const id of ["reveal","ports","priority","end-process","inspect-live"]){
    assert.equal(await oldMenu.locator('[data-desktop-menu-action="'+id+'"]').isEnabled(),false,
      "Ended historical process must not offer live-only operation "+id);
  }
  assert.equal(await oldMenu.locator('[data-desktop-menu-action="trace"]').isEnabled(),true);
  await page.keyboard.press("Escape");
  const cpu=grid.locator('[data-column-key="cpu"]');
  assert(Number(await cpu.locator(".process-header-trend").getAttribute("data-sample-count"))>=20,
    "Header uses captured historical observations instead of an empty history");
  await cpu.hover();
  const popup=page.locator(".task-header-trend-peek");
  await popup.waitFor();
  const bounds=await popup.boundingBox();
  assert(bounds.x>=0&&bounds.x+bounds.width<=1350,
    "Header tooltip must remain horizontally inside viewport");
  assert.equal(pageErrors.length,0,JSON.stringify(pageErrors));
  console.log("Recorded context/browser parity PASS: live actions, ended states, trace, graphs, popup");
}finally{
  await browser?.close();
  server.kill();
}
