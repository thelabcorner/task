import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const port=1439, url="http://127.0.0.1:"+port;
const server=spawn(process.execPath,[fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  ...(process.env.TASK_BENCH_PRODUCTION==="1"?["preview"]:[]),
  "--host","127.0.0.1","--port",String(port),"--strictPort"],{stdio:"ignore",windowsHide:true});
let browser;
try {
  let ready=false;
  for(let i=0;i<100;i++){try{if((await fetch(url)).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}
  assert(ready,"Task Vite server unavailable");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--disable-extensions","--no-first-run"]});
  const reports=[];
  for(const count of [1000,20000]){
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    await page.addInitScript(()=>{
      localStorage.setItem("task.tree","false");
      localStorage.setItem("task.inspector","false");
    });
    const cdp=await page.context().newCDPSession(page);
    await page.goto(url+"?processes="+count,{waitUntil:"domcontentloaded"});
    await page.waitForFunction(n=>document.querySelector(".data-panel-foot")?.textContent?.includes(
      new Intl.NumberFormat("en-US").format(n)+" of "+new Intl.NumberFormat("en-US").format(n)),
      count,{timeout:25000});
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval",{interval:500});
    await cdp.send("Profiler.start");
    await page.waitForTimeout(7500);
    const profile=(await cdp.send("Profiler.stop")).profile;
    const nodes=new Map(profile.nodes.map(n=>[n.id,n]));
    const self=new Map();
    for(let i=0;i<profile.samples.length;i++){
      const sample=profile.samples[i];
      const time=profile.timeDeltas?.[i]??500;
      const frame=nodes.get(sample)?.callFrame;
      if(!frame)continue;
      const key=frame.functionName+" @ "+frame.url.split("/src/").at(-1).split("?")[0];
      self.set(key,(self.get(key)??0)+time);
    }
    reports.push({count,samples:profile.samples.length,
      top:self.entries().toArray().sort((a,b)=>b[1]-a[1]).slice(0,16)
        .map(([name,us])=>({name,cpuSelfMs:Math.round(us/1000)}))});
    await page.close();
  }
  console.log(JSON.stringify({reports},null,2));
}finally{await browser?.close();server.kill();}
