import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";

const origin="http://127.0.0.1:1487/";
const fixture=origin+"tests/fixtures/process-efficiency-mode.html";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1487","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try {
  let ready=false;
  for(let i=0;i<100;i++){
    try{if((await fetch(origin)).ok){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(ready,"Efficiency Mode fixture server unavailable");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:edge,
    headless:true,args:["--disable-extensions","--no-first-run"]});
  const page=await browser.newPage({viewport:{width:900,height:1000}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.goto(fixture,{waitUntil:"domcontentloaded"});
  await page.getByTestId("active-process").waitFor();

  const calls=()=>page.evaluate(()=>({
    reads:window.__efficiencyCalls.reads.slice(),
    sets:window.__efficiencyCalls.sets.slice(),
  }));
  let observed=await calls();
  assert.deepEqual(observed.reads,[],"no ambient read before explicit inspection");
  assert.deepEqual(observed.sets,[],"no mutation before explicit inspection");

  await page.getByRole("button",{name:"Inspect process Efficiency Mode"}).click();
  await page.getByText("Baseline (neither leg observed)",{exact:true}).waitFor();
  observed=await calls();
  assert.deepEqual(observed.reads,[{pid:6101,creationTicks:"134379700000000181"}]);
  assert.deepEqual(observed.sets,[]);

  await page.getByRole("button",{name:"Review Efficiency Mode"}).click();
  await page.getByRole("group",{name:"Confirm composite Efficiency Mode change"}).waitFor();
  assert.equal((await calls()).sets.length,0,
    "Review must not execute the composite mutation");
  await page.getByRole("button",{name:"Cancel",exact:true}).click();
  assert.equal((await calls()).sets.length,0,"Cancel must not mutate");

  await page.getByRole("button",{name:"Review Efficiency Mode"}).click();
  await page.getByRole("button",{name:"Apply composite Efficiency Mode"}).click();
  await page.getByText("Efficiency Mode (both legs observed)",{exact:true}).waitFor();
  observed=await calls();
  assert.deepEqual(observed.sets[0],{
    pid:6101,creationTicks:"134379700000000181",
    expectedPriorityClass:"belowNormal",expectedControlMask:4,expectedStateMask:4,
    targetPriorityClass:"idle",targetControlMask:5,targetStateMask:5,
  },"the reviewed target preserves unrelated policy bit 4 and changes only the Low/EcoQoS legs");

  await page.getByRole("button",{name:"Review Efficiency Mode restore"}).click();
  await page.getByRole("button",{name:"Restore captured policy"}).click();
  await page.getByText("Baseline (neither leg observed)",{exact:true}).waitFor();
  observed=await calls();
  assert.deepEqual(observed.sets[1],{
    pid:6101,creationTicks:"134379700000000181",
    expectedPriorityClass:"idle",expectedControlMask:5,expectedStateMask:5,
    targetPriorityClass:"belowNormal",targetControlMask:4,targetStateMask:4,
  },"restore sends the exact captured triple as target and the observed triple as expected");
  assert.equal(await page.getByRole("button",{name:"Review Efficiency Mode restore"}).count(),0,
    "restore is no longer offered after a verified restoration");

  await page.getByRole("button",{name:"Inject composite failure"}).click();
  await page.getByRole("button",{name:"Review Efficiency Mode"}).click();
  await page.getByRole("button",{name:"Apply composite Efficiency Mode"}).click();
  await page.getByRole("alert").filter({hasText:"Process EcoQoS policy changed since inspection"}).waitFor();
  assert.equal(await page.getByText("Efficiency Mode (both legs observed)",{exact:true}).count(),0,
    "a failed composite must not keep showing a success state");
  await page.getByRole("button",{name:"Refresh Efficiency Mode"}).click();
  await page.getByText("Baseline (neither leg observed)",{exact:true}).waitFor();
  assert.equal((await calls()).sets.length,3,"exactly one mutation per confirmation");
  await page.getByRole("button",{name:"Clear failure"}).click();

  // Selection reset: the next process must not inherit a prior read/mutation view.
  await page.getByRole("button",{name:"Next process"}).click();
  await page.getByTestId("active-process").getByText("protected-test.exe").waitFor();
  await page.getByRole("button",{name:"Inspect process Efficiency Mode"}).waitFor();
  assert.equal(await page.getByText("Baseline (neither leg observed)",{exact:true}).count(),0,
    "state must reset when the selected process changes");
  await page.getByRole("button",{name:"Inspect process Efficiency Mode"}).click();
  await page.getByRole("alert").filter({hasText:"Windows protected/PPL processes"}).waitFor();
  assert.equal(await page.getByRole("button",{name:"Review Efficiency Mode"}).count(),0,
    "protected/PPL processes must have no composite mutation control");

  await page.getByRole("button",{name:"Next process"}).click();
  await page.getByTestId("active-process").getByText("already-efficient.exe").waitFor();
  await page.getByRole("button",{name:"Inspect process Efficiency Mode"}).click();
  await page.getByText("Efficiency Mode (both legs observed)",{exact:true}).waitFor();
  assert.equal(await page.getByRole("button",{name:"Review Efficiency Mode restore"}).count(),0,
    "no restore is invented when Task did not capture the pre-efficiency state");
  assert.equal(await page.locator("text=does not expose its pre-Efficiency priority").count(),1,
    "the UI must explain why no restore is offered");
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,view:"isolated lane-A fixture",
    explicitReads:(await calls()).reads.length,confirmedMutations:3,
    cancelledMutation:false,cancelWrites:0,preservedUnrelatedMaskBit:true,
    protectedRefusal:true,alreadyEfficientNoInventedRestore:true,stateReset:true,
    errors:0},null,2));
} finally {
  await browser?.close();
  server.kill();
}
