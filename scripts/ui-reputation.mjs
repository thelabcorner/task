import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Isolated reputation UI contract: native authenticated lookup, provider
// failure fallback, and *no* automatic network requests on tab activation.
const url = process.env.TASK_PREVIEW_URL || "http://127.0.0.1:17320";
const server = process.env.TASK_PREVIEW_URL ? null : spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","17320","--strictPort",
],{cwd:resolve("."),stdio:"ignore",windowsHide:true});
let browser;
try {
  let ready=false;
  for(let attempt=0;attempt<100;attempt++){
    try{if((await fetch(url)).ok){ready=true;break;}}catch{}
    await new Promise(done=>setTimeout(done,100));
  }
  assert(ready,"Vite preview failed to start");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:process.env.TASK_BROWSER_PATH||(existsSync(chrome)?chrome:edge),
    headless:true,args:["--no-first-run","--disable-extensions"]});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.addInitScript(()=>{
    localStorage.setItem("task.tree","false");
    localStorage.setItem("task.inspector","true");
    window.__reputationCalls=[];
    const row={pid:1800,parentPid:null,startedAt:1760000000,name:"explorer.exe",
      executable:"C:\\Windows\\explorer.exe",cpu:1.2,memory:21e6,virtualMemory:90e6,
      readBytesPerSec:100,writtenBytesPerSec:10,readBytesTotal:10000,writtenBytesTotal:20000};
    const snapshot={sequence:1,capturedAt:Date.now(),durationMs:2,logicalCpus:16,
      cpu:8,totalMemory:64*1024**3,usedMemory:21*1024**3,
      processCount:1,rows:[row],readBytesPerSec:100,writtenBytesPerSec:10};
    window.__TAURI_INTERNALS__={invoke:async(command,args={})=>{
      switch(command){
        case "get_process_snapshot_delta":return args.sequence<1?{kind:"full",data:snapshot}:null;
        case "get_port_snapshot_since":return null;
        case "get_process_icons":return (args.paths||[]).map(path=>({path,dataUrl:null}));
        case "get_process_diagnostics":return {
          pid:1800,creationTicks:"133700000000000000",handleCount:60,priorityClass:32,
          threads:[],modules:[],threadEnumerationAvailable:true,moduleEnumerationAvailable:true,
          threadsTruncated:false,modulesTruncated:false,
        };
        case "locate_sigcheck":return "C:\\Tools\\Sigcheck\\sigcheck64.exe";
        case "hash_process_image":return {
          sha256:"a".repeat(64),fileSizeBytes:1234567,
          executablePath:row.executable,fileMayHaveChanged:false,
        };
        case "lookup_virustotal_process":
          window.__reputationCalls.push({provider:"native",pid:args.pid,key:!!args.apiKey});
          return {sha256:"a".repeat(64),found:true,malicious:1,suspicious:0,
            harmless:60,undetected:10,engineTotal:71,lastAnalysisDate:1760000000,
            permalink:"https://www.virustotal.com/gui/file/"+"a".repeat(64)};
        case "lookup_virustotal_sigcheck":
          window.__reputationCalls.push({provider:"sigcheck",pid:args.pid});
          throw new Error("Windows error 31: provider unavailable");
        case "open_virustotal_file":
          window.__reputationCalls.push({provider:"browser",sha:args.sha256});
          return null;
        default:return null;
      }
    }};
  });
  await page.goto(url,{waitUntil:"domcontentloaded"});
  await page.locator(".process-row").first().waitFor();
  await page.locator(".process-row").first().click();
  await page.getByRole("tab",{name:"VirusTotal"}).click();
  try {
    await page.getByLabel("VirusTotal API key").waitFor({timeout:8000});
  } catch (error) {
    console.error("Reputation UI diagnostics:", (await page.locator("body").innerText()).slice(-2200));
    console.error("Captured frontend exceptions:", errors);
    throw error;
  }
  assert.deepEqual(await page.evaluate(()=>window.__reputationCalls),[],
    "Opening the reputation tab must never disclose a hash automatically");
  // Authenticated native path is one click; no preparatory hash action.
  await page.getByLabel("VirusTotal API key").fill("test-only-key");
  await page.getByRole("button",{name:"Check natively"}).click();
  await page.getByText("1 / 71 detections or suspicions").waitFor();
  assert.deepEqual(await page.evaluate(()=>window.__reputationCalls),[
    {provider:"native",pid:1800,key:true},
  ]);
  await page.getByRole("button",{name:"Open VirusTotal report"}).click();
  assert.equal((await page.evaluate(()=>window.__reputationCalls))[1].sha,"a".repeat(64));
  // Keyless provider reports an error, NEVER a second clean/unknown verdict.
  const terms=page.getByRole("tabpanel",{name:"VirusTotal"}).locator('input[type="checkbox"]');
  await terms.check();
  await page.getByRole("button",{name:/Check with Sigcheck/}).click();
  await page.getByRole("alert").filter({hasText:"Windows error 31"}).waitFor();
  assert.deepEqual((await page.evaluate(()=>window.__reputationCalls)).map(entry=>entry.provider),
    ["native","browser","sigcheck"]);
  assert.deepEqual(errors,[],"No frontend exceptions permitted");
  console.log(JSON.stringify({passed:true,lookups:2,automaticLookups:0,
    explicitNative:true,keylessErrorsSurfaced:true},null,2));
}finally{
  await browser?.close();
  if(server){server.kill();await new Promise(done=>server.once("exit",done));}
}
