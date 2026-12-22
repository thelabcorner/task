import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";

// Native-bridge fixture. Browser-only; does not start Task.exe, touch Windows
// profile state, or call Windows Task Manager.
const port=1479;
const url="http://127.0.0.1:"+port;
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port",String(port),"--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let online=false;
  for(let i=0;i<100;i++){
    try{if((await fetch(url)).ok){online=true;break;}}catch{}
    await new Promise(r=>setTimeout(r,100));
  }
  assert(online,"disk unit parity fixture server failed to start");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--disable-extensions","--no-first-run"]});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.addInitScript(()=>{
    window.__diskParity={state:"measured",calls:[]};
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
    let callback=0;
    window.__TAURI_INTERNALS__={
      transformCallback:()=>++callback,unregisterCallback:()=>{},
      convertFileSrc:path=>path,
      invoke:async(command,args)=>{
        if(command==="get_physical_disk_snapshot_since"){
          const sequence=args?.sequence??0;
          window.__diskParity.calls.push({sequence,mode:window.__diskParity.state});
          const mode=window.__diskParity.state;
          if(sequence===0 || (sequence===1&&mode==="missing")){
            return {
              sequence:sequence===0?1:2,capturedAt:Date.now(),durationMs:2,
              status:"ready",source:"Windows PDH",message:null,
              disks:[{instance:"0 C:",diskIndex:0,
                readBytesPerSec:sequence===0?30_000_000:null,
                writeBytesPerSec:sequence===0?20_000_000:null,
                activePercent:sequence===0?37:null,
                averageQueueLength:0.1,volumeLetters:["C:"],volumes:[]}],
            };
          }
          return null;
        }
        if(command==="get_device_snapshot_since")return null;
        if(command.startsWith("plugin:"))return 0;
        return null;
      }
    };
  });
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.goto(url,{waitUntil:"domcontentloaded"});
  await page.waitForFunction(()=>window.__diskParity.calls.length>0,{},{timeout:15000});
  await page.getByRole("button",{name:"Performance",exact:true}).click();
  const rail=page.locator(".performance-rail .resource-item");
  await page.waitForFunction(()=>document.querySelectorAll(".performance-rail .resource-item").length>=3,
    {},{timeout:12000});
  await rail.nth(2).click();
  const graph=page.locator(".performance-graph");
  await graph.waitFor();
  await graph.getByRole("heading",{name:"Disk active time",exact:true}).waitFor();
  const measured=await page.locator(".performance-graph-axis-head").innerText();
  assert.match(measured,/100%/);
  assert.doesNotMatch(measured,/Auto scale/);
  const before=await page.locator(".performance-chart-reading").innerText();
  assert.match(before,/37(?:\.0)?%/,"37% Active time must remain a percentage despite 50 MB/s transfer");
  await page.evaluate(()=>{window.__diskParity.state="missing"});
  await page.waitForFunction(()=>window.__diskParity.calls.some(
    call=>call.sequence===1&&call.mode==="missing"),{},{timeout:15000});
  await page.waitForFunction(()=>document.querySelector(".performance-chart-reading")?.textContent==="—",
    {},{timeout:8000});
  const after=await page.locator(".performance-chart-reading").innerText();
  const axis=await page.locator(".performance-graph-axis-head").innerText();
  assert.match(axis,/100%/);
  assert.doesNotMatch(axis,/Auto scale/);
  assert.equal(after,"—");
  assert.deepEqual(errors,[],"browser may not throw on missing PDH active time");
  console.log(JSON.stringify({passed:true,measured,after,axis,calls:
    await page.evaluate(()=>window.__diskParity.calls)},null,2));
}finally{
  await browser?.close();
  server.kill();
}
