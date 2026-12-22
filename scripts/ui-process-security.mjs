import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";
const origin="http://127.0.0.1:1485/";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1485","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let available=false;
  for(let i=0;i<100;i++){
    try{if((await fetch(origin)).ok){available=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(available,"process security preview Vite failed to boot");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--disable-extensions","--no-first-run"]});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.addInitScript(()=>{
    let callback=0;
    window.__taskSecurity={tokenCalls:[],diagnosticCalls:0,diagnosticArgs:[]};
    const rows=[
      {pid:3151,name:"alpha-test.exe",creationTicks:"134379700000000151"},
      {pid:3152,name:"beta-test.exe",creationTicks:"134379700000000152"},
      {pid:3153,name:"denied-test.exe",creationTicks:"134379700000000153"},
    ].map(row=>({...row,parentPid:null,startedAt:1760000000,
      executable:"C:\\Tests\\"+row.name,cpu:4,cpuReady:true,cpuTimeMs:2500,
      cycleCpu:null,memory:8192,workingSet:16384,virtualMemory:1048576,
      readBytesPerSec:0,writtenBytesPerSec:0,readBytesTotal:0,writtenBytesTotal:0}));
    const snapshot={sequence:25,capturedAt:Date.now(),durationMs:1,
      totalMemory:64e9,usedMemory:20e9,cpu:10,logicalCpus:2,
      processCount:rows.length,readBytesPerSec:0,writtenBytesPerSec:0,
      cpuSampleSource:"nt-kernel",rows};
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
    window.__TAURI_INTERNALS__={
      transformCallback:()=>++callback,unregisterCallback:()=>{},
      convertFileSrc:path=>path,
      invoke:async(command,args)=>{
        if(command==="get_process_snapshot_delta")
          return (args?.sequence??0)<25?{kind:"full",data:snapshot}:null;
        if(command==="get_process_diagnostics"){
          window.__taskSecurity.diagnosticCalls++;
          window.__taskSecurity.diagnosticArgs.push({...args});
          return {pid:args.pid,creationTicks:rows.find(r=>r.pid===args.pid)?.creationTicks,
            handleCount:4,priorityClass:32,threads:[],modules:[],
            threadEnumerationAvailable:true,moduleEnumerationAvailable:true,
            threadsTruncated:false,modulesTruncated:false};
        }
        if(command==="get_process_security"){
          window.__taskSecurity.tokenCalls.push({...args});
          if(args.pid===3153)throw new Error("Windows denied process token access");
          if(args.pid===3152)await new Promise(r=>setTimeout(r,500));
          const found=rows.find(row=>row.pid===args.pid);
          return {pid:args.pid,creationTicks:found.creationTicks,
            userSid:"S-1-5-21-"+args.pid,accountName:"TASKFIXTURE\\Account"+args.pid,
            accountLookupNote:null,elevationType:"limited",elevated:false,
            source:"Windows process access token (TokenUser)"};
        }
        if(command==="get_process_icons")return [];
        if(command==="get_graph_history_since")return [];
        if(command.startsWith("plugin:"))return 0;
        return null;
      }
    };
  });
  await page.goto(origin,{waitUntil:"domcontentloaded"});
  await page.getByRole("heading",{name:"Processes",exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelectorAll(".process-row").length===3);
  assert.equal(await page.getByRole("button",{name:"Details",exact:true}).count(),0);
  const initial=await page.evaluate(()=>structuredClone(window.__taskSecurity));
  assert.equal(initial.tokenCalls.length,0,"Token lookup ran on startup rather than user request");
  await page.locator(".process-row").filter({hasText:"alpha-test.exe"}).click();
  const inspect=page.getByRole("button",{name:"Inspect process owner and elevation"});
  await inspect.waitFor();
  await page.waitForFunction(()=>window.__taskSecurity.diagnosticArgs.some(arg=>arg.pid===3151));
  assert(await page.evaluate(()=>window.__taskSecurity.diagnosticArgs.some(arg=>
    arg.pid===3151&&arg.creationTicks==="134379700000000151")),
    "Existing native process diagnostics must also receive exact creation identity");
  assert.equal((await page.evaluate(()=>window.__taskSecurity.tokenCalls.length)),0,
    "A selected process must not trigger an automatic token lookup");
  await inspect.click();
  await page.getByText("TASKFIXTURE\\Account3151").waitFor();
  assert(await page.getByText("S-1-5-21-3151").isVisible());
  assert.equal(await page.getByText("Windows security token",{exact:true}).count(),1);
  const calls=await page.evaluate(()=>structuredClone(window.__taskSecurity.tokenCalls));
  assert.deepEqual(calls,[{pid:3151,creationTicks:"134379700000000151"}]);
  // A delayed lookup for B must not overwrite the currently selected A.
  await page.locator(".process-row").filter({hasText:"beta-test.exe"}).click();
  await inspect.click();
  await page.locator(".process-row").filter({hasText:"alpha-test.exe"}).click();
  await page.waitForTimeout(650);
  assert.equal(await page.getByText("TASKFIXTURE\\Account3152").count(),0,
    "Stale token response leaked into a different process selection");
  await page.locator(".process-row").filter({hasText:"denied-test.exe"}).click();
  await inspect.click();
  await page.getByText("Windows denied process token access").waitFor();
  assert.equal(await page.getByText("TASKFIXTURE\\Account3153").count(),0,
    "Denied query must not fabricate a Windows user");
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,view:"Processes",tokenQueries:
    (await page.evaluate(()=>window.__taskSecurity.tokenCalls)).length,
    noBackgroundQueries:true,exactCreationIdentity:true,
    staleResponseDiscarded:true,accessDeniedSafe:true,browserErrors:0},null,2));
}finally{
  await browser?.close();
  server.kill();
}
