import {test} from "node:test";
import assert from "node:assert/strict";
import {reconcilePorts,indexPorts,reconcilePortView,filterPortItems,currentPortOwner,portKey} from "../src/lib/ports-model.ts";
const entry=(pid,port,startedAt=10,state="html")=>({pid,port,startedAt,bindings:["127.0.0.1","::1"],http:{state,url:"http://127.0.0.1:"+port+"/",status:200,title:"My Page",contentType:"text/html"}});
const owner=(pid,extra={})=>({pid,startedAt:10,creationTicks:String(pid),name:"App "+pid,executable:"C:/app"+pid+".exe",cpu:10,...extra});
test("identical native census retains entire array; one changed endpoint retains unaffected rows and PID groups",()=>{
  const a=[entry(1,3000),entry(1,3001),entry(2,3002)],b=structuredClone(a),idx=indexPorts(a);
  assert.equal(reconcilePorts(a,b),a);assert.equal(indexPorts(a,idx),idx);
  b[0].http.title="Changed";const next=reconcilePorts(a,b),nextIdx=indexPorts(next,idx);
  assert.notEqual(next,a);assert.equal(next[1],a[1]);assert.equal(next[2],a[2]);
  assert.equal(nextIdx.get(2),idx.get(2));assert.notEqual(nextIdx.get(1),idx.get(1));
  assert.notEqual(portKey(a[0]),portKey({...a[0],startedAt:11}));
});
test("CPU/memory-only observations preserve complete display and filter identity; metadata change invalidates affected owner",()=>{
  const e=[entry(1,3000),entry(2,3001),entry(3,3002)],p=[owner(1),owner(2),owner(3),owner(4)];
  const a=reconcilePortView(e,p),next=p.map(row=>({...row,cpu:99,memory:1000}));
  assert.equal(reconcilePortView(e,next,a),a);assert.equal(filterPortItems(a.items,"","all",null),a.items);
  const b=reconcilePortView(e,next.map(row=>row.pid===2?{...row,name:"New Name"}:row),a);
  assert.equal(a.items[0],b.items[0]);assert.notEqual(a.items[1],b.items[1]);
  assert.equal(filterPortItems(b.items,"new name","all",null)[0],b.items[1]);
  assert.equal(currentPortOwner(a.items[0],next),next[0]);
});
test("query and protocol filters preserve original semantics, exact PID focus and unavailable identities",()=>{
  const e=[entry(1,3000),entry(2,3001,10,"http"),entry(3,3002,null,"no-response"),entry(4,3003,11,"not-checked")];
  const v=reconcilePortView(e,[owner(1),owner(2),owner(3),owner(4)]);
  assert.deepEqual([v.htmlCount,v.httpCount],[1,1]);
  assert.deepEqual(filterPortItems(v.items,"","http",null).map(i=>i.entry.port),[3000,3001]);
  assert.deepEqual(filterPortItems(v.items,"127.0.0.1","other",null).map(i=>i.entry.port),[3002,3003]);
  assert.equal(filterPortItems(v.items,"APP 1","all",1).length,1);
  assert.equal(filterPortItems(v.items,"3000","all",2).length,0);
  assert.equal(v.items[2].process,null);assert.equal(v.items[3].process,null);
  assert.equal(currentPortOwner(v.items[0],[owner(1,{creationTicks:"recycled"})]),null);
  assert.equal(currentPortOwner(v.items[0],[owner(1,{startedAt:11})]),null);
});
test("roster removal, changed binding, empty census and order changes remain exact",()=>{
  const e=[entry(1,3000),entry(2,3001)],p=[owner(1),owner(2)];const a=reconcilePortView(e,p);
  const b=reconcilePortView(e,[p[1]],a);assert.equal(b.items[0].process,null);assert.equal(b.items[1],a.items[1]);
  const incoming=[{...e[1],bindings:["::1"]},e[0]],next=reconcilePorts(e,incoming),c=reconcilePortView(next,p,b);
  assert.deepEqual(c.items.map(i=>i.entry.port),[3001,3000]);assert.equal(c.items[0].address,"::1");
  assert.equal(c.byKey.get(c.items[0].key),c.items[0]);assert.equal(indexPorts([],indexPorts(e)).size,0);
});