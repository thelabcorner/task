import {test} from "node:test";
import assert from "node:assert/strict";
import {MAX_BULK_MUTATIONS,runBulkProcessAction} from "../src/lib/process-bulk-actions.ts";

const row=(pid,creationTicks)=>({
  pid,name:"test-"+pid,startedAt:1000+pid,creationTicks,
});
const tokenA="133816998234567890";
const tokenB="133816998234567891";

test("bulk terminate verifies each original exact identity and never terminates a reused PID",async()=>{
  const calls=[];
  const invoke=async(command,args)=>{
    calls.push({command,...args});
    if(command==="get_process_identity"){
      if(args.pid===302)throw new Error("Creation token changed; PID reused");
      return args.creationTicks;
    }
    if(command==="terminate_process_exact")return;
    throw new Error("Unexpected "+command);
  };
  const result=await runBulkProcessAction(invoke,"terminate",
    [row(301,tokenA),row(302,tokenA),row(303,tokenB)],undefined);
  assert.equal(result.success,2);
  assert.equal(result.failed,1);
  assert.deepEqual(calls.filter(c=>c.command==="terminate_process_exact")
    .map(({pid,creationTicks})=>({pid,creationTicks})),
    [{pid:301,creationTicks:tokenA},{pid:303,creationTicks:tokenB}]);
  assert.equal(calls.some(c=>c.command==="terminate_process_exact"&&c.pid===302),false);
});

test("bulk priority obtains a distinct exact Windows snapshot and checked expected class for each process",async()=>{
  const calls=[];
  const snapshots=new Map([[401,{creationTicks:tokenA,priorityClass:"normal"}],
    [402,{creationTicks:tokenB,priorityClass:"high"}],
    [403,{creationTicks:tokenA,priorityClass:"normal"}]]);
  const invoke=async(command,args)=>{
    calls.push({command,...args});
    if(command==="get_process_priority"){
      if(args.pid===403)throw new Error("Access denied");
      return snapshots.get(args.pid);
    }
    if(command==="set_process_priority_exact")return;
    throw new Error("Unexpected "+command);
  };
  const result=await runBulkProcessAction(invoke,"priority",
    [row(401,tokenA),row(402,tokenB),row(403,tokenA)],"high");
  assert.deepEqual([result.success,result.skipped,result.failed],[1,1,1]);
  assert.deepEqual(calls.filter(c=>c.command==="set_process_priority_exact").map(c=>({
    pid:c.pid,creationTicks:c.creationTicks,expectedClass:c.expectedClass,nextClass:c.nextClass,
  })),[{pid:401,creationTicks:tokenA,expectedClass:"normal",nextClass:"high"}]);
});

test("protected system PIDs are skipped and never passed to native commands",async()=>{
  const calls=[];
  const invoke=async(command,args)=>{calls.push({command,args});return tokenA;};
  const result=await runBulkProcessAction(invoke,"terminate",
    [row(0,tokenA),row(4,tokenA),row(500,tokenA)],undefined);
  assert.deepEqual([result.success,result.skipped,result.failed],[1,2,0]);
  assert(calls.every(c=>c.args.pid===500));
});

test("bulk fanout is bounded before dispatch and requires an explicit priority class",async()=>{
  let count=0;
  const invoke=async()=>{count++;return undefined;};
  await assert.rejects(runBulkProcessAction(invoke,"terminate",
    Array.from({length:MAX_BULK_MUTATIONS+1},(_,i)=>row(1000+i,tokenA)),undefined),
    /limited to 256/);
  await assert.rejects(runBulkProcessAction(invoke,"priority",[row(401,tokenA)],undefined),
    /Priority class/);
  assert.equal(count,0);
});

test("user stop after current action cancels the remainder, preserving completed results",async()=>{
  let requestedStop=false;
  const mutated=[];
  const progress=[];
  const invoke=async(command,args)=>{
    if(command==="get_process_identity")return args.creationTicks;
    if(command==="terminate_process_exact"){
      mutated.push(args.pid);
      requestedStop=true;
      return undefined;
    }
    throw new Error("unexpected native command");
  };
  const report=await runBulkProcessAction(invoke,"terminate",
    [row(701,tokenA),row(702,tokenA),row(703,tokenB)],undefined,()=>requestedStop,value=>progress.push(value));
  assert.deepEqual(mutated,[701]);
  assert.equal(report.success,1);
  assert.equal(report.cancelled,2);
  assert.equal(report.failed,0);
  assert.deepEqual(progress,[{processed:1,total:3,success:1,skipped:0,failed:0}]);
});

test("bulk progress counts protected skips and rejected identities without reporting them as successful",async()=>{
  const progress=[];
  const result=await runBulkProcessAction(async(command,args)=>{
    if(command==="get_process_identity"){
      if(args.pid===301)throw Error("Identity mismatch");
      return args.creationTicks;
    }
  },"terminate",[row(4,tokenA),row(301,tokenA),row(302,tokenB)],undefined,undefined,value=>progress.push(value));
  assert.deepEqual(progress,[
    {processed:1,total:3,success:0,skipped:1,failed:0},
    {processed:2,total:3,success:0,skipped:1,failed:1},
    {processed:3,total:3,success:1,skipped:1,failed:1},
  ]);
  assert.equal(result.cancelled,0);
});
