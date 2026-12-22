import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {
  DEFAULT_SERVICE_COLUMNS,DEFAULT_SERVICE_COLUMN_ORDER,SERVICE_COLUMN_DEFS,serviceColumns,serviceWidths,
  moveServiceColumn,toggleServiceColumn,serviceVisible,
} from "../src/lib/services-columns.ts";
import {reorderVisibleColumnSlots} from "../src/lib/table-columns.ts";
const services=[
  {name:"Spooler",displayName:"Print Spooler",description:"Print queue",
    state:"Running",startMode:"Auto",processId:515,executable:"C:\\Windows\\System32\\spoolsv.exe",
    canStop:true,canPauseContinue:false},
  {name:"W32Time",displayName:"Windows Time",description:null,
    state:"Stopped",startMode:"Manual",processId:null,executable:null,
    canStop:false,canPauseContinue:false},
  {name:"WinDefend",displayName:"Defender Service",description:"Antimalware",
    state:"Running",startMode:"Auto",processId:404,executable:"C:\\Program Files\\Defender\\service.exe",
    canStop:false,canPauseContinue:false},
  {name:"Idle",displayName:"No activity",description:null,
    state:"Stopped",startMode:"Disabled",processId:null,executable:null,
    canStop:false,canPauseContinue:false},
];
test("service column schema validates visibility, order, duplicates and unavailable keys",()=>{
  assert.deepEqual(serviceColumns(null),DEFAULT_SERVICE_COLUMNS);
  assert.deepEqual(serviceColumns(["state","name","state","unknown"]),["state","name"]);
  assert.deepEqual(serviceColumns([]),["name"]);
  assert.deepEqual(serviceColumns(new Array(41).fill("name")),DEFAULT_SERVICE_COLUMNS);
  assert.equal(new Set(SERVICE_COLUMN_DEFS.map(col=>col.key)).size,SERVICE_COLUMN_DEFS.length);
});
test("service header reorders without resetting width or visibility",()=>{
  const original=["name","state","startMode","processId"];
  assert.deepEqual(moveServiceColumn(original,"name",3),["state","startMode","processId","name"]);
  assert.deepEqual(moveServiceColumn(original,"startMode",0),["startMode","name","state","processId"]);
  assert.deepEqual(moveServiceColumn(original,"state",100),["name","startMode","processId","state"]);
  assert.deepEqual(moveServiceColumn(original,"state",NaN),original);
  assert.deepEqual(toggleServiceColumn(original,"state"),["name","startMode","processId"]);
  assert.deepEqual(toggleServiceColumn(original,"name"),original);
  assert.deepEqual(toggleServiceColumn(original,"executable"),[...original,"executable"]);
  assert.deepEqual(original,["name","state","startMode","processId"]);
});
test("a hidden service column returns to its custom position after reorder and hide",()=>{
  const initial=[...DEFAULT_SERVICE_COLUMNS];
  const firstVisible=toggleServiceColumn(initial,"description",DEFAULT_SERVICE_COLUMN_ORDER);
  const reordered=moveServiceColumn(firstVisible,"description",1);
  const rememberedOrder=reorderVisibleColumnSlots(
    DEFAULT_SERVICE_COLUMN_ORDER,firstVisible,reordered,
  );
  const hidden=toggleServiceColumn(reordered,"description",rememberedOrder);
  assert.deepEqual(toggleServiceColumn(hidden,"description",rememberedOrder),reordered);
});
test("service widths reject non-finite, excessive and unknown values",()=>{
  assert.deepEqual(serviceWidths({name:420,state:101,startMode:-20,processId:NaN,foo:50}),
    {name:420,state:101});
  assert.deepEqual(serviceWidths({name:10,state:701,executable:"300"}),{});
});
test("service filters and stable sort only use actual SCM data",()=>{
  assert.deepEqual(serviceVisible(services,"","running","name",false).map(s=>s.name),["WinDefend","Spooler"]);
  assert.deepEqual(serviceVisible(services,"","stopped","name",false).map(s=>s.name),["Idle","W32Time"]);
  assert.deepEqual(serviceVisible(services,"","disabled","name",false).map(s=>s.name),["Idle"]);
  assert.deepEqual(serviceVisible(services,"","automatic","name",false).map(s=>s.name),["WinDefend","Spooler"]);
  assert.deepEqual(serviceVisible(services,"515","all","name",false).map(s=>s.name),["Spooler"]);
  assert.deepEqual(serviceVisible(services,"antimalware","all","name",false).map(s=>s.name),["WinDefend"]);
  assert.deepEqual(serviceVisible(services,"","all","processId",true).map(s=>s.name),["Spooler","WinDefend","Idle","W32Time"]);
});
test("services are a dedicated Processes-style table, not the abandoned generic inventory",()=>{
  const app=readFileSync(new URL("../src/app.tsx",import.meta.url),"utf8");
  const service=readFileSync(new URL("../src/components/services-workspace.tsx",import.meta.url),"utf8");
  const css=readFileSync(new URL("../src/components/services-workspace.css",import.meta.url),"utf8");
  assert(app.includes("<ServicesWorkspace onInspectProcess"));
  assert(!app.includes("<SystemInventoryPanel"));
  assert(service.includes("useTableVirtualRows"));
  assert(service.includes("useTableColumnInteractions"));
  assert(service.includes("<VirtualTableRows"));
  const processes=readFileSync(new URL("../src/components/process-table.tsx",import.meta.url),"utf8");
  assert(processes.includes("useTableVirtualRows") && processes.includes("useTableColumnInteractions"),
    "Both workspaces must use the identical shared column and virtualizer hooks");
  const virtual=readFileSync(new URL("../src/hooks/use-table-virtual-rows.ts",import.meta.url),"utf8");
  assert(virtual.includes('from "@tanstack/react-virtual"'));
  assert(!service.includes('window.addEventListener("pointermove"'),
    "Services must not implement independent pointer interactions");
  assert(service.includes('className="process-columns process-table-head services-table-head"'));
  assert(service.includes('className="process-row services-row"')||
    service.includes('"process-row services-row"'));
  assert(service.includes("onContextMenu={contextHeader}"));
  const shared=readFileSync(new URL("../src/hooks/use-table-column-interactions.ts",import.meta.url),"utf8");
  assert(shared.includes("columnInsertionIndex"));
  assert(shared.includes('window.addEventListener("pointercancel", cancel)'));
  assert(shared.includes('requestAnimationFrame(paint)'));
  assert(service.includes('invoke("change_service"'));
  assert(css.includes(".services-row-cells"));
});
test("20,000 service row search/sort remains bounded and non-mutating",()=>{
  const large=Array.from({length:20_000},(_,index)=>({
    ...services[index%4],name:"svc"+index,displayName:"Service "+index,
  }));
  const now=performance.now();
  const found=serviceVisible(large,"service","all","name",false);
  assert.equal(found.length,20_000);
  assert(performance.now()-now<2500,"Services sort exceeded generous CPU budget");
  assert.equal(large[0].name,"svc0");
});
