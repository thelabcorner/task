import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";

const url="http://127.0.0.1:1458/";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1458","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let ready=false;
  for(let i=0;i<120;i++){
    try{if((await fetch(url)).ok){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(ready,"CPU stress Vite server failed to start");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--no-first-run","--disable-extensions"]});
  const cases=[];
  for(const cores of [24,64,128,256]){
    const page=await browser.newPage({viewport:{width:cores===256?900:1280,height:768}});
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.goto(url+"?processes=20000&cores="+cores+"&perf-bench=1",
      {waitUntil:"domcontentloaded"});
    await page.getByRole("button",{name:"Performance",exact:true}).click();
    await page.locator(".cpu-topology").waitFor({timeout:30000});
    assert.equal(await page.locator(".cpu-core-grid button").count(),Math.min(32,cores));
    if(cores>32){
      await page.getByRole("button",{name:"Show all "+cores}).click();
      assert.equal(await page.locator(".cpu-core-grid button").count(),cores);
      await page.getByRole("button",{name:"Show first 32"}).click();
    }
    const plot=page.locator(".performance-canvas");
    const measured=await page.evaluate(()=>{
      const host=document.querySelector(".performance-content");
      const grid=document.querySelector(".cpu-core-grid");
      return {
        detailScrollWidth:host?.scrollWidth,
        detailClientWidth:host?.clientWidth,
        gridWidth:grid?.scrollWidth,
        gridClientWidth:grid?.clientWidth,
      };
    });
    assert(measured.detailScrollWidth<=measured.detailClientWidth+2,
      "CPU diagnostics introduced horizontal detail overflow for "+cores+" logical CPUs");
    assert(measured.gridWidth<=measured.gridClientWidth+2,
      "CPU core grid overflows at "+cores+" logical CPUs");
    await page.getByRole("button",{name:"Logical processors",exact:true}).click();
    await page.locator(".performance-graph[data-mode='logical']").waitFor();
    assert.equal(await plot.getAttribute("data-tiles"),String(cores));
    assert.equal(await page.locator(".performance-canvas").count(),1);
    await page.waitForTimeout(550);
    const draws=await page.evaluate(()=>window.__taskPerformanceDrawMs??[]);
    assert(draws.length>0,"Performance graph did not record draw timings");
    const ordered=draws.filter(Number.isFinite).sort((a,b)=>a-b);
    const p95=ordered[Math.min(ordered.length-1,Math.floor(ordered.length*.95))];
    assert(p95<200,"CPU Canvas rendering exceeds 200ms in test harness");
    const bounds=await plot.boundingBox();
    assert(bounds,"CPU Canvas has no layout");
    await plot.click({position:{x:25,y:25}});
    await page.locator(".performance-graph[data-cpu-focus='0']").waitFor();
    await page.getByRole("button",{name:"Processes",exact:true}).click();
    await page.locator(".performance-canvas").waitFor({state:"detached"});
    await page.getByRole("button",{name:"Performance",exact:true}).click();
    await page.locator(".performance-graph[data-cpu-focus='0']").waitFor();
    assert.equal(errors.length,0,errors.join(" | "));
    cases.push({cores,processes:20000,p95DrawMs:Math.round(p95*100)/100,
      samples:draws.length,canvasCount:1,noHorizontalOverflow:true,
      focusRestored:true,pageErrors:errors.length});
    await page.close();
  }
  console.log(JSON.stringify({result:"PASS",cases}));
}finally{
  await browser?.close();
  server.kill();
}
