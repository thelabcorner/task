import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const port=await new Promise((resolve,reject)=>{
  const probe=createServer();
  probe.once("error",reject);
  probe.listen(0,"127.0.0.1",()=>{
    const port=probe.address().port;
    probe.close(error=>error?reject(error):resolve(port));
  });
});
const url="http://127.0.0.1:"+port+"/?perf-bench=1";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port",String(port),"--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let ready=false;
  for(let i=0;i<150;i++){
    try{if((await fetch(url)).ok){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(ready,"Hardware test server not ready");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:edge,headless:true,args:["--no-first-run","--disable-extensions"]});
  const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1});
  const errors=[];
  page.on("pageerror",error=>errors.push(String(error)));
  await page.addInitScript(()=>{
    const stroke=CanvasRenderingContext2D.prototype.stroke,ids=new WeakMap();let next=0;
    window.__hardwarePaths=[];
    CanvasRenderingContext2D.prototype.stroke=function(path){
      if(path instanceof Path2D&&this.canvas.closest(".hardware-chart-plot")){
        if(!ids.has(path))ids.set(path,++next);
        window.__hardwarePaths.push({id:ids.get(path),x:this.getTransform().e,time:performance.now()});
      }
      return stroke.apply(this,arguments);
    };
  });
  await page.goto(url,{waitUntil:"domcontentloaded"});
  await page.getByRole("button",{name:"Hardware",exact:true}).click();
  await page.locator(".hardware-workspace").waitFor();
  await page.evaluate(async()=>{
    const store=await import("/src/lib/hardware-telemetry-store.ts");
    const tools=await import("/src/lib/hardware-history.ts");
    const {telemetryTimeline}=await import("/src/lib/telemetry-timeline.ts");
    telemetryTimeline.setSpan(300000);
    const now=Date.now()-3000;
    const sensor={id:"/amdcpu/0/temperature/0",parent:"/amdcpu/0",kind:"Temperature",name:"Fixture temperature",unit:"°C",value:52};
    let history={};
    for(let i=0;i<45;i++)history=tools.appendHardwareHistory(history,[{...sensor,value:50+i%5}],now-(44-i)*3000,128,"ohm:");
    const publish=(at,value,seq)=>{
      const previous=store.getHardwareTelemetry();
      const next={...sensor,value};
      history=tools.appendHardwareHistory(history,[next],at,128,"ohm:");
      store.publishHardwareTelemetry({...previous,history,snapshot:{sequence:seq,capturedAt:at,source:"OpenHardwareMonitor WMI",status:"ready",message:null,sensors:[next]},error:null});
    };
    const previous=store.getHardwareTelemetry();
    store.publishHardwareTelemetry({...previous,history,snapshot:{sequence:45,capturedAt:now,source:"OpenHardwareMonitor WMI",status:"ready",message:null,sensors:[sensor]},error:null});
    window.__hardwareAdvance=()=>publish(now+3000,51,46);
    window.__hardwareGap=()=>publish(now+18000,52,47);
  });
  await page.locator(".hardware-chart canvas").waitFor();
  await page.waitForFunction(()=>window.__hardwarePaths.length>0);
  await page.waitForTimeout(150);
  const baseline=await page.evaluate(()=>window.__hardwarePaths.at(-1));
  await page.evaluate(()=>{window.__hardwarePaths.length=0;window.__hardwareAdvance();});
  await page.waitForFunction(oldId=>window.__hardwarePaths.some(p=>p.id!==oldId),baseline.id);
  await page.waitForTimeout(160);
  const samples=await page.evaluate(()=>window.__hardwarePaths);
  const final=samples.at(-1);
  assert(Math.abs(final.x-baseline.x)<0.01,"Live camera failed to settle at the plot origin");
  const motion=samples.filter(p=>p.id===final.id);
  assert(motion.every((p,i)=>!i||p.x<=motion[i-1].x+0.01),"Live camera reversed direction");
  assert(motion.some(p=>p.x>final.x+.1),"No intermediate horizontal translation was observed");
  assert(motion.length>=2,"Animation failed to reuse a retained trace path");
  const beforeGrid=final.id;
  await page.evaluate(()=>{window.__hardwarePaths.length=0;});
  await page.getByRole("button",{name:/^(Hide|Show) graph grid$/}).click();
  await page.waitForFunction(()=>window.__hardwarePaths.length>0);
  assert.equal(await page.evaluate(()=>window.__hardwarePaths.at(-1).id),beforeGrid,"Grid repaint unnecessarily rebuilt trace");
  await page.evaluate(()=>{window.__hardwarePaths.length=0;window.__hardwareGap();});
  await page.waitForFunction(()=>window.__hardwarePaths.length>0);
  await page.waitForTimeout(140);
  assert((await page.evaluate(()=>window.__hardwarePaths)).every(p=>Math.abs(p.x-10)<0.01),"Long gap must not animate");
  const preview=await page.locator(".hardware-device .performance-sparkline").count();
  assert(preview>0);
  const timings=await page.evaluate(()=>window.__taskHardwareDrawMs);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({result:"PASS",retainedPathFrames:motion.length,initialOffsetPx:motion[0].x-final.x,drawMs:timings,previewCanvases:preview,errors:0}));
}finally{
  await browser?.close();
  server.kill();
}
