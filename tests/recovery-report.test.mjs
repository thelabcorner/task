import {test} from "node:test";
import assert from "node:assert/strict";
import {recoveryKinds,recoveryText,requestProcessesRecovery,consumeProcessesRecovery,RECOVERY_VIEW_KEY,WORKSPACE_STORAGE_KEY,STARTUP_TIMEOUT_MS,createStartupJournal} from "../src/lib/recovery-report.ts";
test("every recovery kind has a unique diagnostic code and human-readable stage",()=>{
  const kinds=Object.entries(recoveryKinds);
  assert.equal(new Set(kinds.map(([,v])=>v.code)).size,kinds.length);
  for(const [kind,meta] of kinds){
    assert(meta.title && meta.stage && meta.summary);
    const report=recoveryText({kind,detail:"specific error",elapsedMs:10001.2});
    assert(report.includes(meta.code));
    assert(report.includes(meta.stage));
    assert(report.includes("specific error"));
    assert(report.includes("10001 ms"));
  }
  assert.equal(STARTUP_TIMEOUT_MS,10000);
});
test("Processes recovery stores a session-local intent and consumes it only once",()=>{
  const entries=new Map([[WORKSPACE_STORAGE_KEY,"untouched"]]);
  const storage={getItem:key=>entries.get(key)??null,setItem:(key,value)=>entries.set(key,value),removeItem:key=>entries.delete(key)};
  requestProcessesRecovery(storage);
  assert.equal(entries.get(RECOVERY_VIEW_KEY),"processes");
  assert.equal(consumeProcessesRecovery(storage),true);
  assert.equal(consumeProcessesRecovery(storage),false);
  assert.equal(entries.get(WORKSPACE_STORAGE_KEY),"untouched");
});
test("Processes recovery ignores missing or unknown recovery intents",()=>{
  for(const raw of [null,"{broken","dash"]){
    const storage={getItem(){return raw},removeItem(){assert.fail("must not remove an unrecognized intent")}};
    assert.equal(consumeProcessesRecovery(storage),false);
  }
});
test("render failure report does not invent an elapsed startup time",()=>{
  assert(!recoveryText({kind:"render",detail:"render failed"}).includes("Elapsed:"));
});
test("startup journal records actual relative milestones once and snapshots independently",()=>{
  let now=100;
  const journal=createStartupJournal(()=>now);
  journal.mark("watchdog");
  now=124;
  journal.mark("import");
  journal.mark("watchdog");
  const snapshot=journal.snapshot();
  now=157;
  journal.mark("entry");
  assert.deepEqual(snapshot,[{label:"watchdog",elapsedMs:0},{label:"import",elapsedMs:24}]);
  assert.equal(journal.elapsed(),57);
  const report=recoveryText({kind:"timeout",detail:"timeout",events:snapshot});
  assert.match(report,/24 ms — import/);
  assert.doesNotMatch(report,/entry/);
});
