import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";
const origin="http://127.0.0.1:1486/";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1486","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try {
  let ready=false;
  for(let i=0;i<100;i++){
    try{if((await fetch(origin)).ok){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(ready,"EcoQoS browser fixture server unavailable");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--disable-extensions","--no-first-run"]});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.addInitScript(()=>{
    let cb=0;
    window.__ecoCalls={reads:[],sets:[],mode:"automatic"};
    const rows=[
      {pid:5181,name:"eco-test.exe",creationTicks:"134379700000000181"},
      {pid:5182,name:"other-test.exe",creationTicks:"134379700000000182"},
    ].map(row=>({...row,parentPid:null,startedAt:1760000000,
      executable:"C:\\Tests\\"+row.name,cpu:1,cpuReady:true,cpuTimeMs:2500,
      cycleCpu:null,memory:8192,workingSet:16384,virtualMemory:1048576,
      readBytesPerSec:0,writtenBytesPerSec:0,readBytesTotal:0,writtenBytesTotal:0}));
    const snapshot={sequence:25,capturedAt:Date.now(),durationMs:1,
      totalMemory:64e9,usedMemory:20e9,cpu:10,logicalCpus:2,processCount:rows.length,
      readBytesPerSec:0,writtenBytesPerSec:0,cpuSampleSource:"nt-kernel",rows};
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
    window.__TAURI_INTERNALS__={
      transformCallback:()=>++cb,unregisterCallback:()=>{},
      convertFileSrc:path=>path,
      invoke:async(command,args)=>{
        if(command==="get_process_snapshot_delta")
          return (args?.sequence??0)<25?{kind:"full",data:snapshot}:null;
        if(command==="get_process_diagnostics")return {pid:args.pid,creationTicks:
          rows.find(r=>r.pid===args.pid)?.creationTicks,handleCount:4,
          priorityClass:32,threads:[],modules:[],threadEnumerationAvailable:true,
          moduleEnumerationAvailable:true,threadsTruncated:false,modulesTruncated:false};
        if(command==="get_process_eco_qos"){
          window.__ecoCalls.reads.push(args);
          return {creationTicks:args.creationTicks,mode:window.__ecoCalls.mode,
            controlMask:window.__ecoCalls.mode==="automatic"?4:5,
            stateMask:window.__ecoCalls.mode==="eco"?5:4,
            source:"Windows GetProcessInformation/ProcessPowerThrottling"};
        }
        if(command==="set_process_eco_qos_exact"){
          window.__ecoCalls.sets.push({...args});
          if(args.pid!==5181||args.creationTicks!==rows[0].creationTicks)
            throw new Error("Wrong process identity rejected");
          if(args.expectedControlMask!==4||args.expectedStateMask!==4)
            throw new Error("Stale Windows policy rejected");
          window.__ecoCalls.mode=args.nextMode;
          return {creationTicks:args.creationTicks,mode:args.nextMode,
            controlMask:5,stateMask:5,
            source:"Windows GetProcessInformation/ProcessPowerThrottling"};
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
  await page.locator(".process-row").filter({hasText:"eco-test.exe"}).click();
  const read=page.getByRole("button",{name:"Inspect process EcoQoS"});
  await read.waitFor();
  const initial=await page.evaluate(()=>({...window.__ecoCalls}));
  assert.deepEqual(initial.reads,[]);
  assert.deepEqual(initial.sets,[]);
  await read.click();
  await page.getByText("Windows-managed",{exact:true}).first().waitFor();
  const reads=await page.evaluate(()=>window.__ecoCalls.reads);
  assert.deepEqual(reads,[{pid:5181,creationTicks:"134379700000000181"}]);
  await page.getByRole("button",{name:"Requested process EcoQoS policy"}).click();
  await page.getByRole("menu",{name:"Requested process EcoQoS policy"}).getByRole("menuitemradio",{name:"EcoQoS (energy efficient)"}).click();
  await page.getByRole("button",{name:"Review power-policy change"}).click();
  assert.equal(await page.getByRole("button",{name:"Apply to selected process"}).count(),1);
  assert.equal((await page.evaluate(()=>window.__ecoCalls.sets.length)),0,
    "Selecting EcoQoS must not execute the mutation before explicit approval");
  await page.getByRole("button",{name:"Cancel",exact:true}).last().click();
  assert.equal((await page.evaluate(()=>window.__ecoCalls.sets.length)),0,
    "Cancel must not alter a native process");
  await page.getByRole("button",{name:"Review power-policy change"}).click();
  await page.getByRole("button",{name:"Apply to selected process"}).click();
  await page.getByText("EcoQoS (energy efficient)",{exact:true}).first().waitFor();
  const applied=await page.evaluate(()=>window.__ecoCalls.sets);
  assert.deepEqual(applied,[{
    pid:5181,creationTicks:"134379700000000181",
    expectedControlMask:4,expectedStateMask:4,nextMode:"eco",
  }]);
  await page.locator(".process-row").filter({hasText:"other-test.exe"}).click();
  await page.getByRole("button",{name:"Inspect process EcoQoS"}).waitFor();
  assert.equal(await page.getByText("EcoQoS (energy efficient)",{exact:true}).count(),0,
    "EcoQoS state must not carry to a different process generation");
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,view:"Processes",
    explicitReads:reads.length,confirmedMutations:applied.length,
    cancelledMutation:false,creationIdentityVerified:true,
    stateResetOnSelection:true,errors:0},null,2));
} finally {await browser?.close();server.kill();}
