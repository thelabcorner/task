import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";

// Isolated headless preview; no native Windows processes can be modified here.
const url="http://127.0.0.1:1436";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1436","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let available=false;
  for(let i=0;i<100;i++){
    try{if((await fetch(url)).ok){available=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(available,"Task preview unavailable");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({
    executablePath:process.env.TASK_BROWSER_PATH||(existsSync(chrome)?chrome:edge),
    headless:true,args:["--no-first-run","--disable-extensions"],
  });
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.goto(url,{waitUntil:"domcontentloaded"});
  await page.locator(".process-row").first().waitFor();
  const rows=page.locator(".process-row");
  assert(await rows.count()>=6,"Need at least six rendered preview processes");
  const selected=()=>page.locator(".process-row[aria-selected='true']").count();
  const keys=await rows.evaluateAll(nodes=>nodes.slice(0,7).map(n=>n.dataset.process));
  assert.equal(new Set(keys).size,7);
  const byKey=key=>page.locator('.process-row[data-process="'+key+'"]');

  await byKey(keys[0]).click();
  assert.equal(await selected(),1);
  await byKey(keys[2]).click({modifiers:["Control"]});
  assert.equal(await selected(),2,"Ctrl+click adds");
  await byKey(keys[5]).click({modifiers:["Shift"]});
  assert.equal(await selected(),4,"Shift range replaces with 2..5");
  assert.equal(await byKey(keys[0]).getAttribute("aria-selected"),"false");

  await byKey(keys[0]).click({modifiers:["Control","Shift"]});
  assert.equal(await selected(),6,"Ctrl+Shift adds 0..2 to 2..5");
  await byKey(keys[5]).click({modifiers:["Control"]});
  assert.equal(await selected(),5,"Ctrl+click selected toggles it off");
  await byKey(keys[2]).click({button:"right"});
  const bulk=page.getByRole("menu",{name:/Actions for .* selected processes/});
  await bulk.waitFor();
  assert(await bulk.getByRole("menuitem",{name:/Copy selection/}).count()>0);
  assert(await bulk.getByRole("menuitem",{name:/Set priority for selection/}).count()>0);
  assert(await bulk.getByRole("menuitem",{name:/End .* processes/}).count()>0);
  await page.keyboard.press("Escape");
  await bulk.waitFor({state:"hidden"});
  assert.equal(await selected(),5,"Right-click member does not replace selection");

  await byKey(keys[6]).click({button:"right"});
  assert.equal(await selected(),1,"Right-click outside selection selects only that row");
  const single=page.getByRole("menu",{name:/Actions for /});
  await single.waitFor();
  assert.equal(await single.getByRole("menuitem",{name:"Show details"}).count(),1);
  await single.getByRole("menuitem",{name:"Show diagnostic columns"}).click();
  assert.equal(await page.getByRole("complementary",{name:"Selected process details"}).count(),1);
  assert(await page.locator('[data-column-key="virtualMemory"]').count()>0,
    "Diagnostic command expands existing column arrangement");

  const grid=page.locator(".table-minwidth[aria-label='Running processes']");
  await grid.focus();
  await page.keyboard.press("Control+a");
  assert((await selected())>=6,"Ctrl+A selects the displayed roster");
  const foot=await page.locator(".data-panel-foot").innerText();
  assert(foot.includes("selected"));
  await page.getByRole("button",{name:"Clear"}).click();
  assert.equal(await selected(),0,"Clear selection removes all selected rows");
  await byKey(keys[0]).click();
  await byKey(keys[1]).click({modifiers:["Control"]});
  await grid.focus();
  await page.keyboard.press("Escape");
  assert.equal(await selected(),0,"Escape clears multi-selection");
  await byKey(keys[0]).click();
  await byKey(keys[1]).click({modifiers:["Control"]});
  assert.equal(await selected(),2);
  const search=page.getByRole("textbox",{name:"Search processes"});
  await search.fill("pid:"+keys[0].split(":")[0]);
  await page.waitForFunction(() => document.querySelectorAll(".process-row").length===1);
  assert.equal(await selected(),1,"Filtering prunes hidden selected processes");
  await search.fill("");
  await page.waitForFunction(() => document.querySelectorAll(".process-row").length>=6);
  assert.equal(await selected(),1,"Clearing filter never resurrects hidden selections");
  assert.equal(await byKey(keys[0]).getAttribute("aria-selected"),"true");
  await grid.focus();
  await page.keyboard.press("Control+ArrowDown");
  assert.equal(await selected(),1,"Ctrl+Arrow navigation must not toggle additional selections");
  // Dash must use the actual process menu rather than the workspace menu,
  // regardless of any previously selected rows in the Processes tab.
  await page.getByRole("button",{name:"Dash",exact:true}).click();
  const dashRow=page.locator(".dash-row[data-process]").first();
  await dashRow.waitFor();
  const dashKey=await dashRow.getAttribute("data-process");
  await dashRow.click({button:"right"});
  const dashMenu=page.getByRole("menu",{name:/Actions for /});
  await dashMenu.waitFor();
  const dashActions=await dashMenu.locator("[data-desktop-menu-action]").evaluateAll(nodes=>nodes.map(n=>n.dataset.desktopMenuAction));
  assert(dashActions.includes("inspect")&&dashActions.includes("diagnostics")&&dashActions.includes("end-process"));
  assert(await dashMenu.getByRole("menuitem",{name:"End process…"}).isDisabled(),"Synthetic preview cannot terminate processes");
  await page.keyboard.press("Escape");
  await dashMenu.waitFor({state:"hidden"});
  await dashRow.focus();
  await page.keyboard.press("Shift+F10");
  await dashMenu.waitFor();
  await dashMenu.getByRole("menuitem",{name:"Show details"}).click();
  await page.getByRole("complementary",{name:"Selected process details"}).waitFor();
  assert.equal(await byKey(dashKey).getAttribute("aria-selected"),"true");
  await byKey(dashKey).click({button:"right"});
  await single.waitFor();
  const processActions=await single.locator("[data-desktop-menu-action]").evaluateAll(nodes=>nodes.map(n=>n.dataset.desktopMenuAction));
  assert.deepEqual(dashActions,processActions,"Dash and Processes share the same action grammar");
  await page.keyboard.press("Escape");
  assert.deepEqual(errors,[],"No uncaught browser UI exceptions");
  console.log("PASS: Ctrl, Shift, Ctrl+Shift, context preservation, details, Ctrl+A, clear, Escape, filter pruning");
}finally{
  await browser?.close();
  server.kill();
}
