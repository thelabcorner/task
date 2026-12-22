import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const origin="http://127.0.0.1:1441/";
const fixture=origin+"?processes=20000";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1441","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let ready=false;
  for(let i=0;i<100;i++){
    try {if((await fetch(fixture)).ok){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(ready,"Performance E2E Vite server did not start");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({
    executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--no-first-run","--disable-extensions"],
  });
  const page=await browser.newPage({viewport:{width:1440,height:850}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.goto(fixture,{waitUntil:"domcontentloaded"});
  await page.getByRole("button",{name:"Performance",exact:true}).click();
  await page.locator(".performance-workspace").waitFor({timeout:30000});
  // An injected renderer-only provider fixture exercises actual resource rail,
  // Canvas, and unmount/remount lifecycle without external IPC/provider calls.
  await page.evaluate(async()=>{
    const store=await import("/src/lib/performance-telemetry-store.ts");
    const now=Date.now();
    // Deliberate 8-second collection gap, still within the visible 60s axis:
    // the directional SVG must denote it with dashed unobserved segments.
    const time=Array.from({length:45},(_,i)=>now-(44-i)*1000-(i<23?8000:0));
    const disk="0 C:", nic="Ethernet";
    const histories={
      ["disk:"+disk]:time.map((_,i)=>i%22),
      ["disk:read:"+disk]:time.map((_,i)=>1e6+i*10e3),
      ["disk:write:"+disk]:time.map((_,i)=>5e5+i*8e3),
      ["time:disk:"+disk]:time,
      ["net:"+nic]:time.map((_,i)=>2e6+i*1e4),
      ["net:receive:"+nic]:time.map((_,i)=>1.7e6+i*8e3),
      ["net:send:"+nic]:time.map((_,i)=>3e5+i*2e3),
      ["time:net:"+nic]:time,
    };
    const diskSnapshot={
      sequence:1,status:"ready",capturedAt:now,error:null,source:"fixture",
      disks:[{instance:disk,diskIndex:0,activePercent:19,readBytesPerSec:1e6,
        writeBytesPerSec:5e5,volumeLetters:["C:"],volumes:[],mediaType:"SSD",
        busType:"NVMe",capacityBytes:500e9,model:"Performance fixture SSD"}],
    };
    const devicesSnapshot={
      sequence:1,capturedAt:now,durationMs:1,disks:[],
      networkAdapters:[{name:nic,macAddress:null,receiveBytesPerSec:2e6,
        transmitBytesPerSec:3e5,totalReceiveBytes:1e9,totalTransmitBytes:2e9,
        counters:{capturedAt:now,receivedUnicastPackets:"9007199254740993",
          sentUnicastPackets:"500123",receivedNonUnicastPackets:"200",
          sentNonUnicastPackets:"12",receiveDiscards:"4",transmitDiscards:"3",
          receiveErrors:"2",transmitErrors:"1",unknownProtocolPackets:"0",
          transmitQueueLength:"0"},
        details:{adapterId:"{TEST-ID}",friendlyName:"Ethernet",
          description:"Fixture gigabit interface",ipv4:["192.168.100.25/24"],
          ipv6:["fe80::1%7/64"],gateway:["192.168.100.1"],
          dnsServers:["1.1.1.1","9.9.9.9"],dnsSuffix:"fixture.local",
          dhcpServer:"192.168.100.1",mtu:1500,receiveLinkBps:1e9,transmitLinkBps:1e9,
          ifIndex:7,interfaceType:"Ethernet",operationalStatus:"Up",
          ipv4Metric:25,ipv6Metric:25}}],
      gpu:{available:false,unavailableReason:null},error:null,
    };
    const before=store.getPerformanceTelemetry();
    store.publishPerformanceTelemetry({
      ...before,
      disks:{snapshot:diskSnapshot,error:null},
      devices:{snapshot:devicesSnapshot,error:null},
      histories,
    });
  });
  const nic=page.locator(".resource-item[title^='Ethernet']");
  const disk=page.locator(".resource-item[title^='Disk']");
  await nic.waitFor({timeout:10000});
  await disk.waitFor({timeout:10000});
  assert.match(await nic.getAttribute("title"),/45 actual samples/);
  await nic.click();
  await page.locator(".performance-graph h3").getByText("Network throughput").waitFor();
  assert.match(await page.locator(".perf-detail-heading h2").innerText(),/Ethernet/);
  assert.match(await page.locator(".perf-network-detail-table").innerText(),/192.168.100.25\/24/);
  assert.match(await page.locator(".perf-network-detail-table").innerText(),/192.168.100.1/);
  assert.match(await page.locator(".perf-network-detail-table").innerText(),/Fixture gigabit interface/);
  assert.match(await page.locator(".perf-network-detail-table").innerText(),/9,007,199,254,740,993/,
    "64-bit packet totals must not be rounded through JavaScript numbers");
  assert.match(await page.locator(".disk-transfer-section").innerText(),/Receive.*Send/s);
  const unobserved=page.locator(".disk-transfer-unobserved");
  assert.equal(await unobserved.count(),2);
  assert((await unobserved.first().getAttribute("d"))?.includes(" L"),
    "Network SVG should explicitly mark the unmeasured gap");
  assert.match(await page.locator(".perf-public-egress").innerText(),/Public internet address/);
  assert.match(await page.locator(".performance-graph-axis-foot").innerText(),/45 measured samples/);

  const durations=[];
  for(let cycle=0;cycle<5;cycle++){
    await page.getByRole("button",{name:"Processes",exact:true}).click();
    await page.locator(".performance-workspace").waitFor({state:"detached"});
    // Data persists but all Performance Chart Canvas allocations are released.
    assert.equal(await page.locator(".performance-canvas,.performance-sparkline,.gpu-plot canvas").count(),0);
    await page.evaluate(async()=>{
      const store=await import("/src/lib/performance-telemetry-store.ts");
      const previous=store.getPerformanceTelemetry();
      const old=previous.histories;
      const latest=Object.fromEntries(Object.entries(old).map(([key,series])=>
        [key,[...series, key.startsWith("time:")?Date.now():32100]]));
      store.publishPerformanceTelemetry({...previous,histories:latest});
    });
    const start=Date.now();
    await page.getByRole("button",{name:"Performance",exact:true}).click();
    await page.locator(".performance-graph h3").getByText("Network throughput").waitFor();
    durations.push(Date.now()-start);
    assert.match(await nic.getAttribute("title"),new RegExp((46+cycle)+" actual samples"));
    assert.match(await page.locator(".performance-graph-axis-foot").innerText(),
      new RegExp((46+cycle)+" measured samples"));
  }
  // Dense rail state is session-cached without keeping scrollbars/Canvas
  // mounted. Add extra adapters to force a genuinely scrolling resource rail.
  await page.evaluate(async()=>{
    const store=await import("/src/lib/performance-telemetry-store.ts");
    const old=store.getPerformanceTelemetry();
    const existing=old.devices.snapshot.networkAdapters;
    const extra=Array.from({length:22},(_,i)=>({
      name:"Fixture LAN "+i,receiveBytesPerSec:1500,transmitBytesPerSec:900,
      macAddress:null,totalReceiveBytes:1e6,totalTransmitBytes:1e5,
    }));
    store.publishPerformanceTelemetry({...old,devices:{
      snapshot:{...old.devices.snapshot,sequence:2,networkAdapters:[...existing,...extra]},
      error:null,
    }});
  });
  const railViewport=page.locator(".performance-rail-viewport");
  await page.waitForFunction(()=>document.querySelector(".performance-resource-virtual")
    ?.getAttribute("data-resource-count")==="26");
  const railOffset=await railViewport.evaluate(element=>{
    element.scrollTop=410;
    return element.scrollTop;
  });
  assert(railOffset>50,"Extended performance rail did not become scrollable");
  await page.getByRole("button",{name:"Processes",exact:true}).click();
  await page.locator(".performance-workspace").waitFor({state:"detached"});
  await page.getByRole("button",{name:"Performance",exact:true}).click();
  await page.locator(".performance-workspace").waitFor();
  await page.evaluate(()=>new Promise(resolve=>
    requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const restoredRailOffset=await railViewport.evaluate(element=>element.scrollTop);
  assert(Math.abs(restoredRailOffset-railOffset)<4,
    "Resource rail scroll position was reset by unmount/remount");
  // Network section jump links remain keyboard-accessible in the same
  // scroll viewport; no chart remount or new page navigation occurs.
  await railViewport.evaluate(element=>{element.scrollTop=0;});
  await page.locator(".resource-item[title^='Ethernet']").click();
  const nav=page.getByRole("navigation",{name:"Network inspection sections"});
  assert.equal(await nav.getByRole("button").count(),5);
  await nav.getByRole("button",{name:"IP & DNS"}).click();
  assert(await page.locator("#perf-network-addresses").isVisible());
  await nav.getByRole("button",{name:"Packets"}).click();
  assert(await page.locator("#perf-network-packets").isVisible());
  assert.match(await page.locator(".performance-graph h3").innerText(),/Network throughput/);
  await nav.getByRole("button",{name:"Traffic"}).click();
  assert(await page.locator(".performance-graph").isVisible());
  // A disconnected adapter must not leave the CPU fallback with stale
  // network metadata. If it reappears, the original selection is restored.
  await page.evaluate(async()=>{
    const store=await import("/src/lib/performance-telemetry-store.ts");
    const old=store.getPerformanceTelemetry();
    const snapshot=old.devices.snapshot;
    window.__removedEthernet=snapshot.networkAdapters.find(a=>a.name==="Ethernet");
    store.publishPerformanceTelemetry({...old,devices:{error:null,snapshot:{
      ...snapshot,sequence:snapshot.sequence+1,
      networkAdapters:snapshot.networkAdapters.filter(a=>a.name!=="Ethernet"),
    }}});
  });
  await page.locator(".perf-detail-heading h2").getByText("CPU").waitFor();
  assert.equal(await page.locator(".perf-network-detail-table").count(),0);
  await page.evaluate(async()=>{
    const store=await import("/src/lib/performance-telemetry-store.ts");
    const old=store.getPerformanceTelemetry();
    store.publishPerformanceTelemetry({...old,devices:{error:null,snapshot:{
      ...old.devices.snapshot,sequence:old.devices.snapshot.sequence+1,
      networkAdapters:[window.__removedEthernet,...old.devices.snapshot.networkAdapters],
    }}});
  });
  await page.locator(".perf-detail-heading h2").getByText("Ethernet").waitFor();
  // CPU and memory share the same observed-window summary.
  await railViewport.evaluate(element=>{element.scrollTop=0;});
  await page.locator(".resource-item[title^='CPU']").click();
  await page.locator(".perf-detail-heading h2").getByText("CPU").waitFor();
  assert.match(await page.locator(".performance-graph h3").innerText(),/CPU utilization/);
  assert.equal(await page.locator(".performance-kpi-strip > div").count(),3);
  assert.equal(await page.locator(".cpu-topology-grid > div").count(),8,
    "CPU topology must expose the 8 native hardware descriptors");
  assert.equal(await page.locator(".cpu-distribution-summary > div").count(),5);
  assert.equal(await page.locator(".cpu-core-grid button").count(),24);
  assert.equal(await page.locator(".cpu-process-row").count(),5);
  assert.equal(await page.locator(".cpu-hardware-stat").count(),0,
    "Optional CPU sensors must not be shown or fetched without enabling them");
  await page.evaluate(async()=>{
    const {changeWorkspace}=await import("/src/lib/workspace-preferences.ts");
    changeWorkspace("performanceCpuSensors",true);
  });
  await page.locator(".cpu-sensor-note").waitFor();
  await page.evaluate(async()=>{
    const store=await import("/src/lib/hardware-telemetry-store.ts");
    const now=Date.now();
    const existing=store.getHardwareTelemetry();
    store.publishHardwareTelemetry({...existing,snapshot:{
      capturedAt:now,sequence:250,status:"ready",source:"OpenHardwareMonitor WMI",
      message:null,sensors:[
        {id:"/amdcpu/0/temperature/0",parent:"/amdcpu/0",name:"CPU Package",
          kind:"Temperature",unit:"°C",value:51},
        {id:"/amdcpu/0/power/0",parent:"/amdcpu/0",name:"Package",
          kind:"Power",unit:"W",value:81},
        {id:"/amdcpu/0/clock/0",parent:"/amdcpu/0",name:"Core Frequency",
          kind:"Clock",unit:"MHz",value:4250},
        {id:"/nvidiagpu/0/temperature/0",parent:"/nvidiagpu/0",name:"GPU",
          kind:"Temperature",unit:"°C",value:70},
      ],
    },error:null});
  });
  await page.waitForFunction(()=>document.querySelectorAll(".cpu-hardware-stat").length===3);
  assert.match(await page.locator(".cpu-hardware-grid").innerText(),/CPU Package/);
  assert.doesNotMatch(await page.locator(".cpu-hardware-grid").innerText(),/GPU/);
  await page.evaluate(async()=>{
    const {changeWorkspace}=await import("/src/lib/workspace-preferences.ts");
    changeWorkspace("performanceCpuSensors",false);
  });
  assert.equal(await page.locator(".cpu-hardware-stat").count(),0);
  const inspectCore=page.getByRole("button",{name:/Inspect CPU 7 \(/});
  await inspectCore.click();
  await page.locator(".performance-graph[data-cpu-focus='7']").waitFor();
  assert.equal(await page.locator(".performance-canvas").getAttribute("data-tiles"),"1");
  assert.match(await page.locator(".performance-graph h3").innerText(),/Logical CPU 7/);
  assert.equal(await inspectCore.getAttribute("aria-pressed"),"true");
  // One logical CPU focus remains selected through full chart destruction.
  await page.getByRole("button",{name:"Processes",exact:true}).click();
  await page.locator(".performance-canvas").waitFor({state:"detached"});
  await page.getByRole("button",{name:"Performance",exact:true}).click();
  await page.locator(".performance-graph[data-cpu-focus='7']").waitFor();
  // Switching to the logical matrix clears focus without restarting history.
  await page.getByRole("button",{name:"Logical processors",exact:true}).click();
  await page.locator(".performance-graph[data-mode='logical']").waitFor();
  assert.equal(await page.locator(".performance-canvas").getAttribute("data-tiles"),"24");
  // The Canvas is a single interaction surface; clicking its first tile
  // drills down without creating a second chart instance.
  const canvas=page.locator(".performance-canvas");
  const bounds=await canvas.boundingBox();
  assert(bounds?.width>100,"CPU matrix did not lay out");
  await canvas.click({position:{x:25,y:25}});
  await page.locator(".performance-graph[data-cpu-focus='0']").waitFor();
  assert.equal(await page.locator(".performance-canvas").count(),1);
  await page.getByRole("button",{name:"Overall utilization",exact:true}).click();
  await page.locator(".performance-graph[data-mode='overall']:not([data-cpu-focus])").waitFor();
  // Process drill-down routes into Processes with an explicit PID filter.
  const pid=await page.locator(".cpu-process-row").first().locator("small").innerText();
  await page.locator(".cpu-process-row").first().click();
  await page.getByRole("button",{name:"Processes",exact:true}).waitFor();
  await page.getByRole("button",{name:"Performance",exact:true}).click();
  await page.locator(".cpu-topology").waitFor();
  await page.locator(".resource-item[title^='Memory']").click();
  await page.locator(".perf-detail-heading h2").getByText("Memory").waitFor();
  assert.match(await page.locator(".performance-graph h3").innerText(),/Memory utilization/);
  assert.equal(await page.locator(".performance-kpi-strip > div").count(),3);
  await page.setViewportSize({width:900,height:700});
  assert.equal(await page.locator(".performance-kpi-strip > div").count(),3);
  assert(await page.locator(".performance-graph").isVisible(),
    "Performance detail chart disappears at compact viewport");
  assert.equal(errors.length,0,"Page errors: "+errors.join(" | "));
  console.log(JSON.stringify({result:"PASS",processes:20000,
    restoredSamples:50,cycles:5,navigationMs:durations,errors:errors.length,
    canvasReleased:true,railScrollRestored:restoredRailOffset,
    cpuMemoryHardwareParity:true,cpuCoreDrilldown:true,
    cpuProcessLink:pid,networkProperties:true}));
}finally{
  await browser?.close();
  server.kill();
}
