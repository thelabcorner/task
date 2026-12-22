import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";
const origin="http://127.0.0.1:1487/";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1487","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let up=false;
  for(let i=0;i<100;i++){
    try{if((await fetch(origin)).ok){up=true;break;}}catch{}
    await new Promise(r=>setTimeout(r,100));
  }
  assert(up,"affinity fixture could not boot");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--disable-extensions","--no-first-run"]});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.addInitScript(()=>{
    let cb=0;
    const rows=[
      {pid:5181,name:"affinity-test.exe",creationTicks:"134379700000000181"},
      {pid:5182,name:"multi-group-test.exe",creationTicks:"134379700000000182"},
    ].map(row=>({...row,parentPid:null,startedAt:1760000000,
      executable:"C:\\Tests\\"+row.name,cpu:1,cpuReady:true,cpuTimeMs:2500,
      cycleCpu:null,memory:8192,workingSet:16384,virtualMemory:1048576,
      readBytesPerSec:0,writtenBytesPerSec:0,readBytesTotal:0,writtenBytesTotal:0}));
    const snapshot={sequence:25,capturedAt:Date.now(),durationMs:1,
      totalMemory:64e9,usedMemory:20e9,cpu:10,logicalCpus:2,
      processCount:rows.length,readBytesPerSec:0,writtenBytesPerSec:0,
      cpuSampleSource:"nt-kernel",rows};
    window.__affinity={reads:[],mutations:[],mask:"0xF"};
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
    window.__TAURI_INTERNALS__={
      transformCallback:()=>++cb,unregisterCallback:()=>{},
      convertFileSrc:path=>path,
      invoke:async(command,args)=>{
        if(command==="get_process_snapshot_delta")
          return (args?.sequence??0)<25?{kind:"full",data:snapshot}:null;
        if(command==="get_process_diagnostics")return {pid:args.pid,
          creationTicks:rows.find(r=>r.pid===args.pid)?.creationTicks,
          handleCount:4,priorityClass:32,threads:[],modules:[],
          threadEnumerationAvailable:true,moduleEnumerationAvailable:true,
          threadsTruncated:false,modulesTruncated:false};
        if(command==="get_process_affinity"){
          window.__affinity.reads.push({...args});
          if(args.pid===5182)return {
            creationTicks:args.creationTicks,processorGroupCount:2,
            mutable:false,processMask:null,systemMask:null,
            note:"Multiple processor groups: full affinity requires CPU Sets or group-aware thread management. Editing is intentionally unavailable.",
          };
          return {creationTicks:args.creationTicks,processorGroupCount:1,
            mutable:true,processMask:window.__affinity.mask,systemMask:"0xF",note:null};
        }
        if(command==="set_process_affinity_exact"){
          window.__affinity.mutations.push({...args});
          if(args.pid!==5181||args.creationTicks!==rows[0].creationTicks ||
            args.expectedMask!=="0xF")throw new Error("Invalid compare-and-set");
          window.__affinity.mask=args.nextMask;
          return {creationTicks:args.creationTicks,processorGroupCount:1,
            mutable:true,processMask:args.nextMask,systemMask:"0xF",note:null};
        }
        if(command==="get_process_icons"||command==="get_graph_history_since")return [];
        if(command.startsWith("plugin:"))return 0;
        return null;
      }
    };
  });
  await page.goto(origin,{waitUntil:"domcontentloaded"});
  await page.getByRole("heading",{name:"Processes",exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelectorAll(".process-row").length===2);
  await page.locator(".process-row").filter({hasText:"affinity-test.exe"}).click();
  const inspect=page.getByRole("button",{name:"Inspect selected process CPU affinity"});
  await inspect.waitFor();
  assert.equal(await page.evaluate(()=>window.__affinity.reads.length),0,
    "No expensive affinity reads during idle or selection");
  await inspect.click();
  await page.getByRole("checkbox",{name:"CPU 3"}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.__affinity.reads),
    [{pid:5181,creationTicks:"134379700000000181"}]);
  await page.getByRole("checkbox",{name:"CPU 3"}).uncheck();
  await page.getByText("0x7",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Review affinity change"}).click();
  assert.equal(await page.evaluate(()=>window.__affinity.mutations.length),0);
  await page.getByRole("button",{name:"Cancel",exact:true}).last().click();
  assert.equal(await page.evaluate(()=>window.__affinity.mutations.length),0);
  await page.getByRole("button",{name:"Review affinity change"}).click();
  await page.getByRole("button",{name:"Apply to selected process"}).click();
  await page.waitForFunction(()=>window.__affinity.mutations.length===1);
  assert.deepEqual(await page.evaluate(()=>window.__affinity.mutations),[{
    pid:5181,creationTicks:"134379700000000181",
    expectedMask:"0xF",nextMask:"0x7",
  }]);
  await page.locator(".process-row").filter({hasText:"multi-group-test.exe"}).click();
  await page.getByRole("button",{name:"Inspect selected process CPU affinity"}).click();
  await page.getByText(/Multiple processor groups: full affinity requires CPU Sets/).waitFor();
  assert.equal(await page.getByRole("button",{name:"Review affinity change"}).count(),0,
    "Multi-group host must not expose legacy single-group process mutations");
  assert.equal(await page.getByRole("button",{name:"Details",exact:true}).count(),0);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,explicitReads:2,confirmedMutations:1,
    cancelWasSafe:true,multiGroupFailClosed:true,exactIdentity:true,
    workspace:"Processes",errors:0},null,2));
}finally{await browser?.close();server.kill();}
