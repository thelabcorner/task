import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Run ONLY on opted-in hosted Windows UI CI. Do not run against the user's local browser.
const url = process.env.TASK_PREVIEW_URL || "http://127.0.0.1:1432";
const server = process.env.TASK_PREVIEW_URL ? null : spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  ...(process.env.TASK_TEST_PRODUCTION === "1" ? ["preview"] : []),
  "--host", "127.0.0.1", "--port", "1432", "--strictPort",
], { stdio: "ignore", windowsHide: true });
let browser;
try {
  let available = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(url)).ok) { available = true; break; } }
    catch { /* server warming up */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!available) throw new Error("Task preview is unavailable");
  const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser = await chromium.launch({
    executablePath: process.env.TASK_BROWSER_PATH || (existsSync(chrome) ? chrome : edge),
    headless: true, args: ["--no-first-run", "--disable-extensions"],
  });
  const errors = [];
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(url, {waitUntil:"domcontentloaded"});
  await page.getByRole("heading",{name:"Processes",exact:true}).waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".process-row").length > 0);

  const headers = page.locator(".process-table-head [data-column-key]");
  const keys = () => headers.evaluateAll(items => items.map(node => node.dataset.columnKey));
  assert.equal(await page.getByRole("button",{name:"Details",exact:true}).count(),0,
    "No redundant Details page; all advanced columns belong to Processes");
  assert.deepEqual(await keys(),["name","pid","cpu","memory"]);
  // Advanced Task Manager metrics are a layout of the SAME Processes grid.
  // No second destination, table model, sampler or selection context.
  await page.getByRole("button",{name:/^Columns/}).click();
  const advancedMenu=page.getByRole("menu",{name:"Process columns"});
  await advancedMenu.getByRole("menuitem",{name:/Show advanced process columns/}).click();
  const advancedKeys=await keys();
  assert.equal(advancedKeys.length,19);
  for(const column of ["threadCount","handleCount","basePriority","sessionId",
    "workingSet","pageFaults","virtualMemory","cycleCpu","cpuTimeMs"]) {
    assert(advancedKeys.includes(column),"Missing integrated advanced field: "+column);
  }
  assert.equal(await page.getByRole("heading",{name:"Processes",exact:true}).count(),1);
  assert.equal(await page.getByRole("button",{name:"Details",exact:true}).count(),0);
  await page.getByRole("button",{name:/^Columns/}).click();
  await advancedMenu.getByRole("menuitem",{name:/Reset to essential columns/}).click();
  assert.deepEqual(await keys(),["name","pid","cpu","memory"]);
  // New 3-way density uses the same virtual grid, not three renderers.
  const density=page.getByRole("button",{name:"Process row density"});
  assert.match(await density.innerText(),/Medium/);
  for (const [name,pitch] of [["Compact",18],["Wide",36],["Medium",30]]) {
    await density.click();
    await page.getByRole("menuitemradio",{name:new RegExp("^"+name)}).click();
    assert.equal(await page.locator(".process-row").first().evaluate(
      row=>row.getBoundingClientRect().height),pitch);
  }
  assert.equal(await page.locator(".table-minwidth").getAttribute("data-process-density"),"medium");

  // Regression: the empty left and right portions of the HEADER STRIP are
  // column-menu surfaces, not the generic Task workspace context menu.
  // These coordinates intentionally fall outside all [data-column-key] cells.
  const tableRect = await page.locator(".table-hscroll").boundingBox();
  const stripRect = await page.locator(".process-table-head").boundingBox();
  const firstRect = await headers.first().boundingBox();
  const lastRect = await headers.last().boundingBox();
  assert(tableRect && stripRect && firstRect && lastRect);
  const headerY = stripRect.y + stripRect.height / 2;
  const menu = page.getByRole("menu",{name:"Process columns"});
  for (const edge of ["left","right"]) {
    // Name's 1fr track may expand after hydration; choose a genuinely empty
    // gutter using current geometry, not an obsolete pre-layout coordinate.
    const currentFirst=await headers.first().boundingBox();
    const currentLast=await headers.last().boundingBox();
    const currentViewport=await page.locator(".table-hscroll").boundingBox();
    assert(currentFirst&&currentLast&&currentViewport);
    const x=edge==="left"?currentFirst.x-3:currentLast.x+currentLast.width+3;
    if(x<currentViewport.x+2||x>=currentViewport.x+currentViewport.width-2)continue;
    await page.mouse.click(x, headerY, {button:"right"});
    await menu.waitFor();
    assert.equal(await page.getByRole("menu",{name:"Task workspace actions"}).count(),0,
      "Wrong menu on " + edge + " header gutter");
    assert.equal(await menu.getByRole("menuitem",{name:"Hide this column"}).count(),0,
      "Blank " + edge + " gutter must not arbitrarily target a column");
    await menu.getByRole("menuitem",{name:"Process performance"}).hover();
    const performance=page.getByRole("menu",{name:"Process performance"});
    assert.equal(await performance.getByRole("menuitemcheckbox",{name:"CPU (time)"}).getAttribute("aria-checked"),"true");
    await page.keyboard.press("Escape"); // return from category
    await page.keyboard.press("Escape"); // dismiss root menu
    await menu.waitFor({state:"hidden"});
  }

  // Native-style right-click checked items (not a diagnostic preset switch).
  await page.locator('[data-column-key="cpu"]').click({button:"right"});
  await menu.waitFor();
  await menu.getByRole("menuitem",{name:"Process memory"}).hover();
  // Essential default intentionally excludes optional total working-set data.
  assert.equal(await page.getByRole("menu",{name:"Process memory"}).getByRole("menuitemcheckbox",{name:"Working set (total)",exact:true}).getAttribute("aria-checked"),"false");
  await menu.getByRole("menuitem",{name:"Process image"}).hover();
  const image=page.getByRole("menu",{name:"Process image"});
  assert.equal(await image.getByRole("menuitemcheckbox",{name:"Image path"}).getAttribute("aria-checked"),"false");
  await image.getByRole("menuitemcheckbox",{name:"Image path"}).click();
  assert.equal(await image.getByRole("menuitemcheckbox",{name:"Image path"}).getAttribute("aria-checked"),"true",
    "Checkbox submenus should remain open for multi-select edits");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  assert.deepEqual(await keys(),["name","pid","cpu","memory","executable"]);
  assert.equal(await page.locator(".process-row").first().locator(".process-cell").count(),5);
  // Shared live-resize contract: compositor/CSS preview without committing
  // React state during pointer motion; one persistent commit on pointerup.
  const pidSizer=page.locator('[data-column-key="pid"] .process-column-resizer');
  const pidBefore=await page.locator('[data-column-key="pid"]').boundingBox();
  const resizeRect=await pidSizer.boundingBox();
  assert(pidBefore&&resizeRect);
  const oldAria=await pidSizer.getAttribute("aria-valuenow");
  await page.mouse.move(resizeRect.x+resizeRect.width/2,resizeRect.y+resizeRect.height/2);
  await page.mouse.down();
  await page.mouse.move(resizeRect.x+resizeRect.width/2+32,
    resizeRect.y+resizeRect.height/2,{steps:8});
  const duringPid=await page.locator('[data-column-key="pid"]').boundingBox();
  assert(duringPid && duringPid.width>=pidBefore.width+24,
    "Processes shared resize did not preview continuously");
  assert.equal(await pidSizer.getAttribute("aria-valuenow"),oldAria,
    "Intermediate pointer motion must not commit React column state");
  await page.mouse.up();
  const afterPid=await page.locator('[data-column-key="pid"]').boundingBox();
  assert(afterPid&&afterPid.width>=pidBefore.width+24);
  assert.equal(Number(await pidSizer.getAttribute("aria-valuenow")),Math.round(afterPid.width));

  // Drag image path into the second slot; data cells MUST move with header slots.
  const source = await page.locator('[data-column-key="executable"]').boundingBox();
  const destination = await page.locator('[data-column-key="pid"]').boundingBox();
  assert(source && destination);
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(destination.x + destination.width / 2 - 4, destination.y + destination.height / 2, {steps:9});
  await page.mouse.up();
  assert.deepEqual(await keys(),["name","executable","pid","cpu","memory"]);
  assert.equal(await page.locator(".process-row").first().locator(".process-cell").nth(1).getAttribute("class"),
    "process-cell process-executable-cell");

  // Keyboard reordering is accessible without a mouse and does not invoke sort.
  await page.locator('[data-column-key="executable"] .column-button').focus();
  await page.keyboard.press("Alt+Shift+ArrowRight");
  assert.deepEqual(await keys(),["name","pid","executable","cpu","memory"]);

  // Toggling the actively sorted column must choose a valid remaining sort key.
  await page.locator('[data-column-key="cpu"]').click();
  await page.locator('[data-column-key="cpu"]').click({button:"right"});
  await menu.getByRole("menuitem",{name:"Process performance"}).hover();
  await page.getByRole("menu",{name:"Process performance"}).getByRole("menuitemcheckbox",{name:"CPU (time)"}).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  assert.deepEqual(await keys(),["name","pid","executable","memory"]);
  assert.equal(await page.getByRole("button",{name:"Sort by CPU (time)"}).count(),0);

  // Column order AND visibility remain durable across reload.
  await page.reload({waitUntil:"domcontentloaded"});
  await page.getByRole("heading",{name:"Processes",exact:true}).waitFor();
  assert.deepEqual(await keys(),["name","pid","executable","memory"]);
  await page.locator(".process-row").first().click();
  await page.locator(".process-row.selected").first().waitFor();
  await page.locator(".process-row").first().click({button:"right"});
  assert.equal(await menu.count(),0,"Row action menu must not be replaced by column menu");
  await page.getByRole("menu",{name:/Actions for /}).waitFor();
  await page.keyboard.press("Escape");

  const stress = await browser.newPage({viewport:{width:1280,height:820}});
  stress.on("pageerror", error => errors.push(error.message));
  await stress.addInitScript(() => {
    localStorage.setItem("task.tree","false");
    localStorage.setItem("task.inspector","false");
    localStorage.setItem("task.visibleColumns", JSON.stringify([
      "memory","name","pid","parentPid","cpu","memoryPercent","executable","startedAt","virtualMemory","readBytesPerSec","writtenBytesPerSec","uptime"
    ]));
  });
  await stress.goto(url + "?processes=20000", {waitUntil:"domcontentloaded"});
  await stress.waitForFunction(() =>
    document.querySelector(".data-panel-foot")?.textContent?.includes("20,000 of 20,000"),
    null,{timeout:20000});
  const initialRows = await stress.locator(".process-row").count();
  assert(initialRows > 0 && initialRows < 80, "Virtual window exceeded row budget");
  await stress.locator(".process-table-scroll").evaluate(node => {node.scrollTop=node.scrollHeight/2;});
  await stress.waitForFunction(() => document.querySelector(".process-table-scroll")?.scrollTop > 10000);
  const scrolledRows = await stress.locator(".process-row").count();
  assert(scrolledRows > 0 && scrolledRows < 80, "Virtual row budget broke while scrolling");
  assert.equal(await stress.locator(".process-table-head [data-column-key]").count(),12);
  // Column management still works after horizontal virtualization/scrolling.
  await stress.locator(".table-horizontal-viewport").evaluate(node => {
    node.scrollLeft = Math.round(node.scrollWidth / 2);
  });
  const overflowHeader = await stress.locator(".process-table-head").boundingBox();
  const overflowViewport = await stress.locator(".table-hscroll").boundingBox();
  assert(overflowHeader && overflowViewport);
  await stress.mouse.click(overflowViewport.x + 3,
    overflowHeader.y + overflowHeader.height / 2, {button:"right"});
  await stress.getByRole("menu",{name:"Process columns"}).waitFor();
  assert.equal(await stress.getByRole("menu",{name:"Task workspace actions"}).count(),0);
  assert.deepEqual(errors,[], "Uncaught browser errors");
  console.log(JSON.stringify({passed:true,initialRows,scrolledRows,columns:12,
    navigation:"merged",visibility:"right-click",reorder:"drag-and-keyboard",preferences:"persisted"},null,2));
} finally {
  await browser?.close();
  server?.kill();
}
