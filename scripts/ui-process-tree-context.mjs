import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright-core";

// Browser preview exercises tree geometry and menus, but never changes native processes.
const url="http://127.0.0.1:1437";
const server=spawn(process.execPath,[
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js",import.meta.url)),
  "--host","127.0.0.1","--port","1437","--strictPort",
],{stdio:"ignore",windowsHide:true});
let browser;
try{
  let ready=false;
  for(let i=0;i<100;i++){
    try{if((await fetch(url)).ok){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(ready,"Task preview server unavailable");
  const chrome="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser=await chromium.launch({
    executablePath:process.env.TASK_BROWSER_PATH||(existsSync(chrome)?chrome:edge),
    headless:true,args:["--no-first-run","--disable-extensions"],
  });
  const context=await browser.newContext({viewport:{width:1440,height:900},permissions:["clipboard-read","clipboard-write"]});
  const page=await context.newPage();
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.goto(url,{waitUntil:"domcontentloaded"});
  await page.locator(".process-row").first().waitFor();
  const treeButton=page.getByRole("button",{name:"Process tree"});
  if(await treeButton.getAttribute("aria-pressed")==="false")await treeButton.click();
  await page.locator(".table-minwidth[role='treegrid']").waitFor();
  const parents=page.locator(".process-row[aria-expanded]");
  await parents.first().waitFor();
  const keys=await parents.evaluateAll(nodes=>nodes.map(n=>n.dataset.process));
  const rootKey=keys.find(key=>Number(key.split(":")[0])>4);
  assert(rootKey,"Expected at least one non-system process parent");
  const root=()=>page.locator('.process-row[data-process="'+rootKey+'"]');
  const openRoot=async()=>{
    await root().click({button:"right"});
    await page.getByRole("menu",{name:/Actions for/}).waitFor();
    const treeAction=page.getByRole("menuitem",{name:"Process tree",exact:true});
    await treeAction.hover();
    const tree=page.getByRole("menu",{name:"Process tree"});
    await tree.waitFor();
    return tree;
  };
  let tree=await openRoot();
  assert.equal(await tree.getByRole("menuitem",{name:/End process tree/}).isDisabled(),true,
    "Browser preview cannot terminate a real tree");
  assert.equal(await page.getByRole("menuitem",{name:"Set priority for process tree"}).isDisabled(),true);
  assert(await tree.getByRole("menuitem",{name:"Copy entire tree (TSV)"}).count()===1);
  const selectedBefore=await page.locator(".process-row[aria-selected='true']").count();
  assert.equal(selectedBefore,1,"Right-click still selects exactly the root");

  const originalExpanded=await root().getAttribute("aria-expanded");
  if(originalExpanded==="true"){
    await tree.getByRole("menuitem",{name:"Collapse branch"}).click();
    assert.equal(await root().getAttribute("aria-expanded"),"false");
  }else{
    await tree.getByRole("menuitem",{name:"Expand branch"}).click();
    assert.equal(await root().getAttribute("aria-expanded"),"true");
  }
  tree=await openRoot();
  await tree.getByRole("menuitem",{name:"Expand all descendants"}).click();
  assert.equal(await root().getAttribute("aria-expanded"),"true");
  tree=await openRoot();
  const visibleAction=tree.getByRole("menuitem",{name:"Select visible branch"});
  assert.equal(await visibleAction.isDisabled(),false,
    "Expanded tree offers actual visible descendants for selection");
  await visibleAction.click();
  const selectionCount=await page.locator(".process-row[aria-selected='true']").count();
  assert(selectionCount>1,"Selecting visible tree branch includes multiple processes");

  tree=await openRoot();
  assert.equal(await page.getByRole("menu",{name:/Actions for .* selected processes/}).count(),1,
    "Right click on the selected tree root retains the multi-selection");
  await tree.getByRole("menuitem",{name:"Copy entire tree (TSV)"}).click();
  const clipboard=await page.evaluate(()=>navigator.clipboard.readText());
  assert.match(clipboard,/Depth\tExecutable name\tPID\tImage path/);
  assert(clipboard.split("\n").length>2,"Full tree copy includes root and children");

  // Right-click on the chevron itself must use the process menu, not a
  // table-column menu or generic workspace menu.
  const toggle=root().locator(".process-tree-toggle");
  await toggle.click({button:"right"});
  await page.getByRole("menuitem",{name:"Process tree",exact:true}).waitFor();
  assert.equal(await page.getByRole("menu",{name:"Process columns"}).count(),0);
  await page.keyboard.press("Escape");

  tree=await openRoot();
  await tree.getByRole("menuitem",{name:"Collapse all descendants"}).click();
  assert.equal(await root().getAttribute("aria-expanded"),"false");
  assert.equal(await page.locator(".process-row[aria-selected='true']").count(),1,
    "Collapsed descendants must be pruned from visible selection");
  tree=await openRoot();
  assert.equal(await tree.getByRole("menuitem",{name:"Select visible branch"}).isDisabled(),true,
    "Collapsed descendants are not implicitly added to a selection");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await treeButton.click();
  await page.locator(".table-minwidth[role='grid']").waitFor();
  await page.locator(".process-row").first().click({button:"right"});
  assert.equal(await page.getByRole("menuitem",{name:"Process tree",exact:true}).count(),0,
    "Flat Processes view must not expose tree actions");
  await page.keyboard.press("Escape");
  await treeButton.click();
  await page.locator(".table-minwidth[role='treegrid']").waitFor();
  const filter=page.getByRole("textbox",{name:"Search processes"});
  await filter.fill("pid:"+rootKey.split(":")[0]);
  await root().waitFor();
  assert.equal(await root().getAttribute("aria-expanded"),null,
    "Filtered-only root cannot expose visible descendants");
  tree=await openRoot();
  assert.equal(await tree.getByRole("menuitem",{name:"Select visible branch"}).isDisabled(),true);
  await tree.getByRole("menuitem",{name:"Copy entire tree (TSV)"}).click();
  const filteredTree=await page.evaluate(()=>navigator.clipboard.readText());
  assert(filteredTree.split("\n").length>2,
    "Explicit full tree copy includes filtered-out descendant identities");
  assert.deepEqual(errors,[],"No uncaught errors");
  console.log("PASS: tree context menus, collapse/expand all, visible selection, bulk preservation, full-tree copy, native protections");
}finally{
  await browser?.close();
  server.kill();
}