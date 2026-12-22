import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const url = "http://127.0.0.1:1449";
const server = spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  "--host", "127.0.0.1", "--port", "1449", "--strictPort",
], { cwd: process.cwd(), stdio: "ignore", windowsHide: true });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const sizes = [16,20,24,32,40,48,64,128,256];
let browser;
try {
  let available = false;
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error("isolated Vite server exited");
    try { if ((await fetch(url)).ok) { available = true; break; } } catch {}
    await sleep(100);
  }
  assert(available, "isolated Vite server did not start");
  const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser = await chromium.launch({
    executablePath: process.env.TASK_BROWSER_PATH || (existsSync(chrome) ? chrome : edge),
    headless:true, args:["--no-first-run","--disable-extensions"],
  });
  const page = await browser.newPage({viewport:{width:1360,height:850}});
  await page.goto(url, {waitUntil:"domcontentloaded"});
  await page.locator(".product-mark svg path").waitFor();
  // Browser mode must not send native IPC. Install only the icon mock after
  // normal application initialization so the monitor remains in browser mode.
  await page.evaluate(async () => {
    const theme = await import("/src/lib/theme-system.ts");
    window.__iconCalls = [];
    window.__TAURI_INTERNALS__ = {invoke: async (command, args) => {
      if (command === "set_task_window_icon") window.__iconCalls.push(args);
    }};
    window.__iconTheme = theme;
    theme.applyTheme("dark");
  });
  await page.waitForFunction(() => window.__iconCalls.length === 1);
  const dark = await page.evaluate(() => window.__iconCalls[0]);
  assert.equal(dark.persist,true);
  assert.deepEqual(dark.frames.map(f=>f.size),sizes);
  for (const frame of dark.frames) {
    const png = Buffer.from(frame.png,"base64");
    assert.equal(png.readUInt32BE(16),frame.size);
    assert.equal(png.readUInt32BE(20),frame.size);
  }
  // Compare actual raster pixels, including transparency and the theme's fill.
  const sample = async (index) => page.evaluate(async (index) => {
    const {frames} = window.__iconCalls[index];
    const frame = frames.at(-1);
    const img = new Image();
    img.src = "data:image/png;base64," + frame.png;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = frame.size;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img,0,0);
    const expected = document.createElement("canvas").getContext("2d");
    expected.fillStyle = getComputedStyle(document.querySelector(".product-mark")).backgroundColor;
    expected.fillRect(0,0,1,1);
    return {
      corner:Array.from(ctx.getImageData(0,0,1,1).data),
      fill:Array.from(ctx.getImageData(60,60,1,1).data),
      expected:Array.from(expected.getImageData(0,0,1,1).data),
      colors:new Set(Array.from({length:frame.size},(_,y)=>Array.from(ctx.getImageData(128,y,1,1).data).join(","))).size
    };
  },index);
  const darkPixels = await sample(0);
  assert.equal(darkPixels.corner[3],0);
  assert.deepEqual(darkPixels.fill,darkPixels.expected);
  assert(darkPixels.colors>3,"waveform and antialiasing must be present");
  await page.evaluate(()=>window.__iconTheme.applyTheme("light"));
  await page.waitForFunction(()=>window.__iconCalls.length === 2);
  const light = await page.evaluate(()=>window.__iconCalls[1]);
  const lightPixels = await sample(1);
  assert.deepEqual(lightPixels.fill,lightPixels.expected);
  assert.notDeepEqual(darkPixels.fill,lightPixels.fill);
  assert.notEqual(dark.frames.at(-1).png,light.frames.at(-1).png);
  await page.evaluate(()=>window.__iconTheme.applyTheme("light"));
  await sleep(250);
  assert.equal(await page.evaluate(()=>window.__iconCalls.length),2,"identical palettes must not regenerate");
  await page.evaluate(()=>{
    const t=window.__iconTheme;
    const base=t.getTheme("nord");
    for(const color of ["#ff0000","#00ff00","#3366ff"]){
      t.applyTheme("nord",{...base,colors:{...base.colors,"task-accent":color}});
    }
  });
  await page.waitForFunction(()=>window.__iconCalls.length === 3);
  const preview=await page.evaluate(()=>window.__iconCalls[2]);
  assert.equal(preview.persist,false);
  await page.evaluate(()=>window.__iconTheme.applyTheme("light"));
  await page.waitForFunction(()=>window.__iconCalls.length === 4);
  assert.deepEqual(await page.evaluate(()=>window.__iconCalls[3]),light,"discard restores the committed icon");
  if (process.argv.includes("--write-default")) {
    // The build-time Windows fallback is the same generated artwork. The
    // runtime Rust encoder uses the identical documented ICO directory layout.
    const header = Buffer.alloc(6 + 16 * sizes.length);
    header.writeUInt16LE(1,2);
    header.writeUInt16LE(sizes.length,4);
    let offset = header.length;
    const pngs = dark.frames.map(({size,png},i)=>{
      const bytes = Buffer.from(png,"base64"), entry=6+i*16;
      header[entry]=header[entry+1]=size%256;
      header.writeUInt16LE(1,entry+4);
      header.writeUInt16LE(32,entry+6);
      header.writeUInt32LE(bytes.length,entry+8);
      header.writeUInt32LE(offset,entry+12);
      offset+=bytes.length;
      return bytes;
    });
    await writeFile(new URL("../src-tauri/icons/icon.ico",import.meta.url),Buffer.concat([header,...pngs]));
    // Tauri also consumes PNG assets for the initial window and bundle.
    // Keep those fallbacks aligned with the executable's ICO artwork.
    for (const [name,size] of [["32x32.png",32],["128x128.png",128],["128x128@2x.png",256],["icon.png",256]]) {
      await writeFile(new URL("../src-tauri/icons/"+name,import.meta.url),pngs[sizes.indexOf(size)]);
    }
  }
  console.log("Task icon: nine PNG sizes, dark/light raster fidelity, duplicate suppression, preview coalescing and rollback passed.");
} finally {
  await browser?.close();
  server.kill();
}
