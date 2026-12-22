import assert from "node:assert/strict";
import {test} from "node:test";
import {portsForProcess,htmlPortsForProcess} from "../src/lib/port-association.ts";

const owner={pid:1800,startedAt:1760000000};
const html=(pid,startedAt,port,state="html",url="http://127.0.0.1:5173/")=>
  ({pid,startedAt,port,bindings:["127.0.0.1"],http:{state,url}});
test("web actions only match verified HTML and the exact process generation",()=>{
  const candidates=[
    html(1800,1760000000,5900,"html","http://127.0.0.1:5900/"),
    html(1800,1760000000,5173),
    html(1800,1760000000,3000,"http"),
    html(1800,1760000001,4000),
    html(1880,1760000000,5000),
    html(1800,null,6000),
    html(1800,1760000000,7000,"not-checked"),
    html(1800,1760000000,8000,"html",""),
  ];
  assert.equal(portsForProcess(candidates,owner).length,5);
  assert.deepEqual(htmlPortsForProcess(candidates,owner).map(row=>row.port),[5173,5900]);
  assert.deepEqual(htmlPortsForProcess(candidates,{pid:1800,startedAt:1760000003}),[]);
  assert.deepEqual(htmlPortsForProcess(candidates,{pid:1880,startedAt:1760000000}).map(p=>p.port),[5000]);
});
test("HTML filtering never mutates the native snapshot and works with missing HTTP identity",()=>{
  const entries=[html(12,25,1234),{pid:12,startedAt:25,port:5678,http:null}];
  assert.deepEqual(htmlPortsForProcess(entries,{pid:12,startedAt:25}).map(x=>x.port),[1234]);
  assert.equal(entries[0].port,1234);
  assert.equal(entries[1].http,null);
});
