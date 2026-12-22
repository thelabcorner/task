import test from "node:test";
import assert from "node:assert/strict";
import {executeWorkspaceBatch,batchSummary} from "../src/lib/workspace-batch.ts";
test("sequential batch reports skipped and failed items separately and continues",async()=>{
 let active=0,peak=0;const progress=[];
 const result=await executeWorkspaceBatch(["a","b","c","d"],{
  name:x=>x,shouldStop:()=>false,skip:x=>x==="b",onProgress:n=>progress.push(n),
  execute:async x=>{active++;peak=Math.max(peak,active);await Promise.resolve();active--;if(x==="c")throw Error("Denied");}
 });
 assert.equal(peak,1);
 assert.deepEqual(result.map(x=>x.status),["succeeded","skipped","failed","succeeded"]);
 assert.deepEqual(progress,[1,2,3,4]);
 assert.equal(batchSummary(result),"2 succeeded · 1 failed · 1 unchanged");
});
test("stop remaining never interrupts in-flight work and never dispatches later rows",async()=>{
 let stop=false;const calls=[],progress=[];
 let resolve;
 const pending=new Promise(r=>{resolve=r});
 const run=executeWorkspaceBatch([1,2,3],{
  name:String,shouldStop:()=>stop,onProgress:n=>progress.push(n),
  execute:async x=>{calls.push(x);await pending;}
 });
 assert.deepEqual(calls,[1]);stop=true;resolve();
 const result=await run;
 assert.deepEqual(calls,[1]);
 assert.deepEqual(result.map(x=>x.status),["succeeded","cancelled","cancelled"]);
 assert.deepEqual(progress,[1]);
 assert.equal(batchSummary(result),"1 succeeded · 0 failed · 2 cancelled");
});
