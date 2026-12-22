// Isolated Chromium renderer acceptance with synthetic native IPC packets.
// Does not launch TASK, access its user profile, enable ETW or touch archives.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {mkdir,writeFile} from "node:fs/promises";
import {createServer} from "node:net";
import {resolve} from "node:path";
import {chromium} from "playwright-core";

const listen=createServer();
await new Promise((ok,fail)=>{listen.once("error",fail);listen.listen(0,"127.0.0.1",ok)});
const port=listen.address().port;
await new Promise(ok=>listen.close(ok));
const origin="http://127.0.0.1:"+port+"/";
const server=spawn(process.execPath,["node_modules/vite/bin/vite.js","preview","--host","127.0.0.1",
  "--port",String(port),"--strictPort"],{cwd:resolve("."),stdio:"ignore",windowsHide:true});
const count=533, last=120, step=900, now=Date.now();
const MiB=1024**2;
const names=["<system>","System","fixture-hot.exe","fixture-child.exe"];
const identities=Array.from({length:count+1},(_,i)=>({
  id:i+1,pid:i===0?0:i===1?4:1000+i,
  creationTicks:i===0?"0":i===count?null:(133700000000000000n+BigInt(i)).toString(),
  startedAt:i===0?0:1700000000,name:names[i]??"fixture-background.exe",
  parentPid:i===3?1002:null,
}));
const frames=Array.from({length:last},(_,i)=>{
  const sequence=i+1;
  return {sequence,capturedAt:now-(last-sequence)*step,capturedMonoMs:sequence*step,
    sampleIntervalMs:step,totalCpu:25.9,usedMemory:48*1024*MiB,totalMemory:64*1024*MiB,
    cpuSource:"nt-kernel",systemCpuSource:sequence===100?"sysinfo":"nt-processor-time",
    memoryKind:"private",processes:identities.map((identity,index)=>[
      identity.id,index===0?73.7:index===1?2.1:index===2?7:index===3?4:.01,
      (index<4?300:12)*MiB,
      index===count||index===2&&sequence===110?0:1,
    ])};
}).filter(frame=>frame.sequence!==105);
const latest=frames.at(-1);
const snapshot={sequence:last,capturedAt:now,durationMs:10,
  cpu:25.9,logicalCpus:24,logicalCpuUsage:Array(24).fill(25.9),cpuBrand:"Synthetic acceptance CPU",
  cpuSampleSource:"nt-kernel",systemCpuSource:"nt-processor-time",cpuSampleIntervalMs:step,
  reportedCpuMhz:4200,totalMemory:latest.totalMemory,usedMemory:latest.usedMemory,
  processCount:identities.length,readBytesPerSec:1000,writtenBytesPerSec:400,
  rows:identities.map((identity,i)=>({...identity,executable:null,cpu:latest.processes[i][1],
    cpuReady:latest.processes[i][3]===1,memory:latest.processes[i][2],virtualMemory:4096*MiB,
    readBytesPerSec:0,writtenBytesPerSec:0,readBytesTotal:0,writtenBytesTotal:0})),
};
const graphHistory=frames.map(f=>({sequence:f.sequence,capturedAt:f.capturedAt,
  capturedMonoMs:f.capturedMonoMs,cpu:f.totalCpu,totalMemory:f.totalMemory,usedMemory:f.usedMemory,
  readBytesPerSec:1000,writtenBytesPerSec:400,logicalCpuUsage:Array(24).fill(f.totalCpu)}));
const out=resolve("artifacts/resource-composition-browser");
const reports=[];
let browser;
try{
  let ready=false;
  for(let i=0;i<100;i++){
    if(server.exitCode!==null)throw Error("Isolated Vite server exited");
    try{if((await fetch(origin)).ok){ready=true;break;}}catch{}
    await new Promise(ok=>setTimeout(ok,100));
  }
  assert(ready,"isolated Vite did not start");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:process.env.TASK_BROWSER_PATH||
    (existsSync(chrome)?chrome:edge),headless:true,args:["--disable-extensions","--no-first-run"]});
  await mkdir(out,{recursive:true});
  for(const {width,height,dpr} of [{width:1440,height:900,dpr:1},
    {width:1050,height:760,dpr:1.5},{width:850,height:650,dpr:2}]){
    const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:dpr,acceptDownloads:true});
    page.setDefaultTimeout(12000);
    page.setDefaultNavigationTimeout(45000);
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.addInitScript(({frames,identities,snapshot,graphHistory})=>{
      let callback=0;
      window.__compositionCalls=[];
      window.__compositionPaints=0;
      window.__compositionFills=0;
      const fill=CanvasRenderingContext2D.prototype.fill;
      CanvasRenderingContext2D.prototype.fill=function(...args){
        if(this.canvas.classList.contains("performance-composition-canvas"))window.__compositionFills++;
        return fill.apply(this,args);
      };
      const fillRect=CanvasRenderingContext2D.prototype.fillRect;
      CanvasRenderingContext2D.prototype.fillRect=function(...args){
        if(this.canvas.classList.contains("performance-composition-canvas")&&args[0]===0&&args[1]===0)
          window.__compositionPaints++;
        return fillRect.apply(this,args);
      };
      const create=URL.createObjectURL;
      URL.createObjectURL=function(blob){
        if(blob.type.startsWith("text/csv"))void blob.text().then(text=>window.__compositionCsv=text);
        return create.call(this,blob);
      };
      window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
      window.__TAURI_INTERNALS__={transformCallback:()=>++callback,
        unregisterCallback:()=>{},convertFileSrc:path=>path,
        invoke:async(command,args)=>{
          if(command==="get_process_snapshot_delta"||command==="get_snapshot_since")
            return (args?.sequence??0)<snapshot.sequence
              ?command==="get_process_snapshot_delta"?{kind:"full",data:snapshot}:snapshot:null;
          if(command==="get_graph_history_since")return graphHistory;
          if(command==="get_history_since")return [];
          // Model an older host: real native diagnostics exercise packed IPC.
          if(command==="get_process_attribution_synced_since"||
             command==="get_process_attribution_packed_since")throw Error("unknown IPC command");
          if(command==="get_process_attribution_since"){
            window.__compositionCalls.push({...args});
            const selected=frames.filter(f=>f.sequence>(args.sequence??0)).slice(-(args.limit??360));
            if(window.__holdNextAttribution){
              window.__holdNextAttribution=false;
              // Hold one old surface's in-flight response across unmount
              // and reentry. Its conspicuously stale values must never
              // overwrite the fresh subscription.
              return await new Promise(resolve=>{
                window.__releaseHeldAttribution=()=>resolve({
                  frames:selected.map(f=>({...f,usedMemory:1024**3})),
                  identities:selected.length?identities:[],droppedHistory:1,truncated:false,
                });
              });
            }
            return {frames:selected,identities:selected.length?identities:[],droppedHistory:1,truncated:false};
          }
          if(command.startsWith("plugin:"))return 0;
          if(command==="get_process_icons")return [];
          return null;
        }};
    },{frames,identities,snapshot,graphHistory});
    await page.goto(origin,{waitUntil:"domcontentloaded"});
    await page.getByRole("button",{name:"Performance",exact:true}).click();
    await page.locator("canvas.performance-canvas").waitFor();
    assert.equal(await page.evaluate(()=>window.__compositionCalls.length),0,"Total must not poll composition");
    await page.getByRole("button",{name:"Composition",exact:true}).click();
    const canvas=page.locator("canvas.performance-composition-canvas");
    const source=page.locator(".performance-composition-source");
    await canvas.waitFor();
    await page.waitForFunction(()=>window.__compositionFills>0);
    const content=await source.innerText();
    assert.match(content,/Total 25\.9%/);
    assert.match(content,/Assigned 18\.4%/);
    assert.match(content,/Unassigned 7\.5%/);
    assert.doesNotMatch(await page.locator(".performance-composition-table").innerText(),/<system>/);
    assert.match(await page.locator(".performance-composition-table").innerText(),/System/);
    assert.match(await page.locator(".performance-composition-status").innerText(),/dropped 1 frame/);
    const reading=await page.locator(".performance-composition .performance-chart-reading").innerText();
    assert.equal(reading,"25.90%");
    // Inspect actual rendered pixels inside the observed band, and across a
    // short missing native generation. The shared stack must be visible for
    // permanently incomplete rosters rather than blanking every sample.
    await page.getByRole("button",{name:"90s",exact:true}).click();
    const pixels=async()=>canvas.evaluate(el=>{
      const ctx=el.getContext("2d"),sx=el.width/el.clientWidth,sy=el.height/el.clientHeight;
      const px=(x,y)=>[...ctx.getImageData(Math.floor(x*sx),Math.floor(y*sy),1,1).data];
      const x=sequence=>51+(1-(120-sequence)*900/90000)*(el.clientWidth-51-12);
      const bottom=el.clientHeight-27,plotHeight=el.clientHeight-40;
      const y=bottom-plotHeight*.10;
      return {background:px(3,3),observed:px(x(112),y),gap:px(x(105),y),
        partial:px(x(109.5),bottom-plotHeight*.0175),
        residualQuality:px(x(112),bottom-plotHeight*.2215),
        partialPoint:{x:x(109.5),y:bottom-plotHeight*.0175},
        canvas:[el.width,el.height],css:[el.clientWidth,el.clientHeight]};
    });
    await page.waitForFunction(()=>document.querySelector(".performance-composition-source")?.textContent?.includes("2m"));
    const dark=await pixels();
    const stackBackgroundPixels=await canvas.evaluate(el=>{
      const ctx=el.getContext("2d"),sx=el.width/el.clientWidth,sy=el.height/el.clientHeight;
      const x=sequence=>51+(1-(120-sequence)*900/90000)*(el.clientWidth-51-12);
      const bottom=el.clientHeight-27,plotHeight=el.clientHeight-40;
      const top=bottom-plotHeight*.259;
      const background=ctx.getImageData(Math.floor(3*sx),Math.floor(3*sy),1,1).data;
      const rows=Math.max(1,Math.ceil((bottom-2-top)*sy));
      let nearBackground=0;
      // Scan the whole connected 107→120 stack, including between-sample
      // slopes. A single sample column can miss an antialias crack elsewhere.
      for(let cssX=x(107)+1;cssX<x(120)-1;cssX+=1.25){
        const column=ctx.getImageData(Math.floor(cssX*sx),Math.floor((top+2)*sy),1,rows).data;
        for(let i=0;i<column.length;i+=4){
          if(Math.max(Math.abs(column[i]-background[0]),Math.abs(column[i+1]-background[1]),
            Math.abs(column[i+2]-background[2]))<8)nearBackground++;
        }
      }
      return nearBackground;
    });
    assert.equal(stackBackgroundPixels,0,
      "connected observed stack must not expose background-colored seams anywhere between samples");
    assert.notDeepEqual(dark.observed,dark.background,"partial CPU measurements must paint the stack");
    assert.deepEqual(dark.gap,dark.background,"short lost generation must not be interpolated");
    assert.notDeepEqual(dark.partial,dark.background,
      "an unready selected-process wedge must be patterned instead of left empty");
    assert(Math.min(...dark.partial.slice(0,3))>45,
      "unknown CPU geometry must remain visibly filled instead of reading as a black cutout");
    assert.notDeepEqual(dark.residualQuality,dark.background,
      "partial process coverage must hatch the unassigned residual");
    const canvasRect=await canvas.boundingBox();
    await page.mouse.move(canvasRect.x+dark.partialPoint.x,canvasRect.y+dark.partialPoint.y);
    await page.waitForFunction(()=>document.querySelector(".performance-plot-tooltip")?.textContent?.includes("Unassigned CPU"));
    assert.match(await page.locator(".performance-plot-tooltip").innerText(),/Partial process coverage/);
    const darkColors=await page.locator(".performance-composition-contributor").evaluateAll(buttons=>
      buttons.slice(0,9).map(button=>getComputedStyle(button.querySelector(".performance-composition-swatch")).backgroundColor));
    assert.equal(new Set(darkColors).size,9,"visible process layers need collision-free colors");
    await page.mouse.move(2,2);
    await page.screenshot({path:resolve(out,width+"-dark.png")});
    // Pause before checking recoloring; a continuing telemetry tick must not
    // be required to redraw an already-rendered frozen graph.
    await page.getByRole("button",{name:"Pause history",exact:true}).click();
    const beforeTheme=await pixels();
    await page.getByRole("button",{name:"Switch to light mode"}).click();
    await page.waitForFunction(()=>document.documentElement.dataset.theme==="light");
    await page.waitForFunction(before=>{
      const el=document.querySelector("canvas.performance-composition-canvas");
      const after=[...el.getContext("2d").getImageData(3,3,1,1).data];
      return JSON.stringify(after)!==JSON.stringify(before);
    },beforeTheme.background,{timeout:700});
    const light=await pixels();
    assert.notDeepEqual(light.background,dark.background);
    assert.notDeepEqual(light.observed,dark.observed);
    assert.notDeepEqual(light.partial,light.background,
      "light theme must keep partial bands visibly patterned");
    assert(Math.min(...light.partial.slice(0,3))>80,
      "light-mode unknown CPU geometry must not read as a black cutout");
    assert.notDeepEqual(light.residualQuality,light.background,
      "light theme must keep the unassigned share legible");
    assert(Math.min(...light.residualQuality.slice(0,3))>80,
      "light-mode unassigned CPU geometry must not read as a black cutout");
    const lightColors=await page.locator(".performance-composition-contributor").evaluateAll(buttons=>
      buttons.slice(0,9).map(button=>getComputedStyle(button.querySelector(".performance-composition-swatch")).backgroundColor));
    assert.equal(new Set(lightColors).size,9,"light-mode contributor colors must remain distinct");
    assert(lightColors.every(color=>{
      const channels=color.match(/\d+/g)?.slice(0,3).map(Number)??[];
      return channels.length===3&&channels.reduce((sum,value)=>sum+value,0)/3>=165&&
        Math.max(...channels)-Math.min(...channels)>=45;
    }),"light-mode process swatches must stay bright enough for an airy, cohesive stack");
    await page.screenshot({path:resolve(out,width+"-light.png")});
    await page.getByRole("button",{name:"Resume history",exact:true}).click();
    await page.getByRole("button",{name:"Export observed composition history as CSV"}).click();
    await page.waitForFunction(()=>typeof window.__compositionCsv==="string");
    const csv=await page.evaluate(()=>window.__compositionCsv);
    const lines=csv.split("\n").map(line=>line.split(",").map(field=>field.replace(/^"|"$/g,"")));
    const column=lines[0].findIndex(name=>name.startsWith("fixture-hot.exe"));
    assert(column>=7,"expected measured hot process in CSV");
    assert.equal(lines.find(row=>row[1]==="110")[column],"","unready CPU must export blank, not zero");
    assert(!lines.some(row=>row[1]==="105"),"lost generation must not be manufactured");
    const hot=page.locator(".performance-composition-contributor").filter({hasText:"fixture-hot.exe"});
    await hot.click();
    assert.equal(await hot.getAttribute("aria-pressed"),"true");
    await page.getByRole("button",{name:/^Pin fixture-hot.exe/}).click();
    await page.getByRole("button",{name:"Zoom in on time"}).click();
    await page.getByRole("button",{name:"Return to live"}).click();
    assert.equal(await hot.getAttribute("aria-pressed"),"true");
    await page.getByRole("button",{name:"Relative",exact:true}).click();
    assert.match(await source.innerText(),/Share of measured process usage/);
    await page.evaluate(()=>new Promise(resolve=>
      requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const relativeInk=await canvas.evaluate(el=>{
      const ctx=el.getContext("2d"),sx=el.width/el.clientWidth,sy=el.height/el.clientHeight;
      const x=Math.floor((51+(1-(120-112)*900/90000)*(el.clientWidth-51-12))*sx);
      const top=13,bottom=el.clientHeight-27;
      const background=ctx.getImageData(Math.floor(3*sx),Math.floor(3*sy),1,1).data;
      let ink=0;
      for(let y=top+4;y<bottom-4;y+=2){
        const pixel=ctx.getImageData(x,Math.floor(y*sy),1,1).data;
        if(Math.max(Math.abs(pixel[0]-background[0]),Math.abs(pixel[1]-background[1]),
          Math.abs(pixel[2]-background[2]))>12)ink++;
      }
      return ink;
    });
    assert(relativeInk>20,
      "Relative mode must paint its measured process-share stack instead of a blank plot");
    const group=page.getByRole("button",{name:"Group resource composition contributors"});
    await group.click();
    assert(await page.getByRole("menuitemradio",{name:/^Applications/}).isDisabled());
    await page.getByRole("menuitemradio",{name:/^Reported name/}).click();
    await page.waitForFunction(()=>document.querySelector(".performance-composition h3")?.textContent?.includes("reported name"));
    await group.click();
    await page.getByRole("menuitemradio",{name:/^Parent trees/}).click();
    await page.waitForFunction(()=>document.querySelector(".performance-composition h3")?.textContent?.includes("parent tree"));
    assert.match(await source.innerText(),/qualified parent links/);
    await page.locator(".performance-rail .resource-item").nth(1).click();
    await page.waitForFunction(()=>document.querySelector(".performance-composition h3")?.textContent?.includes("Private resident memory"));
    assert.equal(await canvas.count(),1);
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    assert(overflow<=1,"Unexpected horizontal document overflow: "+overflow);
    await page.getByRole("button",{name:"Total",exact:true}).click();
    await page.locator("canvas.performance-canvas").waitFor();
    const calls=await page.evaluate(()=>window.__compositionCalls.length);
    await page.waitForTimeout(1750);
    assert.equal(await page.evaluate(()=>window.__compositionCalls.length),calls,"inactive composition must stop polling");
    await page.evaluate(()=>{window.__holdNextAttribution=true});
    await page.getByRole("button",{name:"Composition",exact:true}).click();
    await page.waitForFunction(()=>typeof window.__releaseHeldAttribution==="function");
    await page.getByRole("button",{name:"Total",exact:true}).click();
    await page.getByRole("button",{name:"Composition",exact:true}).click();
    await page.waitForFunction(()=>{
      const reading=document.querySelector(".performance-composition .performance-chart-reading")?.textContent;
      return reading&&reading!=="—"&&reading.includes("48");
    });
    const freshReading=await page.locator(".performance-composition .performance-chart-reading").innerText();
    await page.evaluate(()=>{window.__releaseHeldAttribution();delete window.__releaseHeldAttribution;});
    await page.waitForTimeout(200);
    assert.equal(await page.locator(".performance-composition .performance-chart-reading").innerText(),freshReading,
      "late response from inactive surface must not overwrite newly acquired history");
    await page.getByRole("button",{name:"Total",exact:true}).click();
    await page.locator("canvas.performance-canvas").waitFor();
    assert.deepEqual(errors,[]);
    reports.push({width,height,dpr,rawFixtureProcesses:identities.length,reading,
      calls,dark,light,overflow,csvBlankVerified:true,lateUnmountedResponseRejected:true});
    await page.close();
    console.log("Composition browser acceptance passed",width,height,dpr);
  }
  const report={passed:true,scope:"isolated Chromium + synthetic native IPC; not installed WebView2 or live telemetry",reports};
  await writeFile(resolve(out,"report.json"),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
}finally{await browser?.close();server.kill();}