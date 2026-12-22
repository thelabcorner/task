import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

// Let Windows choose an available loopback port; hardcoded 1428 can be
// excluded by Hyper-V/WinNAT even when no process is listening.
const port = await new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once("error", reject);
  probe.listen(0, "127.0.0.1", () => {
    const assigned = probe.address().port;
    probe.close(error => error ? reject(error) : resolve(assigned));
  });
});
const url = "http://127.0.0.1:" + port;
const vite = spawn(process.execPath,
  ["node_modules/vite/bin/vite.js","--host","127.0.0.1","--port",String(port),"--strictPort"],
  {cwd:resolve("."),stdio:"ignore",windowsHide:true});
let browser;
try {
  let ready = false;
  for (let i=0;i<100;i++) {
    try {if ((await fetch(url)).ok) {ready=true;break;}} catch { /* starting */ }
    await new Promise(done=>setTimeout(done,100));
  }
  assert(ready,"Vite preview not available");
  const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser = await chromium.launch({executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--disable-extensions","--no-first-run"]});
  const reports=[];
  for(const viewport of [{width:1440,height:900},{width:1050,height:760},{width:680,height:760}]) {
    const page=await browser.newPage({viewport,deviceScaleFactor:1});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    // Assert native Canvas paths as well as CSS corner styles. A border-radius
    // on the outer pane cannot round CPU rectangles painted within Canvas.
    await page.addInitScript(()=>{
      const draw = CanvasRenderingContext2D.prototype.roundRect;
      CanvasRenderingContext2D.prototype.roundRect=function(...args){
        window.__taskRoundedCpuTiles=(window.__taskRoundedCpuTiles??0)+1;
        return draw.apply(this,args);
      };
    });
    await page.goto(url+"?perf-bench=1",{waitUntil:"domcontentloaded"});
    await page.getByRole("button",{name:"Performance",exact:true}).first().click();
    const canvas=page.locator("canvas.performance-canvas");
    await canvas.waitFor();
    await page.waitForFunction(()=>document.querySelectorAll(".performance-sparkline").length===2,
      null,{timeout:10000});
    await page.waitForFunction(()=>document.querySelector(".performance-graph-axis-foot")?.textContent?.includes("samples"),
      null,{timeout:10000});
    await page.getByRole("button",{name:"Logical processors",exact:true}).click();
    assert.equal(await page.locator(".performance-graph").getAttribute("data-mode"),"logical");
    assert.equal(await canvas.count(),1,"One Canvas for all logical CPUs");
    await page.waitForFunction(()=>window.__taskRoundedCpuTiles>0,
      null,{timeout:5000});
    for(const theme of ["dark","light"]) {
      await page.evaluate(value=>document.documentElement.setAttribute("data-theme",value),theme);
      const corners=await page.evaluate(()=>{
        const radius=selector=>{
          const element=document.querySelector(selector);
          return element?parseFloat(getComputedStyle(element).borderTopLeftRadius):0;
        };
        return {
          resource:radius(".performance-resource-row .resource-item"),
          thumbnail:radius(".resource-item-preview"),
          thumbnailBorder:parseFloat(getComputedStyle(document.querySelector(".resource-item-preview")).borderTopWidth),
          thumbnailGeometry:[...document.querySelectorAll(".performance-resource-row")].every(row=>{
            const frame=row.querySelector(".resource-item-preview");
            const canvas=frame?.querySelector("canvas");
            const copy=row.querySelector(".resource-item-copy");
            if(!frame||!canvas||!copy)return false;
            const a=frame.getBoundingClientRect(),b=canvas.getBoundingClientRect(),c=copy.getBoundingClientRect();
            return row.getBoundingClientRect().height===40&&a.height===28&&a.width>=44&&b.left>=a.left&&b.right<=a.right&&b.top>=a.top&&b.bottom<=a.bottom&&c.right<=a.left;
          }),
          plot:radius(".performance-plot-scroll"),
          plotBorder:parseFloat(getComputedStyle(document.querySelector(".performance-plot-scroll")).borderTopWidth),
          group:radius(".performance-graph-controls .gpu-layout-segment"),
          stats:radius(".performance-stats"),
          statsPresent:Boolean(document.querySelector(".performance-stats")),
          kpiPresent:Boolean(document.querySelector(".performance-kpi-strip")),
        };
      });
      assert(corners.resource>=4&&corners.resource<=10,
        theme+" resource row should follow restrained New York rounding");
      assert(corners.thumbnail>=3&&corners.thumbnail<=6,
        theme+" sparkline should use the compact instrument radius");
      assert.equal(corners.thumbnailBorder,1,theme+" thumbnails need one neutral hairline");
      assert(corners.thumbnailGeometry,theme+" graph and label lanes must not overlap or overflow");
      // Logical CPU mode intentionally removes the outer frame: individual
      // graph tiles already have boundaries, so a second rounded card is noise.
      assert.equal(corners.plot,0,theme+" logical CPU matrix should be frameless");
      assert.equal(corners.plotBorder,0,theme+" logical CPU matrix should have no extra border");
      assert(corners.group>=4&&corners.group<=10,
        theme+" segmented controls must match the graph's radius language");
      // The redesigned CPU inspector uses an inline KPI strip rather than a
      // decorative statistics card. Other device views can still use a pane.
      if(corners.statsPresent) assert.equal(corners.stats,0,
        theme+" inline telemetry attributes should not become nested cards");
      else assert(corners.kpiPresent,theme+" CPU readouts should use the inline KPI strip");
    }
    await page.waitForFunction(()=>window.__taskPerformanceDrawMs?.length>=12,
      null,{timeout:6000});
    const drawTimes=await page.evaluate(()=>{
      const samples=(window.__taskPerformanceDrawMs??[]).slice().sort((a,b)=>a-b);
      const quantile=q=>samples[Math.min(samples.length-1,Math.floor((samples.length-1)*q))];
      return {frames:samples.length,p50Ms:quantile(.5),p95Ms:quantile(.95)};
    });
    assert(drawTimes.frames>=12 && Number.isFinite(drawTimes.p95Ms));
    const rect = await canvas.boundingBox();
    assert(rect && rect.width>=180 && rect.height>=250,
      "Main CPU chart must stay visible at all supported viewports");
    const pixelStats=await canvas.evaluate(element=>{
      const ctx=element.getContext("2d");
      if(!ctx)return {samples:0};
      const image=ctx.getImageData(0,0,element.width,element.height);
      let different=0;
      for(let i=0;i<image.data.length;i+=Math.max(4,Math.floor(image.data.length/1500/4)*4)) {
        if(image.data[i]!==image.data[0] || image.data[i+1]!==image.data[1])different++;
      }
      return {different};
    });
    assert(pixelStats.different>15,"CPU canvas must contain measured trace/grid ink");
    await canvas.click({button:"right"});
    await page.locator('[role="menu"]').getByText("Overall utilization",{exact:true}).click();
    assert.equal(await page.locator(".performance-graph").getAttribute("data-mode"),"overall");
    await page.locator(".performance-rail .resource-item").nth(1).click();
    assert.equal(await page.locator(".performance-graph-identity h3").innerText(),"Memory utilization");
    await page.locator(".performance-rail .resource-item").nth(0).click();
    await page.getByRole("button",{name:"90s",exact:true}).click();
    assert((await page.locator(".performance-graph-axis-foot").innerText()).includes("90 seconds"));
    await page.getByRole("button",{name:"Pause history",exact:true}).click();
    await page.getByRole("button",{name:"Resume history",exact:true}).click();
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    assert(overflow<=1,"No horizontal document overflow: "+overflow);
    assert.deepEqual(errors,[],"No page errors");
    reports.push({...viewport,inkSamples:pixelStats.different,overflow,drawTimes});
    if(viewport.width===1440) {
      await mkdir(resolve("artifacts"),{recursive:true});
      await page.screenshot({path:resolve("artifacts/task-performance.png"),fullPage:true});
    }
    await page.close();
  }
  console.log(JSON.stringify({pass:true,reports},null,2));
} finally {
  await browser?.close();
  vite.kill();
}
