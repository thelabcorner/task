import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const url = process.env.TASK_PERSISTENCE_URL || "http://127.0.0.1:1438";
const child = process.env.TASK_PERSISTENCE_URL ? null : spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  "--host", "127.0.0.1", "--port", "1438", "--strictPort",
], { cwd: process.cwd(), stdio: "ignore", windowsHide: true });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let browser;
try {
  let responding = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(url)).ok) { responding = true; break; } } catch {}
    await sleep(100);
  }
  assert(responding, "isolated Task Vite preview did not start");
  const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser = await chromium.launch({
    executablePath: process.env.TASK_BROWSER_PATH || (existsSync(chrome) ? chrome : edge),
    headless: true, args: ["--no-first-run", "--disable-extensions"],
  });
  const page = await browser.newPage({ viewport: {width:1360,height:850} });
  const errors = [];
  page.on("pageerror", cause => errors.push(String(cause)));
  await page.goto(url, { waitUntil:"domcontentloaded" });
  await page.getByRole("heading", {name:"Processes",exact:true}).waitFor();
  const performanceNav = page.getByRole("button", {name:"Performance",exact:true}).first();
  assert.equal(await performanceNav.locator("svg.lucide-square-activity").count(),1,
    "Performance navigation must use the Windows-style framed heartbeat icon");
  assert.equal(await performanceNav.locator("svg rect").count(),1,
    "Performance heartbeat must include its surrounding square");
  assert.equal(await performanceNav.locator("svg path").count(),1,
    "Performance heartbeat must contain an ECG trace");
  // The shell is an icon-only workstation rail at every viewport, even
  // while the inspector is visible and after hover/focus/navigation.
  for (const width of [1600, 1360, 1100, 1024, 900, 760]) {
    await page.setViewportSize({width,height:850});
    const rail = page.locator(".app-sidebar");
    assert.equal(Math.round((await rail.boundingBox()).width),46,
      "Sidebar must remain compressed at " + width + "px");
    const grid = await page.locator(".app-shell").evaluate(node =>
      getComputedStyle(node).gridTemplateColumns);
    assert(grid.startsWith("46px "),"Workspace grid must reserve exactly 46px: "+grid);
    assert.equal(await rail.locator(".sidebar-item").count(),9,
      "Unified Processes avoids adding a separate Details destination");
    assert.equal(await rail.locator(".sidebar-item-text,.product-name").count(),0,
      "Sidebar must contain no expanded labels");
    const settings = page.getByRole("button",{name:"Settings",exact:true}).first();
    assert(await settings.isVisible(),"Settings must remain accessible at "+width+"px");
    await settings.hover();
    assert.equal(Math.round((await rail.boundingBox()).width),46,
      "Hover must not expand the sidebar");
    assert.equal(await settings.getAttribute("title"),"Settings");
  }
  await page.setViewportSize({width:1360,height:850});

  await page.getByRole("button",{name:"Devices",exact:true}).first().click();
  await page.getByRole("tab",{name:/Network/}).click();
  await page.getByRole("textbox",{name:"Filter devices"}).fill("Ethernet");
  await page.reload({waitUntil:"domcontentloaded"});
  await page.getByRole("heading",{name:"Devices",exact:true}).waitFor();
  assert.equal(await page.getByRole("tab",{name:/Network/}).getAttribute("aria-selected"),"true");
  assert.equal(await page.getByRole("textbox",{name:"Filter devices"}).inputValue(),"Ethernet");

  await page.getByRole("button",{name:"Settings",exact:true}).first().click();
  await page.getByRole("button",{name:"Customize",exact:true}).click();
  // The "Light" button in Customize filters themes; the actual selectable
  // theme card is a different control and is the source of persisted mode.
  await page.locator(".task-theme-card-select[aria-label^=\"Task Light\"]").first().click();
  await page.reload({waitUntil:"domcontentloaded"});
  assert.equal(await page.locator(".toolbar-title").innerText(),"Settings");
  assert.equal(await page.locator("html").getAttribute("data-theme"),"light");

  await page.getByRole("button",{name:"Processes",exact:true}).first().click();
  await page.getByRole("textbox",{name:"Search processes"}).fill("cpu>10%");
  await page.getByRole("button",{name:"Performance",exact:true}).first().click();
  assert.equal(await performanceNav.getAttribute("aria-current"),"page",
    "Performance icon must retain its active navigation state");
  await page.reload({waitUntil:"domcontentloaded"});
  assert.equal(await page.locator(".toolbar-title").innerText(),"Performance");
  assert.equal(await performanceNav.locator("svg.lucide-square-activity").count(),1,
    "Performance heartbeat must survive navigation rehydration");
  await page.getByRole("button",{name:"Processes",exact:true}).first().click();
  assert.equal(await page.getByRole("textbox",{name:"Search processes"}).inputValue(),"cpu>10%");

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("task.workspace.v1") || "null"));
  assert.equal(saved.version,1);
  assert.equal(saved.preferences.theme,"light");
  assert.equal(saved.preferences.devicesTab,"network");
  assert.equal(saved.preferences.devicesQuery,"Ethernet");
  assert.equal(saved.preferences.processQuery,"cpu>10%");
  assert.equal(saved.preferences.view,"processes");
  assert.equal(errors.length,0,"React/runtime errors: "+errors.join("; "));
  console.log("PASS: navigation, per-view subtab, searches, theme, and schema persist through real browser reloads");
} finally {
  await browser?.close();
  child?.kill();
}
