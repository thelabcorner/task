import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const src=readFileSync(new URL("../src/hooks/use-visible-clock.ts",import.meta.url),"utf8");
const compiled=ts.transpileModule(src,{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText;

function setup(){
  const intervals=new Map(), activity=new Set(), releases=[];
  let next=0, suspended=false;
  const window={
    setInterval:(fn,ms)=>{const id=++next;intervals.set(id,{fn,ms});return id;},
    clearInterval:id=>intervals.delete(id),
  };
  const react={
    useCallback:fn=>fn,
    useSyncExternalStore:(subscribe,get)=>{
      releases.push(subscribe(()=>{}));
      return get();
    },
  };
  const module={exports:{}};
  new Function("require","module","exports","window",compiled)(
    name=>{
      if(name==="react")return react;
      if(name==="../lib/window-activity")return {
        isTaskSuspended:()=>suspended,
        subscribeTaskActivity:fn=>{activity.add(fn);return()=>activity.delete(fn);},
      };
      throw Error(name);
    },module,module.exports,window,
  );
  return {api:module.exports,intervals,activity,releases,
    suspend(value){suspended=value;for(const fn of activity)fn();},
  };
}

test("multiple mounted clocks share one timer and lifecycle listener",()=>{
  const h=setup();
  h.api.useVisibleClock(1000);
  h.api.useVisibleClock(1000);
  assert.equal(h.intervals.size,1);
  assert.equal(h.activity.size,1);
  assert.equal([...h.intervals.values()][0].ms,1000);
  h.releases[0]();
  assert.equal(h.intervals.size,1);
  h.releases[1]();
  assert.equal(h.intervals.size,0);
  assert.equal(h.activity.size,0);
});

test("clock pauses while suspended and uses fastest live subscriber cadence",()=>{
  const h=setup();
  h.api.useVisibleClock(2000);
  h.api.useVisibleClock(500);
  assert.equal([...h.intervals.values()][0].ms,500);
  h.suspend(true);
  assert.equal(h.intervals.size,0);
  h.suspend(false);
  assert.equal(h.intervals.size,1);
  h.releases[1]();
  assert.equal([...h.intervals.values()][0].ms,2000);
  h.releases[0]();
  assert.equal(h.intervals.size,0);
});