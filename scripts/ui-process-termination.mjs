import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";

// Hosted browser fixture only. Every mutation is an intercepted mock invocation;
// no real Windows process is ever terminated by this acceptance test.
const origin="http://127.0.0.1:1491";
const server=spawn(process.execPath,[fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),"--host","127.0.0.1","--port","1491","--strictPort"],{stdio:"ignore",windowsHide:true});
let browser;
try{
 let ready=false;
 for(let i=0;i<100;i++){try{if((await fetch(origin)).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}
 assert(ready,"Termination fixture server unavailable");
 const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
 const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
 browser=await chromium.launch({executablePath:process.env.TASK_BROWSER_PATH||(existsSync(chrome)?chrome:edge),headless:true,args:["--no-first-run","--disable-extensions"]});
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 const failures=[];page.on("pageerror",e=>failures.push(e.message));
 await page.addInitScript(()=>{
  localStorage.setItem("task.tree","false");
  const rows=[
   {pid:6181,name:"quick-end-fixture.exe",creationTicks:"134379700000000281"},
   {pid:6182,name:"legacy-fixture.exe",creationTicks:null},
   {pid:6183,name:"second-fixture.exe",creationTicks:"134379700000000283"},
  ].map(row=>({...row,parentPid:null,startedAt:1760000000,executable:"C:\\Tests\\"+row.name,cpu:1,cpuReady:true,memory:8192,virtualMemory:1048576,readBytesPerSec:0,writtenBytesPerSec:0}));
  const state={identity:[],ends:[],verifyError:false,holdEnd:false,releaseEnd:null};
  window.__terminationTest=state;
  const snapshot={sequence:40,capturedAt:Date.now(),durationMs:1,totalMemory:64e9,usedMemory:20e9,cpu:10,logicalCpus:24,processCount:rows.length,readBytesPerSec:0,writtenBytesPerSec:0,cpuSampleSource:"nt-kernel",rows};
  let callback=0;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
  window.__TAURI_INTERNALS__={transformCallback:()=>++callback,unregisterCallback:()=>{},convertFileSrc:path=>path,invoke:async(command,args)=>{
   if(command==="get_process_snapshot_delta")return (args?.sequence??0)<40?{kind:"full",data:snapshot}:null;
   if(command==="get_snapshot_since")return (args?.sequence??0)<40?snapshot:null;
   if(command==="get_process_identity"){state.identity.push({...args});if(state.verifyError)throw Error("Identity access denied (fixture)");return rows.find(r=>r.pid===args.pid)?.creationTicks??"134379700000000282";}
   if(command==="terminate_process_exact"){
    state.ends.push({...args});
    if(!rows.some(r=>r.pid===args.pid&&r.creationTicks===args.creationTicks))throw Error("Wrong target");
    if(state.holdEnd)await new Promise(resolve=>{state.releaseEnd=resolve;});
    return null;
   }
   if(command==="get_process_icons"||command==="get_graph_history_since")return [];
   if(command.startsWith("plugin:"))return 0;
   return null;
  }};
 });
 await page.goto(origin,{waitUntil:"domcontentloaded"});
 await page.bringToFront();
 const grid=page.getByRole("grid",{name:"Running processes"});
 const row=page.locator(".process-row").filter({hasText:"quick-end-fixture.exe"});
 const legacy=page.locator(".process-row").filter({hasText:"legacy-fixture.exe"});
 const second=page.locator(".process-row").filter({hasText:"second-fixture.exe"});
 await row.waitFor();await row.click();await grid.focus();
 await page.keyboard.press("Delete");
 const modal=page.getByRole("alertdialog",{name:"End process?"});
 await modal.waitFor();await modal.getByText("Process identity verified").waitFor();
 assert(await modal.getByRole("button",{name:"Cancel",exact:true}).evaluate(el=>el===document.activeElement));
 await page.keyboard.press("Control+7");await page.keyboard.press("Shift+Delete");
 await modal.waitFor();assert.equal(await page.evaluate(()=>window.__terminationTest.ends.length),0);
 await modal.getByRole("button",{name:"End process",exact:true}).focus();await page.keyboard.press("Tab");
 assert(await modal.evaluate(el=>el.contains(document.activeElement)));
 await page.keyboard.press("Escape");await modal.waitFor({state:"hidden"});
 await page.waitForFunction(()=>document.activeElement?.classList.contains("table-minwidth"));
 // Verification failure stays inspectable and can be retried.
 await page.evaluate(()=>{window.__terminationTest.verifyError=true;});
 await page.keyboard.press("Delete");await modal.getByText("Identity verification failed").waitFor();
 assert(await modal.getByRole("button",{name:"End process",exact:true}).isDisabled());
 await page.evaluate(()=>{window.__terminationTest.verifyError=false;});
 await modal.getByRole("button",{name:"Retry"}).click();
 await modal.getByText("Process identity verified").waitFor();
 await page.keyboard.press("Escape");await modal.waitFor({state:"hidden"});
 // Immediate path: exact identity, no preflight IPC and no repeat.
 await grid.focus();
 const identities=await page.evaluate(()=>window.__terminationTest.identity.length);
 await page.evaluate(()=>{window.__terminationTest.holdEnd=true;});
 await page.keyboard.press("Shift+Delete");
 await page.waitForFunction(()=>window.__terminationTest.ends.length===1&&!!window.__terminationTest.releaseEnd);
 await page.keyboard.press("Shift+Delete");
 assert.equal(await page.evaluate(()=>window.__terminationTest.ends.length),1);
 assert.equal(await page.evaluate(()=>window.__terminationTest.identity.length),identities);
 assert.deepEqual(await page.evaluate(()=>window.__terminationTest.ends[0]),{pid:6181,creationTicks:"134379700000000281"});
 assert.equal(await modal.count(),0);
 await page.evaluate(()=>{window.__terminationTest.holdEnd=false;window.__terminationTest.releaseEnd();});
 await page.getByRole("status").filter({hasText:"Termination requested · quick-end-fixture.exe"}).waitFor();
 // Legacy identity and multi-selection must never enter the quick path.
 await legacy.click();await grid.focus();await page.keyboard.press("Shift+Delete");
 assert.equal(await page.evaluate(()=>window.__terminationTest.ends.length),1);
 await row.click();await second.click({modifiers:["Control"]});await grid.focus();
 await page.keyboard.press("Shift+Delete");
 assert.equal(await page.evaluate(()=>window.__terminationTest.ends.length),1);
 await page.keyboard.press("Delete");
 const bulk=page.getByRole("alertdialog",{name:"End 2 processes?"});
 await bulk.waitFor();assert.equal(await bulk.getByRole("listitem").count(),2);
 await bulk.getByRole("button",{name:"Cancel",exact:true}).click();
 await bulk.waitFor({state:"hidden"});
 assert.deepEqual(failures,[]);
 console.log("PASS fixture termination confirmation, focus, retry, exact quick end, duplicate suppression and bulk guard");
}finally{await browser?.close();server.kill();}
