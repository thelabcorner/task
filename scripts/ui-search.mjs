import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Launch a disposable headless profile against a local Vite preview.
const url = process.env.TASK_PREVIEW_URL || "http://127.0.0.1:1459";
const server = process.env.TASK_PREVIEW_URL ? null : spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  ...(process.env.TASK_TEST_PRODUCTION === "1" ? ["preview", "--outDir", process.env.TASK_SEARCH_DIST || "dist"] : []),
  "--host", "127.0.0.1", "--port", "1459", "--strictPort",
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
  page.on("response", response => { if(response.status() >= 400) console.error(response.status(), response.url()); });
  await page.goto(url, {waitUntil:"domcontentloaded"});
  await page.locator(".processes-search input").waitFor({ timeout: 60000 }).catch(async error => {
    console.error(errors, (await page.locator("body").innerText()).slice(0,500));
    throw error;
  });
  console.log("Search ready", await page.locator(".processes-search").count());

  page.setDefaultTimeout(12000);
  const processInput = page.getByLabel("Search processes", { exact: true });
  await page.keyboard.press("Control+k");
  const options = page.locator(".wb-completion-list [role=option]");
  async function checkPopup() {
    const box = page.locator(".wb-completions");
    await box.waitFor();
    const bounds = await box.evaluate(el => {
      const r = el.getBoundingClientRect();
      return [r.left >= 0, r.right <= innerWidth, r.top >= 0, r.bottom <= innerHeight,
        getComputedStyle(el).position, getComputedStyle(el).backgroundColor];
    });
    assert.deepEqual(bounds.slice(0,5), [true,true,true,true,"fixed"]);
    assert.notEqual(bounds[5], "rgba(0, 0, 0, 0)");
  }
  await processInput.fill("pid:");
  const richRow = page.locator(".wb-completion-list [data-process]").first();
  await richRow.waitFor();
  await checkPopup();
  await page.keyboard.press("ArrowDown");
  assert.equal(await richRow.locator(".process-app-icon").count(), 1);
  assert(await richRow.locator(".process-app-icon :is(img,svg)").isVisible());
  assert(await richRow.locator(".wb-result-identity").innerText());
  assert.match(await richRow.locator(".wb-result-id").innerText(), /PID/);
  assert.match(await richRow.locator(".wb-result-cpu").innerText(), /%|—/);
  assert.match(await richRow.locator(".wb-result-memory").innerText(), /\d|—/);
  assert.match(await page.locator(".wb-result-detail").innerText(), /PID/);
  assert(await richRow.evaluate(row => row.scrollWidth <= row.clientWidth));
  await page.keyboard.press("Enter");
  assert.match(await processInput.inputValue(), /^pid:\d+$/);
  console.log("Process suggestion identity, icon, metrics and acceptance passed");
  await processInput.fill("cpu");
  await checkPopup();
  await options.first().waitFor();
  assert.equal(await options.first().locator(".wb-match").innerText(), "cpu>10%");
  assert.equal(await processInput.getAttribute("aria-expanded"), "true");
  await page.keyboard.press("ArrowDown");
  assert.equal(await processInput.getAttribute("aria-activedescendant"), await options.first().getAttribute("id"));
  await page.keyboard.press("Enter");
  assert.equal(await processInput.inputValue(), "cpu>10%");
  assert.equal(await options.count(), 0);
  await processInput.fill("cpu>10% -mem");
  await options.first().click();
  assert.equal(await processInput.inputValue(), "cpu>10% -mem>512MiB");
  assert(await processInput.evaluate(el => document.activeElement === el));
  await processInput.fill("read");
  await options.first().waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await processInput.inputValue(), "read");
  await page.keyboard.press("Control+Space");
  await options.first().waitFor();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  assert.equal(await processInput.inputValue(), "read>5MB");
  await processInput.fill("cpu");
  await options.first().waitFor();
  await page.keyboard.press("Tab");
  assert.equal(await options.count(), 0);
  await processInput.focus();
  await processInput.fill("task");
  await page.keyboard.press("F1");
  await page.locator("#query-help").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await processInput.inputValue(), "task");
  await page.keyboard.press("Escape");
  assert.equal(await processInput.inputValue(), "");
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Running processes");
  for (const view of ["Processes", "Performance", "Hardware", "Ports", "Devices", "Services", "Startup apps"]) {
    if (view !== "Processes") await page.getByRole("button",{name:view,exact:true}).first().click();
    const field = page.locator(".wb-search:visible").first();
    await field.waitFor();
    const input = field.locator("input");
    await page.keyboard.press("Control+f");
    assert(await input.evaluate(el => el === document.activeElement), view);
    if (view === "Performance") {
      await input.fill("cp");
      await checkPopup();
      const match = await options.first().locator(".wb-match").innerText();
      await options.first().click();
      assert.equal(await input.inputValue(), match);
    }
    await input.fill("test");
    await field.getByRole("button",{name:/Clear/}).first().click();
    assert.equal(await input.inputValue(), "");
    assert(await input.evaluate(el => el === document.activeElement));
    for (const width of [1040, 1440]) {
      await page.setViewportSize({width,height:800});
      await page.evaluate(() => document.documentElement.dataset.themeId = "search-audit");
      await input.focus();
      const metrics = await input.evaluate(el => {
        const outer = getComputedStyle(el.parentElement);
        return [getComputedStyle(el).outlineStyle, getComputedStyle(el).boxShadow,
          outer.outlineStyle, outer.height, el.clientWidth];
      });
      console.log(view, width, metrics);
      assert.deepEqual(metrics.slice(0,3), ["none","none","solid"]);
      assert(metrics[4] >= 60);
    }
  }
  await page.keyboard.press("Control+Shift+p");
  const command = page.locator(".task-palette-search input");
  await command.waitFor();
  await command.focus();
  assert.equal(await command.evaluate(el => getComputedStyle(el).outlineStyle), "none");
  await page.keyboard.press("Escape");
  await command.waitFor({state:"hidden"});
  assert.deepEqual(errors, []);
  console.log("Search interactions passed");

} finally {
  await browser?.close();
  server?.kill();
}
