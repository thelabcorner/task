import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/shared-snapshot-poller.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source,{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText;

function harness(){
  const calls=[], timers=new Map();
  const listeners=new Set();
  let hidden=false, nextTimer=0, response=1;
  const window={
    setTimeout:(fn,delay)=>{const id=++nextTimer;timers.set(id,{fn,delay});return id;},
    clearTimeout:id=>{timers.delete(id);},
  };
  const module={exports:{}};
  const require=id=>{
    if(id==="@tauri-apps/api/core")return {invoke:async(command,args)=>{
      calls.push({command,args});
      if(response===-1)throw Error("simulated failure");
      return response>args.sequence?{sequence:response,disks:[{name:"demo"}]}:null;
    }};
    if(id==="../hooks/use-monitor")return {nativeRuntime:true};
    if(id==="./window-activity")return {
      isTaskSuspended:()=>hidden,
      subscribeTaskActivity:fn=>{listeners.add(fn);return()=>listeners.delete(fn);},
    };
    throw Error(id);
  };
  new Function("require","module","exports","window",compiled)(
    require,module,module.exports,window,
  );
  const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
  const fire=async()=>{
    const [id,slot]=timers.entries().next().value;
    timers.delete(id);slot.fn();await flush();
  };
  return {create:module.exports.createSharedSnapshotPoller,calls,timers,listeners,flush,fire,
    setHidden:value=>{hidden=value;for(const listener of listeners)listener();},
    setResponse:value=>{response=value;},
  };
}

test("one native cursor, flight and timer across fast and slow mounted views",async()=>{
  const h=harness(),store=h.create("get_device_snapshot_since");
  const releaseSlow=store.acquire(4500),releaseFast=store.acquire(1500);
  await h.flush();
  assert.equal(h.calls.length,1);
  assert.equal(store.get().snapshot.sequence,1);
  assert.equal(h.timers.size,1);
  assert.equal([...h.timers.values()][0].delay,1500);
  releaseFast();
  assert.equal([...h.timers.values()][0].delay,4500);
  await h.fire();
  assert.deepEqual(h.calls.map(call=>call.args.sequence),[0,1]);
  assert.equal(h.timers.size,1);
  releaseSlow();
  assert.equal(h.timers.size,0);
  assert.equal(h.listeners.size,0);
});

test("no UI publication for unchanged generations, retained newest snapshot on error",async()=>{
  const h=harness(),store=h.create("get_device_snapshot_since");
  let publishes=0;
  const unsubscribe=store.subscribe(()=>publishes++);
  const release=store.acquire(500);
  await h.flush();
  assert.equal(publishes,1);
  await store.refresh();
  assert.equal(publishes,1);
  h.setResponse(-1);
  await store.refresh();
  assert.equal(publishes,2);
  assert.equal(store.get().snapshot.sequence,1);
  assert.match(store.get().error,/simulated failure/);
  h.setResponse(2);
  await store.refresh();
  assert.equal(store.get().snapshot.sequence,2);
  assert.equal(store.get().error,null);
  release();unsubscribe();
});

test("minimized collector stops immediately and restores without a second poll loop",async()=>{
  const h=harness(),store=h.create("get_physical_disk_snapshot_since");
  const done=store.acquire(1500);
  await h.flush();
  assert.equal(h.timers.size,1);
  h.setHidden(true);
  assert.equal(h.timers.size,0);
  await store.refresh();
  assert.equal(h.calls.length,1);
  h.setResponse(2);
  h.setHidden(false);
  await h.flush();
  assert.equal(h.calls.length,2);
  assert.equal(store.get().snapshot.sequence,2);
  assert.equal(h.timers.size,1);
  done();
  assert.equal(h.timers.size,0);
});