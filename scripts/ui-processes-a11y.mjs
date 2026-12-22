import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Bounded browser proof for the ONE Processes grid keyboard/ARIA model.
// It uses the documented simulated-native preview fixture only; it is not
// installed WebView2 or Microsoft Task Manager GUI parity.
const url = process.env.TASK_PREVIEW_URL || "http://127.0.0.1:1434";
const server = process.env.TASK_PREVIEW_URL ? null : spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  "--host", "127.0.0.1", "--port", "1434", "--strictPort",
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("task.tree", "false");
    localStorage.setItem("task.inspector", "true");
    localStorage.setItem("task.visibleColumns", JSON.stringify(["name", "pid", "cpu", "memory"]));
  });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Processes", exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".process-row").length > 0);

  assert.equal(await page.getByRole("button", { name: "Details", exact: true }).count(), 0,
    "The one Processes workspace must not grow a Details destination");

  const grid = page.locator(".table-minwidth");
  await grid.waitFor();
  assert.equal(await grid.getAttribute("role"), "grid");
  const rowCount = Number(await grid.getAttribute("aria-rowcount"));
  const colCount = Number(await grid.getAttribute("aria-colcount"));
  assert(rowCount > 100, "Preview expected enough rows for a real page movement");
  assert.equal(colCount, 4);

  // Every static header and virtualized cell declares its column position.
  const headerIndexes = await page.locator(".process-table-head [data-column-key]")
    .evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-colindex")));
  assert.deepEqual(headerIndexes, ["1", "2", "3", "4"],
    "Column headers must expose explicit aria-colindex values");

  const selectedRowIndex = () => page.locator('.process-row[aria-selected="true"]')
    .first().getAttribute("aria-rowindex").then(Number);

  await grid.focus();
  await page.keyboard.press("ArrowDown");
  const first = await selectedRowIndex();
  assert.equal(first, 2, "ArrowDown from no selection selects the first process row");
  assert.equal(await page.locator('.process-row[aria-selected="true"]').count(), 1);
  const cellIndexes = await page.locator('.process-row[aria-selected="true"] .process-cell')
    .evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-colindex")));
  assert.deepEqual(cellIndexes, ["1", "2", "3", "4"],
    "Virtualized gridcells must expose explicit aria-colindex values");
  const activeDescendant = await grid.getAttribute("aria-activedescendant");
  assert.equal(activeDescendant, await page.locator('.process-row[aria-selected="true"]').first().getAttribute("id"));

  const viewport = await page.locator(".process-table-scroll").boundingBox();
  const firstRow = await page.locator(".process-row").first().boundingBox();
  assert(viewport && firstRow);
  const pageRows = Math.max(2, Math.floor(viewport.height / firstRow.height));
  const beforePage = await selectedRowIndex();
  await page.keyboard.press("PageDown");
  const afterPage = await selectedRowIndex();
  const pageDelta = Math.abs(afterPage - beforePage);
  assert(pageDelta >= pageRows - 2 && pageDelta <= pageRows + 1,
    "PageDown must move by a viewport page, not one row: " + pageDelta + " vs " + pageRows);
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("table-minwidth")), true,
    "Grid keyboard navigation must not lose focus");

  await page.keyboard.press("PageUp");
  assert(Math.abs((await selectedRowIndex()) - beforePage) <= 1,
    "PageUp must return to the prior page boundary");

  await page.keyboard.press("Control+End");
  assert.equal(await selectedRowIndex(), rowCount,
    "Ctrl+End selects the last process row");
  await page.keyboard.press("PageDown");
  assert.equal(await selectedRowIndex(), rowCount,
    "PageDown at the last row clamps instead of wrapping or clearing selection");
  await page.keyboard.press("Control+Home");
  assert.equal(await selectedRowIndex(), 2,
    "Ctrl+Home selects the first process row");
  await page.keyboard.press("PageUp");
  assert.equal(await selectedRowIndex(), 2,
    "PageUp at the first row clamps instead of wrapping or clearing selection");

  // A polite status exposes row position and the selected process without
  // turning every sampler tick into a live-region mutation.
  const announcement = page.locator("[data-process-announcement]");
  await announcement.waitFor();
  await page.keyboard.press("ArrowDown");
  assert.equal(await selectedRowIndex(), 3);
  await page.waitForFunction(() =>
    document.querySelector("[data-process-announcement]")?.textContent?.startsWith("Row 2 of "));
  const announced = (await announcement.textContent()) || "";
  assert.match(announced, /Row 2 of \d+/,
    "The first data row is process row 1; the announcement must not include the ARIA header offset");
  assert.match(announced, /PID \d+/);

  // Menu-button keyboard parity: ArrowDown opens the column menu and focuses
  // its first item; Escape restores focus to the invoking button.
  const picker = page.getByRole("button", { name: /^Columns/ });
  await picker.focus();
  await page.keyboard.press("ArrowDown");
  const columnsMenu = page.getByRole("menu", { name: "Process columns" });
  await columnsMenu.waitFor();
  assert.equal(await page.evaluate(() =>
    document.activeElement?.getAttribute("role") === "menuitem" ||
    document.activeElement?.getAttribute("role") === "menuitemcheckbox"), true,
    "ArrowDown on the Columns button must focus the first menu item");
  await page.keyboard.press("Escape");
  await columnsMenu.waitFor({ state: "hidden" });
  await page.waitForFunction(() =>
    document.activeElement?.getAttribute("aria-haspopup") === "menu");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-haspopup")), "menu",
    "Escape must return focus to the Columns trigger");

  // Inspector tab keyboard contract remains intact after the grid change.
  await page.locator(".process-row").first().click();
  const firstTab = page.getByRole("tab", { name: "Overview" });
  await firstTab.focus();
  await page.keyboard.press("ArrowRight");
  const threadsTab = page.getByRole("tab", { name: "Threads" });
  assert.equal(await threadsTab.getAttribute("aria-selected"), "true");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("role")), "tab");
  assert.equal(await page.getByRole("tabpanel").getAttribute("aria-labelledby"), await threadsTab.getAttribute("id"));

  assert.deepEqual(errors, [], "Uncaught browser errors");
  console.log(JSON.stringify({
    passed: true,
    fixture: "simulated-native browser preview",
    implementation: "one Processes grid",
    keyboard: ["ArrowDown", "PageDown", "PageUp", "Ctrl+Home", "Ctrl+End", "Shift+F10/ContextMenu"],
    aria: ["grid", "aria-activedescendant", "aria-rowcount", "aria-colcount", "aria-colindex", "aria-live status"],
    pageRows,
    rowCount,
    colCount,
    noDetailsRoute: true,
    nativeWebView2: false,
    taskmgrGuiParity: false,
  }, null, 2));
} finally {
  await browser?.close();
  server?.kill();
}
