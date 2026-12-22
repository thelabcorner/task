import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const port = 17329;
const url = "http://127.0.0.1:" + port;
const server = spawn(process.execPath,
  ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
  { cwd: resolve("."), stdio: "ignore", windowsHide: true });
let browser;
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(url)).ok) { ready = true; break; } } catch { /* starting */ }
    await new Promise(done => setTimeout(done, 100));
  }
  assert(ready, "Vite startup-diagnostics preview did not start");

  const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser = await chromium.launch({
    executablePath: process.env.TASK_BROWSER_PATH || (existsSync(chrome) ? chrome : edge),
    headless: true, args: ["--no-first-run", "--disable-extensions"],
  });
  const dev = JSON.parse(await readFile(
    new URL("../src-tauri/tauri.dev.conf.json", import.meta.url), "utf8",
  ));
  const csp = dev.app.security.csp.replace("ws://127.0.0.1:17320", "ws://127.0.0.1:" + port);

  const addCsp = page => page.route("**/*", async route => {
    if (route.request().resourceType() !== "document") return route.continue();
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), "content-security-policy": csp },
    });
  });

  const normal = await browser.newPage({ viewport: { width: 1360, height: 850 } });
  const errors = [];
  normal.on("pageerror", error => errors.push(error.message));
  await normal.addInitScript(() => localStorage.setItem("task.workspace.v1",
    JSON.stringify({ version: 1, preferences: { view: "performance" } })));
  await addCsp(normal);
  await normal.goto(url, { waitUntil: "domcontentloaded" });
  await normal.locator(".app-shell").waitFor({ timeout: 15000 });
  assert.equal(await normal.locator(".toolbar-title").innerText(), "Performance");
  assert.equal(await normal.locator("#task-boot-status").count(), 0,
    "successful startup removes the static boot status");
  assert.equal(await normal.locator("[data-task-render-error]").count(), 0);
  assert.deepEqual(errors, [], "Performance startup has no uncaught page errors");

  const blockedPreamble = await browser.newPage();
  const cspWithoutPreambleHash = csp.replace(/ 'sha256-[^']*'/, "");
  await blockedPreamble.route("**/*", async route => {
    if (route.request().resourceType() !== "document") return route.continue();
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), "content-security-policy": cspWithoutPreambleHash },
    });
  });
  await blockedPreamble.goto(url, { waitUntil: "domcontentloaded" });
  const cspAlert = blockedPreamble.locator("#task-recovery");
  await cspAlert.waitFor({ timeout: 12000 });
  assert.match(await cspAlert.innerText(), /script-src|detect preamble|React Refresh preamble/i,
    "a blocked Vite preamble must expose its CSP/startup failure instead of a blank page");

  const broken = await browser.newPage();
  await broken.route("**/*", async route => {
    if (new URL(route.request().url()).pathname === "/src/main.tsx") {
      return route.fulfill({
        status: 200, contentType: "application/javascript",
        body: "throw new Error('startup probe: module execution failed')",
      });
    }
    if (route.request().resourceType() !== "document") return route.continue();
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), "content-security-policy": csp },
    });
  });
  await broken.goto(url, { waitUntil: "domcontentloaded" });
  const alert = broken.locator("#task-recovery");
  await alert.waitFor({ timeout: 12000 });
  assert.match(await alert.innerText(), /startup probe: module execution failed/,
    "module startup failures must replace the blank surface with actionable diagnostics");
  assert.equal(await broken.locator("#root").evaluate(root => root.inert), true);
  assert.equal(await alert.getByRole("button", {name:"Try again"}).count(), 1);
  assert.equal(await alert.getByRole("button", {name:"Copy diagnostics"}).count(), 1);
  assert.equal(await alert.getByRole("button", {name:"Windows Task Manager",exact:true}).count(), 0,
    "browser preview must not offer native launch");
  assert.equal(await alert.locator(".tr-rail").count(),0,"recovery is a focused utility, not a second workbench");
  assert.equal(await alert.locator(".tr-header").evaluate(node=>node.getBoundingClientRect().height),47);
  assert.equal(await alert.locator(".tr-footer").evaluate(node=>node.getBoundingClientRect().height),27);
  const recoveryPalette = async (surface) => surface.evaluate(node => {
    const style = selector => getComputedStyle(node.querySelector(selector));
    return {
      canvas: getComputedStyle(node).backgroundColor,
      panel: style(".tr-workspace").backgroundColor,
      section: style(".tr-inspector").backgroundColor,
      failureInk: style(".tr-error-icon").color,
      unknownInk: style(".tr-value-unknown").color,
      console: style(".tr-details").backgroundColor,
      primary: style(".tr-primary").backgroundColor,
      secondary: style(".tr-primary-actions .tr-button:not(.tr-primary)").backgroundColor,
    };
  });
  const dark = await recoveryPalette(alert);
  assert.equal(new Set([dark.canvas,dark.panel,dark.section,dark.console]).size,4,
    "recovery canvas, sheet, action bar and console must have distinct surfaces");
  assert.notEqual(dark.failureInk,dark.unknownInk);
  assert.notEqual(dark.primary,dark.secondary);
  const sheetBounds = await alert.locator(".tr-workspace").boundingBox();
  assert.ok(sheetBounds.width<=744,"recovery sheet must remain compact");
  assert.ok(Math.abs(sheetBounds.x+sheetBounds.width/2-(await broken.evaluate(()=>innerWidth))/2)<2,
    "recovery sheet must be centered");
  await mkdir("artifacts",{recursive:true});
  await broken.screenshot({path:"artifacts/task-recovery-dark.png"});

  const nativeFailure = await browser.newPage();
  await nativeFailure.addInitScript(() => {
    window.__oemCalls = [];
    window.__oemReject = false;
    window.__TAURI_INTERNALS__ = {
      invoke: async command => {
        window.__oemCalls.push(command);
        if (window.__oemReject) throw new Error("OEM helper unavailable");
        return {exit_code:0};
      },
    };
  });
  await nativeFailure.route("**/src/main.tsx", route => route.fulfill({
    status:200,contentType:"application/javascript",body:"throw new Error('native recovery probe')",
  }));
  await addCsp(nativeFailure);
  await nativeFailure.goto(url,{waitUntil:"domcontentloaded"});
  const nativeRecovery = nativeFailure.locator("#task-recovery");
  await nativeRecovery.waitFor();
  const oemButton = nativeRecovery.getByRole("button",{name:"Windows Task Manager",exact:true});
  await oemButton.click();
  await nativeRecovery.getByText("Windows Task Manager launch confirmed.",{exact:true}).waitFor();
  assert.deepEqual(await nativeFailure.evaluate(()=>window.__oemCalls),["launch_oem_task_manager"]);
  await nativeFailure.evaluate(()=>{window.__oemReject=true;});
  await oemButton.click();
  await nativeRecovery.getByText("OEM helper unavailable",{exact:true}).waitFor();
  assert.equal(await oemButton.isEnabled(),true);

  const timedOut = await browser.newPage({viewport:{width:850,height:570}});
  await timedOut.addInitScript(() => {
    if (localStorage.getItem("task.workspace.v1") === null) localStorage.setItem("task.workspace.v1",
      JSON.stringify({version:1,preferences:{view:"performance",theme:"light",processQuery:"node"}}));
  });
  let blockedMain = true;
  await timedOut.route("**/*", async route => {
    if (blockedMain && new URL(route.request().url()).pathname === "/src/main.tsx")
      return route.fulfill({status:200,contentType:"application/javascript",
        body:"document.documentElement.dataset.theme='light';"});
    return route.continue();
  });
  await addCsp(timedOut);
  await timedOut.goto(url,{waitUntil:"domcontentloaded"});
  const recovery = timedOut.locator("#task-recovery");
  await recovery.waitFor({timeout:15000});
  assert.equal(await recovery.getAttribute("data-kind"),"timeout");
  const light = await recoveryPalette(recovery);
  assert.equal(new Set([light.canvas,light.panel,light.section,light.console]).size,4);
  assert.notEqual(light.failureInk,dark.failureInk);
  assert.notEqual(light.failureInk,light.unknownInk);
  assert.notEqual(light.console,light.panel);
  assert.notEqual(light.primary,light.secondary);
  assert.match(await recovery.innerText(), /STARTUP_TIMEOUT/);
  assert.equal(await recovery.locator(".tr-timeline").evaluate(node=>node.open),false);
  await recovery.locator(".tr-timeline summary").click();
  assert.match(await recovery.locator(".tr-event-table").innerText(), /Application import requested/);
  await recovery.locator(".tr-timeline summary").click();
  assert.match(await recovery.locator(".tr-code-block pre code").innerText(), /first React render/);
  await timedOut.context().grantPermissions(["clipboard-read","clipboard-write"]);
  const errorText = await recovery.locator(".tr-code-block pre code").textContent();
  await recovery.getByRole("button",{name:"Copy error",exact:true}).click();
  await recovery.locator(".tr-code-block").getByRole("button",{name:"Copied",exact:true}).waitFor();
  assert.equal(await timedOut.evaluate(()=>navigator.clipboard.readText()),errorText);
  await recovery.getByRole("button",{name:"Copy diagnostics",exact:true}).click();
  await recovery.locator(".tr-log > .tr-pane-heading").getByRole("button",{name:"Copied",exact:true}).waitFor();
  assert.match(await timedOut.evaluate(()=>navigator.clipboard.readText()), /STARTUP_TIMEOUT[\s\S]*Observed startup events:/);
  assert.equal(await recovery.locator(".tr-code-block").evaluate(node=>node.getBoundingClientRect().height<160),true,
    "single-line errors must not expand into a full-window console");
  assert.equal(await timedOut.locator("#root").evaluate(root=>root.inert),true);
  assert.equal(await recovery.evaluate(node=>node.scrollWidth<=node.clientWidth),true);
  await timedOut.screenshot({path:"artifacts/task-recovery-light.png"});
  await timedOut.evaluate(()=>window.dispatchEvent(new Event("task-app-ready")));
  await recovery.waitFor({state:"detached"});
  assert.equal(await timedOut.locator("#root").evaluate(root=>root.inert),false);
  await timedOut.reload({waitUntil:"domcontentloaded"});
  await recovery.waitFor({timeout:15000});
  blockedMain=false;
  await recovery.getByRole("button",{name:"Open Processes"}).click();
  await timedOut.locator(".app-shell").waitFor({timeout:15000});
  const preferences = await timedOut.evaluate(()=>JSON.parse(localStorage.getItem("task.workspace.v1")).preferences);
  assert.equal(preferences.view,"processes");
  assert.equal(preferences.theme,"light");
  assert.equal(preferences.processQuery,"node");

  const renderFailure = await browser.newPage();
  await renderFailure.route("**/*", async route => {
    if (new URL(route.request().url()).pathname === "/src/app.tsx") {
      return route.fulfill({
        status: 200, contentType: "application/javascript",
        body: "export default function App(){throw new Error('render probe: Performance view failed')}",
      });
    }
    if (route.request().resourceType() !== "document") return route.continue();
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), "content-security-policy": csp },
    });
  });
  await renderFailure.goto(url, { waitUntil: "domcontentloaded" });
  const boundary = renderFailure.locator("[data-task-render-error]");
  await boundary.waitFor({ timeout: 12000 });
  assert.match(await boundary.innerText(), /render probe: Performance view failed/,
    "React render exceptions must be caught by the root error boundary");

  console.log(JSON.stringify({
    pass: true,
    persistedPerformanceView: "rendered",
    bootStatusRemoved: true,
    simulatedModuleFailureVisible: true,
    simulatedReactRenderFailureVisible: true,
  }, null, 2));
} finally {
  await browser?.close();
  server.kill();
}
