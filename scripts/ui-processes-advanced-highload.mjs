import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";
// Stress the actual ONE Processes table with 20k rows and *all* advanced
// fields. This is not a separate Details workspace or second sampler.
const origin="http://127.0.0.1:1484/";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1484","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let ready=false;
  for(let n=0;n<100;n++){
    try{if((await fetch(origin)).ok){ready=true;break}}catch{}
    await new Promise(r=>setTimeout(r,100));
  }
  assert(ready,"isolated Processes stress preview unavailable");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--disable-extensions","--no-first-run"]});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.addInitScript(()=>{
    localStorage.setItem("task.workspace.v1",JSON.stringify({
      version:1,preferences:{view:"processes",treeMode:false,inspectorOpen:false},
    }));
  });
  const begin=performance.now();
  await page.goto(origin+"?processes=20000",{waitUntil:"domcontentloaded"});
  await page.getByRole("heading",{name:"Processes",exact:true}).waitFor({timeout:25000});
  await page.waitForFunction(()=>document.querySelector(".data-panel-foot")?.textContent
    ?.includes("20,000 of 20,000"),null,{timeout:25000});
  const defaultVisible=await page.locator(".process-row").count();
  await page.getByRole("button",{name:/^Columns/}).click();
  await page.getByRole("menu",{name:"Process columns"})
    .getByRole("menuitem",{name:/Show advanced process columns/}).click();
  const headers=page.locator(".process-table-head [data-column-key]");
  await page.waitForFunction(()=>document.querySelectorAll(
    ".process-table-head [data-column-key]").length===19,null,{timeout:10000});
  const keys=await headers.evaluateAll(nodes=>nodes.map(node=>node.dataset.columnKey));
  const advancedVisible=await page.locator(".process-row").count();
  assert(keys.includes("cpuTimeMs")&&keys.includes("sessionId")&&keys.includes("handleCount"));
  assert(advancedVisible>0&&advancedVisible<80,"Advanced layout violates virtual row budget");
  assert.equal(await page.getByRole("button",{name:"Details",exact:true}).count(),0);
  // Reposition the same virtualized grid; no second window or process list.
  await page.locator(".process-table-scroll").evaluate(node=>{
    node.scrollTop=node.scrollHeight*.65;
  });
  await page.waitForFunction(()=>document.querySelector(".process-table-scroll")?.scrollTop>10000);
  const scrolled=await page.locator(".process-row").count();
  assert(scrolled>0&&scrolled<80);
  const cpuTimeHeader=page.locator('[data-column-key="cpuTimeMs"] .column-button');
  await cpuTimeHeader.click();
  assert(await cpuTimeHeader.getAttribute("aria-sort")==="descending"||
         await cpuTimeHeader.getAttribute("aria-sort")==="ascending"||
         (await cpuTimeHeader.getAttribute("class")??"").includes("sort"));
  const readyMs=performance.now()-begin;
  assert.deepEqual(errors,[],"React errors under 20k advanced columns");
  console.log(JSON.stringify({
    passed:true,records:20000,advancedColumns:keys.length,defaultVisible,
    advancedVisible,scrolled,readyMs:Math.round(readyMs),
    workspace:"Processes",errors:errors.length,
  },null,2));
}finally{await browser?.close();server.kill();}
