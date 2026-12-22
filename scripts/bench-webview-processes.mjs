import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

/**
 * Real Chromium main-thread measurements on Task's built-in synthetic process
 * snapshots; these are *not* a native WebView2/IPC timing claim.
 * node scripts/bench-webview-processes.mjs [comma-separated-process-counts]
 */
const counts = (process.argv[2] ?? "1000,5000,20000").split(",").map(Number);
assert(counts.length && counts.every(n => Number.isInteger(n) && n >= 100 && n <= 50000));
const port=1437, url="http://127.0.0.1:"+port;
const server=spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  ...(process.env.TASK_BENCH_PRODUCTION==="1"?["preview"]:[]),
  "--host","127.0.0.1","--port",String(port),"--strictPort"
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let ready=false;
  for(let i=0;i<100;i++){try{if((await fetch(url)).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}
  assert(ready,"Task Vite server could not start");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:process.env.TASK_BROWSER_PATH||(existsSync(chrome)?chrome:edge),
    headless:true,args:["--disable-extensions","--no-first-run","--enable-precise-memory-info"]});
  const measurements=[];
  for(const n of counts){
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    const cdpsession=await page.context().newCDPSession(page);
    await cdpsession.send("Performance.enable");
    await page.addInitScript(()=>{
      localStorage.setItem("task.tree","false");
      localStorage.setItem("task.inspector","false");
      localStorage.setItem("task.interval","1000");
      window.__taskBrowserProfile={longTasks:[],frameGaps:[],visibility:document.visibilityState};
      const results=window.__taskBrowserProfile;
      new PerformanceObserver(list=>{
        for(const item of list.getEntries()) results.longTasks.push({start:item.startTime,duration:item.duration});
      }).observe({entryTypes:["longtask"]});
      let last=performance.now();
      function tick(now){
        if(now-last<1000)results.frameGaps.push(now-last);
        last=now;
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    });
    const begin=performance.now();
    await page.goto(url+"?processes="+n,{waitUntil:"domcontentloaded"});
    await page.waitForFunction(expected=>
      document.querySelector(".data-panel-foot")?.textContent?.includes(
        new Intl.NumberFormat("en-US").format(expected)+" of "+new Intl.NumberFormat("en-US").format(expected)),
      n,{timeout:30000});
    const bootMs=performance.now()-begin;
    const baseline=(await cdpsession.send("Performance.getMetrics")).metrics;
    await page.waitForTimeout(5500);
    const metrics=(await cdpsession.send("Performance.getMetrics")).metrics;
    const report=await page.evaluate(()=>{
      const p=window.__taskBrowserProfile;
      const gaps=p.frameGaps.filter(v=>Number.isFinite(v)&&v>0).sort((a,b)=>a-b);
      const long=p.longTasks.filter(t=>t.start>performance.now()-5500).map(t=>t.duration).sort((a,b)=>a-b);
      const percentile=(values,f)=>values[Math.min(values.length-1,Math.floor((values.length-1)*f))]??0;
      return {frames:gaps.length,frameGapP50Ms:percentile(gaps,.5),
        frameGapP95Ms:percentile(gaps,.95),frameGapMaxMs:gaps.at(-1)??0,
        longTasks:long.length,longTaskP95Ms:percentile(long,.95),longTaskMaxMs:long.at(-1)??0,
        mountedRows:document.querySelectorAll(".process-row").length,
        rowCount:document.querySelector(".data-panel-foot")?.textContent??"",
        heapUsedMB:(performance.memory?.usedJSHeapSize??0)/1024**2};
    });
    const metric=name=>(metrics.find(entry=>entry.name===name)?.value??0)-
      (baseline.find(entry=>entry.name===name)?.value??0);
    measurements.push({count:n,bootMs:Number(bootMs.toFixed(1)),...report,
      jsHeapUsedMB:Number(report.heapUsedMB.toFixed(1)),
      intervalScriptDurationS:Number(metric("ScriptDuration").toFixed(4)),
      intervalTaskDurationS:Number(metric("TaskDuration").toFixed(4)),errors});
    await page.close();
  }
  console.log(JSON.stringify({passed:measurements.every(x=>x.errors.length===0),measurements},null,2));
}finally{
  await browser?.close();
  server.kill();
}
