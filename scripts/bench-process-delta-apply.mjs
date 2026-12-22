import assert from "node:assert/strict";
import {performance} from "node:perf_hooks";
import {applyProcessEnvelope} from "../src/lib/process-delta.ts";
const sample=pid=>({
  pid,parentPid:null,startedAt:1760000000,creationTicks:String(130000000000000000n+BigInt(pid)),
  name:"sample-"+pid+".exe",executable:"C:\\Apps\\sample-"+pid+".exe",
  cpu:1,cpuReady:true,cycleCpu:1.5,memory:102400,workingSet:204800,
  virtualMemory:600000,readBytesPerSec:200,writtenBytesPerSec:300,
  readBytesTotal:10000,writtenBytesTotal:20000,threadCount:4,handleCount:80,
  basePriority:8,sessionId:1,pageFaults:20,peakWorkingSet:409600,
  peakVirtualMemory:950000,
});
// Reference implementation of the previous two-Map merge algorithm.
// Both implementations decode the same schema-v2 flat sparse packets. This
// isolates the hot-path collection strategy, not browser/React rendering.
const fields=["cpu","cpuReady","cycleCpu","memory","workingSet","virtualMemory",
  "readBytesPerSec","writtenBytesPerSec","readBytesTotal","writtenBytesTotal",
  "threadCount","handleCount","basePriority","sessionId","pageFaults",
  "peakWorkingSet","peakVirtualMemory"];
const mapReference=(previous,packet)=>{
  const rowsByPid=new Map(previous.rows.map(row=>[row.pid,row]));
  const changed=new Map();
  for(const [pid,mask,...values] of packet.data.updated){
    const old=rowsByPid.get(pid);
    const next={...old};
    let index=0;
    for(let bit=0;bit<fields.length;bit++)if(mask&(1<<bit)){
      next[fields[bit]]=values[index++];
    }
    changed.set(pid,next);
    rowsByPid.set(pid,next);
  }
  return {...packet.data.snapshot,rows:previous.rows.map(row=>changed.get(row.pid)??row)};
};
const percentile=(items,p)=>items[Math.min(items.length-1,Math.floor((items.length-1)*p))];
const sizes=(process.argv[2]??"1000,5000,20000").split(",").map(Number);
const reports=[];
for(const n of sizes){
  const rows=Array.from({length:n},(_,i)=>sample(100+i));
  const prior={sequence:42,processCount:n,rows};
  const fraction=Number(process.env.TASK_DELTA_CHANGED_FRACTION??0.2);
  const updated=[];
  for(let i=0;i<n;i++)if(i%Math.max(1,Math.round(1/fraction))===0){
    updated.push([rows[i].pid,1<<0|1<<3|1<<6,5.5,300000,1000]);
  }
  const packet={kind:"delta",data:{schemaVersion:2,baseSequence:42,snapshot:{
    sequence:43,processCount:n,rows:[],capturedAt:1760000000,cpu:20,
  },updated,added:[],removed:[]}};
  for(let i=0;i<8;i++){applyProcessEnvelope(prior,packet);mapReference(prior,packet);}
  const durations={linear:[],maps:[]};
  for(let i=0;i<60;i++){
    for(const variant of (i&1)?["maps","linear"]:["linear","maps"]){
      const start=performance.now();
      const result=variant==="linear"?applyProcessEnvelope(prior,packet):mapReference(prior,packet);
      durations[variant].push(performance.now()-start);
      assert.equal(result.rows.length,n);
      assert.strictEqual(result.rows[1],rows[1]);
      assert.equal(result.rows[0].memory,300000);
    }
  }
  for(const values of Object.values(durations))values.sort((a,b)=>a-b);
  const p50Linear=percentile(durations.linear,0.5);
  const p50Maps=percentile(durations.maps,0.5);
  reports.push({processes:n,updates:updated.length,
    linearP50Ms:Number(p50Linear.toFixed(3)),linearP90Ms:Number(percentile(durations.linear,0.9).toFixed(3)),
    mapsP50Ms:Number(p50Maps.toFixed(3)),mapsP90Ms:Number(percentile(durations.maps,0.9).toFixed(3)),
    medianSpeedup:Number((p50Maps/p50Linear).toFixed(2))});
}
console.log(JSON.stringify({reports},null,2));
