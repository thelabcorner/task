import assert from "node:assert/strict";
import {test} from "node:test";
import {createStoreSelection} from "../src/lib/store-selection.ts";
test("independent subscriptions preserve selected snapshot identity",()=>{
  let state={cpu:[1],activity:[],version:0};
  const chart=createStoreSelection(()=>state,["cpu"]),log=createStoreSelection(()=>state,["activity"]);
  const a=chart(),b=log();
  state={...state,activity:["started"],version:1};
  assert.equal(chart(),a);assert.notEqual(log(),b);
  const c=log();state={...state,cpu:[2],version:2};
  assert.notEqual(chart(),a);assert.equal(log(),c);assert.deepEqual(chart(),{cpu:[2]});
  assert.equal(chart(),chart());
});