import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {PROCESS_PRIORITY_CHOICES,priorityLabel} from "../src/lib/process-actions.ts";

const read=path=>readFileSync(new URL(path,import.meta.url),"utf8");

test("process priority menu has exact Windows levels minus dangerous Realtime",()=>{
  assert.deepEqual(PROCESS_PRIORITY_CHOICES.map(x=>x.value),
    ["high","aboveNormal","normal","belowNormal","idle"]);
  assert.equal(priorityLabel("normal"),"Normal");
  assert.equal(priorityLabel("realtime"),"Realtime (read-only)");
  assert.equal(priorityLabel("unavailable"),"Unavailable");
  assert.equal(new Set(PROCESS_PRIORITY_CHOICES.map(x=>x.value)).size,5);
});
test("context actions avoid duplicates, perform on-demand priority query and preserve exact-process protections",()=>{
  const context=read("../src/components/process-context-menu.tsx");
  const app=read("../src/app.tsx");
  const native=read("../src-tauri/src/process_actions.rs");
  assert(context.includes('label:"Open file location"'));
  assert(context.includes('label:"Set priority"'));
  assert(context.includes('label:"Copy"'));
  assert(!context.includes("Copy process ID"));
  assert(context.includes('get_process_priority'));
  assert(app.includes('reveal_process_executable'));
  assert(app.includes('set_process_priority_exact'));
  assert(app.includes("get_process_identity"));
  assert(app.includes("creationTicks: row.creationTicks"),
    "Both reveal and terminate identity queries must pin the full native FILETIME");
  assert(context.includes("creationTicks:row.creationTicks"),
    "Priority read must pin the selected exact process identity");
  const commands = read("../src-tauri/src/lib.rs");
  assert(commands.includes("if expected == 0 || expected != ticks"),
    "Native identity query must reject PID reuse within one second");
  assert(commands.includes('expected != &result.creation_ticks'),
    "Priority read must reject a different exact creation token");
  assert(app.includes('next==="high"'));
  assert(native.includes("verify_exact(creation_ticks)"));
  assert(native.includes("current != expected"));
  assert(native.includes("SHOpenFolderAndSelectItems"));
  assert(native.includes("QueryFullProcessImageNameW"));
  assert(native.includes("requested_class(next_class)"));
  assert(native.includes('value == "realtime"'));
});
test("context menus follow domain intent and do not duplicate actions already performed by right-click",()=>{
  const services=read("../src/components/services-workspace.tsx");
  const startup=read("../src/components/startup-apps-panel.tsx");
  const hardware=read("../src/components/hardware-panel.tsx");
  const devices=read("../src/components/devices-panel.tsx");
  const ports=read("../src/components/ports-panel.tsx");
  const performance=read("../src/components/performance-chart.tsx");
  for(const content of [services,startup,hardware,devices,ports])
    assert(content.includes("submenu:"),"Secondary metadata should live in a Copy submenu");
  assert(hardware.includes("selected.id !== sensor?.id"),
    "Inspect sensor is relevant only when the context target is not already inspected");
  assert(!devices.includes('label:"Inspect device"'));
  assert(!performance.includes('label:"NUMA nodes",disabled:true'));
});
