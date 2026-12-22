import assert from "node:assert/strict";
import {mkdirSync,existsSync} from "node:fs";
import {resolve} from "node:path";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";

// Explicit screenshot capture requested by the user. Browser-only preview
// fixtures are visibly non-native and never imply live Windows measurements.
const url="http://127.0.0.1:1434";
const server=spawn(process.execPath,[
 fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
 "--host","127.0.0.1","--port","1434","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try{
 let available=false;
 for(let i=0;i<150;i++){
  try{if((await fetch(url)).ok){available=true;break;}}catch{}
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 assert(available,"Process density preview failed to start");
 const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
 const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
 browser=await chromium.launch({
  executablePath:process.env.TASK_BROWSER_PATH||(existsSync(chrome)?chrome:edge),
  headless:true,args:["--no-first-run","--disable-extensions"],
 });
 const page=await browser.newPage({viewport:{width:1536,height:960},deviceScaleFactor:1});
 const errors=[];
 page.on("pageerror",error=>errors.push(error.message));
 await page.goto(url+"/?processes=900",{waitUntil:"domcontentloaded"});
 await page.getByRole("heading",{name:"Processes",exact:true}).waitFor();
 await page.waitForFunction(()=>document.querySelectorAll(".process-row").length>=15);
 const trigger=page.getByRole("button",{name:"Process row density",exact:true});
 assert.equal(await trigger.innerText(),"Medium");
 async function choose(label){
  await trigger.click();
  await page.getByRole("menuitemradio",{name:new RegExp("^"+label)}).click();
  await page.waitForFunction(text=>
   Math.abs(document.querySelector(".process-row")?.getBoundingClientRect().height-
   (text==="Compact"?18:text==="Medium"?30:36))<.1,label);
 }
 await choose("Wide");
 assert.equal(await page.locator(".process-row").first().evaluate(el=>el.getBoundingClientRect().height),36);
 await choose("Medium");
 assert.equal(await page.locator(".process-row").first().evaluate(el=>el.getBoundingClientRect().height),30);
 await choose("Compact");
 assert.equal(await page.locator(".process-row").first().evaluate(el=>el.getBoundingClientRect().height),18);
 // Keep the three choices visible in the actual rendered UI.
 await trigger.click();
 await page.getByRole("menuitemradio",{name:/^Compact/}).waitFor();
 const output=resolve("artifacts/task-processes-density-18px.jpg");
 mkdirSync(resolve("artifacts"),{recursive:true});
 await page.screenshot({path:output,type:"jpeg",quality:88,fullPage:false,animations:"disabled"});
 const virtualized=await page.locator(".process-row").count();
 // Validate anchored scrolling while changing mode under a nontrivial roster.
 await page.keyboard.press("Escape");
 const viewport=page.locator(".process-table-scroll");
 await viewport.evaluate(el=>{el.scrollTop=18*100;});
 await page.waitForFunction(()=>document.querySelector(".process-table-scroll")?.scrollTop>=1750);
 const beforeIndex=await viewport.evaluate(el=>el.scrollTop/18);
 await choose("Wide");
 const afterIndex=await viewport.evaluate(el=>el.scrollTop/36);
 assert(Math.abs(beforeIndex-afterIndex)<2,
   "Density change should preserve the first visible process identity");
 await choose("Compact");
 const narrow=[];
 for(const width of [1080,900,780]){
  await page.setViewportSize({width,height:780});
  const geometry=await page.evaluate(()=>({
   scroll:document.documentElement.scrollWidth,
   client:document.documentElement.clientWidth,
   visible:!!document.querySelector(".process-density-select .compact-select-trigger"),
  }));
  narrow.push({width,...geometry});
  assert(geometry.scroll<=geometry.client+2,"App horizontal overflow at "+width+"px");
  assert(geometry.visible,"Density control missing at "+width+"px");
 }
 assert.deepEqual(errors,[],"Browser errors");
 console.log(JSON.stringify({screenshot:output,density:"compact",pitch:18,
  total:900,virtualized,anchoredRow:beforeIndex,narrow,errors:errors.length}));
}finally{
 await browser?.close();
 server.kill();
}
