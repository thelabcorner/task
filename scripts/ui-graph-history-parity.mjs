/**
 * Opt-in browser acceptance of native-history hydration through actual Task
 * React components, using explicit synthetic Tauri IPC fixtures.
 *
 * Run in a source-only sandbox overlaid with this lane's changed modules.
 * Never launches or attaches to Microsoft Task Manager or the running Task.exe.
 */
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {resolve} from "node:path";
import {chromium} from "playwright-core";

const port=1487, origin="http://127.0.0.1:"+port;
const recordDirections=process.argv.includes("--recorded-directions");
const vite=spawn(process.execPath,
  ["node_modules/vite/bin/vite.js","--host","127.0.0.1","--port",String(port),"--strictPort"],
  {cwd:resolve("."),stdio:"ignore",windowsHide:true});
let browser;
try {
  let online=false;
  for(let i=0;i<100;i++){
    try{if((await fetch(origin)).ok){online=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(online,"isolated Task browser fixture failed to start");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--disable-extensions","--no-first-run"]});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.addInitScript((recordDirections)=>{
    const now=Date.now(),at=n=>now-(4-n)*1_000;
    const frames=[1,2,3].map(seq=>({
      sequence:seq,capturedAt:at(seq),cpu:seq*5,
      usedMemory:400,totalMemory:1000,
      readBytesPerSec:100,writtenBytesPerSec:100,
      logicalCpuUsage:[seq,2*seq],
      evidence:[
        {id:"disk:0",group:"Disk",unit:"%",value:seq*10,
          at:at(seq),sourceSequence:seq,source:"Windows PDH"},
        {id:"net:Ethernet",group:"Network",unit:"B/s",value:seq*1_000,
          at:at(seq),sourceSequence:seq,source:"Windows network counters"},
        ...(recordDirections?[
          {id:"disk:read:0",group:"Disk",unit:"B/s",value:seq*5_000_000,
            at:at(seq),sourceSequence:seq,source:"Windows PDH read"},
          {id:"disk:write:0",group:"Disk",unit:"B/s",value:seq*1_000_000,
            at:at(seq),sourceSequence:seq,source:"Windows PDH write"},
          {id:"net:receive:Ethernet",group:"Network",unit:"B/s",value:seq*600,
            at:at(seq),sourceSequence:seq,source:"Windows network receive counters"},
          {id:"net:send:Ethernet",group:"Network",unit:"B/s",value:seq*400,
            at:at(seq),sourceSequence:seq,source:"Windows network send counters"},
        ]:[]),
      ],
    }));
    window.__graphAcceptance={calls:[],frames};
    let callback=0;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
    window.__TAURI_INTERNALS__={
      transformCallback:()=>++callback,unregisterCallback:()=>{},
      convertFileSrc:path=>path,
      invoke:async(command,args)=>{
        window.__graphAcceptance.calls.push(command);
        if(command==="get_graph_history_since")
          return frames.map(({evidence,...metric})=>metric);
        if(command==="get_device_evidence_since")
          return frames.map(({sequence,capturedAt,evidence})=>({sequence,capturedAt,evidence}));
        if(command==="get_history_since")
          throw new Error("Compact IPC acceptance must not transfer forensic frames");
        if(command==="get_physical_disk_snapshot_since") {
          if((args?.sequence??0)>0)return null;
          return {sequence:1,capturedAt:now,durationMs:1,
            status:"ready",source:"Windows PDH",message:null,
            disks:[{instance:"0",diskIndex:0,readBytesPerSec:50_000_000,
              writeBytesPerSec:30_000_000,activePercent:null,
              averageQueueLength:null,volumes:[],volumeLetters:[]}]};
        }
        if(command==="get_device_snapshot_since"){
          if((args?.sequence??0)>0)return null;
          return {sequence:1,capturedAt:now,durationMs:1,
            disks:[],networkAdapters:[],gpu:{available:false},error:null};
        }
        if(command==="get_snapshot_since"||command==="get_wddm_gpu_snapshot_since")
          return null;
        if(command.startsWith("plugin:")) return null;
        return null;
      },
    };
  },recordDirections);
  await page.goto(origin,{waitUntil:"domcontentloaded"});
  await page.getByRole("button",{name:"Performance",exact:true}).first().click();
  await page.locator(".performance-graph").waitFor({timeout:10000});
  await page.waitForFunction(async()=>{
    const {getPerformanceTelemetry}=await import("/src/lib/performance-telemetry-store.ts");
    const series=getPerformanceTelemetry().histories;
    return Array.isArray(series["disk:0"]) && series["disk:0"].includes(30)
      && series["disk:read:0"]?.at(-1)===50_000_000;
  },null,{timeout:15000});
  // Initial lazy-module and StrictMode initialization may transiently publish
  // an empty cache. Verify settled, visible Performance rather than racing it.
  await page.waitForTimeout(1000);
  const initial=await page.evaluate(async()=>{
    const {getPerformanceTelemetry}=await import("/src/lib/performance-telemetry-store.ts");
    const hist=getPerformanceTelemetry().histories;
    return {disk:hist["disk:0"],hasMissingActiveGap:Number.isNaN(hist["disk:0"]?.at(-1)),
      diskRead:hist["disk:read:0"],
      diskWrite:hist["disk:write:0"],diskClock:hist["time:disk:0"],
      network:hist["net:Ethernet"],netClock:hist["time:net:Ethernet"],
      networkReceive:hist["net:receive:Ethernet"],networkSend:hist["net:send:Ethernet"],
      calls:window.__graphAcceptance.calls};
  });
  assert.deepEqual(initial.disk.slice(0,3),[10,20,30],
    "Graph hydration must replay native pre-visit evidence");
  assert.deepEqual(initial.network,[1000,2000,3000],
    "Network graph should hydrate from independent recorded observations");
  if(initial.diskRead?.length){
    assert.equal(initial.diskRead.at(-1),50_000_000);
    assert.equal(initial.diskWrite.at(-1),30_000_000);
    assert(initial.hasMissingActiveGap,
      "A missing disk active time was replaced with bytes per second or zero");
  }
  assert.equal(initial.diskRead.length,initial.diskClock.length,
    "Disk throughput graph must use one rate per actual source clock");
  assert.equal(initial.diskWrite.length,initial.diskClock.length);
  assert(initial.diskClock.length>=4,"Recorded disk activity and newer live transfer must coexist");
  for(let i=0;i<initial.diskClock.length-1;i++){
    if(recordDirections){
      assert.equal(initial.diskRead[i],(i+1)*5_000_000,
        "Native-recorded read direction lost its original source timestamp");
      assert.equal(initial.diskWrite[i],(i+1)*1_000_000);
    }else{
      assert(Number.isNaN(initial.diskRead[i]),
        "Old native Task lacks pre-visit throughput; never fabricate historical rates");
      assert(Number.isNaN(initial.diskWrite[i]));
    }
  }
  assert.equal(initial.netClock.length,initial.network.length,
    "Recorded aggregate network measurements are clock-aligned");
  assert.equal(initial.netClock.length,initial.networkReceive.length,
    "Missing receive history must not be placed against aggregate evidence timestamps");
  assert.equal(initial.netClock.length,initial.networkSend.length);
  if(recordDirections){
    assert.deepEqual(initial.networkReceive,[600,1200,1800]);
    assert.deepEqual(initial.networkSend,[400,800,1200]);
  }else{
    assert(initial.networkReceive.every(Number.isNaN));
    assert(initial.networkSend.every(Number.isNaN));
  }
  assert(initial.calls.includes("get_device_evidence_since"),
    "No compact device-evidence-only recorder request occurred");
  assert(initial.calls.includes("get_graph_history_since"),
    "No compact CPU/memory native recorder request occurred");
  assert.equal(initial.calls.filter(s=>s==="get_history_since").length,0,
    "A graph triggered the heavy forensic-history IPC command");
  const sampleFooter=await page.locator(".performance-graph-axis-foot").innerText();
  assert(/\b(?:2|3)\s+measured samples?\b/.test(sampleFooter),
    "CPU graph did not show the already-recorded native frames: "+sampleFooter);
  const cpuCanvas=page.locator("canvas.performance-canvas").first();
  assert.equal(await cpuCanvas.count(),1,"CPU Performance canvas not displayed");
  const diskResource=page.locator(".performance-rail .resource-item").filter({hasText:"Disk"});
  assert((await diskResource.count())>0,"Native physical disk was not visible in the Performance rail");
  await diskResource.first().click();
  const transfer=page.locator(".disk-transfer-section");
  await transfer.waitFor({timeout:10000});
  const readPath=await transfer.locator("path.disk-transfer-read-line").first().getAttribute("d");
  const writePath=await transfer.locator("path.disk-transfer-write-line").first().getAttribute("d");
  assert((readPath??"").includes("1000.00 "),
    "Latest live disk read rate should plot at newest real source timestamp: "+readPath);
  assert((writePath??"").includes("1000.00 "),
    "Latest live disk write rate should plot at newest real source timestamp: "+writePath);
  assert.equal((readPath?.match(/M/g)??[]).length,1,
    "Observed disk transfer trace must be one continuous true measured sequence");
  assert.equal((readPath?.match(/L/g)??[]).length,recordDirections?3:0,
    "Every rendered disk transfer segment must have two real measurements");
  assert.deepEqual(errors,[],"Unexpected frontend exception");
  console.log(JSON.stringify({passed:true,recordDirections,recordedCpuFrames:3,
    replayedDiskPoints:initial.disk.length,replayedNetworkPoints:initial.network.length,
    renderedCpuFooter:sampleFooter,
    liveDiskReadBytesPerSecond:initial.diskRead?.at(-1)??null,
    observedReadPath:readPath,
    compactDeviceCalls:initial.calls.filter(s=>s==="get_device_evidence_since").length,
    compactMetricCalls:initial.calls.filter(s=>s==="get_graph_history_since").length,
    heavyForensicCalls:initial.calls.filter(s=>s==="get_history_since").length},null,2));
} finally {
  await browser?.close();
  vite.kill();
}
