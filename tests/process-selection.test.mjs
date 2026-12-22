import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  EMPTY_PROCESS_SELECTION, applyProcessSelection, visibleProcessRange,
  selectAllDisplayedProcesses, reconcileProcessSelection,
} from "../src/lib/process-selection.ts";

const keys = ["101:11111", "102:22222", "103:33333", "104:44444", "105:55555"];
const select = (state, key, ctrl=false, shift=false, anchor=state.anchor) =>
  applyProcessSelection(state, {key,ctrl,shift,
    range:shift?visibleProcessRange(keys,anchor,key):undefined});
const asArray = state => [...state.keys];

test("plain click, ctrl toggles and active selection remains inside the selected set",()=>{
  let s=select(EMPTY_PROCESS_SELECTION,keys[1]);
  assert.deepEqual(asArray(s),[keys[1]]);
  assert.equal(s.anchor,keys[1]);
  s=select(s,keys[3],true);
  assert.deepEqual(asArray(s),[keys[1],keys[3]]);
  assert.equal(s.anchor,keys[3]);
  s=select(s,keys[3],true);
  assert.deepEqual(asArray(s),[keys[1]]);
  assert.equal(s.active,keys[1]);
  s=select(s,keys[1],true);
  assert.deepEqual(asArray(s),[]);
  assert.equal(s.active,null);
  s=select(s,keys[2]);
  assert.deepEqual(asArray(s),[keys[2]]);
});

test("shift range forward and backward follows visible sort, ctrl shift merges",()=>{
  let s=select(EMPTY_PROCESS_SELECTION,keys[1]);
  s=select(s,keys[4],false,true);
  assert.deepEqual(asArray(s),keys.slice(1));
  assert.equal(s.anchor,keys[1],"anchor persists through shift range");
  s=select(s,keys[0],false,true);
  assert.deepEqual(asArray(s),keys.slice(0,2));
  s=select(s,keys[3],true,true);
  assert.deepEqual(asArray(s),keys.slice(0,4));
  assert.equal(s.anchor,keys[1]);
});

test("hidden/absent anchor falls back to clicked visible row, not the sampler order",()=>{
  assert.deepEqual(visibleProcessRange([keys[0],keys[3],keys[4]],keys[1],keys[4]),[keys[4]]);
  assert.deepEqual(visibleProcessRange([keys[4],keys[0],keys[1]],keys[4],keys[1]),
    [keys[4],keys[0],keys[1]]);
  assert.deepEqual(visibleProcessRange(keys,keys[1],"missing"),[]);
});

test("ctrl+a selects only the displayed rows, with no hidden collapsed children",()=>{
  const displayed=[keys[0],keys[3],keys[4]];
  const selected=selectAllDisplayedProcesses(displayed);
  assert.deepEqual(asArray(selected),displayed);
  assert.equal(selected.active,keys[0]);
  assert.equal(selected.keys.has(keys[1]),false);
});

test("selection prune never aliases a restarted process that reuses the PID",()=>{
  let s=select(EMPTY_PROCESS_SELECTION,keys[0]);
  s=select(s,keys[1],true);
  s=reconcileProcessSelection(s,new Set([keys[1],"101:99999"]));
  assert.deepEqual(asArray(s),[keys[1]]);
  assert.equal(s.active,keys[1]);
  const reused=reconcileProcessSelection(s,new Set(["101:99999"]));
  assert.equal(reused.keys.size,0);
  assert.equal(reused.active,null);
});

test("reconcile returns the identical state when the roster still contains all selections",()=>{
  const state=selectAllDisplayedProcesses(keys);
  assert.equal(reconcileProcessSelection(state,new Set(keys)),state);
});

test("large visible sets are selection-driven; no process-row native calls or extra collectors",()=>{
  const displayed=Array.from({length:20_000},(_,i)=>(1000+i)+":"+(i+1));
  const s=selectAllDisplayedProcesses(displayed);
  assert.equal(s.keys.size,20_000);
  assert.deepEqual(visibleProcessRange(displayed,displayed[19_000],displayed[19_999]).length,1_000);
  const table=readFileSync(new URL("../src/components/process-table.tsx",import.meta.url),"utf8");
  assert(table.includes("aria-selected={selected}"));
  assert(table.includes("visibleProcessRange"));
  // The outline projection owns the exact visible identity order. Ctrl+A
  // consumes that array directly rather than reconstructing it per gesture.
  assert.match(table,/keys:outlineKeys,indexByKey/);
  assert(table.includes("onSelectAll(outlineKeys)"));
  const menu=readFileSync(new URL("../src/components/process-context-menu.tsx",import.meta.url),"utf8");
  assert(menu.includes("onBulkTerminate"));
  assert(menu.includes("onBulkPriority"));
  assert(menu.includes("onBulkCopy"));
  assert(menu.includes('label:"Show details"'));
  const app=readFileSync(new URL("../src/app.tsx",import.meta.url),"utf8");
  assert(app.includes('invoke("terminate_process_exact"'));
  assert(app.includes('"get_process_identity"'));
  const bulk=readFileSync(new URL("../src/lib/process-bulk-actions.ts",import.meta.url),"utf8");
  assert(bulk.includes('"get_process_priority"'));
  assert(app.includes('invoke("set_process_priority_exact"'));
});
