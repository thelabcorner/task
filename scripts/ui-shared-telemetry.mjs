import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";

const origin="http://127.0.0.1:1466/";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1466","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let online=false;
  for(let i=0;i<100;i++){
    try{if((await fetch(origin)).ok){online=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(online,"shared telemetry Vite fixture failed to boot");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--disable-extensions","--no-first-run"]});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.addInitScript(()=>{
    window.__taskCalls={device:[],physical:[],legacy:0};
    let callback=0;
    // The real event plugin exposes this cleanup bridge. Simulated native
    // runtime must implement it when background collectors mount on launch.
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
    window.__TAURI_INTERNALS__={
      transformCallback:()=>++callback,unregisterCallback:()=>{},
      convertFileSrc:path=>path,
      invoke:async(command,args)=>{
        if(command==="get_device_snapshot_since"){
          window.__taskCalls.device.push(args?.sequence??0);
          return (args?.sequence??0)>0?null:{
            sequence:1,capturedAt:Date.now(),durationMs:2,
            disks:[{mountPoint:"C:\\",name:"System",fileSystem:"NTFS",kind:"SSD",
              totalBytes:1000000,availableBytes:500000,usedBytes:500000,
              throughputReadBytesPerSec:null,throughputWriteBytesPerSec:null,
              throughputStatus:"unavailable"}],
            networkAdapters:[],gpu:{available:false,unavailableReason:"fixture"},error:null,
          };
        }
        if(command==="get_physical_disk_snapshot_since"){
          window.__taskCalls.physical.push(args?.sequence??0);
          return (args?.sequence??0)>0?null:{
            sequence:1,capturedAt:Date.now(),durationMs:2,
            status:"ready",source:"Windows PDH",message:null,
            disks:[{instance:"0 C:",diskIndex:0,readBytesPerSec:1024,
              writeBytesPerSec:512,activePercent:12,averageQueueLength:0,
              volumeLetters:["C:"],volumes:[]}],
          };
        }
        if(command==="get_device_snapshot"){window.__taskCalls.legacy++;return null;}
        if(command.startsWith("plugin:"))return 0;
        return null;
      },
    };
  });
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.goto(origin,{waitUntil:"domcontentloaded"});
  // Parity: disk and network histories start collecting while Processes is
  // still the active workspace, before Performance has ever been opened.
  await page.waitForFunction(()=>window.__taskCalls.device.length>=1 &&
    window.__taskCalls.physical.length>=1,{},{timeout:15000});
  assert.equal(await page.getByRole("button",{name:"Processes",exact:true}).getAttribute("aria-current"),"page");
  await page.getByRole("button",{name:"Performance",exact:true}).click();
  await page.getByRole("button",{name:"Devices",exact:true}).click();
  await page.getByRole("heading",{name:"Devices"}).waitFor({timeout:15000});
  await page.waitForFunction(()=>window.__taskCalls.device.length>=1 &&
    window.__taskCalls.physical.length>=1);
  const initial=await page.evaluate(()=>structuredClone(window.__taskCalls));
  assert.equal(initial.legacy,0,"legacy redundant full-inventory API should not be used");
  await page.waitForTimeout(5300);
  const counts=await page.evaluate(()=>structuredClone(window.__taskCalls));
  assert(counts.device.length<=6,"two mounted views created multiple device timers");
  assert(counts.physical.length<=5,"two mounted views created multiple disk timers");
  assert(counts.device.slice(1).every(sequence=>sequence===1),
    "device cursor did not persist across consumers");
  assert(counts.physical.slice(1).every(sequence=>sequence===1),
    "physical disk cursor did not persist across consumers");
  assert.deepEqual(errors,[],"unexpected browser errors");
  console.log(JSON.stringify({passed:true,counts:{
    deviceReads:counts.device.length,physicalReads:counts.physical.length,
    legacyReads:counts.legacy,
  },elapsedWindowMs:5300},null,2));
}finally{
  await browser?.close();
  server.kill();
}
