import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";

const url=process.env.TASK_PREVIEW_URL??"http://127.0.0.1:1467";
const server=process.env.TASK_PREVIEW_URL?null:spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1467","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try {
  let ready=false;
  for(let i=0;i<110;i++) {
    try {if((await fetch(url)).ok){ready=true;break;}}catch{}
    await new Promise(r=>setTimeout(r,100));
  }
  assert(ready,"Vite fixture preview unavailable");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:process.env.TASK_BROWSER_PATH||
    (existsSync(chrome)?chrome:edge),headless:true,args:["--no-first-run","--disable-extensions"]});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  // Reuse the existing mock-native IPC fixture, rather than a second fake
  // process identity/Port Garden implementation drifting from ui-smoke.
  const smoke=readFileSync(new URL("./ui-smoke.mjs",import.meta.url),"utf8");
  const start=smoke.indexOf("  await nativePage.addInitScript(");
  const end=smoke.indexOf("\n  await nativePage.goto(url,",start);
  assert(start>=0&&end>start,"Cannot locate shared Tauri fixture");
  const install=new Function("nativePage","return (async()=>{"+smoke.slice(start,end)+"})()");
  await install(page);
  await page.goto(url,{waitUntil:"domcontentloaded"});
  const owner=page.locator("#process-row-1800-1760000000");
  const other=page.locator("#process-row-1880-1760000002");
  await owner.getByRole("button",{name:"Open local HTML page on port 5173"}).waitFor({timeout:15000});
  const launched=async(expected)=>page.waitForFunction(n=>
    window.__taskOpenedPorts.length===n,expected,{timeout:5000});
  const expected={pid:1800,startedAt:1760000000,port:5173};

  await owner.getByRole("button",{name:"Open local HTML page on port 5173"}).click();
  await launched(1);
  await owner.locator(".process-port-badge").click();
  await launched(2);
  assert.equal(await page.getByRole("heading",{name:"Processes",exact:true}).count(),1,
    "Badge opens browser directly rather than switching workspaces");

  await owner.click({button:"right"});
  const menu=page.getByRole("menu",{name:"Actions for explorer.exe"});
  await menu.getByRole("menuitem",{name:"Open local website"}).click();
  await launched(3);

  await owner.click();
  const inspector=page.getByRole("complementary",{name:"Selected process details"});
  await inspector.getByRole("tab",{name:"Overview"}).click();
  await inspector.getByRole("region",{name:"Local websites"})
    .getByRole("button",{name:"Open local website on port 5173"}).click();
  await launched(4);
  await inspector.getByRole("tab",{name:"Ports"}).click();
  await inspector.locator(".inspector-port-row")
    .getByRole("button",{name:"Open local website on port 5173"}).click();
  await launched(5);

  assert.deepEqual(await page.evaluate(()=>window.__taskOpenedPorts),
    Array.from({length:5},()=>expected),
    "All UI entry points must use identical native identity-verified IPC");

  // Ordinary HTTP remains listed without the green HTML button. A stale
  // HTML listener belonging to a recycled PID must never provide Open.
  await other.click();
  await inspector.getByRole("tab",{name:"Overview"}).click();
  assert.equal(await inspector.getByRole("region",{name:"Local websites"}).count(),0);
  await inspector.getByRole("tab",{name:"Ports"}).click();
  assert.equal(await inspector.locator(".inspector-port-row")
    .getByRole("button",{name:/Open local website/}).count(),0);
  await other.click({button:"right"});
  const otherMenu=page.getByRole("menu",{name:"Actions for chrome.exe"});
  await otherMenu.waitFor();
  assert.equal(await otherMenu.getByRole("menuitem",{name:"Open local website"}).count(),0);
  await page.keyboard.press("Escape");
  await other.locator(".process-port-badge").click();
  await page.getByRole("region",{name:"Listening TCP ports"}).waitFor();
  await page.getByRole("button",{name:"Clear process 1880 filter"}).waitFor();
  assert.equal((await page.evaluate(()=>window.__taskOpenedPorts)).length,5);

  // Introduce a second independently verified HTML port on the same exact
  // process generation. Multiple websites must remain individually openable,
  // rather than silently hiding everything except the summary's first port.
  await page.evaluate(()=>{
    const original=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=async(command,args)=>{
      if(command==="get_port_snapshot_since"&&args.sequence===1)
        return {sequence:2,capturedAt:Date.now(),durationMs:5,error:null,entries:[
          {pid:1800,port:5173,startedAt:1760000000,bindings:["127.0.0.1"],
            http:{state:"html",url:"http://127.0.0.1:5173/",status:200,
              contentType:"text/html",title:"Local Dev App"}},
          {pid:1800,port:5900,startedAt:1760000000,bindings:["127.0.0.1"],
            http:{state:"html",url:"http://127.0.0.1:5900/",status:200,
              contentType:"text/html",title:"Second Dev App"}},
          {pid:1880,port:1420,startedAt:1760000002,bindings:["0.0.0.0"],
            http:{state:"http",url:"http://127.0.0.1:1420/",status:404,
              contentType:"application/json",title:null}},
          {pid:1880,port:9999,startedAt:1760000001,bindings:["0.0.0.0"],
            http:{state:"html",url:"http://127.0.0.1:9999/",status:200,
              contentType:"text/html",title:"Stale PID Service"}},
        ]};
      return original(command,args);
    };
  });
  await page.getByRole("button",{name:"Processes",exact:true}).click();
  await page.waitForFunction(()=>
    document.querySelector("#process-row-1800-1760000000 .process-port-badge")
      ?.textContent?.includes("+1"),null,{timeout:12000});
  const multiOwner=page.locator("#process-row-1800-1760000000");
  await multiOwner.click({button:"right"});
  const multiMenu=page.getByRole("menu",{name:"Actions for explorer.exe"});
  await multiMenu.getByRole("menuitem",{name:"Open local website"}).click();
  await page.getByRole("menu",{name:"Open local website"})
    .getByRole("menuitem",{name:/:5900/}).click();
  await launched(6);
  assert.deepEqual((await page.evaluate(()=>window.__taskOpenedPorts)).at(-1),
    {pid:1800,startedAt:1760000000,port:5900});
  await multiOwner.click();
  await inspector.getByRole("tab",{name:"Ports"}).click();
  await inspector.locator(".inspector-port-row")
    .getByRole("button",{name:"Open local website on port 5900"}).click();
  await launched(7);
  assert.deepEqual((await page.evaluate(()=>window.__taskOpenedPorts)).at(-1),
    {pid:1800,startedAt:1760000000,port:5900});

  // Enter on a focused browser badge must behave as native button
  // activation, not bubble into the process-grid "Inspect" shortcut.
  const keyboardBadge=multiOwner.getByRole("button",
    {name:"Open local HTML page on port 5173"});
  await keyboardBadge.focus();
  await page.keyboard.press("Enter");
  await launched(8);
  assert.equal(await page.getByRole("heading",{name:"Processes",exact:true}).count(),1);

  // Native Port Garden may reject an expired process/socket identity.
  // The UI must display the error without claiming to have opened a site.
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=(command,args)=>command==="open_local_port"
      ?Promise.reject(new Error("Listener identity no longer matches the port census"))
      :invoke(command,args);
  });
  await keyboardBadge.click();
  await page.getByRole("status")
    .getByText(/Cannot open local website on port 5173:.*Listener identity no longer matches/)
    .waitFor();
  assert.equal((await page.evaluate(()=>window.__taskOpenedPorts)).length,8);

  assert.deepEqual(errors,[],"No uncaught React/browser errors");
  console.log(JSON.stringify({passed:true,openEntryPoints:5,multipleHtmlPorts:true,
    totalLaunchRequests:8,keyboardOpen:true,nativeErrorReported:true,
    stalePidRejected:true,nonHtmlExcluded:true,
    nonHtmlPortNavigation:true,browserErrors:errors},null,2));
} finally {
  await browser?.close();
  server?.kill();
}
