import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";
const origin="http://127.0.0.1:1483/";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1483","--strictPort"
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let available=false;
  for(let i=0;i<100;i++){
    try{if((await fetch(origin)).ok){available=true;break;}}catch{}
    await new Promise(r=>setTimeout(r,100));
  }
  assert(available,"history fixture Vite failed to boot");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--disable-extensions","--no-first-run"]});
  const page=await browser.newPage({viewport:{width:1400,height:900}});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.addInitScript(()=>{
    let cb=0;
    const now=Date.now();
    window.__historyCalls={compact:0,forensic:0,delta:0};
    const hist=Array.from({length:54},(_,i)=>({
      sequence:i+1,capturedAt:now-(53-i)*1000,cpu:12+i/6,
      usedMemory:30e9+i*1e7,totalMemory:64e9,
      readBytesPerSec:i*200,writtenBytesPerSec:i*100,
      logicalCpuUsage:[i%34,(i*3)%69]
    }));
    const snapshot={
      sequence:54,capturedAt:now,durationMs:8,
      totalMemory:64e9,usedMemory:31e9,
      cpu:20,logicalCpus:2,logicalCpuUsage:[25,38],
      processCount:1,reportedCpuMhz:3000,cpuBrand:"Simulated fixture CPU",
      cpuSampleSource:"nt-kernel",cpuSampleIntervalMs:900,
      readBytesPerSec:1000,writtenBytesPerSec:400,
      rows:[{pid:2000,parentPid:null,startedAt:1760000000,
        creationTicks:"134379700000000000",name:"fixture.exe",executable:"C:\\fixture.exe",
        cpu:1,cpuReady:true,memory:1024,workingSet:2048,virtualMemory:4096,
        readBytesPerSec:0,writtenBytesPerSec:0,readBytesTotal:0,writtenBytesTotal:0}]
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
    window.__TAURI_INTERNALS__={
      transformCallback:()=>++cb,unregisterCallback:()=>{},
      convertFileSrc:path=>path,
      invoke:async(command,args)=>{
        if(command==="get_graph_history_since"){window.__historyCalls.compact++;return hist}
        if(command==="get_history_since"){window.__historyCalls.forensic++;return []}
        if(command==="get_process_snapshot_delta"){
          window.__historyCalls.delta++;
          return (args?.sequence??0)<54?{kind:"full",data:snapshot}:null;
        }
        if(command.startsWith("plugin:"))return 0;
        if(command==="get_process_icons")return [];
        return null;
      }
    };
  });
  console.log("Loading native IPC fixture");await page.goto(origin,{waitUntil:"domcontentloaded"});
  // The crucial acceptance condition: while Processes is still active the
  // native history has already been read, no visit to Performance required.
  console.log("Awaiting compact history");await page.waitForFunction(()=>window.__historyCalls?.compact>=1,null,{timeout:10000});
  assert.equal(await page.getByRole("button",{name:"Processes",exact:true}).getAttribute("aria-current"),"page");
  const before=await page.evaluate(()=>({...window.__historyCalls}));
  assert.equal(before.forensic,0,"Performance hydration transferred a forensic frame");
  console.log("Opening Performance");await page.getByRole("button",{name:"Performance",exact:true}).click();
  await page.locator("canvas.performance-canvas").waitFor({timeout:10000});
  await page.waitForFunction(()=>{
    const label=document.querySelector(".performance-graph-axis-foot")?.textContent??"";
    return /[1-9][0-9] measured samples/.test(label);
  },null,{timeout:10000});
  const axis=await page.locator(".performance-graph-axis-foot").innerText();
  const after=await page.evaluate(()=>({...window.__historyCalls}));
  assert.equal(after.forensic,0,"Graphs must not call full Flight Recorder IPC");
  assert(after.compact>=1);
  assert.deepEqual(errors,[],"Unexpected frontend errors");
  console.log(JSON.stringify({passed:true,
    compactReads:after.compact,forensicReads:after.forensic,
    previsitCompactReads:before.compact,axis,errors:errors.length},null,2));
}finally{await browser?.close();server.kill();}
