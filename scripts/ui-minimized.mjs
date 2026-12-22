import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Safe headless browser-only simulation: no interaction with the native Task
// window, VirusTotal provider, real processes, or user's foreground desktop.
const url="http://127.0.0.1:1438/?processes=20000";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1438","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let ready=false;
  for(let i=0;i<100;i++){
    try{if((await fetch(url)).ok){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(ready,"Preview server didn't start");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({
    executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--no-first-run","--disable-extensions"],
  });
  const page=await browser.newPage({viewport:{width:1450,height:900}});
  const errors=[];
  page.on("pageerror",err=>errors.push(String(err)));
  await page.goto(url,{waitUntil:"domcontentloaded"});
  const cell=page.locator(".process-row").first();
  await cell.waitFor({timeout:30000});
  await page.waitForTimeout(1200);
  await page.evaluate(()=>{
    Object.defineProperty(document,"hidden",{configurable:true,get:()=>true});
    document.dispatchEvent(new Event("visibilitychange"));
  });
  // Any already-running poll is ignored by the hidden-state guard.
  await page.waitForTimeout(100);
  const pausedText=await cell.innerText();
  await page.waitForTimeout(2300);
  assert.equal(await cell.innerText(),pausedText,
    "Process preview changed while the document was suspended");
  const began=Date.now();
  await page.evaluate(()=>{
    Object.defineProperty(document,"hidden",{configurable:true,get:()=>false});
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForFunction(before=>{
    const cell=document.querySelector(".process-row");
    return !!cell&&cell.innerText!==before;
  },pausedText,{timeout:1500,polling:20});
  const restoreMs=Date.now()-began;
  // Browser-only resize/maximize stress. This does not manipulate the native
  // HWND but catches virtual-list remounts and costly grid layout regressions.
  const resizeSamples=[];
  for(let i=0;i<6;i++){
    const t=Date.now();
    const size=i%2?{width:1920,height:1080}:{width:1050,height:620};
    await page.setViewportSize(size);
    const metrics=await page.evaluate(()=>new Promise(resolve=>{
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        resolve({rows:document.querySelectorAll(".process-row").length,
          width:document.documentElement.clientWidth});
      }));
    }));
    assert(metrics.rows>0&&metrics.rows<150,
      "Viewport resizing must preserve virtualized rows, not mount the 20k-process roster");
    assert(metrics.width>900,"Viewport layout collapsed during maximize/restore simulation");
    resizeSamples.push(Date.now()-t);
  }
  assert.equal(errors.length,0,"Browser errors: "+errors.join("; "));
  console.log(JSON.stringify({result:"PASS",processes:20000,
    suspendedStableMs:2300,restoreUiMs:restoreMs,
    viewportResizeMs:resizeSamples,
    maxViewportResizeMs:Math.max(...resizeSamples),errors:errors.length}));
}finally{
  await browser?.close();
  server.kill();
}
