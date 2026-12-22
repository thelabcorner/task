import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const url = process.env.TASK_PREVIEW_URL || "http://127.0.0.1:17320";
// Run the development server for this test invocation. This avoids an
// orphaned Vite instance and makes the smoke suite reproducible.
const server = process.env.TASK_PREVIEW_URL ? null : spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  "--host", "127.0.0.1", "--port", "17320", "--strictPort",
], { cwd: resolve("."), stdio: "ignore", windowsHide: true });
let available = false;
for (let attempt = 0; attempt < 80; attempt++) {
  try { const response = await fetch(url); if (response.ok) { available = true; break; } }
  catch { /* awaiting server startup */ }
  await new Promise(done => setTimeout(done, 100));
}
if (!available) { server?.kill(); throw new Error("Frontend dev server failed to start at " + url); }
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
// This host's Edge policy exits immediately in headless mode; use Chrome
// for ordinary frontend smoke tests, not as a substitute for native WebView2 certification.
const browserPath = process.env.TASK_BROWSER_PATH || (existsSync(chrome) ? chrome : edge);
const browser = await chromium.launch({
  executablePath: browserPath, headless: true,
  args: ["--no-first-run", "--disable-extensions"],
});
// Shared search appearance: check the actual control in hosted browser tests.
async function assertSearchSurface(input, height, minWidth) {
  await input.waitFor({state:"visible"});
  await input.evaluate(function(el){el.blur();});
  const resting=await input.evaluate(function(el){
    const field=el.parentElement, style=getComputedStyle(field), rect=field.getBoundingClientRect();
    return {height:rect.height,width:rect.width,font:getComputedStyle(el).fontSize,
      icon:field.querySelector("svg")?.getBoundingClientRect().width,border:style.borderTopWidth};
  });
  assert.equal(resting.height,height);
  assert(resting.width>=minWidth,"Search too narrow: "+JSON.stringify(resting));
  assert.equal(resting.font,"12px");
  assert.equal(resting.icon,14);
  assert.equal(resting.border,"1px");
  await input.focus();
  const focus=await input.evaluate(function(el){
    const style=getComputedStyle(el.parentElement);
    return [style.outlineStyle,style.outlineWidth];
  });
  assert.deepEqual(focus,["solid","1px"]);
  await input.evaluate(function(el){el.blur();});
}

const results = {};
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  page.on("pageerror", err => errors.push(err.message));
  // DevServer HMR and browser background requests can keep networkidle false;
  // the test's explicit app assertions are the readiness barrier.
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
  await page.getByRole("heading", { name: "Processes", exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".process-row").length > 0, null, { timeout: 15000 });
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark",
    "First-run appearance must respect Task's dark-first design");
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  const settingsNav = page.getByRole("navigation", { name: "Settings sections" });
  await settingsNav.waitFor();
  assert.equal(await settingsNav.getByRole("button", { name: "Workspace", exact: true })
    .getAttribute("aria-current"), "page", "Settings must open on the General section");
  await page.getByRole("heading", { name: "Workspace", exact: true }).waitFor();
  const generalNav=settingsNav.getByRole("group",{name:"General settings sections"});
  const general=page.locator(".task-general-settings");
  assert.equal(await general.locator(".task-scroll-view").count(),1,"General settings have one content ScrollView");
  assert.equal(await page.locator(".task-settings-rail .task-scroll-view").count(),1,"Settings use a single persistent navigation ScrollView");
  const settingsSearch=page.getByRole("textbox",{name:"Find settings page"});
  await generalNav.getByRole("button",{name:"Collapse General",exact:true}).click();
  assert.equal(await generalNav.getByRole("button",{name:"Workspace",exact:true}).isVisible(),false);
  assert.equal(await generalNav.getByRole("button",{name:"General",exact:true}).getAttribute("aria-current"),"page");
  await generalNav.getByRole("button",{name:"Expand General",exact:true}).click();
  await generalNav.getByRole("button",{name:"Workspace",exact:true}).focus();
  await page.keyboard.press("ArrowDown");
  assert.equal(await generalNav.getByRole("button",{name:"Task Manager replacement",exact:true}).evaluate(el=>el===document.activeElement),true);
  await settingsSearch.fill("mcp pairing");
  assert.equal(await settingsNav.getByRole("button",{name:"Connection",exact:true}).isVisible(),true);
  assert.equal(await settingsNav.getByRole("button",{name:"Workspace",exact:true}).count(),0);
  await settingsSearch.press("Enter");
  await page.getByRole("heading",{name:"Agent access",exact:true}).waitFor();
  await settingsSearch.fill("unmatched page");
  await settingsNav.getByText("No matching settings pages.",{exact:true}).waitFor();
  await settingsSearch.press("Escape");
  assert.equal(await settingsSearch.inputValue(),"");
  await generalNav.getByRole("button",{name:"Workspace",exact:true}).click();
  await general.getByRole("heading",{name:"Workspace",exact:true}).waitFor();
  async function checkSettingsMenu(label,count){
    const trigger=page.getByRole("button",{name:label,exact:true});
    await trigger.focus();
    await trigger.press("ArrowDown");
    const menu=page.getByRole("menu",{name:label,exact:true});
    await menu.waitFor();
    assert.equal(await menu.evaluate(el=>el.parentElement===document.body&&el.classList.contains("task-desktop-menu")),true,"Settings use the real portaled desktop menu");
    assert.equal(await menu.getByRole("menuitemradio").count(),count);
    assert.equal(await menu.locator('[role="menuitemradio"][aria-checked="true"]').count(),1);
    assert.equal(await menu.getByRole("menuitemradio").first().evaluate(el=>el.getBoundingClientRect().height),23);
    assert.equal(await menu.locator('[aria-checked="true"]').evaluate(el=>el===document.activeElement),true);
    await page.keyboard.press("End");
    assert.equal(await menu.getByRole("menuitemradio").last().evaluate(el=>el===document.activeElement),true);
    await page.keyboard.press("Escape");
    await menu.waitFor({state:"detached"});
    await page.waitForFunction(label=>document.activeElement?.getAttribute("aria-label")===label,label);
    await trigger.click();
    await menu.waitFor();
    await trigger.click();
    await menu.waitFor({state:"detached"});
  }
  await checkSettingsMenu("Process row density in settings",3);
  await generalNav.getByRole("button",{name:"Monitoring",exact:true}).click();
  await checkSettingsMenu("Frontend refresh rate",3);
  await generalNav.getByRole("button",{name:"Measurement units",exact:true}).click();
  await checkSettingsMenu("Capacity units",6);
  await checkSettingsMenu("Transfer rate units",6);
  await checkSettingsMenu("Temperature units",3);
  for(const [label,heading] of [["Monitoring","Monitoring"],["Measurement units","Measurement units"],["Keyboard shortcuts","Keyboard shortcuts"],["Task Manager replacement","Task Manager Replacement (opt-in)"],["VirusTotal","VirusTotal · Automatic reputation"],["Workspace","Workspace"]]){
    await generalNav.getByRole("button",{name:label,exact:true}).click();
    await general.getByRole("heading",{name:heading,exact:true}).waitFor();
    assert.equal(await generalNav.getByRole("button",{name:label,exact:true}).getAttribute("aria-current"),"page");
  }
  // Settings now uses aria-current tabs; the old Appearance destination and
  // its Light/Dark buttons were replaced by the Customize theme-card grid.
  await settingsNav.getByRole("button", { name: "Integrations", exact: true }).click();
  await page.getByRole("heading", { name: "Agent access", exact: true }).waitFor();
  const integrations = page.locator(".task-agent-settings");
  assert.equal(await integrations.locator(".task-scroll-view").count(),1,"Integration content uses Task ScrollView");
  const integrationNav = settingsNav.getByRole("group", {name:"Agent integration sections"});
  assert.equal(await integrationNav.getByRole("button",{name:"Connection",exact:true}).getAttribute("aria-current"),"page");
  assert.equal(await page.getByRole("switch",{name:"Allow local MCP agents to connect"}).isDisabled(),true,"Browser preview cannot enable the native bridge");
  assert.equal(await page.getByRole("button",{name:"Copy configuration",exact:true}).isDisabled(),true);
  assert.match(await integrations.locator("pre").innerText(), /copy to include credential/);
  await checkSettingsMenu("MCP client configuration format",3);
  const clientSelector=page.getByRole("button",{name:"MCP client configuration format",exact:true});
  await clientSelector.click();
  await page.getByRole("menu",{name:"MCP client configuration format",exact:true}).getByRole("menuitemradio",{name:"Claude Desktop",exact:true}).click();
  assert.match(await integrations.locator("pre").innerText(), /mcpServers/);
  await clientSelector.click();
  await page.getByRole("menu",{name:"MCP client configuration format",exact:true}).getByRole("menuitemradio",{name:"OpenCode / OpenFork",exact:true}).click();
  await integrationNav.getByRole("button",{name:"Permissions",exact:true}).click();
  await page.getByRole("heading",{name:"Permissions",exact:true}).waitFor();
  assert.equal(await page.getByRole("switch",{name:"Allow agent process management"}).isDisabled(),true);
  await integrationNav.getByRole("button",{name:"Tools",exact:true}).click();
  await page.getByRole("heading",{name:"MCP tools",exact:true}).waitFor();
  assert.equal(await integrations.locator(".task-agent-tool-row").count(),18);
  await page.getByRole("button",{name:"Write",exact:true}).click();
  assert.equal(await integrations.locator(".task-agent-tool-row").count(),4);
  await page.getByRole("textbox",{name:"Search tools"}).fill("affinity");
  assert.equal(await integrations.locator(".task-agent-tool-row").count(),1);
  assert.match(await integrations.locator(".task-agent-tool-row").innerText(),/task_set_process_affinity/);
  await page.getByRole("textbox",{name:"Search tools"}).fill("unmatched");
  await page.getByText("No matching tools",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Clear filters",exact:true}).click();
  assert.equal(await integrations.locator(".task-agent-tool-row").count(),18);
  await integrationNav.getByRole("button",{name:"Activity",exact:true}).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("heading",{name:"Activity",exact:true}).waitFor();
  await page.getByText("Agent access is disabled",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Open connection",exact:false}).click();
  await page.getByRole("heading",{name:"Agent access",exact:true}).waitFor();
  assert.equal(await integrations.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,"Integrations must not overflow its split workspace");
  await settingsNav.getByRole("button", { name: "Customize", exact: true }).click();
  await page.getByRole("heading", { name: "Customize Task", exact: true }).waitFor();
  assert.equal(await page.locator(".task-customize .task-scroll-view").count(),2,"Theme library and inspector use Task ScrollView");
  await assertSearchSurface(page.getByRole("textbox",{name:"Search themes"}),30,160);
  assert.equal(await settingsNav.getByRole("button", { name: "Customize", exact: true })
    .getAttribute("aria-current"), "page");
  const lightTheme = page.getByRole("button", { name: /^Task Light(?:,|$)/ });
  await lightTheme.click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  assert.equal(await lightTheme.getAttribute("aria-pressed"), "true",
    "The selected theme card must expose its pressed state");
  assert.equal(await page.evaluate(() =>
    JSON.parse(localStorage.getItem("task.workspace.v1") || "null")?.preferences?.theme),
    "light", "Theme choice must persist immediately");
  await settingsNav.getByRole("button",{name:"Integrations",exact:true}).click();
  await page.getByRole("heading",{name:"Agent access",exact:true}).waitFor();
  assert.equal(await integrations.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,"Light integrations must not overflow");
  await page.setViewportSize({width:760,height:650});
  assert.equal(await integrations.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,"Compact integrations must not overflow");
  await checkSettingsMenu("MCP client configuration format",3);
  await integrationNav.getByRole("button",{name:"Tools",exact:true}).click();
  assert.equal(await integrations.locator(".task-agent-tool-row").count(),18);
  await page.setViewportSize({width:1440,height:900});
  await settingsNav.getByRole("button", { name: "General", exact: true }).click();
  const settingsDensity = page.getByRole("button",
    { name: "Process row density in settings", exact: true });
  assert.match(await settingsDensity.innerText(), /Medium/, "First-run density must remain Medium");
  await settingsDensity.click();
  await page.getByRole("menu", { name: "Process row density in settings", exact: true })
    .getByRole("menuitemradio", { name: /^Wide/ }).click();
  assert.match(await settingsDensity.innerText(), /Wide/);
  assert.equal(await page.evaluate(() =>
    JSON.parse(localStorage.getItem("task.workspace.v1") || "null")?.preferences?.processDensity),
    "wide", "Density choice must persist immediately");
  await page.getByRole("button", { name: "Processes", exact: true }).first().click();
  await page.waitForFunction(() => document.querySelectorAll(".process-row").length > 0);
  assert.equal(await page.locator(".process-row").first().evaluate(row =>
    row.getBoundingClientRect().height), 36, "Wide density must apply to process rows");
  // Durable preferences must survive a real browser reload, not just React state.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Processes", exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".process-row").length > 0,
    null, { timeout: 15000 });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light",
    "Theme selection must survive a reload");
  assert.equal(await page.locator(".process-row").first().evaluate(row =>
    row.getBoundingClientRect().height), 36, "Wide density must survive a reload");
  // Restore Medium before the remaining table assertions, which assume the
  // original first-run row geometry.
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  await page.getByRole("button", { name: "Process row density in settings", exact: true }).click();
  await page.getByRole("menuitemradio", { name: /^Medium/ }).click();
  await page.getByRole("button", { name: "Processes", exact: false }).first().click();
  await page.waitForFunction(() => document.querySelectorAll(".process-row").length > 0,
    null, { timeout: 15000 });
  // First-run Task now defaults to Process Explorer ancestry; exercise flat
  // search separately before returning to tree mode below.
  const treeButton = page.getByRole("button", { name: "Process tree" });
  if (await treeButton.getAttribute("aria-pressed") === "true") await treeButton.click();
  results.initialRows = await page.locator(".process-row").count();
  assert(results.initialRows > 0 && results.initialRows < 80, "Virtual row budget exceeded: " + results.initialRows);
  assert.equal(await page.locator(".task-scroll-view").count(), 2,
    "The process grid needs separate vertical and horizontal ScrollView overlays");
  assert.equal(await page.locator(".process-table-scroll").evaluate(node =>
    getComputedStyle(node).scrollbarWidth), "none",
    "Never display Chromium's native process-table scrollbar");
  await page.getByRole("scrollbar", { name: "Scroll processes" }).waitFor();
  assert.equal(await page.locator(".process-app-icon").count(), results.initialRows,
    "Each visible process should reserve stable space for its native executable icon");
  results.rowCount = await page.locator(".data-panel-foot").innerText();
  assert(results.rowCount.includes("240"), "Simulated data banner absent");
  const search = page.getByRole("textbox", { name: "Search processes" });
  await assertSearchSurface(search,24,220);
  await search.fill("WebStorm64.exe");
  await page.waitForFunction(() => {
    const names = [...document.querySelectorAll(".process-primary")];
    return names.length > 0 && names.every(node => node.textContent === "WebStorm64.exe");
  }, null, { timeout: 5000 });
  const processNames = await page.locator(".process-primary").allTextContents();
  assert(processNames.length > 0 && processNames.every(n => n === "WebStorm64.exe"));
  await page.waitForFunction(() => document.querySelector('.task-scroll-view[data-axis="vertical"]')?.dataset.overflow === "false");
  assert.equal(await page.getByRole("scrollbar", {name:"Scroll processes"}).getAttribute("tabindex"), "-1",
    "The custom thumb must leave keyboard navigation when filtered rows fit");
  await search.fill("");
  await page.getByRole("button", { name: "Search help" }).click();
  await page.getByRole("button", { name: "CPU above 10%" }).click();
  assert.equal(await search.inputValue(), "cpu>10%");
  await search.fill("");
  await page.getByRole("button", { name: "Search help" }).click();
  await page.getByRole("button", { name: "Row ordering mode" }).click();
  await page.getByRole("menuitemradio", { name: /Every 5 seconds/ }).click();
  assert.equal(await page.getByRole("button", { name: "Row ordering mode" }).getAttribute("aria-expanded"), "false");
  await page.getByRole("button", { name: "Row ordering mode" }).click();
  await page.getByRole("menuitemradio", { name: /Stable/ }).click();
  await search.fill("cpu > 5%");
  await page.waitForFunction(() => {
    const text = document.querySelector(".data-panel-foot")?.textContent ?? "";
    return text.includes("of 240") && !text.includes("240 of 240");
  });
  results.structuredSearchRows = await page.locator(".process-row").count();
  assert(results.structuredSearchRows > 0, "Numeric comparison query returned no matching rows");
  await search.fill("port:3000");
  await page.getByRole("alert").filter({ hasText: "Unsupported field query" }).waitFor();
  await search.fill("");
  const firstBefore = await page.locator(".process-row").first().getAttribute("data-process");
  await page.waitForTimeout(1100);
  const firstAfter = await page.locator(".process-row").first().getAttribute("data-process");
  assert.equal(firstAfter, firstBefore, "Stable order changed without explicit re-rank");
   await page.getByRole("button", { name: "Process tree" }).click();
   await search.fill("explorer.exe");
   const disclosure = page.locator(".process-tree-toggle").first();
   await disclosure.waitFor();
   assert.equal(await disclosure.getAttribute("data-slot"),"button",
     "Tree disclosure must reuse the shared shadcn New York button");
   assert.equal(await disclosure.getAttribute("data-icon-only"),"true");
   assert.equal(await disclosure.getAttribute("aria-expanded"),"true");
   const hitbox = await disclosure.boundingBox();
    assert(hitbox && hitbox.width === 14 && hitbox.height === 14,
      "Tree chevrons must have dense, symmetric 14px targets");
   const styling = await disclosure.evaluate(element => {
     const style = getComputedStyle(element);
     const icon = element.querySelector("svg");
     const iconStyle = icon ? getComputedStyle(icon) : null;
     return {radius:parseFloat(style.borderTopLeftRadius),
       iconWidth:iconStyle?parseFloat(iconStyle.width):0};
   });
   assert(styling.radius >= 3 && styling.radius <= 4,
     "Disclosure uses Task's genuinely compact zinc radius");
    assert.equal(styling.iconWidth,10);
    const treeIconGap = await disclosure.evaluate(element => {
      const indent = element.closest(".process-tree-indent");
      const icon = indent?.nextElementSibling;
      if (!indent || !icon) return null;
      return icon.getBoundingClientRect().left - indent.getBoundingClientRect().right;
    });
    assert(treeIconGap !== null && treeIconGap >= 7,
      "Process icon must have a clearly separated gap after the chevron lane");
   const treeRowsBefore = await page.locator(".process-row").count();
   await disclosure.click();
   await page.waitForFunction(before => document.querySelectorAll(".process-row").length < before, treeRowsBefore);
   results.collapsedTreeVisible = await page.locator(".process-row").count();
   await disclosure.focus();
   await disclosure.press("ArrowRight");
   await page.waitForFunction(before => document.querySelectorAll(".process-row").length > before, results.collapsedTreeVisible);
   assert.equal(await disclosure.getAttribute("aria-expanded"),"true",
     "ArrowRight must expand the focused disclosure, not some selected process");
  await search.fill("");
  await page.getByRole("button", { name: "Process tree" }).click();
  assert.equal(await page.getByRole("button", { name: /Sort by Virtual/ }).count(), 0, "Essential process view should hide diagnostic columns");
  // The former Diagnostics preset was intentionally removed. All settings
  // now use the same native-style checked menu as header right-click.
  // Column selection now uses categorized submenus; keep the menu open
  // during successive toggles rather than targeting obsolete flat labels.
  await page.getByRole("button",{name:/Columns \d+/}).click();
  const columnMenu=page.getByRole("menu",{name:"Process columns"});
  const toggleProcessColumn=async(group,label)=>{
    await columnMenu.getByRole("menuitem",{name:group,exact:true}).click();
    await page.getByRole("menu",{name:group})
      .getByRole("menuitemcheckbox",{name:label,exact:true}).click();
  };
  await toggleProcessColumn("Process memory","Virtual size");
  await toggleProcessColumn("Process I/O","I/O read/s");
  await toggleProcessColumn("Process I/O","I/O write/s");
  await toggleProcessColumn("Process image","Uptime");
  await page.waitForFunction(() => document.querySelectorAll('.process-table-head [aria-label="Sort by Virtual size"]').length === 1,
    null, { timeout: 5000 });
  assert.equal(await page.locator('.process-table-head [aria-label="Sort by Virtual size"]').count(), 1);
  assert.equal(await page.locator(".process-row").first().locator(".process-cell").count(), 8);
  await toggleProcessColumn("Process image","Uptime");
  assert.equal(await page.locator(".process-table-head [role=columnheader]").count(), 7,
    "Column customization must alter header and virtual rows in lockstep");
  await toggleProcessColumn("Process image","Uptime");
  // Column checkboxes intentionally keep cascading submenus open for bulk
  // changes. Explicitly dismiss them before normal table interactions.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await columnMenu.waitFor({state:"hidden"});
  assert.equal(await page.locator(".metric-strip").count(), 0, "Process list must be the primary surface, not dashboard cards");
  assert.equal(await page.locator(".process-table-head .column-total").count(), 4 + 4,
    "Column headers should carry Task Manager-style resource summary structure");
  // Windows Task Manager numeric grammar: percentages and muted labels share
  // the same RIGHT edge. A sort arrow is never part of their layout.
  for (const metric of ["CPU (time)", "Memory (resident)"]) {
    const button = page.getByRole("button", { name: "Sort by " + metric, exact: true });
    const geometry = await button.evaluate(element => {
      const header = element.closest('[role="columnheader"]').getBoundingClientRect();
      const percent = element.querySelector(".column-total").getBoundingClientRect();
      const label = element.querySelector(".column-metric-label").getBoundingClientRect();
      return { percentageGap: header.right - percent.right, labelGap: header.right - label.right };
    });
    assert(geometry.percentageGap >= 5 && geometry.percentageGap <= 14 &&
      geometry.labelGap >= 5 && geometry.labelGap <= 14 &&
      Math.abs(geometry.percentageGap - geometry.labelGap) < 1.1,
      metric + " must be right-aligned independently of its sort glyph: " + JSON.stringify(geometry));
  }
  const processBorders = await page.locator(".process-row").first().evaluate(element => {
    const cells = [...element.querySelectorAll(".process-cell")];
    return {
      horizontal: getComputedStyle(element).borderBottomWidth,
      separators: cells.slice(0, -1).map(cell => getComputedStyle(cell).borderRightWidth),
      last: getComputedStyle(cells.at(-1)).borderRightWidth,
      heatLeft: getComputedStyle(element.querySelector(".resource-heat")).borderLeftWidth,
    };
  });
  assert.equal(processBorders.horizontal, "0px", "Process rows must not have horizontal grid rules");
  assert(processBorders.separators.every(value => value === "1px"),
    "Process grid should retain exactly one vertical divider per column");
  assert.equal(processBorders.last, "0px");
  assert.equal(processBorders.heatLeft, "0px", "Heatmap cells must not double the vertical separators");
  assert.equal(await page.locator(".process-header-trend").count(), 4,
    "CPU, memory and the two measured I/O metrics need independent header graphs");
  assert.equal(await page.locator('.process-header-trend[data-direction="ltr"]').count(), 4,
    "History must run older-left to newest-right inside its dedicated ink lane");
  assert.equal(await page.locator('.process-header-trend[data-scale="relative"]').count(), 4,
    "Header sparklines must depict relative movement without hiding low usage beneath labels");
  const graphState = await page.locator(".process-header-trend").first().evaluate(element => ({
    phase: element.dataset.phase, mask: getComputedStyle(element).maskImage,
  }));
  if (graphState.phase === "scrolling") {
    assert(graphState.mask.includes("linear-gradient") &&
      (graphState.mask.includes("transparent 0%") || graphState.mask.includes("rgba(0, 0, 0, 0) 0%")),
      "Full-history graph should fade its oldest left edge: " + graphState.mask);
  } else {
    assert.equal(graphState.mask, "none",
      "Empty and filling timelines must not hide the first measurements under an edge mask");
  }
  await page.waitForFunction(() => Number(document.querySelector(
    '.process-header-trend[data-metric="cpu"]')?.dataset.sampleCount) >= 2, null, {timeout:5000});
  const cpuHeading = page.getByRole("button", { name: "Sort by CPU (time)", exact: true });
  const cpuCanvas = page.locator('.process-header-trend[data-metric="cpu"]');
  const narrowLayout = await cpuCanvas.getAttribute("data-layout");
  if (await cpuHeading.evaluate(node => node.getBoundingClientRect().width) < 110) {
    assert.equal(narrowLayout, "hidden", "A cramped heading must favor numbers over a squashed trace");
  }
  await cpuHeading.hover();
  await page.getByRole("tooltip").getByText("CPU (time) · Recent activity").waitFor();
  await page.getByRole("tooltip").getByText("Older").waitFor();
  assert(await page.getByRole("tooltip").locator("svg").count() === 1,
    "A complete metric inspection should remain available from narrow columns");
  await page.mouse.move(1, 1);
  await page.getByRole("tooltip").waitFor({state:"hidden"});
  const resizeCPU = page.getByRole("separator", { name: "Resize CPU (time) column" });
  await resizeCPU.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.process-header-trend[data-metric="cpu"]');
    if (!canvas || canvas.dataset.layout !== "clipped" || canvas.clientWidth < 90) return false;
    const ctx = canvas.getContext("2d");
    if (!ctx || canvas.width < 1 || canvas.height < 1) return false;
    return ctx.getImageData(0, 0, canvas.width, canvas.height).data.some(
      (value, index) => index % 4 === 3 && value > 0);
  }, null, {timeout:5000});
  assert.equal(await cpuCanvas.getAttribute("data-phase"), "filling",
    "Startup history must grow from the left before the viewport is full");
  results.expandedCpuTraceWidth = await cpuCanvas.evaluate(node => node.clientWidth);
  results.expandedCpuPitch = await cpuCanvas.getAttribute("data-sample-pitch");
  assert.equal(results.expandedCpuPitch, "3.25",
    "Resizing must crop history, never resize a bitmap horizontally");
  // Regression: the live graph must paint between REAL successive sampler
  // updates while the Processes tab remains mounted. A tab remount is not an
  // acceptable substitute for a continuously operating chart.
  const beforeLive = await cpuCanvas.evaluate(canvas => {
    const original = CanvasRenderingContext2D.prototype.clearRect;
    window.__taskHeaderPaints = 0;
    CanvasRenderingContext2D.prototype.clearRect = function(...args) {
      if (this.canvas === canvas) window.__taskHeaderPaints++;
      return original.apply(this, args);
    };
    window.__taskRestoreHeaderPaints = () => {
      CanvasRenderingContext2D.prototype.clearRect = original;
    };
    return { sampleCount: Number(canvas.dataset.sampleCount), picture: canvas.toDataURL() };
  });
  await page.waitForFunction(count =>
    Number(document.querySelector('.process-header-trend[data-metric="cpu"]')?.dataset.sampleCount) > count,
    beforeLive.sampleCount, { timeout: 5000 });
  await page.waitForTimeout(240);
  const afterLive = await cpuCanvas.evaluate(canvas => ({
    paints: window.__taskHeaderPaints, picture: canvas.toDataURL(),
  }));
  await page.evaluate(() => window.__taskRestoreHeaderPaints());
  assert(afterLive.paints >= 4,
    "Header must animate on a normal sample without switching tabs; observed paints=" + afterLive.paints);
  assert.notEqual(afterLive.picture, beforeLive.picture,
    "Header canvas pixels must change with a live sample without a tab remount");
  results.liveHeaderAnimationPaints = afterLive.paints;
  await mkdir("artifacts", { recursive: true });
  await page.screenshot({ path: resolve("artifacts/task-metric-expanded.png"), fullPage: true });
  await page.keyboard.press("Home");
  assert.equal(await resizeCPU.getAttribute("aria-valuenow"), "91",
    "Reset must restore the accessible default width rather than removing its aria value");
  await page.getByRole("button", { name: "Sort by Memory (resident)", exact: true }).click();
  const memoryAfterSorting = await page.getByRole("button", { name: "Sort by Memory (resident)", exact: true })
    .evaluate(element => {
      const header = element.closest('[role="columnheader"]').getBoundingClientRect();
      const total = element.querySelector(".column-total").getBoundingClientRect();
      const label = element.querySelector(".column-metric-label").getBoundingClientRect();
      return [header.right - total.right, header.right - label.right];
    });
  assert(memoryAfterSorting.every(gap => gap >= 5 && gap <= 14) &&
    Math.abs(memoryAfterSorting[0] - memoryAfterSorting[1]) < 1.1,
    "Active memory sort must not shift the right-aligned total or label");
  await page.locator(".process-row").first().click();
  assert.equal(await page.getByRole("complementary", { name: "Selected process details" }).count(), 1);
  await page.getByRole("tab", { name: "Threads" }).click();
  await page.getByRole("tabpanel", { name: "Threads" }).waitFor();
  await page.getByRole("tab", { name: "DLLs" }).click();
  await page.getByRole("tabpanel", { name: "DLLs" }).waitFor();
  await page.getByRole("tab", { name: "Overview" }).click();
  const resizePID = page.getByRole("separator", { name: "Resize PID column" });
  const columnBefore = await resizePID.evaluate(node => node.closest('[role="columnheader"]').getBoundingClientRect().width);
  await resizePID.focus();
  await page.keyboard.press("ArrowRight");
  const columnAfter = await resizePID.evaluate(node => node.closest('[role="columnheader"]').getBoundingClientRect().width);
  assert(columnAfter >= columnBefore + 7 && columnAfter <= columnBefore + 9,
    "ArrowRight did not resize the column in 8px increments");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("task.columns")).pid), Math.round(columnAfter));
  await page.keyboard.press("Home");
  assert.equal(await resizePID.getAttribute("aria-valuenow"), "69",
    "Home should restore the accessible 69px default column width");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("task.columns")).pid), undefined);
  const separator = page.getByRole("separator", { name: "Resize process inspector" });
  await separator.focus();
  const oldWidth = Number(await separator.getAttribute("aria-valuenow"));
  await page.keyboard.press("ArrowLeft");
  assert.equal(Number(await separator.getAttribute("aria-valuenow")), oldWidth + 12);
  await page.keyboard.press("Home");
  assert.equal(Number(await separator.getAttribute("aria-valuenow")), 266);
  await page.locator(".process-row").first().click({ button: "right" });
  await page.getByRole("menu", { name: /Actions for/ }).waitFor();
  await mkdir("artifacts", { recursive: true });
  await page.screenshot({path: resolve("artifacts/task-context-process-light.png")});
  const processMenu = page.getByRole("menu", { name: /Actions for/ });
   assert.equal(await processMenu.locator(".task-desktop-menu-heading").count(),1,
     "Process menu must include the native application icon and readout context");
  const processMenuStyle = await processMenu.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const row = element.querySelector('.task-desktop-menu-item');
    const icon = row.querySelector('.task-desktop-menu-icon');
    return {radius:parseFloat(style.borderTopLeftRadius),
      rowHeight:parseFloat(getComputedStyle(row).minHeight),
      iconWidth:icon.getBoundingClientRect().width,
      outerPadding:parseFloat(style.paddingTop),
      right:rect.right,bottom:rect.bottom};
  });
  assert(processMenuStyle.radius >= 4 && processMenuStyle.radius <= 8,
    "Compact context menus must be neither pill-shaped nor sharp squares");
   assert(processMenuStyle.rowHeight >= 22 && processMenuStyle.rowHeight <= 24,
     "Native-density context menu rows must stay at ~23px, never revert to oversized 31px rows");
   assert(processMenuStyle.iconWidth <= 20 && processMenuStyle.outerPadding <= 3,
     "Native-density context menus must use compact icon gutters and outer padding");
   assert.equal(await page.locator('.floating-menu,.context-menu-heading').count(),0,
     "Removed legacy context-menu DOM must not reappear");
   await processMenu.getByRole("menuitem",{name:"Copy",exact:true}).focus();
   await page.keyboard.press("ArrowRight");
   const flyout = page.getByRole("menu",{name:"Copy",exact:true});
   await flyout.getByRole("menuitem",{name:"Process ID"}).waitFor();
   const focusedFlyout = await flyout.getByRole("menuitem",{name:"Process ID"})
    .evaluate(node => document.activeElement === node);
  assert(focusedFlyout,"ArrowRight must open and focus the first submenu action");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await flyout.count(),0,"ArrowLeft should close only the submenu");
  assert.equal(await processMenu.count(),1,"Closing submenu must not close parent");
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("menu", { name: /Actions for/ }).count(), 0);
  const keyboardGrid = page.getByRole("grid",{name:"Running processes"});
  await keyboardGrid.focus();
  await page.keyboard.press("Shift+F10");
  await processMenu.waitFor();
  assert(await processMenu.getByRole("menuitem",{name:/End process/}).isDisabled(),
    "Browser-preview menus must never enable native process termination");
  await page.keyboard.press("Escape");
  // Windows bottom/right-screen opening must reposition without clipping.
  const display = await page.evaluate(() => ({width:innerWidth,height:innerHeight}));
  await page.locator(".process-row").first().dispatchEvent("contextmenu",
    { bubbles:true, cancelable:true, clientX:display.width-2, clientY:display.height-2 });
  await processMenu.waitFor();
  const edge = await processMenu.boundingBox();
  assert(edge && edge.x >= 6 && edge.y >= 6
    && edge.x+edge.width <= display.width-6 && edge.y+edge.height <= display.height-6,
    "Context menu must fit inside the current viewport even near its edges");
  await page.keyboard.press("Escape");
  await page.locator(".data-panel-foot").click({button:"right"});
  const workspace = page.getByRole("menu",{name:"Task workspace actions"});
  await workspace.waitFor();
  await page.screenshot({path: resolve("artifacts/task-context-workspace-light.png")});
  await workspace.getByRole("menuitem",{name:"Navigate"}).focus();
  await page.keyboard.press("ArrowRight");
  const navigation = page.getByRole("menu",{name:"Navigate"});
  await navigation.getByRole("menuitemcheckbox",{name:"Startup apps"}).waitFor();
  await page.waitForFunction(() =>
    document.querySelector('.task-desktop-submenu')?.contains(document.activeElement));
  await page.keyboard.press("ArrowLeft");
  await navigation.waitFor({state:"hidden"});
  await workspace.getByRole("menuitem",{name:"Settings"}).click();
  const contextSettingsNav = page.getByRole("navigation", { name: "Settings sections" });
  await contextSettingsNav.waitFor();
  await page.getByRole("heading", { name: "Workspace", exact: true }).waitFor();
  await contextSettingsNav.getByRole("button", { name: "Customize", exact: true }).click();
  await page.getByRole("heading", { name: "Customize Task", exact: true }).waitFor();
  // Choose the dark built-in through the actual theme cards; the retired
  // Appearance page and its Light/Dark buttons no longer exist.
  await page.getByRole("button", { name: /^Task Dark(?:,|$)/ }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await page.getByRole("button", { name: "Processes", exact: true }).first().click();
  await mkdir("artifacts", { recursive: true });
  await page.screenshot({ path: resolve("artifacts/task-dark.png"), fullPage: true });
  await page.getByRole("button", { name: /Switch to light mode/ }).click();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  await page.screenshot({ path: resolve("artifacts/task-light.png"), fullPage: true });
  await page.getByRole("button", { name: "Ports", exact: true }).first().click();
  await page.getByText("Native Windows instrumentation required").waitFor();
  await assertSearchSurface(page.getByRole("textbox",{name:"Search ports"}),28,180);
  assert.equal(await page.locator(".task-port-row").count(), 0,
    "Browser preview must not fabricate TCP listeners");
  await page.getByRole("button", { name: "Processes", exact: true }).first().click();
  await page.getByRole("button", { name: "Performance", exact: false }).first().click();
  // Performance chart and history are code-split React.lazy panels. Their
  // first render is asynchronous; a count() immediately after navigation is
  // a race, not a meaningful correctness test.
  await page.waitForFunction(
    () => document.querySelectorAll("canvas.performance-canvas").length === 1,
    null, { timeout: 10000 },
  );
  const charts = await page.locator("canvas.performance-canvas").count();
  assert.equal(charts, 1);
  results.charts = charts;
  assert.equal(await page.locator(".performance-sparkline").count(), 2,
    "CPU and memory rail entries need independent animated canvases");
  await page.waitForFunction(() => {
    const charts = [...document.querySelectorAll(".performance-sparkline")];
    if (charts.length !== 2 || charts.some(chart =>
      chart.dataset.window !== "observed" || Number(chart.dataset.samples) < 2)) return false;
    // Regression: after real acquisitions the right edge must contain signal
    // ink, not the blank space caused by a left-aligned fixed-pitch trace.
    return charts.every(chart => {
      const context = chart.getContext("2d");
      if (!context || chart.width < 8) return false;
      const {data} = context.getImageData(chart.width - 6,0,6,chart.height);
      for (let i = 3; i < data.length; i += 4) if (data[i] > 8) return true;
      return false;
    });
  },null,{timeout:10000});
  await page.locator(".performance-rail .resource-item").nth(1).click();
  assert.equal(await page.locator(".performance-graph-head h3").innerText(), "Memory utilization");
  await page.locator(".performance-rail .resource-item").nth(0).click();
  assert.equal(await page.locator(".performance-graph-head h3").innerText(), "CPU utilization");
  await page.getByRole("button",{name:"Logical processors",exact:true}).click();
  assert.equal(await page.locator(".performance-graph").getAttribute("data-mode"),"logical");
  assert.equal(await page.locator("canvas.performance-canvas").count(),1,
    "All logical-processor plots must share one renderer, not 24 RAF loops");
  await page.locator("canvas.performance-canvas").click({button:"right"});
  await page.getByRole("menuitemcheckbox",{name:/Overall utilization/}).click();
  assert.equal(await page.locator(".performance-graph").getAttribute("data-mode"),"overall");
  await page.getByRole("button",{name:"90s",exact:true}).click();
  assert(await page.locator(".performance-graph-axis-foot").innerText().then(value=>value.includes("90 seconds")));
  await page.getByRole("button",{name:"Pause history",exact:true}).click();
  assert.equal(await page.getByRole("button",{name:"Resume history",exact:true}).count(),1);
  await page.getByRole("button",{name:"Resume history",exact:true}).click();
  const performanceRail = page.getByRole("complementary", {name:"Performance resources"});
  const resourceSearch = performanceRail.getByRole("textbox", {name:"Filter performance resources"});
  await assertSearchSurface(resourceSearch,24,100);
  await resourceSearch.fill("memory");
  await performanceRail.getByRole("button", {name:/^Memory/}).waitFor();
  assert.equal(await performanceRail.locator(".resource-item").count(), 1);
  await resourceSearch.press("Home");
  assert.equal(await resourceSearch.inputValue(), "memory");
  await resourceSearch.press("Escape");
  assert.equal(await resourceSearch.inputValue(), "");
  await performanceRail.getByRole("button", {name:"Resource category"}).click();
  await page.getByRole("menu",{name:"Resource category"}).getByRole("menuitemradio", {name:"Memory"}).click();
  await resourceSearch.fill("no matching resource");
  await performanceRail.getByText("No matching resources", {exact:true}).waitFor();
  await performanceRail.getByRole("button", {name:"Clear filters"}).click();
  assert(await resourceSearch.evaluate(element => element === document.activeElement));
  await performanceRail.getByRole("button", {name:/^CPU/}).waitFor();
  await performanceRail.getByRole("button", {name:/^Memory/}).click();
  await page.screenshot({path:resolve("artifacts/task-performance-light.png"),fullPage:true});
  await page.getByRole("button", {name:/Switch to dark mode/}).click();
  await page.screenshot({path:resolve("artifacts/task-performance-dark.png"),fullPage:true});
  await page.getByRole("button", {name:/Switch to light mode/}).click();
  // Flight Recorder now owns historical process attribution on its separate
  // workspace; the Performance graph no longer renders the old history panel.
  assert.equal(await page.getByTestId("history-native-only").count(), 0,
    "Performance must not recreate the retired inline history panel");
  await page.keyboard.press("Control+k");
  await search.waitFor({ state: "visible" });
  assert(await search.evaluate(element => document.activeElement === element),
    "Ctrl K must focus search even when invoked from Performance");
  await search.press("Escape");
  await page.keyboard.press("Control+3");
  await page.getByRole("button", { name: "Ports", exact: true }).first().waitFor();
  assert.equal(await page.getByRole("heading", { name: "Detailed processes" }).count(), 0,
    "Obsolete Detailed processes heading must not replace the new flat Details workspace");
  await page.keyboard.press("Control+1");
  await page.getByRole("heading", { name: "Processes", exact: true }).waitFor();
  await page.getByRole("button", { name: "Processes", exact: false }).first().click();
  await page.locator(".process-table-scroll").evaluate(element => { element.scrollTop = element.scrollHeight; });
  await page.waitForTimeout(100);
  results.scrolledRows = await page.locator(".process-row").count();
  assert(results.scrolledRows < 80, "Virtualized DOM budget broke after scrolling");
  await page.setViewportSize({ width: 1050, height: 760 });
  results.viewportOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert(results.viewportOverflow <= 0, "Unexpected document horizontal overflow");
  await page.setViewportSize({ width: 680, height: 760 });
  await page.waitForFunction(() => document.querySelector('.task-scroll-view[data-axis="horizontal"]')?.dataset.overflow === "true");
  const hThumb = page.getByRole("scrollbar", { name: "Scroll process columns" });
  await hThumb.focus();
  await page.keyboard.press("End");
  results.horizontalScroll = await page.locator(".table-horizontal-viewport").evaluate(element => element.scrollLeft);
  assert(results.horizontalScroll > 0, "Horizontal ScrollView keyboard navigation must scroll developer columns");
  await page.keyboard.press("Home");
  assert.equal(await page.locator(".table-horizontal-viewport").evaluate(element => element.scrollLeft), 0);
  await page.setViewportSize({ width: 1050, height: 760 });
  const stressPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  // 20k flat-grid viewport benchmark is distinct from the deep-ancestry
  // correctness test and must not infer process visibility from tree roots.
  await stressPage.addInitScript(() => {
    localStorage.setItem("task.tree", "false");
    localStorage.setItem("task.inspector", "false");
  });
  stressPage.on("pageerror", err => errors.push(err.message));
  const stressStarted = performance.now();
  await stressPage.goto(url + "?processes=20000", { waitUntil: "domcontentloaded", timeout: 20000 });
  await stressPage.waitForFunction(() => document.querySelector(".data-panel-foot")?.textContent?.includes("20,000 of 20,000"), null, { timeout: 20000 });
  results.stressMountMs = Math.round(performance.now() - stressStarted);
  results.stressVirtualRows = await stressPage.locator(".process-row").count();
  assert(results.stressVirtualRows > 0 && results.stressVirtualRows < 80,
    "20,000-row stress mode rendered excessive DOM rows: " + results.stressVirtualRows);
  // ScrollView and virtualizer share the browser's native scrolling surface;
  // the scrollbar's handle itself must not trigger React tree rendering.
  await stressPage.waitForFunction(() => document.querySelector('.task-scroll-view[data-axis="vertical"]')?.dataset.overflow === "true");
  const scrollHandle = stressPage.getByRole("scrollbar", { name: "Scroll processes" });
  const nativeScroll = stressPage.locator(".process-table-scroll");
  const stressStartTop = await nativeScroll.evaluate(node => node.scrollTop);
  assert.equal(stressStartTop, 0);
  await nativeScroll.hover({ position: {x: 120, y: 120} });
  await stressPage.mouse.wheel(0, 540);
  await stressPage.waitForFunction(() => document.querySelector(".process-table-scroll")?.scrollTop > 100);
  results.nativeWheelScroll = await nativeScroll.evaluate(node => node.scrollTop);
  await nativeScroll.evaluate(node => { node.scrollTop = 0; });
  await stressPage.waitForFunction(() => document.querySelector(".process-table-scroll")?.scrollTop === 0);
  const thumbBox = await scrollHandle.boundingBox();
  assert(thumbBox && thumbBox.height >= 32, "ScrollView must expose an accessible ≥32px thumb");
  await stressPage.locator(".table-vertical-scroll").hover();
  await stressPage.mouse.move(thumbBox.x + thumbBox.width/2, thumbBox.y + thumbBox.height/2);
  await stressPage.mouse.down();
  await stressPage.mouse.move(thumbBox.x + thumbBox.width/2, thumbBox.y + 230, {steps: 12});
  await stressPage.mouse.up();
  await stressPage.waitForFunction(() => document.querySelector(".process-table-scroll")?.scrollTop > 10000);
  results.stressThumbScrollTop = await nativeScroll.evaluate(node => node.scrollTop);
  assert((await stressPage.locator(".process-row").count()) < 80,
    "Thumb drag must retain the row virtualization budget at 20,000 processes");
  await scrollHandle.focus();
  await stressPage.keyboard.press("End");
  await stressPage.waitForFunction(() => {
    const node = document.querySelector(".process-table-scroll");
    return node && Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop) < 2;
  });
  await stressPage.keyboard.press("Home");
  await stressPage.waitForFunction(() => document.querySelector(".process-table-scroll")?.scrollTop === 0);
  results.stressScrollRestored = true;
  const processGrid = stressPage.getByRole("grid", { name: "Running processes" });
  await processGrid.focus();
  await stressPage.keyboard.press("End");
  await stressPage.waitForFunction(() => {
    const node = document.querySelector(".process-table-scroll");
    return node && Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop) < 2;
  });
  await stressPage.waitForFunction(() => document.querySelector(
    '[aria-label="Running processes"]')?.getAttribute("aria-activedescendant")?.startsWith("process-row-"),
  null, { timeout: 5000 });
  results.keyboardSelectedLast = await processGrid.getAttribute("aria-activedescendant");
  assert(results.keyboardSelectedLast?.startsWith("process-row-"),
    "Native grid keyboard navigation must select the last virtualized process");
  await stressPage.keyboard.press("Home");
  await stressPage.waitForFunction(() => document.querySelector(".process-table-scroll")?.scrollTop === 0);
  // Observational animation benchmark (not native WebView2 certification):
  // 120 compositor-aligned scroll steps through 20k rows. Never claim a hard
  // 60fps guarantee from headless Chrome. Bound the DOM and record tails.
  results.stressScrollFrames = await stressPage.evaluate(async () => {
    const element = document.querySelector(".process-table-scroll");
    const maxScroll = element.scrollHeight - element.clientHeight;
    const frames = [];
    let previous = 0;
    let maximumMounted = 0;
    const longtasks = [];
    const longTaskObserver = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) longtasks.push(entry.duration);
    });
    try { longTaskObserver.observe({ type: "longtask", buffered: false }); } catch { /* unsupported */ }
    await new Promise(resolve => {
      let frame = 0;
      const step = now => {
        if (previous) frames.push(now - previous);
        previous = now;
        element.scrollTop = Math.round(maxScroll * frame / 119);
        if (frame % 8 === 0) maximumMounted = Math.max(maximumMounted,
          document.querySelectorAll(".process-row").length);
        if (++frame < 120) requestAnimationFrame(step);
        else requestAnimationFrame(resolve);
      };
      requestAnimationFrame(step);
    });
    longTaskObserver.disconnect();
    const ranked = frames.toSorted((a, b) => a - b);
    const percentile = fraction => Math.round(ranked[Math.min(ranked.length - 1,
      Math.floor((ranked.length - 1) * fraction))] * 100) / 100;
    return {
      frameCount: frames.length,
      p50Ms: percentile(.5), p95Ms: percentile(.95), p99Ms: percentile(.99),
      longTasks: longtasks.length, maxMounted: maximumMounted,
    };
  });
  assert(results.stressScrollFrames.maxMounted < 80,
    "Repeated full-list scrolling mounted too many DOM rows");
  assert.equal(results.stressScrollFrames.frameCount, 119,
    "Expected 120 independent scroll frames");
  await nativeScroll.evaluate(node => { node.scrollTop = 0; });
  const searchStarted = performance.now();
  await stressPage.getByRole("textbox", { name: "Search processes" }).fill("260607");
  await stressPage.waitForFunction(() => document.querySelector(".data-panel-foot")?.textContent?.includes("1 of 20,000"), null, { timeout: 20000 });
  results.stressSearchMs = Math.round(performance.now() - searchStarted);
  await stressPage.close();
  // Exercise the real icon/diagnostics React integration with a strictly
  // local synthetic IPC boundary. The actual Shell PNG is separately tested
  // on Windows in process_icons.rs; this checks rendering and viewport demand.
  const nativePage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  nativePage.on("pageerror", err => errors.push(err.message));
  await nativePage.addInitScript(() => {
    localStorage.setItem("task.columns", JSON.stringify({ cpu: 140 }));
    window.__taskTestSequence = 1;
    const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFUlEQVR42mP0mvngPwMDAwMTAxQAACnCAsZ6lUdBAAAAAElFTkSuQmCC";
    const rows = [
      { pid: 1800, name: "explorer.exe", parentPid: null, startedAt: 1760000000,
        executable: "C:\\Windows\\explorer.exe", cpu: 1.2, memory: 21_000_000,
        virtualMemory: 91_000_000, readBytesPerSec: 100, writtenBytesPerSec: 900 },
      { pid: 1880, name: "chrome.exe", parentPid: 1800, startedAt: 1760000002,
        executable: "C:\\Program Files\\Google\\Chrome\\chrome.exe", cpu: 4.1,
        memory: 92_000_000, virtualMemory: 198_000_000, readBytesPerSec: 250, writtenBytesPerSec: 250 },
    ];
    const snapshot = { sequence: 1, capturedAt: Date.now(), durationMs: 3, logicalCpus: 24,
      cpu: 8, totalMemory: 128 * 1024 ** 3, usedMemory: 19 * 1024 ** 3,
      processCount: rows.length, rows, readBytesPerSec: 500, writtenBytesPerSec: 250 };
    const ports = { sequence: 1, capturedAt: Date.now(), durationMs: 7, error: null,
      entries: [
        { pid: 1800, port: 5173, startedAt: 1760000000, bindings: ["127.0.0.1"],
          http: { state: "html", url: "http://127.0.0.1:5173/", status: 200,
            contentType: "text/html", title: "Local Dev App" } },
        { pid: 1880, port: 1420, startedAt: 1760000002, bindings: ["0.0.0.0"],
          http: { state: "http", url: "http://127.0.0.1:1420/", status: 404,
            contentType: "application/json", title: null } },
        { pid: 1880, port: 9999, startedAt: 1760000001, bindings: ["0.0.0.0"],
          http: { state: "html", url: "http://127.0.0.1:9999/", status: 200,
            contentType: "text/html", title: "Stale PID Service" } },
      ],
    };
    window.__taskIconCalls = [];
    window.__taskOpenedPorts = [];
    window.__taskReputationCalls = [];
    window.__taskPriorityCalls = [];
    window.__taskExplorerCalls = [];
    window.__taskMockPriority = "normal";
    window.__TAURI_INTERNALS__ = {
      invoke: async (command, args = {}) => {
        switch (command) {
          case "get_process_snapshot_delta": return args.sequence < window.__taskTestSequence
            ? { kind:"full",data:{ ...snapshot, sequence: window.__taskTestSequence,
                capturedAt: Date.now(), cpu: 8 + window.__taskTestSequence }} : null;
          case "get_snapshot_since": return args.sequence < window.__taskTestSequence
            ? { ...snapshot, sequence: window.__taskTestSequence,
                capturedAt: Date.now(), cpu: 8 + window.__taskTestSequence } : null;
          case "get_graph_history_since": return args.sequence < 1 ? [{
            sequence: 1, capturedAt: Date.now(), cpu: 9,
            usedMemory: 19 * 1024 ** 3, totalMemory: 128 * 1024 ** 3,
            readBytesPerSec: 500, writtenBytesPerSec: 250,
            logicalCpuUsage: Array.from({ length: 24 }, () => 9),
          }] : [];
          case "get_port_snapshot_since": return args.sequence < 1 ? ports : null;
          case "open_local_port": window.__taskOpenedPorts.push(args); return null;
          case "audit_portgarden_census": return {
            elapsedMs: 1280, fastCensusMs: 4, nativeEndpoints: 3,
            portgardenEndpoints: 3, commonEndpoints: 3,
            onlyNative: [], onlyPortgarden: [], truncated: false,
            caution: "These are temporally distinct reads.",
          };
          case "get_process_icons":
            window.__taskIconCalls.push(args.paths);
            return args.paths.map(path => ({ path, dataUrl: image }));
          case "get_process_identity":
            return "133700000000000000";
          case "get_process_priority":
            return {creationTicks:"133700000000000000",priorityClass:window.__taskMockPriority};
          case "set_process_priority_exact":
            if(args.creationTicks!=="133700000000000000"||
              args.expectedClass!==window.__taskMockPriority)
              throw new Error("Stale process priority or creation identity");
            window.__taskPriorityCalls.push(args);
            window.__taskMockPriority=args.nextClass;
            return null;
          case "reveal_process_executable":
            window.__taskExplorerCalls.push(args);
            if(args.creationTicks!=="133700000000000000")throw new Error("Stale identity");
            return "C:\\Windows\\explorer.exe";
          case "get_process_diagnostics":
            return { pid: args.pid, creationTicks: "133700000000000000",
              handleCount: 82, priorityClass: 32,
              threads: [{ id: 1901, basePriority: 8 }],
              modules: [{ name: "kernel32.dll", path: "C:\\Windows\\System32\\kernel32.dll",
                sizeBytes: 1454080, baseAddress: "0x7FFC00000000" }],
              threadEnumerationAvailable: true, moduleEnumerationAvailable: true,
              threadsTruncated: false, modulesTruncated: false };
          case "get_process_metadata":
            return { pid: args.pid, creationTicks: "133700000000000000",
              executablePath: "C:\\Windows\\explorer.exe",
              commandLine: '"C:\\Windows\\explorer.exe" /factory',
              commandLineTruncated: false, commandLineNote: null,
              companyName: "Example Company", fileDescription: "Windows shell",
              productName: "Explorer", fileVersion: "10.0.1234",
              productVersion: "10.0", originalFilename: "EXPLORER.EXE",
              publisherVerified: false, commandLineSource: "Windows WMI",
              versionSource: "VERSIONINFO resource" };
          case "hash_process_image": return {
            sha256: "a".repeat(64), fileSizeBytes: 2_000_000,
            executablePath: "C:\\Windows\\explorer.exe", fileMayHaveChanged: false,
          };
           case "lookup_virustotal_file":
           case "lookup_virustotal_process":
             window.__taskReputationCalls.push({pid: args.pid ?? null, keyPresent: !!args.apiKey});
             return { sha256: args.sha256 ?? "a".repeat(64), found: true, malicious: 2,
              suspicious: 1, harmless: 63, undetected: 7,
              engineTotal: 73,
              lastAnalysisDate: 1760000000, permalink: "https://www.virustotal.com/gui/file/" + (args.sha256 ?? "a".repeat(64)) };
          case "open_virustotal_file":
            window.__taskReputationCalls.push({sha256: args.sha256, opened: true}); return null;
          case "get_system_inventory":
            return { kind: args.kind, status: "ready", message: null, truncated: false,
              capturedAt: Date.now(), elapsedMs: 15, entries: args.kind === "services"
                ? [{ name: "DemoSvc", displayName: "Demo Service",
                  description: "Native mock service", state: "Running", startMode: "Auto",
                  processId: 1880, executable: "C:\\Demo\\service.exe", canStop: false }]
                : [{ name: "Demo Launcher", command: '"C:\\Demo\\launcher.exe" --startup',
                  location: "HKCU\\Run", user: "Test User" }] };
           case "get_device_snapshot_since":
             if ((args?.sequence ?? 0) >= 1) return null;
             // Fall through to the same native fixture for a changed generation.
           case "get_device_snapshot":
            return { sequence: 1, capturedAt: Date.now(), durationMs: 2,
               disks: [{ mountPoint: "C:\\", name: "System", fileSystem: "NTFS",
                 kind: "SSD", totalBytes: 500e9, usedBytes: 200e9,
                 availableBytes: 300e9, throughputReadBytesPerSec: null,
                 throughputWriteBytesPerSec: null, throughputStatus: "Unavailable" },
                 {mountPoint:"D:\\", name:"Data",fileSystem:"NTFS",kind:"SSD",
                 totalBytes:250e9,usedBytes:125e9,availableBytes:125e9,
                 throughputReadBytesPerSec:null,throughputWriteBytesPerSec:null,
                 throughputStatus:"Unavailable"}],
              networkAdapters: [{ name: "Ethernet", macAddress: "00:11:22:33:44:55",
                receiveBytesPerSec: 8000, transmitBytesPerSec: 10000,
                totalReceiveBytes: 120e6, totalTransmitBytes: 45e6 }],
              gpu: { available: false, unavailableReason: "No driver telemetry" } };
          case "get_physical_disk_snapshot_since":
            return args.sequence < 1 ? { sequence: 1, capturedAt: Date.now(),
              status: "ready", source: "Windows PDH · PhysicalDisk",
              durationMs: 3, message: null,
               disks: [{instance: "0 C: D:",diskIndex: 0,
                 model:"Mock Samsung SSD",mediaType:"SSD",busType:"SATA",
                 volumeLetters:["C:","D:"],volumeMappingSource:"windows-ioctl",
                 readBytesPerSec: 12e6,writeBytesPerSec: 4e6,
                 activePercent: 12.5,averageQueueLength: .8,
                 volumes:[{letter:"C:",readBytesPerSec:5e6,writeBytesPerSec:2e6,
                   activePercent:8.2,averageResponseMs:.25},
                   {letter:"D:",readBytesPerSec:1e6,writeBytesPerSec:1e6,
                   activePercent:3.8,averageResponseMs:.5}]},
                 {instance:"1 E:",diskIndex: 1,
                   model:"Mock External Disk",volumeLetters:["E:"],volumeMappingSource:"pdh-instance",
                   readBytesPerSec: 0,writeBytesPerSec: 250e3,
                   activePercent: 1.2,averageQueueLength: .01,
                   volumes:[{letter:"E:",readBytesPerSec:0,writeBytesPerSec:250e3,
                     activePercent:1.2,averageResponseMs:.05}]}] } : null;
          // The renderer consumes the plural delta IPC (Vec<Snapshot>) since
          // the GPU/hardware samplers started replaying multiple generations;
          // the singular commands remain registered natively but are unused
          // by the frontend.
          case "get_hardware_snapshots_since":
            return args.sequence < 1 ? [{ sequence: 1, capturedAt: Date.now(),
              source: "OpenHardwareMonitor WMI", status: "ready", message: null,
              sensors: [{ id: "/amdcpu/0/temperature/1", parent: "/amdcpu/0",
                name: "CPU Package", kind: "Temperature", unit: "°C", value: 55.5 }] }] : [];
          case "get_gpu_snapshots_since":
            return args.sequence < 1 ? [{ sequence: 1, capturedAt: Date.now(),
              source: "NVIDIA NVML", status: "ready", message: null, durationMs: 2,
              devices: [{ index: 0, name: "NVIDIA GeForce RTX 2060",
                uuid: "GPU-MOCK-TEST-RTX2060",
                utilizationPercent: 24, memoryControllerPercent: 8,
                memoryUsedBytes: 3 * 1024 ** 3, memoryTotalBytes: 6 * 1024 ** 3,
                temperatureCelsius: 42, fanPercent: 24, powerWatts: 36.5 }] }] : [];
          case "get_wddm_gpu_snapshot_since": return null;
          default: throw new Error("Unexpected native smoke command: " + command);
        }
      },
    };
  });
  await nativePage.goto(url, { waitUntil: "domcontentloaded" });
  const startupCpu = nativePage.locator('.process-header-trend[data-metric="cpu"]');
  await nativePage.waitForFunction(() => {
    const canvas = document.querySelector('.process-header-trend[data-metric="cpu"]');
    return canvas?.dataset.sampleCount === "1" && canvas.dataset.phase === "filling"
      && canvas.dataset.layout === "clipped" && canvas.clientWidth >= 32;
  }, null, { timeout: 15000 });
  const firstPaint = await startupCpu.evaluate(canvas => {
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const highAlphaByColumn = [];
    for (let x = 0; x < pixels.width; x++) {
      let strong = 0;
      for (let y = 0; y < pixels.height; y++) {
        if (pixels.data[(y * pixels.width + x) * 4 + 3] > 75) strong++;
      }
      if (strong) highAlphaByColumn.push(x);
    }
    return { width: canvas.width, columns: highAlphaByColumn,
      mask: getComputedStyle(canvas).maskImage, picture: canvas.toDataURL() };
  });
  assert(firstPaint.columns.length > 0 && Math.max(...firstPaint.columns) < firstPaint.width / 3,
    "First measured dot must appear at the left edge, not immediately at the right");
  assert.equal(firstPaint.mask, "none", "Startup fade must not hide leftmost samples");
  await nativePage.evaluate(() => { window.__taskTestSequence = 2; });
  await nativePage.getByRole("button", { name: "Refresh", exact: true }).click();
  await nativePage.waitForFunction(() => document.querySelector(
    '.process-header-trend[data-metric="cpu"]')?.dataset.sampleCount === "2");
  await nativePage.waitForTimeout(500);
  const secondPaint = await startupCpu.evaluate(canvas => ({
    phase: canvas.dataset.phase, picture: canvas.toDataURL(),
  }));
  assert.equal(secondPaint.phase, "filling");
  assert.notEqual(secondPaint.picture, firstPaint.picture,
    "Second native-IPC sample must extend the same mounted graph, not require navigation");
  await nativePage.evaluate(() => { window.__taskTestSequence = 3; });
  await nativePage.getByRole("button", { name: "Refresh", exact: true }).click();
  await nativePage.waitForFunction(() => document.querySelector(
    '.process-header-trend[data-metric="cpu"]')?.dataset.sampleCount === "3");
  results.progressiveStartupSamples = Number(await startupCpu.getAttribute("data-sample-count"));
  const startupCapacity = await startupCpu.evaluate(canvas =>
    Math.floor((canvas.clientWidth - 4) / 3.25) + 1);
  assert(startupCapacity >= 3 && startupCapacity < 80,
    "Mock-native trace must have a finite, small visible history window");
  for (let sequence = 4; sequence <= startupCapacity + 1; sequence++) {
    await nativePage.evaluate(next => { window.__taskTestSequence = next; }, sequence);
    await nativePage.getByRole("button", { name: "Refresh", exact: true }).click();
    await nativePage.waitForFunction(next =>
      Number(document.querySelector('.process-header-trend[data-metric="cpu"]')?.dataset.sampleCount) === next,
    sequence, { timeout: 4000 });
  }
  const rollingState = await startupCpu.evaluate(canvas => ({
    phase: canvas.dataset.phase, mask: getComputedStyle(canvas).maskImage,
    count: Number(canvas.dataset.sampleCount),
  }));
  assert.equal(rollingState.phase, "scrolling",
    "Only a full viewport may switch from left-anchored acquisition to scrolling");
  assert(rollingState.mask.includes("gradient"),
    "Left-edge crop fade returns once the viewport begins scrolling");
  results.startupHistoryCapacity = startupCapacity;
  await nativePage.waitForFunction(() => document.querySelectorAll(".process-app-icon img").length >= 2,
    null, { timeout: 15000 });
  results.nativeIconImages = await nativePage.locator(".process-row .process-app-icon img").count();
  assert.equal(results.nativeIconImages, 2, "Visible mock-native processes must display loaded PNG icons");
  // Port status is already determined by the native, identity-verified
  // Port Garden snapshot. Only state=html earns the green browser indicator.
  const htmlOwner = nativePage.locator("#process-row-1800-1760000000");
  const httpOnlyOwner = nativePage.locator("#process-row-1880-1760000002");
  await htmlOwner.locator(".process-html-badge").waitFor();
  assert.equal(await htmlOwner.locator(".process-html-badge").count(), 1);
  assert.equal((await htmlOwner.locator(".process-port-badge").innerText()).trim(), ":5173");
  assert.match(await htmlOwner.locator(".process-port-badge").getAttribute("aria-label"), /HTML detected on port 5173/);
  assert.equal(await httpOnlyOwner.locator(".process-html-badge").count(), 0,
    "Plain HTTP and a reused PID's unrelated HTML port must not generate an HTML badge");
  assert.equal((await httpOnlyOwner.locator(".process-port-badge").innerText()).trim(), ":1420");
  // The green browser icon and the number badge both open the verified
  // HTML site directly; they never navigate away to the Ports workspace.
  await htmlOwner.locator(".process-html-badge").click();
  await nativePage.waitForFunction(()=>window.__taskOpenedPorts.length===1);
  await htmlOwner.locator(".process-port-badge").click();
  await nativePage.waitForFunction(()=>window.__taskOpenedPorts.length===2);
  assert.deepEqual(await nativePage.evaluate(()=>window.__taskOpenedPorts),[
    {pid:1800,startedAt:1760000000,port:5173},
    {pid:1800,startedAt:1760000000,port:5173},
  ]);
  assert.equal(await nativePage.getByRole("heading",{name:"Processes",exact:true}).count(),1,
    "Clicking HTML port badges must stay on the Processes page");
  // Inspector Overview and Ports surfaces must provide the identical action.
  await htmlOwner.click();
  const inspector=nativePage.getByRole("complementary",{name:"Selected process details"});
  await inspector.getByRole("tab",{name:"Overview"}).click();
  const websites=inspector.getByRole("region",{name:"Local websites"});
  await websites.getByRole("button",{name:"Open local website on port 5173"}).click();
  await nativePage.waitForFunction(()=>window.__taskOpenedPorts.length===3);
  await inspector.getByRole("tab",{name:"Ports"}).click();
  await inspector.getByRole("tabpanel",{name:"Ports"})
    .getByRole("button",{name:"Open local website on port 5173"}).click();
  await nativePage.waitForFunction(()=>window.__taskOpenedPorts.length===4);
  // The other PID owns only a non-HTML port; its stale HTML socket cannot
  // generate an inspector launch button or an HTML context-menu action.
  await httpOnlyOwner.click();
  await inspector.getByRole("tab",{name:"Overview"}).click();
  assert.equal(await inspector.getByRole("region",{name:"Local websites"}).count(),0);
  await inspector.getByRole("tab",{name:"Ports"}).click();
  assert.equal(await inspector.getByRole("tabpanel",{name:"Ports"})
    .getByRole("button",{name:/Open local website/}).count(),0);
  await nativePage.evaluate(()=>{window.__taskOpenedPorts=[];});
  assert(await nativePage.locator(".process-row .process-app-icon img").first()
    .evaluate(img => img.complete && img.naturalWidth === 2), "PNG data URI failed image decode");
  const batches = await nativePage.evaluate(() => window.__taskIconCalls);
  assert(batches.length > 0 && batches.every(paths => paths.length <= 32),
    "Native icon requests must remain viewport-batched");
  // Context actions are not duplicates: one native file location, a checked
  // on-demand priority submenu, one nested Copy, and guarded End process.
  const firstNativeRow=nativePage.locator(".process-row").first();
  await firstNativeRow.click({button:"right"});
  const actions=nativePage.getByRole("menu",{name:/Actions for /});
  await actions.waitFor();
  assert.equal(await actions.getByRole("menuitem",{name:"Open file location"}).count(),1);
  assert.equal(await actions.getByRole("menuitem",{name:"Copy process ID"}).count(),0,
    "Quick-copy duplication must not return");
  await actions.getByRole("menuitem",{name:"Open local website"}).click();
  await nativePage.waitForFunction(()=>window.__taskOpenedPorts.length===1);
  assert.deepEqual(await nativePage.evaluate(()=>window.__taskOpenedPorts),[
    {pid:1800,startedAt:1760000000,port:5173},
  ]);
  await nativePage.evaluate(()=>{window.__taskOpenedPorts=[];});
  await firstNativeRow.click({button:"right"});
  // A tree-eligible row also exposes "Set priority for process tree"; the
  // single-process action must be matched exactly, never by substring.
  await actions.getByRole("menuitem",{name:"Set priority",exact:true}).click();
  const priorityMenu=nativePage.getByRole("menu",{name:"Set priority",exact:true});
  await priorityMenu.getByRole("menuitemcheckbox",{name:"Normal",exact:true}).waitFor();
  assert.equal(await priorityMenu.getByRole("menuitemcheckbox",{name:"Normal",exact:true})
    .getAttribute("aria-checked"),"true");
  await priorityMenu.getByRole("menuitemcheckbox",{name:"Above normal"}).click();
  await nativePage.waitForFunction(()=>window.__taskPriorityCalls.length===1);
  assert.equal((await nativePage.evaluate(()=>window.__taskPriorityCalls))[0].nextClass,"aboveNormal");
  await firstNativeRow.click({button:"right"});
  await actions.getByRole("menuitem",{name:"Set priority",exact:true}).click();
  await priorityMenu.getByRole("menuitemcheckbox",{name:"High",exact:true}).click();
  const priorityDialog=nativePage.getByRole("alertdialog",{name:"Set High priority?"});
  await priorityDialog.waitFor();
  await priorityDialog.getByRole("button",{name:"Cancel"}).click();
  assert.equal((await nativePage.evaluate(()=>window.__taskPriorityCalls)).length,1,
    "Cancelling High must never change priority");
  await firstNativeRow.click({button:"right"});
  await actions.getByRole("menuitem",{name:"Set priority",exact:true}).click();
  await priorityMenu.getByRole("menuitemcheckbox",{name:"High",exact:true}).click();
  await priorityDialog.getByRole("button",{name:"Set High priority"}).click();
  await nativePage.waitForFunction(()=>window.__taskPriorityCalls.length===2);
  await firstNativeRow.click({button:"right"});
  await actions.getByRole("menuitem",{name:"Open file location"}).click();
  await nativePage.waitForFunction(()=>window.__taskExplorerCalls.length===1);
  assert.deepEqual(await nativePage.evaluate(()=>window.__taskExplorerCalls),[
    {pid:1800,creationTicks:"133700000000000000"},
  ]);
  // External tooling may change priority between menu-open and action. A
  // stale expected class must fail closed without overwriting its change.
  await firstNativeRow.click({button:"right"});
  await actions.getByRole("menuitem",{name:"Set priority",exact:true}).click();
  await priorityMenu.getByRole("menuitemcheckbox",{name:"High",exact:true}).waitFor();
  await nativePage.evaluate(()=>{window.__taskMockPriority="normal";});
  await priorityMenu.getByRole("menuitemcheckbox",{name:"Low",exact:true}).click();
  await nativePage.getByRole("status").getByText(/Priority change failed:.*Stale process priority/).waitFor();
  assert.equal((await nativePage.evaluate(()=>window.__taskPriorityCalls)).length,2);
  results.nativeProcessMenu={priorityChanges:2,explorerSelections:1,staleRejected:true};
  // "Show listening ports" must honor the selected process identity, not
  // simply navigate to an unrelated unfiltered Ports view.
  await firstNativeRow.click({button:"right"});
  await actions.getByRole("menuitem",{name:"Show listening ports"}).click();
  await nativePage.getByRole("region",{name:"Listening TCP ports"}).waitFor();
  assert.equal(await nativePage.locator(".task-port-row").count(),1,
    "Owner-specific navigation must not show unrelated process ports");
  await nativePage.getByRole("button",{name:"Clear process 1800 filter"}).click();
  assert.equal(await nativePage.locator(".task-port-row").count(),3);
  await nativePage.getByRole("button",{name:"Processes",exact:true}).first().click();
  await nativePage.locator(".process-row").first().click();
  // The inspector tab is a durable workspace preference and earlier steps
  // deliberately left it on "Ports". Uptime is an Overview field, so select
  // Overview explicitly instead of assuming the remembered tab.
  await nativePage.getByRole("tab", { name:"Overview" }).click();
  await nativePage.getByRole("tabpanel", { name:"Overview" }).waitFor();
  await nativePage.getByRole("timer", {name:"Process uptime"}).waitFor();
  assert(!((await nativePage.getByRole("timer", {name:"Process uptime"}).innerText()).includes("Unavailable")),
    "A real selected process must expose elapsed uptime in the inspector");
  await nativePage.getByRole("tab", {name:"Image"}).click();
  await nativePage.getByRole("tabpanel", {name:"Image"}).getByText("Example Company").waitFor();
  await nativePage.getByRole("tabpanel", {name:"Image"}).getByText("Company (unverified)").waitFor();
  await nativePage.getByRole("tab", {name:"VirusTotal"}).click();
  assert.deepEqual(await nativePage.evaluate(() => window.__taskReputationCalls), [],
    "Viewing VirusTotal tab must not make any network calls or upload anything");
  await nativePage.getByRole("button", {name:"Calculate local SHA-256"}).click();
  await nativePage.getByRole("tabpanel", {name:"VirusTotal"}).getByText("SHA-256", {exact:true}).waitFor();
  assert.deepEqual(await nativePage.evaluate(() => window.__taskReputationCalls), [],
    "Local SHA-256 hashing must not query VirusTotal");
  await nativePage.getByLabel("VirusTotal API key").fill("mock-api-key");
  await nativePage.getByRole("button", {name:"Check natively"}).click();
  await nativePage.getByText("3 / 73 detections or suspicions").waitFor();
  assert.deepEqual(await nativePage.evaluate(() => window.__taskReputationCalls),
    [{pid:1800,keyPresent:true}], "Native lookup must require a user action and selected process identity");
  await nativePage.getByRole("button", {name:"Open VirusTotal report"}).click();
  assert.deepEqual(await nativePage.evaluate(() => window.__taskReputationCalls), [
{pid:1800,keyPresent:true},
     {sha256:"a".repeat(64),opened:true},
  ], "An external VirusTotal report must open only on a deliberate click with a validated SHA-256");
  await nativePage.getByRole("tab", {name:"Overview"}).click();
  await nativePage.getByRole("tab", { name: "Threads" }).click();
  await nativePage.getByRole("tabpanel", { name: "Threads" }).getByText("1901").waitFor();
  await nativePage.getByRole("tab", { name: "DLLs" }).click();
  await nativePage.getByRole("tabpanel", { name: "DLLs" }).getByText("kernel32.dll", { exact: true }).waitFor();
  await nativePage.getByRole("tab", { name: "Ports" }).click();
  await nativePage.getByRole("tabpanel", { name: "Ports" }).getByText(":5173", { exact: false }).waitFor();
  assert.equal(await nativePage.getByRole("tabpanel", { name: "Ports" }).getByText(":9999", { exact: false }).count(), 0,
    "Recycled PID must not be attributed to the selected process");
  await nativePage.keyboard.press("Control+Shift+P");
  await nativePage.getByRole("dialog", { name: "Task command menu" }).waitFor();
  const quickInput = nativePage.getByRole("combobox", { name: "Type a command or @process" });
  await quickInput.fill("@chrome");
  await nativePage.getByRole("option", { name: /chrome.exe/ }).waitFor();
  await quickInput.press("Enter");
  // Quick Open selects in the single Processes workspace; detailed metrics
  // are exposed via the existing columns and native inspector.
  await nativePage.getByRole("heading", { name: "Processes",exact:true }).waitFor();
  await nativePage.keyboard.press("Control+3");
  await nativePage.getByRole("region", { name: "Listening TCP ports" }).waitFor();
  assert.equal(await nativePage.locator(".task-port-row").count(), 3);
  await nativePage.getByRole("button", { name: /HTML 2/ }).click();
  assert.equal(await nativePage.locator(".task-port-row").count(), 2);
  await nativePage.getByRole("button", { name: "Open local website on port 5173" }).click();
  assert.deepEqual(await nativePage.evaluate(() => window.__taskOpenedPorts),
    [{ pid: 1800, startedAt: 1760000000, port: 5173 }], "Browser opening must use the identity-verified native endpoint");
  await nativePage.getByRole("button", { name: "Audit completeness" }).click();
  await nativePage.getByText("Port Garden cross-check").waitFor();
  await nativePage.getByText("Native 3 · CIM 3 · Common 3").waitFor();
  await nativePage.getByRole("button", { name: "Dismiss port audit" }).click();
  await nativePage.screenshot({ path: resolve("artifacts/task-ports-mock.png") });
  await nativePage.getByRole("button", { name: "Show diagnostic drawer" }).click();
  await nativePage.getByRole("region", { name: "Diagnostic drawer" }).waitFor();
  assert.equal(await nativePage.getByRole("separator", { name: "Resize diagnostic drawer" }).count(), 1);
  await nativePage.getByRole("button", { name: "Close diagnostic drawer" }).click();
  results.nativePortRows = await nativePage.locator(".task-port-row").count();
  await nativePage.locator(".task-port-row").first().click({button:"right"});
  const portMenu = nativePage.getByRole("menu",{name:/Port 5173 actions/});
  await portMenu.waitFor();
  assert.equal(await portMenu.locator(".task-desktop-menu-item").count(),4,
    "Socket actions should stay compact; secondary copy fields belong in a submenu");
  await portMenu.getByRole("menuitem",{name:"Copy port number"}).click();
  await portMenu.waitFor({state:"hidden"});
  await nativePage.getByRole("button",{name:"Startup apps",exact:true}).click();
  await nativePage.getByRole("region",{name:"Startup applications"}).waitFor();
  await nativePage.getByText("Demo Launcher",{exact:true}).waitFor();
  await assertSearchSurface(nativePage.getByRole("searchbox",{name:"Search startup apps"}),30,155);
  await nativePage.locator(".startup-table-row").first().click({button:"right"});
  const startupMenu=nativePage.getByRole("menu",{name:/Startup actions for /});
  await startupMenu.waitFor();
  await startupMenu.getByRole("menuitem",{name:"Copy",exact:true}).click();
  await nativePage.getByRole("menu",{name:"Copy"})
    .getByRole("menuitem",{name:"Full source location"}).waitFor();
  await nativePage.keyboard.press("Escape");
  await nativePage.getByRole("button",{name:"Services",exact:true}).click();
  await nativePage.getByText("Demo Service",{exact:true}).waitFor();
  await assertSearchSurface(nativePage.getByRole("textbox",{name:"Search services"}),30,140);
  await nativePage.locator(".services-row").first().click({button:"right"});
  await nativePage.getByRole("menu",{name:"Service actions"}).waitFor();
  await nativePage.keyboard.press("Escape");
  await nativePage.getByRole("button",{name:"Devices",exact:true}).click();
  await assertSearchSurface(nativePage.getByRole("textbox",{name:"Filter devices"}),28,180);
  const physicalGrid = nativePage.getByRole("table",{name:"Measured physical disk activity"});
   await physicalGrid.getByText("Disk 0 (C: D:)",{exact:true}).waitFor();
  await physicalGrid.getByText("11.4 MiB/s",{exact:true}).waitFor();
  await physicalGrid.getByText("3.8 MiB/s",{exact:true}).waitFor();
  assert.equal(await physicalGrid.locator(".devices-physical-row").count(),2);
  await physicalGrid.getByRole("columnheader",{name:"Write"}).click();
  assert.equal(await physicalGrid.locator(".devices-physical-row").first()
     .getByText("Disk 0 (C: D:)",{exact:true}).count(),1,
    "Physical disk sorting must follow true throughput, not volume capacity");
  assert.equal(await nativePage.getByText("Whole-device I/O includes all volumes",{
    exact:false,
  }).count(),1,"Never mislabel a physical-device rate as per-volume disk usage");
  results.nativePhysicalDiskRows = await physicalGrid.locator(".devices-physical-row").count();
  await physicalGrid.getByText("Avg queue 0.8",{exact:true}).waitFor();
  await nativePage.screenshot({path:resolve("artifacts/task-physical-disks-mock.png")});
  await nativePage.locator(".devices-row").first().waitFor();
  await nativePage.locator(".devices-row").first().click({button:"right"});
  await nativePage.getByRole("menu",{name:/Device System/}).waitFor();
  await nativePage.keyboard.press("Escape");
  await nativePage.getByRole("tab",{name:/GPU/}).click();
  const gpuWorkspace = nativePage.getByRole("tabpanel",{name:"GPU sensor readings"});
  await gpuWorkspace.getByRole("group",{name:"NVIDIA GeForce RTX 2060"}).waitFor();
  await gpuWorkspace.getByText("3.0 GiB",{exact:false}).waitFor();
  await gpuWorkspace.getByText("42 °C",{exact:true}).waitFor();
  await gpuWorkspace.getByText("36.5 W",{exact:true}).waitFor();
  assert.equal(await gpuWorkspace.locator(".devices-gpu-native").count(), 1);
  results.nativeGpuCount = await gpuWorkspace.locator(".devices-gpu-native").count();
   await nativePage.screenshot({ path: resolve("artifacts/task-gpu-mock.png") });
   await nativePage.getByRole("button",{name:"Performance",exact:true}).first().click();
   await nativePage.locator(".performance-rail .resource-item")
     .filter({hasText:"Disk 0 (C: D:)"}).click();
   const diskLayout = nativePage.getByRole("group",{name:"Disk graph layout"});
   await diskLayout.getByRole("button",{name:"Volumes"}).click();
   assert.equal(await nativePage.locator(".disk-volume-instrument").count(),2,
     "One physically mounted disk must expose exactly two independent measured volume instruments");
   await nativePage.getByRole("group",{name:"Volume graph metric"})
     .getByRole("button",{name:"Throughput"}).click();
   assert.equal(await nativePage.locator('.disk-volume-instrument .gpu-plot[data-tone="disk"]').count(),2,
     "Both per-volume graphs must use genuine LogicalDisk counters and disk ink");
   await diskLayout.getByRole("button",{name:"Overall"}).click();
   // The device-wide graph is DiskTransferChart, whose accessible region name
   // comes from its title ("Disk transfer rate"), not the retired
   // "Physical disk transfer rates" heading.
   await nativePage.getByRole("region",{name:"Disk transfer rate"}).waitFor();
   await nativePage.locator(".performance-rail .resource-item")
     .filter({hasText:"GPU 0"}).first().click();
   await nativePage.locator(".gpu-overall-plot").waitFor();
   await nativePage.getByRole("group",{name:"GPU graph layout"})
     .getByRole("button",{name:"Engines"}).click();
   assert.equal(await nativePage.locator(".gpu-engine-grid .gpu-plot").count(),4,
     "NVML device-wide graph and specialized engine graphs must remain distinct views");
   await nativePage.getByRole("button",{name:"Hardware",exact:true}).click();
   await nativePage.locator(".hardware-sensor").first().waitFor();
   await assertSearchSurface(nativePage.getByRole("textbox",{name:"Filter hardware sensors"}),24,160);
   await nativePage.locator(".hardware-sensor").first().click({button:"right"});
   const hardwareMenu=nativePage.getByRole("menu",{name:/^Sensor /});
   await hardwareMenu.waitFor();
   assert.equal(await hardwareMenu.getByRole("menuitem",{name:"Copy reading"}).count(),1);
   assert.equal(await hardwareMenu.getByRole("menuitem",{name:"Inspect sensor"}).count(),0,
     "Right-click already selected the sensor; don't duplicate inspection");
   await nativePage.keyboard.press("Escape");
  results.contextMenuWorkspaces = 6;
  await nativePage.close();
  assert.equal(errors.length, 0, "Browser exceptions: " + errors.join("\n"));
  console.log(JSON.stringify({ ok: true, ...results, browserExceptions: errors }, null, 2));
} finally {
  await browser.close();
  server?.kill();
}
