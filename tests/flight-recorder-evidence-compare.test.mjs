import {test} from "node:test";
import assert from "node:assert/strict";
import {compareRecorderEvidence} from "../src/lib/flight-recorder-compare.ts";

function frame(seq,evidence){
 return {sequence:seq,capturedAt:seq*1000,cpu:30,usedMemory:40,
  totalMemory:100,processCount:10,durationMs:2,totalIoBytesPerSec:12,
  topCpu:[],topIo:[],evidence};
}
const point=(name,value,at,extra={})=>({
 id:"ohm:/amdcpu/0/temp",name,group:"Hardware",unit:"°C",source:"OHM",
 at,value,...extra,
});
test("same-source evidence differences keep units and signed independent timestamps",()=>{
 const before=frame(10,[
  point("CPU Package",54,9400),
  {id:"disk:0",name:"Disk 0 · Active",group:"Disk",unit:"%",
    source:"PDH",at:10200,value:21},
 ]);
 const after=frame(20,[
  point("CPU Package",73,20300),
  {id:"disk:0",name:"Disk 0 · Active",group:"Disk",unit:"%",
    source:"PDH",at:19800,value:95},
 ]);
 const rows=compareRecorderEvidence(before,after);
 assert.equal(rows.length,2);
 assert.equal(rows[0].delta,19);
 assert.equal(rows[0].beforeOffsetMs,-600);
 assert.equal(rows[0].afterOffsetMs,300);
 assert.equal(rows[1].delta,74);
});
test("never join recycled resource ID with different provider or measurement",()=>{
 const original=frame(10,[point("CPU Package",50,10000)]);
 const swapped=frame(20,[point("CPU Package",80,20000,{source:"Other"}),
  point("GPU temperature",74,20000)]);
 const rows=compareRecorderEvidence(original,swapped);
 assert(rows.every(x=>x.delta===null));
 assert.equal(rows[0].before,50);
 assert(rows.some(x=>x.after===80));
});
test("missing or stale samples remain null, not zero or invented delta",()=>{
 const original=frame(10,[point("CPU Package",50,10000)]);
 const stale=frame(20,[point("CPU Package",60,15000)]);
 const rows=compareRecorderEvidence(original,stale);
 assert.equal(rows.length,1);
 assert.equal(rows[0].after,null);
 assert.equal(rows[0].delta,null);
 assert.deepEqual(compareRecorderEvidence(original,stale,0),[]);
});
test("bounded deterministic compare at 20+ disk instruments",()=>{
 const generate=(frameAt,value)=>Array.from({length:24},(_,i)=>({
  id:"disk:"+i,name:"Disk "+i+" · Active",group:"Disk",unit:"%",
  value:value+i,source:"PDH",at:frameAt,
 }));
 const a=frame(10,generate(10000,4));
 const b=frame(20,generate(20000,14));
 const rows=compareRecorderEvidence(a,b,8);
 assert.equal(rows.length,8);
 assert(rows.every(row=>row.delta===10));
});
