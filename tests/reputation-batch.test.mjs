import test from "node:test";
import assert from "node:assert/strict";
import { AutoReputationCoordinator, nextReputationBatch, utcDay,
  VT_BATCH_SIZE, VT_MAX_DAILY_REQUESTS, VT_MIN_START_INTERVAL_MS,
} from "../src/lib/reputation-batch.ts";
import { getProcessReputation, getReputationWorkState } from "../src/lib/process-reputation-store.ts";
import { processKey } from "../src/lib/processes.ts";
import { DEFAULT_WORKSPACE, sanitizeWorkspace } from "../src/lib/workspace-preferences.ts";

const row=(pid)=>({
  pid, startedAt:1_000+pid,creationTicks:String(133900000000000000n+BigInt(pid)),
  name:"proc"+pid,executable:"C:\\tools\\proc"+pid+".exe",
});
const report={sha256:"f".repeat(64),found:true,malicious:0,suspicious:0,engineTotal:75};

test("batch planner respects eligibility, skips scores and bounds each chunk",()=>{
  const rows=Array.from({length:200},(_,i)=>row(i+5));
  const first=nextReputationBatch(rows,new Set(),0);
  assert.equal(first.batch.length,VT_BATCH_SIZE);
  assert.deepEqual(first.batch.map(item=>item.pid),[5,6,7,8,9,10,11,12]);
  const seen=new Set(first.batch.map(processKey));
  const next=nextReputationBatch(rows,seen,first.cursor);
  assert.deepEqual(next.batch.map(item=>item.pid),[13,14,15,16,17,18,19,20]);
  assert.equal(nextReputationBatch([row(4),{...row(5),executable:null}],new Set(),0).batch.length,0);
  assert.equal(VT_MAX_DAILY_REQUESTS,400);
  assert.equal(utcDay(Date.UTC(2026,9,13,23,59)),utcDay(Date.UTC(2026,9,13)));
  assert.notEqual(utcDay(Date.UTC(2026,9,13,23,59)),utcDay(Date.UTC(2026,9,14)));
});

test("coordinator never overlaps requests and enforces 22-second start spacing",async()=>{
  const pending=[], calls=[], timers=new Map();
  let now=0,nextTimer=0;
  const clock=()=>now;
  const enqueue=(fn,ms)=>{const id=++nextTimer;timers.set(id,{at:now+ms,fn});return id;};
  const cancel=id=>timers.delete(id);
  const flush=async()=>{
    await Promise.resolve();await Promise.resolve();await Promise.resolve();await Promise.resolve();
  };
  const fire=async(time)=>{
    now=time;
    for(const [id,item] of [...timers]){
      if(item.at<=now){timers.delete(id);item.fn();}
    }
    await flush();
  };
  const queue=new AutoReputationCoordinator(row=>{
    calls.push({pid:row.pid,at:now});
    return new Promise((resolve,reject)=>pending.push({resolve,reject}));
  },()=>{},clock,enqueue,cancel);
  const list=[row(11001),row(11002),row(11003)];
  queue.update(true,list);
  assert.equal(calls.length,1);
  assert.equal(getReputationWorkState(processKey(list[0]))?.status,"checking");
  assert.equal(getReputationWorkState(processKey(list[1]))?.status,"queued");
  await fire(60_000);
  assert.equal(calls.length,1,"in-flight lookups cannot overlap");
  pending.shift().resolve(report);
  await flush();
  assert.equal(getProcessReputation(processKey(list[0]))?.detections,0);
  await fire(60_001);
  assert.equal(calls.length,2);
  assert(calls[1].at-calls[0].at>=VT_MIN_START_INTERVAL_MS);
  queue.stop();
  assert.equal(getReputationWorkState(processKey(list[1])),undefined,
    "disabling must synchronously remove loading state");
  pending.shift().resolve(report);
  await flush();
  assert.equal(getProcessReputation(processKey(list[1])),undefined,
    "a late result after stop must not appear as an authorized completion");
  assert.equal(timers.size,0);
});

test("coordinator calls browser timer APIs with the global receiver",async()=>{
  let scheduleReceiver,cancelReceiver;
  const scheduled=[];
  const browserSchedule=function(callback,ms){
    scheduleReceiver=this;
    const handle=setTimeout(callback,ms);
    scheduled.push({handle,ms});
    return handle;
  };
  const browserCancel=function(handle){
    cancelReceiver=this;
    clearTimeout(handle);
  };
  const queue=new AutoReputationCoordinator(
    async()=>report,()=>{},()=>0,browserSchedule,browserCancel,
  );
  queue.update(true,[row(11501),row(11502)]);
  for(let i=0;i<8;i++)await Promise.resolve();
  assert.equal(scheduleReceiver,globalThis,
    "WebView host timer methods must retain the global receiver");
  assert.equal(scheduled.length,1);
  assert(scheduled[0].ms>=VT_MIN_START_INTERVAL_MS);
  queue.stop();
  assert.equal(cancelReceiver,globalThis,
    "WebView host cancellation must retain the global receiver");
});

test("provider errors stop further queries instead of hammering the service",async()=>{
  let calls=0;let state;
  const queue=new AutoReputationCoordinator(async()=>{calls++;throw new Error("HTTP 429: rate limit");},
    stats=>{state=stats;});
  const rows=[row(21001),row(21002)];
  queue.update(true,rows);
  for(let i=0;i<5;i++)await Promise.resolve();
  assert.equal(calls,1);
  assert.match(state.stoppedReason,/paused/i);
  assert.equal(getReputationWorkState(processKey(rows[0]))?.status,"failed");
  assert.equal(getReputationWorkState(processKey(rows[1])),undefined);
  queue.stop();
});

test("no automatic work occurs until explicitly enabled",()=>{
  let count=0;
  const queue=new AutoReputationCoordinator(async()=>{count++;return report;});
  queue.update(false,[row(31001)]);
  assert.equal(queue.stats.running,false);
  assert.equal(count,0);
});

test("saved auto lookups require both enable and explicit terms consent",()=>{
  assert.equal(DEFAULT_WORKSPACE.vtAutoLookup,false);
  assert.equal(DEFAULT_WORKSPACE.vtAcceptedTerms,false);
  assert.equal(DEFAULT_WORKSPACE.minimizedEfficiency,false);
  assert.equal(sanitizeWorkspace({minimizedEfficiency:false}).minimizedEfficiency,false);
  assert.equal(sanitizeWorkspace({minimizedEfficiency:"false"}).minimizedEfficiency,false);
  assert.equal(sanitizeWorkspace({vtAutoLookup:true,vtAcceptedTerms:false}).vtAutoLookup,false);
  assert.equal(sanitizeWorkspace({vtAutoLookup:true,vtAcceptedTerms:true}).vtAutoLookup,true);
  assert.equal(sanitizeWorkspace({vtAutoLookup:"true",vtAcceptedTerms:true}).vtAutoLookup,false);
});

test("visible rows take priority over a long background roster",()=>{
  let first=null;
  const jobs=[];
  const queue=new AutoReputationCoordinator(async candidate=>{
    first??=candidate.pid;return new Promise(resolve=>jobs.push(resolve));
  });
  const list=Array.from({length:100},(_,i)=>row(50000+i));
  queue.prioritize([list[87]]);
  queue.update(true,list);
  assert.equal(first,list[87].pid);
  queue.stop();
  jobs[0](report);
});

test("manual Sigcheck contention requeues instead of claiming a failed verdict",async()=>{
  let calls=0;
  const timers=new Map();
  const queue=new AutoReputationCoordinator(
    async()=>{calls++;throw new Error("Another Sigcheck reputation lookup is running");},
    ()=>{},()=>0,
    (callback,ms)=>{timers.set(1,{callback,ms});return 1;},
    handle=>timers.delete(handle),
  );
  const candidate=row(41000);
  queue.update(true,[candidate]);
  for(let i=0;i<7;i++)await Promise.resolve();
  assert.equal(calls,1);
  assert.equal(queue.stats.failed,0);
  assert.equal(getReputationWorkState(processKey(candidate))?.status,"queued");
  assert(timers.get(1).ms>=VT_MIN_START_INTERVAL_MS);
  queue.stop();
  assert.equal(timers.size,0);
});
