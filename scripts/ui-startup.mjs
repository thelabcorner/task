import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const url = process.env.TASK_PREVIEW_URL || "http://127.0.0.1:1445";
const server = process.env.TASK_PREVIEW_URL ? null : spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  "--host", "127.0.0.1", "--port", "1445", "--strictPort",
], {stdio:"ignore",windowsHide:true});
const fixtures = Array.from({length:process.env.STARTUP_STRESS==="1"?20_000:42},(_,index) => ({
  name: ["Discord","Chrome","Everything","Figma Agent","Docker Desktop","PowerToys"][index%6]+(index>=6?" "+index:""),
  command: [
    '"C:\\Users\\tester\\AppData\\Local\\Discord\\Update.exe" --processStart Discord.exe',
    '"C:\\Program Files\\Google\\Chrome\\chrome.exe" --no-startup-window',
    '"C:\\Program Files\\Everything\\Everything.exe" -startup',
    '"C:\\Users\\tester\\AppData\\Local\\FigmaAgent\\figma_agent.exe"',
  ][index%4],
  location: index%7===0
    ?"C:\\Users\\tester\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"
    :index%4===0?"HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run"
    :"HKU\\S-1-5-21-222\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run",
  user:index%4===0?"SYSTEM":"MACHINE\\tester",
}));
let browser;
try {
  let up=false;
  for(let i=0;i<100;i++){
    try{if((await fetch(url)).ok){up=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(up,"Vite preview did not start");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:process.env.TASK_BROWSER_PATH||
    (existsSync(chrome)?chrome:edge),headless:true,args:["--no-first-run","--disable-extensions"]});
  const page=await browser.newPage({viewport:{width:1600,height:900}});
  const failures=[];
  page.on("pageerror",error=>failures.push(error.message));
  await page.addInitScript(data=>{
    const state={
      refreshes:0,
      iconRequests:[],
      entries:data.map((item,index)=>({...item,id:"fixture-"+index,
        sourceKind:item.location.includes("Startup")?"folder":"registry",
        enabled:true,statusKnown:true,canEdit:true,canDelete:true,canToggle:true,
        detail:"Windows startup"})),
      changes:[],
    };
    window.__TAURI_INTERNALS__={
      invoke:async(command,payload)=>{
        if(command==="get_system_inventory"){
          state.refreshes++;
          return {kind:"startup",capturedAt:Date.now(),elapsedMs:41,status:"ready",message:null,
            truncated:false,entries:state.entries.map(entry=>({...entry}))};
        }
        if(command==="change_startup_entries"){
          state.batches??=[];
          state.batches.push(payload.changes.map(change=>({...change})));
          return payload.changes.map(change=>{
            const entry=state.entries.find(row=>row.id===change.id);
            if(!entry||entry.command!==change.expectedCommand||entry.enabled!==change.expectedEnabled)
              return {id:change.id,error:"Stale operation"};
            if(state.failId===entry.id)return {id:change.id,error:"Access denied (fixture)"};
            if(change.action==="delete")state.entries=state.entries.filter(row=>row.id!==entry.id);
            else entry.enabled=!entry.enabled;
            return {id:change.id,error:null};
          });
        }
        if(command==="change_startup_entry"){
          const change=payload.change;
          state.changes.push({...change});
          const index=state.entries.findIndex(entry=>entry.id===change.id);
          if(change.action==="create"){
            state.entries.push({
              id:"fixture-added-"+state.changes.length,name:change.name,command:change.command,
              location:"HKCU\\\\Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Run",user:"Current user",
              sourceKind:"registry",enabled:true,statusKnown:true,
              canEdit:true,canDelete:true,canToggle:true,detail:"Run",
            });
          } else {
            if(index<0)throw new Error("Item changed; refresh");
            const previous=state.entries[index];
            if(previous.command!==change.expectedCommand ||
              previous.enabled!==change.expectedEnabled)throw new Error("Stale operation");
            if(change.action==="delete")state.entries.splice(index,1);
            if(change.action==="toggle")previous.enabled=!previous.enabled;
            if(change.action==="update"){
              previous.name=change.name;
              previous.command=change.command;
            }
          }
          return null;
        }
        if(command==="get_process_icons"){
          state.iconRequests.push(...payload.paths);
          return payload.paths.filter(path=>path.toLowerCase()==="c:\\apps\\grouplogo.exe")
            .map(path=>({path,dataUrl:"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL6XQAAAABJRU5ErkJggg=="}));
        }
        if(command==="get_process_snapshot_delta")return null;
        if(command==="get_listening_ports_since")return null;
        return null;
      },
    };
    window.__startupTest=state;
  },fixtures);
  await page.goto(url,{waitUntil:"domcontentloaded"});
  await page.getByRole("button",{name:"Startup apps",exact:true}).click();
  await page.locator(".startup-workspace").waitFor();
  const corners=await page.locator(".startup-workspace").evaluate(element=>{
    const style=getComputedStyle(element);
    return [style.borderTopLeftRadius,style.borderTopRightRadius,
      style.borderBottomRightRadius,style.borderBottomLeftRadius];
  });
  assert.deepEqual(corners,["0px","0px","0px","0px"],
    "Docked Startup apps tab must have square workspace corners");
  await page.waitForFunction(()=>document.querySelectorAll(".startup-table-row").length>0);
  const sheet=page.locator(".startup-sheet");
  const grid=page.locator(".startup-table-head");
  const row=page.locator(".startup-table-row").first();
  const geometry=await page.evaluate(()=>{
    const head=document.querySelector(".startup-table-head");
    const row=document.querySelector(".startup-table-row");
    const cols=[...head.children].map(el=>el.getBoundingClientRect());
    const cells=[...row.children].map(el=>el.getBoundingClientRect());
    return {
      headerHeight:head.getBoundingClientRect().height,rowHeight:row.getBoundingClientRect().height,
      headColumns:cols.length,rowColumns:cells.length,
      headWidths:cols.map(el=>Math.round(el.width)),cellWidths:cells.map(el=>Math.round(el.width)),
      headGap:cols.slice(1).map((r,i)=>Math.round(r.left-cols[i].right)),
      cellGap:cells.slice(1).map((r,i)=>Math.round(r.left-cells[i].right)),
      css: getComputedStyle(row).display,
      count:document.querySelectorAll(".startup-table-row").length,
      viewport:document.querySelector(".startup-viewport").getBoundingClientRect().height,
      sheet:document.querySelector(".startup-sheet").getBoundingClientRect().width,
    };
  });
  assert.equal(geometry.headColumns,5);
  assert.equal(geometry.rowColumns,5);
  assert.equal(geometry.rowHeight,38);
  assert.equal(geometry.headerHeight,34);
  assert.equal(geometry.css,"grid");
  assert(geometry.count>0&&geometry.count<70,"Virtual row count must be bounded");
  assert(geometry.headGap.every(n=>Math.abs(n)<=1),"Header columns must have no overlap");
  assert(geometry.cellGap.every(n=>Math.abs(n)<=1),"Row columns must have no overlap");
  assert(geometry.headWidths.every((n,i)=>Math.abs(n-geometry.cellWidths[i])<=1),
    "Header/cell columns are misaligned");
  await page.getByRole("columnheader",{name:/Source/}).click();
  assert.equal(await page.getByRole("columnheader",{name:/Source/}).getAttribute("aria-sort"),"ascending");
  await page.getByRole("columnheader",{name:/Source/}).click();
  assert.equal(await page.getByRole("columnheader",{name:/Source/}).getAttribute("aria-sort"),"descending");
  await page.getByRole("columnheader",{name:/Source/}).click();
  await page.getByRole("button",{name:"Startup source"}).click();
  await page.getByRole("menuitemradio",{name:/Startup folders/}).click();
  await page.waitForTimeout(80);
  assert.equal(Number((await page.locator(".startup-result-count").textContent()).replace(/\D/g,"")),
    fixtures.filter((_,i)=>i%7===0).length,"Folder scope must filter correctly");
  await page.getByRole("button",{name:"Startup source"}).click();
  await page.getByRole("menuitemradio",{name:/All sources/}).click();
  await page.locator(".startup-table-row").first().click();
  await page.locator(".startup-detail").waitFor();
  assert.equal(await page.locator(".startup-detail-fields>div").count(),3);
  await page.getByRole("button",{name:"Add startup"}).click();
  await page.getByRole("dialog",{name:"Add startup entry"}).waitFor();
  assert.equal(await page.getByRole("button",{name:"Add entry"}).isDisabled(),true);
  const addDialog=page.getByRole("dialog",{name:"Add startup entry"});
  await page.keyboard.press("Control+7");
  await page.keyboard.press("Control+k");
  await addDialog.waitFor();
  assert.equal(await page.locator(".services-workspace").count(),0,"Modal must own navigation shortcuts");
  await addDialog.getByRole("button",{name:"Startup entry destination"}).click();
  await page.getByRole("menu",{name:"Startup entry destination"}).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("menu",{name:"Startup entry destination"}).waitFor({state:"hidden"});
  await addDialog.waitFor();
  await addDialog.getByRole("button",{name:"Cancel"}).focus();
  await page.keyboard.press("Tab");
  assert(await addDialog.evaluate(node=>node.contains(document.activeElement)),"Tab escaped modal");
  await page.keyboard.press("Escape");
  await addDialog.waitFor({state:"hidden"});
  await page.waitForFunction(()=>document.activeElement?.textContent?.includes("Add startup"));
  await page.getByRole("button",{name:"Add startup"}).click();
  let modal=page.getByRole("dialog",{name:"Add startup entry"});
  await modal.getByLabel("Application name").fill("QA Startup");
  await modal.getByLabel("Startup command").fill('"C:\\QA\\startup.exe" --background');
   await modal.getByRole("button",{name:"Add entry"}).click();
   await modal.waitFor({state:"hidden"});
    await page.getByRole("combobox",{name:"Search startup apps"}).fill("QA Startup");
  await page.locator(".startup-table-row").first().click();
  await page.locator(".startup-detail").getByRole("button",{name:"Edit"}).click();
  modal=page.getByRole("dialog",{name:"Edit startup entry"});
  await modal.getByLabel("Application name").fill("QA Startup Edited");
  await modal.getByLabel("Startup command").fill('"C:\\QA\\startup.exe" --updated');
  await modal.getByRole("button",{name:"Save changes"}).click();
  await modal.waitFor({state:"hidden"});
  await page.locator(".startup-table-row").first().click();
  await page.locator(".startup-detail").getByRole("button",{name:"Disable"}).click();
  await page.locator(".startup-table-row").first().locator(".startup-state.disabled").waitFor();
  await page.locator(".startup-detail").getByRole("button",{name:"Delete"}).click();
  modal=page.getByRole("dialog",{name:"Delete startup entry"});
  await modal.getByRole("button",{name:"Delete entry"}).click();
  await modal.waitFor({state:"hidden"});
   assert.equal(await page.locator(".startup-table-row").count(),0,"CRUD delete did not remove entry");
   await page.getByRole("combobox",{name:"Search startup apps"}).fill("");
  await page.locator(".startup-table-row").first().click({button:"right"});
   await page.getByRole("menu",{name:/Startup actions for/}).waitFor();
   await page.keyboard.press("Escape");
   // Multi-selection retains the set when opening the context menu on a member.
   const rowList=page.locator(".startup-table-row");
   await rowList.nth(0).click();
   await rowList.nth(1).click({modifiers:["Control"]});
   await rowList.nth(2).click({modifiers:["Shift"]});
   assert.equal(await rowList.locator(".startup-row-check[aria-checked='true']").count(),2);
   await rowList.nth(0).locator(".startup-row-check").click();
   assert.equal(await rowList.locator(".startup-row-check[aria-checked='true']").count(),3);
   await rowList.nth(1).click({button:"right"});
   const bulkMenu=page.getByRole("menu",{name:/Startup actions for selected registrations/});
   await bulkMenu.waitFor();
   await bulkMenu.getByRole("menuitem",{name:"Disable 3 eligible"}).click();
   let bulkDialog=page.getByRole("dialog",{name:"Confirm bulk startup change"});
   await bulkDialog.waitFor();
   assert.equal(await bulkDialog.getByRole("listitem").count(),3);
   const before=await page.evaluate(()=>window.__startupTest.batches?.length??0);
   await bulkDialog.getByRole("button",{name:"Cancel"}).click();
   assert.equal(await page.evaluate(()=>window.__startupTest.batches?.length??0),before);
   const failing=await rowList.nth(1).getAttribute("data-startup-key");
   await page.evaluate(id=>{window.__startupTest.failId=id},failing);
   await page.locator(".startup-bulk-detail").getByRole("button",{name:/Disable/}).click();
   bulkDialog=page.getByRole("dialog",{name:"Confirm bulk startup change"});
   await bulkDialog.getByRole("button",{name:"Disable 3",exact:true}).click();
   const results=page.getByRole("dialog",{name:"Bulk operation results"});
   await results.getByText("1 failed · 2 succeeded").waitFor();
   await results.getByText("Access denied (fixture)").waitFor();
   await results.getByRole("button",{name:"Done"}).click();
   assert.equal(await page.evaluate(()=>window.__startupTest.batches.at(-1).length),3);
   await page.evaluate(()=>{window.__startupTest.failId=null});
   await page.locator(".startup-viewport").focus();
   await page.keyboard.press("Control+a");
   assert.match(await page.locator(".startup-bulk-detail").textContent(),new RegExp(fixtures.length.toLocaleString()+" registrations selected"));
   await page.keyboard.press("Escape");
   // Keyboard access follows the same virtualizer rather than creating 20k tab stops.
  await page.locator(".startup-viewport").focus();
  await page.keyboard.press("End");
  await page.waitForFunction(()=>document.querySelectorAll(".startup-table-row.is-selected").length===1);
  await page.keyboard.press("Home");
  await page.waitForFunction(()=>document.querySelectorAll(".startup-table-row.is-selected").length===1);
  await page.locator(".startup-viewport").evaluate(node=>node.scrollTop=node.scrollHeight/2);
  await page.waitForTimeout(80);
  const mounted=await page.locator(".startup-table-row").count();
  assert(mounted>0&&mounted<70,"Scroll virtual window exceeded DOM budget");
  // A matching app name may represent independent registrations in different
  // Windows accounts. The tree groups them WITHOUT deduplicating or granting
  // dangerous writes on the synthetic parent.
  await page.evaluate(()=>{
    const state=window.__startupTest;
    const common={
      name:"OneDriveSetup",command:"C:\\Windows\\System32\\OneDriveSetup.exe /thfirstsetup",
      location:"HKU\\S-1-5-19\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
      sourceKind:"other",enabled:false,statusKnown:false,
      canEdit:false,canDelete:false,canToggle:false,detail:"WMI discovery",
    };
    state.entries.push({...common,id:"wmi|local-service",user:"NT AUTHORITY\\LOCAL SERVICE"});
    state.entries.push({...common,id:"wmi|network-service",user:"NT AUTHORITY\\NETWORK SERVICE"});
    state.entries.push({...common,id:"logo|registry",name:"GroupLogo",
      command:'"C:\\Apps\\GroupLogo.exe" --autostart',sourceKind:"registry",
      user:"Current user"});
    state.entries.push({...common,id:"logo|scheduled",name:"GroupLogo",
      command:'"C:\\Apps\\Helper.exe" --background',sourceKind:"scheduled",
      user:"Task Scheduler"});
  });
  await page.getByRole("button",{name:"Refresh startup apps"}).click();
   await page.getByRole("combobox",{name:"Search startup apps"}).fill("OneDriveSetup");
  const parent=page.locator(".startup-table-row.is-group");
  await parent.waitFor();
  assert.equal(await parent.getAttribute("aria-expanded"),"true","Filtering must reveal child registrations");
  assert.equal(await page.locator(".startup-table-row.is-child").count(),2);
  assert.equal(await parent.locator(".startup-group-count").textContent(),"2");
  await page.locator(".startup-table-row.is-child").first().click();
  assert.equal(await page.locator(".startup-detail-fields>div").count(),3);
  await parent.click({button:"right"});
  const groupMenu=page.getByRole("menu",{name:/Startup actions for OneDriveSetup/});
  await groupMenu.waitFor();
  assert.equal(await groupMenu.getByRole("menuitem",{name:"Delete startup entry…"}).count(),0);
  assert.equal(await groupMenu.getByRole("menuitem",{name:"Enable startup"}).count(),0);
  await page.keyboard.press("Escape");
  await parent.locator(".process-tree-toggle").click();
  assert.equal(await parent.getAttribute("aria-expanded"),"false","Collapse must hide children during search");
  assert.equal(await page.locator(".startup-table-row.is-child").count(),0);
  await parent.locator(".process-tree-toggle").click();
  assert.equal(await page.locator(".startup-table-row.is-child").count(),2);
  await page.getByRole("button",{name:"Flat startup list"}).click();
  assert.equal(await page.locator(".startup-table-row.is-group").count(),0);
  assert.equal(await page.locator(".startup-table-row").count(),2);
  await page.getByRole("button",{name:"Group startup registrations"}).click();
  assert.equal(await page.locator(".startup-table-row.is-group").count(),1);
   await page.getByRole("combobox",{name:"Search startup apps"}).fill("GroupLogo");
  await page.waitForFunction(()=>document.querySelectorAll(".startup-table-row.is-group .process-app-icon img").length===1);
  const representativeRequests=await page.evaluate(()=>window.__startupTest.iconRequests);
  assert(representativeRequests.some(path=>path.toLowerCase()==="c:\\apps\\grouplogo.exe"),
    "Group must request representative child's real executable icon");
  await page.locator(".startup-table-row.is-group").click();
  await page.locator(".startup-detail[aria-label='Selected startup group'] .process-app-icon img").waitFor();
   await page.getByRole("combobox",{name:"Search startup apps"}).fill("");
   assert.deepEqual(failures,[],"Browser exceptions");
  console.log(JSON.stringify({passed:true,geometry,mounted,filtered:true,sort:true,
    contextMenu:true,selection:true,groupedStartup:true,groupIcons:true,entries:fixtures.length},null,2));
} finally {
  await browser?.close();
  server?.kill();
}
