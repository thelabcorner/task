import test from "node:test";
import assert from "node:assert/strict";
import {decorateStartupEntries} from "../src/lib/startup-inventory.ts";
import {buildStartupOutline,startupGroupId} from "../src/lib/startup-tree.ts";
import {emptyStartupSelection,selectStartupNode,startupSelectionState,startupBulkTargets,startupBulkRequests} from "../src/lib/startup-selection.ts";

const rows=decorateStartupEntries([
  {id:"a",name:"Alpha",enabled:true,canToggle:true,canDelete:true},
  {id:"b",name:"Beta",enabled:true,canToggle:true,canDelete:true},
  {id:"c",name:"Beta",enabled:false,canToggle:true,canDelete:true},
  {id:"d",name:"Delta",enabled:true,canToggle:false,canDelete:false},
  {id:"e",name:"Echo",enabled:false,statusKnown:false,canToggle:true,canDelete:true},
].map(row=>({command:"C:\\apps\\"+row.id+".exe",location:"HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",user:"Current user",statusKnown:true,...row})));
const flat=buildStartupOutline(rows,false,new Set());
const group=startupGroupId("Beta");
const tree=buildStartupOutline(rows,true,new Set([group]));
const keys=s=>[...s.ids].sort();
test("click, toggle, shift range and additive range have deterministic native identities",()=>{
  let s=selectStartupNode(emptyStartupSelection(),flat,"a","replace");
  s=selectStartupNode(s,flat,"c","toggle");
  assert.deepEqual(keys(s),["a","c"]);
  s=selectStartupNode(s,flat,"e","range");
  assert.deepEqual(keys(s),["c","d","e"]);
  s=selectStartupNode(s,flat,"b","addRange");
  assert.deepEqual(keys(s),["b","c","d","e"]);
  s=selectStartupNode(s,flat,"d","toggle");
  assert.deepEqual(keys(s),["b","c","e"]);
  s=selectStartupNode(s,flat,"a","focus");
  assert.deepEqual(keys(s),["b","c","e"]);
  assert.equal(s.focus,"a");
});
test("right-click keeps a selection only when targeting a selected registration",()=>{
  let s=selectStartupNode(emptyStartupSelection(),flat,"a","replace");
  s=selectStartupNode(s,flat,"c","toggle");
  s=selectStartupNode(s,flat,"a","context");
  assert.deepEqual(keys(s),["a","c"]);
  s=selectStartupNode(s,flat,"d","context");
  assert.deepEqual(keys(s),["d"]);
});
test("group selection expands native IDs without duplicating overlapping children",()=>{
  let s=selectStartupNode(emptyStartupSelection(),tree,group,"replace");
  assert.deepEqual(keys(s),["b","c"]);
  s=selectStartupNode(s,tree,"c","range");
  assert.deepEqual(keys(s),["b","c"]);
  s=selectStartupNode(s,tree,"b","toggle");
  assert.deepEqual(keys(s),["c"]);
  assert.equal(startupSelectionState(tree.find(n=>n.key===group),s.ids),"partial");
  s=selectStartupNode(s,tree,group,"context");
  assert.deepEqual(keys(s),["c"],"context on partial group must not silently include siblings");
  s=selectStartupNode(s,tree,group,"toggle");
  assert.deepEqual(keys(s),["b","c"]);
  s=selectStartupNode(s,tree,group,"toggle");
  assert.deepEqual(keys(s),[]);
});
test("bulk intent only includes eligible known registrations in opposite state",()=>{
  assert.deepEqual(startupBulkTargets(rows,"enable").map(r=>r.id),["c"]);
  assert.deepEqual(startupBulkTargets(rows,"disable").map(r=>r.id),["a","b"]);
  assert.deepEqual(startupBulkTargets(rows,"delete").map(r=>r.id),["a","b","c"]);
  assert.deepEqual(startupBulkRequests(rows,"enable"),[{action:"toggle",id:"c",expectedEnabled:false,expectedCommand:rows[2].command}]);
  assert.deepEqual(startupBulkRequests(rows,"delete").map(r=>r.action),["delete","delete","delete"]);
});
test("collapsed groups do not expand beyond filtered registrations",()=>{
  const filtered=rows.filter(r=>r.id!=="c");
  const outline=buildStartupOutline(filtered,true,new Set());
  const s=selectStartupNode(emptyStartupSelection(),outline,"b","replace");
  assert.deepEqual(keys(s),["b"]);
});
