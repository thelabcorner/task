import test from "node:test";
import assert from "node:assert/strict";
import {filterPnpDevices,pnpRows,pnpStatus} from "../src/lib/pnp-device-model.ts";
const device=(id,extra={})=>({id,name:id,class:"Net",className:"Network adapters",manufacturer:"Vendor",service:"",location:"",hardwareIds:[],parent:null,driverVersion:null,driverProvider:null,driverInf:null,present:true,status:8,problem:0,canEnable:false,canDisable:true,...extra});
test("device filtering distinguishes absent devices, failures and unknown status",()=>{
 const items=[device("A"),device("B",{present:false,problem:null}),device("C",{problem:22}),device("D",{problem:null}),device("E",{problem:43,hardwareIds:["PCI\\VEN_1234"]})];
 assert.deepEqual(filterPnpDevices(items,"",false,false).map(x=>x.id),["A","C","D","E"]);
 assert.deepEqual(filterPnpDevices(items,"",true,true).map(x=>x.id),["C","E"]);
 assert.deepEqual(filterPnpDevices(items,"vendor ven_1234",true,false).map(x=>x.id),["E"]);
 assert.deepEqual(items.map(pnpStatus),["OK","Not present","Disabled","Unknown","Problem 43"]);
});
test("type view preserves deterministic identity and expansion",()=>{
 const items=[device("B"),device("A"),device("C",{className:"Display adapters"})];
 assert.deepEqual(pnpRows(items,"type",new Set()).map(x=>x.key),["group:Display adapters","device:C","group:Network adapters","device:A","device:B"]);
 assert.deepEqual(pnpRows(items,"type",new Set(["group:Network adapters"])).map(x=>x.key),["group:Display adapters","device:C","group:Network adapters"]);
 assert.equal(pnpRows(items,"type",new Set(["group:Network adapters"]),true).length,5);
});
test("connection tree matches case-insensitive IDs and never loses orphan or cyclic nodes",()=>{
 const items=[device("ROOT"),device("Child",{parent:"root"}),device("Grandchild",{parent:"CHILD"}),device("Orphan",{parent:"Missing"}),device("X",{parent:"Y"}),device("Y",{parent:"X"}),device("Self",{parent:"Self"})];
 const rows=pnpRows(items,"connection",new Set());
 assert.equal(rows.length,items.length);
 assert.equal(new Set(rows.map(x=>x.key)).size,items.length);
 assert.equal(rows.find(x=>x.device.id==="Grandchild").depth,2);
 const folded=pnpRows(items,"connection",new Set(["device:ROOT"]));
 assert(!folded.some(x=>x.device.id==="Child"||x.device.id==="Grandchild"));
 assert.equal(pnpRows(items,"connection",new Set(["device:ROOT"]),true).length,items.length);
});
test("deep connections use an iterative traversal",()=>{
 const items=Array.from({length:3000},(_,i)=>device(String(i),{parent:i?String(i-1):null}));
 assert.equal(pnpRows(items,"connection",new Set()).length,3000);
});
test("Windows class GUID controls grouping and hidden setup classes are excluded by default",()=>{
 const items=[device("A",{classGuid:"a",classIcon:"icon-a"}),device("B",{classGuid:"b",classIcon:"icon-b"}),device("C",{classGuid:"a",hiddenInManager:true})];
 const visible=filterPnpDevices(items,"",false,false);
 assert.deepEqual(visible.map(d=>d.id),["A","B"]);
 assert.equal(filterPnpDevices(items,"",true,false).length,3);
 const groups=pnpRows(visible,"type",new Set(["group:a","group:b"]));
 assert.deepEqual(groups.map(row=>[row.key,row.classIcon,row.count]),[["group:a","icon-a",1],["group:b","icon-b",1]]);
});
