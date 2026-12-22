import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";
const url=process.env.TASK_PREVIEW_URL??"http://127.0.0.1:1462";
const server=process.env.TASK_PREVIEW_URL?null:spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1462","--strictPort",
],{stdio:"ignore",windowsHide:true});
const stress=process.env.SERVICES_STRESS==="1";
const fixtures=Array.from({length:stress?20_000:320},(_,i)=>({
  name:["W32Time","Spooler","SysMain","WinDefend","Dnscache","AudioSrv"][i%6]+"_"+i,
  displayName:["Windows Time","Print Spooler","SysMain","Defender Service","DNS Client","Windows Audio"][i%6]+" "+i,
  description:"Windows service fixture "+i,
  state:i%3===0?"Stopped":i%11===0?"Paused":"Running",
  startMode:i%8===0?"Disabled":i%5===0?"Manual":"Auto",
  processId:i%3===0?null:1000+i,
  executable:'"C:\\Windows\\System32\\svchost.exe" -k LocalService -s Example'+i,
  canStop:i%3!==0,
}));
let browser;
try{
  let ready=false;
  for(let i=0;i<100;i++){try{if((await fetch(url)).ok){ready=true;break}}catch{}
    await new Promise(r=>setTimeout(r,100));}
  assert(ready,"Vite preview did not start");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:process.env.TASK_BROWSER_PATH||
    (existsSync(chrome)?chrome:edge),headless:true,args:["--no-first-run","--disable-extensions"]});
  const page=await browser.newPage({viewport:{width:1600,height:900}});
  const failures=[];
  page.on("pageerror",e=>failures.push(e.message));
  await page.addInitScript(data=>{
    const state={services:data,operations:[]};
    window.__TAURI_INTERNALS__={invoke:async(command,params)=>{
      if(command==="get_system_inventory"&&params.kind==="services")
        return {kind:"services",capturedAt:Date.now(),elapsedMs:24,status:"ready",
          message:null,truncated:false,entries:state.services.map(x=>({...x}))};
      if(command==="get_service_details")return {
        name:params.name,description:"Detailed service description",binaryPath:"C:\\Windows\\System32\\svchost.exe",
        serviceAccount:"LocalSystem",loadOrderGroup:null,startMode:"Manual",processModel:"Shared process"
      };
      if(command==="change_service"){
        const c=params.change;
        state.operations.push(c);
        const row=state.services.find(x=>x.name===c.name);
        if(!row)throw new Error("Unknown service");
        if(row.state!==c.expectedState||row.startMode!==c.expectedStartMode)throw new Error("Stale");
        if(c.action==="startMode")row.startMode=c.startMode;
        if(c.action==="stop")row.state="Stopped";
        if(c.action==="start")row.state="Running";
        if(c.action==="restart")row.state="Running";
        return null;
      }
      if(command==="get_process_icons")return [];
      return null;
    }};
    window.__servicesTest=state;
  },fixtures);
  await page.goto(url,{waitUntil:"domcontentloaded"});
  await page.getByRole("button",{name:"Services",exact:true}).click();
  await page.locator(".services-workspace").waitFor();
  await page.waitForFunction(()=>document.querySelectorAll(".services-row").length>0,null,{timeout:20000});
  const geometry=async()=>page.evaluate(()=>{
    const grid=document.querySelector(".services-table-root");
    const head=document.querySelector(".services-table-head");
    const first=document.querySelector(".services-row");
    const columns=[...head.querySelectorAll('[role="columnheader"]')].map(x=>x.getBoundingClientRect());
    const cells=[...first.querySelectorAll('[role="gridcell"]')].map(x=>x.getBoundingClientRect());
    const h=head.getBoundingClientRect(),f=first.getBoundingClientRect();
    const viewport=document.querySelector(".services-scroll").getBoundingClientRect();
    return {
      count:document.querySelectorAll(".services-row").length,
      headers:columns.length,cells:cells.length,
      headHeight:h.height,rowHeight:f.height,
      viewportHeight:viewport.height,
      gridWidth:grid.getBoundingClientRect().width,
      widths:columns.map(x=>Math.round(x.width)),
      cellWidths:cells.map(x=>Math.round(x.width)),
      gaps:columns.slice(1).map((r,i)=>Math.round(r.left-columns[i].right)),
      cellGaps:cells.slice(1).map((r,i)=>Math.round(r.left-cells[i].right)),
      rowDisplay:getComputedStyle(first).display,
      tableGrid:getComputedStyle(head).gridTemplateColumns,
      rowGrid:getComputedStyle(first.querySelector(".services-row-cells")).gridTemplateColumns,
    };
  });
  const initial=await geometry();
  assert.equal(initial.headers,5);
  assert.equal(initial.cells,5);
  assert(initial.widths[0] <= 550,"Name column must not consume the entire viewport");
  assert.equal(initial.rowHeight,30);
  assert.equal(initial.headHeight,36);
  assert(initial.viewportHeight>150,"Services viewport collapsed");
  assert(initial.count<65,"Services list is not virtualized");
  assert(initial.gaps.every(n=>Math.abs(n)<=1),"Header columns overlap or have seams");
  assert(initial.cellGaps.every(n=>Math.abs(n)<=1),"Body columns overlap or have seams");
  assert(initial.widths.every((n,i)=>Math.abs(n-initial.cellWidths[i])<=1),
    "Header/body columns are misaligned");
  // Resize is CSS/rAF-only until pointerup; no React state/layout preference
  // should be committed for intermediate pointer positions.
  const nameSizer=page.locator('[data-column-key="name"] .process-column-resizer');
  const sizeRect=await nameSizer.boundingBox();
  assert(sizeRect);
  const initialNameWidth=initial.widths[0];
  await page.mouse.move(sizeRect.x+sizeRect.width/2,sizeRect.y+sizeRect.height/2);
  await page.mouse.down();
  await page.mouse.move(sizeRect.x+sizeRect.width/2+52,sizeRect.y+sizeRect.height/2,{steps:8});
  const duringSize=await geometry();
  assert(duringSize.widths[0]>=initialNameWidth+40,"Resize preview did not track pointer");
  assert.equal(Number(await nameSizer.getAttribute("aria-valuenow")),370,
    "Intermediate resize must not dispatch React state updates");
  await page.mouse.up();
  const resized=await geometry();
  assert(resized.widths.every((n,i)=>Math.abs(n-resized.cellWidths[i])<=1));
  assert.equal(Number(await nameSizer.getAttribute("aria-valuenow")),resized.widths[0],
    "Resize must commit exactly the final width");
  // Cancel mid-resize: restore the last committed layout without persisting
  // transient widths or leaving Windows col-resize cursor stuck.
  const cancelRect=await nameSizer.boundingBox();
  assert(cancelRect);
  await page.mouse.move(cancelRect.x+cancelRect.width/2,cancelRect.y+cancelRect.height/2);
  await page.mouse.down();
  await page.mouse.move(cancelRect.x+cancelRect.width/2-36,cancelRect.y+cancelRect.height/2,{steps:5});
  await page.keyboard.press("Escape");
  await page.mouse.up();
  const afterCancel=await geometry();
  assert.equal(afterCancel.widths[0],resized.widths[0],"Escape must roll back resize");
  assert.equal(await page.evaluate(()=>document.body.style.cursor),"","Cancelled resize left global cursor stuck");
  // Narrow desktop windows MUST scroll horizontally without changing
  // column geometry, collapsing the virtualizer, or overlapping service text.
  await page.setViewportSize({width:780,height:640});
  const narrow=await geometry();
  assert(narrow.viewportHeight>150&&narrow.widths.length===narrow.cellWidths.length);
  assert(narrow.widths.every((n,i)=>Math.abs(n-narrow.cellWidths[i])<=1));
  const horizontalScroll=await page.locator(".services-horizontal").evaluate(node=>{
    const max=node.scrollWidth-node.clientWidth;
    node.scrollLeft=max;
    return {max,actual:node.scrollLeft};
  });
  assert(horizontalScroll.max>0&&horizontalScroll.actual>0,
    "Horizontally scrollable services columns must remain accessible");
  const narrowScrolled=await geometry();
  assert(narrowScrolled.widths.every((n,i)=>Math.abs(n-narrowScrolled.cellWidths[i])<=1));
  await page.setViewportSize({width:1600,height:900});
  await page.locator(".services-horizontal").evaluate(node=>node.scrollLeft=0);
  const rightX=await page.evaluate(()=>{
    const scroll=document.querySelector(".services-horizontal").getBoundingClientRect();
    return scroll.right-3;
  });
  const headY=await page.locator(".services-table-head").evaluate(e=>{
    const r=e.getBoundingClientRect();return r.top+r.height/2;
  });
  await page.mouse.click(rightX,headY,{button:"right"});
  await page.getByRole("menu",{name:"Service columns"}).waitFor();
  // Layout-only scroll events may arrive after the menu opens. They are
  // not pointer intent and must not close the menu.
  await page.locator(".services-scroll").evaluate(node=>node.dispatchEvent(new Event("scroll")));
  await page.getByRole("menu",{name:"Service columns"}).waitFor();
  await page.getByRole("menuitemcheckbox",{name:"Description"}).click();
  let updated=await geometry();
  assert.equal(updated.headers,6);
  assert.equal(updated.cells,6);
  assert(updated.widths.every((n,i)=>Math.abs(n-updated.cellWidths[i])<=1));
  // A column reorders without swapping its data values or accidentally sorting.
  const headerKeys=async()=>page.locator(".services-table-head [data-column-key]")
    .evaluateAll(nodes=>nodes.map(node=>node.dataset.columnKey));
  const beforeDrag=await headerKeys();
  // Cancel a compositor drag before the drop: neither ordering nor CSS
  // translation should be committed, and focus/scrolling must recover.
  const cancelFrom=await page.locator('[data-column-key="description"] .column-button').boundingBox();
  assert(cancelFrom);
  await page.mouse.move(cancelFrom.x+cancelFrom.width/2,cancelFrom.y+cancelFrom.height/2);
  await page.mouse.down();
  await page.mouse.move(cancelFrom.x+cancelFrom.width/2-65,cancelFrom.y+cancelFrom.height/2,{steps:7});
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.deepEqual(await headerKeys(),beforeDrag,"Escape must cancel drag reorder");
  assert(!await page.locator('[data-column-key="description"]').getAttribute("style"),
    "Cancelled drag left a compositor transform");
  const dragFrom=await page.locator('[data-column-key="description"] .column-button').boundingBox();
  const dragTo=await page.locator('[data-column-key="state"] .column-button').boundingBox();
  assert(dragFrom&&dragTo);
  await page.mouse.move(dragFrom.x+dragFrom.width/2,dragFrom.y+dragFrom.height/2);
  await page.mouse.down();
  await page.mouse.move(dragTo.x+dragTo.width/2-10,dragTo.y+dragTo.height/2,{steps:12});
  await page.mouse.up();
  const afterDrag=await headerKeys();
  assert.notDeepEqual(afterDrag,beforeDrag,"Drag did not reorder");
  assert.equal(afterDrag[1],"description","Drop insertion index is wrong");
  await page.reload({waitUntil:"domcontentloaded"});
  await page.getByRole("button",{name:"Services",exact:true}).click();
  await page.locator(".services-workspace").waitFor();
  assert.deepEqual(await headerKeys(),afterDrag,"Column order lost on reload");
  updated=await geometry();
  assert(updated.widths.every((n,i)=>Math.abs(n-updated.cellWidths[i])<=1));
  const widthCount=await page.locator(".services-row").count();
  await page.locator(".services-scroll").evaluate(el=>el.scrollTop=el.scrollHeight/2);
  await page.waitForTimeout(80);
  const middle=await page.locator(".services-row").count();
  assert(middle>0&&middle<70,"Virtualized scroll exceeds bounded DOM");
  await page.locator(".services-scroll").evaluate(el=>el.scrollTop=0);
  await page.locator(".services-row").first().click();
  await page.locator(".services-inspector").waitFor();
  await page.getByRole("button",{name:"Configure"}).click();
  const serviceDialog=page.getByRole("dialog",{name:"Service operation"});
  await serviceDialog.waitFor();
  await page.keyboard.press("Control+6");
  await serviceDialog.waitFor();
  assert.equal(await page.locator(".startup-workspace").count(),0);
  await serviceDialog.getByRole("button",{name:"Cancel"}).focus();
  await page.keyboard.press("Shift+Tab");
  assert(await serviceDialog.evaluate(node=>node.contains(document.activeElement)),"Focus escaped dialog");
  await page.keyboard.press("Escape");
  await serviceDialog.waitFor({state:"hidden"});
  await page.locator(".services-row").first().click({button:"right"});
  await page.getByRole("menu",{name:"Service actions"}).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("textbox",{name:"Search services"}).fill("Print Spooler");
  await page.locator(".services-row").nth(0).click();
  await page.locator(".services-row").nth(1).click({modifiers:["Control"]});
  await page.locator(".services-row").nth(1).click({button:"right"});
  const serviceMenu=page.getByRole("menu",{name:"Service actions"});
  await serviceMenu.getByRole("menuitem",{name:"Stop 2 eligible…"}).click();
  const bulkDialog=page.getByRole("dialog",{name:"Bulk service operation"});
  await bulkDialog.waitFor();
  await page.keyboard.press("Escape");
  await bulkDialog.waitFor({state:"hidden"});
  assert.equal(await page.evaluate(()=>window.__servicesTest.operations.length),0,"Cancelled batch must not mutate");
  await page.getByRole("textbox",{name:"Search services"}).fill("Print Spooler 1");
  await page.locator(".services-row").first().click();
  await page.getByRole("button",{name:"Stop",exact:true}).click();
  await page.getByRole("dialog",{name:"Service operation"}).waitFor();
  await page.getByRole("button",{name:"Apply stop"}).click();
  await page.getByRole("dialog",{name:"Service operation"}).waitFor({state:"hidden"});
  assert.equal(await page.evaluate(()=>window.__servicesTest.operations.at(-1).action),"stop");
  assert.equal(await page.locator(".services-row").first().locator(".services-cell-status").textContent(),"Stopped");
  assert.deepEqual(failures,[],"Browser runtime exceptions");
  console.log(JSON.stringify({passed:true,initial,afterColumns:updated,
    rowsAtTop:widthCount,rowsAfterScroll:middle,
    fixtures:fixtures.length,rightClick:true,drag:true,persistence:true,dialog:true,mutation:true,selection:true},null,2));
}finally{await browser?.close();server?.kill();}
